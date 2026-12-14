import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, memberWorkspaceIds, requireRole } from '../access.js';
import { omitSearch, versionedUpdate } from '../crud.js';
import { diff, recordChange } from '../history.js';
import { idParams, uuid } from './util.js';

const fields = {
  name: z.string().trim().min(1).max(200),
  organisation: z.string().trim().max(200),
  role: z.string().trim().max(200),
  email: z.union([z.string().email().max(200), z.literal('')]),
  phone: z.string().trim().max(50),
  notes: z.string().max(20000),
};
const createBody = z.object({
  workspaceId: uuid,
  name: fields.name,
  organisation: fields.organisation.default(''),
  role: fields.role.default(''),
  email: fields.email.default(''),
  phone: fields.phone.default(''),
  notes: fields.notes.default(''),
});
const patchBody = z.object({ version: z.number().int() }).extend(
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof typeof fields]: z.ZodOptional<(typeof fields)[K]>;
  },
);

type ContactRow = { id: string; workspaceId: string; name: string; version: number };

export async function contactRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/contacts', async (req) => {
    const q = z.object({ workspaceId: uuid.optional() }).parse(req.query);
    const ws = await memberWorkspaceIds(sql, req.user.id, q.workspaceId);
    return sql`
      SELECT k.id, k.workspace_id, w.name AS workspace_name, k.name, k.organisation, k.role, k.email, k.phone,
        (SELECT count(*)::int FROM case_contacts cc WHERE cc.contact_id = k.id) AS case_count,
        (SELECT count(*)::int FROM tasks t WHERE t.contact_id = k.id AND t.type = 'rueckfrage'
           AND t.status NOT IN ('erledigt', 'nicht_erforderlich')) AS open_followups
      FROM contacts k JOIN workspaces w ON w.id = k.workspace_id
      WHERE k.workspace_id = ANY(${ws}::uuid[])
      ORDER BY k.name LIMIT 1000`;
  });

  app.post('/api/contacts', async (req, reply) => {
    const body = createBody.parse(req.body);
    await requireRole(sql, req.user.id, body.workspaceId, 'editor');
    const row = await sql.begin(async (tx) => {
      const [k] = await tx`
        INSERT INTO contacts (workspace_id, name, organisation, role, email, phone, notes)
        VALUES (${body.workspaceId}, ${body.name}, ${body.organisation}, ${body.role}, ${body.email}, ${body.phone}, ${body.notes})
        RETURNING *`;
      await recordChange(tx as never, {
        workspaceId: body.workspaceId, entityType: 'contact', entityId: k.id, action: 'create', userId: req.user.id, after: k,
      });
      return omitSearch(k);
    });
    return reply.status(201).send(row);
  });

  // Ansprechpartner mit Vorgängen, offenen Rückfragen und Rücksprachen
  app.get('/api/contacts/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const k = await loadScoped<ContactRow>(sql, 'contacts', id, req.user.id, 'reader');
    const [cases, tasks] = await Promise.all([
      sql`SELECT c.id, c.title, c.status, cc.role FROM case_contacts cc JOIN cases c ON c.id = cc.case_id
          WHERE cc.contact_id = ${id} ORDER BY c.updated_at DESC`,
      sql`SELECT t.id, t.title, t.type, t.status, t.due_at, t.completed_at, t.result_note, t.case_id, c.title AS case_title
          FROM tasks t LEFT JOIN cases c ON c.id = t.case_id
          WHERE t.contact_id = ${id} ORDER BY (t.status IN ('erledigt', 'nicht_erforderlich')), t.due_at NULLS LAST LIMIT 200`,
    ]);
    const { _role, ...rest } = k;
    return { ...omitSearch(rest), accessRole: _role, cases, tasks };
  });

  app.patch('/api/contacts/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { version, ...f } = patchBody.parse(req.body);
    const k = await loadScoped<ContactRow>(sql, 'contacts', id, req.user.id, 'editor');
    return sql.begin(async (tx) => {
      const updated = await versionedUpdate<Record<string, unknown>>(tx as never, 'contacts', id, version, f);
      const d = diff(k as never, updated);
      if (d.changed) {
        await recordChange(tx as never, {
          workspaceId: k.workspaceId, entityType: 'contact', entityId: id, action: 'update', userId: req.user.id,
          before: d.before, after: d.after,
        });
      }
      return updated;
    });
  });
}
