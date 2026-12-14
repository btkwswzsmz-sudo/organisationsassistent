import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createSession, deleteSession, hashPassword, SESSION_COOKIE, verifyPassword } from '../auth.js';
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
      SELECT id, email, display_name, password_hash FROM users WHERE email = ${body.email}`;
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

  app.get('/api/auth/me', async (req) => req.user);
}
