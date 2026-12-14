import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, memberWorkspaceIds, requireRole } from '../access.js';
import { omitSearch, versionedUpdate } from '../crud.js';
import type { Sql } from '../db.js';
import { HttpError } from '../errors.js';
import { suggestFollowUp } from '../followup.js';
import { diff, recordChange } from '../history.js';
import { addLocal } from '../time.js';
import { assertAssignable } from './cases.js';
import { idParams, isoDate, nullableDate, priority, uuid } from './util.js';

export type TaskRow = {
  id: string; workspaceId: string; caseId: string | null; contactId: string | null; title: string;
  type: 'aktion' | 'rueckfrage' | 'erinnerung'; status: string; priority: 'niedrig' | 'normal' | 'hoch' | 'kritisch';
  dueAt: Date | null; windowEndAt: Date | null; isHardDeadline: boolean; deadlineKind: string | null;
  recurrence: { freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number } | null;
  postponeCount: number; version: number; assigneeUserId: string | null; description: string;
  dependsOnTaskId: string | null; notify: unknown; resultNote: string; followUpAt: Date | null;
  seriesStartAt: Date | null; seriesIndex: number; recurrenceNextId: string | null;
};

/** Letzte dokumentierte Notiz und Anzahl je Aufgabe (für die Anzeige an der Aufgabe). */
export const lastNoteSql = (sql: Sql) => sql`
  (SELECT json_build_object('body', n.body, 'createdAt', n.created_at) FROM notes n
   WHERE n.task_id = t.id ORDER BY n.created_at DESC LIMIT 1) AS last_note,
  (SELECT count(*)::int FROM notes n WHERE n.task_id = t.id) AS note_count`;

const DONE = ['erledigt', 'nicht_erforderlich'];
const taskType = z.enum(['aktion', 'rueckfrage', 'erinnerung']);
const taskStatus = z.enum(['offen', 'in_bearbeitung', 'warten', 'teilweise', 'erledigt', 'verschoben', 'nicht_erforderlich']);
const recurrence = z.object({ freq: z.enum(['daily', 'weekly', 'monthly', 'yearly']), interval: z.number().int().min(1).max(365) });

const fields = {
  title: z.string().trim().min(1).max(300),
  description: z.string().max(20000),
  type: taskType,
  priority,
  caseId: uuid.nullable(),
  contactId: uuid.nullable(),
  dueAt: nullableDate,
  windowEndAt: nullableDate,
  isHardDeadline: z.boolean(),
  deadlineKind: z.enum(['rechtlich', 'vertraglich', 'sonstig']).nullable(),
  assigneeUserId: uuid.nullable(),
  recurrence: recurrence.nullable(),
  dependsOnTaskId: uuid.nullable(),
  notify: z.object({ enabled: z.boolean() }),
  followUpAt: nullableDate,
};
const createBody = z.object({
  workspaceId: uuid,
  title: fields.title,
  description: fields.description.default(''),
  type: taskType.default('aktion'),
  priority: priority.default('normal'),
  caseId: fields.caseId.optional(),
  contactId: fields.contactId.optional(),
  dueAt: fields.dueAt.optional(),
  windowEndAt: fields.windowEndAt.optional(),
  isHardDeadline: z.boolean().default(false),
  deadlineKind: fields.deadlineKind.optional(),
  assigneeUserId: fields.assigneeUserId.optional(),
  recurrence: fields.recurrence.optional(),
  dependsOnTaskId: fields.dependsOnTaskId.optional(),
  notify: fields.notify.default({ enabled: true }),
  followUpAt: fields.followUpAt.optional(),
});
const patchBody = z
  .object({
    version: z.number().int(),
    confirmDeadlineChange: z.boolean().default(false),
    reason: z.string().max(2000).default(''),
  })
  .extend(
    Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])) as {
      [K in keyof typeof fields]: z.ZodOptional<(typeof fields)[K]>;
    },
  );

const listQuery = z.object({
  workspaceId: uuid.optional(),
  caseId: uuid.optional(),
  view: z.enum(['offen', 'warteliste', 'erledigt', 'alle']).default('offen'),
});

/** Prüft, dass Vorgang, Ansprechpartner, Abhängigkeit und Zuständige zum selben Arbeitsbereich gehören. */
async function assertRefs(sql: Sql, ws: string, b: { caseId?: string | null; contactId?: string | null; dependsOnTaskId?: string | null; assigneeUserId?: string | null }) {
  for (const [table, id] of [['cases', b.caseId], ['contacts', b.contactId], ['tasks', b.dependsOnTaskId]] as const) {
    if (!id) continue;
    const [r] = await sql<{ workspaceId: string }[]>`SELECT workspace_id FROM ${sql(table)} WHERE id = ${id}`;
    if (!r || r.workspaceId !== ws) {
      throw new HttpError(422, 'cross_workspace', 'Bezug muss im selben Arbeitsbereich liegen');
    }
  }
  await assertAssignable(sql, ws, b.assigneeUserId);
}

function validateTimes(dueAt: Date | null | undefined, windowEnd: Date | null | undefined, hard: boolean | undefined) {
  if (hard && !dueAt) throw new HttpError(422, 'deadline_needs_date', 'Eine verbindliche Frist braucht ein Datum');
  if (dueAt && windowEnd && windowEnd < dueAt) {
    throw new HttpError(422, 'window', 'Ende des Zeitfensters liegt vor dem Beginn');
  }
}

export async function taskRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/tasks', async (req) => {
    const q = listQuery.parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    const view =
      q.view === 'offen' ? sql`AND t.status NOT IN ('erledigt', 'nicht_erforderlich')` :
      q.view === 'warteliste' ? sql`AND (t.status = 'warten' OR (t.type = 'rueckfrage' AND t.status NOT IN ('erledigt', 'nicht_erforderlich')))` :
      q.view === 'erledigt' ? sql`AND t.status IN ('erledigt', 'nicht_erforderlich')` : sql``;
    const rows = await sql`
      SELECT t.*, c.title AS case_title, k.name AS contact_name, u.display_name AS assignee_name, w.name AS workspace_name,
        ${lastNoteSql(sql)}
      FROM tasks t
      JOIN workspaces w ON w.id = t.workspace_id
      LEFT JOIN cases c ON c.id = t.case_id
      LEFT JOIN contacts k ON k.id = t.contact_id
      LEFT JOIN users u ON u.id = t.assignee_user_id
      WHERE t.workspace_id = ANY(${ws}::uuid[]) ${view}
        ${q.caseId ? sql`AND t.case_id = ${q.caseId}` : sql``}
      ORDER BY coalesce(t.follow_up_at, t.due_at) NULLS LAST, t.created_at
      LIMIT 1000`;
    return rows.map(omitSearch);
  });

  app.post('/api/tasks', async (req, reply) => {
    const body = createBody.parse(req.body);
    await requireRole(sql, req.user.id, body.workspaceId, 'editor');
    await assertRefs(sql, body.workspaceId, body);
    validateTimes(body.dueAt, body.windowEndAt, body.isHardDeadline);
    const task = await sql.begin(async (tx) => {
      const [t] = await tx`
        INSERT INTO tasks (workspace_id, case_id, contact_id, title, description, type, priority, due_at, window_end_at,
          is_hard_deadline, deadline_kind, assignee_user_id, recurrence, depends_on_task_id, notify, follow_up_at, created_by,
          series_start_at)
        VALUES (${body.workspaceId}, ${body.caseId ?? null}, ${body.contactId ?? null}, ${body.title}, ${body.description},
          ${body.type}, ${body.priority}, ${body.dueAt ?? null}, ${body.windowEndAt ?? null}, ${body.isHardDeadline},
          ${body.isHardDeadline ? (body.deadlineKind ?? 'sonstig') : null}, ${body.assigneeUserId ?? req.user.id},
          ${body.recurrence ? tx.json(body.recurrence) : null}, ${body.dependsOnTaskId ?? null}, ${tx.json(body.notify)},
          ${body.followUpAt ?? null}, ${req.user.id}, ${body.recurrence && body.dueAt ? body.dueAt : null})
        RETURNING *`;
      if (body.caseId) await tx`UPDATE cases SET updated_at = now() WHERE id = ${body.caseId}`;
      await recordChange(tx as never, {
        workspaceId: body.workspaceId, entityType: 'task', entityId: t.id, caseId: body.caseId, action: 'create',
        userId: req.user.id, after: t,
      });
      return omitSearch(t);
    });
    return reply.status(201).send(task);
  });

  app.get('/api/tasks/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'reader');
    const history = await sql`
      SELECT e.id, e.action, e.origin, e.executed_at, e.before, e.after, e.reason, u.display_name AS initiator_name
      FROM change_events e LEFT JOIN users u ON u.id = e.initiator_user_id
      WHERE e.entity_type = 'task' AND e.entity_id = ${id} ORDER BY e.executed_at DESC, e.id DESC LIMIT 100`;
    const notes = await sql`
      SELECT n.id, n.body, n.kind, n.created_at, u.display_name AS author
      FROM notes n JOIN users u ON u.id = n.created_by WHERE n.task_id = ${id} ORDER BY n.created_at DESC`;
    const { _role, ...rest } = t;
    return { ...omitSearch(rest), role: _role, history, notes };
  });

  app.patch('/api/tasks/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = patchBody.parse(req.body);
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'editor');
    await assertRefs(sql, t.workspaceId, body);
    const { version, confirmDeadlineChange, reason, recurrence: rec, notify, ...rest } = body;

    // Verbindliche Fristen: nie still verschieben oder aufheben.
    const dueChanged = body.dueAt !== undefined && (body.dueAt?.getTime() ?? null) !== (t.dueAt?.getTime() ?? null);
    const hardRemoved = body.isHardDeadline === false && t.isHardDeadline;
    if (t.isHardDeadline && (dueChanged || hardRemoved)) {
      if (!confirmDeadlineChange || !reason.trim()) {
        throw new HttpError(422, 'hard_deadline',
          'Verbindliche Frist: Änderung nur mit ausdrücklicher Bestätigung und Begründung möglich');
      }
    }
    const isHard = body.isHardDeadline ?? t.isHardDeadline;
    const due = body.dueAt !== undefined ? body.dueAt : t.dueAt;
    validateTimes(due, body.windowEndAt !== undefined ? body.windowEndAt : t.windowEndAt, isHard);

    // Neue Fälligkeit oder Regel: Serie beginnt neu an diesem Termin
    const newRec = rec === undefined ? t.recurrence : rec;
    const seriesReset = (dueChanged || rec !== undefined) && newRec && due;
    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<TaskRow>(tx as never, 'tasks', id, version, {
        ...rest,
        seriesStartAt: seriesReset ? due : newRec ? undefined : null,
        seriesIndex: seriesReset || !newRec ? 0 : undefined,
        deadlineKind: isHard ? (body.deadlineKind ?? t.deadlineKind ?? 'sonstig') : null,
        recurrence: rec === undefined ? undefined : rec === null ? null : tx.json(rec),
        notify: notify ? tx.json(notify) : undefined,
      });
      const d = diff(t as never, updated as never);
      if (d.changed) {
        await recordChange(tx as never, {
          workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: updated.caseId ?? t.caseId,
          action: t.isHardDeadline && (dueChanged || hardRemoved) ? 'deadline_change' : 'update',
          userId: req.user.id, before: d.before, after: d.after, reason,
        });
      }
      return updated;
    });
  });

  // Schnelle Statusmeldung (auch Antwort auf aktive Nachfrage)
  app.post('/api/tasks/:id/status', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z
      .object({
        status: taskStatus.exclude(['verschoben']),
        version: z.number().int(),
        resultNote: z.string().max(20000).optional(),
        confirmDeadlineChange: z.boolean().default(false),
        reason: z.string().max(2000).default(''),
      })
      .parse(req.body);
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'editor');
    // Eine verbindliche Frist „fällt weg“ nur bewusst – mit Bestätigung und Begründung.
    const deadlineDropped = t.isHardDeadline && body.status === 'nicht_erforderlich' && t.status !== 'nicht_erforderlich';
    if (deadlineDropped && (!body.confirmDeadlineChange || !body.reason.trim())) {
      throw new HttpError(422, 'hard_deadline',
        'Verbindliche Frist: „Nicht mehr erforderlich“ nur mit ausdrücklicher Bestätigung und Begründung');
    }
    const finishing = DONE.includes(body.status);
    const result = await sql.begin(async (tx) => {
      const updated = await versionedUpdate<TaskRow>(tx as never, 'tasks', id, body.version, {
        status: body.status,
        completedAt: finishing ? new Date() : null,
        resultNote: body.resultNote,
        followUpAt: finishing ? null : undefined,
      });
      await recordChange(tx as never, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: t.caseId,
        action: deadlineDropped ? 'deadline_change' : body.status === 'erledigt' ? 'complete' : 'status',
        userId: req.user.id, before: { status: t.status }, after: { status: body.status, resultNote: body.resultNote },
        reason: body.reason,
      });
      if (t.caseId) await tx`UPDATE cases SET updated_at = now() WHERE id = ${t.caseId}`;
      let next = null;
      // Wiederkehrende Aufgaben: nächste Instanz erzeugen (systembedingt, durch die Wiederholungsregel autorisiert)
      if (body.status === 'erledigt' && t.recurrence && t.dueAt && !DONE.includes(t.status) && !t.recurrenceNextId) {
        next = await spawnNext(tx as never, t, req.user.timeZone);
      }
      return { task: updated, next };
    });
    const suggestion =
      body.status === 'erledigt' && t.type === 'rueckfrage'
        ? await suggestFollowUp(sql, t, req.user.id, req.user.timeZone)
        : null;
    return { ...result, followUpSuggestion: suggestion };
  });

  app.post('/api/tasks/:id/postpone', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ until: isoDate, version: z.number().int(), reason: z.string().max(2000).default('') }).parse(req.body);
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'editor');
    if (t.isHardDeadline) {
      throw new HttpError(422, 'hard_deadline',
        'Verbindliche Fristen können nicht verschoben werden. Bitte Frist bewusst über „Bearbeiten“ ändern.');
    }
    if (DONE.includes(t.status)) throw new HttpError(422, 'task_done', 'Erledigte Aufgaben können nicht verschoben werden');
    const shift = t.dueAt ? body.until.getTime() - t.dueAt.getTime() : 0;
    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<TaskRow>(tx as never, 'tasks', id, body.version, {
        dueAt: body.until,
        windowEndAt: t.windowEndAt && t.dueAt ? new Date(t.windowEndAt.getTime() + shift) : null,
        status: 'verschoben',
        postponeCount: t.postponeCount + 1,
        followUpAt: null,
      });
      await recordChange(tx as never, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: t.caseId, action: 'postpone',
        userId: req.user.id, before: { dueAt: t.dueAt, status: t.status }, after: { dueAt: body.until, status: 'verschoben' },
        reason: body.reason,
      });
      return updated;
    });
  });

  /**
   * Stand dokumentieren, ohne abzuschließen: Notiz an der Aufgabe (und im Vorgang),
   * optional neuer Status und eigene Wiedervorlage. Eine verbindliche Frist (due_at) bleibt unverändert.
   */
  app.post('/api/tasks/:id/progress', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z
      .object({
        version: z.number().int(),
        note: z.string().trim().max(20000).default(''),
        status: taskStatus.exclude(['verschoben', 'erledigt', 'nicht_erforderlich']).optional(),
        followUpAt: nullableDate.optional(),
      })
      .parse(req.body);
    if (!body.note && body.status === undefined && body.followUpAt === undefined) {
      throw new HttpError(422, 'nothing_to_do', 'Bitte Notiz, Status oder Wiedervorlage angeben');
    }
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'editor');
    if (DONE.includes(t.status)) throw new HttpError(422, 'task_done', 'Die Aufgabe ist bereits abgeschlossen');
    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<TaskRow>(tx as never, 'tasks', id, body.version, {
        status: body.status,
        followUpAt: body.followUpAt,
      });
      let note = null;
      if (body.note) {
        [note] = await tx`
          INSERT INTO notes (workspace_id, case_id, task_id, kind, body, created_by)
          VALUES (${t.workspaceId}, ${t.caseId}, ${id}, 'notiz', ${body.note}, ${req.user.id})
          RETURNING id, body, kind, created_at`;
      }
      if (t.caseId) await tx`UPDATE cases SET updated_at = now() WHERE id = ${t.caseId}`;
      await recordChange(tx as never, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: t.caseId, action: 'progress',
        userId: req.user.id,
        before: { status: t.status, followUpAt: t.followUpAt },
        after: { status: updated.status, followUpAt: updated.followUpAt },
        reason: body.note,
      });
      return { task: updated, note };
    });
  });

  app.get('/api/tasks/:id/followup-suggestion', async (req) => {
    const { id } = idParams.parse(req.params);
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'reader');
    return suggestFollowUp(sql, t, req.user.id, req.user.timeZone);
  });
}

const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' } as const;

async function spawnNext(sql: Sql, t: TaskRow, tz: string) {
  const r = t.recurrence!;
  // Folgeaufgabe gibt es schon (z. B. nach Wiedereröffnen und erneutem Erledigen) → keine zweite anlegen
  const [lock] = await sql<{ recurrenceNextId: string | null }[]>`SELECT recurrence_next_id FROM tasks WHERE id = ${t.id} FOR UPDATE`;
  if (lock?.recurrenceNextId) return null;
  // Immer vom Serienstart aus rechnen: 31. bleibt Monatsende, 02:30 bleibt 02:30 nach der Zeitumstellung
  const start = t.seriesStartAt ?? t.dueAt!;
  const index = (t.seriesStartAt ? t.seriesIndex : 0) + 1;
  const nextDue = addLocal(start, tz, unit[r.freq], r.interval * index);
  const nextEnd = t.windowEndAt ? new Date(nextDue.getTime() + (t.windowEndAt.getTime() - t.dueAt!.getTime())) : null;
  const [n] = await sql`
    INSERT INTO tasks (workspace_id, case_id, contact_id, title, description, type, priority, due_at, window_end_at,
      is_hard_deadline, deadline_kind, assignee_user_id, recurrence, depends_on_task_id, notify, created_by,
      series_start_at, series_index)
    SELECT workspace_id, case_id, contact_id, title, description, type, priority, ${nextDue}, ${nextEnd},
      is_hard_deadline, deadline_kind, assignee_user_id, recurrence, NULL, notify, created_by, ${start}, ${index}
    FROM tasks WHERE id = ${t.id}
    RETURNING *`;
  await sql`UPDATE tasks SET recurrence_next_id = ${n.id} WHERE id = ${t.id}`;
  await recordChange(sql, {
    workspaceId: t.workspaceId, entityType: 'task', entityId: n.id, caseId: t.caseId, action: 'create',
    origin: 'system', after: { title: t.title, dueAt: nextDue }, reason: `Wiederholung von Aufgabe ${t.id}`,
  });
  return omitSearch(n);
}
