import type { ProjectDocument, ProjectSummary } from './api';
import { offlineDb, type OutboxOperation } from './offline/db';
import {
  cancelActiveDownload,
  downloadDocumentOffline,
  downloadLevelOffline,
  downloadProjectOffline,
  formatBytes,
  getCurrentRevision,
  getDownloadProgress,
  getProjectOfflineStats,
  onDownloadProgress,
  removeDocumentDownload,
  removeProjectDownloads,
  type DownloadProgress,
} from './offline/downloadManager';
import {
  getConnectivityState,
  getServerUrl,
  isNativeApp,
  onNetworkChange,
  setServerUrl,
  testServerConnection,
} from './offline/platform';
import {
  discardOutboxItem,
  getSyncStatus,
  onSyncStatusChange,
  retryErroredOutbox,
  syncOutbox,
  type SyncStatus,
} from './offline/syncEngine';

export type MobileTab = 'hub' | '2d' | '3d' | 'issues' | 'offline';

export interface MobileUiHooks {
  getActiveProject: () => ProjectSummary | null;
  getProjectDocuments: () => ProjectDocument[];
  onDownloadsUpdated: () => Promise<void> | void;
  onSyncCompleted: (projectIds: string[]) => Promise<void> | void;
  onSelectMobileTab: (tab: MobileTab) => void;
  onStatusToast: (msg: string) => void;
}

export interface MobileUiController {
  openOfflineModal: () => Promise<void>;
  closeOfflineModal: () => void;
  refreshIndicators: () => Promise<void>;
  setMobileNavVisible: (visible: boolean) => void;
  setActiveMobileTab: (tab: MobileTab) => void;
  setIssuesBadgeCount: (count: number) => void;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Falta el elemento #${id}`);
  return node as T;
}

function describeOutboxOp(op: OutboxOperation): { title: string; meta: string } {
  if (op.type === 'create_issue') {
    return {
      title: `Nueva ${op.payload.recordType}: ${op.payload.titulo}`,
      meta: `${op.payload.localCode} · ${op.payload.disciplina}`,
    };
  }
  if (op.type === 'upload_attachment') {
    return {
      title: `Foto adjunta: ${op.payload.filename}`,
      meta: formatBytes(op.payload.sizeBytes),
    };
  }
  return {
    title: `Acción (${op.payload.accion})`,
    meta: op.payload.texto ? op.payload.texto.slice(0, 60) : 'Cambio de estado',
  };
}

export function initMobileAndOfflineUi(hooks: MobileUiHooks): MobileUiController {
  if (isNativeApp()) {
    document.body.classList.add('is-native-app');
  }

  const openOfflineBtn = el<HTMLButtonElement>('open-offline-btn');
  const offlinePillLabel = el<HTMLSpanElement>('offline-pill-label');
  const offlineModal = el<HTMLDivElement>('offline-modal');
  const closeOfflineModalBtn = el<HTMLButtonElement>('close-offline-modal');

  const connBadge = el<HTMLSpanElement>('offline-conn-badge');
  const connDetail = el<HTMLParagraphElement>('offline-conn-detail');
  const serverUrlInput = el<HTMLInputElement>('offline-server-url');
  const saveServerBtn = el<HTMLButtonElement>('offline-save-server');
  const testServerBtn = el<HTMLButtonElement>('offline-test-server');
  const serverMsg = el<HTMLParagraphElement>('offline-server-msg');

  const projectSection = el<HTMLElement>('offline-project-section');
  const projectTitle = el<HTMLHeadingElement>('offline-project-title');
  const projectSummary = el<HTMLParagraphElement>('offline-project-summary');
  const progressBox = el<HTMLDivElement>('offline-progress-box');
  const progressLabel = el<HTMLSpanElement>('offline-progress-label');
  const progressFill = el<HTMLDivElement>('offline-progress-fill');
  const progressDetail = el<HTMLParagraphElement>('offline-progress-detail');
  const cancelDownloadBtn = el<HTMLButtonElement>('offline-cancel-download');
  const downloadAllBtn = el<HTMLButtonElement>('offline-download-all');
  const clearProjectBtn = el<HTMLButtonElement>('offline-clear-project');
  const modelsList = el<HTMLUListElement>('offline-models-list');
  const levelsList = el<HTMLUListElement>('offline-levels-list');

  const outboxSummary = el<HTMLParagraphElement>('offline-outbox-summary');
  const outboxList = el<HTMLUListElement>('offline-outbox-list');
  const syncNowBtn = el<HTMLButtonElement>('offline-sync-now');
  const retryErrorsBtn = el<HTMLButtonElement>('offline-retry-errors');

  const mobileBottomNav = el<HTMLElement>('mobile-bottom-nav');
  const mobileNavButtons = Array.from(
    mobileBottomNav.querySelectorAll<HTMLButtonElement>('[data-mobile-tab]'),
  );
  const mobileIssuesBadge = el<HTMLSpanElement>('mobile-issues-badge');
  const mobileOfflineBadge = el<HTMLSpanElement>('mobile-offline-badge');

  let latestSync: SyncStatus = {
    syncing: false,
    pendingCount: 0,
    errorCount: 0,
    lastSyncedAt: null,
    lastMessage: '',
  };
  let latestProgress: DownloadProgress = getDownloadProgress();

  function renderPills(): void {
    const conn = getConnectivityState();
    const totalQueue = latestSync.pendingCount + latestSync.errorCount;

    openOfflineBtn.classList.toggle('is-offline', !conn.online);
    openOfflineBtn.classList.toggle('has-pending', totalQueue > 0 || latestProgress.active);

    if (latestProgress.active) {
      const pct =
        latestProgress.totalBytes > 0
          ? Math.min(100, Math.round((latestProgress.downloadedBytes / latestProgress.totalBytes) * 100))
          : Math.round((latestProgress.completedFiles / Math.max(1, latestProgress.totalFiles)) * 100);
      offlinePillLabel.textContent = `Bajando ${pct}%`;
    } else if (!conn.online) {
      offlinePillLabel.textContent =
        totalQueue > 0 ? `Sin red · ${totalQueue} pend.` : 'Sin conexión';
    } else if (latestSync.syncing) {
      offlinePillLabel.textContent = 'Sincronizando…';
    } else if (totalQueue > 0) {
      offlinePillLabel.textContent = `${totalQueue} pendiente${totalQueue === 1 ? '' : 's'}`;
    } else {
      offlinePillLabel.textContent = 'Offline';
    }

    if (totalQueue > 0) {
      mobileOfflineBadge.textContent = String(totalQueue);
      mobileOfflineBadge.hidden = false;
    } else if (!conn.online) {
      mobileOfflineBadge.textContent = '!';
      mobileOfflineBadge.hidden = false;
    } else {
      mobileOfflineBadge.hidden = true;
    }
  }

  function renderProgressUi(p: DownloadProgress): void {
    latestProgress = p;
    progressBox.hidden = !p.active;
    downloadAllBtn.disabled = p.active || !getConnectivityState().online;

    if (p.active) {
      const pct =
        p.totalBytes > 0
          ? Math.min(100, Math.round((p.downloadedBytes / p.totalBytes) * 100))
          : Math.round((p.completedFiles / Math.max(1, p.totalFiles)) * 100);
      progressLabel.textContent = `${p.label} (${p.completedFiles}/${p.totalFiles}) · ${pct}%`;
      progressFill.style.width = `${pct}%`;
      progressDetail.textContent = `${formatBytes(p.downloadedBytes)} / ${formatBytes(p.totalBytes)}${
        p.currentFile ? ` · ${p.currentFile}` : ''
      }`;
    }
    renderPills();
  }

  async function renderModalContent(): Promise<void> {
    const conn = getConnectivityState();
    connBadge.textContent = conn.online ? 'En línea' : 'Sin conexión';
    connBadge.style.background = conn.online ? '#1c6b4d' : '#a8422b';
    connBadge.style.color = '#fff';
    connDetail.textContent = conn.online
      ? getServerUrl()
        ? `Conectado a ${getServerUrl()}`
        : 'Conectado al servidor local'
      : 'Operando con archivos y datos descargados en el dispositivo.';

    serverUrlInput.value = getServerUrl();

    // Obra actual
    const proj = hooks.getActiveProject();
    const docs = hooks.getProjectDocuments();
    if (!proj) {
      projectSection.hidden = true;
    } else {
      projectSection.hidden = false;
      projectTitle.textContent = `${proj.code} · ${proj.name}`;
      const stats = await getProjectOfflineStats(proj.id, docs);
      projectSummary.textContent =
        `${stats.downloadedDocs}/${stats.totalDocs} archivos en dispositivo · ` +
        `${formatBytes(stats.downloadedBytes)} de ${formatBytes(stats.totalBytes)}` +
        (stats.outdatedDocs > 0 ? ` · ${stats.outdatedDocs} por actualizar` : '');

      downloadAllBtn.disabled = latestProgress.active || !conn.online || stats.totalDocs === 0;
      clearProjectBtn.disabled = latestProgress.active || stats.downloadedBytes === 0;

      // Modelos 3D
      modelsList.replaceChildren();
      const models = docs.filter((d) => d.kind === 'model_ifc');
      if (models.length === 0) {
        const li = document.createElement('li');
        li.className = 'incid-muted';
        li.textContent = 'Sin modelos IFC en esta obra.';
        modelsList.append(li);
      } else {
        for (const doc of models) {
          const rev = getCurrentRevision(doc);
          const status = stats.statusByDocId.get(doc.id) ?? 'none';
          const li = document.createElement('li');
          li.className = 'offline-list-item';
          const info = document.createElement('div');
          info.className = 'offline-item-info';
          const name = document.createElement('strong');
          name.textContent = doc.title;
          const meta = document.createElement('span');
          meta.className = 'incid-muted';
          meta.textContent = `${rev ? `${rev.label} · ${formatBytes(rev.sizeBytes)}` : 'Sin rev.'} · ${
            status === 'downloaded' ? '✓ En dispositivo' : status === 'outdated' ? '↻ Nueva revisión' : 'Solo en línea'
          }`;
          info.append(name, meta);

          const actions = document.createElement('div');
          actions.className = 'offline-item-actions';
          if (status !== 'downloaded') {
            const dlBtn = document.createElement('button');
            dlBtn.type = 'button';
            dlBtn.className = 'mini-btn mini-btn-primary';
            dlBtn.textContent = status === 'outdated' ? 'Actualizar' : 'Descargar';
            dlBtn.disabled = latestProgress.active || !conn.online;
            dlBtn.addEventListener('click', async () => {
              try {
                await downloadDocumentOffline(proj.id, doc);
                await hooks.onDownloadsUpdated();
                await renderModalContent();
              } catch (e) {
                hooks.onStatusToast(e instanceof Error ? e.message : 'Error descargando modelo.');
              }
            });
            actions.append(dlBtn);
          } else {
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'mini-btn';
            rmBtn.textContent = 'Quitar';
            rmBtn.addEventListener('click', async () => {
              await removeDocumentDownload(proj.id, doc.id);
              await hooks.onDownloadsUpdated();
              await renderModalContent();
            });
            actions.append(rmBtn);
          }
          li.append(info, actions);
          modelsList.append(li);
        }
      }

      // Planos 2D por nivel
      levelsList.replaceChildren();
      if (stats.byLevel.length === 0) {
        const li = document.createElement('li');
        li.className = 'incid-muted';
        li.textContent = 'Sin planos 2D en esta obra.';
        levelsList.append(li);
      } else {
        for (const lvl of stats.byLevel) {
          const allLocal = lvl.downloadedPlans === lvl.totalPlans && lvl.totalPlans > 0;
          const li = document.createElement('li');
          li.className = 'offline-list-item';
          const info = document.createElement('div');
          info.className = 'offline-item-info';
          const name = document.createElement('strong');
          name.textContent = lvl.storey;
          const meta = document.createElement('span');
          meta.className = 'incid-muted';
          meta.textContent =
            `${lvl.downloadedPlans}/${lvl.totalPlans} planos (${formatBytes(lvl.totalBytes)})` +
            (allLocal ? ' · ✓ Listo sin WiFi' : lvl.outdatedPlans > 0 ? ` · ${lvl.outdatedPlans} por actualizar` : '');
          info.append(name, meta);

          const actions = document.createElement('div');
          actions.className = 'offline-item-actions';
          const dlBtn = document.createElement('button');
          dlBtn.type = 'button';
          dlBtn.className = allLocal ? 'mini-btn' : 'mini-btn mini-btn-primary';
          dlBtn.textContent = allLocal ? '✓ Al día' : '↓ Bajar nivel';
          dlBtn.disabled = allLocal || latestProgress.active || !conn.online;
          dlBtn.addEventListener('click', async () => {
            try {
              const res = await downloadLevelOffline(proj.id, lvl.storey, true);
              await hooks.onDownloadsUpdated();
              await renderModalContent();
              hooks.onStatusToast(
                res.failedFiles > 0
                  ? `Nivel ${lvl.storey}: ${res.completedFiles} bajados, ${res.failedFiles} con error.`
                  : `Nivel ${lvl.storey} disponible sin conexión.`,
              );
            } catch (e) {
              hooks.onStatusToast(e instanceof Error ? e.message : 'Error descargando nivel.');
            }
          });
          actions.append(dlBtn);
          li.append(info, actions);
          levelsList.append(li);
        }
      }
    }

    // Cola de sincronización
    const ops = await offlineDb.listOutbox();
    const errOps = ops.filter((o) => o.status === 'error');
    retryErrorsBtn.hidden = errOps.length === 0;
    syncNowBtn.disabled = latestSync.syncing || ops.length === 0 || !conn.online;

    if (ops.length === 0) {
      outboxSummary.textContent = latestSync.lastSyncedAt
        ? `Todo sincronizado · Último sync ${new Date(latestSync.lastSyncedAt).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}`
        : 'Sin cambios pendientes por subir.';
    } else {
      outboxSummary.textContent = `${ops.length} cambio(s) pendiente(s)${
        errOps.length > 0 ? ` (${errOps.length} con error)` : ''
      }. Se suben automáticamente al volver el WiFi.`;
    }

    outboxList.replaceChildren();
    for (const op of ops) {
      const desc = describeOutboxOp(op);
      const li = document.createElement('li');
      li.className = 'offline-list-item';
      const info = document.createElement('div');
      info.className = 'offline-item-info';
      const strong = document.createElement('strong');
      strong.textContent = desc.title;
      const meta = document.createElement('span');
      meta.className = op.status === 'error' ? 'incid-error' : 'incid-muted';
      meta.textContent =
        op.status === 'error'
          ? `Error: ${op.errorMessage || 'no se pudo subir'}`
          : op.status === 'syncing'
            ? 'Subiendo…'
            : `${desc.meta} · Pendiente`;
      info.append(strong, meta);

      const actions = document.createElement('div');
      actions.className = 'offline-item-actions';
      if (op.status === 'error') {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'mini-btn mini-btn-warn';
        del.textContent = 'Descartar';
        del.addEventListener('click', async () => {
          await discardOutboxItem(op.id);
          await renderModalContent();
          await hooks.onDownloadsUpdated();
        });
        actions.append(del);
      }
      li.append(info, actions);
      outboxList.append(li);
    }
  }

  async function openOfflineModal(): Promise<void> {
    serverMsg.hidden = true;
    offlineModal.hidden = false;
    await renderModalContent();
  }

  function closeOfflineModal(): void {
    offlineModal.hidden = true;
  }

  openOfflineBtn.addEventListener('click', () => void openOfflineModal());
  closeOfflineModalBtn.addEventListener('click', closeOfflineModal);
  offlineModal.addEventListener('click', (e) => {
    if (e.target === offlineModal) closeOfflineModal();
  });

  saveServerBtn.addEventListener('click', async () => {
    const saved = await setServerUrl(serverUrlInput.value);
    serverUrlInput.value = saved;
    serverMsg.hidden = false;
    serverMsg.textContent = saved ? `Servidor guardado: ${saved}` : 'Usando origen por defecto.';
    await renderModalContent();
  });

  testServerBtn.addEventListener('click', async () => {
    serverMsg.hidden = false;
    serverMsg.textContent = 'Probando conexión…';
    const res = await testServerConnection(serverUrlInput.value);
    serverMsg.textContent = res.ok
      ? `✓ Conectado (${res.latencyMs} ms)`
      : `✕ ${res.error || 'No se pudo conectar'}`;
    await renderModalContent();
  });

  downloadAllBtn.addEventListener('click', async () => {
    const proj = hooks.getActiveProject();
    if (!proj) return;
    try {
      const res = await downloadProjectOffline(proj.id);
      await hooks.onDownloadsUpdated();
      await renderModalContent();
      hooks.onStatusToast(
        res.cancelled
          ? 'Descarga cancelada.'
          : res.failedFiles > 0
            ? `Descargados ${res.completedFiles}/${res.totalFiles} archivos (${res.failedFiles} con error).`
            : res.totalFiles === 0
              ? 'Toda la obra ya está al día en el dispositivo.'
              : `Obra descargada (${res.completedFiles} archivos listos sin WiFi).`,
      );
    } catch (e) {
      hooks.onStatusToast(e instanceof Error ? e.message : 'No se pudo descargar la obra.');
    }
  });

  cancelDownloadBtn.addEventListener('click', () => cancelActiveDownload());

  clearProjectBtn.addEventListener('click', async () => {
    const proj = hooks.getActiveProject();
    if (!proj) return;
    await removeProjectDownloads(proj.id);
    await hooks.onDownloadsUpdated();
    await renderModalContent();
    hooks.onStatusToast('Archivos locales de esta obra eliminados.');
  });

  syncNowBtn.addEventListener('click', async () => {
    const st = await syncOutbox({ silent: false });
    hooks.onStatusToast(st.lastMessage || 'Sincronización finalizada.');
    await renderModalContent();
  });

  retryErrorsBtn.addEventListener('click', async () => {
    const st = await retryErroredOutbox();
    hooks.onStatusToast(st.lastMessage || 'Reintento completado.');
    await renderModalContent();
  });

  for (const btn of mobileNavButtons) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.mobileTab as MobileTab | undefined;
      if (!tab) return;
      if (tab === 'offline') {
        void openOfflineModal();
      } else {
        closeOfflineModal();
        hooks.onSelectMobileTab(tab);
      }
    });
  }

  onDownloadProgress((p) => {
    renderProgressUi(p);
    if (!p.active && !offlineModal.hidden) {
      void renderModalContent();
    }
  });

  onSyncStatusChange((st, syncedProjectIds) => {
    latestSync = st;
    renderPills();
    if (!offlineModal.hidden) void renderModalContent();
    if (syncedProjectIds && syncedProjectIds.length > 0) {
      void hooks.onSyncCompleted(syncedProjectIds);
    }
  });

  onNetworkChange(() => {
    renderPills();
    if (!offlineModal.hidden) void renderModalContent();
  });

  return {
    openOfflineModal,
    closeOfflineModal,
    refreshIndicators: async () => {
      latestSync = await getSyncStatus();
      renderPills();
      if (!offlineModal.hidden) await renderModalContent();
    },
    setMobileNavVisible: (visible: boolean) => {
      mobileBottomNav.hidden = !visible;
      document.body.classList.toggle('has-mobile-nav', visible);
    },
    setActiveMobileTab: (tab: MobileTab) => {
      for (const btn of mobileNavButtons) {
        const active = btn.dataset.mobileTab === tab;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-current', active ? 'page' : 'false');
      }
    },
    setIssuesBadgeCount: (count: number) => {
      mobileIssuesBadge.textContent = String(count);
      mobileIssuesBadge.hidden = count <= 0;
    },
  };
}
