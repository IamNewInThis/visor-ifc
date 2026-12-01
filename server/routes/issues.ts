import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index';
import { attachments, groups, issueEvents, issues, users } from '../db/schema';
import { requireAuth, type AuthUser } from '../lib/auth';
import { requireProjectAccess, type ProjectAccess } from '../lib/permissions';
import { resolveStoragePath, saveBufferToStorage } from '../lib/storage';

type IssueStatus = 'abierta' | 'asignada' | 'lista_revision' | 'cerrada';
type IssueAction = 'enviar' | 'comentar' | 'lista_revision' | 'aprobar' | 'devolver' | 'reabrir';

const PREFIX_BY_TYPE: Record<string, string> = {
  incidencia: 'INC',
  observacion: 'OBS',
  tarea: 'TSK',
};

const ACTION_RULES: Record<
  IssueAction,
  {
    requiresReviewer: boolean;
    from: IssueStatus[];
    to: IssueStatus | null;
    requiresText: boolean;
  }
> = {
  enviar: { requiresReviewer: true, from: ['abierta'], to: 'asignada', requiresText: false },
  comentar: {
    requiresReviewer: false,
    from: ['abierta', 'asignada', 'lista_revision', 'cerrada'],
    to: null,
    requiresText: true,
  },
  lista_revision: { requiresReviewer: false, from: ['asignada'], to: 'lista_revision', requiresText: false },
  aprobar: { requiresReviewer: true, from: ['lista_revision'], to: 'cerrada', requiresText: false },
  devolver: { requiresReviewer: true, from: ['lista_revision'], to: 'asignada', requiresText: true },
  reabrir: { requiresReviewer: true, from: ['cerrada'], to: 'asignada', requiresText: true },
};

function nextCodeForProject(projectId: string, recordType: string): string {
  const prefix = PREFIX_BY_TYPE[recordType] ?? 'INC';
  const rows = db
    .select({ code: issues.code })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.recordType, recordType as 'incidencia')))
    .all();
  let max = 0;
  for (const r of rows) {
    const n = Number(r.code.replace(/\D/g, ''));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

function serializeIssue(
  row: typeof issues.$inferSelect,
  events: Array<typeof issueEvents.$inferSelect>,
  files: Array<typeof attachments.$inferSelect>,
) {
  return {
    id: row.id,
    codigo: row.code,
    recordType: row.recordType,
    titulo: row.title,
    descripcion: row.description,
    disciplina: row.discipline,
    prioridad: row.priority,
    estado: row.status,
    responsable: row.assignedLabel,
    assignedGroupId: row.assignedGroupId,
    assignedUserId: row.assignedUserId,
    plazo: row.dueDate,
    creadaPor: row.createdByName,
    creadaEn: row.createdAt,
    documentRevisionId: row.documentRevisionId,
    revision: row.revision,
    archivo: row.archivo,
    elemento: row.elementGlobalId
      ? {
          expressId: row.elementExpressId ?? 0,
          globalId: row.elementGlobalId,
          nombre: row.elementName ?? 'Elemento',
          tipoIfc: row.elementType ?? 'IFC',
          nivel: row.storey ?? 'Sin nivel',
        }
      : null,
    vista: row.viewpointJson ? JSON.parse(row.viewpointJson) : null,
    eventos: events.map((ev) => ({
      id: ev.id,
      fecha: ev.createdAt,
      autor: ev.authorName,
      tipo: ev.eventType,
      accion: ev.action ?? undefined,
      de: ev.fromStatus ?? undefined,
      a: ev.toStatus ?? undefined,
      texto: ev.body ?? undefined,
    })),
    adjuntos: files.map((f) => ({
      id: f.id,
      filename: f.filename,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      createdAt: f.createdAt,
      url: `/api/projects/${row.projectId}/attachments/${f.id}`,
    })),
  };
}

export function listProjectIssues(projectId: string, user: AuthUser, access: ProjectAccess) {
  const allIssues = db
    .select()
    .from(issues)
    .where(eq(issues.projectId, projectId))
    .orderBy(desc(issues.createdAt))
    .all();

  const visibleIssues =
    access.permissions.canViewAllIssues || access.isAdmin
      ? allIssues
      : allIssues.filter(
          (i) =>
            i.createdBy === user.id ||
            i.assignedUserId === user.id ||
            (i.assignedGroupId !== null && access.groupIds.includes(i.assignedGroupId)),
        );

  const allEvents = db
    .select({ ev: issueEvents })
    .from(issueEvents)
    .innerJoin(issues, eq(issues.id, issueEvents.issueId))
    .where(eq(issues.projectId, projectId))
    .orderBy(asc(issueEvents.createdAt))
    .all()
    .map((r) => r.ev);

  const eventsByIssue = new Map<string, Array<typeof issueEvents.$inferSelect>>();
  for (const ev of allEvents) {
    const list = eventsByIssue.get(ev.issueId);
    if (list) list.push(ev);
    else eventsByIssue.set(ev.issueId, [ev]);
  }

  const allFiles = db
    .select()
    .from(attachments)
    .where(and(eq(attachments.projectId, projectId), eq(attachments.entityType, 'issue')))
    .orderBy(asc(attachments.createdAt))
    .all();
  const filesByIssue = new Map<string, Array<typeof attachments.$inferSelect>>();
  for (const f of allFiles) {
    const list = filesByIssue.get(f.entityId);
    if (list) list.push(f);
    else filesByIssue.set(f.entityId, [f]);
  }

  return visibleIssues.map((row) =>
    serializeIssue(row, eventsByIssue.get(row.id) ?? [], filesByIssue.get(row.id) ?? []),
  );
}

export async function issueRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:projectId/issues', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    return { issues: listProjectIssues(projectId, user, access) };
  });

  app.post('/api/projects/:projectId/issues', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canCreateIssues && !access.isAdmin) {
      return reply.code(403).send({ error: 'Tu grupo no tiene permiso para crear incidencias.' });
    }

    const body = (req.body ?? {}) as {
      clientId?: string;
      recordType?: 'incidencia' | 'observacion' | 'tarea';
      titulo?: string;
      descripcion?: string;
      disciplina?: string;
      prioridad?: 'baja' | 'media' | 'alta';
      responsable?: string;
      assignedGroupId?: string | null;
      assignedUserId?: string | null;
      plazo?: string | null;
      documentRevisionId?: string | null;
      archivo?: string;
      revision?: string;
      elemento?: {
        expressId: number;
        globalId: string;
        nombre: string;
        tipoIfc: string;
        nivel: string;
      } | null;
      vista?: { position: [number, number, number]; target: [number, number, number] } | null;
    };

    const clientId = (body.clientId ?? '').trim() || null;
    if (clientId) {
      const existing = db
        .select()
        .from(issues)
        .where(and(eq(issues.projectId, projectId), eq(issues.clientId, clientId)))
        .get();
      if (existing) {
        const events = db
          .select()
          .from(issueEvents)
          .where(eq(issueEvents.issueId, existing.id))
          .orderBy(asc(issueEvents.createdAt))
          .all();
        const files = db
          .select()
          .from(attachments)
          .where(and(eq(attachments.entityType, 'issue'), eq(attachments.entityId, existing.id)))
          .orderBy(asc(attachments.createdAt))
          .all();
        return reply.code(200).send({ issue: serializeIssue(existing, events, files), deduplicated: true });
      }
    }

    const titulo = (body.titulo ?? '').trim();
    if (!titulo) return reply.code(400).send({ error: 'El título es obligatorio.' });

    const recordType = body.recordType ?? 'incidencia';
    const code = nextCodeForProject(projectId, recordType);
    const now = new Date().toISOString();
    const issueId = crypto.randomUUID();

    let assignedLabel = (body.responsable ?? '').trim();
    if (!assignedLabel && body.assignedUserId) {
      const u = db.select().from(users).where(eq(users.id, body.assignedUserId)).get();
      if (u) assignedLabel = u.fullName;
    }
    if (!assignedLabel && body.assignedGroupId) {
      const g = db.select().from(groups).where(eq(groups.id, body.assignedGroupId)).get();
      if (g) assignedLabel = g.name;
    }

    db.insert(issues)
      .values({
        id: issueId,
        projectId,
        recordType,
        code,
        title: titulo,
        description: (body.descripcion ?? '').trim(),
        discipline: (body.disciplina ?? '').trim() || 'Arquitectura',
        priority: body.prioridad ?? 'media',
        status: 'abierta',
        dueDate: body.plazo || null,
        assignedGroupId: body.assignedGroupId || null,
        assignedUserId: body.assignedUserId || null,
        assignedLabel,
        createdBy: user.id,
        createdByName: user.fullName,
        documentRevisionId: body.documentRevisionId || null,
        archivo: body.archivo ?? '',
        revision: body.revision ?? '',
        elementGlobalId: body.elemento?.globalId ?? null,
        elementExpressId: body.elemento?.expressId ?? null,
        elementName: body.elemento?.nombre ?? null,
        elementType: body.elemento?.tipoIfc ?? null,
        storey: body.elemento?.nivel ?? null,
        viewpointJson: body.vista ? JSON.stringify(body.vista) : null,
        clientId,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const eventId = crypto.randomUUID();
    db.insert(issueEvents)
      .values({
        id: eventId,
        issueId,
        authorId: user.id,
        authorName: user.fullName,
        eventType: 'creada',
        action: null,
        fromStatus: null,
        toStatus: 'abierta',
        body: null,
        createdAt: now,
      })
      .run();

    const created = db.select().from(issues).where(eq(issues.id, issueId)).get()!;
    const events = db.select().from(issueEvents).where(eq(issueEvents.issueId, issueId)).all();
    return reply.code(201).send({ issue: serializeIssue(created, events, []) });
  });

  app.post('/api/projects/:projectId/issues/:issueId/actions', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, issueId } = req.params as { projectId: string; issueId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;

    const issue = db
      .select()
      .from(issues)
      .where(and(eq(issues.id, issueId), eq(issues.projectId, projectId)))
      .get();
    if (!issue) return reply.code(404).send({ error: 'Incidencia no encontrada.' });

    const body = (req.body ?? {}) as { accion?: IssueAction; texto?: string; clientId?: string };
    const clientId = (body.clientId ?? '').trim() || null;
    if (clientId) {
      const existingEvent = db
        .select()
        .from(issueEvents)
        .where(and(eq(issueEvents.issueId, issueId), eq(issueEvents.clientId, clientId)))
        .get();
      if (existingEvent) {
        const events = db
          .select()
          .from(issueEvents)
          .where(eq(issueEvents.issueId, issueId))
          .orderBy(asc(issueEvents.createdAt))
          .all();
        const files = db
          .select()
          .from(attachments)
          .where(and(eq(attachments.entityType, 'issue'), eq(attachments.entityId, issueId)))
          .orderBy(asc(attachments.createdAt))
          .all();
        return { issue: serializeIssue(issue, events, files), deduplicated: true };
      }
    }

    const accion = body.accion;
    if (!accion || !(accion in ACTION_RULES)) {
      return reply.code(400).send({ error: 'Acción no válida.' });
    }
    const rule = ACTION_RULES[accion];
    const isReviewer = access.isAdmin || access.permissions.canApproveIssues;

    if (rule.requiresReviewer && !isReviewer) {
      return reply.code(403).send({ error: 'Esta acción requiere permiso de revisor/aprobador en la obra.' });
    }
    if (!rule.from.includes(issue.status)) {
      return reply.code(400).send({ error: `La acción «${accion}» no aplica en el estado actual (${issue.status}).` });
    }
    const texto = (body.texto ?? '').trim();
    if (rule.requiresText && !texto) {
      return reply.code(400).send({ error: 'Escribe un comentario para esta acción.' });
    }
    if (accion === 'enviar' && !issue.assignedLabel && !issue.assignedGroupId && !issue.assignedUserId) {
      return reply.code(400).send({ error: 'Asigna un responsable o grupo antes de enviar la incidencia.' });
    }

    const now = new Date().toISOString();
    const nextStatus = rule.to ?? issue.status;

    if (rule.to) {
      db.update(issues)
        .set({ status: nextStatus, updatedAt: now })
        .where(eq(issues.id, issueId))
        .run();
    }

    db.insert(issueEvents)
      .values({
        id: crypto.randomUUID(),
        issueId,
        authorId: user.id,
        authorName: user.fullName,
        eventType: accion === 'comentar' ? 'comentario' : 'accion',
        action: accion === 'comentar' ? null : accion,
        fromStatus: accion === 'comentar' ? null : issue.status,
        toStatus: accion === 'comentar' ? null : nextStatus,
        body: texto || null,
        clientId,
        createdAt: now,
      })
      .run();

    const updated = db.select().from(issues).where(eq(issues.id, issueId)).get()!;
    const events = db
      .select()
      .from(issueEvents)
      .where(eq(issueEvents.issueId, issueId))
      .orderBy(asc(issueEvents.createdAt))
      .all();
    const files = db
      .select()
      .from(attachments)
      .where(and(eq(attachments.entityType, 'issue'), eq(attachments.entityId, issueId)))
      .orderBy(asc(attachments.createdAt))
      .all();

    return { issue: serializeIssue(updated, events, files) };
  });

  app.post('/api/projects/:projectId/issues/:issueId/attachments', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, issueId } = req.params as { projectId: string; issueId: string };
    if (!requireProjectAccess(user, projectId, reply)) return;

    const issue = db
      .select()
      .from(issues)
      .where(and(eq(issues.id, issueId), eq(issues.projectId, projectId)))
      .get();
    if (!issue) return reply.code(404).send({ error: 'Incidencia no encontrada.' });

    const filePart = await req.file();
    if (!filePart) return reply.code(400).send({ error: 'Adjunta un archivo o imagen.' });

    const headerClientId =
      typeof req.headers['x-client-id'] === 'string' ? req.headers['x-client-id'].trim() : '';
    const fields = filePart.fields as Record<string, { value?: string } | undefined>;
    const clientId = (fields.clientId?.value ?? headerClientId).trim() || null;

    const buffer = await filePart.toBuffer();

    if (clientId) {
      const existingAtt = db
        .select()
        .from(attachments)
        .where(
          and(
            eq(attachments.entityType, 'issue'),
            eq(attachments.entityId, issueId),
            eq(attachments.clientId, clientId),
          ),
        )
        .get();
      if (existingAtt) {
        return reply.code(200).send({
          attachment: {
            id: existingAtt.id,
            filename: existingAtt.filename,
            mimeType: existingAtt.mimeType,
            sizeBytes: existingAtt.sizeBytes,
            createdAt: existingAtt.createdAt,
            url: `/api/projects/${projectId}/attachments/${existingAtt.id}`,
          },
          deduplicated: true,
        });
      }
    }

    const stored = saveBufferToStorage(projectId, filePart.filename, buffer);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.insert(attachments)
      .values({
        id,
        projectId,
        entityType: 'issue',
        entityId: issueId,
        filename: filePart.filename,
        storageKey: stored.storageKey,
        mimeType: filePart.mimetype || 'application/octet-stream',
        sizeBytes: stored.sizeBytes,
        uploadedBy: user.id,
        clientId,
        createdAt: now,
      })
      .run();

    return reply.code(201).send({
      attachment: {
        id,
        filename: filePart.filename,
        mimeType: filePart.mimetype || 'application/octet-stream',
        sizeBytes: stored.sizeBytes,
        createdAt: now,
        url: `/api/projects/${projectId}/attachments/${id}`,
      },
    });
  });

  app.get('/api/projects/:projectId/attachments/:attachmentId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, attachmentId } = req.params as { projectId: string; attachmentId: string };
    if (!requireProjectAccess(user, projectId, reply)) return;

    const row = db
      .select()
      .from(attachments)
      .where(and(eq(attachments.id, attachmentId), eq(attachments.projectId, projectId)))
      .get();
    if (!row) return reply.code(404).send({ error: 'Adjunto no encontrado.' });
    const absPath = resolveStoragePath(row.storageKey);
    if (!absPath) return reply.code(404).send({ error: 'Archivo no disponible en disco.' });

    const stat = fs.statSync(absPath);
    reply.header('Content-Type', row.mimeType);
    reply.header('Content-Length', String(stat.size));
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(fs.createReadStream(absPath));
  });
}
