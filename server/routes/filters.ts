import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index';
import { savedFilters } from '../db/schema';
import { requireAuth, type AuthUser } from '../lib/auth';
import { requireProjectAccess, type ProjectAccess } from '../lib/permissions';

export function listProjectFilters(projectId: string, user: AuthUser, access: ProjectAccess) {
  const all = db
    .select()
    .from(savedFilters)
    .where(eq(savedFilters.projectId, projectId))
    .orderBy(desc(savedFilters.createdAt))
    .all();

  const visible = all.filter((f) => {
    if (f.scope === 'project') return true;
    if (f.scope === 'personal') return f.ownerId === user.id;
    if (f.scope === 'group') {
      return access.isAdmin || (f.groupId !== null && access.groupIds.includes(f.groupId));
    }
    return false;
  });

  return visible.map((f) => ({
    id: f.id,
    name: f.name,
    scope: f.scope,
    groupId: f.groupId,
    ownerId: f.ownerId,
    state: JSON.parse(f.definitionJson),
    createdAt: f.createdAt,
  }));
}

export async function filterRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:projectId/filters', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    return { filters: listProjectFilters(projectId, user, access) };
  });

  app.post('/api/projects/:projectId/filters', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    const body = (req.body ?? {}) as {
      name?: string;
      scope?: 'personal' | 'group' | 'project';
      groupId?: string | null;
      documentId?: string | null;
      state?: Record<string, unknown>;
    };
    const name = (body.name ?? '').trim();
    if (!name) return reply.code(400).send({ error: 'Ingresa un nombre para el filtro.' });

    const scope = body.scope ?? 'personal';
    if (scope === 'project' && !access.isAdmin && access.projectRole !== 'coordinator') {
      return reply.code(403).send({ error: 'Solo administradores o coordinadores pueden guardar filtros para toda la obra.' });
    }
    if (scope === 'group' && !body.groupId) {
      return reply.code(400).send({ error: 'Selecciona un grupo para compartir el filtro.' });
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    db.insert(savedFilters)
      .values({
        id,
        projectId,
        documentId: body.documentId || null,
        name,
        scope,
        groupId: scope === 'group' ? body.groupId || null : null,
        ownerId: user.id,
        definitionJson: JSON.stringify(body.state ?? {}),
        createdAt: now,
        updatedAt: now,
      })
      .run();

    return reply.code(201).send({
      filter: {
        id,
        name,
        scope,
        groupId: scope === 'group' ? body.groupId || null : null,
        ownerId: user.id,
        state: body.state ?? {},
        createdAt: now,
      },
    });
  });

  app.delete('/api/projects/:projectId/filters/:filterId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, filterId } = req.params as { projectId: string; filterId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    const existing = db
      .select()
      .from(savedFilters)
      .where(and(eq(savedFilters.id, filterId), eq(savedFilters.projectId, projectId)))
      .get();
    if (!existing) return reply.code(404).send({ error: 'Filtro no encontrado.' });
    if (existing.ownerId !== user.id && !access.isAdmin) {
      return reply.code(403).send({ error: 'Solo el autor o un administrador puede eliminar este filtro.' });
    }

    db.delete(savedFilters).where(eq(savedFilters.id, filterId)).run();
    return { ok: true };
  });
}
