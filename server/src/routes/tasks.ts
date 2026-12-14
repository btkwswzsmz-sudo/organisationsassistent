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
  dependsOnTaskId: string | null; notify: unknown; resultNote: string;
};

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
      SELECT t.*, c.title AS case_title, k.name AS contact_name, u.display_name AS assignee_name, w.name AS workspace_name
      FROM tasks t
      JOIN workspaces w ON w.id = t.workspace_id
      LEFT JOIN cases c ON c.id = t.case_id
      LEFT JOIN contacts k ON k.id = t.contact_id
      LEFT JOIN users u ON u.id = t.assignee_user_id
      WHERE t.workspace_id = ANY(${ws}::uuid[]) ${view}
        ${q.caseId ? sql`AND t.case_id = ${q.caseId}` : sql``}
      ORDER BY t.due_at NULLS LAST, t.created_at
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
          is_hard_deadline, deadline_kind, assignee_user_id, recurrence, depends_on_task_id, notify, created_by)
        VALUES (${body.workspaceId}, ${body.caseId ?? null}, ${body.contactId ?? null}, ${body.title}, ${body.description},
          ${body.type}, ${body.priority}, ${body.dueAt ?? null}, ${body.windowEndAt ?? null}, ${body.isHardDeadline},
          ${body.isHardDeadline ? (body.deadlineKind ?? 'sonstig') : null}, ${body.assigneeUserId ?? req.user.id},
          ${body.recurrence ? tx.json(body.recurrence) : null}, ${body.dependsOnTaskId ?? null}, ${tx.json(body.notify)},
          ${req.user.id})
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
    const { _role, ...rest } = t;
    return { ...omitSearch(rest), role: _role, history };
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

    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<TaskRow>(tx as never, 'tasks', id, version, {
        ...rest,
        deadlineKind: isHard ? (body.deadlineKind ?? t.deadlineKind ?? 'sonstig') : null,
        recurrence: rec === undefined ? undefined : rec === null ? null : tx.json(rec),
        notify: notify ? tx.json(notify) : undefined,
      });
      const d = diff(t as never, updated as never);
      if (d.changed) {
        await recordChange(tx as never, {
          workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: updated.caseId ?? t.caseId,
          action: t.isHardDeadline && dueChanged ? 'deadline_change' : 'update',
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
      })
      .parse(req.body);
    const t = await loadScoped<TaskRow>(sql, 'tasks', id, req.user.id, 'editor');
    const finishing = DONE.includes(body.status);
    const result = await sql.begin(async (tx) => {
      const updated = await versionedUpdate<TaskRow>(tx as never, 'tasks', id, body.version, {
        status: body.status,
        completedAt: finishing ? new Date() : null,
        resultNote: body.resultNote,
      });
      await recordChange(tx as never, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: t.caseId,
        action: body.status === 'erledigt' ? 'complete' : 'status',
        userId: req.user.id, before: { status: t.status }, after: { status: body.status, resultNote: body.resultNote },
      });
      if (t.caseId) await tx`UPDATE cases SET updated_at = now() WHERE id = ${t.caseId}`;
      let next = null;
      // Wiederkehrende Aufgaben: nächste Instanz erzeugen (systembedingt, durch die Wiederholungsregel autorisiert)
      if (body.status === 'erledigt' && t.recurrence && t.dueAt && !DONE.includes(t.status)) {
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
      });
      await recordChange(tx as never, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: t.caseId, action: 'postpone',
        userId: req.user.id, before: { dueAt: t.dueAt, status: t.status }, after: { dueAt: body.until, status: 'verschoben' },
        reason: body.reason,
      });
      return updated;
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
  const nextDue = addLocal(t.dueAt!, tz, unit[r.freq], r.interval);
  const nextEnd = t.windowEndAt ? new Date(nextDue.getTime() + (t.windowEndAt.getTime() - t.dueAt!.getTime())) : null;
  const [n] = await sql`
    INSERT INTO tasks (workspace_id, case_id, contact_id, title, description, type, priority, due_at, window_end_at,
      is_hard_deadline, deadline_kind, assignee_user_id, recurrence, depends_on_task_id, notify, created_by)
    SELECT workspace_id, case_id, contact_id, title, description, type, priority, ${nextDue}, ${nextEnd},
      is_hard_deadline, deadline_kind, assignee_user_id, recurrence, NULL, notify, created_by
    FROM tasks WHERE id = ${t.id}
    RETURNING *`;
  await recordChange(sql, {
    workspaceId: t.workspaceId, entityType: 'task', entityId: n.id, caseId: t.caseId, action: 'create',
    origin: 'system', after: { title: t.title, dueAt: nextDue }, reason: `Wiederholung von Aufgabe ${t.id}`,
  });
  return omitSearch(n);
}
