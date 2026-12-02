import './style.css';
import { IfcViewer, type IfcSelection } from './ifcViewer';
import { MAX_ZOOM, MIN_ZOOM, PdfViewer } from './pdfViewer';
import {
  isValidCalibration,
  planPointErrorMeters,
  planToWorld,
  precisionLabel,
  worldToPlan,
  type PlanCalibration,
  type Point2D,
  type Point3D,
} from './planSync';
import {
  FIELD_STOREY,
  FIELD_TYPE,
  computeColorMap,
  computeVisibleIds,
  countActiveFilters,
  createEmptyFilterState,
  decodeFilterFromHash,
  encodeFilterToHash,
  getElementFieldValue,
  matchesFilter,
  type FilterState,
  type IfcElementInfo,
} from './ifcFilter';
import {
  ACCIONES,
  DISCIPLINAS,
  ESTADO_LABEL,
  accionesDisponibles,
  filtrarIncidencias,
  incidenciasDeElemento,
  toCsv,
  type FiltroIncidencias,
  type Incidencia,
  type IncidenciaAccion,
  type IncidenciaElemento,
  type IncidenciaEstado,
  type IncidenciaPrioridad,
  type IncidenciaRol,
  type IncidenciaVista,
} from './incidencias';
import {
  api,
  fetchAuthenticatedMediaUrl,
  type AuthUser,
  type ProjectAccess,
  type ProjectDocument,
  type ProjectGroup,
  type ProjectSummary,
  type ProjectUser,
  type ServerIncidencia,
  type ServerSavedFilter,
  type PlanCatalog,
} from './api';
import { createGroupsModalController } from './groupsUi';
import { initMobileAndOfflineUi, type MobileTab } from './mobileUi';
import { capturePhoto, compressImageFile } from './offline/camera';
import { offlineDb } from './offline/db';
import {
  downloadDocumentOffline,
  formatBytes,
  getCurrentRevision,
  getProjectOfflineStats,
  loadRevisionFromLocal,
  type DocDownloadStatus,
} from './offline/downloadManager';
import { getLocalFileDisplayUrl } from './offline/fileStore';
import {
  getCachedUser,
  getServerUrl,
  initPlatform,
  isMobileLayout,
  isNativeApp,
  isNetworkError,
  isOnline,
  markServerReachable,
  setAuthToken,
  setCachedUser,
  setServerUrl,
  testServerConnection,
} from './offline/platform';
import {
  bindAutoSync,
  createIssueWithOfflineSupport,
  mergeIssuesWithOutbox,
  queueIssueActionOffline,
  queueIssueAttachmentOffline,
  syncOutbox,
} from './offline/syncEngine';

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Falta el elemento ${id}`);
  return found as T;
}

// Topbar & auth
const topbarControls = el<HTMLElement>('topbar-controls');
const projectSwitcher = el<HTMLElement>('project-switcher');
const openHubBtn = el<HTMLButtonElement>('open-hub-btn');
const projectSelect = el<HTMLSelectElement>('project-select');
const openSettingsBtn = el<HTMLButtonElement>('open-settings-btn');
const workspaceEl = el<HTMLElement>('workspace');
const inspectorPanel = el<HTMLElement>('inspector-panel');
const projectsHub = el<HTMLElement>('projects-hub');
const hubTitle = el<HTMLElement>('hub-title');
const hubSearch = el<HTMLInputElement>('hub-search');
const hubNewProjectBtn = el<HTMLButtonElement>('hub-new-project-btn');
const hubGrid = el<HTMLElement>('hub-grid');
const hubEmpty = el<HTMLElement>('hub-empty');
const SESSION_PROJECT_KEY = 'visor-ifc:active-project';
const VIEW_MODE_KEY = 'visor-ifc:view-mode';
type ViewMode = '3d' | '2d' | 'split';
const viewModeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view-mode]'));

const togglePlansDrawerBtn = el<HTMLButtonElement>('toggle-plans-drawer');
const calibratePlanBtn = el<HTMLButtonElement>('calibrate-plan-btn');
const calibBanner = el<HTMLElement>('calib-banner');
const calibBannerText = el<HTMLElement>('calib-banner-text');
const calibClearBtn = el<HTMLButtonElement>('calib-clear-btn');
const calibCancelBtn = el<HTMLButtonElement>('calib-cancel-btn');
const plansDrawer = el<HTMLElement>('plans-drawer');

let activePlanDocId: string | null = null;
let activePlanCalibration: PlanCalibration | null = null;
type CalibStep = 'A_2D' | 'A_3D' | 'B_2D' | 'B_3D' | 'C_2D' | 'C_3D' | 'CONFIRM';
interface CalibDraft {
  storey: string;
  levelY: number;
  p1_2d?: Point2D;
  p1_3d?: Point3D;
  p2_2d?: Point2D;
  p2_3d?: Point3D;
  c_2d?: Point2D;
  c_3d?: Point3D;
  precisionM?: number;
}
let calibStep: CalibStep | null = null;
let calibDraft: CalibDraft | null = null;
const closePlansDrawerBtn = el<HTMLButtonElement>('close-plans-drawer');
const plansTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-plans-group]'));
const plansSearch = el<HTMLInputElement>('plans-search');
const plansUploadDest = el<HTMLElement>('plans-upload-dest');
const uploadPlanStorey = el<HTMLSelectElement>('upload-plan-storey');
const uploadPlanFolder = el<HTMLSelectElement>('upload-plan-folder');
const plansTree = el<HTMLElement>('plans-tree');
let plansGroupMode: 'storey' | 'discipline' = 'storey';
let planCatalog: PlanCatalog | null = null;

const catDiscList = el<HTMLUListElement>('cat-disc-list');
const catDiscForm = el<HTMLFormElement>('cat-disc-form');
const catDiscName = el<HTMLInputElement>('cat-disc-name');
const catLevelList = el<HTMLUListElement>('cat-level-list');
const catLevelForm = el<HTMLFormElement>('cat-level-form');
const catLevelName = el<HTMLInputElement>('cat-level-name');
const catError = el<HTMLElement>('cat-error');

const planEditModal = el<HTMLElement>('plan-edit-modal');
const closePlanEdit = el<HTMLButtonElement>('close-plan-edit');
const planEditForm = el<HTMLFormElement>('plan-edit-form');
const peTitle = el<HTMLElement>('pe-title');
const peStorey = el<HTMLSelectElement>('pe-storey');
const peDiscipline = el<HTMLSelectElement>('pe-discipline');
const peError = el<HTMLElement>('pe-error');
const peDelete = el<HTMLButtonElement>('pe-delete');
let planEditDocId: string | null = null;
const currentUserLabel = el<HTMLElement>('current-user-label');
const logoutBtn = el<HTMLButtonElement>('logout-btn');

const authOverlay = el<HTMLElement>('auth-overlay');
const authTitle = el<HTMLElement>('auth-title');
const loginForm = el<HTMLFormElement>('login-form');
const loginServerBox = el<HTMLElement>('login-server-box');
const loginServerUrl = el<HTMLInputElement>('login-server-url');
const loginServerTest = el<HTMLButtonElement>('login-server-test');
const loginServerStatus = el<HTMLElement>('login-server-status');
const loginEmail = el<HTMLInputElement>('login-email');
const loginPassword = el<HTMLInputElement>('login-password');
const loginError = el<HTMLElement>('login-error');
const formPhotoCamera = el<HTMLButtonElement>('form-photo-camera');
const formPhotoGallery = el<HTMLButtonElement>('form-photo-gallery');
const formPhotosPreview = el<HTMLElement>('form-photos-preview');
const inviteForm = el<HTMLFormElement>('invite-form');
const inviteContext = el<HTMLElement>('invite-context');
const inviteName = el<HTMLInputElement>('invite-name');
const invitePassword = el<HTMLInputElement>('invite-password');
const inviteError = el<HTMLElement>('invite-error');

const settingsModal = el<HTMLElement>('settings-modal');
const closeSettingsModal = el<HTMLButtonElement>('close-settings-modal');
const settingsTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]'));
const settingsPanels = Array.from(document.querySelectorAll<HTMLElement>('[data-settings-panel]'));
const settingsTabNuevaObra = el<HTMLButtonElement>('settings-tab-nueva-obra');
const obraSummary = el<HTMLElement>('obra-summary');
const obraReadonlyNote = el<HTMLElement>('obra-readonly-note');
const editProjectForm = el<HTMLFormElement>('edit-project-form');
const epName = el<HTMLInputElement>('ep-name');
const epCode = el<HTMLInputElement>('ep-code');
const epDesc = el<HTMLTextAreaElement>('ep-desc');
const epError = el<HTMLElement>('ep-error');
const epSubmit = el<HTMLButtonElement>('ep-submit');
const newProjectForm = el<HTMLFormElement>('new-project-form');
const projName = el<HTMLInputElement>('proj-name');
const projCode = el<HTMLInputElement>('proj-code');
const projDesc = el<HTMLTextAreaElement>('proj-desc');
const projError = el<HTMLElement>('proj-error');

// Visor 3D y 2D
const ifcInput = el<HTMLInputElement>('ifc-file');
const planInput = el<HTMLInputElement>('plan-file');
const uploadIfcLabel = el<HTMLElement>('upload-ifc-label');
const uploadPlanLabel = el<HTMLElement>('upload-plan-label');
const savedIfcSelect = el<HTMLSelectElement>('saved-ifc-select');
const savedPlanSelect = el<HTMLSelectElement>('saved-plan-select');
const modelEmpty = el<HTMLElement>('model-empty');
const planEmpty = el<HTMLElement>('plan-empty');
const ifcStatus = el<HTMLElement>('ifc-status');
const planStatus = el<HTMLElement>('plan-status');
const pdfCanvas = el<HTMLCanvasElement>('pdf-canvas');
const cadCanvas = el<HTMLElement>('cad-canvas');
const pdfControls = el<HTMLElement>('pdf-controls');
const cadHint = el<HTMLElement>('cad-hint');
const details = el<HTMLElement>('element-details');
const selectionActions = el<HTMLElement>('selection-actions');
const elementProperties = el<HTMLElement>('element-properties');
const prevPage = el<HTMLButtonElement>('prev-page');
const nextPage = el<HTMLButtonElement>('next-page');
const zoomOut = el<HTMLButtonElement>('zoom-out');
const zoomIn = el<HTMLButtonElement>('zoom-in');
const lookMode = el<HTMLButtonElement>('look-mode');
const modelHint = el<HTMLElement>('model-hint');

// Filtros BIM
const toggleFiltersBtn = el<HTMLButtonElement>('toggle-filters');
const copyViewLinkBtn = el<HTMLButtonElement>('copy-view-link');
const filterDrawer = el<HTMLElement>('filter-drawer');
const closeFiltersBtn = el<HTMLButtonElement>('close-filters');
const filterSummary = el<HTMLElement>('filter-summary');
const filterSearch = el<HTMLInputElement>('filter-search');
const btnIsolate = el<HTMLButtonElement>('btn-isolate');
const btnHide = el<HTMLButtonElement>('btn-hide');
const btnShowAll = el<HTMLButtonElement>('btn-show-all');
const btnClearFilters = el<HTMLButtonElement>('btn-clear-filters');
const colorizeSelect = el<HTMLSelectElement>('colorize-select');
const colorizeLegend = el<HTMLUListElement>('colorize-legend');
const advField = el<HTMLSelectElement>('adv-field');
const advValue = el<HTMLSelectElement>('adv-value');
const advAdd = el<HTMLButtonElement>('adv-add');
const activeRulesEl = el<HTMLElement>('active-rules');
const filterTypesEl = el<HTMLElement>('filter-types');
const filterStoreysEl = el<HTMLElement>('filter-storeys');
const saveFilterName = el<HTMLInputElement>('save-filter-name');
const saveFilterScope = el<HTMLSelectElement>('save-filter-scope');
const saveFilterGroup = el<HTMLSelectElement>('save-filter-group');
const saveFilterBtn = el<HTMLButtonElement>('save-filter-btn');
const savedFiltersList = el<HTMLUListElement>('saved-filters-list');

const selIsolateBtn = el<HTMLButtonElement>('sel-isolate');
const selHideBtn = el<HTMLButtonElement>('sel-hide');
const selFilterTypeBtn = el<HTMLButtonElement>('sel-filter-type');
const selFilterStoreyBtn = el<HTMLButtonElement>('sel-filter-storey');
const selCrearBtn = el<HTMLButtonElement>('sel-crear-incidencia');
const selIncidInfo = el<HTMLElement>('sel-incidencias-info');

// Incidencias
const incidenciasToggle = el<HTMLButtonElement>('toggle-incidencias');
const incidenciasDrawer = el<HTMLElement>('incidencias-drawer');
const closeIncidenciasBtn = el<HTMLButtonElement>('close-incidencias');
const incidenciasSummary = el<HTMLElement>('incidencias-summary');
const incidSessionInfo = el<HTMLElement>('incid-session-info');
const incidViewList = el<HTMLElement>('incid-view-list');
const incidViewForm = el<HTMLElement>('incid-view-form');
const incidViewDetail = el<HTMLElement>('incid-view-detail');
const incidNewBtn = el<HTMLButtonElement>('incid-new');
const incidSearch = el<HTMLInputElement>('incid-search');
const incidFEstado = el<HTMLSelectElement>('incid-f-estado');
const incidFDisciplina = el<HTMLSelectElement>('incid-f-disciplina');
const incidFResponsable = el<HTMLSelectElement>('incid-f-responsable');
const incidFNivel = el<HTMLSelectElement>('incid-f-nivel');
const incidExportBtn = el<HTMLButtonElement>('incid-export');
const incidList = el<HTMLUListElement>('incid-list');
const formElemento = el<HTMLElement>('form-elemento');
const formRecordType = el<HTMLSelectElement>('form-record-type');
const formTitulo = el<HTMLInputElement>('form-titulo');
const formDescripcion = el<HTMLTextAreaElement>('form-descripcion');
const formDisciplina = el<HTMLSelectElement>('form-disciplina');
const formPrioridad = el<HTMLSelectElement>('form-prioridad');
const formGroup = el<HTMLSelectElement>('form-group');
const formUser = el<HTMLSelectElement>('form-user');
const formPlazo = el<HTMLInputElement>('form-plazo');
const formError = el<HTMLElement>('form-error');
const formSave = el<HTMLButtonElement>('form-save');
const formCancel = el<HTMLButtonElement>('form-cancel');
const detailBack = el<HTMLButtonElement>('detail-back');
const detailContent = el<HTMLElement>('detail-content');

const orbitHint = window.matchMedia('(pointer: coarse)').matches
  ? 'Arrastrar para orbitar · usa Mirar 360° para fijar cámara'
  : 'Arrastrar para orbitar · Shift + arrastrar para mirar 360° · clic para seleccionar';
modelHint.textContent = orbitHint;

// Estado global de sesión y obra
let currentUser: AuthUser | null = null;
let projects: ProjectSummary[] = [];
let activeProjectId: string | null = null;
let activeAccess: ProjectAccess | null = null;
let projectGroups: ProjectGroup[] = [];
let projectMembers: ProjectUser[] = [];
let projectDocuments: ProjectDocument[] = [];
let activeInviteToken: string | null = null;

// Estado visor / filtros / incidencias
let filterState: FilterState = createEmptyFilterState();
let currentSelection: IfcSelection | null = null;
let savedFilters: ServerSavedFilter[] = [];
let availableFields: Array<{ key: string; label: string }> = [];
let statusTimer: number | null = null;

let incidencias: ServerIncidencia[] = [];
let modelLoaded = false;
let currentFileName = '';
let currentRevision = '';
let currentDocumentRevisionId: string | null = null;
let currentIncidId: string | null = null;
let formContext: { elemento: IncidenciaElemento | null; vista: IncidenciaVista | null } | null = null;

const ESTADO_COLOR: Record<IncidenciaEstado, string> = {
  abierta: '#b5483a',
  asignada: '#d38c51',
  lista_revision: '#2e7fa0',
  cerrada: '#3a7d44',
};

const SCOPE_LABEL: Record<ServerSavedFilter['scope'], string> = {
  personal: 'Personal',
  group: 'Grupo',
  project: 'Obra',
};

function flashStatus(message: string): void {
  ifcStatus.textContent = message;
  if (statusTimer !== null) window.clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    if (ifcStatus.textContent === message) ifcStatus.textContent = '';
  }, 2800);
}

function uniq(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function effectiveRol(): IncidenciaRol {
  if (!activeAccess) return 'responsable';
  return activeAccess.isAdmin || activeAccess.permissions.canApproveIssues ? 'revisor' : 'responsable';
}

function fechaLocal(iso: string): string {
  return new Date(iso).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' });
}

function refreshMarks(): void {
  const ids = new Set<number>();
  for (const inc of incidencias) {
    if (inc.estado === 'cerrada' || !inc.elemento) continue;
    const id = ifcViewer.findExpressIdByGlobalId(inc.elemento.globalId);
    if (id !== null) ids.add(id);
  }
  ifcViewer.setMarkedIds(ids);
}

function showSelection(value: IfcSelection | null): void {
  currentSelection = value;
  const hasSelection = value !== null;
  btnIsolate.disabled = !hasSelection;
  btnHide.disabled = !hasSelection;
  const canCreate = Boolean(activeAccess && (activeAccess.isAdmin || activeAccess.permissions.canCreateIssues));
  selCrearBtn.disabled = !hasSelection || !canCreate;
  selectionActions.hidden = !hasSelection;

  const related = value ? incidenciasDeElemento(incidencias, value.globalId) : [];
  selIncidInfo.hidden = related.length === 0;
  selIncidInfo.textContent = related.length
    ? `Incidencias en este elemento: ${related.map((inc) => `${inc.codigo} (${ESTADO_LABEL[inc.estado]})`).join(', ')}`
    : '';

  details.replaceChildren();
  const items = value
    ? [
        ['Tipo', value.type],
        ['Nombre', value.name],
        ['Nivel', value.storey],
        ['ID IFC', String(value.expressId)],
        ['GlobalId', value.globalId],
      ]
    : [['Estado', 'Selecciona un objeto del modelo']];
  for (const [label, content] of items) {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = content;
    row.append(dt, dd);
    details.append(row);
  }

  elementProperties.replaceChildren();
  if (!value || value.properties.length === 0) {
    elementProperties.hidden = true;
    return;
  }

  const grouped = new Map<string, typeof value.properties>();
  for (const prop of value.properties) {
    const list = grouped.get(prop.pset);
    if (list) list.push(prop);
    else grouped.set(prop.pset, [prop]);
  }

  for (const [pset, props] of grouped) {
    const card = document.createElement('div');
    card.className = 'pset-card';
    const heading = document.createElement('h3');
    heading.textContent = pset;
    card.append(heading);

    for (const prop of props) {
      const row = document.createElement('div');
      row.className = 'pset-row';
      const keySpan = document.createElement('span');
      keySpan.className = 'pset-key';
      keySpan.textContent = prop.name;
      const valSpan = document.createElement('span');
      valSpan.className = 'pset-val';
      valSpan.textContent = prop.value;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pset-filter-btn';
      btn.title = `Filtrar por ${prop.pset}.${prop.name} = ${prop.value}`;
      btn.textContent = 'Filtrar';
      btn.addEventListener('click', () => {
        addFilterRule(prop.key, prop.value);
        openFilterDrawer();
      });
      row.append(keySpan, valSpan, btn);
      card.append(row);
    }
    elementProperties.append(card);
  }
  elementProperties.hidden = false;
}

const ifcViewer = new IfcViewer(el('model-canvas'), showSelection);

const groupsModal = createGroupsModalController({
  getProjectId: () => activeProjectId,
  onDataChanged: ({ access, groups, members }) => {
    activeAccess = access;
    projectGroups = groups;
    projectMembers = members;
    updatePermissionUi();
    populateFilterGroupSelect();
    if (!incidViewDetail.hidden) renderDetail();
  },
  onNotify: flashStatus,
});

type SettingsTab = 'obra' | 'grupos' | 'nueva-obra' | 'catalogo';

function renderObraPanel(): void {
  const current = projects.find((p) => p.id === activeProjectId);
  const canEdit = Boolean(activeAccess?.isAdmin);
  obraSummary.textContent = current
    ? `${current.name} · ${current.code}${current.description ? ` — ${current.description}` : ''}`
    : 'Sin obra activa.';
  epName.value = current?.name ?? '';
  epCode.value = current?.code ?? '';
  epDesc.value = current?.description ?? '';
  epName.disabled = !canEdit;
  epCode.disabled = !canEdit;
  epDesc.disabled = !canEdit;
  epSubmit.hidden = !canEdit;
  obraReadonlyNote.hidden = canEdit;
  epError.hidden = true;
}

function showSettingsTab(tab: SettingsTab): void {
  for (const btn of settingsTabs) {
    const active = btn.dataset.settingsTab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  for (const panel of settingsPanels) {
    panel.hidden = panel.dataset.settingsPanel !== tab;
  }
  if (tab === 'obra') renderObraPanel();
  if (tab === 'grupos') {
    groupsModal.refresh().catch((e) => {
      flashStatus(e instanceof Error ? e.message : 'No se pudieron cargar los grupos.');
    });
  }
  if (tab === 'nueva-obra') projError.hidden = true;
  if (tab === 'catalogo') {
    catError.hidden = true;
    renderCatalogPanel();
    if (activeProjectId) void loadPlanCatalog(activeProjectId);
  }
}

function openSettings(tab: SettingsTab = 'obra'): void {
  const hasActiveProject = Boolean(activeProjectId);
  for (const btn of settingsTabs) {
    const t = btn.dataset.settingsTab as SettingsTab;
    if (t === 'obra' || t === 'grupos') {
      btn.hidden = !hasActiveProject;
    }
    if (t === 'catalogo') {
      btn.hidden = !(hasActiveProject && activeAccess?.isAdmin);
    }
  }
  settingsModal.hidden = false;
  showSettingsTab(hasActiveProject ? tab : 'nueva-obra');
}

function updatePermissionUi(): void {
  const canUpload = Boolean(activeAccess && (activeAccess.isAdmin || activeAccess.permissions.canUploadDocuments));
  const canCreate = Boolean(activeAccess && (activeAccess.isAdmin || activeAccess.permissions.canCreateIssues));
  uploadIfcLabel.hidden = !canUpload;
  uploadPlanLabel.hidden = !canUpload;
  plansUploadDest.hidden = !canUpload;
  incidNewBtn.disabled = !canCreate;
  selCrearBtn.disabled = !currentSelection || !canCreate;

  const rolLabel = effectiveRol() === 'revisor' ? 'Revisor / Aprobador' : 'Responsable / Miembro';
  incidSessionInfo.textContent = currentUser
    ? `${currentUser.fullName} · ${rolLabel}`
    : 'Sin sesión';
}

function populateFilterGroupSelect(): void {
  const prev = saveFilterGroup.value;
  saveFilterGroup.replaceChildren();
  for (const g of projectGroups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    saveFilterGroup.append(opt);
  }
  if (projectGroups.some((g) => g.id === prev)) saveFilterGroup.value = prev;
}

// ---------- Estado Offline & Móvil ----------

let docOfflineStatus = new Map<string, DocDownloadStatus>();
let hubOfflineSummary = new Map<string, { count: number; bytes: number }>();
let pendingFormPhotos: Array<{ file: File; previewUrl: string }> = [];
let detailBlobUrls: string[] = [];

function clearPendingFormPhotos(): void {
  for (const item of pendingFormPhotos) {
    URL.revokeObjectURL(item.previewUrl);
  }
  pendingFormPhotos = [];
  formPhotosPreview.replaceChildren();
  formPhotosPreview.hidden = true;
}

function renderPendingFormPhotos(): void {
  formPhotosPreview.replaceChildren();
  formPhotosPreview.hidden = pendingFormPhotos.length === 0;
  for (let i = 0; i < pendingFormPhotos.length; i += 1) {
    const item = pendingFormPhotos[i];
    const box = document.createElement('div');
    box.className = 'photo-preview-item';
    const img = document.createElement('img');
    img.src = item.previewUrl;
    img.alt = item.file.name;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'photo-preview-remove';
    rm.setAttribute('aria-label', 'Quitar foto');
    rm.textContent = '✕';
    rm.addEventListener('click', () => {
      URL.revokeObjectURL(item.previewUrl);
      pendingFormPhotos.splice(i, 1);
      renderPendingFormPhotos();
    });
    box.append(img, rm);
    formPhotosPreview.append(box);
  }
}

async function refreshOfflineIndicatorsAndCaches(): Promise<void> {
  const allDownloads = await offlineDb.listDownloads();
  const byProj = new Map<string, { count: number; bytes: number }>();
  for (const rec of allDownloads) {
    const cur = byProj.get(rec.projectId) ?? { count: 0, bytes: 0 };
    cur.count += 1;
    cur.bytes += rec.sizeBytes;
    byProj.set(rec.projectId, cur);
  }
  hubOfflineSummary = byProj;

  if (activeProjectId) {
    const stats = await getProjectOfflineStats(activeProjectId, projectDocuments);
    docOfflineStatus = stats.statusByDocId;
  } else {
    docOfflineStatus = new Map();
  }
}

async function reloadIssuesFromCacheAndOutbox(projectId: string): Promise<void> {
  const manifest = await offlineDb.getManifest(projectId);
  const base = manifest?.issues ?? incidencias.filter((i) => !i.id.startsWith('local-issue-'));
  incidencias = await mergeIssuesWithOutbox(projectId, base);
  refreshMarks();
  renderIncidList();
  if (!incidenciasDrawer.hidden && currentIncidId) {
    renderDetail();
  }
}

const mobileUi = initMobileAndOfflineUi({
  getActiveProject: () => projects.find((p) => p.id === activeProjectId) ?? null,
  getProjectDocuments: () => projectDocuments,
  onDownloadsUpdated: async () => {
    await refreshOfflineIndicatorsAndCaches();
    renderDocumentSelectors();
    if (!projectsHub.hidden) renderProjectsHub();
  },
  onSyncCompleted: async (syncedProjectIds) => {
    if (activeProjectId && syncedProjectIds.includes(activeProjectId)) {
      await reloadIssuesFromCacheAndOutbox(activeProjectId);
      flashStatus('Incidencias y fotos sincronizadas con el servidor.');
    }
    await mobileUi.refreshIndicators();
  },
  onSelectMobileTab: (tab: MobileTab) => {
    if (tab === 'hub') {
      void showProjectsHub(isOnline());
      return;
    }
    if (!activeProjectId) {
      if (projects.length > 0) {
        void enterProject(projects[0].id);
      } else {
        void showProjectsHub(isOnline());
      }
      return;
    }
    if (tab === '2d') {
      closeIncidDrawer();
      filterDrawer.hidden = true;
      setViewMode('2d');
      mobileUi.setActiveMobileTab('2d');
    } else if (tab === '3d') {
      closeIncidDrawer();
      filterDrawer.hidden = true;
      plansDrawer.hidden = true;
      setViewMode('3d');
      mobileUi.setActiveMobileTab('3d');
    } else if (tab === 'issues') {
      plansDrawer.hidden = true;
      filterDrawer.hidden = true;
      // #incidencias-drawer vive dentro de .model-pane; asegurar que sea visible en móvil
      if (workspaceEl.dataset.viewMode === '2d') {
        setViewMode('3d');
      }
      openIncidDrawer('list');
      mobileUi.setActiveMobileTab('issues');
    }
  },
  onStatusToast: (msg) => flashStatus(msg),
});

// ---------- Auth & Obras ----------

async function bootstrap(): Promise<void> {
  await initPlatform();
  bindAutoSync();

  const configuredUrl = getServerUrl();
  loginServerUrl.value = configuredUrl;
  loginServerBox.hidden = !(isNativeApp() || Boolean(configuredUrl) || isMobileLayout());

  const inviteMatch = window.location.hash.match(/invite=([a-f0-9]+)/i);
  if (inviteMatch) {
    activeInviteToken = inviteMatch[1];
    try {
      const { invitation } = await api.getInvite(activeInviteToken);
      authTitle.textContent = 'Aceptar invitación';
      inviteContext.textContent = `Fuiste invitado (${invitation.email}) a la obra «${invitation.projectName}»${
        invitation.groupName ? ` en el grupo ${invitation.groupName}` : ''
      }.`;
      inviteName.value = invitation.fullName;
      loginForm.hidden = true;
      inviteForm.hidden = false;
      authOverlay.hidden = false;
      return;
    } catch (e) {
      loginError.textContent = e instanceof Error ? e.message : 'Invitación inválida.';
      loginError.hidden = false;
    }
  }

  try {
    const { user } = await api.me();
    if (!user) {
      await setAuthToken(null);
      await setCachedUser(null);
      showLogin();
      return;
    }
    await setCachedUser(user);
    await onAuthenticated(user);
  } catch (err) {
    const cached = getCachedUser();
    if (cached && isNetworkError(err)) {
      markServerReachable(false);
      flashStatus('Sin conexión: operando con tus datos descargados en el dispositivo.');
      await onAuthenticated(cached);
      return;
    }
    showLogin();
  }
}

function showLogin(): void {
  currentUser = null;
  activeProjectId = null;
  sessionStorage.removeItem(SESSION_PROJECT_KEY);
  mobileUi.setMobileNavVisible(false);
  topbarControls.hidden = true;
  projectsHub.hidden = true;
  workspaceEl.hidden = false;
  authTitle.textContent = 'Iniciar sesión';
  loginForm.hidden = false;
  inviteForm.hidden = true;
  loginError.hidden = true;
  loginServerUrl.value = getServerUrl();
  loginServerBox.hidden = !(isNativeApp() || Boolean(getServerUrl()) || isMobileLayout());
  authOverlay.hidden = false;
  loginEmail.focus();
}

function renderProjectsHub(): void {
  const q = hubSearch.value.trim().toLowerCase();
  const filtered = q
    ? projects.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q),
      )
    : projects;

  hubGrid.replaceChildren();
  hubEmpty.hidden = filtered.length > 0;

  for (const p of filtered) {
    const card = document.createElement('article');
    card.className = 'hub-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Entrar a ${p.name}`);

    const code = document.createElement('span');
    code.className = 'hub-card-code';
    code.textContent = p.code;

    const title = document.createElement('h3');
    title.className = 'hub-card-title';
    title.textContent = p.name;

    const desc = document.createElement('p');
    desc.className = 'hub-card-desc';
    desc.textContent = p.description || 'Sin descripción';

    const stats = document.createElement('div');
    stats.className = 'hub-card-stats';
    const s = p.stats ?? { modelsCount: 0, plansCount: 0, openIssuesCount: 0, membersCount: 0 };
    stats.innerHTML = `
      <span><strong>${s.modelsCount}</strong> 3D</span>
      <span><strong>${s.plansCount}</strong> 2D</span>
      <span><strong>${s.openIssuesCount}</strong> abiertas</span>
      <span><strong>${s.membersCount}</strong> personas</span>
    `;

    const foot = document.createElement('div');
    foot.className = 'hub-card-foot';
    const role = document.createElement('span');
    role.className = 'incid-muted';
    const roleMap: Record<string, string> = {
      project_admin: 'Admin obra',
      coordinator: 'Coordinador',
      member: 'Miembro',
      viewer: 'Visitante',
    };
    role.textContent = p.access?.isAdmin
      ? 'Admin'
      : roleMap[p.access?.projectRole ?? ''] ?? 'Acceso';

    const enter = document.createElement('span');
    enter.className = 'hub-card-enter';
    enter.textContent = 'Entrar →';

    foot.append(role, enter);

    const offlineInfo = hubOfflineSummary.get(p.id);
    if (offlineInfo && offlineInfo.count > 0) {
      const badge = document.createElement('span');
      badge.className = 'hub-card-offline';
      badge.textContent = `✓ ${offlineInfo.count} en dispositivo (${formatBytes(offlineInfo.bytes)})`;
      card.append(code, title, desc, badge, stats, foot);
    } else {
      card.append(code, title, desc, stats, foot);
    }

    const open = () => void enterProject(p.id);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
    hubGrid.append(card);
  }
}

async function showProjectsHub(refreshList = false): Promise<void> {
  activeProjectId = null;
  sessionStorage.removeItem(SESSION_PROJECT_KEY);
  closeIncidDrawer();
  filterDrawer.hidden = true;
  projectSwitcher.hidden = true;
  workspaceEl.hidden = true;
  inspectorPanel.hidden = true;
  projectsHub.hidden = false;
  mobileUi.setActiveMobileTab('hub');
  hubTitle.textContent = currentUser?.isSystemAdmin ? 'Todas las obras' : 'Mis obras';
  hubNewProjectBtn.hidden = !currentUser?.isSystemAdmin || !isOnline();

  if (refreshList && isOnline()) {
    try {
      const { projects: list } = await api.listProjects();
      projects = list;
      await offlineDb.saveProjects(list);
      renderProjectSelect();
    } catch {
      // mantener lista actual o caché local
    }
  }
  await refreshOfflineIndicatorsAndCaches();
  await mobileUi.refreshIndicators();
  renderProjectsHub();
}

async function enterProject(projectId: string): Promise<void> {
  sessionStorage.setItem(SESSION_PROJECT_KEY, projectId);
  projectsHub.hidden = true;
  workspaceEl.hidden = false;
  inspectorPanel.hidden = false;
  projectSwitcher.hidden = false;
  await selectProject(projectId);
}

async function onAuthenticated(user: AuthUser, preferredProjectId?: string): Promise<void> {
  currentUser = user;
  authOverlay.hidden = true;
  topbarControls.hidden = false;
  mobileUi.setMobileNavVisible(true);
  currentUserLabel.textContent = user.isSystemAdmin ? `${user.fullName} (Admin)` : user.fullName;
  settingsTabNuevaObra.hidden = !user.isSystemAdmin;

  try {
    const { projects: list } = await api.listProjects();
    projects = list;
    await offlineDb.saveProjects(list);
  } catch (err) {
    if (isNetworkError(err)) {
      projects = await offlineDb.listProjects();
    } else {
      throw err;
    }
  }
  await refreshOfflineIndicatorsAndCaches();
  renderProjectSelect();

  if (isOnline()) {
    void syncOutbox({ silent: true });
  }

  if (preferredProjectId && projects.some((p) => p.id === preferredProjectId)) {
    await enterProject(preferredProjectId);
    return;
  }

  const savedId = sessionStorage.getItem(SESSION_PROJECT_KEY);
  if (savedId && projects.some((p) => p.id === savedId)) {
    await enterProject(savedId);
    return;
  }

  await showProjectsHub(false);
}

function renderProjectSelect(): void {
  projectSelect.replaceChildren();
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.code} · ${p.name}`;
    projectSelect.append(opt);
  }
  if (activeProjectId) projectSelect.value = activeProjectId;
}

async function selectProject(projectId: string): Promise<void> {
  activeProjectId = projectId;
  projectSelect.value = projectId;
  closeIncidDrawer();
  filterDrawer.hidden = true;
  toggleFiltersBtn.setAttribute('aria-expanded', 'false');

  let baseIssues: ServerIncidencia[] = [];
  let loadedOffline = false;

  try {
    const manifest = await api.getOfflineManifest(projectId);
    await offlineDb.saveManifest({ projectId, ...manifest });
    activeAccess = manifest.access;
    projectGroups = manifest.groups;
    projectMembers = manifest.members;
    projectDocuments = manifest.documents;
    planCatalog = manifest.catalog;
    savedFilters = manifest.filters;
    baseIssues = manifest.issues;
  } catch (err) {
    const cached = await offlineDb.getManifest(projectId);
    if (!cached) {
      flashStatus(
        isNetworkError(err)
          ? 'Esta obra aún no está descargada. Ábrela con WiFi al menos una vez o descárgala en Offline.'
          : err instanceof Error
            ? err.message
            : 'No se pudo abrir la obra.',
      );
      await showProjectsHub(false);
      return;
    }
    loadedOffline = true;
    activeAccess = cached.access;
    projectGroups = cached.groups;
    projectMembers = cached.members;
    projectDocuments = cached.documents;
    planCatalog = cached.catalog;
    savedFilters = cached.filters;
    baseIssues = cached.issues;
  }

  renderPlanSelects();
  incidencias = await mergeIssuesWithOutbox(projectId, baseIssues);
  await refreshOfflineIndicatorsAndCaches();

  updatePermissionUi();
  populateFilterGroupSelect();
  renderDocumentSelectors();
  renderSavedFilters();
  renderIncidList();
  incidenciasToggle.disabled = false;

  // En móvil evitar vista dividida comprimida por defecto
  if (isMobileLayout() && workspaceEl.dataset.viewMode === 'split') {
    const hasPlans = projectDocuments.some((d) => d.kind === 'plan_2d' && d.revisions.length > 0);
    const defaultMobileMode: ViewMode = hasPlans ? '2d' : '3d';
    setViewMode(defaultMobileMode);
    mobileUi.setActiveMobileTab(defaultMobileMode);
  } else if (workspaceEl.dataset.viewMode === '2d' || workspaceEl.dataset.viewMode === '3d') {
    mobileUi.setActiveMobileTab(workspaceEl.dataset.viewMode);
  }

  // Preferir documento descargado localmente cuando estamos sin conexión
  const models = projectDocuments.filter((d) => d.kind === 'model_ifc' && d.revisions.length > 0);
  const firstModel =
    (loadedOffline ? models.find((d) => docOfflineStatus.get(d.id) === 'downloaded') : undefined) ??
    models[0];
  if (firstModel) {
    const rev = getCurrentRevision(firstModel) ?? firstModel.revisions[0];
    savedIfcSelect.value = rev.id;
    await openSavedIfc(firstModel, rev.id);
  } else {
    modelLoaded = false;
    currentDocumentRevisionId = null;
    modelEmpty.hidden = false;
    el('ifc-count').textContent = '—';
    lookMode.disabled = true;
    toggleFiltersBtn.disabled = true;
    copyViewLinkBtn.disabled = true;
  }

  const plans = projectDocuments.filter((d) => d.kind === 'plan_2d' && d.revisions.length > 0);
  const firstPlan =
    (loadedOffline ? plans.find((d) => docOfflineStatus.get(d.id) === 'downloaded') : undefined) ??
    plans[0];
  if (firstPlan) {
    const rev = getCurrentRevision(firstPlan) ?? firstPlan.revisions[0];
    savedPlanSelect.value = rev.id;
    await openSavedPlan(firstPlan, rev.id);
  } else {
    planEmpty.hidden = false;
    el('plan-meta').textContent = 'PDF · DWG · DXF';
  }

  await mobileUi.refreshIndicators();
  if (loadedOffline) {
    flashStatus('Modo sin conexión: mostrando la copia descargada de esta obra.');
  }
}

function setViewMode(mode: ViewMode): void {
  workspaceEl.dataset.viewMode = mode;
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {
    // ignorar si storage no disponible
  }
  for (const btn of viewModeButtons) {
    const active = btn.dataset.viewMode === mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  requestAnimationFrame(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

function fillPlanSelect(
  select: HTMLSelectElement,
  options: Array<{ value: string; label: string }>,
  preferred: string,
): void {
  const values = new Set(options.map((o) => o.value));
  // Valor heredado que no está en el catálogo: se muestra para no perderlo silenciosamente
  if (preferred && !values.has(preferred)) options = [...options, { value: preferred, label: `${preferred} (no está en el catálogo)` }];
  select.replaceChildren();
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    select.append(opt);
  }
  select.value = preferred;
}

function renderPlanSelects(): void {
  const catalog = planCatalog ?? { disciplines: [], levels: [] };
  const levelOptions = [{ value: '', label: 'Sin nivel' }, ...catalog.levels.map((l) => ({ value: l.name, label: l.name }))];
  const discOptions = catalog.disciplines.map((d) => ({ value: d.name, label: d.name }));
  const prevStorey = uploadPlanStorey.value;
  const prevFolder = uploadPlanFolder.value;
  fillPlanSelect(uploadPlanStorey, levelOptions, levelOptions.some((o) => o.value === prevStorey) ? prevStorey : '');
  const folderDefault = discOptions.some((o) => o.value === 'General') ? 'General' : discOptions[0]?.value ?? '';
  fillPlanSelect(uploadPlanFolder, discOptions, discOptions.some((o) => o.value === prevFolder) ? prevFolder : folderDefault);
}

async function loadPlanCatalog(projectId: string): Promise<void> {
  try {
    planCatalog = await api.planCatalog(projectId);
  } catch {
    planCatalog = { disciplines: [], levels: [] };
  }
  renderPlanSelects();
  renderCatalogPanel();
}

async function refreshProjectDocuments(projectId: string): Promise<void> {
  const docsRes = await api.listDocuments(projectId);
  projectDocuments = docsRes.documents;
  renderDocumentSelectors();
}

function disarmPlanDelete(): void {
  peDelete.dataset.armed = '';
  peDelete.textContent = 'Eliminar plano';
}

/** Deja el visor de planos vacío (p. ej. tras eliminar el plano activo). */
function resetPlanViewer(): void {
  if (calibStep) cancelCalibration();
  activePlanDocId = null;
  activePlanCalibration = null;
  pdfCanvas.hidden = true;
  cadCanvas.hidden = true;
  pdfControls.hidden = true;
  cadHint.hidden = true;
  pdfViewer.setCameraMarker(null);
  pdfViewer.setCalibrationPins([]);
  planEmpty.hidden = false;
  el('plan-name').textContent = '';
  el('plan-meta').textContent = 'PDF · DWG · DXF';
  savedPlanSelect.value = '';
  updateCalibrationUi();
}

function openPlanEditModal(doc: ProjectDocument): void {
  if (!planCatalog) return;
  planEditDocId = doc.id;
  disarmPlanDelete();
  peDelete.hidden = !activeAccess?.isAdmin;
  peTitle.textContent = doc.title;
  fillPlanSelect(
    peStorey,
    [{ value: '', label: 'Sin nivel' }, ...planCatalog.levels.map((l) => ({ value: l.name, label: l.name }))],
    doc.storey,
  );
  fillPlanSelect(
    peDiscipline,
    planCatalog.disciplines.map((d) => ({ value: d.name, label: d.name })),
    doc.discipline,
  );
  peError.hidden = true;
  planEditModal.hidden = false;
}

closePlanEdit.addEventListener('click', () => {
  planEditModal.hidden = true;
  disarmPlanDelete();
});
planEditModal.addEventListener('click', (e) => {
  if (e.target === planEditModal) {
    planEditModal.hidden = true;
    disarmPlanDelete();
  }
});

// Eliminar plano: confirmación en dos pasos dentro del modal (sin diálogos nativos)
peDelete.addEventListener('click', async () => {
  if (!activeProjectId || !planEditDocId) return;
  if (peDelete.dataset.armed !== '1') {
    peDelete.dataset.armed = '1';
    peDelete.textContent = 'Confirmar: eliminar definitivamente';
    return;
  }
  const docId = planEditDocId;
  peDelete.disabled = true;
  peError.hidden = true;
  try {
    await api.deleteDocument(activeProjectId, docId);
    planEditModal.hidden = true;
    if (activePlanDocId === docId) resetPlanViewer();
    await refreshProjectDocuments(activeProjectId);
    flashStatus('Plano eliminado con sus revisiones.');
  } catch (e) {
    peError.textContent = e instanceof Error ? e.message : 'No se pudo eliminar el plano.';
    peError.hidden = false;
  } finally {
    peDelete.disabled = false;
    disarmPlanDelete();
  }
});
planEditForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeProjectId || !planEditDocId) return;
  peError.hidden = true;
  try {
    await api.updateDocument(activeProjectId, planEditDocId, {
      storey: peStorey.value,
      discipline: peDiscipline.value,
    });
    await refreshProjectDocuments(activeProjectId);
    planEditModal.hidden = true;
    flashStatus('Plano actualizado');
  } catch (e) {
    peError.textContent = e instanceof Error ? e.message : 'No se pudo guardar el plano.';
    peError.hidden = false;
  }
});

function renderCatalogPanel(): void {
  const canManage = Boolean(activeAccess?.isAdmin);
  const cat = planCatalog ?? { disciplines: [], levels: [] };
  renderCatalogList(catDiscList, cat.disciplines.map((d) => ({ id: d.id, name: d.name })), canManage, 'disc');
  renderCatalogList(catLevelList, cat.levels.map((l) => ({ id: l.id, name: l.name })), canManage, 'level');
  catDiscForm.hidden = !canManage;
  catLevelForm.hidden = !canManage;
}

function renderCatalogList(
  list: HTMLUListElement,
  items: Array<{ id: string; name: string }>,
  canManage: boolean,
  kind: 'disc' | 'level',
): void {
  list.replaceChildren();
  if (items.length === 0) {
    const li = document.createElement('li');
    li.className = 'incid-muted';
    li.textContent = 'Sin elementos.';
    list.append(li);
    return;
  }
  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'catalog-item';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'filter-input';
    input.maxLength = 80;
    input.value = item.name;
    input.disabled = !canManage;
    input.setAttribute('aria-label', kind === 'disc' ? 'Nombre de disciplina' : 'Nombre de nivel');
    input.addEventListener('change', async () => {
      const name = input.value.trim();
      if (!activeProjectId || !name || name === item.name) {
        input.value = item.name;
        return;
      }
      try {
        planCatalog =
          kind === 'disc'
            ? await api.updatePlanDiscipline(activeProjectId, item.id, { name })
            : await api.updatePlanLevel(activeProjectId, item.id, name);
        await refreshProjectDocuments(activeProjectId);
        renderPlanSelects();
        renderCatalogPanel();
        catError.hidden = true;
      } catch (e) {
        input.value = item.name;
        catError.textContent = e instanceof Error ? e.message : 'No se pudo renombrar.';
        catError.hidden = false;
      }
    });
    li.append(input);

    if (canManage) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn';
      del.setAttribute('aria-label', `Eliminar ${item.name}`);
      del.textContent = '✕';
      del.addEventListener('click', async () => {
        if (!activeProjectId) return;
        try {
          planCatalog =
            kind === 'disc'
              ? await api.deletePlanDiscipline(activeProjectId, item.id)
              : await api.deletePlanLevel(activeProjectId, item.id);
          renderPlanSelects();
          renderCatalogPanel();
          catError.hidden = true;
        } catch (e) {
          catError.textContent = e instanceof Error ? e.message : 'No se pudo eliminar.';
          catError.hidden = false;
        }
      });
      li.append(del);
    }
    list.append(li);
  }
}

catDiscForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeProjectId) return;
  try {
    planCatalog = await api.addPlanDiscipline(activeProjectId, catDiscName.value.trim());
    catDiscName.value = '';
    renderPlanSelects();
    renderCatalogPanel();
    catError.hidden = true;
  } catch (e) {
    catError.textContent = e instanceof Error ? e.message : 'No se pudo agregar la disciplina.';
    catError.hidden = false;
  }
});

catLevelForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeProjectId) return;
  try {
    planCatalog = await api.addPlanLevel(activeProjectId, catLevelName.value.trim());
    catLevelName.value = '';
    renderPlanSelects();
    renderCatalogPanel();
    catError.hidden = true;
  } catch (e) {
    catError.textContent = e instanceof Error ? e.message : 'No se pudo agregar el nivel.';
    catError.hidden = false;
  }
});

function buildPlanListItem(doc: ProjectDocument, canEdit: boolean): HTMLLIElement {
  const latestRev = doc.revisions[0];
  const li = document.createElement('li');
  li.className = 'plans-item';
  if (latestRev && savedPlanSelect.value === latestRev.id) li.classList.add('is-active');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'plans-item-btn';
  btn.title = `${doc.title}${latestRev ? ` (${latestRev.label})` : ''}`;
  btn.textContent = doc.title;
  btn.addEventListener('click', () => {
    if (!latestRev) return;
    savedPlanSelect.value = latestRev.id;
    void openSavedPlan(doc, latestRev.id);
    if (isMobileLayout()) {
      plansDrawer.hidden = true;
      togglePlansDrawerBtn.setAttribute('aria-expanded', 'false');
    }
    renderPlansTree();
  });
  li.append(btn);

  if (latestRev && activeProjectId) {
    const dlStatus = docOfflineStatus.get(doc.id) ?? 'none';
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = `plans-item-dl${dlStatus === 'downloaded' ? ' is-local' : dlStatus === 'outdated' ? ' is-outdated' : ''}`;
    dlBtn.textContent = dlStatus === 'downloaded' ? '✓' : dlStatus === 'outdated' ? '↻' : '↓';
    dlBtn.title =
      dlStatus === 'downloaded'
        ? `Disponible sin WiFi (${formatBytes(latestRev.sizeBytes)})`
        : dlStatus === 'outdated'
          ? `Actualizar copia local (${formatBytes(latestRev.sizeBytes)})`
          : `Descargar para usar sin WiFi (${formatBytes(latestRev.sizeBytes)})`;
    dlBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!activeProjectId || dlStatus === 'downloaded') return;
      dlBtn.disabled = true;
      dlBtn.textContent = '…';
      try {
        await downloadDocumentOffline(activeProjectId, doc);
        await refreshOfflineIndicatorsAndCaches();
        renderPlansTree();
        await mobileUi.refreshIndicators();
        flashStatus(`Descargado sin conexión: ${doc.title}`);
      } catch (err) {
        dlBtn.disabled = false;
        dlBtn.textContent = dlStatus === 'outdated' ? '↻' : '↓';
        flashStatus(err instanceof Error ? err.message : 'No se pudo descargar el plano.');
      }
    });
    li.append(dlBtn);
  }

  if (canEdit) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'plans-item-edit';
    edit.title = 'Cambiar nivel o carpeta';
    edit.textContent = '✎';
    edit.addEventListener('click', () => openPlanEditModal(doc));
    li.append(edit);
  }
  return li;
}

function renderPlansTree(): void {
  const allPlans = projectDocuments.filter((d) => d.kind === 'plan_2d');

  const q = plansSearch.value.trim().toLowerCase();
  const plans = q
    ? allPlans.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          d.discipline.toLowerCase().includes(q) ||
          d.storey.toLowerCase().includes(q),
      )
    : allPlans;

  plansTree.replaceChildren();
  if (plans.length === 0) {
    const p = document.createElement('p');
    p.className = 'incid-muted';
    p.textContent = allPlans.length === 0 ? 'Aún no hay planos en esta obra.' : 'Sin coincidencias.';
    plansTree.append(p);
    return;
  }

  const canEdit = Boolean(activeAccess && (activeAccess.isAdmin || activeAccess.permissions.canUploadDocuments));

  if (plansGroupMode === 'storey') {
    const byStorey = new Map<string, Map<string, ProjectDocument[]>>();
    for (const d of plans) {
      const sKey = d.storey.trim() || 'Sin nivel';
      const fKey = d.discipline.trim() || 'General';
      let fMap = byStorey.get(sKey);
      if (!fMap) {
        fMap = new Map();
        byStorey.set(sKey, fMap);
      }
      const list = fMap.get(fKey) ?? [];
      list.push(d);
      fMap.set(fKey, list);
    }
    const sortedStoreys = Array.from(byStorey.keys()).sort((a, b) => {
      if (a === 'Sin nivel') return 1;
      if (b === 'Sin nivel') return -1;
      return a.localeCompare(b, 'es');
    });
    for (const sKey of sortedStoreys) {
      const fMap = byStorey.get(sKey)!;
      const total = Array.from(fMap.values()).reduce((acc, arr) => acc + arr.length, 0);
      const det = document.createElement('details');
      det.className = 'plans-group';
      det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = `${sKey} (${total})`;
      det.append(sum);

      for (const fKey of Array.from(fMap.keys()).sort((a, b) => a.localeCompare(b, 'es'))) {
        const sub = document.createElement('details');
        sub.className = 'plans-subgroup';
        sub.open = true;
        const subSum = document.createElement('summary');
        subSum.textContent = `${fKey} (${fMap.get(fKey)!.length})`;
        const ul = document.createElement('ul');
        ul.className = 'plans-list';
        for (const doc of fMap.get(fKey)!) ul.append(buildPlanListItem(doc, canEdit));
        sub.append(subSum, ul);
        det.append(sub);
      }
      plansTree.append(det);
    }
  } else {
    const byFolder = new Map<string, ProjectDocument[]>();
    for (const d of plans) {
      const fKey = d.discipline.trim() || 'General';
      const list = byFolder.get(fKey) ?? [];
      list.push(d);
      byFolder.set(fKey, list);
    }
    for (const fKey of Array.from(byFolder.keys()).sort((a, b) => a.localeCompare(b, 'es'))) {
      const list = byFolder.get(fKey)!;
      const det = document.createElement('details');
      det.className = 'plans-group';
      det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = `${fKey} (${list.length})`;
      const ul = document.createElement('ul');
      ul.className = 'plans-list';
      for (const doc of list) ul.append(buildPlanListItem(doc, canEdit));
      det.append(sum, ul);
      plansTree.append(det);
    }
  }
}

function renderDocumentSelectors(): void {
  const models = projectDocuments.filter((d) => d.kind === 'model_ifc');
  savedIfcSelect.replaceChildren();
  if (models.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Sin modelos IFC guardados';
    savedIfcSelect.append(opt);
  } else {
    for (const doc of models) {
      for (const rev of doc.revisions) {
        const opt = document.createElement('option');
        opt.value = rev.id;
        opt.textContent = `${doc.title} (${rev.label})`;
        savedIfcSelect.append(opt);
      }
    }
  }

  const plans = projectDocuments.filter((d) => d.kind === 'plan_2d');
  savedPlanSelect.replaceChildren();
  if (plans.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Sin planos 2D guardados';
    savedPlanSelect.append(opt);
  } else {
    for (const doc of plans) {
      for (const rev of doc.revisions) {
        const opt = document.createElement('option');
        opt.value = rev.id;
        opt.textContent = `${doc.title} (${rev.label}) · ${doc.format.toUpperCase()}`;
        savedPlanSelect.append(opt);
      }
    }
  }
  renderPlansTree();
}

async function openSavedIfc(doc: ProjectDocument, revisionId: string): Promise<void> {
  if (!activeProjectId) return;
  const rev = doc.revisions.find((r) => r.id === revisionId);
  if (!rev) return;
  try {
    const localFile = await loadRevisionFromLocal(rev.id);
    if (localFile) {
      ifcStatus.textContent = `Abriendo copia local ${rev.filename} (${rev.label})…`;
      await loadIfcFileIntoViewer(localFile, rev.id, `${doc.title} (${rev.label})`);
      return;
    }
    if (!isOnline()) {
      ifcStatus.textContent = 'Modelo no descargado en el dispositivo. Descárgalo con WiFi en Offline.';
      return;
    }
    ifcStatus.textContent = `Descargando ${rev.filename} (${rev.label})…`;
    const file = await api.downloadRevisionFile(activeProjectId, rev.id, rev.filename);
    await loadIfcFileIntoViewer(file, rev.id, `${doc.title} (${rev.label})`);
  } catch (e) {
    ifcStatus.textContent =
      isNetworkError(e)
        ? 'Sin conexión y el modelo no está descargado en este dispositivo.'
        : e instanceof Error
          ? e.message
          : 'No se pudo cargar el IFC guardado.';
  }
}

async function loadIfcFileIntoViewer(file: File, revisionId: string | null, displayLabel: string): Promise<void> {
  ifcViewer.setLookMode(false);
  lookMode.setAttribute('aria-pressed', 'false');
  lookMode.textContent = 'Mirar 360°';
  modelHint.textContent = orbitHint;
  ifcStatus.textContent = 'Cargando geometría 3D…';
  try {
    const elementsCount = await ifcViewer.open(file);
    modelEmpty.hidden = true;
    el('ifc-name').textContent = displayLabel;
    el('ifc-count').textContent = `${elementsCount} elementos`;
    lookMode.disabled = false;
    toggleFiltersBtn.disabled = false;
    copyViewLinkBtn.disabled = false;
    incidenciasToggle.disabled = false;
    modelLoaded = true;
    updateCalibrationUi();
    syncCameraToPlan();
    currentFileName = file.name;
    currentDocumentRevisionId = revisionId;
    currentRevision = revisionId ?? `${file.name}|${file.size}|${file.lastModified}`;

    const fromHash = decodeFilterFromHash(window.location.hash);
    filterState = fromHash
      ? { ...createEmptyFilterState(), ...fromHash }
      : createEmptyFilterState();
    syncControlsFromState();
    renderSavedFilters();
    applyFilters();
    refreshMarks();
    renderIncidList();
    ifcStatus.textContent = '';
  } catch (error) {
    ifcStatus.textContent = error instanceof Error ? error.message : 'No se pudo abrir el IFC.';
    modelLoaded = false;
    modelEmpty.hidden = false;
  }
}

function resolveCalibrationForPlan(
  doc: ProjectDocument,
  rev?: ProjectDocument['revisions'][number],
): { calibration: PlanCalibration | null; inheritedFrom?: string } {
  const own = rev?.metadata?.calibration as PlanCalibration | undefined;
  if (isValidCalibration(own)) return { calibration: own };

  const targetStorey = doc.storey.trim().toLowerCase();
  if (!targetStorey) return { calibration: null };

  for (const other of projectDocuments) {
    if (other.kind !== 'plan_2d' || other.id === doc.id) continue;
    if (other.storey.trim().toLowerCase() !== targetStorey) continue;
    for (const r of other.revisions) {
      const cal = r.metadata?.calibration as PlanCalibration | undefined;
      if (isValidCalibration(cal)) return { calibration: cal, inheritedFrom: other.title };
    }
  }
  return { calibration: null };
}

async function openSavedPlan(doc: ProjectDocument, revisionId: string): Promise<void> {
  if (!activeProjectId) return;
  const rev = doc.revisions.find((r) => r.id === revisionId);
  if (!rev) return;
  try {
    const localFile = await loadRevisionFromLocal(rev.id);
    let file: File;
    if (localFile) {
      planStatus.textContent = `Abriendo copia local ${rev.filename}…`;
      file = localFile;
    } else {
      if (!isOnline()) {
        planStatus.textContent = 'Plano no descargado. Descárgalo con WiFi desde Offline o Carpetas.';
        return;
      }
      planStatus.textContent = `Descargando ${rev.filename}…`;
      file = await api.downloadRevisionFile(activeProjectId, rev.id, rev.filename);
    }
    await loadPlanFileIntoViewer(file);
    activePlanDocId = doc.id;
    const { calibration } = resolveCalibrationForPlan(doc, rev);
    activePlanCalibration = calibration;
    updateCalibrationUi();
    syncCameraToPlan();
  } catch (e) {
    planStatus.textContent =
      isNetworkError(e)
        ? 'Sin conexión y este plano no está descargado en el dispositivo.'
        : e instanceof Error
          ? e.message
          : 'No se pudo cargar el plano guardado.';
  }
}

async function loadPlanFileIntoViewer(file: File): Promise<void> {
  const extension = file.name.split('.').pop()?.toLowerCase();
  planStatus.textContent = 'Cargando plano…';
  try {
    if (extension === 'pdf') {
      cadCanvas.hidden = true;
      pdfCanvas.hidden = false;
      pdfControls.hidden = false;
      cadHint.hidden = true;
      await pdfViewer.open(file);
    } else if (extension === 'dwg' || extension === 'dxf') {
      pdfCanvas.hidden = true;
      pdfControls.hidden = true;
      cadCanvas.hidden = false;
      cadHint.hidden = false;
      const { CadViewer } = await import('./cadViewer');
      cadViewer ??= new CadViewer(cadCanvas);
      await cadViewer.open(file);
      el('plan-meta').textContent = extension.toUpperCase();
    } else {
      throw new Error('Formato no compatible. Abre un PDF, DWG o DXF.');
    }
    planEmpty.hidden = true;
    el('plan-name').textContent = file.name;
    planStatus.textContent = '';
  } catch (error) {
    planStatus.textContent = error instanceof Error ? error.message : 'No se pudo abrir el plano.';
  }
}

// ---------- Filtros BIM ----------

function getFieldLabel(field: string): string {
  if (field === FIELD_TYPE) return 'Tipo IFC';
  if (field === FIELD_STOREY) return 'Nivel / Piso';
  return field;
}

function openFilterDrawer(): void {
  closeIncidDrawer();
  filterDrawer.hidden = false;
  toggleFiltersBtn.setAttribute('aria-expanded', 'true');
}

function addFilterRule(field: string, value: string): void {
  const exists = filterState.rules.some((r) => r.field === field && r.value === value);
  if (!exists) {
    filterState.rules = [...filterState.rules, { field, value }];
  }
  applyFilters();
}

function rebuildFilterOptions(elements: Map<number, IfcElementInfo>): void {
  const typeCounts = new Map<string, number>();
  const storeyCounts = new Map<string, number>();
  const propKeys = new Set<string>();

  for (const info of elements.values()) {
    typeCounts.set(info.type, (typeCounts.get(info.type) ?? 0) + 1);
    storeyCounts.set(info.storey, (storeyCounts.get(info.storey) ?? 0) + 1);
    for (const key of info.propertyMap.keys()) propKeys.add(key);
  }

  renderCheckList(filterTypesEl, typeCounts, filterState.types, (val, checked) => {
    filterState.types = checked
      ? [...new Set([...filterState.types, val])]
      : filterState.types.filter((t) => t !== val);
    applyFilters();
  });

  renderCheckList(filterStoreysEl, storeyCounts, filterState.storeys, (val, checked) => {
    filterState.storeys = checked
      ? [...new Set([...filterState.storeys, val])]
      : filterState.storeys.filter((s) => s !== val);
    applyFilters();
  });

  availableFields = [
    { key: FIELD_TYPE, label: 'Tipo IFC' },
    { key: FIELD_STOREY, label: 'Nivel / Piso' },
    ...[...propKeys].sort((a, b) => a.localeCompare(b)).map((key) => ({ key, label: key })),
  ];

  colorizeSelect.replaceChildren();
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'Sin colorizar';
  colorizeSelect.append(noneOpt);
  for (const field of availableFields) {
    const opt = document.createElement('option');
    opt.value = field.key;
    opt.textContent = field.label;
    colorizeSelect.append(opt);
  }
  colorizeSelect.value = filterState.colorizeBy ?? '';

  advField.replaceChildren();
  for (const field of availableFields) {
    const opt = document.createElement('option');
    opt.value = field.key;
    opt.textContent = field.label;
    advField.append(opt);
  }
  populateAdvValues();
}

function populateAdvValues(): void {
  const field = advField.value;
  const elements = ifcViewer.getElements();
  const values = new Set<string>();
  for (const info of elements.values()) {
    const val = getElementFieldValue(info, field);
    if (val) values.add(val);
  }
  advValue.replaceChildren();
  const sorted = [...values].sort((a, b) => a.localeCompare(b));
  for (const val of sorted) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = val;
    advValue.append(opt);
  }
  advAdd.disabled = sorted.length === 0;
}

function renderCheckList(
  container: HTMLElement,
  counts: Map<string, number>,
  selected: string[],
  onToggle: (value: string, checked: boolean) => void,
): void {
  container.replaceChildren();
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [name, count] of entries) {
    const row = document.createElement('div');
    row.className = 'check-item';
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.includes(name);
    checkbox.addEventListener('change', () => onToggle(name, checkbox.checked));
    const text = document.createElement('span');
    text.className = 'check-name';
    text.textContent = name;
    text.title = name;
    label.append(checkbox, text);
    const badge = document.createElement('span');
    badge.className = 'check-count';
    badge.textContent = String(count);
    row.append(label, badge);
    container.append(row);
  }
}

function renderActiveRules(): void {
  activeRulesEl.replaceChildren();
  for (let i = 0; i < filterState.rules.length; i += 1) {
    const rule = filterState.rules[i];
    const chip = document.createElement('span');
    chip.className = 'filter-chip';
    chip.textContent = `${getFieldLabel(rule.field)} = ${rule.value}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.ariaLabel = 'Quitar regla';
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      filterState.rules = filterState.rules.filter((_, idx) => idx !== i);
      applyFilters();
    });
    chip.append(remove);
    activeRulesEl.append(chip);
  }
}

function renderSavedFilters(): void {
  savedFiltersList.replaceChildren();
  if (savedFilters.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = 'Sin filtros guardados en esta obra';
    savedFiltersList.append(empty);
    return;
  }
  for (const item of savedFilters) {
    const li = document.createElement('li');
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'saved-apply';
    const groupName = item.groupId ? projectGroups.find((g) => g.id === item.groupId)?.name : null;
    const scopeTag = groupName ? `Grupo: ${groupName}` : SCOPE_LABEL[item.scope];
    applyBtn.textContent = `${item.name} (${scopeTag})`;
    applyBtn.addEventListener('click', () => {
      filterState = {
        ...createEmptyFilterState(),
        ...item.state,
        types: [...(item.state.types ?? [])],
        storeys: [...(item.state.storeys ?? [])],
        rules: (item.state.rules ?? []).map((r) => ({ ...r })),
      };
      syncControlsFromState();
      applyFilters();
      flashStatus(`Filtro aplicado: ${item.name}`);
    });
    li.append(applyBtn);

    if (currentUser && (item.ownerId === currentUser.id || activeAccess?.isAdmin)) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn';
      delBtn.ariaLabel = `Eliminar filtro ${item.name}`;
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', async () => {
        if (!activeProjectId) return;
        await api.deleteFilter(activeProjectId, item.id);
        savedFilters = savedFilters.filter((f) => f.id !== item.id);
        renderSavedFilters();
      });
      li.append(delBtn);
    }
    savedFiltersList.append(li);
  }
}

function syncControlsFromState(): void {
  filterSearch.value = filterState.search;
  colorizeSelect.value = filterState.colorizeBy ?? '';
  const elements = ifcViewer.getElements();
  if (elements.size > 0) {
    rebuildFilterOptions(elements);
  }
}

function applyFilters(): void {
  const elements = ifcViewer.getElements();
  if (elements.size === 0) return;

  const visibleIds = computeVisibleIds(elements, filterState);
  const { colors, legend } = computeColorMap(elements, visibleIds, filterState.colorizeBy);
  ifcViewer.applyVisibilityAndColors(visibleIds, colors);

  filterSummary.textContent = `${visibleIds.size} / ${elements.size} visibles`;
  el('ifc-count').textContent =
    visibleIds.size === elements.size
      ? `${elements.size} elementos`
      : `${visibleIds.size} / ${elements.size} visibles`;

  const activeCount = countActiveFilters(filterState);
  toggleFiltersBtn.textContent = activeCount > 0 ? `Filtros (${activeCount})` : 'Filtros';

  renderActiveRules();

  colorizeLegend.replaceChildren();
  if (legend.length > 0) {
    for (const item of legend) {
      const li = document.createElement('li');
      const left = document.createElement('div');
      left.className = 'color-legend-left';
      const swatch = document.createElement('span');
      swatch.className = 'color-swatch';
      swatch.style.background = item.color;
      const text = document.createElement('span');
      text.textContent = item.label;
      text.title = item.label;
      left.append(swatch, text);
      const count = document.createElement('span');
      count.className = 'check-count';
      count.textContent = String(item.count);
      li.append(left, count);
      colorizeLegend.append(li);
    }
    colorizeLegend.hidden = false;
  } else {
    colorizeLegend.hidden = true;
  }

  const hash = encodeFilterToHash(filterState);
  if (window.location.hash !== hash && !window.location.hash.includes('invite=')) {
    window.history.replaceState(null, '', hash || window.location.pathname + window.location.search);
  }
}

function isolateSelected(): void {
  const id = ifcViewer.getSelectedExpressId();
  if (id === null) return;
  filterState.isolatedIds = [id];
  applyFilters();
}

function hideSelected(): void {
  const id = ifcViewer.getSelectedExpressId();
  if (id === null) return;
  if (!filterState.hiddenIds.includes(id)) {
    filterState.hiddenIds = [...filterState.hiddenIds, id];
  }
  applyFilters();
}

async function copyViewLink(): Promise<void> {
  const hash = encodeFilterToHash(filterState);
  const url = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
  try {
    await navigator.clipboard.writeText(url);
    flashStatus('Enlace de vista copiado al portapapeles');
  } catch {
    flashStatus('Enlace actualizado en la barra de direcciones');
  }
}

// ---------- Incidencias (persistidas en BDD) ----------

type IncidView = 'list' | 'form' | 'detail';

function showIncidView(view: IncidView): void {
  incidViewList.hidden = view !== 'list';
  incidViewForm.hidden = view !== 'form';
  incidViewDetail.hidden = view !== 'detail';
}

function openIncidDrawer(view: IncidView = 'list'): void {
  filterDrawer.hidden = true;
  toggleFiltersBtn.setAttribute('aria-expanded', 'false');
  incidenciasDrawer.hidden = false;
  incidenciasToggle.setAttribute('aria-expanded', 'true');
  if (view === 'list') renderIncidList();
  showIncidView(view);
}

function closeIncidDrawer(): void {
  incidenciasDrawer.hidden = true;
  incidenciasToggle.setAttribute('aria-expanded', 'false');
  currentIncidId = null;
  formContext = null;
}

function filtroIncidActual(): FiltroIncidencias {
  return {
    estado: incidFEstado.value as IncidenciaEstado | '',
    disciplina: incidFDisciplina.value,
    responsable: incidFResponsable.value,
    nivel: incidFNivel.value,
    texto: incidSearch.value,
  };
}

function fillSelect(select: HTMLSelectElement, options: string[], allLabel: string, keep: string): void {
  select.replaceChildren();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = allLabel;
  select.append(all);
  for (const value of options) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = value;
    select.append(opt);
  }
  select.value = options.includes(keep) ? keep : '';
}

function renderIncidList(): void {
  const keep = filtroIncidActual();
  fillSelect(incidFDisciplina, uniq([...DISCIPLINAS, ...incidencias.map((i) => i.disciplina)]), 'Todos los tipos', keep.disciplina);
  fillSelect(incidFResponsable, uniq(incidencias.map((i) => i.responsable).filter(Boolean)), 'Todos los responsables', keep.responsable);
  fillSelect(incidFNivel, uniq(incidencias.map((i) => i.elemento?.nivel ?? '').filter(Boolean)), 'Todos los niveles', keep.nivel);

  const lista = filtrarIncidencias(incidencias, filtroIncidActual())
    .sort((a, b) => b.creadaEn.localeCompare(a.creadaEn)) as ServerIncidencia[];

  incidList.replaceChildren();
  if (lista.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'incid-muted';
    empty.textContent = incidencias.length === 0
      ? 'Aún no hay incidencias en esta obra.'
      : 'Ningún registro coincide con los filtros.';
    incidList.append(empty);
  }

  for (const inc of lista) {
    const li = document.createElement('li');
    li.className = 'incid-item';
    li.style.setProperty('--estado-color', ESTADO_COLOR[inc.estado]);
    li.tabIndex = 0;
    li.setAttribute('role', 'button');

    const top = document.createElement('div');
    top.className = 'incid-item-top';
    const code = document.createElement('span');
    code.textContent = inc.codigo;
    const estado = document.createElement('span');
    estado.className = 'incid-badge';
    estado.textContent = ESTADO_LABEL[inc.estado];
    top.append(code, estado);

    const title = document.createElement('div');
    title.className = 'incid-item-title';
    title.textContent = inc.titulo;

    const meta = document.createElement('div');
    meta.className = 'incid-item-meta';
    const partes = [
      inc.responsable ? `Resp.: ${inc.responsable}` : 'Sin asignar',
      inc.plazo ? `Plazo ${inc.plazo}` : '',
      inc.elemento?.nivel ?? '',
    ].filter(Boolean);
    meta.textContent = partes.join(' · ');

    li.append(top, title, meta);
    if (inc.pendingSync) {
      const pend = document.createElement('span');
      pend.className = 'incid-badge incid-badge-pending';
      pend.textContent = inc.syncError ? 'Error al subir' : 'Pendiente de subir';
      li.append(pend);
    }
    if (currentRevision && inc.revision && inc.revision !== currentRevision) {
      const warn = document.createElement('span');
      warn.className = 'incid-badge incid-badge-warn';
      warn.textContent = 'Otra revisión del IFC';
      li.append(warn);
    }

    const open = () => openDetail(inc.id);
    li.addEventListener('click', open);
    li.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    incidList.append(li);
  }

  incidenciasSummary.textContent = `${lista.length} de ${incidencias.length} registros`;
  incidenciasToggle.textContent = incidencias.length > 0 ? `Incidencias (${incidencias.length})` : 'Incidencias';
  mobileUi.setIssuesBadgeCount(incidencias.filter((i) => i.estado !== 'cerrada').length);
}

function openForm(): void {
  clearPendingFormPhotos();
  const sel = currentSelection;
  formContext = {
    elemento: sel
      ? { expressId: sel.expressId, globalId: sel.globalId, nombre: sel.name, tipoIfc: sel.type, nivel: sel.storey }
      : null,
    vista: modelLoaded ? ifcViewer.getViewpoint() : null,
  };
  formElemento.textContent = sel
    ? `${sel.name} · ${sel.type} · ${sel.storey}`
    : modelLoaded
      ? 'Sin elemento seleccionado: se guardará la vista actual.'
      : 'Sin modelo abierto: se guardará a nivel de obra.';

  formRecordType.value = 'incidencia';
  formTitulo.value = '';
  formDescripcion.value = '';
  formPrioridad.value = 'media';
  formPlazo.value = '';
  formError.hidden = true;
  formError.textContent = '';
  clearPendingFormPhotos();

  formDisciplina.replaceChildren();
  for (const d of DISCIPLINAS) {
    const opt = document.createElement('option');
    opt.value = d;
    opt.textContent = d;
    formDisciplina.append(opt);
  }
  formDisciplina.value = 'Arquitectura';

  formGroup.replaceChildren();
  const noGroup = document.createElement('option');
  noGroup.value = '';
  noGroup.textContent = 'Sin grupo asignado';
  formGroup.append(noGroup);
  for (const g of projectGroups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    formGroup.append(opt);
  }

  formUser.replaceChildren();
  const noUser = document.createElement('option');
  noUser.value = '';
  noUser.textContent = 'Sin usuario específico';
  formUser.append(noUser);
  for (const u of projectMembers) {
    const opt = document.createElement('option');
    opt.value = u.id;
    opt.textContent = u.status === 'invited' ? `${u.fullName} (Invitado)` : u.fullName;
    formUser.append(opt);
  }

  openIncidDrawer('form');
  formTitulo.focus();
}

function openDetail(id: string): void {
  currentIncidId = id;
  renderDetail();
  showIncidView('detail');
}

function renderDetail(error = '', textoPrevio = ''): void {
  for (const url of detailBlobUrls) URL.revokeObjectURL(url);
  detailBlobUrls = [];
  detailContent.replaceChildren();
  const inc = incidencias.find((i) => i.id === currentIncidId);
  if (!inc) {
    const p = document.createElement('p');
    p.className = 'incid-muted';
    p.textContent = 'El registro ya no existe.';
    detailContent.append(p);
    return;
  }

  const rol = effectiveRol();

  const head = document.createElement('div');
  const codeBadge = document.createElement('span');
  codeBadge.className = 'incid-badge';
  codeBadge.textContent = inc.codigo;
  const estadoBadge = document.createElement('span');
  estadoBadge.className = 'incid-badge';
  estadoBadge.style.background = ESTADO_COLOR[inc.estado];
  estadoBadge.style.color = '#fff';
  estadoBadge.textContent = ESTADO_LABEL[inc.estado];
  const prioBadge = document.createElement('span');
  prioBadge.className = 'incid-badge';
  prioBadge.textContent = `Prioridad ${inc.prioridad}`;
  const discBadge = document.createElement('span');
  discBadge.className = 'incid-badge';
  discBadge.textContent = inc.disciplina;
  head.append(codeBadge, ' ', estadoBadge, ' ', prioBadge, ' ', discBadge);
  if (inc.pendingSync) {
    const pendBadge = document.createElement('span');
    pendBadge.className = 'incid-badge incid-badge-pending';
    pendBadge.textContent = inc.syncError ? 'Error al subir' : 'Pendiente de subir';
    head.append(' ', pendBadge);
  }

  const title = document.createElement('h3');
  title.className = 'incid-detail-title';
  title.textContent = inc.titulo;

  detailContent.append(head, title);
  if (inc.descripcion) {
    const desc = document.createElement('p');
    desc.className = 'incid-muted';
    desc.textContent = inc.descripcion;
    detailContent.append(desc);
  }

  const groupName = inc.assignedGroupId
    ? projectGroups.find((g) => g.id === inc.assignedGroupId)?.name ?? ''
    : '';

  const grid = document.createElement('dl');
  grid.className = 'incid-meta-grid';
  const metaRows: Array<[string, string]> = [
    ['Responsable', inc.responsable || groupName || 'Sin asignar'],
    ['Grupo', groupName || '—'],
    ['Plazo', inc.plazo ?? 'Sin plazo'],
    ['Elemento', inc.elemento ? `${inc.elemento.nombre} (${inc.elemento.tipoIfc})` : 'Sin elemento'],
    ['Nivel', inc.elemento?.nivel ?? '—'],
    ['GlobalId', inc.elemento?.globalId || '—'],
    ['Archivo', inc.archivo || '—'],
    ['Creada', `${fechaLocal(inc.creadaEn)} por ${inc.creadaPor}`],
  ];
  for (const [k, v] of metaRows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    grid.append(dt, dd);
  }
  detailContent.append(grid);

  if (inc.vista || inc.elemento) {
    const verBtn = document.createElement('button');
    verBtn.type = 'button';
    verBtn.className = 'mini-btn';
    verBtn.textContent = 'Ver en modelo';
    verBtn.disabled = !modelLoaded;
    verBtn.addEventListener('click', () => verEnModelo(inc));
    detailContent.append(verBtn);
  }

  // Adjuntos / Fotos
  const attBox = document.createElement('div');
  attBox.className = 'attachments-box';
  const attLabel = document.createElement('span');
  attLabel.className = 'filter-label';
  attLabel.textContent = `Fotos y adjuntos (${inc.adjuntos.length})`;
  attBox.append(attLabel);

  if (inc.adjuntos.length > 0) {
    const list = document.createElement('div');
    list.className = 'attachments-list';
    for (const att of inc.adjuntos) {
      const a = document.createElement('a');
      a.href = att.url || '#';
      a.target = '_blank';
      a.rel = 'noopener';
      if (att.mimeType.startsWith('image/')) {
        const img = document.createElement('img');
        img.alt = att.filename;
        img.className = 'attachment-thumb';
        if (att.localPath) {
          void getLocalFileDisplayUrl(att.localPath, att.mimeType).then((u) => {
            if (!u) return;
            if (u.startsWith('blob:')) detailBlobUrls.push(u);
            img.src = u;
            a.href = u;
          });
        } else if (att.url) {
          void fetchAuthenticatedMediaUrl(att.url)
            .then((u) => {
              if (u.startsWith('blob:')) detailBlobUrls.push(u);
              img.src = u;
              a.href = u;
            })
            .catch(() => {
              img.alt = `${att.filename} (solo con conexión)`;
            });
        }
        a.append(img);
      } else {
        a.className = 'attachment-link';
        a.textContent = att.pendingSync ? `${att.filename} (pendiente)` : att.filename;
      }
      list.append(a);
    }
    attBox.append(list);
  }

  const attachFileToIssue = async (rawFile: File) => {
    if (!activeProjectId) return;
    const f = await compressImageFile(rawFile, rawFile.name);
    if (!isOnline() || inc.id.startsWith('local-issue-')) {
      await queueIssueAttachmentOffline(activeProjectId, inc.id, f);
      await reloadIssuesFromCacheAndOutbox(activeProjectId);
      await mobileUi.refreshIndicators();
      flashStatus(`Foto guardada sin conexión: ${f.name}`);
      return;
    }
    try {
      const { attachment } = await api.uploadIssueAttachment(activeProjectId, inc.id, f);
      inc.adjuntos = [...inc.adjuntos, attachment];
      renderDetail();
      flashStatus(`Adjunto subido: ${f.name}`);
    } catch (e) {
      if (isNetworkError(e)) {
        markServerReachable(false);
        await queueIssueAttachmentOffline(activeProjectId, inc.id, f);
        await reloadIssuesFromCacheAndOutbox(activeProjectId);
        await mobileUi.refreshIndicators();
        flashStatus(`Sin red: foto guardada en cola (${f.name})`);
        return;
      }
      renderDetail(e instanceof Error ? e.message : 'No se pudo subir el adjunto.');
    }
  };

  const attActionsRow = document.createElement('div');
  attActionsRow.className = 'adv-row';

  const cameraBtn = document.createElement('button');
  cameraBtn.type = 'button';
  cameraBtn.className = 'mini-btn';
  cameraBtn.textContent = '📷 Tomar foto';
  cameraBtn.addEventListener('click', async () => {
    try {
      const photo = await capturePhoto('camera');
      if (photo) await attachFileToIssue(photo);
    } catch (e) {
      renderDetail(e instanceof Error ? e.message : 'No se pudo abrir la cámara.');
    }
  });

  const uploadAttLabel = document.createElement('label');
  uploadAttLabel.className = 'mini-btn';
  uploadAttLabel.textContent = '+ Adjuntar archivo';
  const uploadAttInput = document.createElement('input');
  uploadAttInput.type = 'file';
  uploadAttInput.accept = 'image/*,.pdf';
  uploadAttInput.className = 'visually-hidden';
  uploadAttInput.addEventListener('change', async () => {
    const f = uploadAttInput.files?.[0];
    uploadAttInput.value = '';
    if (f) await attachFileToIssue(f);
  });
  uploadAttLabel.append(uploadAttInput);
  attActionsRow.append(cameraBtn, uploadAttLabel);
  attBox.append(attActionsRow);
  detailContent.append(attBox);

  // Acciones según rol real
  const acciones = accionesDisponibles(inc, rol);
  const texto = document.createElement('textarea');
  texto.className = 'filter-input';
  texto.rows = 2;
  texto.placeholder = 'Comentario (obligatorio para comentar, devolver o reabrir)';
  texto.value = textoPrevio;
  detailContent.append(texto);

  if (error) {
    const err = document.createElement('p');
    err.className = 'incid-error';
    err.setAttribute('role', 'alert');
    err.textContent = error;
    detailContent.append(err);
  }

  const row = document.createElement('div');
  row.className = 'incid-actions';
  for (const accion of acciones) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = accion === 'comentar' ? 'mini-btn' : 'mini-btn mini-btn-primary';
    btn.textContent = ACCIONES[accion].label;
    btn.addEventListener('click', () => void ejecutarAccion(inc.id, accion, texto.value));
    row.append(btn);
  }
  detailContent.append(row);

  const histTitle = document.createElement('span');
  histTitle.className = 'filter-label';
  histTitle.textContent = 'Historial';
  const hist = document.createElement('ul');
  hist.className = 'incid-history';
  for (const ev of inc.eventos) {
    const li = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = `${fechaLocal(ev.fecha)} · ${ev.autor}`;
    li.append(time);
    let linea = '';
    if (ev.tipo === 'creada') linea = 'Registro creado';
    else if (ev.tipo === 'comentario') linea = `Comentario: ${ev.texto ?? ''}`;
    else if (ev.accion) {
      const nombre = ACCIONES[ev.accion].label;
      linea = `${nombre}${ev.de && ev.a && ev.de !== ev.a ? ` (${ESTADO_LABEL[ev.de]} → ${ESTADO_LABEL[ev.a]})` : ''}`;
      if (ev.texto) linea += `: ${ev.texto}`;
    }
    li.append(document.createTextNode(linea));
    hist.append(li);
  }
  detailContent.append(histTitle, hist);
}

async function ejecutarAccion(id: string, accion: IncidenciaAccion, texto: string): Promise<void> {
  if (!activeProjectId || !currentUser) return;
  const trimmed = texto.trim();
  if ((accion === 'comentar' || accion === 'devolver' || accion === 'reabrir') && !trimmed) {
    renderDetail('Escribe un comentario para esta acción.', texto);
    return;
  }

  const queueLocally = async () => {
    await queueIssueActionOffline(activeProjectId!, id, accion, trimmed, currentUser!);
    await reloadIssuesFromCacheAndOutbox(activeProjectId!);
    await mobileUi.refreshIndicators();
    flashStatus(`Guardado sin conexión (${ACCIONES[accion].label})`);
  };

  if (!isOnline() || id.startsWith('local-issue-')) {
    await queueLocally();
    return;
  }

  try {
    const { issue } = await api.applyIssueAction(activeProjectId, id, accion, trimmed);
    incidencias = incidencias.map((i) => (i.id === id ? issue : i));
    refreshMarks();
    renderIncidList();
    renderDetail();
    flashStatus(`${issue.codigo}: ${ACCIONES[accion].label}`);
  } catch (error) {
    if (isNetworkError(error)) {
      markServerReachable(false);
      await queueLocally();
      return;
    }
    renderDetail(error instanceof Error ? error.message : 'No se pudo aplicar la acción.', texto);
  }
}

function verEnModelo(inc: Incidencia): void {
  if (!modelLoaded) return;
  if (inc.vista) ifcViewer.setViewpoint(inc.vista);
  if (inc.elemento) {
    const id = ifcViewer.findExpressIdByGlobalId(inc.elemento.globalId);
    if (id === null) {
      flashStatus('El elemento de esta incidencia no existe en el modelo abierto.');
      return;
    }
    const info = ifcViewer.getElements().get(id);
    if (info && !matchesFilter(info, filterState)) {
      filterState = createEmptyFilterState();
      syncControlsFromState();
      applyFilters();
    }
    ifcViewer.selectByExpressId(id);
  }
}

function exportarCsv(): void {
  const lista = filtrarIncidencias(incidencias, filtroIncidActual());
  const blob = new Blob(['\ufeff' + toCsv(lista)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `incidencias-${(currentFileName || 'obra').replace(/\.ifc$/i, '')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- Eventos ----------

loginServerTest.addEventListener('click', async () => {
  loginServerStatus.hidden = false;
  loginServerStatus.textContent = 'Probando conexión…';
  const res = await testServerConnection(loginServerUrl.value);
  loginServerStatus.textContent = res.ok
    ? `✓ Conectado (${res.latencyMs} ms)`
    : `✕ ${res.error || 'No responde'}`;
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  try {
    if (!loginServerBox.hidden) {
      await setServerUrl(loginServerUrl.value);
    }
    const res = await api.login(loginEmail.value, loginPassword.value);
    if (res.token) await setAuthToken(res.token);
    await setCachedUser(res.user);
    loginPassword.value = '';
    await onAuthenticated(res.user);
  } catch (e) {
    loginError.textContent = e instanceof Error ? e.message : 'Error al iniciar sesión.';
    loginError.hidden = false;
  }
});

inviteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeInviteToken) return;
  inviteError.hidden = true;
  try {
    const res = await api.acceptInvite(activeInviteToken, inviteName.value, invitePassword.value);
    if (res.token) await setAuthToken(res.token);
    await setCachedUser(res.user);
    activeInviteToken = null;
    window.history.replaceState(null, '', window.location.pathname);
    await onAuthenticated(res.user, res.projectId);
    flashStatus('¡Bienvenido! Invitación aceptada.');
  } catch (e) {
    inviteError.textContent = e instanceof Error ? e.message : 'No se pudo aceptar la invitación.';
    inviteError.hidden = false;
  }
});

logoutBtn.addEventListener('click', async () => {
  await api.logout().catch(() => {});
  await setAuthToken(null);
  await setCachedUser(null);
  showLogin();
});

projectSelect.addEventListener('change', () => {
  if (projectSelect.value) void enterProject(projectSelect.value);
});

openHubBtn.addEventListener('click', () => void showProjectsHub(true));
hubSearch.addEventListener('input', renderProjectsHub);
hubNewProjectBtn.addEventListener('click', () => openSettings('nueva-obra'));

openSettingsBtn.addEventListener('click', () => openSettings('obra'));
closeSettingsModal.addEventListener('click', () => {
  settingsModal.hidden = true;
});
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) settingsModal.hidden = true;
});
for (const btn of settingsTabs) {
  btn.addEventListener('click', () => showSettingsTab(btn.dataset.settingsTab as SettingsTab));
}

editProjectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeProjectId) return;
  epError.hidden = true;
  try {
    const { project: updated } = await api.updateProject(activeProjectId, {
      name: epName.value,
      code: epCode.value,
      description: epDesc.value,
    });
    projects = projects.map((p) => (p.id === updated.id ? { ...p, ...updated } : p));
    renderProjectSelect();
    await selectProject(updated.id);
    renderObraPanel();
    flashStatus(`Obra actualizada: ${updated.name}`);
  } catch (e) {
    epError.textContent = e instanceof Error ? e.message : 'No se pudo guardar la obra.';
    epError.hidden = false;
  }
});

newProjectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  projError.hidden = true;
  try {
    const { project } = await api.createProject(projName.value, projCode.value, projDesc.value);
    projects = [project, ...projects];
    renderProjectSelect();
    newProjectForm.reset();
    settingsModal.hidden = true;
    await enterProject(project.id);
    flashStatus(`Obra creada: ${project.name}`);
  } catch (e) {
    projError.textContent = e instanceof Error ? e.message : 'No se pudo crear la obra.';
    projError.hidden = false;
  }
});

savedIfcSelect.addEventListener('change', () => {
  const revId = savedIfcSelect.value;
  if (!revId) return;
  const doc = projectDocuments.find((d) => d.revisions.some((r) => r.id === revId));
  if (doc) void openSavedIfc(doc, revId);
});

savedPlanSelect.addEventListener('change', () => {
  const revId = savedPlanSelect.value;
  if (!revId) return;
  const doc = projectDocuments.find((d) => d.revisions.some((r) => r.id === revId));
  if (doc) void openSavedPlan(doc, revId);
  renderPlansTree();
});

for (const btn of viewModeButtons) {
  btn.addEventListener('click', () => setViewMode(btn.dataset.viewMode as ViewMode));
}
const savedViewMode = localStorage.getItem(VIEW_MODE_KEY);
setViewMode(savedViewMode === '3d' || savedViewMode === '2d' || savedViewMode === 'split' ? savedViewMode : 'split');

togglePlansDrawerBtn.addEventListener('click', () => {
  const open = plansDrawer.hidden;
  plansDrawer.hidden = !open;
  togglePlansDrawerBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    renderPlansTree();
    if (activeProjectId) void loadPlanCatalog(activeProjectId);
  }
});
closePlansDrawerBtn.addEventListener('click', () => {
  plansDrawer.hidden = true;
  togglePlansDrawerBtn.setAttribute('aria-expanded', 'false');
});
for (const tab of plansTabs) {
  tab.addEventListener('click', () => {
    plansGroupMode = tab.dataset.plansGroup === 'discipline' ? 'discipline' : 'storey';
    for (const t of plansTabs) {
      const active = t === tab;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    }
    renderPlansTree();
  });
}
plansSearch.addEventListener('input', renderPlansTree);

saveFilterScope.addEventListener('change', () => {
  saveFilterGroup.hidden = saveFilterScope.value !== 'group';
});

saveFilterBtn.addEventListener('click', async () => {
  if (!activeProjectId) return;
  const name = saveFilterName.value.trim();
  if (!name) return;
  const scope = saveFilterScope.value as ServerSavedFilter['scope'];
  try {
    const { filter } = await api.createFilter(activeProjectId, {
      name,
      scope,
      groupId: scope === 'group' ? saveFilterGroup.value || null : null,
      state: {
        search: filterState.search,
        types: [...filterState.types],
        storeys: [...filterState.storeys],
        rules: filterState.rules.map((r) => ({ ...r })),
        colorizeBy: filterState.colorizeBy,
      },
    });
    savedFilters = [filter, ...savedFilters];
    saveFilterName.value = '';
    renderSavedFilters();
    flashStatus(`Filtro guardado en BDD: ${name}`);
  } catch (e) {
    flashStatus(e instanceof Error ? e.message : 'No se pudo guardar el filtro.');
  }
});

formPhotoCamera.addEventListener('click', async () => {
  try {
    const photo = await capturePhoto('camera');
    if (!photo) return;
    pendingFormPhotos.push({ file: photo, previewUrl: URL.createObjectURL(photo) });
    renderPendingFormPhotos();
  } catch (e) {
    formError.hidden = false;
    formError.textContent = e instanceof Error ? e.message : 'No se pudo abrir la cámara.';
  }
});

formPhotoGallery.addEventListener('click', async () => {
  try {
    const photo = await capturePhoto('gallery');
    if (!photo) return;
    pendingFormPhotos.push({ file: photo, previewUrl: URL.createObjectURL(photo) });
    renderPendingFormPhotos();
  } catch (e) {
    formError.hidden = false;
    formError.textContent = e instanceof Error ? e.message : 'No se pudo seleccionar la imagen.';
  }
});

formSave.addEventListener('click', async () => {
  if (!formContext || !activeProjectId || !currentUser) return;
  formError.hidden = true;
  const titulo = formTitulo.value.trim();
  if (!titulo) {
    formError.hidden = false;
    formError.textContent = 'El título es obligatorio.';
    return;
  }
  const selectedUser = projectMembers.find((u) => u.id === formUser.value);
  const selectedGroup = projectGroups.find((g) => g.id === formGroup.value);
  const responsable = selectedUser?.fullName ?? selectedGroup?.name ?? '';
  const photosToUpload = pendingFormPhotos.map((p) => p.file);
  formSave.disabled = true;
  try {
    const result = await createIssueWithOfflineSupport(
      activeProjectId,
      {
        recordType: formRecordType.value as ServerIncidencia['recordType'],
        titulo,
        descripcion: formDescripcion.value.trim(),
        disciplina: formDisciplina.value,
        prioridad: formPrioridad.value as IncidenciaPrioridad,
        responsable,
        assignedGroupId: formGroup.value || null,
        assignedUserId: formUser.value || null,
        plazo: formPlazo.value || null,
        documentRevisionId: currentDocumentRevisionId,
        archivo: currentFileName,
        revision: currentRevision,
        elemento: formContext.elemento,
        vista: formContext.vista,
      },
      photosToUpload,
      currentUser,
    );

    clearPendingFormPhotos();
    formContext = null;

    if (result.mode === 'online') {
      // Traer la incidencia ya con sus fotos recién subidas si había fotos
      if (photosToUpload.length > 0) {
        try {
          const fresh = await api.listIssues(activeProjectId);
          incidencias = await mergeIssuesWithOutbox(activeProjectId, fresh.issues);
        } catch {
          incidencias = [result.issue, ...incidencias];
        }
      } else {
        incidencias = [result.issue, ...incidencias];
      }
      refreshMarks();
      renderIncidList();
      await mobileUi.refreshIndicators();
      flashStatus(`Guardado en BDD: ${result.issue.codigo}`);
      openDetail(result.issue.id);
    } else {
      await reloadIssuesFromCacheAndOutbox(activeProjectId);
      await mobileUi.refreshIndicators();
      flashStatus(`Guardado sin conexión (${result.localCode}). Se subirá al volver el WiFi.`);
      openDetail(result.localIssueId);
    }
  } catch (error) {
    formError.hidden = false;
    formError.textContent = error instanceof Error ? error.message : 'No se pudo crear el registro.';
  } finally {
    formSave.disabled = false;
  }
});
formCancel.addEventListener('click', () => {
  clearPendingFormPhotos();
  formContext = null;
  renderIncidList();
  showIncidView('list');
});
detailBack.addEventListener('click', () => {
  currentIncidId = null;
  renderIncidList();
  showIncidView('list');
});

incidenciasToggle.addEventListener('click', () => {
  if (incidenciasDrawer.hidden) openIncidDrawer('list');
  else closeIncidDrawer();
});
closeIncidenciasBtn.addEventListener('click', closeIncidDrawer);
incidNewBtn.addEventListener('click', openForm);
selCrearBtn.addEventListener('click', () => {
  if (currentSelection) openForm();
});
for (const control of [incidSearch, incidFEstado, incidFDisciplina, incidFResponsable, incidFNivel]) {
  control.addEventListener(control === incidSearch ? 'input' : 'change', renderIncidList);
}
incidExportBtn.addEventListener('click', exportarCsv);

toggleFiltersBtn.addEventListener('click', () => {
  const open = filterDrawer.hidden;
  if (open) {
    closeIncidDrawer();
    filterDrawer.hidden = false;
  } else {
    filterDrawer.hidden = true;
  }
  toggleFiltersBtn.setAttribute('aria-expanded', String(open));
});
closeFiltersBtn.addEventListener('click', () => {
  filterDrawer.hidden = true;
  toggleFiltersBtn.setAttribute('aria-expanded', 'false');
});
copyViewLinkBtn.addEventListener('click', () => void copyViewLink());

filterSearch.addEventListener('input', () => {
  filterState.search = filterSearch.value;
  applyFilters();
});
colorizeSelect.addEventListener('change', () => {
  filterState.colorizeBy = colorizeSelect.value || null;
  applyFilters();
});
advField.addEventListener('change', () => populateAdvValues());
advAdd.addEventListener('click', () => {
  if (!advField.value || !advValue.value) return;
  addFilterRule(advField.value, advValue.value);
});

btnIsolate.addEventListener('click', isolateSelected);
btnHide.addEventListener('click', hideSelected);
selIsolateBtn.addEventListener('click', isolateSelected);
selHideBtn.addEventListener('click', hideSelected);
selFilterTypeBtn.addEventListener('click', () => {
  if (!currentSelection) return;
  filterState.types = [currentSelection.type];
  syncControlsFromState();
  applyFilters();
});
selFilterStoreyBtn.addEventListener('click', () => {
  if (!currentSelection) return;
  filterState.storeys = [currentSelection.storey];
  syncControlsFromState();
  applyFilters();
});

btnShowAll.addEventListener('click', () => {
  filterState.hiddenIds = [];
  filterState.isolatedIds = null;
  applyFilters();
});
btnClearFilters.addEventListener('click', () => {
  filterState = createEmptyFilterState();
  syncControlsFromState();
  applyFilters();
});

window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l' && !copyViewLinkBtn.disabled) {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    event.preventDefault();
    void copyViewLink();
  }
});

lookMode.addEventListener('click', () => {
  const looking = lookMode.getAttribute('aria-pressed') !== 'true';
  ifcViewer.setLookMode(looking);
  lookMode.setAttribute('aria-pressed', String(looking));
  lookMode.textContent = looking ? 'Volver a orbitar' : 'Mirar 360°';
  modelHint.textContent = looking
    ? 'Cámara fija · arrastra para mirar en 360° · clic para seleccionar'
    : orbitHint;
});

const pdfViewer = new PdfViewer(pdfCanvas, el('plan-area'), (page, pages, zoom) => {
  el('plan-meta').textContent = `${pages} página${pages === 1 ? '' : 's'}`;
  el('page-indicator').textContent = `${page} / ${pages}`;
  el('zoom-indicator').textContent = `${Math.round(zoom * 100)}%`;
  pdfControls.classList.toggle('is-single-page', pages <= 1);
  prevPage.disabled = page <= 1;
  nextPage.disabled = page >= pages;
  zoomOut.disabled = zoom <= MIN_ZOOM + 0.001;
  zoomIn.disabled = zoom >= MAX_ZOOM - 0.001;
});

ifcInput.addEventListener('change', async () => {
  const file = ifcInput.files?.[0];
  if (!file || !activeProjectId) return;
  closeIncidDrawer();
  ifcStatus.textContent = 'Subiendo y guardando modelo IFC…';
  try {
    const existing = projectDocuments.find((d) => d.kind === 'model_ifc' && d.title === file.name);
    const uploaded = await api.uploadDocument(activeProjectId, file, {
      documentId: existing?.id,
      title: file.name,
    });
    const docsRes = await api.listDocuments(activeProjectId);
    projectDocuments = docsRes.documents;
    renderDocumentSelectors();
    savedIfcSelect.value = uploaded.revision.id;
    await loadIfcFileIntoViewer(file, uploaded.revision.id, `${file.name} (${uploaded.revision.label})`);
    flashStatus(`Modelo guardado (${uploaded.revision.label})`);
  } catch (error) {
    ifcStatus.textContent = error instanceof Error ? error.message : 'No se pudo subir el IFC.';
  }
  ifcInput.value = '';
});

planInput.addEventListener('change', async () => {
  const files = Array.from(planInput.files ?? []);
  if (files.length === 0 || !activeProjectId) return;

  const projectId = activeProjectId;
  const errors: string[] = [];
  let lastUploaded: { file: File; documentId: string; revisionId: string; label: string } | null = null;
  let uploadedCount = 0;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    planStatus.textContent =
      files.length > 1 ? `Subiendo plano ${i + 1} de ${files.length}: ${file.name}…` : 'Subiendo y guardando plano…';
    try {
      const existing = projectDocuments.find((d) => d.kind === 'plan_2d' && d.title === file.name);
      const uploaded = await api.uploadDocument(projectId, file, {
        documentId: existing?.id,
        title: file.name,
        discipline: uploadPlanFolder.value.trim() || existing?.discipline || 'General',
        storey: uploadPlanStorey.value.trim() || existing?.storey || '',
      });
      uploadedCount += 1;
      lastUploaded = {
        file,
        documentId: uploaded.documentId,
        revisionId: uploaded.revision.id,
        label: uploaded.revision.label,
      };
    } catch (error) {
      errors.push(`${file.name}: ${error instanceof Error ? error.message : 'error al subir'}`);
    }
  }

  try {
    const docsRes = await api.listDocuments(projectId);
    projectDocuments = docsRes.documents;
    renderDocumentSelectors();
    if (lastUploaded) {
      savedPlanSelect.value = lastUploaded.revisionId;
      await loadPlanFileIntoViewer(lastUploaded.file);
      // El plano recién subido queda activo y hereda la calibración del nivel si existe
      activePlanDocId = lastUploaded.documentId;
      const uploadedDoc = projectDocuments.find((d) => d.id === lastUploaded.documentId);
      const uploadedRev = uploadedDoc?.revisions.find((r) => r.id === lastUploaded.revisionId);
      activePlanCalibration = uploadedDoc ? resolveCalibrationForPlan(uploadedDoc, uploadedRev).calibration : null;
      updateCalibrationUi();
      syncCameraToPlan();
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'No se pudo actualizar la lista de planos.');
  }

  if (errors.length > 0) {
    planStatus.textContent =
      uploadedCount > 0
        ? `${uploadedCount} subido(s), ${errors.length} con error: ${errors[0]}`
        : errors[0];
  } else if (lastUploaded) {
    flashStatus(
      uploadedCount === 1
        ? `Plano guardado (${lastUploaded.label})`
        : `${uploadedCount} planos guardados`,
    );
  }
  planInput.value = '';
});

let cadViewer: import('./cadViewer').CadViewer | null = null;
prevPage.addEventListener('click', () => void pdfViewer.changePage(-1));
nextPage.addEventListener('click', () => void pdfViewer.changePage(1));
zoomOut.addEventListener('click', () => void pdfViewer.changeZoom(1 / 1.25));
zoomIn.addEventListener('click', () => void pdfViewer.changeZoom(1.25));
const zoomResetEl = el('zoom-indicator');
zoomResetEl.title = 'Clic para ajustar el plano a la pantalla (100%)';
zoomResetEl.style.cursor = 'pointer';
zoomResetEl.addEventListener('click', () => void pdfViewer.resetZoom());

// ---------- Sincronización 2D ↔ 3D (calibración sobre planta del nivel + verificación) ----------

const calibSkipBtn = el<HTMLButtonElement>('calib-skip-btn');
const calibSaveBtn = el<HTMLButtonElement>('calib-save-btn');
const calibRetryBtn = el<HTMLButtonElement>('calib-retry-btn');
const calibStoreySelect = el<HTMLSelectElement>('calib-storey');

function updateCalibrationUi(): void {
  const canEdit = Boolean(activeAccess && (activeAccess.isAdmin || activeAccess.permissions.canUploadDocuments));
  const ready = Boolean(activePlanDocId && !pdfCanvas.hidden && modelLoaded);
  calibratePlanBtn.disabled = !calibStep && (!ready || !canEdit);
  const isCalibrated = Boolean(activePlanCalibration);
  calibratePlanBtn.classList.toggle('is-active', isCalibrated || calibStep !== null);
  if (calibStep) {
    calibratePlanBtn.textContent = 'Cancelar calibración';
    calibratePlanBtn.title = 'Salir de la calibración sin guardar';
  } else {
    calibratePlanBtn.textContent = isCalibrated ? 'Calibrado ✓' : 'Calibrar 3D';
    calibratePlanBtn.title = isCalibrated
      ? 'Plano vinculado al 3D (haz clic en el plano para moverte en el modelo). Clic para recalibrar.'
      : 'Vincular este plano 2D con el modelo 3D (planta del nivel, 2 puntos + verificación)';
  }
}

function syncCameraToPlan(): void {
  // Durante la planta de calibración el cono no aplica (la cámara es cenital)
  if (!activePlanCalibration || pdfCanvas.hidden || !modelLoaded || ifcViewer.isLevelPlanActive()) {
    pdfViewer.setCameraMarker(null);
    return;
  }
  const { pos, dir } = ifcViewer.getCameraPose();
  const marker = worldToPlan(activePlanCalibration, pos, dir);
  pdfViewer.setCameraMarker(marker);
}

function calibrationPins(): Array<{ label: string; u: number; v: number }> {
  const pins: Array<{ label: string; u: number; v: number }> = [];
  if (!calibDraft) return pins;
  if (calibDraft.p1_2d) pins.push({ label: 'A', u: calibDraft.p1_2d.u, v: calibDraft.p1_2d.v });
  if (calibDraft.p2_2d) pins.push({ label: 'B', u: calibDraft.p2_2d.u, v: calibDraft.p2_2d.v });
  if (calibDraft.c_2d) pins.push({ label: 'C', u: calibDraft.c_2d.u, v: calibDraft.c_2d.v });
  return pins;
}

function buildCalibration(d: CalibDraft, precisionM?: number): PlanCalibration | null {
  if (!d.p1_2d || !d.p2_2d || !d.p1_3d || !d.p2_3d) return null;
  const cal: PlanCalibration = {
    p1_2d: d.p1_2d,
    p2_2d: d.p2_2d,
    p1_3d: d.p1_3d,
    p2_3d: d.p2_3d,
    aspectRatio: pdfViewer.getAspectRatio(),
    levelY: d.levelY,
    eyeOffsetY: 1.65,
    ...(precisionM !== undefined ? { precisionM } : {}),
  };
  return isValidCalibration(cal) ? cal : null;
}

function updateCalibBanner(): void {
  if (!calibStep || !calibDraft) {
    calibBanner.hidden = true;
    return;
  }
  const messages: Record<CalibStep, string> = {
    A_2D: 'Paso 1/5 · Planta del nivel: haz clic en el punto A sobre el plano 2D',
    A_3D: 'Paso 2/5 · Haz clic en el mismo punto A en la planta 3D',
    B_2D: 'Paso 3/5 · Haz clic en el punto B sobre el plano 2D (lejos de A)',
    B_3D: 'Paso 4/5 · Haz clic en el mismo punto B en la planta 3D',
    C_2D: 'Paso 5/5 (opcional) · Marca un punto C de verificación en el plano',
    C_3D: 'Verificación · Haz clic en el mismo punto C en la planta 3D',
    CONFIRM: '',
  };
  if (calibStep === 'CONFIRM' && calibDraft.precisionM !== undefined) {
    const cm = Math.round(calibDraft.precisionM * 100);
    calibBannerText.textContent = `Precisión: ±${cm} cm (${precisionLabel(calibDraft.precisionM)})`;
  } else {
    calibBannerText.textContent = messages[calibStep];
  }
  calibStoreySelect.disabled = calibStep !== 'A_2D';
  calibClearBtn.hidden = !(calibStep === 'A_2D' && activePlanCalibration);
  calibSkipBtn.hidden = calibStep !== 'C_2D';
  calibSaveBtn.hidden = calibStep !== 'CONFIRM';
  calibRetryBtn.hidden = calibStep !== 'CONFIRM';
  pdfViewer.setCalibrationPins(calibrationPins());
  calibBanner.hidden = false;
}

function startCalibration(storey: string): boolean {
  const res = ifcViewer.enterLevelPlan(storey);
  if (!res) {
    flashStatus(`El nivel «${storey}» no tiene geometría 3D para calibrar.`);
    return false;
  }
  calibDraft = { storey, levelY: res.levelY };
  calibStep = 'A_2D';
  pdfViewer.setCameraMarker(null);
  updateCalibBanner();
  updateCalibrationUi();
  return true;
}

function cancelCalibration(): void {
  calibStep = null;
  calibDraft = null;
  ifcViewer.setPickPointMode(null);
  ifcViewer.exitLevelPlan();
  calibBanner.hidden = true;
  pdfViewer.setCalibrationPins([]);
  updateCalibrationUi();
  syncCameraToPlan();
}

async function saveCalibration(precisionM?: number): Promise<void> {
  if (!calibDraft || !activeProjectId || !activePlanDocId) return;
  const calibration = buildCalibration(calibDraft, precisionM);
  if (!calibration) {
    flashStatus('La calibración quedó incompleta. Intenta de nuevo.');
    cancelCalibration();
    return;
  }
  try {
    await api.updateDocument(activeProjectId, activePlanDocId, { calibration });
    activePlanCalibration = calibration;
    await refreshProjectDocuments(activeProjectId);
    const msg =
      precisionM !== undefined
        ? `Plano calibrado (precisión ±${Math.round(precisionM * 100)} cm).`
        : 'Plano calibrado sin verificación.';
    cancelCalibration();
    flashStatus(`${msg} Haz clic en el plano para ir a ese punto en el modelo 3D.`);
  } catch (err) {
    flashStatus(err instanceof Error ? err.message : 'No se pudo guardar la calibración.');
    cancelCalibration();
  }
}

function handleCalibrationPlanClick(u: number, v: number): void {
  const d = calibDraft;
  if (!d) return;

  if (calibStep === 'A_2D') {
    d.p1_2d = { u, v };
    calibStep = 'A_3D';
    updateCalibBanner();
    ifcViewer.setPickPointMode((pt) => {
      d.p1_3d = pt;
      ifcViewer.setPickPointMode(null);
      calibStep = 'B_2D';
      updateCalibBanner();
    });
    return;
  }

  if (calibStep === 'B_2D') {
    const p1 = d.p1_2d;
    if (!p1 || Math.hypot(u - p1.u, v - p1.v) < 0.002) {
      flashStatus('El punto B debe estar separado del punto A en el plano.');
      return;
    }
    d.p2_2d = { u, v };
    calibStep = 'B_3D';
    updateCalibBanner();
    ifcViewer.setPickPointMode((pt) => {
      // Si el punto 3D es inválido (p. ej. igual a A), se mantiene el paso y el modo de pick
      if (!buildCalibration({ ...d, p2_3d: pt })) {
        flashStatus('El punto B 3D coincide con A. Elige otro punto del modelo.');
        return;
      }
      d.p2_3d = pt;
      ifcViewer.setPickPointMode(null);
      calibStep = 'C_2D';
      updateCalibBanner();
    });
    return;
  }

  if (calibStep === 'C_2D') {
    d.c_2d = { u, v };
    calibStep = 'C_3D';
    updateCalibBanner();
    ifcViewer.setPickPointMode((pt) => {
      d.c_3d = pt;
      ifcViewer.setPickPointMode(null);
      const cal = buildCalibration(d);
      const err = cal && d.c_2d ? planPointErrorMeters(cal, d.c_2d, pt) : null;
      d.precisionM = err ?? undefined;
      calibStep = 'CONFIRM';
      updateCalibBanner();
    });
  }
}

calibratePlanBtn.addEventListener('click', () => {
  if (calibStep) {
    cancelCalibration();
    return;
  }
  if (!activePlanDocId || !modelLoaded) return;
  const storeys = ifcViewer.getStoreys();
  if (storeys.length === 0) {
    flashStatus('El modelo no tiene niveles para calibrar.');
    return;
  }
  setViewMode('split');
  const docStorey = projectDocuments.find((d) => d.id === activePlanDocId)?.storey ?? '';
  const preferred = storeys.includes(docStorey) ? docStorey : storeys[0];
  calibStoreySelect.replaceChildren(
    ...storeys.map((s) => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      return opt;
    }),
  );
  calibStoreySelect.value = preferred;
  startCalibration(preferred);
});

calibStoreySelect.addEventListener('change', () => {
  if (calibStep !== 'A_2D') return;
  startCalibration(calibStoreySelect.value);
});

calibCancelBtn.addEventListener('click', cancelCalibration);

calibClearBtn.addEventListener('click', async () => {
  if (!activeProjectId || !activePlanDocId) return;
  try {
    await api.updateDocument(activeProjectId, activePlanDocId, { calibration: null });
    activePlanCalibration = null;
    await refreshProjectDocuments(activeProjectId);
    cancelCalibration();
    flashStatus('Calibración 2D ↔ 3D eliminada.');
  } catch (e) {
    flashStatus(e instanceof Error ? e.message : 'No se pudo quitar la calibración.');
  }
});

calibSkipBtn.addEventListener('click', () => void saveCalibration(undefined));
calibSaveBtn.addEventListener('click', () => void saveCalibration(calibDraft?.precisionM));
calibRetryBtn.addEventListener('click', () => {
  if (!calibDraft) return;
  calibDraft.c_2d = undefined;
  calibDraft.c_3d = undefined;
  calibDraft.precisionM = undefined;
  ifcViewer.setPickPointMode(null);
  calibStep = 'C_2D';
  updateCalibBanner();
});

ifcViewer.setOnCameraMove(() => {
  syncCameraToPlan();
});

pdfViewer.setClickHandler((u, v) => {
  if (calibStep) {
    handleCalibrationPlanClick(u, v);
    return;
  }
  // Teletransporte 2D → 3D con clic/toque directo cuando el plano está calibrado
  if (activePlanCalibration && modelLoaded) {
    const world = planToWorld(activePlanCalibration, u, v);
    if (world) {
      ifcViewer.teleportTo(world);
      syncCameraToPlan();
      if (isMobileLayout() && workspaceEl.dataset.viewMode === '2d') {
        setViewMode('3d');
        mobileUi.setActiveMobileTab('3d');
        flashStatus('Ubicado en 3D · Toca Planos para volver.');
      }
    }
  }
});

void bootstrap();
