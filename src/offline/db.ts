import type {
  PlanCatalog,
  ProjectAccess,
  ProjectDocument,
  ProjectGroup,
  ProjectSummary,
  ProjectUser,
  ServerIncidencia,
  ServerSavedFilter,
} from '../api';
import type { Incidencia, IncidenciaAccion } from '../incidencias';

const DB_NAME = 'visor-ifc-offline-v1';
const DB_VERSION = 1;

export interface ProjectOfflineManifest {
  projectId: string;
  project: ProjectSummary;
  access: ProjectAccess;
  catalog: PlanCatalog;
  groups: ProjectGroup[];
  members: ProjectUser[];
  documents: ProjectDocument[];
  filters: ServerSavedFilter[];
  issues: ServerIncidencia[];
  syncedAt: string;
}

export interface DownloadedRevisionRecord {
  revisionId: string;
  projectId: string;
  documentId: string;
  filename: string;
  format: ProjectDocument['format'];
  kind: ProjectDocument['kind'];
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  localPath: string;
  downloadedAt: string;
}

export type OutboxOperation =
  | {
      id: string;
      projectId: string;
      type: 'create_issue';
      status: 'pending' | 'syncing' | 'error';
      attempts: number;
      createdAt: string;
      errorMessage?: string;
      payload: {
        clientId: string;
        localIssueId: string;
        localCode: string;
        createdByName: string;
        createdAt: string;
        recordType: 'incidencia' | 'observacion' | 'tarea';
        titulo: string;
        descripcion: string;
        disciplina: string;
        prioridad: 'baja' | 'media' | 'alta';
        responsable: string;
        assignedGroupId: string | null;
        assignedUserId: string | null;
        plazo: string | null;
        documentRevisionId: string | null;
        archivo: string;
        revision: string;
        elemento: Incidencia['elemento'];
        vista: Incidencia['vista'];
      };
    }
  | {
      id: string;
      projectId: string;
      type: 'issue_action';
      status: 'pending' | 'syncing' | 'error';
      attempts: number;
      createdAt: string;
      errorMessage?: string;
      payload: {
        clientId: string;
        issueId: string;
        accion: IncidenciaAccion;
        texto: string;
        authorName: string;
        createdAt: string;
      };
    }
  | {
      id: string;
      projectId: string;
      type: 'upload_attachment';
      status: 'pending' | 'syncing' | 'error';
      attempts: number;
      createdAt: string;
      errorMessage?: string;
      payload: {
        clientId: string;
        issueId: string;
        localPath: string;
        filename: string;
        mimeType: string;
        sizeBytes: number;
        createdAt: string;
      };
    };

export interface StoredBlobRecord {
  key: string;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  updatedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('manifests')) {
        db.createObjectStore('manifests', { keyPath: 'projectId' });
      }
      if (!db.objectStoreNames.contains('downloads')) {
        const store = db.createObjectStore('downloads', { keyPath: 'revisionId' });
        store.createIndex('by_project', 'projectId', { unique: false });
        store.createIndex('by_document', 'documentId', { unique: false });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const store = db.createObjectStore('outbox', { keyPath: 'id' });
        store.createIndex('by_project', 'projectId', { unique: false });
      }
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No se pudo abrir la base local IndexedDB.'));
  });
  return dbPromise;
}

function txPromise<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('Error en IndexedDB'));
      }),
  );
}

export const offlineDb = {
  async saveProjects(projects: ProjectSummary[]): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      store.clear();
      for (const p of projects) store.put(p);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Error guardando obras en caché.'));
    });
  },

  async listProjects(): Promise<ProjectSummary[]> {
    const list = await txPromise<ProjectSummary[]>('projects', 'readonly', (s) => s.getAll());
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async saveManifest(manifest: ProjectOfflineManifest): Promise<void> {
    await txPromise('manifests', 'readwrite', (s) => s.put(manifest));
  },

  async getManifest(projectId: string): Promise<ProjectOfflineManifest | null> {
    const res = await txPromise<ProjectOfflineManifest | undefined>('manifests', 'readonly', (s) =>
      s.get(projectId),
    );
    return res ?? null;
  },

  async listManifests(): Promise<ProjectOfflineManifest[]> {
    return txPromise<ProjectOfflineManifest[]>('manifests', 'readonly', (s) => s.getAll());
  },

  async putDownload(record: DownloadedRevisionRecord): Promise<void> {
    await txPromise('downloads', 'readwrite', (s) => s.put(record));
  },

  async getDownload(revisionId: string): Promise<DownloadedRevisionRecord | null> {
    const res = await txPromise<DownloadedRevisionRecord | undefined>('downloads', 'readonly', (s) =>
      s.get(revisionId),
    );
    return res ?? null;
  },

  async listDownloads(projectId?: string): Promise<DownloadedRevisionRecord[]> {
    if (!projectId) {
      return txPromise<DownloadedRevisionRecord[]>('downloads', 'readonly', (s) => s.getAll());
    }
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('downloads', 'readonly');
      const req = tx.objectStore('downloads').index('by_project').getAll(projectId);
      req.onsuccess = () => resolve((req.result as DownloadedRevisionRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Error listando descargas.'));
    });
  },

  async deleteDownload(revisionId: string): Promise<void> {
    await txPromise('downloads', 'readwrite', (s) => s.delete(revisionId));
  },

  async putOutbox(item: OutboxOperation): Promise<void> {
    await txPromise('outbox', 'readwrite', (s) => s.put(item));
  },

  async listOutbox(projectId?: string): Promise<OutboxOperation[]> {
    const all = projectId
      ? await openDb().then(
          (db) =>
            new Promise<OutboxOperation[]>((resolve, reject) => {
              const tx = db.transaction('outbox', 'readonly');
              const req = tx.objectStore('outbox').index('by_project').getAll(projectId);
              req.onsuccess = () => resolve((req.result as OutboxOperation[]) ?? []);
              req.onerror = () => reject(req.error ?? new Error('Error leyendo cola offline.'));
            }),
        )
      : await txPromise<OutboxOperation[]>('outbox', 'readonly', (s) => s.getAll());
    return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async deleteOutbox(id: string): Promise<void> {
    await txPromise('outbox', 'readwrite', (s) => s.delete(id));
  },

  async putBlob(record: StoredBlobRecord): Promise<void> {
    await txPromise('blobs', 'readwrite', (s) => s.put(record));
  },

  async getBlob(key: string): Promise<StoredBlobRecord | null> {
    const res = await txPromise<StoredBlobRecord | undefined>('blobs', 'readonly', (s) => s.get(key));
    return res ?? null;
  },

  async deleteBlob(key: string): Promise<void> {
    await txPromise('blobs', 'readwrite', (s) => s.delete(key));
  },
};
