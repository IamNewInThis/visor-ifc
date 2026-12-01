import { api, type AuthUser, type ServerIncidencia } from '../api';
import type { Incidencia, IncidenciaAccion, IncidenciaEstado } from '../incidencias';
import { offlineDb, type OutboxOperation } from './db';
import {
  buildOutboxPhotoLocalPath,
  deleteLocalFile,
  readLocalFileAsFile,
  saveBinaryBlobToLocal,
} from './fileStore';
import { isNetworkError, isOnline, markServerReachable, onNetworkChange } from './platform';

export interface SyncStatus {
  syncing: boolean;
  pendingCount: number;
  errorCount: number;
  lastSyncedAt: string | null;
  lastMessage: string;
}

type SyncListener = (status: SyncStatus, syncedProjectIds?: string[]) => void;

const listeners = new Set<SyncListener>();
let syncing = false;
let lastSyncedAt: string | null = null;
let lastMessage = '';
let autoSyncBound = false;

function makeClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function emitStatus(syncedProjectIds?: string[]): Promise<SyncStatus> {
  const ops = await offlineDb.listOutbox();
  const status: SyncStatus = {
    syncing,
    pendingCount: ops.filter((o) => o.status !== 'error').length,
    errorCount: ops.filter((o) => o.status === 'error').length,
    lastSyncedAt,
    lastMessage,
  };
  for (const fn of listeners) {
    try {
      fn(status, syncedProjectIds);
    } catch {
      // ignore
    }
  }
  return status;
}

export function onSyncStatusChange(fn: SyncListener): () => void {
  listeners.add(fn);
  void emitStatus();
  return () => listeners.delete(fn);
}

export async function getSyncStatus(): Promise<SyncStatus> {
  const ops = await offlineDb.listOutbox();
  return {
    syncing,
    pendingCount: ops.filter((o) => o.status !== 'error').length,
    errorCount: ops.filter((o) => o.status === 'error').length,
    lastSyncedAt,
    lastMessage,
  };
}

export function bindAutoSync(): void {
  if (autoSyncBound) return;
  autoSyncBound = true;
  onNetworkChange(({ online }) => {
    if (online) {
      void syncOutbox({ silent: true });
    }
  });
}

export async function queueCreateIssueOffline(
  projectId: string,
  payload: {
    recordType: 'incidencia' | 'observacion' | 'tarea';
    titulo: string;
    descripcion: string;
    disciplina: string;
    prioridad: 'baja' | 'media' | 'alta';
    responsable: string;
    assignedGroupId?: string | null;
    assignedUserId?: string | null;
    plazo: string | null;
    documentRevisionId?: string | null;
    archivo: string;
    revision: string;
    elemento: Incidencia['elemento'];
    vista: Incidencia['vista'];
  },
  photos: File[],
  user: AuthUser,
): Promise<{ localIssueId: string; localCode: string }> {
  const clientId = makeClientId();
  const localIssueId = `local-issue-${clientId}`;
  const existingOps = await offlineDb.listOutbox(projectId);
  const localIndex = existingOps.filter((o) => o.type === 'create_issue').length + 1;
  const prefix = payload.recordType === 'observacion' ? 'OBS' : payload.recordType === 'tarea' ? 'TSK' : 'INC';
  const localCode = `${prefix}-LOCAL-${String(localIndex).padStart(2, '0')}`;
  const now = new Date().toISOString();

  const createOp: OutboxOperation = {
    id: `op-${clientId}`,
    projectId,
    type: 'create_issue',
    status: 'pending',
    attempts: 0,
    createdAt: now,
    payload: {
      clientId,
      localIssueId,
      localCode,
      createdByName: user.fullName,
      createdAt: now,
      recordType: payload.recordType,
      titulo: payload.titulo,
      descripcion: payload.descripcion,
      disciplina: payload.disciplina,
      prioridad: payload.prioridad,
      responsable: payload.responsable,
      assignedGroupId: payload.assignedGroupId ?? null,
      assignedUserId: payload.assignedUserId ?? null,
      plazo: payload.plazo,
      documentRevisionId: payload.documentRevisionId ?? null,
      archivo: payload.archivo,
      revision: payload.revision,
      elemento: payload.elemento,
      vista: payload.vista,
    },
  };
  await offlineDb.putOutbox(createOp);

  for (const file of photos) {
    await queueIssueAttachmentOffline(projectId, localIssueId, file);
  }

  lastMessage = `${localCode} guardada localmente (pendiente de subir).`;
  await emitStatus();
  return { localIssueId, localCode };
}

export async function queueIssueActionOffline(
  projectId: string,
  issueId: string,
  accion: IncidenciaAccion,
  texto: string,
  user: AuthUser,
): Promise<void> {
  const clientId = makeClientId();
  const now = new Date().toISOString();
  const op: OutboxOperation = {
    id: `op-${clientId}`,
    projectId,
    type: 'issue_action',
    status: 'pending',
    attempts: 0,
    createdAt: now,
    payload: {
      clientId,
      issueId,
      accion,
      texto,
      authorName: user.fullName,
      createdAt: now,
    },
  };
  await offlineDb.putOutbox(op);
  lastMessage = 'Acción guardada en cola offline.';
  await emitStatus();
}

export async function queueIssueAttachmentOffline(
  projectId: string,
  issueId: string,
  file: File,
): Promise<string> {
  const clientId = makeClientId();
  const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
  const localPath = buildOutboxPhotoLocalPath(clientId, ext);
  const saved = await saveBinaryBlobToLocal(localPath, file, file.type || 'image/jpeg');
  const now = new Date().toISOString();
  const op: OutboxOperation = {
    id: `op-${clientId}`,
    projectId,
    type: 'upload_attachment',
    status: 'pending',
    attempts: 0,
    createdAt: now,
    payload: {
      clientId,
      issueId,
      localPath,
      filename: file.name,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: saved.sizeBytes,
      createdAt: now,
    },
  };
  await offlineDb.putOutbox(op);
  lastMessage = 'Foto guardada localmente (pendiente de subir).';
  await emitStatus();
  return localPath;
}

export async function retryErroredOutbox(): Promise<SyncStatus> {
  const ops = await offlineDb.listOutbox();
  for (const op of ops) {
    if (op.status === 'error') {
      await offlineDb.putOutbox({ ...op, status: 'pending', errorMessage: undefined });
    }
  }
  return syncOutbox({ silent: false });
}

export async function discardOutboxItem(opId: string): Promise<void> {
  const ops = await offlineDb.listOutbox();
  const target = ops.find((o) => o.id === opId);
  if (!target) return;
  if (target.type === 'upload_attachment') {
    await deleteLocalFile(target.payload.localPath);
  }
  await offlineDb.deleteOutbox(opId);
  await emitStatus();
}

export async function syncOutbox(opts?: { silent?: boolean }): Promise<SyncStatus> {
  if (syncing) return getSyncStatus();
  if (!isOnline()) {
    if (!opts?.silent) lastMessage = 'Sin conexión a internet o WiFi.';
    return emitStatus();
  }

  const ops = await offlineDb.listOutbox();
  const pending = ops.filter((o) => o.status !== 'error');
  if (pending.length === 0) {
    return emitStatus();
  }

  syncing = true;
  lastMessage = `Sincronizando ${pending.length} cambio(s)…`;
  await emitStatus();

  const resolvedIssueIds = new Map<string, string>();
  const touchedProjects = new Set<string>();
  let syncedCount = 0;

  try {
    for (const op of pending) {
      await offlineDb.putOutbox({ ...op, status: 'syncing' });

      try {
        if (op.type === 'create_issue') {
          const p = op.payload;
          const res = await api.createIssue(op.projectId, {
            clientId: p.clientId,
            recordType: p.recordType,
            titulo: p.titulo,
            descripcion: p.descripcion,
            disciplina: p.disciplina,
            prioridad: p.prioridad,
            responsable: p.responsable,
            assignedGroupId: p.assignedGroupId,
            assignedUserId: p.assignedUserId,
            plazo: p.plazo,
            documentRevisionId: p.documentRevisionId,
            archivo: p.archivo,
            revision: p.revision,
            elemento: p.elemento,
            vista: p.vista,
          });
          resolvedIssueIds.set(p.localIssueId, res.issue.id);

          // Actualizar referencias de operaciones dependientes en outbox (por si la red se cae después)
          const remaining = await offlineDb.listOutbox(op.projectId);
          for (const dep of remaining) {
            if (dep.id === op.id) continue;
            if (dep.type === 'issue_action' && dep.payload.issueId === p.localIssueId) {
              await offlineDb.putOutbox({
                ...dep,
                payload: { ...dep.payload, issueId: res.issue.id },
              });
            } else if (dep.type === 'upload_attachment' && dep.payload.issueId === p.localIssueId) {
              await offlineDb.putOutbox({
                ...dep,
                payload: { ...dep.payload, issueId: res.issue.id },
              });
            }
          }

          await offlineDb.deleteOutbox(op.id);
          touchedProjects.add(op.projectId);
          syncedCount += 1;
        } else if (op.type === 'issue_action') {
          const targetId = resolvedIssueIds.get(op.payload.issueId) ?? op.payload.issueId;
          if (targetId.startsWith('local-issue-')) {
            // La incidencia padre aún no se creó (error previo), dejar pendiente
            await offlineDb.putOutbox({ ...op, status: 'pending' });
            continue;
          }
          await api.applyIssueAction(op.projectId, targetId, op.payload.accion, op.payload.texto, {
            clientId: op.payload.clientId,
          });
          await offlineDb.deleteOutbox(op.id);
          touchedProjects.add(op.projectId);
          syncedCount += 1;
        } else if (op.type === 'upload_attachment') {
          const targetId = resolvedIssueIds.get(op.payload.issueId) ?? op.payload.issueId;
          if (targetId.startsWith('local-issue-')) {
            await offlineDb.putOutbox({ ...op, status: 'pending' });
            continue;
          }
          const file = await readLocalFileAsFile(
            op.payload.localPath,
            op.payload.filename,
            op.payload.mimeType,
          );
          if (!file) {
            await offlineDb.putOutbox({
              ...op,
              status: 'error',
              attempts: op.attempts + 1,
              errorMessage: 'El archivo local de la foto ya no está disponible.',
            });
            continue;
          }
          await api.uploadIssueAttachment(op.projectId, targetId, file, {
            clientId: op.payload.clientId,
          });
          await deleteLocalFile(op.payload.localPath);
          await offlineDb.deleteOutbox(op.id);
          touchedProjects.add(op.projectId);
          syncedCount += 1;
        }
        markServerReachable(true);
      } catch (err) {
        if (isNetworkError(err)) {
          markServerReachable(false);
          await offlineDb.putOutbox({
            ...op,
            status: 'pending',
            attempts: op.attempts + 1,
          });
          lastMessage = 'Sincronización pausada: sin conexión con el servidor.';
          break;
        }
        await offlineDb.putOutbox({
          ...op,
          status: 'error',
          attempts: op.attempts + 1,
          errorMessage: err instanceof Error ? err.message : 'Error al sincronizar',
        });
      }
    }

    // Refrescar manifiestos locales de las obras sincronizadas
    const syncedList = [...touchedProjects];
    for (const pid of syncedList) {
      try {
        const fresh = await api.getOfflineManifest(pid);
        await offlineDb.saveManifest({ projectId: pid, ...fresh });
      } catch {
        // Ignore if connection dropped right after sync
      }
    }

    if (syncedCount > 0) {
      lastSyncedAt = new Date().toISOString();
      lastMessage = `${syncedCount} cambio(s) sincronizado(s) con el servidor.`;
    }
    return emitStatus(syncedList);
  } finally {
    syncing = false;
    await emitStatus([...touchedProjects]);
  }
}

export async function createIssueWithOfflineSupport(
  projectId: string,
  payload: Parameters<typeof queueCreateIssueOffline>[1],
  photos: File[],
  user: AuthUser,
): Promise<{ mode: 'online'; issue: ServerIncidencia } | { mode: 'offline'; localIssueId: string; localCode: string }> {
  const clientId = makeClientId();
  if (isOnline()) {
    try {
      const res = await api.createIssue(projectId, { ...payload, clientId });
      for (const photo of photos) {
        try {
          await api.uploadIssueAttachment(projectId, res.issue.id, photo, { clientId: makeClientId() });
        } catch (photoErr) {
          if (isNetworkError(photoErr)) {
            await queueIssueAttachmentOffline(projectId, res.issue.id, photo);
          } else {
            throw photoErr;
          }
        }
      }
      return { mode: 'online', issue: res.issue };
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      markServerReachable(false);
    }
  }
  const queued = await queueCreateIssueOffline(projectId, payload, photos, user);
  return { mode: 'offline', ...queued };
}

const NEXT_STATUS_BY_ACTION: Record<IncidenciaAccion, IncidenciaEstado | null> = {
  enviar: 'asignada',
  comentar: null,
  lista_revision: 'lista_revision',
  aprobar: 'cerrada',
  devolver: 'asignada',
  reabrir: 'asignada',
};

/** Combina las incidencias del servidor/caché con las operaciones pendientes de la cola offline. */
export async function mergeIssuesWithOutbox(
  projectId: string,
  baseIssues: ServerIncidencia[],
): Promise<ServerIncidencia[]> {
  const ops = await offlineDb.listOutbox(projectId);
  if (ops.length === 0) return baseIssues;

  const map = new Map<string, ServerIncidencia>();
  for (const item of baseIssues) {
    map.set(item.id, {
      ...item,
      eventos: [...item.eventos],
      adjuntos: [...item.adjuntos],
    });
  }

  for (const op of ops) {
    if (op.type === 'create_issue') {
      const p = op.payload;
      map.set(p.localIssueId, {
        id: p.localIssueId,
        codigo: p.localCode,
        recordType: p.recordType,
        titulo: p.titulo,
        descripcion: p.descripcion,
        disciplina: p.disciplina,
        prioridad: p.prioridad,
        estado: 'abierta',
        responsable: p.responsable,
        assignedGroupId: p.assignedGroupId,
        assignedUserId: p.assignedUserId,
        plazo: p.plazo,
        creadaPor: p.createdByName,
        creadaEn: p.createdAt,
        documentRevisionId: p.documentRevisionId,
        archivo: p.archivo,
        revision: p.revision,
        elemento: p.elemento,
        vista: p.vista,
        eventos: [
          {
            id: `ev-${op.id}`,
            fecha: p.createdAt,
            autor: p.createdByName,
            tipo: 'creada',
            a: 'abierta',
          },
        ],
        adjuntos: [],
        pendingSync: true,
        syncError: op.status === 'error' ? op.errorMessage : undefined,
      });
    } else if (op.type === 'issue_action') {
      const p = op.payload;
      const target = map.get(p.issueId);
      if (!target) continue;
      const prevStatus = target.estado;
      const nextStatus = NEXT_STATUS_BY_ACTION[p.accion];
      if (nextStatus) target.estado = nextStatus;
      target.eventos.push({
        id: `ev-${op.id}`,
        fecha: p.createdAt,
        autor: p.authorName,
        tipo: p.accion === 'comentar' ? 'comentario' : 'accion',
        accion: p.accion === 'comentar' ? undefined : p.accion,
        de: p.accion === 'comentar' ? undefined : prevStatus,
        a: p.accion === 'comentar' ? undefined : target.estado,
        texto: p.texto || undefined,
      });
      target.pendingSync = true;
      if (op.status === 'error' && op.errorMessage) target.syncError = op.errorMessage;
    } else if (op.type === 'upload_attachment') {
      const p = op.payload;
      const target = map.get(p.issueId);
      if (!target) continue;
      target.adjuntos.push({
        id: `local-att-${p.clientId}`,
        filename: p.filename,
        mimeType: p.mimeType,
        sizeBytes: p.sizeBytes,
        createdAt: p.createdAt,
        url: '',
        localPath: p.localPath,
        pendingSync: true,
      });
      target.pendingSync = true;
      if (op.status === 'error' && op.errorMessage) target.syncError = op.errorMessage;
    }
  }

  return [...map.values()].sort((a, b) => b.creadaEn.localeCompare(a.creadaEn));
}

