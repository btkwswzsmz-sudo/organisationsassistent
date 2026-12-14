import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { memberWorkspaceIds } from '../access.js';
import { omitSearch } from '../crud.js';
import { addLocal, startOfLocalDay } from '../time.js';
import { uuid } from './util.js';
import { lastNoteSql } from './tasks.js';

/**
 * Tagescockpit: alles, was heute Aufmerksamkeit braucht – rein regelbasiert, ohne KI.
 */
export async function todayRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/today', async (req) => {
    const q = z.object({ workspaceId: uuid.optional() }).parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    const now = new Date();
    const dayStart = startOfLocalDay(now, req.user.timeZone);
    const dayEnd = addLocal(dayStart, req.user.timeZone, 'day', 1);
    const in14 = addLocal(dayStart, req.user.timeZone, 'day', 15);

    const open = await sql`
      SELECT t.*, c.title AS case_title, k.name AS contact_name, w.name AS workspace_name, u.display_name AS assignee_name,
        ${lastNoteSql(sql)}
      FROM tasks t
      JOIN workspaces w ON w.id = t.workspace_id
      LEFT JOIN cases c ON c.id = t.case_id
      LEFT JOIN contacts k ON k.id = t.contact_id
      LEFT JOIN users u ON u.id = t.assignee_user_id
      WHERE t.workspace_id = ANY(${ws}::uuid[])
        AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
        AND (t.assignee_user_id = ${req.user.id} OR t.assignee_user_id IS NULL)
      ORDER BY coalesce(t.follow_up_at, t.due_at) NULLS LAST,
        CASE t.priority WHEN 'kritisch' THEN 0 WHEN 'hoch' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`;
    const tasks = open.map(omitSearch) as Array<Record<string, any>>;

    // Eigene Wiedervorlage hat Vorrang vor der Fälligkeit (Frist bleibt davon unberührt).
    const eff = (t: Record<string, any>) => (t.followUpAt ?? t.dueAt) as Date | null;
    const windowEnd = (t: Record<string, any>) => (t.followUpAt ?? t.windowEndAt ?? t.dueAt) as Date | null;
    // Aktive Nachfrage: Zeitfenster ist abgelaufen und seither gab es keine Aktualisierung.
    const needsCheckIn = (t: Record<string, any>) =>
      !!windowEnd(t) && windowEnd(t)! < now && t.updatedAt < windowEnd(t)! && (t.status !== 'warten' || !!t.followUpAt);

    const checkIns = tasks.filter(needsCheckIn);
    const checkInIds = new Set(checkIns.map((t) => t.id));
    const overdue = tasks.filter((t) => eff(t) && eff(t)! < dayStart && !checkInIds.has(t.id));
    const todayTasks = tasks.filter((t) => eff(t) && eff(t)! >= dayStart && eff(t)! < dayEnd && !checkInIds.has(t.id));
    const shown = new Set([...checkInIds, ...overdue.map((t) => t.id), ...todayTasks.map((t) => t.id)]);
    const waiting = tasks.filter((t) => !shown.has(t.id) && (t.status === 'warten' || t.type === 'rueckfrage'));
    const deadlines = tasks.filter((t) => t.isHardDeadline && t.dueAt && t.dueAt < in14);

    // Aktive Vorgänge ohne offene Wiedervorlage oder lange nicht aktualisiert
    const staleCases = await sql`
      SELECT c.id, c.title, c.updated_at, w.name AS workspace_name,
        NOT EXISTS (SELECT 1 FROM tasks t WHERE t.case_id = c.id AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
                    AND coalesce(t.follow_up_at, t.due_at) IS NOT NULL) AS missing_followup
      FROM cases c JOIN workspaces w ON w.id = c.workspace_id
      WHERE c.workspace_id = ANY(${ws}::uuid[]) AND c.status = 'aktiv'
        AND (c.updated_at < now() - interval '30 days'
             OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.case_id = c.id AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
                            AND coalesce(t.follow_up_at, t.due_at) IS NOT NULL))
      ORDER BY c.updated_at LIMIT 20`;
    const [{ count: inboxCount }] = await sql<{ count: number }[]>`
      SELECT count(*)::int FROM inbox_items WHERE workspace_id = ANY(${ws}::uuid[]) AND status = 'neu'`;

    return {
      generatedAt: now.toISOString(),
      checkIns,
      overdue,
      today: todayTasks,
      waiting,
      deadlines,
      staleCases,
      inboxCount,
    };
  });
}
