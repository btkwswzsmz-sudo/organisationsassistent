import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { memberWorkspaceIds, requireRole } from '../access.js';
import { omitSearch, versionedUpdate } from '../crud.js';
import type { Sql } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { recordChange } from '../history.js';
import { buildPlan, fmtDay, lastScheduledPlanning, projectPlan } from '../planner.js';
import { getSettings } from './settings.js';
import { idParams, uuid } from './util.js';

const DONE = ['erledigt', 'nicht_erforderlich'];
const OWN_KINDS = ['entscheidung', 'offen', 'naechster_schritt'] as const;

type SessionRow = {
  id: string; userId: string; workspaceId: string | null; status: string; baseline: any; rangeStart: Date;
  rangeEnd: Date; summary: string; notes: string; version: number; createdAt: Date; completedAt: Date | null; channel: string;
};
type ItemRow = {
  id: string; sessionId: string; workspaceId: string | null; kind: string; taskId: string | null; caseId: string | null;
  title: string; reason: string; previous: any; proposed: any; status: string; result: string; needsReview: boolean;
  createdTaskId: string | null; origin: string; position: number;
};

async function loadSession(sql: Sql, id: string, userId: string) {
  const [s] = await sql<SessionRow[]>`SELECT * FROM planning_sessions WHERE id = ${id} AND user_id = ${userId}`;
  if (!s) throw notFound('Planung');
  return s;
}

async function sessionDetail(sql: Sql, s: SessionRow) {
  const items = await sql<ItemRow[]>`
    SELECT i.*, w.name AS workspace_name, c.title AS case_title
    FROM planning_items i LEFT JOIN workspaces w ON w.id = i.workspace_id LEFT JOIN cases c ON c.id = i.case_id
    WHERE i.session_id = ${s.id} ORDER BY i.position, i.created_at`;
  return { ...s, items, proposedPlan: projectPlan(s.baseline, items) };
}

/** Automatische, nüchterne Zusammenfassung für das Protokoll (erfindet nichts). */
function summarize(items: ItemRow[]) {
  const count = (st: string) => items.filter((i) => i.status === st).length;
  const parts = [`${items.filter((i) => !OWN_KINDS.includes(i.kind as never) && i.kind !== 'hinweis').length} Vorschläge geprüft`];
  const add = (n: number, label: string) => { if (n) parts.push(`${n} ${label}`); };
  add(count('ausgefuehrt'), 'umgesetzt');
  add(count('abgelehnt'), 'abgelehnt');
  add(count('zurueckgestellt'), 'zurückgestellt');
  add(count('fehlgeschlagen'), 'fehlgeschlagen');
  add(items.filter((i) => i.status === 'vorgeschlagen').length, 'unentschieden');
  add(items.filter((i) => i.kind === 'hinweis').length, 'Hinweise');
  return parts.join(', ') + '.';
}

/** Führt einen bestätigten Punkt aus. Wirft HttpError mit verständlicher Meldung bei Problemen. */
async function executeItem(tx: Sql, it: ItemRow, userId: string, sessionDate: string) {
  const reason = `14-Tage-Planung vom ${sessionDate}: ${it.reason}`;
  if (it.proposed?.field && it.taskId) {
    const [t] = await tx<Array<Record<string, any>>>`SELECT * FROM tasks WHERE id = ${it.taskId} FOR UPDATE`;
    if (!t) throw new HttpError(404, 'gone', 'Die Aufgabe existiert nicht mehr');
    await requireRole(tx, userId, t.workspaceId, 'editor');
    if (t.version !== it.previous?.version) throw new HttpError(409, 'stale', 'Die Aufgabe wurde inzwischen geändert – Vorschlag nicht mehr aktuell');
    if (DONE.includes(t.status)) throw new HttpError(422, 'done', 'Die Aufgabe ist bereits abgeschlossen');
    const value = new Date(it.proposed.value);
    if (it.proposed.field === 'dueAt') {
      if (t.isHardDeadline) throw new HttpError(422, 'hard_deadline', 'Verbindliche Fristen werden nicht verschoben');
      const shift = t.dueAt ? value.getTime() - t.dueAt.getTime() : 0;
      await versionedUpdate(tx, 'tasks', t.id, t.version, {
        dueAt: value,
        windowEndAt: t.windowEndAt && t.dueAt ? new Date(t.windowEndAt.getTime() + shift) : null,
        status: 'verschoben', postponeCount: t.postponeCount + 1, followUpAt: null,
      });
      await recordChange(tx, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: t.id, caseId: t.caseId, action: 'postpone',
        origin: 'gemeinsam', userId, approverUserId: userId,
        before: { dueAt: t.dueAt, status: t.status }, after: { dueAt: value, status: 'verschoben' }, reason,
      });
    } else {
      await versionedUpdate(tx, 'tasks', t.id, t.version, { followUpAt: value });
      await recordChange(tx, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: t.id, caseId: t.caseId, action: 'progress',
        origin: 'gemeinsam', userId, approverUserId: userId,
        before: { followUpAt: t.followUpAt }, after: { followUpAt: value }, reason,
      });
    }
    return null;
  }
  if (it.proposed?.newTask) {
    const n = it.proposed.newTask;
    await requireRole(tx, userId, n.workspaceId, 'editor');
    if (n.caseId) {
      const [c] = await tx`SELECT 1 FROM cases WHERE id = ${n.caseId} AND workspace_id = ${n.workspaceId}`;
      if (!c) throw new HttpError(404, 'gone', 'Der Vorgang existiert nicht mehr');
    }
    const [t] = await tx<Array<Record<string, any>>>`
      INSERT INTO tasks (workspace_id, case_id, title, description, type, priority, due_at, created_by)
      VALUES (${n.workspaceId}, ${n.caseId ?? null}, ${n.title}, ${n.description ?? ''}, ${n.type}, ${n.priority},
              ${new Date(n.dueAt)}, ${userId})
      RETURNING *`;
    await recordChange(tx, {
      workspaceId: n.workspaceId, entityType: 'task', entityId: t.id, caseId: n.caseId ?? null, action: 'create',
      origin: 'gemeinsam', userId, approverUserId: userId, after: omitSearch(t), reason,
    });
    return t.id as string;
  }
  throw new HttpError(422, 'not_executable', 'Dieser Punkt ist ein Hinweis und wird nicht ausgeführt');
}

export async function planningRoutes(app: FastifyInstance) {
  const { sql } = app;

  // Ist die regelmäßige Planung fällig? (konfigurierbarer Wochentag + Uhrzeit)
  app.get('/api/planning/due', async (req) => {
    const s = await getSettings(sql, req.user.id);
    const now = new Date();
    const last = lastScheduledPlanning(now, req.user.timeZone, s.planningWeekday, s.planningTime);
    const [latest] = await sql<{ createdAt: Date; id: string; status: string }[]>`
      SELECT id, created_at, status FROM planning_sessions WHERE user_id = ${req.user.id} ORDER BY created_at DESC LIMIT 1`;
    const [open] = await sql<{ id: string }[]>`
      SELECT id FROM planning_sessions WHERE user_id = ${req.user.id} AND status = 'offen' ORDER BY created_at DESC LIMIT 1`;
    return {
      due: !latest || latest.createdAt < last,
      scheduledAt: last.toISOString(),
      openSessionId: open?.id ?? null,
      lastSessionAt: latest?.createdAt ?? null,
    };
  });

  app.get('/api/planning/sessions', async (req) => {
    return sql`
      SELECT s.id, s.status, s.range_start, s.range_end, s.summary, s.created_at, s.completed_at, s.workspace_id, s.channel,
        (SELECT count(*)::int FROM planning_items i WHERE i.session_id = s.id) AS item_count
      FROM planning_sessions s WHERE s.user_id = ${req.user.id} ORDER BY s.created_at DESC LIMIT 100`;
  });

  app.post('/api/planning/sessions', async (req, reply) => {
    const body = z.object({ workspaceId: uuid.nullable().optional(), channel: z.enum(['oberflaeche', 'text', 'audio']).default('oberflaeche') })
      .parse(req.body ?? {});
    const ws = await memberWorkspaceIds(sql, req.user.id, body.workspaceId ?? undefined);
    const settings = await getSettings(sql, req.user.id);
    const plan = await buildPlan(sql, req.user.id, ws, req.user.timeZone, new Date(), settings);
    const session = await sql.begin(async (tx) => {
      const [s] = await tx<SessionRow[]>`
        INSERT INTO planning_sessions (user_id, workspace_id, channel, range_start, range_end, baseline)
        VALUES (${req.user.id}, ${body.workspaceId ?? null}, ${body.channel}, ${plan.rangeStart}, ${plan.rangeEnd},
                ${tx.json(plan.baseline as never)})
        RETURNING *`;
      let pos = 0;
      for (const p of plan.proposals) {
        await tx`
          INSERT INTO planning_items (session_id, workspace_id, position, kind, task_id, case_id, title, reason,
            previous, proposed, needs_review, status)
          VALUES (${s.id}, ${p.workspaceId}, ${pos++}, ${p.kind}, ${p.taskId ?? null}, ${p.caseId ?? null}, ${p.title},
            ${p.reason}, ${p.previous ? tx.json(p.previous as never) : null}, ${p.proposed ? tx.json(p.proposed as never) : null},
            ${p.needsReview ?? false}, ${p.kind === 'hinweis' ? 'notiert' : 'vorgeschlagen'})`;
      }
      return s;
    });
    reply.code(201);
    return sessionDetail(sql, session);
  });

  app.get('/api/planning/sessions/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    return sessionDetail(sql, await loadSession(sql, id, req.user.id));
  });

  app.patch('/api/planning/sessions/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ notes: z.string().max(20000).optional(), summary: z.string().max(5000).optional(), version: z.number().int() })
      .parse(req.body);
    await loadSession(sql, id, req.user.id);
    const rows = await sql<SessionRow[]>`
      UPDATE planning_sessions SET notes = coalesce(${body.notes ?? null}, notes), summary = coalesce(${body.summary ?? null}, summary),
        version = version + 1, updated_at = now()
      WHERE id = ${id} AND version = ${body.version} RETURNING *`;
    if (!rows.length) throw new HttpError(409, 'version_conflict', 'Die Planung wurde inzwischen geändert. Bitte neu laden.');
    return sessionDetail(sql, rows[0]);
  });

  // Eigener Eintrag im Protokoll: Entscheidung, offene Frage, nächster Schritt
  app.post('/api/planning/sessions/:id/items', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ kind: z.enum(OWN_KINDS), title: z.string().trim().min(1).max(500), reason: z.string().max(5000).default('') })
      .parse(req.body);
    const s = await loadSession(sql, id, req.user.id);
    if (s.status !== 'offen') throw new HttpError(422, 'closed', 'Die Planung ist bereits abgeschlossen');
    const [it] = await sql<ItemRow[]>`
      INSERT INTO planning_items (session_id, position, kind, origin, title, reason, status)
      VALUES (${id}, 10000, ${body.kind}, 'benutzer', ${body.title}, ${body.reason}, 'notiert') RETURNING *`;
    reply.code(201);
    return it;
  });

  // Entscheidung zu einem Vorschlag (optional mit angepasstem Datum)
  app.patch('/api/planning/items/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({
      status: z.enum(['vorgeschlagen', 'bestaetigt', 'abgelehnt', 'zurueckgestellt']),
      value: z.string().datetime({ offset: true }).optional(),
    }).parse(req.body);
    const [it] = await sql<(ItemRow & { userId: string; sessionStatus: string })[]>`
      SELECT i.*, s.user_id, s.status AS session_status FROM planning_items i JOIN planning_sessions s ON s.id = i.session_id
      WHERE i.id = ${id}`;
    if (!it || it.userId !== req.user.id) throw notFound('Planungspunkt');
    if (it.sessionStatus !== 'offen') throw new HttpError(422, 'closed', 'Die Planung ist bereits abgeschlossen');
    if (['ausgefuehrt', 'notiert'].includes(it.status)) throw new HttpError(422, 'final', 'Dieser Punkt kann nicht mehr geändert werden');
    let proposed = it.proposed;
    if (body.value && proposed) {
      proposed = proposed.field ? { ...proposed, value: body.value } : { ...proposed, newTask: { ...proposed.newTask, dueAt: body.value } };
      proposed.adjustedByUser = true;
    }
    const [row] = await sql<ItemRow[]>`
      UPDATE planning_items SET status = ${body.status}, proposed = ${proposed ? sql.json(proposed) : null},
        decided_at = now(), result = '' WHERE id = ${id} RETURNING *`;
    return row;
  });

  // Freigegebene (bestätigte) Punkte ausführen – jeder Punkt einzeln, Fehler werden protokolliert
  app.post('/api/planning/sessions/:id/execute', async (req) => {
    const { id } = idParams.parse(req.params);
    const s = await loadSession(sql, id, req.user.id);
    if (s.status !== 'offen') throw new HttpError(422, 'closed', 'Die Planung ist bereits abgeschlossen');
    const items = await sql<ItemRow[]>`SELECT * FROM planning_items WHERE session_id = ${id} AND status = 'bestaetigt' ORDER BY position`;
    const sessionDate = fmtDay(s.createdAt, req.user.timeZone);
    let ok = 0, failed = 0;
    for (const it of items) {
      try {
        const createdTaskId = await sql.begin((tx) => executeItem(tx as never, it, req.user.id, sessionDate));
        await sql`UPDATE planning_items SET status = 'ausgefuehrt', executed_at = now(), created_task_id = ${createdTaskId},
                  result = 'Umgesetzt' WHERE id = ${it.id}`;
        ok++;
      } catch (e) {
        const msg = e instanceof HttpError ? e.message : 'Unerwarteter Fehler';
        if (!(e instanceof HttpError)) req.log.error(e);
        await sql`UPDATE planning_items SET status = 'fehlgeschlagen', result = ${msg} WHERE id = ${it.id}`;
        failed++;
      }
    }
    return { executed: ok, failed, session: await sessionDetail(sql, s) };
  });

  app.post('/api/planning/sessions/:id/complete', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ cancel: z.boolean().default(false) }).parse(req.body ?? {});
    const s = await loadSession(sql, id, req.user.id);
    if (s.status !== 'offen') throw new HttpError(422, 'closed', 'Die Planung ist bereits abgeschlossen');
    const items = await sql<ItemRow[]>`SELECT * FROM planning_items WHERE session_id = ${id}`;
    const pending = items.filter((i) => i.status === 'bestaetigt').length;
    if (pending && !body.cancel) {
      throw new HttpError(422, 'pending', `${pending} bestätigte Punkte sind noch nicht ausgeführt. Bitte zuerst „Freigegebene umsetzen“.`);
    }
    const summary = s.summary || summarize(items);
    const [row] = await sql<SessionRow[]>`
      UPDATE planning_sessions SET status = ${body.cancel ? 'abgebrochen' : 'abgeschlossen'}, completed_at = now(),
        summary = ${summary}, version = version + 1, updated_at = now()
      WHERE id = ${id} RETURNING *`;
    return sessionDetail(sql, row);
  });
}
