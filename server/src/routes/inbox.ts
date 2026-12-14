import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, memberWorkspaceIds, requireRole } from '../access.js';
import { HttpError } from '../errors.js';
import { recordChange } from '../history.js';
import { idParams, nullableDate, priority, uuid } from './util.js';

type InboxRow = { id: string; workspaceId: string; body: string; status: string };

/**
 * Eingangskorb: Schnellerfassung für noch nicht zugeordnete Informationen.
 * Eine Zuordnung erzeugt je nach Wahl eine Notiz im Vorgang und/oder eine Aufgabe.
 * (Automatische Erkennung aus natürlicher Sprache folgt mit dem KI-Modul; hier entscheidet der Benutzer.)
 */
export async function inboxRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/inbox', async (req) => {
    const q = z.object({ workspaceId: uuid.optional(), status: z.enum(['neu', 'zugeordnet', 'verworfen']).default('neu') })
      .parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    return sql`
      SELECT i.id, i.workspace_id, w.name AS workspace_name, i.body, i.status, i.created_at, i.case_id, i.task_id
      FROM inbox_items i JOIN workspaces w ON w.id = i.workspace_id
      WHERE i.workspace_id = ANY(${ws}::uuid[]) AND i.status = ${q.status}
      ORDER BY i.created_at DESC LIMIT 500`;
  });

  app.post('/api/inbox', async (req, reply) => {
    const body = z.object({ workspaceId: uuid, body: z.string().trim().min(1).max(20000) }).parse(req.body);
    await requireRole(sql, req.user.id, body.workspaceId, 'editor');
    const item = await sql.begin(async (tx) => {
      const [i] = await tx`INSERT INTO inbox_items (workspace_id, created_by, body)
                           VALUES (${body.workspaceId}, ${req.user.id}, ${body.body}) RETURNING *`;
      await recordChange(tx as never, {
        workspaceId: body.workspaceId, entityType: 'inbox', entityId: i.id, action: 'create', userId: req.user.id,
        after: { body: body.body },
      });
      return i;
    });
    return reply.status(201).send(item);
  });

  app.post('/api/inbox/:id/assign', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z
      .object({
        caseId: uuid.nullable().default(null),
        /** Statt eines bestehenden Vorgangs einen neuen anlegen */
        newCaseTitle: z.string().trim().min(1).max(300).optional(),
        asNote: z.boolean().default(true),
        task: z
          .object({
            title: z.string().trim().min(1).max(300),
            type: z.enum(['aktion', 'rueckfrage', 'erinnerung']).default('aktion'),
            priority: priority.default('normal'),
            dueAt: nullableDate.default(null),
          })
          .nullable()
          .default(null),
      })
      .parse(req.body);
    const item = await loadScoped<InboxRow>(sql, 'inbox_items', id, req.user.id, 'editor');
    if (item.status !== 'neu') throw new HttpError(422, 'already_processed', 'Eintrag wurde bereits verarbeitet');
    if (!body.caseId && !body.task && !body.newCaseTitle) throw new HttpError(422, 'nothing_to_do', 'Bitte Vorgang oder Aufgabe wählen');
    if (body.caseId) {
      const [c] = await sql<{ workspaceId: string }[]>`SELECT workspace_id FROM cases WHERE id = ${body.caseId}`;
      if (!c || c.workspaceId !== item.workspaceId) {
        throw new HttpError(422, 'cross_workspace', 'Vorgang muss im selben Arbeitsbereich liegen');
      }
    }
    return sql.begin(async (tx) => {
      let taskId: string | null = null;
      if (body.newCaseTitle) {
        const [c] = await tx`INSERT INTO cases (workspace_id, title, created_by, responsible_user_id)
                             VALUES (${item.workspaceId}, ${body.newCaseTitle}, ${req.user.id}, ${req.user.id}) RETURNING id`;
        body.caseId = c.id;
        await recordChange(tx as never, {
          workspaceId: item.workspaceId, entityType: 'case', entityId: c.id, caseId: c.id, action: 'create',
          userId: req.user.id, after: { title: body.newCaseTitle }, reason: 'Aus Eingangskorb angelegt',
        });
      }
      if (body.caseId && body.asNote) {
        const [n] = await tx`INSERT INTO notes (workspace_id, case_id, body, created_by)
                             VALUES (${item.workspaceId}, ${body.caseId}, ${item.body}, ${req.user.id}) RETURNING id`;
        await recordChange(tx as never, {
          workspaceId: item.workspaceId, entityType: 'note', entityId: n.id, caseId: body.caseId, action: 'create',
          userId: req.user.id, after: { body: item.body }, reason: 'Aus Eingangskorb zugeordnet',
        });
      }
      if (body.task) {
        const [t] = await tx`
          INSERT INTO tasks (workspace_id, case_id, title, description, type, priority, due_at, assignee_user_id, created_by)
          VALUES (${item.workspaceId}, ${body.caseId}, ${body.task.title}, ${item.body}, ${body.task.type},
                  ${body.task.priority}, ${body.task.dueAt}, ${req.user.id}, ${req.user.id})
          RETURNING id`;
        taskId = t.id;
        await recordChange(tx as never, {
          workspaceId: item.workspaceId, entityType: 'task', entityId: t.id, caseId: body.caseId, action: 'create',
          userId: req.user.id, after: body.task, reason: 'Aus Eingangskorb erstellt',
        });
      }
      if (body.caseId) await tx`UPDATE cases SET updated_at = now() WHERE id = ${body.caseId}`;
      const [updated] = await tx`
        UPDATE inbox_items SET status = 'zugeordnet', case_id = ${body.caseId}, task_id = ${taskId}, processed_at = now()
        WHERE id = ${id} AND status = 'neu' RETURNING *`;
      if (!updated) throw new HttpError(409, 'already_processed', 'Eintrag wurde parallel verarbeitet');
      await recordChange(tx as never, {
        workspaceId: item.workspaceId, entityType: 'inbox', entityId: id, caseId: body.caseId, action: 'assign',
        userId: req.user.id, after: { caseId: body.caseId, taskId },
      });
      return updated;
    });
  });

  app.post('/api/inbox/:id/discard', async (req) => {
    const { id } = idParams.parse(req.params);
    const item = await loadScoped<InboxRow>(sql, 'inbox_items', id, req.user.id, 'editor');
    return sql.begin(async (tx) => {
      const [u] = await tx`UPDATE inbox_items SET status = 'verworfen', processed_at = now()
                           WHERE id = ${id} AND status = 'neu' RETURNING *`;
      if (!u) throw new HttpError(409, 'already_processed', 'Eintrag wurde bereits verarbeitet');
      await recordChange(tx as never, {
        workspaceId: item.workspaceId, entityType: 'inbox', entityId: id, action: 'discard', userId: req.user.id,
      });
      return u;
    });
  });

  // Verwerfen rückgängig machen
  app.post('/api/inbox/:id/restore', async (req) => {
    const { id } = idParams.parse(req.params);
    const item = await loadScoped<InboxRow>(sql, 'inbox_items', id, req.user.id, 'editor');
    return sql.begin(async (tx) => {
      const [u] = await tx`UPDATE inbox_items SET status = 'neu', processed_at = NULL
                           WHERE id = ${id} AND status = 'verworfen' RETURNING *`;
      if (!u) throw new HttpError(409, 'not_discarded', 'Eintrag ist nicht verworfen');
      await recordChange(tx as never, {
        workspaceId: item.workspaceId, entityType: 'inbox', entityId: id, action: 'restore', userId: req.user.id,
      });
      return u;
    });
  });
}
