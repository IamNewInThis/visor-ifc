import { api, type DocumentRevisionInfo, type ProjectDocument } from '../api';
import {
  offlineDb,
  type DownloadedRevisionRecord,
  type ProjectOfflineManifest,
} from './db';
import {
  buildRevisionLocalPath,
  deleteLocalFile,
  downloadUrlToLocalFile,
  localFileExists,
  mimeForFormat,
  readLocalFileAsFile,
} from './fileStore';

export interface DownloadProgress {
  active: boolean;
  projectId: string | null;
  label: string;
  totalFiles: number;
  completedFiles: number;
  failedFiles: number;
  totalBytes: number;
  downloadedBytes: number;
  currentFile: string;
  cancelled: boolean;
  lastError?: string;
}

export type DocDownloadStatus = 'none' | 'downloaded' | 'outdated';

export interface ProjectOfflineStats {
  totalDocs: number;
  downloadedDocs: number;
  outdatedDocs: number;
  totalBytes: number;
  downloadedBytes: number;
  modelsTotal: number;
  modelsDownloaded: number;
  plansTotal: number;
  plansDownloaded: number;
  byLevel: Array<{
    storey: string;
    totalPlans: number;
    downloadedPlans: number;
    outdatedPlans: number;
    totalBytes: number;
    downloadedBytes: number;
  }>;
  statusByDocId: Map<string, DocDownloadStatus>;
}

const IDLE_PROGRESS: DownloadProgress = {
  active: false,
  projectId: null,
  label: '',
  totalFiles: 0,
  completedFiles: 0,
  failedFiles: 0,
  totalBytes: 0,
  downloadedBytes: 0,
  currentFile: '',
  cancelled: false,
};

let currentProgress: DownloadProgress = { ...IDLE_PROGRESS };
let currentAbort: AbortController | null = null;

type ProgressListener = (progress: DownloadProgress) => void;
const listeners = new Set<ProgressListener>();

function emitProgress(): void {
  const copy = { ...currentProgress };
  for (const fn of listeners) {
    try {
      fn(copy);
    } catch {
      // ignore
    }
  }
}

export function onDownloadProgress(fn: ProgressListener): () => void {
  listeners.add(fn);
  fn({ ...currentProgress });
  return () => listeners.delete(fn);
}

export function getDownloadProgress(): DownloadProgress {
  return { ...currentProgress };
}

export function cancelActiveDownload(): void {
  if (!currentAbort) return;
  currentProgress.cancelled = true;
  currentAbort.abort();
  emitProgress();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getCurrentRevision(doc: ProjectDocument): DocumentRevisionInfo | null {
  if (doc.revisions.length === 0) return null;
  return doc.revisions.find((r) => r.id === doc.currentRevisionId) ?? doc.revisions[0];
}

export async function isRevisionDownloadedLocally(revisionId: string): Promise<boolean> {
  const rec = await offlineDb.getDownload(revisionId);
  if (!rec) return false;
  return localFileExists(rec.localPath);
}

export async function loadRevisionFromLocal(revisionId: string): Promise<File | null> {
  const rec = await offlineDb.getDownload(revisionId);
  if (!rec) return null;
  const file = await readLocalFileAsFile(rec.localPath, rec.filename, rec.mimeType);
  if (!file) {
    // Registro huérfano: limpiar del índice
    await offlineDb.deleteDownload(revisionId);
    return null;
  }
  return file;
}

export async function refreshProjectManifest(projectId: string): Promise<ProjectOfflineManifest> {
  const manifest = await api.getOfflineManifest(projectId);
  const full: ProjectOfflineManifest = {
    projectId,
    ...manifest,
  };
  await offlineDb.saveManifest(full);
  return full;
}

interface DownloadTask {
  projectId: string;
  doc: ProjectDocument;
  rev: DocumentRevisionInfo;
}

async function runDownloadBatch(projectId: string, label: string, docs: ProjectDocument[]): Promise<DownloadProgress> {
  if (currentProgress.active) {
    throw new Error('Ya hay una descarga en curso. Espera a que termine o cancélala primero.');
  }

  const existing = await offlineDb.listDownloads(projectId);
  const byRevId = new Map<string, DownloadedRevisionRecord>();
  const byDocId = new Map<string, DownloadedRevisionRecord[]>();
  for (const rec of existing) {
    byRevId.set(rec.revisionId, rec);
    const list = byDocId.get(rec.documentId);
    if (list) list.push(rec);
    else byDocId.set(rec.documentId, [rec]);
  }

  const tasks: DownloadTask[] = [];
  for (const doc of docs) {
    const rev = getCurrentRevision(doc);
    if (!rev) continue;
    const cached = byRevId.get(rev.id);
    if (cached && cached.sha256 === rev.sha256 && (await localFileExists(cached.localPath))) {
      continue; // Ya está descargado e íntegro
    }
    tasks.push({ projectId, doc, rev });
  }

  if (tasks.length === 0) {
    currentProgress = {
      ...IDLE_PROGRESS,
      projectId,
      label: `${label}: todo al día`,
    };
    emitProgress();
    return { ...currentProgress };
  }

  const totalBytes = tasks.reduce((sum, t) => sum + Math.max(0, t.rev.sizeBytes), 0);
  const abort = new AbortController();
  currentAbort = abort;

  currentProgress = {
    active: true,
    projectId,
    label,
    totalFiles: tasks.length,
    completedFiles: 0,
    failedFiles: 0,
    totalBytes,
    downloadedBytes: 0,
    currentFile: tasks[0].rev.filename,
    cancelled: false,
  };
  emitProgress();

  // Track in-flight byte progress per task
  const taskLoaded = new Map<string, number>();
  const updateTotalLoaded = () => {
    let sum = 0;
    for (const v of taskLoaded.values()) sum += v;
    currentProgress.downloadedBytes = sum;
    emitProgress();
  };

  const downloadOne = async (task: DownloadTask) => {
    if (abort.signal.aborted) return;
    const { doc, rev } = task;
    const localPath = buildRevisionLocalPath(projectId, rev.id, doc.format);
    const mimeType = mimeForFormat(doc.format);
    currentProgress.currentFile = doc.title || rev.filename;
    emitProgress();

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (abort.signal.aborted) return;
      try {
        const res = await downloadUrlToLocalFile({
          apiPath: `/api/projects/${projectId}/revisions/${rev.id}/file`,
          localPath,
          mimeType,
          expectedSizeBytes: rev.sizeBytes,
          signal: abort.signal,
          onProgress: (loaded) => {
            taskLoaded.set(rev.id, loaded);
            updateTotalLoaded();
          },
        });
        taskLoaded.set(rev.id, res.sizeBytes);

        const rec: DownloadedRevisionRecord = {
          revisionId: rev.id,
          projectId,
          documentId: doc.id,
          kind: doc.kind,
          format: doc.format,
          filename: rev.filename,
          mimeType,
          sizeBytes: res.sizeBytes,
          sha256: rev.sha256,
          localPath,
          downloadedAt: new Date().toISOString(),
        };
        await offlineDb.putDownload(rec);

        // Limpiar revisiones viejas del mismo documento recién reemplazadas
        for (const oldRec of byDocId.get(doc.id) ?? []) {
          if (oldRec.revisionId !== rev.id) {
            await deleteLocalFile(oldRec.localPath);
            await offlineDb.deleteDownload(oldRec.revisionId);
          }
        }

        currentProgress.completedFiles += 1;
        updateTotalLoaded();
        return;
      } catch (err) {
        if (abort.signal.aborted) return;
        lastErr = err;
        await new Promise((r) => window.setTimeout(r, 500 * (attempt + 1)));
      }
    }

    currentProgress.failedFiles += 1;
    currentProgress.lastError =
      lastErr instanceof Error ? lastErr.message : `No se pudo descargar ${rev.filename}`;
    emitProgress();
  };

  // Planos 2D (1–2 MB): concurrencia de 3; modelos IFC (hasta 50 MB): secuencial de a 1
  const planTasks = tasks.filter((t) => t.doc.kind === 'plan_2d');
  const modelTasks = tasks.filter((t) => t.doc.kind === 'model_ifc');

  try {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, planTasks.length) }, async () => {
      while (cursor < planTasks.length && !abort.signal.aborted) {
        const idx = cursor++;
        await downloadOne(planTasks[idx]);
      }
    });
    await Promise.all(workers);

    for (const mt of modelTasks) {
      if (abort.signal.aborted) break;
      await downloadOne(mt);
    }
  } finally {
    currentAbort = null;
    currentProgress = {
      ...currentProgress,
      active: false,
      currentFile: '',
    };
    emitProgress();
  }

  return { ...currentProgress };
}

export async function downloadProjectOffline(projectId: string): Promise<DownloadProgress> {
  const manifest = await refreshProjectManifest(projectId);
  return runDownloadBatch(projectId, `Obra ${manifest.project.name}`, manifest.documents);
}

export async function downloadLevelOffline(
  projectId: string,
  storey: string,
  includeModels = true,
): Promise<DownloadProgress> {
  const manifest = await refreshProjectManifest(projectId);
  const normalized = storey.trim();
  const selected = manifest.documents.filter((d) => {
    if (d.kind === 'model_ifc') return includeModels;
    const docStorey = d.storey.trim() || 'Sin nivel';
    return docStorey === (normalized || 'Sin nivel');
  });
  return runDownloadBatch(projectId, `Nivel ${normalized || 'Sin nivel'}`, selected);
}

export async function downloadDocumentOffline(
  projectId: string,
  doc: ProjectDocument,
): Promise<DownloadProgress> {
  // Asegurar que el manifiesto también esté al día en segundo plano si es posible
  await refreshProjectManifest(projectId).catch(() => undefined);
  return runDownloadBatch(projectId, doc.title, [doc]);
}

export async function removeDocumentDownload(projectId: string, documentId: string): Promise<void> {
  const downloads = await offlineDb.listDownloads(projectId);
  for (const rec of downloads) {
    if (rec.documentId !== documentId) continue;
    await deleteLocalFile(rec.localPath);
    await offlineDb.deleteDownload(rec.revisionId);
  }
}

export async function removeProjectDownloads(projectId: string): Promise<void> {
  const downloads = await offlineDb.listDownloads(projectId);
  for (const rec of downloads) {
    await deleteLocalFile(rec.localPath);
    await offlineDb.deleteDownload(rec.revisionId);
  }
}

export async function getProjectOfflineStats(
  projectId: string,
  docs: ProjectDocument[],
): Promise<ProjectOfflineStats> {
  const downloads = await offlineDb.listDownloads(projectId);
  const byRevId = new Map<string, DownloadedRevisionRecord>();
  const byDocId = new Map<string, DownloadedRevisionRecord[]>();
  for (const rec of downloads) {
    byRevId.set(rec.revisionId, rec);
    const list = byDocId.get(rec.documentId);
    if (list) list.push(rec);
    else byDocId.set(rec.documentId, [rec]);
  }

  let downloadedDocs = 0;
  let outdatedDocs = 0;
  let totalBytes = 0;
  let downloadedBytes = 0;
  let modelsTotal = 0;
  let modelsDownloaded = 0;
  let plansTotal = 0;
  let plansDownloaded = 0;

  const statusByDocId = new Map<string, DocDownloadStatus>();
  const levelMap = new Map<
    string,
    {
      storey: string;
      totalPlans: number;
      downloadedPlans: number;
      outdatedPlans: number;
      totalBytes: number;
      downloadedBytes: number;
    }
  >();

  for (const doc of docs) {
    const rev = getCurrentRevision(doc);
    const revSize = rev?.sizeBytes ?? 0;
    totalBytes += revSize;

    const currentLocal = rev ? byRevId.get(rev.id) : undefined;
    const anyOldLocal = (byDocId.get(doc.id) ?? []).length > 0;

    let status: DocDownloadStatus = 'none';
    if (currentLocal && rev && currentLocal.sha256 === rev.sha256) {
      status = 'downloaded';
      downloadedDocs += 1;
      downloadedBytes += currentLocal.sizeBytes;
    } else if (anyOldLocal) {
      status = 'outdated';
      outdatedDocs += 1;
      downloadedBytes += (byDocId.get(doc.id) ?? []).reduce((s, r) => s + r.sizeBytes, 0);
    }
    statusByDocId.set(doc.id, status);

    if (doc.kind === 'model_ifc') {
      modelsTotal += 1;
      if (status === 'downloaded') modelsDownloaded += 1;
    } else {
      plansTotal += 1;
      if (status === 'downloaded') plansDownloaded += 1;
      const storey = doc.storey.trim() || 'Sin nivel';
      let bucket = levelMap.get(storey);
      if (!bucket) {
        bucket = {
          storey,
          totalPlans: 0,
          downloadedPlans: 0,
          outdatedPlans: 0,
          totalBytes: 0,
          downloadedBytes: 0,
        };
        levelMap.set(storey, bucket);
      }
      bucket.totalPlans += 1;
      bucket.totalBytes += revSize;
      if (status === 'downloaded') {
        bucket.downloadedPlans += 1;
        bucket.downloadedBytes += currentLocal?.sizeBytes ?? revSize;
      } else if (status === 'outdated') {
        bucket.outdatedPlans += 1;
      }
    }
  }

  return {
    totalDocs: docs.length,
    downloadedDocs,
    outdatedDocs,
    totalBytes,
    downloadedBytes,
    modelsTotal,
    modelsDownloaded,
    plansTotal,
    plansDownloaded,
    byLevel: [...levelMap.values()].sort((a, b) => a.storey.localeCompare(b.storey, 'es')),
    statusByDocId,
  };
}
