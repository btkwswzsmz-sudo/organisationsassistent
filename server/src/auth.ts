import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { Sql } from './db.js';
import { config } from './config.js';

export const SESSION_COOKIE = 'orga_session';

export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (hashStr: string, pw: string) => verify(hashStr, pw).catch(() => false);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(sql: Sql, userId: string, userAgent?: string) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.sessionDays * 86400_000);
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at, user_agent)
            VALUES (${sha256(token)}, ${userId}, ${expires}, ${userAgent ?? null})`;
  return { token, expires };
}

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  timeZone: string;
}

export async function userForToken(sql: Sql, token: string): Promise<SessionUser | null> {
  const rows = await sql<SessionUser[]>`
    SELECT u.id, u.email, u.display_name, u.time_zone
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now()`;
  return rows[0] ?? null;
}

export async function deleteSession(sql: Sql, token: string) {
  await sql`DELETE FROM sessions WHERE token_hash = ${sha256(token)}`;
}
