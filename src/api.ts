import type { FilterState } from './ifcFilter';
import type { Incidencia, IncidenciaAccion } from './incidencias';
import {
  getApiUrl,
  getAuthToken,
  getServerUrl,
  isNativeApp,
  isNetworkError,
  markServerReachable,
} from './offline/platform';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  isSystemAdmin: boolean;
  status: 'invited' | 'active' | 'disabled';
}

export interface GroupPermissions {
  canCreateIssues: boolean;
  canApproveIssues: boolean;
  canUploadDocuments: boolean;
  canManageGroups: boolean;
  canViewAllIssues: boolean;
}

export interface ProjectAccess {
  projectRole: 'project_admin' | 'coordinator' | 'member' | 'viewer';
  groupIds: string[];
  permissions: GroupPermissions;
  isAdmin: boolean;
}

export interface ProjectSummary {
  id: string;
  code: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  createdAt: string;
  access: ProjectAccess;
  stats?: {
    modelsCount: number;
    plansCount: number;
    openIssuesCount: number;
    membersCount: number;
  };
}

export interface GroupMemberInfo {
  groupId: string;
  isGroupAdmin: boolean;
  userId: string;
  fullName: string;
  email: string;
  status: 'invited' | 'active' | 'disabled';
}

export interface ProjectGroup {
  id: string;
  name: string;
  kind: 'discipline' | 'company' | 'visitors' | 'custom';
  permissions: GroupPermissions;
  members: GroupMemberInfo[];
}

export interface ProjectUser {
  id: string;
  email: string;
  fullName: string;
  status: 'invited' | 'active' | 'disabled';
  projectRole: 'project_admin' | 'coordinator' | 'member' | 'viewer';
}

export interface PendingInvitation {
  id: string;
  projectId: string;
  groupId: string | null;
  email: string;
  fullName: string;
  token: string;
  status: string;
  createdAt: string;
}

export interface DocumentRevisionInfo {
  id: string;
  revisionNumber: number;
  label: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  metadata?: { calibration?: unknown };
  createdAt: string;
}

export interface PlanCatalog {
  disciplines: Array<{ id: string; name: string; code: string; sortOrder: number }>;
  levels: Array<{ id: string; name: string; sortOrder: number }>;
}

export interface ProjectDocument {
  id: string;
  projectId: string;
  kind: 'model_ifc' | 'plan_2d';
  format: 'ifc' | 'pdf' | 'dwg' | 'dxf';
  title: string;
  discipline: string;
  storey: string;
  currentRevisionId: string | null;
  createdAt: string;
  revisions: DocumentRevisionInfo[];
}

export interface ServerSavedFilter {
  id: string;
  name: string;
  scope: 'personal' | 'group' | 'project';
  groupId: string | null;
  ownerId: string;
  state: {
    search: string;
    types: string[];
    storeys: string[];
    rules: FilterState['rules'];
    colorizeBy: string | null;
  };
  createdAt: string;
}

export interface ServerAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
  localPath?: string;
  pendingSync?: boolean;
}

export interface ServerIncidencia extends Incidencia {
  recordType: 'incidencia' | 'observacion' | 'tarea';
  assignedGroupId: string | null;
  assignedUserId: string | null;
  documentRevisionId: string | null;
  adjuntos: ServerAttachment[];
  pendingSync?: boolean;
  syncError?: string;
}

export interface OfflineManifestResponse {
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

function shouldUseBearerAuth(): boolean {
  return isNativeApp() || Boolean(getServerUrl()) || Boolean(getAuthToken());
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (init?.body && !(init.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (init?.headers) {
    Object.assign(headers, init.headers as Record<string, string>);
  }
  const url = getApiUrl(path);
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: getServerUrl() ? 'omit' : 'same-origin',
      ...init,
      headers,
    });
    markServerReachable(true);
  } catch (err) {
    if (isNetworkError(err)) markServerReachable(false);
    throw err;
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    const err = new Error(data.error || `Error ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function fetchAuthenticatedMediaUrl(urlPath: string): Promise<string> {
  const token = getAuthToken();
  const fullUrl = getApiUrl(urlPath);
  if (!token && !getServerUrl()) return fullUrl;
  const res = await fetch(fullUrl, {
    credentials: getServerUrl() ? 'omit' : 'same-origin',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error('No se pudo cargar el adjunto.');
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export const api = {
  // Auth
  me: () => request<{ user: AuthUser | null }>('/api/auth/me'),
  login: (email: string, password: string) =>
    request<{ user: AuthUser; token?: string }>('/api/auth/login', {
      method: 'POST',
      headers: shouldUseBearerAuth() ? { 'X-Auth-Mode': 'bearer' } : undefined,
      body: JSON.stringify({ email, password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getInvite: (token: string) =>
    request<{
      invitation: {
        email: string;
        fullName: string;
        projectName: string;
        groupName: string | null;
        alreadyActive: boolean;
      };
    }>(`/api/auth/invite/${encodeURIComponent(token)}`),
  acceptInvite: (token: string, fullName: string, password: string) =>
    request<{ user: AuthUser; projectId: string; token?: string }>('/api/auth/accept-invite', {
      method: 'POST',
      headers: shouldUseBearerAuth() ? { 'X-Auth-Mode': 'bearer' } : undefined,
      body: JSON.stringify({ token, fullName, password }),
    }),

  // Manifiesto offline completo
  getOfflineManifest: (projectId: string) =>
    request<OfflineManifestResponse>(`/api/projects/${projectId}/offline-manifest`),

  // Proyectos & Grupos
  listProjects: () => request<{ projects: ProjectSummary[] }>('/api/projects'),
  createProject: (name: string, code: string, description: string) =>
    request<{ project: ProjectSummary }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, code, description }),
    }),
  updateProject: (projectId: string, payload: { name: string; code: string; description: string }) =>
    request<{ project: ProjectSummary }>(`/api/projects/${projectId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getProjectGroups: (projectId: string) =>
    request<{
      access: ProjectAccess;
      groups: ProjectGroup[];
      members: ProjectUser[];
      invitations: PendingInvitation[];
    }>(`/api/projects/${projectId}/groups`),
  createGroup: (
    projectId: string,
    payload: { name: string; kind?: ProjectGroup['kind']; permissions: Partial<GroupPermissions> },
  ) =>
    request<{ group: ProjectGroup }>(`/api/projects/${projectId}/groups`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteGroup: (projectId: string, groupId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/groups/${groupId}`, { method: 'DELETE' }),
  addGroupMember: (projectId: string, groupId: string, userId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/groups/${groupId}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),
  removeGroupMember: (projectId: string, groupId: string, userId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/groups/${groupId}/members/${userId}`, {
      method: 'DELETE',
    }),
  createInvitation: (
    projectId: string,
    payload: {
      email: string;
      fullName: string;
      groupId?: string;
      projectRole?: ProjectUser['projectRole'];
    },
  ) =>
    request<{
      invitation: {
        id: string;
        email: string;
        fullName: string;
        token: string;
        alreadyActive: boolean;
        invitePath: string;
      };
    }>(`/api/projects/${projectId}/invitations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revokeInvitation: (projectId: string, invitationId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/invitations/${invitationId}`, {
      method: 'DELETE',
    }),

  // Documentos (IFC, PDF, DWG, DXF)
  listDocuments: (projectId: string) =>
    request<{ documents: ProjectDocument[] }>(`/api/projects/${projectId}/documents`),
  uploadDocument: (
    projectId: string,
    file: File,
    opts?: { documentId?: string; title?: string; label?: string; discipline?: string; storey?: string },
  ) => {
    const fd = new FormData();
    if (opts?.documentId) fd.append('documentId', opts.documentId);
    if (opts?.title) fd.append('title', opts.title);
    if (opts?.label) fd.append('label', opts.label);
    if (opts?.discipline) fd.append('discipline', opts.discipline);
    if (opts?.storey) fd.append('storey', opts.storey);
    fd.append('file', file);
    return request<{
      documentId: string;
      revision: DocumentRevisionInfo & { format: ProjectDocument['format']; kind: ProjectDocument['kind'] };
    }>(`/api/projects/${projectId}/documents`, {
      method: 'POST',
      body: fd,
    });
  },
  // Catálogo de disciplinas y niveles de la obra
  planCatalog: (projectId: string) => request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog`),
  addPlanDiscipline: (projectId: string, name: string, code = '') =>
    request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog/disciplines`, {
      method: 'POST',
      body: JSON.stringify({ name, code }),
    }),
  updatePlanDiscipline: (projectId: string, id: string, payload: { name?: string; code?: string }) =>
    request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog/disciplines/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deletePlanDiscipline: (projectId: string, id: string) =>
    request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog/disciplines/${id}`, { method: 'DELETE' }),
  addPlanLevel: (projectId: string, name: string) =>
    request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog/levels`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  updatePlanLevel: (projectId: string, id: string, name: string) =>
    request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog/levels/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  deletePlanLevel: (projectId: string, id: string) =>
    request<PlanCatalog>(`/api/projects/${projectId}/plan-catalog/levels/${id}`, { method: 'DELETE' }),

  deleteDocument: (projectId: string, documentId: string) =>
    request<{ ok: boolean; deletedRevisions: number; filesRemoved: number }>(
      `/api/projects/${projectId}/documents/${documentId}`,
      { method: 'DELETE' },
    ),
  updateDocument: (
    projectId: string,
    documentId: string,
    payload: { title?: string; discipline?: string; storey?: string; calibration?: unknown },
  ) =>
    request<{ document: ProjectDocument }>(`/api/projects/${projectId}/documents/${documentId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  async downloadRevisionFile(projectId: string, revisionId: string, filename: string): Promise<File> {
    const token = getAuthToken();
    const res = await fetch(getApiUrl(`/api/projects/${projectId}/revisions/${revisionId}/file`), {
      credentials: getServerUrl() ? 'omit' : 'same-origin',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error('No se pudo descargar el archivo desde el servidor.');
    const blob = await res.blob();
    return new File([blob], filename, { type: blob.type });
  },

  // Filtros guardados
  listFilters: (projectId: string) =>
    request<{ filters: ServerSavedFilter[] }>(`/api/projects/${projectId}/filters`),
  createFilter: (
    projectId: string,
    payload: {
      name: string;
      scope: 'personal' | 'group' | 'project';
      groupId?: string | null;
      state: ServerSavedFilter['state'];
    },
  ) =>
    request<{ filter: ServerSavedFilter }>(`/api/projects/${projectId}/filters`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteFilter: (projectId: string, filterId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/filters/${filterId}`, { method: 'DELETE' }),

  // Incidencias / Observaciones / Tareas
  listIssues: (projectId: string) =>
    request<{ issues: ServerIncidencia[] }>(`/api/projects/${projectId}/issues`),
  createIssue: (
    projectId: string,
    payload: {
      clientId?: string;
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
  ) =>
    request<{ issue: ServerIncidencia; deduplicated?: boolean }>(`/api/projects/${projectId}/issues`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  applyIssueAction: (
    projectId: string,
    issueId: string,
    accion: IncidenciaAccion,
    texto: string,
    opts?: { clientId?: string },
  ) =>
    request<{ issue: ServerIncidencia; deduplicated?: boolean }>(
      `/api/projects/${projectId}/issues/${issueId}/actions`,
      {
        method: 'POST',
        body: JSON.stringify({ accion, texto, ...(opts?.clientId ? { clientId: opts.clientId } : {}) }),
      },
    ),
  uploadIssueAttachment: (
    projectId: string,
    issueId: string,
    file: File,
    opts?: { clientId?: string },
  ) => {
    const fd = new FormData();
    if (opts?.clientId) fd.append('clientId', opts.clientId);
    fd.append('file', file);
    return request<{ attachment: ServerAttachment; deduplicated?: boolean }>(
      `/api/projects/${projectId}/issues/${issueId}/attachments`,
      {
        method: 'POST',
        headers: opts?.clientId ? { 'X-Client-Id': opts.clientId } : undefined,
        body: fd,
      },
    );
  },
};
