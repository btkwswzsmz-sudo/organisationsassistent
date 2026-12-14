import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { atLeast, requireRole, type Role } from '../access.js';
import { forbidden, HttpError, notFound } from '../errors.js';
import { recordChange } from '../history.js';
import { idParams, uuid } from './util.js';

const createBody = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['privat', 'geschaeftlich', 'gemeinsam']),
});
const memberBody = z.object({
  email: z.string().email(),
  role: z.enum(['reader', 'editor', 'admin', 'owner']),
});
const roleBody = z.object({ role: z.enum(['reader', 'editor', 'admin', 'owner']) });

export async function workspaceRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/workspaces', async (req) => {
    return sql`
      SELECT w.id, w.name, w.kind, m.role,
        (SELECT count(*)::int FROM memberships m2 WHERE m2.workspace_id = w.id) AS member_count
      FROM workspaces w JOIN memberships m ON m.workspace_id = w.id
      WHERE m.user_id = ${req.user.id} AND w.archived_at IS NULL
      ORDER BY CASE w.kind WHEN 'privat' THEN 1 WHEN 'geschaeftlich' THEN 2 ELSE 3 END, w.name`;
  });

  app.post('/api/workspaces', async (req, reply) => {
    const body = createBody.parse(req.body);
    const ws = await sql.begin(async (tx) => {
      const [w] = await tx`INSERT INTO workspaces (name, kind, created_by)
                           VALUES (${body.name}, ${body.kind}, ${req.user.id}) RETURNING id, name, kind`;
      await tx`INSERT INTO memberships (workspace_id, user_id, role) VALUES (${w.id}, ${req.user.id}, 'owner')`;
      await recordChange(tx as never, {
        workspaceId: w.id, entityType: 'workspace', entityId: w.id, action: 'create', userId: req.user.id, after: body,
      });
      return w;
    });
    return reply.status(201).send({ ...ws, role: 'owner' });
  });

  app.get('/api/workspaces/:id/members', async (req) => {
    const { id } = idParams.parse(req.params);
    await requireRole(sql, req.user.id, id, 'reader');
    return sql`SELECT u.id, u.display_name, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id
               WHERE m.workspace_id = ${id} ORDER BY u.display_name`;
  });

  app.post('/api/workspaces/:id/members', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = memberBody.parse(req.body);
    const myRole = await requireRole(sql, req.user.id, id, 'admin');
    if (!atLeast(myRole, body.role) || (body.role === 'owner' && myRole !== 'owner')) {
      throw forbidden('Du kannst keine höhere Rolle vergeben als deine eigene');
    }
    const [ws] = await sql<{ kind: string }[]>`SELECT kind FROM workspaces WHERE id = ${id}`;
    if (ws.kind === 'privat') {
      throw new HttpError(422, 'private_workspace', 'Private Arbeitsbereiche können nicht geteilt werden');
    }
    const [user] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${body.email}`;
    // Einladungen per E-Mail an noch nicht registrierte Personen folgen in einer späteren Etappe.
    if (!user) throw notFound('Benutzer mit dieser E-Mail');
    await sql.begin(async (tx) => {
      await tx`INSERT INTO memberships (workspace_id, user_id, role) VALUES (${id}, ${user.id}, ${body.role})`;
      await recordChange(tx as never, {
        workspaceId: id, entityType: 'membership', entityId: user.id, action: 'add_member', userId: req.user.id,
        after: { userId: user.id, role: body.role },
      });
    });
    return reply.status(201).send({ id: user.id, role: body.role });
  });

  app.patch('/api/workspaces/:id/members/:userId', async (req) => {
    const { id, userId } = z.object({ id: uuid, userId: uuid }).parse(req.params);
    const { role } = roleBody.parse(req.body);
    const myRole = await requireRole(sql, req.user.id, id, 'admin');
    const [target] = await sql<{ role: Role }[]>`SELECT role FROM memberships WHERE workspace_id = ${id} AND user_id = ${userId}`;
    if (!target) throw notFound('Mitglied');
    if (!atLeast(myRole, target.role) || !atLeast(myRole, role)) throw forbidden();
    await assertOwnerRemains(id, userId, role);
    await sql.begin(async (tx) => {
      await tx`UPDATE memberships SET role = ${role} WHERE workspace_id = ${id} AND user_id = ${userId}`;
      await recordChange(tx as never, {
        workspaceId: id, entityType: 'membership', entityId: userId, action: 'change_role', userId: req.user.id,
        before: { role: target.role }, after: { role },
      });
    });
    return { id: userId, role };
  });

  app.delete('/api/workspaces/:id/members/:userId', async (req) => {
    const { id, userId } = z.object({ id: uuid, userId: uuid }).parse(req.params);
    const myRole = await requireRole(sql, req.user.id, id, userId === req.user.id ? 'reader' : 'admin');
    const [target] = await sql<{ role: Role }[]>`SELECT role FROM memberships WHERE workspace_id = ${id} AND user_id = ${userId}`;
    if (!target) throw notFound('Mitglied');
    if (userId !== req.user.id && !atLeast(myRole, target.role)) throw forbidden();
    await assertOwnerRemains(id, userId, null);
    await sql.begin(async (tx) => {
      await tx`DELETE FROM memberships WHERE workspace_id = ${id} AND user_id = ${userId}`;
      const unassigned = await tx<{ id: string; caseId: string | null; title: string }[]>`
        UPDATE tasks SET assignee_user_id = NULL, version = version + 1, updated_at = now()
        WHERE workspace_id = ${id} AND assignee_user_id = ${userId} RETURNING id, case_id, title`;
      for (const t of unassigned) {
        await recordChange(tx as never, {
          workspaceId: id, entityType: 'task', entityId: t.id, caseId: t.caseId, action: 'update', origin: 'system',
          userId: req.user.id, before: { assigneeUserId: userId }, after: { assigneeUserId: null },
          reason: 'Zuständigkeit entfernt, weil die Person den Arbeitsbereich verlassen hat',
        });
      }
      await recordChange(tx as never, {
        workspaceId: id, entityType: 'membership', entityId: userId, action: 'remove_member', userId: req.user.id,
        before: { role: target.role },
      });
    });
    return { ok: true };
  });

  async function assertOwnerRemains(workspaceId: string, userId: string, newRole: Role | null) {
    if (newRole === 'owner') return;
    const owners = await sql<{ userId: string }[]>`
      SELECT user_id FROM memberships WHERE workspace_id = ${workspaceId} AND role = 'owner'`;
    if (owners.length === 1 && owners[0].userId === userId) {
      throw new HttpError(422, 'last_owner', 'Ein Arbeitsbereich braucht mindestens einen Eigentümer');
    }
  }
}
