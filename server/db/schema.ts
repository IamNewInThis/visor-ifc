import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// Esquema portable SQLite -> PostgreSQL:
// - IDs UUID en TEXT (en Postgres: uuid o text)
// - Fechas UTC ISO-8601 en TEXT (en Postgres: timestamptz)
// - Campos JSON en TEXT (en Postgres: jsonb)
// - Booleanos en INTEGER { mode: 'boolean' } (en Postgres: boolean)

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull(),
  passwordHash: text('password_hash'),
  isSystemAdmin: integer('is_system_admin', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['invited', 'active', 'disabled'] }).notNull().default('active'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  status: text('status', { enum: ['active', 'archived'] }).notNull().default('active'),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
});

export const projectMembers = sqliteTable(
  'project_members',
  {
    projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    projectRole: text('project_role', { enum: ['project_admin', 'coordinator', 'member', 'viewer'] })
      .notNull()
      .default('member'),
    joinedAt: text('joined_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

export const groups = sqliteTable(
  'groups',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['discipline', 'company', 'visitors', 'custom'] }).notNull().default('custom'),
    permissionsJson: text('permissions_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('groups_project_name_idx').on(t.projectId, t.name)],
);

export const groupMembers = sqliteTable(
  'group_members',
  {
    groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    isGroupAdmin: integer('is_group_admin', { mode: 'boolean' }).notNull().default(false),
    addedAt: text('added_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] })],
);

export const invitations = sqliteTable('invitations', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  groupId: text('group_id').references(() => groups.id, { onDelete: 'set null' }),
  email: text('email').notNull(),
  fullName: text('full_name').notNull().default(''),
  roleInGroup: text('role_in_group', { enum: ['member', 'group_admin'] }).notNull().default('member'),
  projectRole: text('project_role', { enum: ['project_admin', 'coordinator', 'member', 'viewer'] })
    .notNull()
    .default('member'),
  token: text('token').notNull().unique(),
  status: text('status', { enum: ['pending', 'accepted', 'revoked', 'expired'] }).notNull().default('pending'),
  invitedBy: text('invited_by').references(() => users.id, { onDelete: 'set null' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const documents = sqliteTable('documents', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['model_ifc', 'plan_2d'] }).notNull(),
  format: text('format', { enum: ['ifc', 'pdf', 'dwg', 'dxf'] }).notNull(),
  title: text('title').notNull(),
  discipline: text('discipline').notNull().default('General'),
  storey: text('storey').notNull().default(''),
  currentRevisionId: text('current_revision_id'),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
});

export const documentRevisions = sqliteTable(
  'document_revisions',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull(),
    label: text('label').notNull(),
    filename: text('filename').notNull(),
    storageKey: text('storage_key').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('doc_rev_number_idx').on(t.documentId, t.revisionNumber)],
);

export const savedFilters = sqliteTable('saved_filters', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  scope: text('scope', { enum: ['personal', 'group', 'project'] }).notNull().default('personal'),
  groupId: text('group_id').references(() => groups.id, { onDelete: 'set null' }),
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  definitionJson: text('definition_json').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const issues = sqliteTable(
  'issues',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    recordType: text('record_type', { enum: ['incidencia', 'observacion', 'tarea'] })
      .notNull()
      .default('incidencia'),
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    discipline: text('discipline').notNull().default('Arquitectura'),
    priority: text('priority', { enum: ['baja', 'media', 'alta'] }).notNull().default('media'),
    status: text('status', { enum: ['abierta', 'asignada', 'lista_revision', 'cerrada'] })
      .notNull()
      .default('abierta'),
    dueDate: text('due_date'),
    assignedGroupId: text('assigned_group_id').references(() => groups.id, { onDelete: 'set null' }),
    assignedUserId: text('assigned_user_id').references(() => users.id, { onDelete: 'set null' }),
    assignedLabel: text('assigned_label').notNull().default(''),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdByName: text('created_by_name').notNull().default(''),
    documentRevisionId: text('document_revision_id').references(() => documentRevisions.id, {
      onDelete: 'set null',
    }),
    archivo: text('archivo').notNull().default(''),
    revision: text('revision').notNull().default(''),
    elementGlobalId: text('element_global_id'),
    elementExpressId: integer('element_express_id'),
    elementName: text('element_name'),
    elementType: text('element_type'),
    storey: text('storey'),
    viewpointJson: text('viewpoint_json'),
    clientId: text('client_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('issues_project_code_idx').on(t.projectId, t.code)],
);

export const issueEvents = sqliteTable('issue_events', {
  id: text('id').primaryKey(),
  issueId: text('issue_id').notNull().references(() => issues.id, { onDelete: 'cascade' }),
  authorId: text('author_id').references(() => users.id, { onDelete: 'set null' }),
  authorName: text('author_name').notNull(),
  eventType: text('event_type', { enum: ['creada', 'accion', 'comentario', 'asignacion'] }).notNull(),
  action: text('action'),
  fromStatus: text('from_status'),
  toStatus: text('to_status'),
  body: text('body'),
  clientId: text('client_id'),
  createdAt: text('created_at').notNull(),
});

export const attachments = sqliteTable('attachments', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  entityType: text('entity_type', { enum: ['issue', 'issue_event', 'checklist_item'] }).notNull(),
  entityId: text('entity_id').notNull(),
  filename: text('filename').notNull(),
  storageKey: text('storage_key').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  clientId: text('client_id'),
  createdAt: text('created_at').notNull(),
});

export interface GroupPermissions {
  canCreateIssues: boolean;
  canApproveIssues: boolean;
  canUploadDocuments: boolean;
  canManageGroups: boolean;
  canViewAllIssues: boolean;
}

export const DEFAULT_GROUP_PERMISSIONS: GroupPermissions = {
  canCreateIssues: true,
  canApproveIssues: false,
  canUploadDocuments: false,
  canManageGroups: false,
  canViewAllIssues: true,
};

// Catálogo de disciplinas por obra (equivalente a "Discipline setup" de Dalux Box)
export const planDisciplines = sqliteTable(
  'plan_disciplines',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('plan_disciplines_project_name_idx').on(t.projectId, t.name)],
);

// Catálogo de niveles por obra (niveles de Dalux Locations)
export const planLevels = sqliteTable(
  'plan_levels',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('plan_levels_project_name_idx').on(t.projectId, t.name)],
);
