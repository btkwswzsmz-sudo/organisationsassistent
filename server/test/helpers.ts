import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createDb, type Sql } from '../src/db.js';
import { migrate } from '../src/migrate.js';

import type { PushMessage, PushTarget } from '../src/notify.js';

/** Zugestellte Test-Pushs (statt echtem Versand). */
export const pushLog: Array<{ target: PushTarget; msg: PushMessage }> = [];
export const fakeSender = async (target: PushTarget, msg: PushMessage) => {
  pushLog.push({ target, msg });
  return target.endpoint.includes('/gone') ? { gone: true } : {};
};

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://orga:orga@localhost:5432/orga_test';

export async function setup(): Promise<{ app: FastifyInstance; sql: Sql }> {
  if (!/test/.test(TEST_DB)) throw new Error('Tests laufen nur gegen eine Testdatenbank');
  const sql = createDb(TEST_DB);
  await sql.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(sql, () => {});
  const app = await buildApp({ sql, authRateLimit: 10_000, pushSender: fakeSender });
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

/** Baut einen multipart/form-data-Body für app.inject. */
export function multipart(fields: Record<string, string>, files: Array<{ name: string; data: Buffer; type?: string }>) {
  const boundary = '----orgatest' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`));
    parts.push(f.data, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export async function makePdf(text: string): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.text(text);
  doc.end();
  return done;
}
