import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { memberWorkspaceIds } from '../access.js';
import { uuid } from './util.js';

/** Berechtigungsabhängige Volltextsuche: nur in Arbeitsbereichen, in denen der Benutzer Mitglied ist. */
export async function searchRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/search', async (req) => {
    const q = z.object({ q: z.string().trim().min(2).max(200), workspaceId: uuid.optional() }).parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    // websearch_to_tsquery verträgt beliebige Benutzereingaben; Präfixsuche über ILIKE als Ergänzung.
    const like = '%' + q.q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    return sql`
      WITH query AS (SELECT websearch_to_tsquery('german', ${q.q}) AS tsq)
      SELECT * FROM (
        SELECT 'case' AS kind, c.id, c.title, c.id AS case_id, c.workspace_id, c.status::text AS status,
          ts_headline('german', c.description, query.tsq, 'MaxWords=20, MinWords=5') AS snippet,
          ts_rank(c.search, query.tsq) + (CASE WHEN c.title ILIKE ${like} THEN 1 ELSE 0 END) AS rank
        FROM cases c, query WHERE c.workspace_id = ANY(${ws}::uuid[]) AND (c.search @@ query.tsq OR c.title ILIKE ${like})
        UNION ALL
        SELECT 'task', t.id, t.title, t.case_id, t.workspace_id, t.status::text,
          ts_headline('german', t.description, query.tsq, 'MaxWords=20, MinWords=5'),
          ts_rank(t.search, query.tsq) + (CASE WHEN t.title ILIKE ${like} THEN 1 ELSE 0 END)
        FROM tasks t, query WHERE t.workspace_id = ANY(${ws}::uuid[]) AND (t.search @@ query.tsq OR t.title ILIKE ${like})
        UNION ALL
        SELECT 'note', n.id, coalesce(c.title, t.title), n.case_id, n.workspace_id, NULL,
          ts_headline('german', n.body, query.tsq, 'MaxWords=20, MinWords=5'),
          ts_rank(n.search, query.tsq)
        FROM notes n LEFT JOIN cases c ON c.id = n.case_id LEFT JOIN tasks t ON t.id = n.task_id, query
        WHERE n.workspace_id = ANY(${ws}::uuid[]) AND (n.search @@ query.tsq OR n.body ILIKE ${like})
        UNION ALL
        SELECT 'document', d.id, d.name, d.case_id, d.workspace_id, NULL,
          ts_headline('german', left(d.extracted_text, 20000), query.tsq, 'MaxWords=20, MinWords=5'),
          ts_rank(d.search, query.tsq) + (CASE WHEN d.name ILIKE ${like} THEN 1 ELSE 0 END)
        FROM documents d, query WHERE d.workspace_id = ANY(${ws}::uuid[]) AND (d.mail_id IS NULL OR d.case_id IS NOT NULL) AND (d.search @@ query.tsq OR d.name ILIKE ${like})
        UNION ALL
        SELECT 'contact', k.id, k.name, NULL, k.workspace_id, NULL, k.organisation,
          ts_rank(k.search, query.tsq) + (CASE WHEN k.name ILIKE ${like} THEN 1 ELSE 0 END)
        FROM contacts k, query WHERE k.workspace_id = ANY(${ws}::uuid[]) AND (k.search @@ query.tsq OR k.name ILIKE ${like})
        UNION ALL
        SELECT 'inbox', i.id, left(i.body, 80), i.case_id, i.workspace_id, i.status::text,
          ts_headline('german', i.body, query.tsq, 'MaxWords=20, MinWords=5'),
          ts_rank(to_tsvector('german', i.body), query.tsq) + 0.5
        FROM inbox_items i, query WHERE i.workspace_id = ANY(${ws}::uuid[]) AND i.status <> 'verworfen'
          AND (to_tsvector('german', i.body) @@ query.tsq OR i.body ILIKE ${like})
      ) r
      ORDER BY rank DESC LIMIT 50`;
  });
}
