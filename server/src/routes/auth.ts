import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createSession, deleteSession, hashPassword, passwordProblem, SESSION_COOKIE, verifyPassword } from '../auth.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { recordChange } from '../history.js';

const registerBody = z.object({
  email: z.string().email().max(200),
  password: z.string().min(10, 'Passwort muss mindestens 10 Zeichen haben').max(200),
  displayName: z.string().trim().min(1).max(100),
});
const loginBody = z.object({ email: z.string().max(200), password: z.string().max(200) });

// Ein fester Dummy-Hash, damit Anmeldeversuche mit unbekannter E-Mail gleich lange dauern.
const dummyHash = hashPassword('dummy-password-for-timing');

export const setSessionCookie = (reply: import('fastify').FastifyReply, token: string, expires: Date) =>
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    path: '/',
    expires,
  });
const setCookie = setSessionCookie;

export async function authRoutes(app: FastifyInstance, opts: { allowRegistration: boolean; rateLimit: number }) {
  const { sql } = app;
  const limit = { config: { rateLimit: { max: opts.rateLimit, timeWindow: '1 minute' } } };


  app.post('/api/auth/register', limit, async (req, reply) => {
    if (!opts.allowRegistration) throw new HttpError(403, 'registration_closed', 'Registrierung ist deaktiviert');
    const body = registerBody.parse(req.body);
    const weak = passwordProblem(body.password, body.email, body.displayName);
    if (weak) throw new HttpError(422, 'weak_password', weak);
    const passwordHash = await hashPassword(body.password);
    const user = await sql.begin(async (tx) => {
      const [u] = await tx<{ id: string }[]>`
        INSERT INTO users (email, display_name, password_hash)
        VALUES (${body.email}, ${body.displayName}, ${passwordHash}) RETURNING id`;
      await tx`INSERT INTO user_settings (user_id) VALUES (${u.id})`;
      // Jeder Benutzer startet mit getrenntem privatem und geschäftlichem Arbeitsbereich.
      for (const [name, kind] of [['Privat', 'privat'], ['Geschäftlich', 'geschaeftlich']] as const) {
        const [ws] = await tx<{ id: string }[]>`
          INSERT INTO workspaces (name, kind, created_by) VALUES (${name}, ${kind}, ${u.id}) RETURNING id`;
        await tx`INSERT INTO memberships (workspace_id, user_id, role) VALUES (${ws.id}, ${u.id}, 'owner')`;
        await recordChange(tx as never, {
          workspaceId: ws.id, entityType: 'workspace', entityId: ws.id, action: 'create', userId: u.id,
          after: { name, kind }, origin: 'system', reason: 'Standardbereich bei Registrierung',
        });
      }
      return u;
    });
    const { token, expires } = await createSession(sql, user.id, req.headers['user-agent']);
    setCookie(reply, token, expires);
    return reply.status(201).send({ id: user.id, email: body.email, displayName: body.displayName });
  });

  app.post('/api/auth/login', limit, async (req, reply) => {
    const body = loginBody.parse(req.body);
    const [u] = await sql<{ id: string; email: string; displayName: string; passwordHash: string }[]>`
      SELECT id, email, display_name, password_hash FROM users WHERE email = ${body.email} AND deleted_at IS NULL`;
    const ok = u ? await verifyPassword(u.passwordHash, body.password) : (await verifyPassword(await dummyHash, body.password), false);
    if (!u || !ok) throw new HttpError(401, 'invalid_credentials', 'E-Mail oder Passwort falsch');
    const { token, expires } = await createSession(sql, u.id, req.headers['user-agent']);
    setCookie(reply, token, expires);
    return { id: u.id, email: u.email, displayName: u.displayName };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await deleteSession(sql, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const { sessionHash, sessionCreatedAt, ...u } = req.user;
    void sessionHash; void sessionCreatedAt;
    return u;
  });

  // Passwort ändern: altes Passwort nötig; alle anderen Geräte werden abgemeldet.
  app.post('/api/auth/password', limit, async (req) => {
    const body = z.object({ current: z.string().max(200), next: z.string().max(200) }).parse(req.body);
    const [u] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM users WHERE id = ${req.user.id}`;
    if (!(await verifyPassword(u.passwordHash, body.current))) throw new HttpError(403, 'wrong_password', 'Das bisherige Passwort stimmt nicht');
    const weak = passwordProblem(body.next, req.user.email, req.user.displayName);
    if (weak) throw new HttpError(422, 'weak_password', weak);
    await sql`UPDATE users SET password_hash = ${await hashPassword(body.next)} WHERE id = ${req.user.id}`;
    await sql`DELETE FROM sessions WHERE user_id = ${req.user.id} AND token_hash <> ${req.user.sessionHash!}`;
    return { ok: true };
  });

  // Alle anderen Geräte abmelden (z. B. bei verlorenem Handy)
  app.post('/api/auth/logout-others', async (req) => {
    const r = await sql`DELETE FROM sessions WHERE user_id = ${req.user.id} AND token_hash <> ${req.user.sessionHash!}`;
    return { ended: r.count };
  });

  app.get('/api/auth/sessions', async (req) => sql`
    SELECT created_at, expires_at, user_agent, token_hash = ${req.user.sessionHash!} AS current
    FROM sessions WHERE user_id = ${req.user.id} AND expires_at > now() ORDER BY created_at DESC`);
}
