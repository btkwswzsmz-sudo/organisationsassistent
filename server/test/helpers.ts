import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createDb, type Sql } from '../src/db.js';
import { migrate } from '../src/migrate.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://orga:orga@localhost:5432/orga_test';

export async function setup(): Promise<{ app: FastifyInstance; sql: Sql }> {
  if (!/test/.test(TEST_DB)) throw new Error('Tests laufen nur gegen eine Testdatenbank');
  const sql = createDb(TEST_DB);
  await sql.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(sql, () => {});
  const app = await buildApp({ sql, authRateLimit: 10_000 });
  return { app, sql };
}

export interface Client {
  id: string;
  cookie: string;
  workspaces: Record<string, string>;
  get: (url: string) => Promise<{ status: number; body: any }>;
  post: (url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
  patch: (url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
  del: (url: string) => Promise<{ status: number; body: any }>;
}

let counter = 0;
export async function user(app: FastifyInstance, name = 'Test'): Promise<Client> {
  counter++;
  const res = await app.inject({
    method: 'POST', url: '/api/auth/register',
    payload: { email: `${name.toLowerCase()}${counter}@example.test`, password: 'sehr-geheimes-pw', displayName: name },
  });
  if (res.statusCode !== 201) throw new Error(res.body);
  const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const call = async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as never, url, payload: payload as never, headers: { cookie } });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const ws = (await call('GET', '/api/workspaces')).body as Array<{ id: string; kind: string }>;
  return {
    id: res.json().id,
    cookie,
    workspaces: Object.fromEntries(ws.map((w) => [w.kind, w.id])),
    get: (u) => call('GET', u),
    post: (u, p) => call('POST', u, p ?? {}),
    patch: (u, p) => call('PATCH', u, p ?? {}),
    del: (u) => call('DELETE', u),
  };
}
