/**
 * Legt einen Demo-Benutzer mit SYNTHETISCHEN Testdaten an (keine echten Personen oder Fälle).
 * Anmeldung danach: demo@example.test / demo-passwort-123
 */
import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';

const sql = createDb(config.databaseUrl);
await migrate(sql);
const [exists] = await sql`SELECT id FROM users WHERE email = 'demo@example.test'`;
if (exists) {
  console.log('Demo-Benutzer existiert bereits: demo@example.test / demo-passwort-123');
  await sql.end();
  process.exit(0);
}
const app = await buildApp({ sql, authRateLimit: 1000 });
const reg = await app.inject({
  method: 'POST', url: '/api/auth/register',
  payload: { email: 'demo@example.test', password: 'demo-passwort-123', displayName: 'Demo Benutzer' },
});
const cookie = reg.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
const call = async (url: string, payload: unknown) => {
  const r = await app.inject({ method: 'POST', url, payload: payload as never, headers: { cookie } });
  if (r.statusCode >= 300) throw new Error(`${url}: ${r.body}`);
  return r.json();
};
const ws = Object.fromEntries(
  (await app.inject({ method: 'GET', url: '/api/workspaces', headers: { cookie } })).json().map((w: any) => [w.kind, w.id]),
);
const at = (d: number, h = 9) => {
  const x = new Date();
  x.setDate(x.getDate() + d);
  x.setHours(h, 0, 0, 0);
  return x.toISOString();
};

const versicherung = await call('/api/cases', {
  workspaceId: ws.privat, title: '[Test] Wasserschaden Keller', category: 'Versicherung', tags: ['Haus', 'Schaden'],
  priority: 'hoch', description: 'Synthetischer Testvorgang: Leitungswasserschaden, Regulierung durch Hausratversicherung.',
});
const gutachter = await call('/api/contacts', {
  workspaceId: ws.privat, name: '[Test] Gutachter Beispiel', organisation: 'Muster-Versicherung AG', role: 'Schadensgutachter',
  email: 'gutachter@example.test',
});
await call(`/api/cases/${versicherung.id}/contacts`, { contactId: gutachter.id, role: 'Gutachter' });
await call('/api/tasks', {
  workspaceId: ws.privat, caseId: versicherung.id, contactId: gutachter.id, title: 'Rückmeldung Gutachter zum Ortstermin',
  type: 'rueckfrage', priority: 'hoch', dueAt: at(0, 10),
});
await call('/api/tasks', {
  workspaceId: ws.privat, caseId: versicherung.id, title: 'Schadensmeldung vollständig einreichen',
  type: 'aktion', priority: 'kritisch', dueAt: at(9, 12), isHardDeadline: true, deadlineKind: 'vertraglich',
});
await call(`/api/cases/${versicherung.id}/notes`, {
  kind: 'gespraech', body: 'Telefonat mit Versicherung: Schadennummer TEST-4711, Gutachter meldet sich diese Woche.',
});

const steuer = await call('/api/cases', {
  workspaceId: ws.geschaeftlich, title: '[Test] Umsatzsteuer-Voranmeldung', category: 'Steuern', priority: 'normal',
});
await call('/api/tasks', {
  workspaceId: ws.geschaeftlich, caseId: steuer.id, title: 'Belege an Steuerbüro senden', type: 'aktion',
  dueAt: at(-2, 9), windowEndAt: at(-1, 17),
});
await call('/api/tasks', {
  workspaceId: ws.geschaeftlich, caseId: steuer.id, title: 'Voranmeldung abgeben', dueAt: at(5, 23),
  isHardDeadline: true, deadlineKind: 'rechtlich', recurrence: { freq: 'monthly', interval: 1 },
});
await call('/api/cases', {
  workspaceId: ws.geschaeftlich, title: '[Test] Mietvertrag Büro verlängern', category: 'Immobilie', priority: 'niedrig',
});
await call('/api/tasks', { workspaceId: ws.privat, title: 'Geburtstagsgeschenk besorgen', type: 'erinnerung', dueAt: at(2, 18) });
await call('/api/inbox', { workspaceId: ws.privat, body: 'Idee: Angebot für neue Heizung einholen' });

console.log('Synthetische Testdaten angelegt. Anmeldung: demo@example.test / demo-passwort-123');
await app.close();
await sql.end();
