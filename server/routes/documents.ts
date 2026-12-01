import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index';
import { documentRevisions, documents } from '../db/schema';
import { requireAuth } from '../lib/auth';
import { requireProjectAccess } from '../lib/permissions';
import { validatePlanPlacement } from '../lib/planCatalog';
import { deleteStoredFile, resolveStoragePath, saveBufferToStorage } from '../lib/storage';

const FORMAT_MAP: Record<string, { kind: 'model_ifc' | 'plan_2d'; format: 'ifc' | 'pdf' | 'dwg' | 'dxf'; mime: string }> = {
  '.ifc': { kind: 'model_ifc', format: 'ifc', mime: 'application/octet-stream' },
  '.pdf': { kind: 'plan_2d', format: 'pdf', mime: 'application/pdf' },
  '.dwg': { kind: 'plan_2d', format: 'dwg', mime: 'application/acad' },
  '.dxf': { kind: 'plan_2d', format: 'dxf', mime: 'application/dxf' },
};

export function listProjectDocuments(projectId: string) {
  const docs = db
    .select()
    .from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(desc(documents.createdAt))
    .all();

  const revs = db
    .select({ rev: documentRevisions })
    .from(documentRevisions)
    .innerJoin(documents, eq(documents.id, documentRevisions.documentId))
    .where(eq(documents.projectId, projectId))
    .orderBy(desc(documentRevisions.revisionNumber))
    .all()
    .map((r) => r.rev);

  const revsByDoc = new Map<string, typeof revs>();
  for (const r of revs) {
    const list = revsByDoc.get(r.documentId);
    if (list) list.push(r);
    else revsByDoc.set(r.documentId, [r]);
  }

  return docs.map((d) => ({
    ...d,
    revisions: (revsByDoc.get(d.id) ?? []).map((r) => {
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(r.metadataJson || '{}') as Record<string, unknown>;
      } catch {
        metadata = {};
      }
      return {
        id: r.id,
        revisionNumber: r.revisionNumber,
        label: r.label,
        filename: r.filename,
        sizeBytes: r.sizeBytes,
        sha256: r.sha256,
        metadata,
        createdAt: r.createdAt,
      };
    }),
  }));
}

export async function documentRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:projectId/documents', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    if (!requireProjectAccess(user, projectId, reply)) return;

    return { documents: listProjectDocuments(projectId) };
  });

  app.post('/api/projects/:projectId/documents', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId } = req.params as { projectId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canUploadDocuments && !access.isAdmin) {
      return reply.code(403).send({ error: 'Tu grupo no tiene permiso para subir modelos o planos.' });
    }

    const filePart = await req.file();
    if (!filePart) {
      return reply.code(400).send({ error: 'Adjunta un archivo IFC, PDF, DWG o DXF.' });
    }
    const ext = path.extname(filePart.filename).toLowerCase();
    const spec = FORMAT_MAP[ext];
    if (!spec) {
      return reply.code(400).send({ error: 'Formato no permitido. Usa IFC, PDF, DWG o DXF.' });
    }

    const buffer = await filePart.toBuffer();
    const fields = filePart.fields as Record<string, { value?: string } | undefined>;
    const existingDocId = (fields.documentId?.value ?? '').trim();
    const titleInput = (fields.title?.value ?? '').trim();
    const discipline = (fields.discipline?.value ?? '').trim() || 'General';
    const storey = (fields.storey?.value ?? '').trim();
    const labelInput = (fields.label?.value ?? '').trim();

    if (spec.kind === 'plan_2d') {
      const placementError = validatePlanPlacement(projectId, { discipline, storey });
      if (placementError) return reply.code(400).send({ error: placementError });
    }

    const stored = saveBufferToStorage(projectId, filePart.filename, buffer);
    const now = new Date().toISOString();

    let documentId = existingDocId;
    let nextRevNumber = 1;

    if (documentId) {
      const doc = db
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.projectId, projectId)))
        .get();
      if (!doc) return reply.code(404).send({ error: 'Documento destino no encontrado.' });
      const latest = db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, doc.id))
        .orderBy(desc(documentRevisions.revisionNumber))
        .get();
      nextRevNumber = (latest?.revisionNumber ?? 0) + 1;
    } else {
      documentId = crypto.randomUUID();
      db.insert(documents)
        .values({
          id: documentId,
          projectId,
          kind: spec.kind,
          format: spec.format,
          title: titleInput || filePart.filename,
          discipline,
          storey,
          currentRevisionId: null,
          createdBy: user.id,
          createdAt: now,
        })
        .run();
    }

    const revisionId = crypto.randomUUID();
    const label = labelInput || `Rev ${nextRevNumber}`;
    db.insert(documentRevisions)
      .values({
        id: revisionId,
        documentId,
        revisionNumber: nextRevNumber,
        label,
        filename: filePart.filename,
        storageKey: stored.storageKey,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        metadataJson: '{}',
        uploadedBy: user.id,
        createdAt: now,
      })
      .run();

    db.update(documents)
      .set({ currentRevisionId: revisionId })
      .where(eq(documents.id, documentId))
      .run();

    return reply.code(201).send({
      documentId,
      revision: {
        id: revisionId,
        revisionNumber: nextRevNumber,
        label,
        filename: filePart.filename,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        format: spec.format,
        kind: spec.kind,
        createdAt: now,
      },
    });
  });

  // Organizar un documento (cambiar disciplina/carpeta, nivel o título)
  app.patch('/api/projects/:projectId/documents/:documentId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, documentId } = req.params as { projectId: string; documentId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.permissions.canUploadDocuments && !access.isAdmin) {
      return reply.code(403).send({ error: 'Tu grupo no tiene permiso para organizar planos.' });
    }

    const current = db
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.projectId, projectId)))
      .get();
    if (!current) return reply.code(404).send({ error: 'Documento no encontrado.' });

    const body = (req.body ?? {}) as {
      title?: string;
      discipline?: string;
      storey?: string;
      calibration?: unknown;
    };
    const title = body.title !== undefined ? body.title.trim() || current.title : current.title;
    const discipline =
      body.discipline !== undefined ? body.discipline.trim() || 'General' : current.discipline;
    const storey = body.storey !== undefined ? body.storey.trim() : current.storey;

    // Solo se valida lo que cambia, para no bloquear planos con valores heredados
    const placementError = validatePlanPlacement(projectId, {
      discipline: discipline !== current.discipline ? discipline : undefined,
      storey: storey !== current.storey ? storey : undefined,
    });
    if (placementError) return reply.code(400).send({ error: placementError });

    db.update(documents)
      .set({ title, discipline, storey })
      .where(eq(documents.id, documentId))
      .run();

    // Guardar o limpiar calibración 2D ↔ 3D en metadata_json de la revisión actual
    if (body.calibration !== undefined && current.currentRevisionId) {
      const rev = db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.id, current.currentRevisionId))
        .get();
      if (rev) {
        let meta: Record<string, unknown> = {};
        try {
          meta = JSON.parse(rev.metadataJson || '{}') as Record<string, unknown>;
        } catch {
          meta = {};
        }
        if (body.calibration === null) delete meta.calibration;
        else meta.calibration = body.calibration;
        db.update(documentRevisions)
          .set({ metadataJson: JSON.stringify(meta) })
          .where(eq(documentRevisions.id, rev.id))
          .run();
      }
    }

    const updated = db.select().from(documents).where(eq(documents.id, documentId)).get();
    return { document: updated };
  });

  // Eliminar un plano o modelo completo (todas sus revisiones y archivos). Solo administradores de obra.
  // Las incidencias y filtros que lo referenciaban quedan sin vínculo (ON DELETE SET NULL).
  app.delete('/api/projects/:projectId/documents/:documentId', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, documentId } = req.params as { projectId: string; documentId: string };
    const access = requireProjectAccess(user, projectId, reply);
    if (!access) return;
    if (!access.isAdmin) {
      return reply.code(403).send({ error: 'Solo un administrador de la obra puede eliminar planos.' });
    }

    const current = db
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.projectId, projectId)))
      .get();
    if (!current) return reply.code(404).send({ error: 'Documento no encontrado.' });

    const revs = db
      .select({ storageKey: documentRevisions.storageKey })
      .from(documentRevisions)
      .where(eq(documentRevisions.documentId, documentId))
      .all();

    db.transaction((tx) => {
      // Las revisiones se borran en cascada; las incidencias y filtros quedan sin vínculo
      tx.delete(documents).where(eq(documents.id, documentId)).run();
    });

    // Después de confirmar la BDD, se eliminan los archivos del disco (best effort)
    let filesRemoved = 0;
    for (const rev of revs) {
      if (deleteStoredFile(rev.storageKey)) filesRemoved += 1;
    }

    return { ok: true, deletedRevisions: revs.length, filesRemoved };
  });

  app.get('/api/projects/:projectId/revisions/:revisionId/file', async (req, reply) => {
    const user = requireAuth(req, reply);
    if (!user) return;
    const { projectId, revisionId } = req.params as { projectId: string; revisionId: string };
    if (!requireProjectAccess(user, projectId, reply)) return;

    const row = db
      .select({ rev: documentRevisions, doc: documents })
      .from(documentRevisions)
      .innerJoin(documents, eq(documents.id, documentRevisions.documentId))
      .where(and(eq(documentRevisions.id, revisionId), eq(documents.projectId, projectId)))
      .get();

    if (!row) return reply.code(404).send({ error: 'Revisión no encontrada.' });
    const absPath = resolveStoragePath(row.rev.storageKey);
    if (!absPath) return reply.code(404).send({ error: 'Archivo no disponible en disco.' });

    const stat = fs.statSync(absPath);
    const totalSize = stat.size;
    const ext = path.extname(row.rev.filename).toLowerCase();
    const mime = FORMAT_MAP[ext]?.mime ?? 'application/octet-stream';
    reply.header('Content-Type', mime);
    reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(row.rev.filename)}"`);
    reply.header('Accept-Ranges', 'bytes');
    reply.header('ETag', `"${row.rev.sha256}"`);
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
          reply.header('Content-Range', `bytes */${totalSize}`);
          return reply.code(416).send({ error: 'Rango fuera de límites.' });
        }
        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        reply.header('Content-Length', String(end - start + 1));
        return reply.send(fs.createReadStream(absPath, { start, end }));
      }
    }

    reply.header('Content-Length', String(totalSize));
    return reply.send(fs.createReadStream(absPath));
  });
}
