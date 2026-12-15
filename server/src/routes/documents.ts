import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { atLeast, loadScoped, memberWorkspaceIds, requireRole } from '../access.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { detectType, extractText, scan } from '../filecheck.js';
import { recordChange } from '../history.js';
import { localStore } from '../storage.js';
import { idParams, uuid } from './util.js';

type DocRow = {
  id: string; workspaceId: string; caseId: string | null; taskId: string | null; name: string; category: string;
  mimeType: string; sizeBytes: string; storageKey: string; uploadedBy: string; version: number;
  mailId: string | null; noteId: string | null;
};

export const DOC_COLUMNS = (sql: FastifyInstance['sql']) => sql`
  d.id, d.workspace_id, d.case_id, d.task_id, d.name, d.original_name, d.category, d.mime_type,
  d.note_id, d.size_bytes::int AS size_bytes, d.scan_status, d.created_at, d.updated_at, d.version, u.display_name AS uploaded_by_name`;

export async function documentRoutes(app: FastifyInstance) {
  const { sql } = app;
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 10, fields: 10 } });

  /**
   * Dokument laden. Anhänge einer noch nicht zugeordneten E-Mail gehören nur der Person, deren Postfach es ist –
   * auch wenn das Postfach einem gemeinsamen Bereich zugeordnet ist. Ändern geht erst nach der Zuordnung.
   */
  const loadDoc = async <T extends DocRow>(id: string, userId: string, min: 'reader' | 'editor', change = false) => {
    const d = await loadScoped<T>(sql, 'documents', id, userId, min);
    if (d.mailId && !d.caseId) {
      if (d.uploadedBy !== userId) throw new HttpError(404, 'not_found', 'Nicht gefunden');
      if (change) throw new HttpError(409, 'mail_unassigned', 'Bitte die E-Mail zuerst im E-Mail-Eingang zuordnen');
    }
    return d;
  };

  app.get('/api/documents', async (req) => {
    const q = z.object({ workspaceId: uuid.optional(), caseId: uuid.optional() }).parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    return sql`
      SELECT ${DOC_COLUMNS(sql)}, c.title AS case_title
      FROM documents d JOIN users u ON u.id = d.uploaded_by LEFT JOIN cases c ON c.id = d.case_id
      WHERE d.workspace_id = ANY(${ws}::uuid[]) AND (d.mail_id IS NULL OR d.case_id IS NOT NULL) ${q.caseId ? sql`AND d.case_id = ${q.caseId}` : sql``}
      ORDER BY d.created_at DESC LIMIT 500`;
  });

  // Upload (mehrere Dateien möglich). Felder vor den Dateien senden: workspaceId, caseId, taskId, category.
  app.post('/api/documents', async (req, reply) => {
    const fields: Record<string, string> = {};
    const files: Array<{ filename: string; data: Buffer }> = [];
    let total = 0;
    // Gesamtgrenze pro Upload schützt den kleinen Server vor Speicherüberlauf
    const maxTotal = Math.max(config.maxUploadBytes, 100 * 1024 * 1024);
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const data = await part.toBuffer().catch(() => {
          throw new HttpError(413, 'too_large', `Datei zu groß (max. ${config.maxUploadBytes / 1024 / 1024} MB)`);
        });
        total += data.length;
        if (total > maxTotal) throw new HttpError(413, 'too_large', `Zu viele Daten auf einmal (max. ${maxTotal / 1024 / 1024} MB pro Upload)`);
        files.push({ filename: part.filename || 'Datei', data });
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
    const meta = z
      .object({
        workspaceId: uuid,
        caseId: uuid.optional().or(z.literal('').transform(() => undefined)),
        taskId: uuid.optional().or(z.literal('').transform(() => undefined)),
        noteId: uuid.optional().or(z.literal('').transform(() => undefined)),
        category: z.string().trim().max(100).default(''),
      })
      .parse(fields);
    if (!files.length) throw new HttpError(400, 'no_file', 'Keine Datei erhalten');
    await requireRole(sql, req.user.id, meta.workspaceId, 'editor');
    for (const [table, id] of [['cases', meta.caseId], ['tasks', meta.taskId]] as const) {
      if (!id) continue;
      const [r] = await sql<{ workspaceId: string }[]>`SELECT workspace_id FROM ${sql(table)} WHERE id = ${id}`;
      if (!r || r.workspaceId !== meta.workspaceId) throw new HttpError(422, 'cross_workspace', 'Bezug muss im selben Arbeitsbereich liegen');
    }
    if (meta.noteId) {
      // Anhang wird fest einem Dokumentationseintrag zugeordnet – Eintrag muss zum selben To-do gehören
      const [n] = await sql<{ workspaceId: string; caseId: string | null }[]>`SELECT workspace_id, case_id FROM notes WHERE id = ${meta.noteId}`;
      if (!n || n.workspaceId !== meta.workspaceId) throw new HttpError(422, 'cross_workspace', 'Bezug muss im selben Arbeitsbereich liegen');
      if (!meta.caseId) meta.caseId = n.caseId ?? undefined;
      else if (n.caseId !== meta.caseId) throw new HttpError(422, 'note_mismatch', 'Eintrag gehört zu einer anderen Aufgabe');
    }

    // Erst alle Dateien prüfen, dann speichern – damit kein Teil-Upload mit unzulässigen Dateien entsteht.
    const checked = [];
    for (const f of files) {
      const mime = await detectType(f.data, f.filename);
      const status = await scan(f.data);
      if (status === 'infiziert') throw new HttpError(422, 'infected', `„${f.filename}“ wurde als Schadsoftware erkannt und nicht gespeichert`);
      checked.push({ ...f, mime, status, text: await extractText(f.data, mime) });
    }
    const created = [];
    for (const f of checked) {
      const key = await localStore.put(f.data);
      try {
        const doc = await sql.begin(async (tx) => {
          const [d] = await tx`
            INSERT INTO documents (workspace_id, case_id, task_id, note_id, name, original_name, category, mime_type, size_bytes,
              sha256, storage_key, scan_status, extracted_text, uploaded_by)
            VALUES (${meta.workspaceId}, ${meta.caseId ?? null}, ${meta.taskId ?? null}, ${meta.noteId ?? null}, ${f.filename.slice(0, 255)},
              ${f.filename.slice(0, 255)}, ${meta.category}, ${f.mime}, ${f.data.length},
              ${createHash('sha256').update(f.data).digest('hex')}, ${key}, ${f.status}, ${f.text}, ${req.user.id})
            RETURNING id, name, mime_type, size_bytes::int AS size_bytes, scan_status, case_id, note_id`;
          if (meta.caseId) await tx`UPDATE cases SET updated_at = now() WHERE id = ${meta.caseId}`;
          await recordChange(tx as never, {
            workspaceId: meta.workspaceId, entityType: 'document', entityId: d.id, caseId: meta.caseId, action: 'upload',
            userId: req.user.id, after: { name: f.filename, mimeType: f.mime, sizeBytes: f.data.length, scanStatus: f.status, noteId: meta.noteId ?? null },
          });
          return d;
        });
        created.push(doc);
      } catch (e) {
        await localStore.remove(key);
        throw e;
      }
    }
    return reply.status(201).send(created);
  });

  // Vorschau / Download – nur mit Berechtigung, mit sicheren Headern
  app.get('/api/documents/:id/file', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { download } = z.object({ download: z.coerce.boolean().default(false) }).parse(req.query);
    const d = await loadDoc<DocRow & { originalName: string }>(id, req.user.id, 'reader');
    const inlineOk = !download && (d.mimeType === 'application/pdf' || d.mimeType.startsWith('image/') ||
      d.mimeType.startsWith('audio/') || d.mimeType.startsWith('text/'));
    const encoded = encodeURIComponent(d.name);
    reply
      .header('Content-Type', d.mimeType.startsWith('text/') ? `${d.mimeType}; charset=utf-8` : d.mimeType)
      .header('Content-Disposition', `${inlineOk ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store');
    // Eingebettete PDF-Betrachter funktionieren nicht in einer Sandbox; alle anderen Typen werden isoliert.
    if (d.mimeType !== 'application/pdf') {
      reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    }
    return reply.send(localStore.read(d.storageKey));
  });

  app.patch('/api/documents/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z
      .object({
        version: z.number().int(),
        name: z.string().trim().min(1).max(255).optional(),
        category: z.string().trim().max(100).optional(),
        caseId: uuid.nullable().optional(),
      })
      .parse(req.body);
    const d = await loadDoc<DocRow>(id, req.user.id, 'editor', true);
    if (body.caseId) {
      const [c] = await sql<{ workspaceId: string }[]>`SELECT workspace_id FROM cases WHERE id = ${body.caseId}`;
      if (!c || c.workspaceId !== d.workspaceId) throw new HttpError(422, 'cross_workspace', 'Vorgang muss im selben Arbeitsbereich liegen');
    }
    return sql.begin(async (tx) => {
      const fields: Record<string, unknown> = Object.fromEntries(Object.entries({ name: body.name, category: body.category, caseId: body.caseId })
        .filter(([, v]) => v !== undefined));
      // Wechselt der Anhang die Aufgabe, gehört er nicht mehr zum Eintrag der alten Aufgabe.
      if (body.caseId !== undefined && body.caseId !== d.caseId && d.noteId) fields.noteId = null;
      const rows = await tx`
        UPDATE documents SET ${tx(fields as never)}, version = version + 1, updated_at = now()
        WHERE id = ${id} AND version = ${body.version}
        RETURNING id, name, category, case_id, version`;
      if (!rows.length) throw new HttpError(409, 'version_conflict', 'Das Dokument wurde inzwischen geändert. Bitte neu laden.');
      await recordChange(tx as never, {
        workspaceId: d.workspaceId, entityType: 'document', entityId: id, caseId: body.caseId ?? d.caseId, action: 'update',
        userId: req.user.id, before: { name: d.name, category: d.category, caseId: d.caseId }, after: fields,
      });
      return rows[0];
    });
  });

  // Löschen: hochladende Person (mind. Bearbeiter) oder Administrator/Eigentümer
  app.delete('/api/documents/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const d = await loadDoc<DocRow>(id, req.user.id, 'editor', true);
    if (d.uploadedBy !== req.user.id && !atLeast(d._role, 'admin')) {
      throw new HttpError(403, 'forbidden', 'Nur die hochladende Person oder ein Administrator kann dieses Dokument löschen');
    }
    await sql.begin(async (tx) => {
      await tx`DELETE FROM documents WHERE id = ${id}`;
      await recordChange(tx as never, {
        workspaceId: d.workspaceId, entityType: 'document', entityId: id, caseId: d.caseId, action: 'delete',
        userId: req.user.id, before: { name: d.name, mimeType: d.mimeType, sizeBytes: Number(d.sizeBytes) },
      });
    });
    await localStore.remove(d.storageKey);
    return { ok: true };
  });
}
