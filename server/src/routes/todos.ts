import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, memberWorkspaceIds } from '../access.js';
import { HttpError } from '../errors.js';
import { recordChange } from '../history.js';
import { idParams, uuid } from './util.js';
import { getSettings } from './settings.js';

/**
 * To-do-Liste (Startseite): Jeder Vorgang erscheint als eine Zeile mit Überschrift und Wiedervorlage.
 * Die Reihenfolge legt jede Person für sich per Ziehen fest (Tabelle case_order, gilt über alle Arbeitsbereiche).
 * Aufgaben ohne eigene Position (neu angelegt) stehen oben, die neueste zuerst.
 */
export async function todoRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/todos', async (req) => {
    const q = z.object({
      workspaceId: uuid.optional(),
      status: z.enum(['offen', 'archiv']).default('offen'),
    }).parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    const open = q.status === 'offen';
    const items = await sql`
      SELECT c.id, c.workspace_id, w.name AS workspace_name, c.title, c.status, c.priority, o.sort_key,
        c.follow_up_at, c.follow_up_kind, c.follow_up_note, c.updated_at, c.closed_at, c.version,
        (SELECT min(t.due_at) FROM tasks t WHERE t.case_id = c.id AND t.is_hard_deadline
           AND t.status NOT IN ('erledigt', 'nicht_erforderlich')) AS next_deadline_at,
        (SELECT count(*)::int FROM notes n WHERE n.case_id = c.id) AS entry_count,
        (SELECT count(*)::int FROM documents d WHERE d.case_id = c.id) AS attachment_count
      FROM cases c JOIN workspaces w ON w.id = c.workspace_id
      LEFT JOIN case_order o ON o.case_id = c.id AND o.user_id = ${req.user.id}
      WHERE c.workspace_id = ANY(${ws}::uuid[])
        AND ${open ? sql`c.status IN ('aktiv', 'ruhend')` : sql`c.status IN ('abgeschlossen', 'archiviert')`}
      ORDER BY ${open ? sql`o.sort_key NULLS FIRST, c.created_at DESC` : sql`c.closed_at DESC NULLS LAST`}
      LIMIT 1000`;
    return items;
  });

  // Verschieben: neue Position zwischen zwei Nachbarn (afterId = Eintrag darüber, null = ganz oben).
  // Die Reihenfolge ist die eigene Ansicht der Person; Aufgaben selbst werden dabei nicht verändert.
  app.post('/api/todos/:id/move', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ afterId: uuid.nullable() }).parse(req.body);
    const c = await loadScoped<{ workspaceId: string }>(sql, 'cases', id, req.user.id, 'reader');
    if (body.afterId === id) throw new HttpError(422, 'invalid_move', 'Ungültige Position');
    const uid = req.user.id;
    const ws = await memberWorkspaceIds(sql, uid);
    return sql.begin(async (tx) => {
      // sichtbare offene Liste (ohne das verschobene To-do) in aktueller Reihenfolge
      const list = await tx<{ id: string; sortKey: number | null }[]>`
        SELECT c.id, o.sort_key FROM cases c
        LEFT JOIN case_order o ON o.case_id = c.id AND o.user_id = ${uid}
        WHERE c.workspace_id = ANY(${ws}::uuid[]) AND c.status IN ('aktiv', 'ruhend') AND c.id <> ${id}
        ORDER BY o.sort_key NULLS FIRST, c.created_at DESC`;
      const [old] = await tx<{ sortKey: number }[]>`SELECT sort_key FROM case_order WHERE user_id = ${uid} AND case_id = ${id}`;
      let idx = 0;
      if (body.afterId) {
        idx = list.findIndex((r) => r.id === body.afterId) + 1;
        if (idx === 0) throw new HttpError(422, 'invalid_move', 'Der Nachbar-Eintrag wurde nicht gefunden');
      }
      const prev = idx > 0 ? list[idx - 1].sortKey : null;
      const next = idx < list.length ? list[idx].sortKey : null;
      const hasGaps = list.some((r) => r.sortKey == null);
      let key: number;
      if (!hasGaps && prev == null && next == null) key = 0;
      else if (!hasGaps && prev == null) key = (next as number) - 1024;
      else if (!hasGaps && next == null) key = (prev as number) + 1024;
      else key = ((prev ?? 0) + (next ?? 0)) / 2;
      const set = (caseId: string, k: number) => tx`
        INSERT INTO case_order (user_id, case_id, sort_key) VALUES (${uid}, ${caseId}, ${k})
        ON CONFLICT (user_id, case_id) DO UPDATE SET sort_key = EXCLUDED.sort_key`;
      if (hasGaps || (prev != null && next != null && !(key > prev && key < next))) {
        // Aufgaben ohne Position dabei oder Abstand aufgebraucht: eigene Liste neu durchnummerieren
        const order = [...list.slice(0, idx).map((r) => r.id), id, ...list.slice(idx).map((r) => r.id)];
        for (let i = 0; i < order.length; i++) await set(order[i], (i + 1) * 1024);
        key = (idx + 1) * 1024;
      } else {
        await set(id, key);
      }
      await recordChange(tx as never, {
        workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id, action: 'reorder',
        userId: uid, before: { position: old?.sortKey ?? null }, after: { position: key, nach: body.afterId },
      });
      return { id, sortKey: key };
    });
  });

  // Überblick: Anzahl offener Aufgaben, Fälliges, Verlauf der letzten Wochen (Überwachung, Etappe 3)
  app.get('/api/todos/overview', async (req) => {
    const q = z.object({ workspaceId: uuid.optional() }).parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    const tz = req.user.timeZone;
    const settings = await getSettings(sql, req.user.id);
    const [k] = await sql<Array<Record<string, number>>>`
      WITH c AS (SELECT * FROM cases WHERE workspace_id = ANY(${ws}::uuid[])),
      o AS (SELECT * FROM c WHERE status IN ('aktiv', 'ruhend'))
      SELECT
        (SELECT count(*)::int FROM o) AS open,
        (SELECT count(*)::int FROM o WHERE follow_up_at < now()) AS overdue,
        (SELECT count(*)::int FROM o WHERE (follow_up_at AT TIME ZONE ${tz})::date = (now() AT TIME ZONE ${tz})::date) AS due_today,
        (SELECT count(*)::int FROM o WHERE follow_up_at IS NULL) AS without_follow_up,
        (SELECT count(*)::int FROM o WHERE updated_at < now() - interval '14 days') AS idle,
        (SELECT count(DISTINCT t.case_id)::int FROM tasks t JOIN o ON o.id = t.case_id
          WHERE t.is_hard_deadline AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
            AND t.due_at < now() + interval '14 days') AS deadline_soon,
        (SELECT count(*)::int FROM c WHERE status IN ('abgeschlossen', 'archiviert')
          AND closed_at >= date_trunc('week', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS done_this_week,
        (SELECT count(*)::int FROM c WHERE status IN ('abgeschlossen', 'archiviert')
          AND closed_at >= (date_trunc('week', now() AT TIME ZONE ${tz}) - interval '7 days') AT TIME ZONE ${tz}
          AND closed_at < date_trunc('week', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS done_last_week`;
    // Wochenverlauf (8 Wochen, Montag bis Sonntag in der Zeitzone der Person)
    const weeks = await sql<Array<{ weekStart: string; created: number; done: number; openAtEnd: number }>>`
      WITH w AS (
        SELECT (date_trunc('week', now() AT TIME ZONE ${tz}) - make_interval(weeks => g)) AS ws
        FROM generate_series(7, 0, -1) g
      )
      SELECT to_char(w.ws, 'YYYY-MM-DD') AS week_start,
        (SELECT count(*)::int FROM cases c WHERE c.workspace_id = ANY(${ws}::uuid[])
          AND c.created_at >= w.ws AT TIME ZONE ${tz} AND c.created_at < (w.ws + interval '7 days') AT TIME ZONE ${tz}) AS created,
        (SELECT count(*)::int FROM cases c WHERE c.workspace_id = ANY(${ws}::uuid[]) AND c.status IN ('abgeschlossen', 'archiviert')
          AND c.closed_at >= w.ws AT TIME ZONE ${tz} AND c.closed_at < (w.ws + interval '7 days') AT TIME ZONE ${tz}) AS done,
        (SELECT count(*)::int FROM cases c WHERE c.workspace_id = ANY(${ws}::uuid[])
          AND c.created_at < least(now(), (w.ws + interval '7 days') AT TIME ZONE ${tz})
          AND (c.status IN ('aktiv', 'ruhend') OR c.closed_at >= least(now(), (w.ws + interval '7 days') AT TIME ZONE ${tz}))) AS open_at_end
      FROM w ORDER BY w.ws`;
    const idleList = await sql`
      SELECT id, title, updated_at FROM cases
      WHERE workspace_id = ANY(${ws}::uuid[]) AND status IN ('aktiv', 'ruhend') AND updated_at < now() - interval '14 days'
      ORDER BY updated_at LIMIT 5`;
    return { ...k, openLimit: settings.openLimit, weeks, idleList };
  });
}
