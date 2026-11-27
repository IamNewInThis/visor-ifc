import './style.css';
import { IfcViewer, type IfcSelection } from './ifcViewer';
import { PdfViewer } from './pdfViewer';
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
  loadSavedFilters,
  saveSavedFilters,
  type FilterState,
  type IfcElementInfo,
  type SavedFilter,
} from './ifcFilter';

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Falta el elemento ${id}`);
  return found as T;
}

const ifcInput = el<HTMLInputElement>('ifc-file');
const planInput = el<HTMLInputElement>('plan-file');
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

// Controles de filtros BIM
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
const saveFilterBtn = el<HTMLButtonElement>('save-filter-btn');
const savedFiltersList = el<HTMLUListElement>('saved-filters-list');

const selIsolateBtn = el<HTMLButtonElement>('sel-isolate');
const selHideBtn = el<HTMLButtonElement>('sel-hide');
const selFilterTypeBtn = el<HTMLButtonElement>('sel-filter-type');
const selFilterStoreyBtn = el<HTMLButtonElement>('sel-filter-storey');

const orbitHint = window.matchMedia('(pointer: coarse)').matches
  ? 'Arrastrar para orbitar · usa Mirar 360° para fijar cámara'
  : 'Arrastrar para orbitar · Shift + arrastrar para mirar 360° · clic para seleccionar';
modelHint.textContent = orbitHint;

let filterState: FilterState = createEmptyFilterState();
let currentSelection: IfcSelection | null = null;
let savedFilters: SavedFilter[] = loadSavedFilters();
let availableFields: Array<{ key: string; label: string }> = [];
let statusTimer: number | null = null;

function flashStatus(message: string): void {
  ifcStatus.textContent = message;
  if (statusTimer !== null) window.clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    if (ifcStatus.textContent === message) ifcStatus.textContent = '';
  }, 2600);
}

function showSelection(value: IfcSelection | null): void {
  currentSelection = value;
  const hasSelection = value !== null;
  btnIsolate.disabled = !hasSelection;
  btnHide.disabled = !hasSelection;
  selectionActions.hidden = !hasSelection;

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
        filterDrawer.hidden = false;
        toggleFiltersBtn.setAttribute('aria-expanded', 'true');
      });
      row.append(keySpan, valSpan, btn);
      card.append(row);
    }
    elementProperties.append(card);
  }
  elementProperties.hidden = false;
}

const ifcViewer = new IfcViewer(el('model-canvas'), showSelection);

function getFieldLabel(field: string): string {
  if (field === FIELD_TYPE) return 'Tipo IFC';
  if (field === FIELD_STOREY) return 'Nivel / Piso';
  return field;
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
    empty.textContent = 'Sin filtros guardados';
    savedFiltersList.append(empty);
    return;
  }
  for (const item of savedFilters) {
    const li = document.createElement('li');
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'saved-apply';
    applyBtn.textContent = item.name;
    applyBtn.addEventListener('click', () => {
      filterState = {
        ...createEmptyFilterState(),
        ...item.state,
        types: [...item.state.types],
        storeys: [...item.state.storeys],
        rules: item.state.rules.map((r) => ({ ...r })),
      };
      syncControlsFromState();
      applyFilters();
      flashStatus(`Filtro aplicado: ${item.name}`);
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn';
    delBtn.ariaLabel = `Eliminar filtro ${item.name}`;
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => {
      savedFilters = savedFilters.filter((f) => f.id !== item.id);
      saveSavedFilters(savedFilters);
      renderSavedFilters();
    });
    li.append(applyBtn, delBtn);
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
  if (window.location.hash !== hash) {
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

toggleFiltersBtn.addEventListener('click', () => {
  const open = filterDrawer.hidden;
  filterDrawer.hidden = !open;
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

saveFilterBtn.addEventListener('click', () => {
  const name = saveFilterName.value.trim();
  if (!name) return;
  const entry: SavedFilter = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    state: {
      search: filterState.search,
      types: [...filterState.types],
      storeys: [...filterState.storeys],
      rules: filterState.rules.map((r) => ({ ...r })),
      colorizeBy: filterState.colorizeBy,
    },
  };
  savedFilters = [entry, ...savedFilters];
  saveSavedFilters(savedFilters);
  saveFilterName.value = '';
  renderSavedFilters();
  flashStatus(`Filtro guardado: ${name}`);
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
  prevPage.disabled = page <= 1;
  nextPage.disabled = page >= pages;
  zoomOut.disabled = zoom <= 0.5;
  zoomIn.disabled = zoom >= 3;
});

ifcInput.addEventListener('change', async () => {
  const file = ifcInput.files?.[0];
  if (!file) return;
  ifcViewer.setLookMode(false);
  lookMode.setAttribute('aria-pressed', 'false');
  lookMode.textContent = 'Mirar 360°';
  modelHint.textContent = orbitHint;
  ifcStatus.textContent = 'Cargando modelo…';
  try {
    const elementsCount = await ifcViewer.open(file);
    modelEmpty.hidden = true;
    el('ifc-name').textContent = file.name;
    el('ifc-count').textContent = `${elementsCount} elementos`;
    lookMode.disabled = false;
    toggleFiltersBtn.disabled = false;
    copyViewLinkBtn.disabled = false;

    const fromHash = decodeFilterFromHash(window.location.hash);
    filterState = fromHash
      ? { ...createEmptyFilterState(), ...fromHash }
      : createEmptyFilterState();
    syncControlsFromState();
    renderSavedFilters();
    applyFilters();
    ifcStatus.textContent = '';
  } catch (error) {
    ifcStatus.textContent = error instanceof Error ? error.message : 'No se pudo abrir el IFC.';
    el('ifc-name').textContent = 'Sin modelo';
    el('ifc-count').textContent = '—';
    lookMode.disabled = true;
    toggleFiltersBtn.disabled = true;
    copyViewLinkBtn.disabled = true;
    filterDrawer.hidden = true;
    modelEmpty.hidden = false;
  }
  ifcInput.value = '';
});

planInput.addEventListener('change', async () => {
  const file = planInput.files?.[0];
  if (!file) return;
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
  planInput.value = '';
});

let cadViewer: import('./cadViewer').CadViewer | null = null;
prevPage.addEventListener('click', () => void pdfViewer.changePage(-1));
nextPage.addEventListener('click', () => void pdfViewer.changePage(1));
zoomOut.addEventListener('click', () => void pdfViewer.changeZoom(1 / 1.25));
zoomIn.addEventListener('click', () => void pdfViewer.changeZoom(1.25));
