import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, memberWorkspaceIds, requireRole } from '../access.js';
import { omitSearch, versionedUpdate } from '../crud.js';
import { HttpError } from '../errors.js';
import { diff, recordChange } from '../history.js';
import { idParams, nullableDate, priority, uuid } from './util.js';
import { lastNoteSql } from './tasks.js';
import { DOC_COLUMNS } from './documents.js';

type CaseRow = {
  id: string; workspaceId: string; title: string; status: string; version: number; closedAt: Date | null;
  responsibleUserId: string | null;
};

const caseStatus = z.enum(['aktiv', 'ruhend', 'abgeschlossen', 'archiviert']);
const caseFields = {
  title: z.string().trim().min(1).max(300),
  description: z.string().max(20000),
  category: z.string().trim().max(100),
  tags: z.array(z.string().trim().min(1).max(50)).max(30),
  priority,
  responsibleUserId: uuid.nullable(),
  followUpAt: nullableDate,
  followUpKind: z.enum(['rueckfrage', 'email', 'abarbeiten', 'frei']).nullable(),
  followUpNote: z.string().trim().max(500),
};
const createBody = z.object({
  workspaceId: uuid,
  ...caseFields,
  description: caseFields.description.default(''),
  category: caseFields.category.default(''),
  tags: caseFields.tags.default([]),
  priority: priority.default('normal'),
  responsibleUserId: uuid.nullable().optional(),
  followUpAt: nullableDate.optional(),
  followUpKind: caseFields.followUpKind.optional(),
  followUpNote: caseFields.followUpNote.default(''),
});
const patchBody = z.object({ version: z.number().int() }).extend(
  Object.fromEntries(Object.entries(caseFields).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof typeof caseFields]: z.ZodOptional<(typeof caseFields)[K]>;
  },
);
const listQuery = z.object({
  workspaceId: uuid.optional(),
  status: z.enum(['offen', 'aktiv', 'ruhend', 'abgeschlossen', 'archiviert', 'alle']).default('offen'),
});

export async function assertAssignable(sql: FastifyInstance['sql'], workspaceId: string, userId: string | null | undefined) {
  if (!userId) return;
  const [m] = await sql<{ role: string }[]>`SELECT role FROM memberships WHERE workspace_id = ${workspaceId} AND user_id = ${userId}`;
  if (!m || m.role === 'reader') {
    throw new HttpError(422, 'not_assignable', 'Verantwortliche müssen Bearbeiter in diesem Arbeitsbereich sein');
  }
}

export async function caseRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/cases', async (req) => {
    const q = listQuery.parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    const statusFilter =
      q.status === 'alle' ? sql`` :
      q.status === 'offen' ? sql`AND c.status IN ('aktiv', 'ruhend')` :
      sql`AND c.status = ${q.status}`;
    return sql`
      SELECT c.id, c.workspace_id, w.name AS workspace_name, c.title, c.category, c.tags, c.status, c.priority,
        c.updated_at, c.version,
        (SELECT min(t.due_at) FROM tasks t WHERE t.case_id = c.id
           AND t.status NOT IN ('erledigt', 'nicht_erforderlich')) AS next_due_at,
        (SELECT count(*)::int FROM tasks t WHERE t.case_id = c.id
           AND t.status NOT IN ('erledigt', 'nicht_erforderlich')) AS open_tasks,
        (SELECT min(t.due_at) FROM tasks t WHERE t.case_id = c.id AND t.is_hard_deadline
           AND t.status NOT IN ('erledigt', 'nicht_erforderlich')) AS next_deadline_at
      FROM cases c JOIN workspaces w ON w.id = c.workspace_id
      WHERE c.workspace_id = ANY(${ws}::uuid[]) ${statusFilter}
      ORDER BY CASE c.priority WHEN 'kritisch' THEN 0 WHEN 'hoch' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
        c.updated_at DESC
      LIMIT 500`;
  });

  app.post('/api/cases', async (req, reply) => {
    const body = createBody.parse(req.body);
    await requireRole(sql, req.user.id, body.workspaceId, 'editor');
    await assertAssignable(sql, body.workspaceId, body.responsibleUserId);
    const row = await sql.begin(async (tx) => {
      const [c] = await tx`
        INSERT INTO cases (workspace_id, title, description, category, tags, priority, responsible_user_id, created_by,
                           follow_up_at, follow_up_kind, follow_up_note, sort_key)
        VALUES (${body.workspaceId}, ${body.title}, ${body.description}, ${body.category}, ${body.tags},
                ${body.priority}, ${body.responsibleUserId ?? req.user.id}, ${req.user.id},
                ${body.followUpAt ?? null}, ${body.followUpAt ? (body.followUpKind ?? 'abarbeiten') : (body.followUpKind ?? null)},
                ${body.followUpNote},
                (SELECT coalesce(min(sort_key), 1024) - 1024 FROM cases))
        RETURNING *`;
      await recordChange(tx as never, {
        workspaceId: body.workspaceId, entityType: 'case', entityId: c.id, caseId: c.id, action: 'create',
        userId: req.user.id, after: c,
      });
      return omitSearch(c);
    });
    return reply.status(201).send(row);
  });

  app.get('/api/cases/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'reader');
    const [tasks, contacts, notes, links, workspace, documents] = await Promise.all([
      sql`SELECT t.*, u.display_name AS assignee_name, k.name AS contact_name, ${lastNoteSql(sql)}
          FROM tasks t LEFT JOIN users u ON u.id = t.assignee_user_id LEFT JOIN contacts k ON k.id = t.contact_id
          WHERE t.case_id = ${id}
          ORDER BY (t.status IN ('erledigt', 'nicht_erforderlich')), t.due_at NULLS LAST, t.created_at`,
      sql`SELECT k.id, k.name, k.organisation, k.email, k.phone, cc.role
          FROM case_contacts cc JOIN contacts k ON k.id = cc.contact_id WHERE cc.case_id = ${id} ORDER BY k.name`,
      sql`SELECT n.id, n.kind, n.body, n.created_at, u.display_name AS author, n.task_id, t.title AS task_title
          FROM notes n JOIN users u ON u.id = n.created_by LEFT JOIN tasks t ON t.id = n.task_id
          WHERE n.case_id = ${id} ORDER BY n.created_at DESC`,
      sql`SELECT c2.id, c2.title, c2.status FROM case_links l
          JOIN cases c2 ON c2.id = CASE WHEN l.case_id = ${id} THEN l.linked_case_id ELSE l.case_id END
          WHERE l.case_id = ${id} OR l.linked_case_id = ${id}`,
      sql`SELECT id, name, kind FROM workspaces WHERE id = ${c.workspaceId}`,
      sql`SELECT ${DOC_COLUMNS(sql)} FROM documents d JOIN users u ON u.id = d.uploaded_by
          WHERE d.case_id = ${id} ORDER BY d.created_at DESC`,
    ]);
    const { _role, ...rest } = c;
    return {
      ...omitSearch(rest),
      role: _role,
      workspace: workspace[0],
      tasks: tasks.map(omitSearch),
      contacts,
      notes,
      links,
      documents,
    };
  });

  app.patch('/api/cases/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = patchBody.parse(req.body);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'editor');
    await assertAssignable(sql, c.workspaceId, body.responsibleUserId);
    const { version, ...fields } = body;
    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<Record<string, unknown>>(tx as never, 'cases', id, version, fields);
      const d = diff(omitSearch(c) as never, updated);
      if (d.changed) {
        await recordChange(tx as never, {
          workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id, action: 'update',
          userId: req.user.id, before: d.before, after: d.after,
        });
      }
      return updated;
    });
  });

  // Abschluss, Archivierung, Reaktivierung
  app.post('/api/cases/:id/status', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ status: caseStatus, version: z.number().int(), reason: z.string().max(2000).default('') })
      .parse(req.body);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'editor');
    const closing = body.status === 'abgeschlossen' || body.status === 'archiviert';
    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<CaseRow>(tx as never, 'cases', id, body.version, {
        status: body.status,
        closedAt: closing ? (c.closedAt ?? new Date()) : null,
      });
      await recordChange(tx as never, {
        workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id,
        action: closing ? (body.status === 'archiviert' ? 'archive' : 'close') : (c.status === 'aktiv' || c.status === 'ruhend' ? 'status' : 'reactivate'),
        userId: req.user.id, before: { status: c.status }, after: { status: body.status }, reason: body.reason,
      });
      return updated;
    });
  });

  app.get('/api/cases/:id/history', async (req) => {
    const { id } = idParams.parse(req.params);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
    await loadScoped(sql, 'cases', id, req.user.id, 'reader');
    return sql`
      SELECT e.id, e.entity_type, e.entity_id, e.action, e.origin, e.executed_at, e.before, e.after, e.reason,
        ui.display_name AS initiator_name, ua.display_name AS approver_name
      FROM change_events e
      LEFT JOIN users ui ON ui.id = e.initiator_user_id
      LEFT JOIN users ua ON ua.id = e.approver_user_id
      WHERE e.case_id = ${id}
      ORDER BY e.executed_at DESC, e.id DESC
      LIMIT ${q.limit}`;
  });

  app.post('/api/cases/:id/notes', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ body: z.string().trim().min(1).max(20000), kind: z.enum(['notiz', 'gespraech']).default('notiz') })
      .parse(req.body);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'editor');
    const note = await sql.begin(async (tx) => {
      const [n] = await tx`INSERT INTO notes (workspace_id, case_id, kind, body, created_by)
                           VALUES (${c.workspaceId}, ${id}, ${body.kind}, ${body.body}, ${req.user.id})
                           RETURNING id, kind, body, created_at`;
      await tx`UPDATE cases SET updated_at = now() WHERE id = ${id}`;
      await recordChange(tx as never, {
        workspaceId: c.workspaceId, entityType: 'note', entityId: n.id, caseId: id, action: 'create',
        userId: req.user.id, after: { kind: body.kind, body: body.body },
      });
      return n;
    });
    return reply.status(201).send(note);
  });

  app.post('/api/cases/:id/contacts', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ contactId: uuid, role: z.string().max(100).default('') }).parse(req.body);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'editor');
    const k = await loadScoped<{ workspaceId: string; name: string }>(sql, 'contacts', body.contactId, req.user.id, 'reader');
    if (k.workspaceId !== c.workspaceId) {
      throw new HttpError(422, 'cross_workspace', 'Ansprechpartner gehört zu einem anderen Arbeitsbereich');
    }
    await sql.begin(async (tx) => {
      await tx`INSERT INTO case_contacts (case_id, contact_id, role) VALUES (${id}, ${body.contactId}, ${body.role})
               ON CONFLICT (case_id, contact_id) DO UPDATE SET role = EXCLUDED.role`;
      await recordChange(tx as never, {
        workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id, action: 'add_contact',
        userId: req.user.id, after: { contact: k.name, role: body.role },
      });
    });
    return reply.status(201).send({ ok: true });
  });

  app.delete('/api/cases/:id/contacts/:contactId', async (req) => {
    const { id, contactId } = z.object({ id: uuid, contactId: uuid }).parse(req.params);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'editor');
    await sql.begin(async (tx) => {
      const rows = await tx`DELETE FROM case_contacts WHERE case_id = ${id} AND contact_id = ${contactId} RETURNING contact_id`;
      if (rows.length) {
        await recordChange(tx as never, {
          workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id, action: 'remove_contact',
          userId: req.user.id, before: { contactId },
        });
      }
    });
    return { ok: true };
  });

  app.post('/api/cases/:id/links', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ linkedCaseId: uuid }).parse(req.body);
    const c = await loadScoped<CaseRow>(sql, 'cases', id, req.user.id, 'editor');
    const other = await loadScoped<CaseRow>(sql, 'cases', body.linkedCaseId, req.user.id, 'reader');
    if (other.workspaceId !== c.workspaceId) {
      throw new HttpError(422, 'cross_workspace', 'Verknüpfungen sind nur innerhalb eines Arbeitsbereichs möglich');
    }
    if (other.id === c.id) throw new HttpError(422, 'self_link', 'Ein Vorgang kann nicht mit sich selbst verknüpft werden');
    await sql.begin(async (tx) => {
      await tx`INSERT INTO case_links (case_id, linked_case_id) VALUES (${id}, ${other.id}) ON CONFLICT DO NOTHING`;
      for (const [a, b] of [[c, other], [other, c]]) {
        await recordChange(tx as never, {
          workspaceId: c.workspaceId, entityType: 'case', entityId: a.id, caseId: a.id, action: 'link',
          userId: req.user.id, after: { linkedCaseId: b.id, title: b.title },
        });
      }
    });
    return reply.status(201).send({ ok: true });
  });
}
