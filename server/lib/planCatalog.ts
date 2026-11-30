import crypto from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/index';
import { documents, planDisciplines, planLevels, projects } from '../db/schema';

// Disciplinas por defecto para una obra nueva (nomenclatura de carpetas usada en Interhaus)
export const DEFAULT_PLAN_DISCIPLINES: Array<{ name: string; code: string }> = [
  { name: '100 - Arquitectura', code: '100' },
  { name: '200 - Clima', code: '200' },
  { name: '300 - Electricidad', code: '300' },
  { name: '400 - PCI & Seguridad', code: '400' },
  { name: '600 - Coordinación MEP', code: '600' },
  { name: 'General', code: '' },
];

export interface PlanCatalog {
  disciplines: Array<{ id: string; name: string; code: string; sortOrder: number }>;
  levels: Array<{ id: string; name: string; sortOrder: number }>;
}

export function getPlanCatalog(projectId: string): PlanCatalog {
  const disciplines = db
    .select({
      id: planDisciplines.id,
      name: planDisciplines.name,
      code: planDisciplines.code,
      sortOrder: planDisciplines.sortOrder,
    })
    .from(planDisciplines)
    .where(eq(planDisciplines.projectId, projectId))
    .orderBy(asc(planDisciplines.sortOrder), asc(planDisciplines.name))
    .all();
  const levels = db
    .select({ id: planLevels.id, name: planLevels.name, sortOrder: planLevels.sortOrder })
    .from(planLevels)
    .where(eq(planLevels.projectId, projectId))
    .orderBy(asc(planLevels.sortOrder), asc(planLevels.name))
    .all();
  return { disciplines, levels };
}

function nextSortOrder(table: 'disciplines' | 'levels', projectId: string): number {
  const rows =
    table === 'disciplines'
      ? db.select({ sortOrder: planDisciplines.sortOrder }).from(planDisciplines).where(eq(planDisciplines.projectId, projectId)).all()
      : db.select({ sortOrder: planLevels.sortOrder }).from(planLevels).where(eq(planLevels.projectId, projectId)).all();
  return rows.reduce((max, r) => Math.max(max, r.sortOrder), -1) + 1;
}

export function addDisciplineIfMissing(projectId: string, name: string, code: string, now: string): void {
  const exists = db
    .select({ id: planDisciplines.id })
    .from(planDisciplines)
    .where(and(eq(planDisciplines.projectId, projectId), eq(planDisciplines.name, name)))
    .get();
  if (exists) return;
  db.insert(planDisciplines)
    .values({
      id: crypto.randomUUID(),
      projectId,
      name,
      code,
      sortOrder: nextSortOrder('disciplines', projectId),
      createdAt: now,
    })
    .run();
}

export function addLevelIfMissing(projectId: string, name: string, now: string): void {
  const exists = db
    .select({ id: planLevels.id })
    .from(planLevels)
    .where(and(eq(planLevels.projectId, projectId), eq(planLevels.name, name)))
    .get();
  if (exists) return;
  db.insert(planLevels)
    .values({
      id: crypto.randomUUID(),
      projectId,
      name,
      sortOrder: nextSortOrder('levels', projectId),
      createdAt: now,
    })
    .run();
}

// Obra nueva o sin catálogo todavía: carga las disciplinas por defecto
export function ensureDefaultPlanDisciplines(projectId: string, now: string): void {
  const existing = db
    .select({ id: planDisciplines.id })
    .from(planDisciplines)
    .where(eq(planDisciplines.projectId, projectId))
    .get();
  if (existing) return;
  for (const d of DEFAULT_PLAN_DISCIPLINES) addDisciplineIfMissing(projectId, d.name, d.code, now);
}

// Migración idempotente: asegura defaults y agrega al catálogo los valores ya usados por documentos
export function syncPlanCatalogs(): void {
  const now = new Date().toISOString();
  const allProjects = db.select({ id: projects.id }).from(projects).all();
  for (const p of allProjects) {
    ensureDefaultPlanDisciplines(p.id, now);
    const docs = db
      .select({ discipline: documents.discipline, storey: documents.storey })
      .from(documents)
      .where(eq(documents.projectId, p.id))
      .all();
    for (const d of docs) {
      const disc = d.discipline.trim();
      if (disc) addDisciplineIfMissing(p.id, disc, '', now);
      const st = d.storey.trim();
      if (st) addLevelIfMissing(p.id, st, now);
    }
  }
}

// Devuelve un mensaje de error si la disciplina o el nivel no existen en el catálogo de la obra.
// Un valor undefined no se valida. Nivel vacío = "Sin nivel" (válido).
export function validatePlanPlacement(
  projectId: string,
  placement: { discipline?: string; storey?: string },
): string | null {
  if (placement.discipline !== undefined) {
    const disc = placement.discipline.trim();
    const exists = db
      .select({ id: planDisciplines.id })
      .from(planDisciplines)
      .where(and(eq(planDisciplines.projectId, projectId), eq(planDisciplines.name, disc)))
      .get();
    if (!exists) return `La disciplina «${disc}» no existe en esta obra. Agrégala en Ajustes → Disciplinas y niveles.`;
  }
  if (placement.storey !== undefined && placement.storey.trim() !== '') {
    const st = placement.storey.trim();
    const exists = db
      .select({ id: planLevels.id })
      .from(planLevels)
      .where(and(eq(planLevels.projectId, projectId), eq(planLevels.name, st)))
      .get();
    if (!exists) return `El nivel «${st}» no existe en esta obra. Agrégalo en Ajustes → Disciplinas y niveles.`;
  }
  return null;
}
