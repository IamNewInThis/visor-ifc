import crypto from 'node:crypto';
import { count } from 'drizzle-orm';
import { db, sqlite } from './index';
import {
  DEFAULT_GROUP_PERMISSIONS,
  groupMembers,
  groups,
  projectMembers,
  projects,
  users,
  type GroupPermissions,
} from './schema';
import { hashPassword } from '../lib/auth';
import { ensureDefaultPlanDisciplines, syncPlanCatalogs } from '../lib/planCatalog';

const DDL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT,
  is_system_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_role TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom',
  permissions_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS groups_project_name_idx ON groups(project_id, name);

CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_group_admin INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  role_in_group TEXT NOT NULL DEFAULT 'member',
  project_role TEXT NOT NULL DEFAULT 'member',
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invitations_project ON invitations(project_id);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  format TEXT NOT NULL,
  title TEXT NOT NULL,
  discipline TEXT NOT NULL DEFAULT 'General',
  storey TEXT NOT NULL DEFAULT '',
  current_revision_id TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id);

CREATE TABLE IF NOT EXISTS document_revisions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL,
  label TEXT NOT NULL,
  filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS doc_rev_number_idx ON document_revisions(document_id, revision_number);

CREATE TABLE IF NOT EXISTS saved_filters (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'personal',
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_saved_filters_project ON saved_filters(project_id);

CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  record_type TEXT NOT NULL DEFAULT 'incidencia',
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  discipline TEXT NOT NULL DEFAULT 'Arquitectura',
  priority TEXT NOT NULL DEFAULT 'media',
  status TEXT NOT NULL DEFAULT 'abierta',
  due_date TEXT,
  assigned_group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  assigned_label TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL DEFAULT '',
  document_revision_id TEXT REFERENCES document_revisions(id) ON DELETE SET NULL,
  archivo TEXT NOT NULL DEFAULT '',
  revision TEXT NOT NULL DEFAULT '',
  element_global_id TEXT,
  element_express_id INTEGER,
  element_name TEXT,
  element_type TEXT,
  storey TEXT,
  viewpoint_json TEXT,
  client_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS issues_project_code_idx ON issues(project_id, code);
CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id);

CREATE TABLE IF NOT EXISTS issue_events (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  action TEXT,
  from_status TEXT,
  to_status TEXT,
  body TEXT,
  client_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issue_events_issue ON issue_events(issue_id);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  client_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity_type, entity_id);

CREATE TABLE IF NOT EXISTS plan_disciplines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_disciplines_project_name_idx ON plan_disciplines(project_id, name);

CREATE TABLE IF NOT EXISTS plan_levels (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_levels_project_name_idx ON plan_levels(project_id, name);
`;

function ensureOfflineSyncColumns(): void {
  const tables = ['issues', 'issue_events', 'attachments'] as const;
  for (const table of tables) {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'client_id')) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN client_id TEXT`);
    }
  }
  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS issues_project_client_id_idx
      ON issues(project_id, client_id) WHERE client_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS issue_events_issue_client_id_idx
      ON issue_events(issue_id, client_id) WHERE client_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS attachments_entity_client_id_idx
      ON attachments(entity_type, entity_id, client_id) WHERE client_id IS NOT NULL;
  `);
}

export function initDatabase(): { seededAdmin?: { email: string; password: string } } {
  sqlite.exec(DDL);
  ensureOfflineSyncColumns();
  // Migración: obras existentes reciben catálogo por defecto y los valores ya usados en documentos
  syncPlanCatalogs();

  const userCount = db.select({ value: count() }).from(users).get()?.value ?? 0;
  if (userCount > 0) return {};

  const now = new Date().toISOString();
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@interhaus.local').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin1234';
  const adminName = process.env.ADMIN_NAME || 'Administrador';
  const adminId = crypto.randomUUID();

  db.insert(users)
    .values({
      id: adminId,
      email: adminEmail,
      fullName: adminName,
      passwordHash: hashPassword(adminPassword),
      isSystemAdmin: true,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const projectId = crypto.randomUUID();
  db.insert(projects)
    .values({
      id: projectId,
      code: 'OBRA-001',
      name: 'Obra Piloto',
      description: 'Proyecto inicial creado automáticamente para pruebas de visor, grupos e incidencias.',
      status: 'active',
      createdBy: adminId,
      createdAt: now,
    })
    .run();

  db.insert(projectMembers)
    .values({
      projectId,
      userId: adminId,
      projectRole: 'project_admin',
      joinedAt: now,
    })
    .run();

  ensureDefaultPlanDisciplines(projectId, now);

  const adminPerms: GroupPermissions = {
    canCreateIssues: true,
    canApproveIssues: true,
    canUploadDocuments: true,
    canManageGroups: true,
    canViewAllIssues: true,
  };
  const coordPerms: GroupPermissions = {
    canCreateIssues: true,
    canApproveIssues: true,
    canUploadDocuments: true,
    canManageGroups: false,
    canViewAllIssues: true,
  };
  const visitorPerms: GroupPermissions = {
    canCreateIssues: false,
    canApproveIssues: false,
    canUploadDocuments: false,
    canManageGroups: false,
    canViewAllIssues: true,
  };

  const defaultGroups: Array<{ name: string; kind: 'discipline' | 'company' | 'visitors' | 'custom'; perms: GroupPermissions; addAdmin?: boolean }> = [
    { name: 'Administración / IT', kind: 'custom', perms: adminPerms, addAdmin: true },
    { name: 'Arquitectura', kind: 'discipline', perms: coordPerms },
    { name: 'Obra', kind: 'discipline', perms: coordPerms },
    { name: 'OOCC', kind: 'discipline', perms: DEFAULT_GROUP_PERMISSIONS },
    { name: 'MEP - Electricidad', kind: 'discipline', perms: DEFAULT_GROUP_PERMISSIONS },
    { name: 'MEP - Clima', kind: 'discipline', perms: DEFAULT_GROUP_PERMISSIONS },
    { name: 'MEP - Sanitario', kind: 'discipline', perms: DEFAULT_GROUP_PERMISSIONS },
    { name: 'Visitantes', kind: 'visitors', perms: visitorPerms },
  ];

  for (const g of defaultGroups) {
    const groupId = crypto.randomUUID();
    db.insert(groups)
      .values({
        id: groupId,
        projectId,
        name: g.name,
        kind: g.kind,
        permissionsJson: JSON.stringify(g.perms),
        createdAt: now,
      })
      .run();
    if (g.addAdmin) {
      db.insert(groupMembers)
        .values({
          groupId,
          userId: adminId,
          isGroupAdmin: true,
          addedAt: now,
        })
        .run();
    }
  }

  return { seededAdmin: { email: adminEmail, password: adminPassword } };
}
