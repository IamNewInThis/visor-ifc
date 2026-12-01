import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from '../db/index';
import {
  DEFAULT_GROUP_PERMISSIONS,
  documents,
  groupMembers,
  groups,
  invitations,
  issues,
  projectMembers,
  projects,
  users,
  type GroupPermissions,
} from '../db/schema';
import { requireAuth } from '../lib/auth';
import { getProjectAccess, requireProjectAccess } from '../lib/permissions';
import { ensureDefaultPlanDisciplines, getPlanCatalog } from '../lib/planCatalog';
import { listProjectDocuments } from './documents';
import { listProjectFilters } from './filters';
import { listProjectIssues } from './issues';

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  // Listar proyectos visibles para el usuario
  app.get('/api/projects', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;

    const allProjects = user.isSystemAdmin
      ? db.select().from(projects).orderBy(desc(projects.createdAt)).all()
      : db
          .select({ project: projects })
          .from(projectMembers)
          .innerJoin(projects, eq(projects.id, projectMembers.projectId))
          .where(eq(projectMembers.userId, user.id))
          .orderBy(desc(projects.createdAt))
          .all()
          .map((r) => r.project);

    const enriched = allProjects.map((p) => {
      const access = getProjectAccess(user, p.id);
      const docs = db.select({ kind: documents.kind }).from(documents).where(eq(documents.projectId, p.id)).all();
      const modelsCount = docs.filter((d) => d.kind === 'model_ifc').length;
      const plansCount = docs.filter((d) => d.kind === 'plan_2d').length;
      const openIssuesCount = db
        .select({ id: issues.id })
        .from(issues)
        .where(and(eq(issues.projectId, p.id), ne(issues.status, 'cerrada')))
        .all().length;
      const membersCount = db
        .select({ userId: projectMembers.userId })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, p.id))
        .all().length;
      return {
        ...p,
        access,
        stats: { modelsCount, plansCount, openIssuesCount, membersCount },
      };
    });
    return { projects: enriched };
  });

  // Crear nuevo proyecto (solo system admin)
  app.post('/api/projects', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    if (!user.isSystemAdmin) {
      return reply.code(403).send({ error: 'Solo el administrador del sistema puede crear obras.' });
    }
    const body = (req.body ?? {}) as { name?: string; code?: string; description?: string };
    const name = (body.name ?? '').trim();
    if (!name) return reply.code(400).send({ error: 'El nombre de la obra es obligatorio.' });

    const code =
      (body.code ?? '').trim().toUpperCase() ||
      `OBRA-${Math.floor(100 + Math.random() * 900)}`;
    const now = new Date().toISOString();
    const projectId = crypto.randomUUID();

    try {
      db.insert(projects)
        .values({
          id: projectId,
          code,
          name,
          description: (body.description ?? '').trim(),
          status: 'active',
          createdBy: user.id,
          createdAt: now,
        })
        .run();
    } catch {
      return reply.code(409).send({ error: `Ya existe una obra con el código ${code}.` });
    }

    db.insert(projectMembers)
      .values({
        projectId,
        userId: user.id,
        projectRole: 'project_admin',
        joinedAt: now,
      })
      .run();

    // Crear grupos base
    const baseGroups = ['Administración', 'Arquitectura', 'Obra', 'Visitantes'];
    for (const gName of baseGroups) {
      const gId = crypto.randomUUID();
      db.insert(groups)
        .values({
          id: gId,
          projectId,
          name: gName,
          kind: gName === 'Visitantes' ? 'visitors' : 'discipline',
          permissionsJson: JSON.stringify(
            gName === 'Administración'
              ? {
                  canCreateIssues: true,
                  canApproveIssues: true,
                  canUploadDocuments: true,
                  canManageGroups: true,
                  canViewAllIssues: true,
                }
              : DEFAULT_GROUP_PERMISSIONS,
          ),
          createdAt: now,
        })
        .run();
      if (gName === 'Administración') {
        db.insert(groupMembers)
          .values({ groupId: gId, userId: user.id, isGroupAdmin: true, addedAt: now })
          .run();
      }
    }

    ensureDefaultPlanDisciplines(projectId, now);

    const created = db.select().from(projects).where(eq(projects.id, projectId)).get();
    return reply.code(201).send({ project: { ...created, access: getProjectAccess(user, projectId) } });
  });

  // Editar nombre, código o descripción de la obra (admin de obra o administrador del sistema)
  app.patch('/api/projects/:projectId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) {
      return reply.code(403).send({ error: 'Solo un administrador de la obra puede editarla.' });
    }

    const body = (req.body ?? {}) as { name?: string; code?: string; description?: string };
    const current = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!current) return reply.code(404).send({ error: 'Obra no encontrada.' });

    const name = body.name !== undefined ? body.name.trim() : current.name;
    if (!name) return reply.code(400).send({ error: 'El nombre de la obra es obligatorio.' });
    const code = body.code !== undefined ? body.code.trim().toUpperCase() : current.code;
    if (!code) return reply.code(400).send({ error: 'El código de la obra es obligatorio.' });
    const description = body.description !== undefined ? body.description.trim() : current.description;

    try {
      db.update(projects).set({ name, code, description }).where(eq(projects.id, projectId)).run();
    } catch {
      return reply.code(409).send({ error: `Ya existe otra obra con el código ${code}.` });
    }

    const updated = db.select().from(projects).where(eq(projects.id, projectId)).get();
    return { project: { ...updated, access } };
  });

  // Listar grupos, miembros e invitaciones del proyecto (vista tipo Dalux)
  app.get('/api/projects/:projectId/groups', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    const projectGroups = db
      .select()
      .from(groups)
      .where(eq(groups.projectId, projectId))
      .all()
      .sort((a, b) => a.name.localeCompare(b.name));

    const memberships = db
      .select({
        groupId: groupMembers.groupId,
        isGroupAdmin: groupMembers.isGroupAdmin,
        userId: users.id,
        fullName: users.fullName,
        email: users.email,
        status: users.status,
      })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(eq(groups.projectId, projectId))
      .all();

    const membersByGroup = new Map<string, typeof memberships>();
    for (const m of memberships) {
      const list = membersByGroup.get(m.groupId);
      if (list) list.push(m);
      else membersByGroup.set(m.groupId, [m]);
    }

    const allProjectUsers = db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        status: users.status,
        projectRole: projectMembers.projectRole,
      })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(eq(projectMembers.projectId, projectId))
      .all()
      .sort((a, b) => a.fullName.localeCompare(b.fullName));

    const pendingInvites = db
      .select()
      .from(invitations)
      .where(and(eq(invitations.projectId, projectId), eq(invitations.status, 'pending')))
      .orderBy(desc(invitations.createdAt))
      .all();

    return {
      access,
      groups: projectGroups.map((g) => ({
        id: g.id,
        name: g.name,
        kind: g.kind,
        permissions: { ...DEFAULT_GROUP_PERMISSIONS, ...(JSON.parse(g.permissionsJson) as Partial<GroupPermissions>) },
        members: (membersByGroup.get(g.id) ?? []).sort((a, b) => a.fullName.localeCompare(b.fullName)),
      })),
      members: allProjectUsers,
      invitations: pendingInvites,
    };
  });

  // Manifiesto offline consolidado por obra (para app móvil / modo sin conexión)
  app.get('/api/projects/:projectId/offline-manifest', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) return reply.code(404).send({ error: 'Obra no encontrada.' });

    const projectGroups = db
      .select()
      .from(groups)
      .where(eq(groups.projectId, projectId))
      .all()
      .sort((a, b) => a.name.localeCompare(b.name));

    const memberships = db
      .select({
        groupId: groupMembers.groupId,
        isGroupAdmin: groupMembers.isGroupAdmin,
        userId: users.id,
        fullName: users.fullName,
        email: users.email,
        status: users.status,
      })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(eq(groups.projectId, projectId))
      .all();

    const membersByGroup = new Map<string, typeof memberships>();
    for (const m of memberships) {
      const list = membersByGroup.get(m.groupId);
      if (list) list.push(m);
      else membersByGroup.set(m.groupId, [m]);
    }

    const allProjectUsers = db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        status: users.status,
        projectRole: projectMembers.projectRole,
      })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(eq(projectMembers.projectId, projectId))
      .all()
      .sort((a, b) => a.fullName.localeCompare(b.fullName));

    const docs = listProjectDocuments(projectId);
    const projectIssues = listProjectIssues(projectId, user, access);
    const projectFilters = listProjectFilters(projectId, user, access);
    const catalog = getPlanCatalog(projectId);

    const modelsCount = docs.filter((d) => d.kind === 'model_ifc').length;
    const plansCount = docs.filter((d) => d.kind === 'plan_2d').length;
    const openIssuesCount = projectIssues.filter((i) => i.estado !== 'cerrada').length;

    return {
      project: {
        ...project,
        access,
        stats: {
          modelsCount,
          plansCount,
          openIssuesCount,
          membersCount: allProjectUsers.length,
        },
      },
      access,
      catalog,
      groups: projectGroups.map((g) => ({
        id: g.id,
        name: g.name,
        kind: g.kind,
        permissions: { ...DEFAULT_GROUP_PERMISSIONS, ...(JSON.parse(g.permissionsJson) as Partial<GroupPermissions>) },
        members: (membersByGroup.get(g.id) ?? []).sort((a, b) => a.fullName.localeCompare(b.fullName)),
      })),
      members: allProjectUsers,
      documents: docs,
      filters: projectFilters,
      issues: projectIssues,
      syncedAt: new Date().toISOString(),
    };
  });

  // Crear grupo personalizado
  app.post('/api/projects/:projectId/groups', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canManageGroups && !access.isAdmin) {
      return reply.code(403).send({ error: 'No tienes permiso para administrar grupos en esta obra.' });
    }

    const body = (req.body ?? {}) as {
      name?: string;
      kind?: 'discipline' | 'company' | 'visitors' | 'custom';
      permissions?: Partial<GroupPermissions>;
    };
    const name = (body.name ?? '').trim();
    if (!name) return reply.code(400).send({ error: 'El nombre del grupo es obligatorio.' });

    const id = crypto.randomUUID();
    const perms: GroupPermissions = { ...DEFAULT_GROUP_PERMISSIONS, ...(body.permissions ?? {}) };
    try {
      db.insert(groups)
        .values({
          id,
          projectId,
          name,
          kind: body.kind ?? 'custom',
          permissionsJson: JSON.stringify(perms),
          createdAt: new Date().toISOString(),
        })
        .run();
    } catch {
      return reply.code(409).send({ error: `Ya existe un grupo llamado «${name}» en esta obra.` });
    }
    return reply.code(201).send({ group: { id, name, kind: body.kind ?? 'custom', permissions: perms, members: [] } });
  });

  // Eliminar grupo
  app.delete('/api/projects/:projectId/groups/:groupId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, groupId } = req.params as { projectId: string; groupId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canManageGroups && !access.isAdmin) {
      return reply.code(403).send({ error: 'No tienes permiso para eliminar grupos.' });
    }
    db.delete(groups).where(and(eq(groups.id, groupId), eq(groups.projectId, projectId))).run();
    return { ok: true };
  });

  // Agregar usuario existente de la obra a un grupo (N:M)
  app.post('/api/projects/:projectId/groups/:groupId/members', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, groupId } = req.params as { projectId: string; groupId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canManageGroups && !access.isAdmin) {
      return reply.code(403).send({ error: 'No tienes permiso para modificar miembros.' });
    }
    const body = (req.body ?? {}) as { userId?: string; isGroupAdmin?: boolean };
    if (!body.userId) return reply.code(400).send({ error: 'Falta userId.' });

    const group = db.select().from(groups).where(and(eq(groups.id, groupId), eq(groups.projectId, projectId))).get();
    if (!group) return reply.code(404).send({ error: 'Grupo no encontrado.' });

    db.insert(groupMembers)
      .values({
        groupId,
        userId: body.userId,
        isGroupAdmin: Boolean(body.isGroupAdmin),
        addedAt: new Date().toISOString(),
      })
      .onConflictDoNothing()
      .run();
    return { ok: true };
  });

  // Quitar usuario de un grupo
  app.delete('/api/projects/:projectId/groups/:groupId/members/:userId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, groupId, userId } = req.params as { projectId: string; groupId: string; userId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canManageGroups && !access.isAdmin) {
      return reply.code(403).send({ error: 'No tienes permiso para modificar miembros.' });
    }
    const group = db.select().from(groups).where(and(eq(groups.id, groupId), eq(groups.projectId, projectId))).get();
    if (!group) return reply.code(404).send({ error: 'Grupo no encontrado.' });

    db.delete(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
      .run();
    return { ok: true };
  });

  // Invitar persona por correo a un grupo (crea estado Invitado + enlace compartible)
  app.post('/api/projects/:projectId/invitations', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canManageGroups && !access.isAdmin) {
      return reply.code(403).send({ error: 'No tienes permiso para invitar personas a esta obra.' });
    }

    const body = (req.body ?? {}) as {
      email?: string;
      fullName?: string;
      groupId?: string;
      projectRole?: 'project_admin' | 'coordinator' | 'member' | 'viewer';
      roleInGroup?: 'member' | 'group_admin';
    };
    const email = (body.email ?? '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return reply.code(400).send({ error: 'Ingresa un correo válido.' });
    }
    const fullName = (body.fullName ?? '').trim() || email.split('@')[0];
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + 14 * 86400 * 1000).toISOString();

    let targetUser = db.select().from(users).where(eq(users.email, email)).get();
    if (!targetUser) {
      const newUserId = crypto.randomUUID();
      db.insert(users)
        .values({
          id: newUserId,
          email,
          fullName,
          passwordHash: null,
          isSystemAdmin: false,
          status: 'invited',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      targetUser = db.select().from(users).where(eq(users.id, newUserId)).get()!;
    }

    const projectRole = body.projectRole ?? 'member';
    const roleInGroup = body.roleInGroup ?? 'member';

    db.insert(projectMembers)
      .values({
        projectId,
        userId: targetUser.id,
        projectRole,
        joinedAt: nowIso,
      })
      .onConflictDoNothing()
      .run();

    if (body.groupId) {
      const group = db
        .select()
        .from(groups)
        .where(and(eq(groups.id, body.groupId), eq(groups.projectId, projectId)))
        .get();
      if (group) {
        db.insert(groupMembers)
          .values({
            groupId: group.id,
            userId: targetUser.id,
            isGroupAdmin: roleInGroup === 'group_admin',
            addedAt: nowIso,
          })
          .onConflictDoNothing()
          .run();
      }
    }

    const token = crypto.randomBytes(24).toString('hex');
    const inviteId = crypto.randomUUID();
    db.insert(invitations)
      .values({
        id: inviteId,
        projectId,
        groupId: body.groupId || null,
        email,
        fullName,
        roleInGroup,
        projectRole,
        token,
        status: targetUser.status === 'active' ? 'accepted' : 'pending',
        invitedBy: user.id,
        expiresAt,
        createdAt: nowIso,
      })
      .run();

    return reply.code(201).send({
      invitation: {
        id: inviteId,
        email,
        fullName,
        token,
        alreadyActive: targetUser.status === 'active',
        invitePath: `/#invite=${token}`,
      },
    });
  });

  // Revocar invitación
  app.delete('/api/projects/:projectId/invitations/:invitationId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, invitationId } = req.params as { projectId: string; invitationId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canManageGroups && !access.isAdmin) {
      return reply.code(403).send({ error: 'No tienes permiso para revocar invitaciones.' });
    }
    db.update(invitations)
      .set({ status: 'revoked' })
      .where(and(eq(invitations.id, invitationId), eq(invitations.projectId, projectId)))
      .run();
    return { ok: true };
  });
}
