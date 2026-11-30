import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index';
import { documents, planDisciplines, planLevels } from '../db/schema';
import { requireAuth } from '../lib/auth';
import { requireProjectAccess } from '../lib/permissions';
import { addDisciplineIfMissing, addLevelIfMissing, getPlanCatalog } from '../lib/planCatalog';

const MAX_NAME = 80;

function cleanName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
}

export async function planCatalogRoutes(app: FastifyInstance): Promise<void> {
  // Catálogo de disciplinas y niveles de la obra (lectura para todos los miembros)
  app.get('/api/projects/:projectId/plan-catalog', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    if (!requireProjectAccess(user, projectId, reply)) return;
    return getPlanCatalog(projectId);
  });

  // Crear disciplina (solo admin de obra)
  app.post('/api/projects/:projectId/plan-catalog/disciplines', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) return reply.code(403).send({ error: 'Solo un administrador de la obra gestiona disciplinas.' });

    const body = (req.body ?? {}) as { name?: string; code?: string };
    const name = cleanName(body.name);
    if (!name) return reply.code(400).send({ error: 'El nombre de la disciplina es obligatorio.' });
    if (name.length > MAX_NAME) return reply.code(400).send({ error: `Máximo ${MAX_NAME} caracteres.` });
    const exists = db
      .select({ id: planDisciplines.id })
      .from(planDisciplines)
      .where(and(eq(planDisciplines.projectId, projectId), eq(planDisciplines.name, name)))
      .get();
    if (exists) return reply.code(409).send({ error: `Ya existe la disciplina «${name}».` });

    addDisciplineIfMissing(projectId, name, cleanName(body.code), new Date().toISOString());
    return reply.code(201).send(getPlanCatalog(projectId));
  });

  // Renombrar o cambiar código de disciplina; renombrar actualiza los planos que la usan
  app.patch('/api/projects/:projectId/plan-catalog/disciplines/:id', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, id } = req.params as { projectId: string; id: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) return reply.code(403).send({ error: 'Solo un administrador de la obra gestiona disciplinas.' });

    const current = db
      .select()
      .from(planDisciplines)
      .where(and(eq(planDisciplines.id, id), eq(planDisciplines.projectId, projectId)))
      .get();
    if (!current) return reply.code(404).send({ error: 'Disciplina no encontrada.' });

    const body = (req.body ?? {}) as { name?: string; code?: string };
    const name = body.name !== undefined ? cleanName(body.name) : current.name;
    const code = body.code !== undefined ? cleanName(body.code) : current.code;
    if (!name) return reply.code(400).send({ error: 'El nombre de la disciplina es obligatorio.' });
    if (name.length > MAX_NAME) return reply.code(400).send({ error: `Máximo ${MAX_NAME} caracteres.` });
    if (name !== current.name) {
      const clash = db
        .select({ id: planDisciplines.id })
        .from(planDisciplines)
        .where(and(eq(planDisciplines.projectId, projectId), eq(planDisciplines.name, name)))
        .get();
      if (clash) return reply.code(409).send({ error: `Ya existe la disciplina «${name}».` });
    }

    db.transaction((tx) => {
      tx.update(planDisciplines).set({ name, code }).where(eq(planDisciplines.id, id)).run();
      if (name !== current.name) {
        tx.update(documents)
          .set({ discipline: name })
          .where(and(eq(documents.projectId, projectId), eq(documents.discipline, current.name)))
          .run();
      }
    });
    return getPlanCatalog(projectId);
  });

  // Eliminar disciplina: no se permite si hay planos usándola ni si es la última
  app.delete('/api/projects/:projectId/plan-catalog/disciplines/:id', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, id } = req.params as { projectId: string; id: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) return reply.code(403).send({ error: 'Solo un administrador de la obra gestiona disciplinas.' });

    const current = db
      .select()
      .from(planDisciplines)
      .where(and(eq(planDisciplines.id, id), eq(planDisciplines.projectId, projectId)))
      .get();
    if (!current) return reply.code(404).send({ error: 'Disciplina no encontrada.' });

    const total = getPlanCatalog(projectId).disciplines.length;
    if (total <= 1) return reply.code(400).send({ error: 'La obra debe tener al menos una disciplina.' });

    const inUse = db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.projectId, projectId), eq(documents.discipline, current.name)))
      .all().length;
    if (inUse > 0) {
      return reply.code(409).send({ error: `No se puede eliminar: ${inUse} documento(s) usan «${current.name}». Muévelos a otra disciplina primero.` });
    }

    db.delete(planDisciplines).where(eq(planDisciplines.id, id)).run();
    return getPlanCatalog(projectId);
  });

  // Crear nivel (solo admin de obra)
  app.post('/api/projects/:projectId/plan-catalog/levels', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) return reply.code(403).send({ error: 'Solo un administrador de la obra gestiona niveles.' });

    const name = cleanName(((req.body ?? {}) as { name?: string }).name);
    if (!name) return reply.code(400).send({ error: 'El nombre del nivel es obligatorio.' });
    if (name.length > MAX_NAME) return reply.code(400).send({ error: `Máximo ${MAX_NAME} caracteres.` });
    const exists = db
      .select({ id: planLevels.id })
      .from(planLevels)
      .where(and(eq(planLevels.projectId, projectId), eq(planLevels.name, name)))
      .get();
    if (exists) return reply.code(409).send({ error: `Ya existe el nivel «${name}».` });

    addLevelIfMissing(projectId, name, new Date().toISOString());
    return reply.code(201).send(getPlanCatalog(projectId));
  });

  // Renombrar nivel; actualiza los planos asignados a ese nivel
  app.patch('/api/projects/:projectId/plan-catalog/levels/:id', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, id } = req.params as { projectId: string; id: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) return reply.code(403).send({ error: 'Solo un administrador de la obra gestiona niveles.' });

    const current = db
      .select()
      .from(planLevels)
      .where(and(eq(planLevels.id, id), eq(planLevels.projectId, projectId)))
      .get();
    if (!current) return reply.code(404).send({ error: 'Nivel no encontrado.' });

    const name = cleanName(((req.body ?? {}) as { name?: string }).name);
    if (!name) return reply.code(400).send({ error: 'El nombre del nivel es obligatorio.' });
    if (name.length > MAX_NAME) return reply.code(400).send({ error: `Máximo ${MAX_NAME} caracteres.` });
    if (name !== current.name) {
      const clash = db
        .select({ id: planLevels.id })
        .from(planLevels)
        .where(and(eq(planLevels.projectId, projectId), eq(planLevels.name, name)))
        .get();
      if (clash) return reply.code(409).send({ error: `Ya existe el nivel «${name}».` });
    }

    db.transaction((tx) => {
      tx.update(planLevels).set({ name }).where(eq(planLevels.id, id)).run();
      if (name !== current.name) {
        tx.update(documents)
          .set({ storey: name })
          .where(and(eq(documents.projectId, projectId), eq(documents.storey, current.name)))
          .run();
      }
    });
    return getPlanCatalog(projectId);
  });

  // Eliminar nivel: no se permite si hay planos asignados
  app.delete('/api/projects/:projectId/plan-catalog/levels/:id', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, id } = req.params as { projectId: string; id: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) return reply.code(403).send({ error: 'Solo un administrador de la obra gestiona niveles.' });

    const current = db
      .select()
      .from(planLevels)
      .where(and(eq(planLevels.id, id), eq(planLevels.projectId, projectId)))
      .get();
    if (!current) return reply.code(404).send({ error: 'Nivel no encontrado.' });

    const inUse = db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.projectId, projectId), eq(documents.storey, current.name)))
      .all().length;
    if (inUse > 0) {
      return reply.code(409).send({ error: `No se puede eliminar: ${inUse} documento(s) están en «${current.name}».` });
    }

    db.delete(planLevels).where(eq(planLevels.id, id)).run();
    return getPlanCatalog(projectId);
  });
}
