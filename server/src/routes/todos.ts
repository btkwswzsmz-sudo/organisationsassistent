import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, memberWorkspaceIds } from '../access.js';
import { HttpError } from '../errors.js';
import { recordChange } from '../history.js';
import { idParams, uuid } from './util.js';

/**
 * To-do-Liste (Startseite): Jeder Vorgang erscheint als eine Zeile mit Überschrift und Wiedervorlage.
 * Die Reihenfolge legt der Benutzer per Ziehen fest (sort_key, gilt über alle Arbeitsbereiche).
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
      SELECT c.id, c.workspace_id, w.name AS workspace_name, c.title, c.status, c.priority, c.sort_key,
        c.follow_up_at, c.follow_up_kind, c.follow_up_note, c.updated_at, c.closed_at, c.version,
        (SELECT min(t.due_at) FROM tasks t WHERE t.case_id = c.id AND t.is_hard_deadline
           AND t.status NOT IN ('erledigt', 'nicht_erforderlich')) AS next_deadline_at,
        (SELECT count(*)::int FROM notes n WHERE n.case_id = c.id) AS entry_count,
        (SELECT count(*)::int FROM documents d WHERE d.case_id = c.id) AS attachment_count
      FROM cases c JOIN workspaces w ON w.id = c.workspace_id
      WHERE c.workspace_id = ANY(${ws}::uuid[])
        AND ${open ? sql`c.status IN ('aktiv', 'ruhend')` : sql`c.status IN ('abgeschlossen', 'archiviert')`}
      ORDER BY ${open ? sql`c.sort_key NULLS LAST, c.created_at` : sql`c.closed_at DESC NULLS LAST`}
      LIMIT 1000`;
    return items;
  });

  // Verschieben: neue Position zwischen zwei Nachbarn (afterId = Eintrag darüber, null = ganz oben)
  app.post('/api/todos/:id/move', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ afterId: uuid.nullable() }).parse(req.body);
    const c = await loadScoped<{ workspaceId: string; sortKey: number | null; title: string }>(sql, 'cases', id, req.user.id, 'editor');
    if (body.afterId === id) throw new HttpError(422, 'invalid_move', 'Ungültige Position');
    const ws = await memberWorkspaceIds(sql, req.user.id);
    return sql.begin(async (tx) => {
      // sichtbare offene Liste (ohne das verschobene To-do) in aktueller Reihenfolge
      const list = await tx<{ id: string; sortKey: number }[]>`
        SELECT id, sort_key FROM cases
        WHERE workspace_id = ANY(${ws}::uuid[]) AND status IN ('aktiv', 'ruhend') AND id <> ${id}
        ORDER BY sort_key NULLS LAST, created_at`;
      let idx = 0;
      if (body.afterId) {
        idx = list.findIndex((r) => r.id === body.afterId) + 1;
        if (idx === 0) throw new HttpError(422, 'invalid_move', 'Der Nachbar-Eintrag wurde nicht gefunden');
      }
      const prev = idx > 0 ? list[idx - 1].sortKey : null;
      const next = idx < list.length ? list[idx].sortKey : null;
      let key: number;
      if (prev == null && next == null) key = 0;
      else if (prev == null) key = (next as number) - 1024;
      else if (next == null) key = prev + 1024;
      else key = (prev + next) / 2;
      if (prev != null && next != null && !(key > prev && key < next)) {
        // Abstand aufgebraucht: Liste neu durchnummerieren
        const order = [...list.slice(0, idx).map((r) => r.id), id, ...list.slice(idx).map((r) => r.id)];
        for (let i = 0; i < order.length; i++) await tx`UPDATE cases SET sort_key = ${(i + 1) * 1024} WHERE id = ${order[i]}`;
        key = (idx + 1) * 1024;
      } else {
        await tx`UPDATE cases SET sort_key = ${key} WHERE id = ${id}`;
      }
      await recordChange(tx as never, {
        workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id, action: 'reorder',
        userId: req.user.id, before: { position: c.sortKey }, after: { position: key, nach: body.afterId },
      });
      return { id, sortKey: key };
    });
  });
}
