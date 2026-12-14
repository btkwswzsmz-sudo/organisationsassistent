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
  /** Beginn der Sitzung (für Aktionen, die eine frische Anmeldung verlangen) */
  sessionCreatedAt?: Date;
  sessionHash?: string;
}

const COMMON = ['passwort', 'password', 'qwertz', 'qwerty', 'hallo', '123456', 'abcdef', 'geheim', 'letmein', 'willkommen', 'sommer', 'winter'];
/** Liefert eine verständliche Begründung, wenn das Passwort zu schwach ist, sonst null. */
export function passwordProblem(pw: string, email = '', name = ''): string | null {
  if (pw.length < 10) return 'Das Passwort muss mindestens 10 Zeichen haben.';
  if (new Set(pw.toLowerCase()).size < 5) return 'Das Passwort enthält zu wenige verschiedene Zeichen.';
  const low = pw.toLowerCase();
  if (COMMON.some((c) => low.includes(c)) && pw.length < 16) return 'Das Passwort ist zu leicht zu erraten. Bitte einen längeren Satz oder mehrere Wörter verwenden.';
  if (/^(.)\1+$/.test(pw) || /^(0123456789|1234567890|abcdefghij)/i.test(pw)) return 'Das Passwort ist zu leicht zu erraten.';
  const local = email.split('@')[0]?.toLowerCase();
  if ((local && local.length >= 4 && low.includes(local)) || (name.length >= 4 && low.includes(name.toLowerCase()))) {
    return 'Das Passwort darf nicht den Namen oder die E-Mail-Adresse enthalten.';
  }
  return null;
}

export const hashToken = (token: string) => sha256(token);

export async function userForToken(sql: Sql, token: string): Promise<SessionUser | null> {
  const rows = await sql<SessionUser[]>`
    SELECT u.id, u.email, u.display_name, u.time_zone, s.created_at AS session_created_at, s.token_hash AS session_hash
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now() AND u.deleted_at IS NULL`;
  return rows[0] ?? null;
}

export async function deleteSession(sql: Sql, token: string) {
  await sql`DELETE FROM sessions WHERE token_hash = ${sha256(token)}`;
}
