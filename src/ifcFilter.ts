export interface IfcPropertyEntry {
  pset: string;
  name: string;
  value: string;
  key: string;
}

export interface IfcElementInfo {
  expressId: number;
  globalId: string;
  name: string;
  type: string;
  storey: string;
  properties: IfcPropertyEntry[];
  propertyMap: Map<string, string>;
  searchText: string;
}

export interface FilterRule {
  field: string;
  value: string;
}

export interface FilterState {
  search: string;
  types: string[];
  storeys: string[];
  rules: FilterRule[];
  hiddenIds: number[];
  isolatedIds: number[] | null;
  colorizeBy: string | null;
}

export interface SavedFilter {
  id: string;
  name: string;
  state: {
    search: string;
    types: string[];
    storeys: string[];
    rules: FilterRule[];
    colorizeBy: string | null;
  };
}

export interface ColorLegendItem {
  label: string;
  color: string;
  count: number;
}

export const FIELD_TYPE = '__type';
export const FIELD_STOREY = '__storey';

const STORAGE_KEY = 'visor-ifc:saved-filters:v1';

const PALETTE = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
  '#8c564b', '#e377c2', '#17becf', '#bcbd22', '#393b79',
  '#637939', '#8c6d31', '#843c39', '#7b4173', '#3182bd',
  '#e6550d', '#31a354', '#756bb1', '#636363', '#c49c94',
];

export function createEmptyFilterState(): FilterState {
  return {
    search: '',
    types: [],
    storeys: [],
    rules: [],
    hiddenIds: [],
    isolatedIds: null,
    colorizeBy: null,
  };
}

export function getElementFieldValue(el: IfcElementInfo, field: string): string {
  if (field === FIELD_TYPE) return el.type;
  if (field === FIELD_STOREY) return el.storey;
  return el.propertyMap.get(field) ?? '';
}

export function matchesFilter(el: IfcElementInfo, state: FilterState): boolean {
  if (state.isolatedIds !== null && !state.isolatedIds.includes(el.expressId)) {
    return false;
  }
  if (state.hiddenIds.includes(el.expressId)) {
    return false;
  }
  if (state.types.length > 0 && !state.types.includes(el.type)) {
    return false;
  }
  if (state.storeys.length > 0 && !state.storeys.includes(el.storey)) {
    return false;
  }
  for (const rule of state.rules) {
    const val = getElementFieldValue(el, rule.field);
    if (val !== rule.value) return false;
  }
  const q = state.search.trim().toLowerCase();
  if (q && !el.searchText.includes(q)) {
    return false;
  }
  return true;
}

export function computeVisibleIds(
  elements: Map<number, IfcElementInfo>,
  state: FilterState,
): Set<number> {
  const visible = new Set<number>();
  for (const [id, el] of elements) {
    if (matchesFilter(el, state)) visible.add(id);
  }
  return visible;
}

export function countActiveFilters(state: FilterState): number {
  let count = 0;
  if (state.search.trim()) count += 1;
  count += state.types.length;
  count += state.storeys.length;
  count += state.rules.length;
  if (state.hiddenIds.length > 0) count += 1;
  if (state.isolatedIds !== null) count += 1;
  if (state.colorizeBy) count += 1;
  return count;
}

export function computeColorMap(
  elements: Map<number, IfcElementInfo>,
  visibleIds: Set<number>,
  colorizeBy: string | null,
): { colors: Map<number, string> | null; legend: ColorLegendItem[] } {
  if (!colorizeBy) return { colors: null, legend: [] };

  const counts = new Map<string, number>();
  for (const id of visibleIds) {
    const el = elements.get(id);
    if (!el) continue;
    const raw = getElementFieldValue(el, colorizeBy);
    const label = raw || 'Sin valor';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  const sortedLabels = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label]) => label);

  const labelColor = new Map<string, string>();
  const legend: ColorLegendItem[] = [];
  sortedLabels.forEach((label, index) => {
    const color = label === 'Sin valor'
      ? '#9aa8aa'
      : PALETTE[index % PALETTE.length];
    labelColor.set(label, color);
    legend.push({ label, color, count: counts.get(label) ?? 0 });
  });

  const colors = new Map<number, string>();
  for (const id of visibleIds) {
    const el = elements.get(id);
    if (!el) continue;
    const label = getElementFieldValue(el, colorizeBy) || 'Sin valor';
    const color = labelColor.get(label);
    if (color) colors.set(id, color);
  }

  return { colors, legend };
}

export function encodeFilterToHash(state: FilterState): string {
  const payload: Record<string, unknown> = {};
  if (state.search.trim()) payload.s = state.search.trim();
  if (state.types.length > 0) payload.t = state.types;
  if (state.storeys.length > 0) payload.l = state.storeys;
  if (state.rules.length > 0) payload.r = state.rules.map((r) => [r.field, r.value]);
  if (state.colorizeBy) payload.c = state.colorizeBy;
  if (Object.keys(payload).length === 0) return '';
  const json = JSON.stringify(payload);
  return `#f=${encodeURIComponent(json)}`;
}

export function decodeFilterFromHash(hash: string): Partial<FilterState> | null {
  const match = hash.match(/f=([^&]+)/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1])) as Record<string, unknown>;
    const out: Partial<FilterState> = {};
    if (typeof parsed.s === 'string') out.search = parsed.s;
    if (Array.isArray(parsed.t)) out.types = parsed.t.filter((x): x is string => typeof x === 'string');
    if (Array.isArray(parsed.l)) out.storeys = parsed.l.filter((x): x is string => typeof x === 'string');
    if (Array.isArray(parsed.r)) {
      out.rules = parsed.r
        .filter((x): x is [string, string] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string')
        .map(([field, value]) => ({ field, value }));
    }
    if (typeof parsed.c === 'string') out.colorizeBy = parsed.c;
    return out;
  } catch {
    return null;
  }
}

export function loadSavedFilters(): SavedFilter[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedFilter[]) : [];
  } catch {
    return [];
  }
}

export function saveSavedFilters(filters: SavedFilter[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  } catch {
    // Ignore storage quota errors in local prototype
  }
}
