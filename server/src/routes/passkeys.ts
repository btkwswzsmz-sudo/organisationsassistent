import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { createSession, verifyPassword } from '../auth.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { setSessionCookie } from './auth.js';
import { uuid } from './util.js';

/**
 * Anmeldung mit Passkeys (Face ID auf dem iPhone, Touch ID am Mac).
 * Gespeichert wird nur der öffentliche Schlüssel; biometrische Daten verlassen das Gerät nie.
 */
export async function passkeyRoutes(app: FastifyInstance, opts: { rateLimit: number }) {
  const { sql } = app;
  const limit = { config: { rateLimit: { max: opts.rateLimit, timeWindow: '1 minute' } } };
  const origins = (req: FastifyRequest) => [config.appOrigin, `${req.protocol}://${req.headers.host}`];

  async function storeChallenge(challenge: string, purpose: 'register' | 'login', userId: string | null) {
    await sql`DELETE FROM webauthn_challenges WHERE expires_at < now()`;
    const [c] = await sql<{ id: string }[]>`
      INSERT INTO webauthn_challenges (user_id, challenge, purpose, expires_at)
      VALUES (${userId}, ${challenge}, ${purpose}, now() + interval '5 minutes') RETURNING id`;
    return c.id;
  }
  /** Challenge ist nur einmal verwendbar (Schutz gegen Wiederholung). */
  async function takeChallenge(id: string, purpose: string, userId: string | null) {
    const [c] = await sql<{ challenge: string; userId: string | null }[]>`
      DELETE FROM webauthn_challenges WHERE id = ${id} AND purpose = ${purpose} AND expires_at > now()
      RETURNING challenge, user_id`;
    if (!c || (userId && c.userId !== userId)) throw new HttpError(400, 'challenge', 'Anfrage abgelaufen, bitte erneut versuchen');
    return c.challenge;
  }

  app.get('/api/passkeys', async (req) =>
    sql`SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ${req.user.id} ORDER BY created_at`);

  app.post('/api/passkeys/register/options', async (req) => {
    // Neuer Passkey nur mit frischer Anmeldung (15 Min.) oder Passwortbestätigung – schützt bei gestohlener Sitzung.
    const { password } = z.object({ password: z.string().max(200).optional() }).parse(req.body ?? {});
    const fresh = req.user.sessionCreatedAt && Date.now() - new Date(req.user.sessionCreatedAt).getTime() < 15 * 60_000;
    if (!fresh) {
      const [u] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM users WHERE id = ${req.user.id}`;
      if (!password || !(await verifyPassword(u.passwordHash, password))) {
        throw new HttpError(403, 'reauth_required', 'Bitte zur Sicherheit dein Passwort eingeben');
      }
    }
    const existing = await sql<{ id: string; transports: string[] }[]>`SELECT id, transports FROM passkeys WHERE user_id = ${req.user.id}`;
    const options = await generateRegistrationOptions({
      rpName: config.rpName,
      rpID: config.rpId,
      userName: req.user.email,
      userDisplayName: req.user.displayName,
      attestationType: 'none',
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports as never })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const challengeId = await storeChallenge(options.challenge, 'register', req.user.id);
    return { challengeId, options };
  });

  app.post('/api/passkeys/register/verify', async (req, reply) => {
    const body = z.object({ challengeId: uuid, response: z.any(), name: z.string().trim().max(100).default('') }).parse(req.body);
    const expectedChallenge = await takeChallenge(body.challengeId, 'register', req.user.id);
    const result = await verifyRegistrationResponse({
      response: body.response, expectedChallenge, expectedOrigin: origins(req), expectedRPID: config.rpId,
      requireUserVerification: true,
    }).catch(() => null);
    if (!result?.verified || !result.registrationInfo) throw new HttpError(400, 'passkey_invalid', 'Passkey konnte nicht bestätigt werden');
    const cred = result.registrationInfo.credential;
    await sql`INSERT INTO passkeys (id, user_id, public_key, counter, transports, name)
              VALUES (${cred.id}, ${req.user.id}, ${Buffer.from(cred.publicKey)}, ${cred.counter},
                      ${(cred.transports ?? []) as string[]}, ${body.name || 'Passkey'})`;
    return reply.status(201).send({ id: cred.id });
  });

  app.delete('/api/passkeys/:id', async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(1000) }).parse(req.params);
    await sql`DELETE FROM passkeys WHERE id = ${id} AND user_id = ${req.user.id}`;
    return { ok: true };
  });

  app.post('/api/auth/passkey/options', limit, async () => {
    const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: 'required', allowCredentials: [] });
    const challengeId = await storeChallenge(options.challenge, 'login', null);
    return { challengeId, options };
  });

  app.post('/api/auth/passkey/verify', limit, async (req, reply) => {
    const body = z.object({ challengeId: uuid, response: z.object({ id: z.string() }).passthrough() }).parse(req.body);
    const expectedChallenge = await takeChallenge(body.challengeId, 'login', null);
    const [pk] = await sql<{ id: string; userId: string; publicKey: Buffer; counter: string; transports: string[] }[]>`
      SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ${body.response.id}`;
    if (!pk) throw new HttpError(401, 'passkey_unknown', 'Dieser Passkey ist nicht bekannt');
    const result = await verifyAuthenticationResponse({
      response: body.response as never, expectedChallenge, expectedOrigin: origins(req), expectedRPID: config.rpId,
      credential: { id: pk.id, publicKey: new Uint8Array(pk.publicKey), counter: Number(pk.counter), transports: pk.transports as never },
      requireUserVerification: true,
    }).catch(() => null);
    if (!result?.verified) throw new HttpError(401, 'passkey_invalid', 'Anmeldung mit Passkey fehlgeschlagen');
    await sql`UPDATE passkeys SET counter = ${result.authenticationInfo.newCounter}, last_used_at = now() WHERE id = ${pk.id}`;
    const [u] = await sql<{ id: string; email: string; displayName: string }[]>`SELECT id, email, display_name FROM users WHERE id = ${pk.userId}`;
    const { token, expires } = await createSession(sql, u.id, req.headers['user-agent']);
    setSessionCookie(reply, token, expires);
    return u;
  });
}
