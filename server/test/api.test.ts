import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Sql } from '../src/db.js';
import { fakeSender, makePdf, multipart, pushLog, setup, user } from './helpers.js';
import { quietUntil, runReminderCycle } from '../src/notify.js';
import { resetTranscriber } from '../src/transcribe.js';
import { addLocal } from '../src/time.js';

let app: FastifyInstance;
let sql: Sql;

beforeAll(async () => {
  ({ app, sql } = await setup());
});
afterAll(async () => {
  await app.close();
  await sql.end();
});

const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();

describe('Anmeldung', () => {
  it('Registrierung legt getrennte private und geschäftliche Bereiche an', async () => {
    const a = await user(app, 'Anna');
    expect(Object.keys(a.workspaces).sort()).toEqual(['geschaeftlich', 'privat']);
  });

  it('ohne Sitzung kein Zugriff, falsches Passwort wird abgelehnt', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/cases' })).statusCode).toBe(401);
    const a = await user(app, 'Bert');
    const me = await a.get('/api/auth/me');
    const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: me.body.email, password: 'falsch-falsch' } });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: me.body.email, password: 'sehr-geheimes-pw' } });
    expect(good.statusCode).toBe(200);
  });

  it('Passwörter werden nur gehasht gespeichert', async () => {
    await user(app, 'Hash');
    const rows = await sql`SELECT password_hash FROM users`;
    for (const r of rows) expect(r.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('schreibende Anfragen aus fremdem Ursprung werden abgelehnt', async () => {
    const a = await user(app, 'Csrf');
    const r = await app.inject({
      method: 'POST', url: '/api/cases', headers: { cookie: a.cookie, origin: 'https://evil.example' },
      payload: { workspaceId: a.workspaces.privat, title: 'x' },
    });
    expect(r.statusCode).toBe(403);
  });
});

describe('Vorgänge', () => {
  it('parallele Änderungen (iPhone und Mac) werden als Konflikt erkannt', async () => {
    const a = await user(app, 'Para');
    const c = await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Wasserschaden Keller' });
    expect(c.status).toBe(201);
    const iphone = await a.patch(`/api/cases/${c.body.id}`, { version: 1, description: 'vom iPhone' });
    expect(iphone.status).toBe(200);
    expect(iphone.body.version).toBe(2);
    const mac = await a.patch(`/api/cases/${c.body.id}`, { version: 1, description: 'vom Mac' });
    expect(mac.status).toBe(409);
    expect(mac.body.details.current.description).toBe('vom iPhone');
  });

  it('Abschluss und Reaktivierung landen in der Historie', async () => {
    const a = await user(app, 'Hist');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Kfz-Versicherung' })).body;
    const closed = await a.post(`/api/cases/${c.id}/status`, { status: 'abgeschlossen', version: 1, reason: 'Regulierung erfolgt' });
    expect(closed.body.closedAt).toBeTruthy();
    await a.post(`/api/cases/${c.id}/status`, { status: 'aktiv', version: 2 });
    const h = (await a.get(`/api/cases/${c.id}/history`)).body;
    expect(h.map((e: any) => e.action)).toEqual(['reactivate', 'close', 'create']);
    expect(h[1].reason).toBe('Regulierung erfolgt');
    expect(h[1].origin).toBe('benutzer');
    expect(h[1].initiatorName).toBe('Hist');
  });

  it('Historie ist unveränderlich', async () => {
    await expect(sql`UPDATE change_events SET reason = 'manipuliert'`).rejects.toThrow(/unveränderlich/);
    await expect(sql`DELETE FROM change_events`).rejects.toThrow();
  });

  it('Notizen, Ansprechpartner und Verknüpfungen', async () => {
    const a = await user(app, 'Links');
    const ws = a.workspaces.geschaeftlich;
    const c1 = (await a.post('/api/cases', { workspaceId: ws, title: 'Mietvertrag Büro' })).body;
    const c2 = (await a.post('/api/cases', { workspaceId: ws, title: 'Umzug Büro' })).body;
    const k = (await a.post('/api/contacts', { workspaceId: ws, name: 'Frau Muster', organisation: 'Hausverwaltung' })).body;
    expect((await a.post(`/api/cases/${c1.id}/contacts`, { contactId: k.id, role: 'Vermieterin' })).status).toBe(201);
    expect((await a.post(`/api/cases/${c1.id}/links`, { linkedCaseId: c2.id })).status).toBe(201);
    expect((await a.post(`/api/cases/${c1.id}/notes`, { body: 'Telefonat: Kündigungsfrist 3 Monate', kind: 'gespraech' })).status).toBe(201);
    const detail = (await a.get(`/api/cases/${c2.id}`)).body;
    expect(detail.links[0].id).toBe(c1.id);
    const d1 = (await a.get(`/api/cases/${c1.id}`)).body;
    expect(d1.contacts[0].name).toBe('Frau Muster');
    expect(d1.notes[0].kind).toBe('gespraech');
    const kd = (await a.get(`/api/contacts/${k.id}`)).body;
    expect(kd.cases[0].id).toBe(c1.id);
  });
});

describe('Mandantentrennung und Rechte', () => {
  it('fremde Daten sind weder lesbar, änderbar noch auffindbar', async () => {
    const a = await user(app, 'Alice');
    const b = await user(app, 'Bob');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Geheimer Erbschaftsfall', description: 'vertraulich' })).body;
    expect((await b.get(`/api/cases/${c.id}`)).status).toBe(404);
    expect((await b.patch(`/api/cases/${c.id}`, { version: 1, title: 'gehackt' })).status).toBe(404);
    expect((await b.get(`/api/cases/${c.id}/history`)).status).toBe(404);
    expect((await b.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'x' })).status).toBe(404);
    expect((await b.get(`/api/cases?workspaceId=${a.workspaces.privat}`)).status).toBe(404);
    const s = (await b.get('/api/search?q=Erbschaftsfall')).body;
    expect(s).toEqual([]);
    const sa = (await a.get('/api/search?q=Erbschaftsfall')).body;
    expect(sa.length).toBe(1);
    // Bezug auf fremden Vorgang aus eigenem Bereich heraus
    const t = await b.post('/api/tasks', { workspaceId: b.workspaces.privat, title: 'x', caseId: c.id });
    expect(t.status).toBe(422);
  });

  it('private Bereiche bleiben privat; gemeinsame Bereiche erlauben Zuweisung', async () => {
    const a = await user(app, 'Owner');
    const b = await user(app, 'Team');
    const r = await user(app, 'Leser');
    const bEmail = (await b.get('/api/auth/me')).body.email;
    const rEmail = (await r.get('/api/auth/me')).body.email;
    expect((await a.post(`/api/workspaces/${a.workspaces.privat}/members`, { email: bEmail, role: 'editor' })).status).toBe(422);

    const shared = (await a.post('/api/workspaces', { name: 'Familie', kind: 'gemeinsam' })).body;
    expect((await a.post(`/api/workspaces/${shared.id}/members`, { email: bEmail, role: 'editor' })).status).toBe(201);
    expect((await a.post(`/api/workspaces/${shared.id}/members`, { email: rEmail, role: 'reader' })).status).toBe(201);

    const task = await a.post('/api/tasks', { workspaceId: shared.id, title: 'Steuerunterlagen sammeln', assigneeUserId: b.id, dueAt: days(0) });
    expect(task.status).toBe(201);
    expect(task.body.assigneeUserId).toBe(b.id);
    // Leser kann nicht schreiben und nicht zugewiesen werden
    expect((await r.post('/api/tasks', { workspaceId: shared.id, title: 'x' })).status).toBe(403);
    expect((await a.post('/api/tasks', { workspaceId: shared.id, title: 'x', assigneeUserId: r.id })).status).toBe(422);
    // B sieht die Aufgabe im Tagescockpit, aber nicht A's private Daten
    const today = (await b.get('/api/today')).body;
    expect(today.today.map((t: any) => t.title)).toContain('Steuerunterlagen sammeln');
    // Editor kann keine Mitglieder hinzufügen; letzter Eigentümer kann nicht entfernt werden
    expect((await b.post(`/api/workspaces/${shared.id}/members`, { email: rEmail, role: 'editor' })).status).toBe(403);
    expect((await a.del(`/api/workspaces/${shared.id}/members/${a.id}`)).status).toBe(422);
  });
});

describe('Aufgaben, Fristen und Wiedervorlagen', () => {
  it('verbindliche Fristen werden nie still verschoben', async () => {
    const a = await user(app, 'Frist');
    const t = (await a.post('/api/tasks', {
      workspaceId: a.workspaces.privat, title: 'Widerspruchsfrist Bescheid', dueAt: days(10),
      isHardDeadline: true, deadlineKind: 'rechtlich',
    })).body;
    expect((await a.post(`/api/tasks/${t.id}/postpone`, { until: days(20), version: 1 })).status).toBe(422);
    expect((await a.patch(`/api/tasks/${t.id}`, { version: 1, dueAt: days(20) })).status).toBe(422);
    expect((await a.patch(`/api/tasks/${t.id}`, { version: 1, isHardDeadline: false })).status).toBe(422);
    const ok = await a.patch(`/api/tasks/${t.id}`, { version: 1, dueAt: days(20), confirmDeadlineChange: true, reason: 'Fristverlängerung schriftlich bestätigt' });
    expect(ok.status).toBe(200);
    const detail = (await a.get(`/api/tasks/${t.id}`)).body;
    expect(detail.history[0].action).toBe('deadline_change');
    expect(detail.history[0].reason).toMatch(/Fristverlängerung/);
  });

  it('flexible Wiedervorlagen lassen sich verschieben', async () => {
    const a = await user(app, 'Flex');
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Angebot nachfassen', type: 'rueckfrage', dueAt: days(1) })).body;
    const p = await a.post(`/api/tasks/${t.id}/postpone`, { until: days(3), version: 1, reason: 'Ansprechpartner im Urlaub' });
    expect(p.status).toBe(200);
    expect(p.body.status).toBe('verschoben');
    expect(p.body.postponeCount).toBe(1);
  });

  it('Wiedervorlage-Vorschlag nutzt bisherige Rückfrageintervalle, sonst Standardintervall', async () => {
    const a = await user(app, 'Intervall');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Handwerker Dach', priority: 'hoch' })).body;
    const fresh = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Erste Rückfrage', type: 'rueckfrage', priority: 'hoch' })).body;
    const s0 = (await a.get(`/api/tasks/${fresh.id}/followup-suggestion`)).body;
    expect(s0.basis).toBe('standard');
    expect(s0.days).toBe(3);

    // Historie: drei erledigte Rückfragen im Abstand von 5 Tagen
    for (let i = 0; i < 3; i++) {
      const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: `Rückfrage ${i}`, type: 'rueckfrage' })).body;
      await sql`UPDATE tasks SET status = 'erledigt', completed_at = now() - ${`${(3 - i) * 5} days`}::interval WHERE id = ${t.id}`;
    }
    const done = await a.post(`/api/tasks/${fresh.id}/status`, { status: 'erledigt', version: 1, resultNote: 'Angebot kommt nächste Woche' });
    expect(done.status).toBe(200);
    expect(done.body.followUpSuggestion.basis).toBe('historie');
    expect(done.body.followUpSuggestion.days).toBe(5);
    expect(done.body.followUpSuggestion.reasons.join(' ')).toMatch(/Median/);
  });

  it('Vorschlag liegt vor einer verbindlichen Frist im Vorgang', async () => {
    const a = await user(app, 'VorFrist');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Klage', priority: 'niedrig' })).body;
    await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Klageerwiderung', dueAt: days(6), isHardDeadline: true, deadlineKind: 'rechtlich' });
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Anwalt anfragen', type: 'rueckfrage', priority: 'niedrig' })).body;
    const s = (await a.get(`/api/tasks/${t.id}/followup-suggestion`)).body;
    expect(new Date(s.dueAt).getTime()).toBeLessThan(Date.now() + 6 * 86400_000);
    expect(s.reasons.join(' ')).toMatch(/verbindliche Frist/);
  });

  it('wiederkehrende Aufgabe erzeugt nächste Instanz zur gleichen Ortszeit über die Sommerzeitumstellung', async () => {
    const a = await user(app, 'Wieder');
    // 24.03.2026 09:00 Berlin (UTC+1) -> 31.03.2026 09:00 Berlin (UTC+2)
    const t = (await a.post('/api/tasks', {
      workspaceId: a.workspaces.privat, title: 'Wochenplanung', dueAt: '2026-03-24T08:00:00Z',
      recurrence: { freq: 'weekly', interval: 1 },
    })).body;
    const r = await a.post(`/api/tasks/${t.id}/status`, { status: 'erledigt', version: 1 });
    expect(r.body.next.dueAt).toBe('2026-03-31T07:00:00.000Z');
    // Doppeltes Erledigen erzeugt keine zweite Instanz
    const again = await a.post(`/api/tasks/${t.id}/status`, { status: 'erledigt', version: 2 });
    expect(again.body.next).toBeNull();
  });

  it('Monatsende wird korrekt behandelt', () => {
    const d = addLocal(new Date('2026-01-31T08:00:00Z'), 'Europe/Berlin', 'month', 1);
    expect(d.toISOString()).toBe('2026-02-28T08:00:00.000Z');
  });
});

describe('Tagescockpit', () => {
  it('abgelaufenes Zeitfenster ohne Aktualisierung erzeugt aktive Nachfrage', async () => {
    const a = await user(app, 'Cockpit');
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Unterlagen einreichen', dueAt: days(-2), windowEndAt: days(-1) })).body;
    // Aktualisierung liegt vor dem Ende des Zeitfensters
    await sql`UPDATE tasks SET updated_at = now() - interval '3 days' WHERE id = ${t.id}`;
    await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Heute anrufen', dueAt: new Date().toISOString() });
    await a.post('/api/inbox', { workspaceId: a.workspaces.privat, body: 'Idee: Garage ausmisten' });
    let today = (await a.get('/api/today')).body;
    expect(today.checkIns.map((x: any) => x.id)).toContain(t.id);
    expect(today.inboxCount).toBe(1);
    // Statusmeldung beantwortet die Nachfrage
    await a.post(`/api/tasks/${t.id}/status`, { status: 'teilweise', version: 1, resultNote: 'Hälfte eingereicht' });
    today = (await a.get('/api/today')).body;
    expect(today.checkIns.map((x: any) => x.id)).not.toContain(t.id);
    expect(today.overdue.map((x: any) => x.id)).toContain(t.id);
  });
});

describe('Eingangskorb und Suche', () => {
  it('Zuordnung erzeugt Notiz und Aufgabe genau einmal', async () => {
    const a = await user(app, 'Inbox');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Hausratversicherung' })).body;
    const i = (await a.post('/api/inbox', { workspaceId: a.workspaces.privat, body: 'Schadennummer 4711 notieren, Gutachter meldet sich' })).body;
    const r = await a.post(`/api/inbox/${i.id}/assign`, { caseId: c.id, task: { title: 'Gutachter abwarten', type: 'rueckfrage' } });
    expect(r.status).toBe(200);
    expect((await a.post(`/api/inbox/${i.id}/assign`, { caseId: c.id })).status).toBe(422);
    const d = (await a.get(`/api/cases/${c.id}`)).body;
    expect(d.notes[0].body).toMatch(/4711/);
    expect(d.tasks[0].title).toBe('Gutachter abwarten');
  });

  it('deutsche Volltextsuche findet Wortformen in Notizen', async () => {
    const a = await user(app, 'Suche');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Nebenkosten' })).body;
    await a.post(`/api/cases/${c.id}/notes`, { body: 'Die Abrechnungen der Versicherungen fehlen noch' });
    const r = (await a.get('/api/search?q=Versicherung')).body;
    expect(r.some((x: any) => x.kind === 'note' && x.caseId === c.id)).toBe(true);
  });
});

describe('Löschung', () => {
  it('Arbeitsbereich mit Historie kann vollständig gelöscht werden (Löschpflichten)', async () => {
    const a = await user(app, 'Del');
    await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Wird gelöscht' });
    await sql`DELETE FROM workspaces WHERE id = ${a.workspaces.privat}`;
    const [{ count }] = await sql`SELECT count(*)::int FROM change_events WHERE workspace_id = ${a.workspaces.privat}`;
    expect(count).toBe(0);
  });
});

describe('Schutz vor Passwort-Raten', () => {
  it('begrenzt Anmeldeversuche pro Minute', async () => {
    const { buildApp } = await import('../src/app.js');
    const limited = await buildApp({ sql, authRateLimit: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await limited.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@example.test', password: 'falsch' } });
      codes.push(r.statusCode);
    }
    await limited.close();
    expect(codes).toEqual([401, 401, 401, 429]);
  });
});

describe('Spracheingabe', () => {
  const audio = Buffer.from('fake-audio-data');
  const send = (cookie: string) =>
    app.inject({ method: 'POST', url: '/api/speech/transcribe', headers: { cookie, 'content-type': 'audio/webm' }, payload: audio });

  it('ohne eingerichtetes Modell klare Meldung statt Fehlfunktion', async () => {
    delete process.env.WHISPER_MODEL;
    const a = await user(app, 'Stt0');
    expect((await a.get('/api/speech/status')).body.available).toBe(false);
    expect((await send(a.cookie)).statusCode).toBe(503);
  });

  it('wandelt Aufnahme um, löscht temporäre Dateien und verlangt Anmeldung', async () => {
    const dir = new URL('./fixtures/', import.meta.url).pathname;
    process.env.WHISPER_MODEL = '/tmp/fake-model.bin';
    process.env.FFMPEG_CMD = dir + 'fake-ffmpeg.sh';
    process.env.WHISPER_CMD = dir + 'fake-whisper.sh';
    process.env.WHISPER_SERVER_CMD = 'off';
    resetTranscriber();
    const { readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const before = (await readdir(tmpdir())).filter((f) => f.startsWith('orga-stt-')).length;
    const a = await user(app, 'Stt1');
    const r = await send(a.cookie);
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toBe('Frau Muster wegen Nebenkosten zurückrufen');
    const after = (await readdir(tmpdir())).filter((f) => f.startsWith('orga-stt-')).length;
    expect(after).toBe(before);
    expect((await send('')).statusCode).toBe(401);
    delete process.env.WHISPER_MODEL;
  });

  it('hält das Modell geladen (Aufwärmen beim Aufnahmestart) und fällt sonst auf whisper-cli zurück', async () => {
    const dir = new URL('./fixtures/', import.meta.url).pathname;
    const { mkdtemp, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const log = (await mkdtemp(tmpdir() + '/orga-fake-')) + '/log';
    Object.assign(process.env, {
      WHISPER_MODEL: '/tmp/fake-model.bin', FFMPEG_CMD: dir + 'fake-ffmpeg.sh', WHISPER_CMD: dir + 'fake-whisper.sh',
      WHISPER_SERVER_CMD: dir + 'fake-whisper-server.mjs', WHISPER_SERVER_PORT: String(18000 + Math.floor(Math.random() * 1000)),
      FAKE_WHISPER_LOG: log, WHISPER_THREADS: '2',
    });
    resetTranscriber();
    const a = await user(app, 'Stt2');
    expect((await a.post('/api/speech/warmup', {})).status).toBe(200);
    const r1 = await send(a.cookie);
    const r2 = await send(a.cookie);
    expect(r1.json().text).toBe('Termin beim Steuerberater vereinbaren');
    expect(r2.json().text).toBe('Termin beim Steuerberater vereinbaren');
    const lines = (await readFile(log, 'utf8')).trim().split('\n');
    expect(lines.filter((l) => l.startsWith('start'))).toHaveLength(1); // Modell nur einmal geladen
    expect(lines.filter((l) => l.startsWith('inference'))).toHaveLength(2);
    expect(lines[0]).toContain('--host 127.0.0.1');
    expect(lines[0]).toContain('-t 2');

    // whisper-server fehlt: wie bisher über whisper-cli
    process.env.WHISPER_SERVER_CMD = '/nicht/vorhanden/whisper-server';
    resetTranscriber();
    const r3 = await send(a.cookie);
    expect(r3.json().text).toBe('Frau Muster wegen Nebenkosten zurückrufen');
    resetTranscriber();
    for (const k of ['WHISPER_MODEL', 'WHISPER_SERVER_CMD', 'WHISPER_SERVER_PORT', 'FAKE_WHISPER_LOG', 'WHISPER_THREADS']) delete process.env[k];
  });
});

describe('Stand dokumentieren und eigene Wiedervorlage', () => {
  it('Wiedervorlage ohne Abschluss, Notiz bleibt an Aufgabe und Vorgang sichtbar', async () => {
    const a = await user(app, 'Anwalt');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Mietstreit' })).body;
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Anwalt anrufen', dueAt: days(0) })).body;
    const at = days(0.1);
    const r = await a.post(`/api/tasks/${t.id}/progress`, {
      version: 1, note: 'Anwalt nicht erreicht, Rückrufwunsch hinterlassen', status: 'warten', followUpAt: at,
    });
    expect(r.status).toBe(200);
    expect(r.body.task.status).toBe('warten');
    expect(r.body.task.followUpAt).toBe(new Date(at).toISOString());
    expect(r.body.task.completedAt).toBeNull();
    const detail = (await a.get(`/api/tasks/${t.id}`)).body;
    expect(detail.notes[0].body).toMatch(/Rückrufwunsch/);
    expect(detail.history[0].action).toBe('progress');
    const cd = (await a.get(`/api/cases/${c.id}`)).body;
    expect(cd.notes[0].taskTitle).toBe('Anwalt anrufen');
    expect(cd.tasks[0].lastNote.body).toMatch(/Rückrufwunsch/);
    // Stale Version wird abgelehnt
    expect((await a.post(`/api/tasks/${t.id}/progress`, { version: 1, note: 'x' })).status).toBe(409);
  });

  it('Wiedervorlage ändert keine verbindliche Frist und löst danach eine Nachfrage aus', async () => {
    const a = await user(app, 'FristWv');
    const due = days(5);
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Klagefrist', dueAt: due, isHardDeadline: true })).body;
    const r = await a.post(`/api/tasks/${t.id}/progress`, { version: 1, note: 'Unterlagen angefordert', status: 'warten', followUpAt: days(1) });
    expect(r.status).toBe(200);
    expect(r.body.task.dueAt).toBe(new Date(due).toISOString());
    // Wiedervorlage-Zeitpunkt verstrichen, keine Aktualisierung seither -> Nachfrage
    await sql`UPDATE tasks SET follow_up_at = now() - interval '1 hour', updated_at = now() - interval '2 hours' WHERE id = ${t.id}`;
    const today = (await a.get('/api/today')).body;
    expect(today.checkIns.map((x: any) => x.id)).toContain(t.id);
    expect(today.checkIns[0].lastNote.body).toBe('Unterlagen angefordert');
  });
});

describe('Dokumente', () => {
  const upload = (cookie: string, fields: Record<string, string>, files: Array<{ name: string; data: Buffer }>) => {
    const m = multipart(fields, files);
    return app.inject({ method: 'POST', url: '/api/documents', headers: { cookie, ...m.headers }, payload: m.payload });
  };

  it('PDF hochladen, Vorschau, Volltextsuche, Umbenennen, Löschen mit Historie', async () => {
    const a = await user(app, 'Doku');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Hausrat' })).body;
    const pdf = await makePdf('Versicherungsschein Hausratversicherung Policennummer TEST-98765');
    const r = await upload(a.cookie, { workspaceId: a.workspaces.privat, caseId: c.id, category: 'Vertrag' }, [{ name: 'police.pdf', data: pdf }]);
    expect(r.statusCode).toBe(201);
    const doc = r.json()[0];
    expect(doc.mimeType).toBe('application/pdf');
    expect(doc.scanStatus).toBe('nicht_geprueft');

    const f = await app.inject({ method: 'GET', url: `/api/documents/${doc.id}/file`, headers: { cookie: a.cookie } });
    expect(f.statusCode).toBe(200);
    expect(f.headers['content-type']).toBe('application/pdf');
    expect(f.headers['content-disposition']).toMatch(/^inline/);
    expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect(f.rawPayload.equals(pdf)).toBe(true);

    const s = (await a.get('/api/search?q=Policennummer')).body;
    expect(s.some((x: any) => x.kind === 'document' && x.id === doc.id)).toBe(true);

    const cd = (await a.get(`/api/cases/${c.id}`)).body;
    expect(cd.documents[0].name).toBe('police.pdf');

    const ren = await a.patch(`/api/documents/${doc.id}`, { version: 1, name: 'Hausrat-Police 2026.pdf' });
    expect(ren.status).toBe(200);
    expect((await a.del(`/api/documents/${doc.id}`)).status).toBe(200);
    const h = (await a.get(`/api/cases/${c.id}/history`)).body.map((e: any) => e.action);
    expect(h).toEqual(expect.arrayContaining(['upload', 'update', 'delete']));
    const gone = await app.inject({ method: 'GET', url: `/api/documents/${doc.id}/file`, headers: { cookie: a.cookie } });
    expect(gone.statusCode).toBe(404);
  });

  it('unzulässige Dateitypen werden am Inhalt erkannt und abgelehnt', async () => {
    const a = await user(app, 'DokuTyp');
    const fake = Buffer.from('MZ\x90\x00 dies ist eine ausführbare Datei'); // .exe mit PDF-Endung
    const r = await upload(a.cookie, { workspaceId: a.workspaces.privat }, [{ name: 'rechnung.pdf', data: fake }]);
    expect(r.statusCode).toBe(415);
    const txt = await upload(a.cookie, { workspaceId: a.workspaces.privat }, [{ name: 'notiz.txt', data: Buffer.from('Hallo Welt äöü') }]);
    expect(txt.statusCode).toBe(201);
  });

  it('fremde Dokumente sind weder sichtbar noch abrufbar, Leser dürfen nicht löschen', async () => {
    const a = await user(app, 'DokA');
    const b = await user(app, 'DokB');
    const pdf = await makePdf('Vertraulich');
    const doc = (await upload(a.cookie, { workspaceId: a.workspaces.privat }, [{ name: 'geheim.pdf', data: pdf }])).json()[0];
    const f = await app.inject({ method: 'GET', url: `/api/documents/${doc.id}/file`, headers: { cookie: b.cookie } });
    expect(f.statusCode).toBe(404);
    expect((await b.get('/api/search?q=geheim')).body).toEqual([]);
    expect((await upload(b.cookie, { workspaceId: a.workspaces.privat }, [{ name: 'x.pdf', data: pdf }])).statusCode).toBe(404);

    const shared = (await a.post('/api/workspaces', { name: 'Team', kind: 'gemeinsam' })).body;
    const bEmail = (await b.get('/api/auth/me')).body.email;
    await a.post(`/api/workspaces/${shared.id}/members`, { email: bEmail, role: 'reader' });
    const sd = (await upload(a.cookie, { workspaceId: shared.id }, [{ name: 'team.pdf', data: pdf }])).json()[0];
    expect((await app.inject({ method: 'GET', url: `/api/documents/${sd.id}/file`, headers: { cookie: b.cookie } })).statusCode).toBe(200);
    expect((await b.del(`/api/documents/${sd.id}`)).status).toBe(403);
  });
});

describe('Virenprüfung', () => {
  it('erkannte Schadsoftware wird nicht gespeichert, saubere Dateien als geprüft markiert', async () => {
    process.env.CLAMSCAN_CMD = new URL('./fixtures/fake-clamscan.sh', import.meta.url).pathname;
    const a = await user(app, 'Virus');
    const send = (name: string, data: Buffer) => {
      const m = multipart({ workspaceId: a.workspaces.privat }, [{ name, data }]);
      return app.inject({ method: 'POST', url: '/api/documents', headers: { cookie: a.cookie, ...m.headers }, payload: m.payload });
    };
    const bad = await send('test.txt', Buffer.from('X5O EICAR-STANDARD-ANTIVIRUS-TEST-FILE'));
    expect(bad.statusCode).toBe(422);
    const good = await send('ok.txt', Buffer.from('harmlos'));
    expect(good.json()[0].scanStatus).toBe('sauber');
    const [{ count }] = await sql`SELECT count(*)::int FROM documents WHERE name = 'test.txt'`;
    expect(count).toBe(0);
    delete process.env.CLAMSCAN_CMD;
  });
});

describe('PDF-Export', () => {
  it('exportiert Vorgang mit Historie als PDF, nur für Berechtigte', async () => {
    const a = await user(app, 'Export');
    const b = await user(app, 'ExportB');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Grundstückskauf Müller', description: 'Notartermin vorbereiten' })).body;
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Notar anrufen' })).body;
    await a.post(`/api/tasks/${t.id}/progress`, { version: 1, note: 'Nicht erreicht', followUpAt: days(1) });
    const r = await app.inject({ method: 'GET', url: `/api/cases/${c.id}/export.pdf`, headers: { cookie: a.cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(r.rawPayload)), { mergePages: true });
    expect(text).toContain('Grundstückskauf Müller');
    expect(text).toContain('Nicht erreicht');
    expect(text).toContain('Historie');
    expect((await app.inject({ method: 'GET', url: `/api/cases/${c.id}/export.pdf`, headers: { cookie: b.cookie } })).statusCode).toBe(404);
  });
});

describe('Passkeys', () => {
  it('Registrierung nur angemeldet, Challenges einmalig, ungültige Antworten abgelehnt', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/passkeys/register/options', payload: {} })).statusCode).toBe(401);
    const a = await user(app, 'Passkey');
    const o = await a.post('/api/passkeys/register/options', {});
    expect(o.status).toBe(200);
    expect(o.body.options.rp.id).toBe('localhost');
    expect(o.body.options.authenticatorSelection.userVerification).toBe('required');
    const bad = await a.post('/api/passkeys/register/verify', { challengeId: o.body.challengeId, response: { id: 'x', rawId: 'x', type: 'public-key', response: {} } });
    expect(bad.status).toBe(400);
    // Challenge ist verbraucht
    const again = await a.post('/api/passkeys/register/verify', { challengeId: o.body.challengeId, response: {} });
    expect(again.status).toBe(400);

    const lo = await app.inject({ method: 'POST', url: '/api/auth/passkey/options', payload: {} });
    expect(lo.statusCode).toBe(200);
    const lv = await app.inject({ method: 'POST', url: '/api/auth/passkey/verify', payload: { challengeId: lo.json().challengeId, response: { id: 'unbekannt' } } });
    expect(lv.statusCode).toBe(401);
  });
});

describe('Einstellungen', () => {
  it('Standardintervalle ändern sich und wirken auf Vorschläge', async () => {
    const a = await user(app, 'Settings');
    expect((await a.get('/api/settings')).body.followupDays.normal).toBe(7);
    expect((await a.patch('/api/settings', { followupDays: { kritisch: 1, hoch: 2, normal: 10, niedrig: 30 } })).status).toBe(200);
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'x', type: 'rueckfrage' })).body;
    expect((await a.get(`/api/tasks/${t.id}/followup-suggestion`)).body.days).toBe(10);
    expect((await a.patch('/api/settings', { timeZone: 'Mars/Olympus' })).status).toBe(400);
  });
});

describe('14-Tage-Planung', () => {
  const TZ = 'Europe/Berlin';
  // nächster Werktag ab übermorgen, 10:00 Ortszeit
  const workday = (from = 2) => {
    for (let i = from; i < from + 7; i++) {
      const d = addLocal(new Date(), TZ, 'day', i);
      const wd = new Intl.DateTimeFormat('en-US', { timeZone: TD(TZ), weekday: 'short' }).format(d);
      if (wd !== 'Sat' && wd !== 'Sun') {
        const s = d.toLocaleDateString('sv-SE', { timeZone: TZ });
        return new Date(`${s}T10:00:00${offset(d)}`);
      }
    }
    throw new Error('kein Werktag');
  };
  function TD(tz: string) { return tz; }
  function offset(d: Date) {
    const s = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' }).format(d);
    const m = s.match(/GMT([+-]\d{2}:\d{2})/);
    return m ? m[1] : '+00:00';
  }

  it('erstellt Vorschläge, verschiebt nie verbindliche Fristen und ändert ohne Freigabe nichts', async () => {
    const a = await user(app, 'Planer');
    const ws = a.workspaces.geschaeftlich;
    await a.patch('/api/settings', { dailyCapacity: 2 });
    const day = workday();
    const at = (h: number) => new Date(day.getTime() + h * 3600_000).toISOString();
    const mk = async (title: string, extra: Record<string, unknown>) =>
      (await a.post('/api/tasks', { workspaceId: ws, title, ...extra })).body;
    const frist = await mk('Klagefrist', { dueAt: at(0), isHardDeadline: true, deadlineKind: 'rechtlich', priority: 'kritisch' });
    const wichtig = await mk('Angebot senden', { dueAt: at(1), priority: 'hoch' });
    const unwichtig = await mk('Ablage sortieren', { dueAt: at(2), priority: 'niedrig' });
    const alt = await mk('Rechnung prüfen', { dueAt: days(-3) });
    const altFrist = await mk('Alte Frist', { dueAt: days(-2), isHardDeadline: true });
    const wartet = await mk('Antwort Vermieter', { status: 'warten', type: 'rueckfrage' });
    await a.post(`/api/tasks/${wartet.id}/status`, { status: 'warten', version: wartet.version });
    const leer = (await a.post('/api/cases', { workspaceId: ws, title: 'Ohne Wiedervorlage' })).body;

    const s = await a.post('/api/planning/sessions', { workspaceId: ws });
    expect(s.status).toBe(201);
    const items = s.body.items as Array<Record<string, any>>;
    const byTask = (id: string) => items.filter((i) => i.taskId === id);

    expect(byTask(unwichtig.id).some((i) => i.kind === 'verschieben')).toBe(true);
    expect(byTask(wichtig.id).length).toBe(0); // höhere Priorität bleibt
    expect(byTask(frist.id).every((i) => i.kind === 'zwischenreminder')).toBe(true);
    expect(byTask(frist.id).length).toBe(1);
    expect(byTask(alt.id)[0].kind).toBe('neu_planen');
    expect(byTask(altFrist.id)[0]).toMatchObject({ kind: 'hinweis', needsReview: true, status: 'notiert' });
    expect(byTask(wartet.id)[0].kind).toBe('wiedervorlage');
    expect(items.some((i) => i.caseId === leer.id && i.kind === 'wiedervorlage')).toBe(true);
    // Gegenüberstellung: bisheriger Plan bleibt erhalten, vorgeschlagener enthält den Zwischenreminder
    const baseCount = s.body.baseline.days.reduce((n: number, d: any) => n + d.items.length, 0);
    const propCount = s.body.proposedPlan.days.reduce((n: number, d: any) => n + d.items.length, 0);
    expect(propCount).toBeGreaterThan(baseCount);
    // Nichts wurde geändert
    expect((await a.get(`/api/tasks/${unwichtig.id}`)).body.version).toBe(unwichtig.version);
    expect((await a.get(`/api/tasks/${frist.id}`)).body.dueAt).toBe(frist.dueAt);
  });

  it('setzt nur freigegebene Punkte um, protokolliert Herkunft und erkennt veraltete Vorschläge', async () => {
    const a = await user(app, 'Planer2');
    const ws = a.workspaces.privat;
    const alt1 = (await a.post('/api/tasks', { workspaceId: ws, title: 'Überfällig A', dueAt: days(-2) })).body;
    const alt2 = (await a.post('/api/tasks', { workspaceId: ws, title: 'Überfällig B', dueAt: days(-2) })).body;
    const alt3 = (await a.post('/api/tasks', { workspaceId: ws, title: 'Überfällig C', dueAt: days(-2) })).body;
    const s = (await a.post('/api/planning/sessions', {})).body;
    const item = (id: string) => s.items.find((i: any) => i.taskId === id);

    const wish = workday(3).toISOString();
    expect((await a.patch(`/api/planning/items/${item(alt1.id).id}`, { status: 'bestaetigt', value: wish })).status).toBe(200);
    expect((await a.patch(`/api/planning/items/${item(alt2.id).id}`, { status: 'abgelehnt' })).status).toBe(200);
    expect((await a.patch(`/api/planning/items/${item(alt3.id).id}`, { status: 'bestaetigt' })).status).toBe(200);
    // C wird zwischenzeitlich am anderen Gerät geändert
    await a.patch(`/api/tasks/${alt3.id}`, { version: alt3.version, description: 'am iPhone geändert' });

    // Abschluss mit offenen Freigaben wird verhindert
    expect((await a.post(`/api/planning/sessions/${s.id}/complete`, {})).status).toBe(422);

    const ex = await a.post(`/api/planning/sessions/${s.id}/execute`, {});
    expect(ex.body).toMatchObject({ executed: 1, failed: 1 });
    const t1 = (await a.get(`/api/tasks/${alt1.id}`)).body;
    expect(new Date(t1.dueAt).toISOString()).toBe(new Date(wish).toISOString());
    expect(t1.history[0]).toMatchObject({ origin: 'gemeinsam', action: 'postpone' });
    expect(t1.history[0].reason).toMatch(/14-Tage-Planung/);
    expect((await a.get(`/api/tasks/${alt2.id}`)).body.version).toBe(alt2.version);
    const failed = ex.body.session.items.find((i: any) => i.taskId === alt3.id);
    expect(failed).toMatchObject({ status: 'fehlgeschlagen' });
    expect(failed.result).toMatch(/inzwischen geändert/);

    await a.post(`/api/planning/sessions/${s.id}/items`, { kind: 'entscheidung', title: 'Urlaub in KW 3 berücksichtigen' });
    const done = await a.post(`/api/planning/sessions/${s.id}/complete`, {});
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('abgeschlossen');
    expect(done.body.summary).toMatch(/1 umgesetzt, 1 abgelehnt/);
    // Protokoll bleibt lesbar, aber nicht mehr änderbar; ursprünglicher Plan unverändert
    expect((await a.patch(`/api/planning/items/${item(alt2.id).id}`, { status: 'bestaetigt' })).status).toBe(422);
    expect(done.body.baseline.overdue.map((e: any) => e.taskId).sort()).toEqual([alt1.id, alt2.id, alt3.id].sort());

    // Fremde sehen die Planung nicht
    const b = await user(app, 'Fremd');
    expect((await b.get(`/api/planning/sessions/${s.id}`)).status).toBe(404);
    expect((await b.patch(`/api/planning/items/${item(alt2.id).id}`, { status: 'abgelehnt' })).status).toBe(404);
  });

  it('Zwischenreminder wird als neue Aufgabe im Vorgang angelegt', async () => {
    const a = await user(app, 'Planer3');
    const ws = a.workspaces.privat;
    const c = (await a.post('/api/cases', { workspaceId: ws, title: 'Steuer' })).body;
    const f = (await a.post('/api/tasks', { workspaceId: ws, caseId: c.id, title: 'Steuererklärung', dueAt: workday(8).toISOString(), isHardDeadline: true })).body;
    const s = (await a.post('/api/planning/sessions', { workspaceId: ws })).body;
    const z = s.items.find((i: any) => i.kind === 'zwischenreminder' && i.taskId === f.id);
    expect(z).toBeTruthy();
    expect(new Date(z.proposed.newTask.dueAt) < new Date(f.dueAt)).toBe(true);
    await a.patch(`/api/planning/items/${z.id}`, { status: 'bestaetigt' });
    const ex = await a.post(`/api/planning/sessions/${s.id}/execute`, {});
    expect(ex.body.executed).toBe(1);
    const created = ex.body.session.items.find((i: any) => i.id === z.id).createdTaskId;
    const t = (await a.get(`/api/tasks/${created}`)).body;
    expect(t).toMatchObject({ caseId: c.id, type: 'erinnerung', title: 'Vorbereitung: Steuererklärung' });
    // Frist selbst unverändert
    expect((await a.get(`/api/tasks/${f.id}`)).body.version).toBe(f.version);
  });

  it('Planungstermin ist einstellbar und wird als fällig erkannt', async () => {
    const a = await user(app, 'Planer4');
    expect((await a.patch('/api/settings', { planningWeekday: 1, planningTime: '25:00' })).status).toBe(400);
    const r = await a.patch('/api/settings', { planningWeekday: 3, planningTime: '07:30', quietStart: '22:00' });
    expect(r.body).toMatchObject({ planningWeekday: 3, planningTime: '07:30', quietStart: '22:00' });
    expect((await a.get('/api/planning/due')).body.due).toBe(true);
    await a.post('/api/planning/sessions', {});
    const d = (await a.get('/api/planning/due')).body;
    expect(d.due).toBe(false);
    expect(d.openSessionId).toBeTruthy();
  });
});

describe('Erinnerungen und Push', () => {
  const sub = (name: string) => ({
    endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: 'B'.repeat(40), auth: 'A'.repeat(16) }, deviceName: 'iPhone',
  });

  it('nur bekannte Push-Dienste werden angenommen', async () => {
    const a = await user(app, 'PushAbo');
    expect((await a.post('/api/push/subscribe', { ...sub('x'), endpoint: 'https://intern.example/hook' })).status).toBe(400);
    expect((await a.post('/api/push/subscribe', { ...sub('x'), endpoint: 'http://web.push.apple.com/x' })).status).toBe(400);
    expect((await a.post('/api/push/subscribe', sub('abo-1'))).status).toBe(201);
    expect((await a.get('/api/push/devices')).body).toHaveLength(1);
    expect((await a.get('/api/push/key')).body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    const t = await a.post('/api/push/test', {});
    expect(t.body).toMatchObject({ sent: 1, devices: 1 });
    expect(pushLog.at(-1)!.msg.body).toMatch(/Testnachricht/);
  });

  it('fällige Aufgaben werden einmal mit neutralem Text zugestellt, wiederholt und nach Bearbeitung beendet', async () => {
    const a = await user(app, 'Erinnert');
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '00:00', reminderRepeatHours: 2, reminderMaxRepeats: 1 });
    await a.post('/api/push/subscribe', sub('erinnert-1'));
    const geheim = 'Anwalt wegen Scheidung anrufen';
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: geheim, dueAt: new Date(Date.now() - 60_000).toISOString() })).body;
    const mine = () => pushLog.filter((p) => p.target.endpoint.endsWith('erinnert-1') && p.msg.body.includes('Erinnerung'));

    const now = new Date();
    await runReminderCycle(sql, fakeSender, now);
    await runReminderCycle(sql, fakeSender, new Date(now.getTime() + 60_000)); // keine Doppelten
    expect(mine()).toHaveLength(1);
    expect(mine()[0].msg.body).toBe('Eine Erinnerung ist fällig.');
    expect(JSON.stringify(mine()[0].msg)).not.toContain('Scheidung');

    // In der App sichtbar, auch nach "gelesen"
    const fae = async () => (await a.get('/api/notifications')).body.find((n: any) => n.kind === 'faellig');
    const n = await fae();
    expect(n).toMatchObject({ title: geheim, resolvedAt: null });
    await a.post(`/api/notifications/${n.id}/read`, {});
    expect((await fae()).resolvedAt).toBeNull();

    // Wiederholung nach 2 Stunden, danach Schluss (max. 1 Wiederholung)
    await runReminderCycle(sql, fakeSender, new Date(now.getTime() + 2.1 * 3600_000));
    await runReminderCycle(sql, fakeSender, new Date(now.getTime() + 5 * 3600_000));
    expect(mine()).toHaveLength(2);

    // Stand dokumentieren beendet die Erinnerung
    await a.post(`/api/tasks/${t.id}/progress`, { version: t.version, note: 'nicht erreicht' });
    await runReminderCycle(sql, fakeSender, new Date(now.getTime() + 5.1 * 3600_000));
    expect((await fae()).resolvedAt).not.toBeNull();
  });

  it('Ruhezeiten verschieben die Zustellung, abgelaufene Abos werden entfernt', async () => {
    // 23:30 Berliner Zeit liegt in 21:00–07:00; Ende ist 07:00 am Folgetag
    const late = new Date('2026-12-14T22:30:00Z');
    expect(quietUntil(late, 'Europe/Berlin', '21:00', '07:00')!.toISOString()).toBe('2026-12-15T06:00:00.000Z');
    expect(quietUntil(new Date('2026-12-14T11:00:00Z'), 'Europe/Berlin', '21:00', '07:00')).toBeNull();

    const a = await user(app, 'Ruhig');
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '23:59' });
    await a.post('/api/push/subscribe', { ...sub('x'), endpoint: 'https://web.push.apple.com/gone-1' });
    await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'x', dueAt: new Date(Date.now() - 60_000).toISOString() });
    const mine = () => pushLog.filter((p) => p.target.endpoint.endsWith('gone-1')).length;
    await runReminderCycle(sql, fakeSender);
    expect(mine()).toBe(0); // Ruhezeit: nichts zugestellt
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '00:00' });
    await sql`UPDATE notifications SET next_send_at = now() - interval '1 minute' WHERE user_id = ${a.id}`;
    await runReminderCycle(sql, fakeSender);
    expect(mine()).toBeGreaterThanOrEqual(1);
    expect((await a.get('/api/push/devices')).body).toHaveLength(0); // "gone" entfernt
  });

  it('verbindliche Fristen werden vorab angekündigt, Planung erinnert am eingestellten Termin', async () => {
    const a = await user(app, 'Fristig');
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '00:00' });
    await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Widerspruch', dueAt: days(2), isHardDeadline: true });
    await runReminderCycle(sql, fakeSender);
    const n = (await a.get('/api/notifications')).body;
    expect(n.some((x: any) => x.kind === 'frist')).toBe(true);
    expect(n.some((x: any) => x.kind === 'planung')).toBe(true); // noch nie geplant, Termin liegt in der Vergangenheit
    await a.post('/api/planning/sessions', {});
    await runReminderCycle(sql, fakeSender);
    const after = (await a.get('/api/notifications')).body.find((x: any) => x.kind === 'planung');
    expect(after.resolvedAt).not.toBeNull();
  });
});

describe('Korrekturen aus dem Test vom 14.12.2026', () => {
  it('Wiedereröffnen und erneut erledigen erzeugt keine zweite Folgeaufgabe', async () => {
    const a = await user(app, 'Doppel');
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Miete', dueAt: '2027-01-31T09:00:00Z', recurrence: { freq: 'monthly', interval: 1 }, isHardDeadline: true })).body;
    const done1 = await a.post(`/api/tasks/${t.id}/status`, { status: 'erledigt', version: t.version });
    expect(done1.body.next).toBeTruthy();
    const re = await a.post(`/api/tasks/${t.id}/status`, { status: 'offen', version: done1.body.task.version });
    const done2 = await a.post(`/api/tasks/${t.id}/status`, { status: 'erledigt', version: re.body.task.version });
    expect(done2.body.next).toBeNull();
    const all = (await a.get(`/api/tasks?workspaceId=${a.workspaces.privat}&view=alle`)).body.filter((x: any) => x.title === 'Miete');
    expect(all).toHaveLength(2);
  });

  it('Monatsende bleibt Monatsende (31. Jan → 28. Feb → 31. März)', async () => {
    const a = await user(app, 'Monatsende');
    let t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Abrechnung', dueAt: '2027-01-31T09:00:00Z', recurrence: { freq: 'monthly', interval: 1 } })).body;
    const dates: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await a.post(`/api/tasks/${t.id}/status`, { status: 'erledigt', version: t.version });
      t = r.body.next;
      dates.push(new Date(t.dueAt).toISOString().slice(0, 10));
    }
    expect(dates).toEqual(['2027-02-28', '2027-03-31']);
  });

  it('täglich 02:30 bleibt nach der Zeitumstellung 02:30', async () => {
    const a = await user(app, 'Nachts');
    // 27.03.2027 02:30 Berlin (UTC+1); 28.03. gibt es 02:30 nicht; 29.03. wieder 02:30 (UTC+2)
    let t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Nachtjob', dueAt: '2027-03-27T01:30:00Z', recurrence: { freq: 'daily', interval: 1 } })).body;
    const out: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await a.post(`/api/tasks/${t.id}/status`, { status: 'erledigt', version: t.version });
      t = r.body.next;
      out.push(new Date(t.dueAt).toISOString());
    }
    expect(out[1]).toBe('2027-03-29T00:30:00.000Z');
  });

  it('verbindliche Frist nur mit Bestätigung und Grund auf „nicht erforderlich“', async () => {
    const a = await user(app, 'FristWeg');
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Einspruch', dueAt: days(5), isHardDeadline: true })).body;
    expect((await a.post(`/api/tasks/${t.id}/status`, { status: 'nicht_erforderlich', version: t.version })).status).toBe(422);
    const ok = await a.post(`/api/tasks/${t.id}/status`, { status: 'nicht_erforderlich', version: t.version, confirmDeadlineChange: true, reason: 'Bescheid wurde aufgehoben' });
    expect(ok.status).toBe(200);
    const h = (await a.get(`/api/tasks/${t.id}`)).body.history[0];
    expect(h).toMatchObject({ action: 'deadline_change', reason: 'Bescheid wurde aufgehoben' });
  });

  it('Wiedervorlage-Vorschlag liegt immer vor einer nahen Frist', async () => {
    const a = await user(app, 'NaheFrist');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Bescheid' })).body;
    const fr = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Widerspruch', dueAt: new Date(Date.now() + 30 * 3600_000).toISOString(), isHardDeadline: true })).body;
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, caseId: c.id, title: 'Rückruf Amt', type: 'rueckfrage' })).body;
    const s = (await a.get(`/api/tasks/${t.id}/followup-suggestion`)).body;
    expect(new Date(s.dueAt).getTime()).toBeLessThan(new Date(fr.dueAt).getTime());
    expect(new Date(s.dueAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('Feiertage werden bei Wiedervorlagen übersprungen', async () => {
    const { holidayName } = await import('../src/holidays.js');
    expect(holidayName('2027-03-26', 'DE')).toBe('Karfreitag');
    expect(holidayName('2027-11-01', 'DE-NW')).toBe('Allerheiligen');
    expect(holidayName('2027-11-01', 'DE-HH')).toBeUndefined();
    expect(holidayName('2026-11-18', 'DE-SN')).toBe('Buß- und Bettag');
    const a = await user(app, 'Feiertag');
    expect((await a.patch('/api/settings', { holidayRegion: 'DE-XX' })).status).toBe(400);
    expect((await a.patch('/api/settings', { holidayRegion: 'DE-NW' })).body.holidayRegion).toBe('DE-NW');
  });

  it('Verworfenes im Eingangskorb lässt sich wiederherstellen; Suche findet den Eingangskorb', async () => {
    const a = await user(app, 'Korb');
    const i = (await a.post('/api/inbox', { workspaceId: a.workspaces.privat, body: 'Zahnarzt Termin verschieben' })).body;
    expect((await a.get('/api/search?q=Zahnarzt')).body.some((r: any) => r.kind === 'inbox')).toBe(true);
    await a.post(`/api/inbox/${i.id}/discard`, {});
    expect((await a.post(`/api/inbox/${i.id}/restore`, {})).body.status).toBe('neu');
    const r = await a.post(`/api/inbox/${i.id}/assign`, { newCaseTitle: 'Zahnbehandlung' });
    expect(r.status).toBe(200);
    const cases = (await a.get(`/api/cases?workspaceId=${a.workspaces.privat}`)).body;
    expect(cases.some((c: any) => c.title === 'Zahnbehandlung')).toBe(true);
  });

  it('schwache Passwörter werden abgelehnt, Passwort ändern meldet andere Geräte ab', async () => {
    const weak = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'schwach@example.test', password: 'aaaaaaaaaa', displayName: 'S' } });
    expect(weak.statusCode).toBe(422);
    const a = await user(app, 'Wechsel');
    const me = (await a.get('/api/auth/me')).body;
    const other = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: me.email, password: 'sehr-geheimes-pw' } });
    const otherCookie = other.cookies.map((c: any) => `${c.name}=${c.value}`).join('; ');
    expect((await a.post('/api/auth/password', { current: 'falsch', next: 'ein-neues-langes-pw-42' })).status).toBe(403);
    expect((await a.post('/api/auth/password', { current: 'sehr-geheimes-pw', next: 'ein-neues-langes-pw-42' })).status).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: otherCookie } })).statusCode).toBe(401);
    expect((await a.get('/api/auth/me')).status).toBe(200);
  });

  it('neuer Passkey mit älterer Sitzung nur nach Passwortbestätigung', async () => {
    const a = await user(app, 'Reauth');
    await sql`UPDATE sessions SET created_at = now() - interval '1 hour' WHERE user_id = ${a.id}`;
    expect((await a.post('/api/passkeys/register/options', {})).status).toBe(403);
    expect((await a.post('/api/passkeys/register/options', { password: 'sehr-geheimes-pw' })).status).toBe(200);
  });

  it('Löschen schwärzt die Historie, Export enthält alles, Konto lässt sich löschen', async () => {
    const a = await user(app, 'Loeschen');
    const k = (await a.post('/api/contacts', { workspaceId: a.workspaces.geschaeftlich, name: 'Erika Mustermann', phone: '0123' })).body;
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.geschaeftlich, title: 'Kündigung Mustermann' })).body;
    await a.post('/api/tasks', { workspaceId: a.workspaces.geschaeftlich, caseId: c.id, title: 'Anrufen Mustermann' });
    expect((await a.post(`/api/contacts/${k.id}/delete`, {})).status).toBe(400); // ohne Bestätigung
    expect((await a.post(`/api/contacts/${k.id}/delete`, { confirm: true })).status).toBe(200);
    expect((await a.post(`/api/cases/${c.id}/delete`, { confirm: true })).status).toBe(200);
    const left = await sql`SELECT before, after, reason FROM change_events WHERE workspace_id = ${a.workspaces.geschaeftlich}`;
    expect(JSON.stringify(left)).not.toContain('Mustermann');
    // Historie bleibt sonst unveränderlich
    await expect(sql`UPDATE change_events SET reason = 'x' WHERE workspace_id = ${a.workspaces.privat}`).rejects.toThrow(/unveränderlich/);

    await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Steuer' });
    const ex = await app.inject({ method: 'GET', url: '/api/me/export', headers: { cookie: a.cookie } });
    expect(ex.headers['content-disposition']).toMatch(/attachment/);
    const data = JSON.parse(ex.body);
    expect(data.aufgaben.some((t: any) => t.title === 'Steuer')).toBe(true);
    expect(data.konto.email).toMatch(/loeschen/);

    expect((await a.post('/api/me/delete', { password: 'falsch', confirm: 'LÖSCHEN' })).status).toBe(403);
    expect((await a.post('/api/me/delete', { password: 'sehr-geheimes-pw', confirm: 'LÖSCHEN' })).status).toBe(200);
    expect((await a.get('/api/auth/me')).status).toBe(401);
    expect(await sql`SELECT 1 FROM workspaces WHERE id = ${a.workspaces.privat}`).toHaveLength(0);
    const [u] = await sql`SELECT email, display_name FROM users WHERE id = ${a.id}`;
    expect(u.displayName).toBe('Gelöschtes Konto');
  });

  it('Mitglied entfernen protokolliert die entfernte Zuständigkeit; Sicherheitsheader gesetzt', async () => {
    const a = await user(app, 'Chef');
    const b = await user(app, 'Kollege');
    const ws = (await a.post('/api/workspaces', { name: 'Team', kind: 'gemeinsam' })).body;
    const bMail = (await b.get('/api/auth/me')).body.email;
    await a.post(`/api/workspaces/${ws.id}/members`, { email: bMail, role: 'editor' });
    const t = (await a.post('/api/tasks', { workspaceId: ws.id, title: 'Übergabe', assigneeUserId: b.id })).body;
    await a.del(`/api/workspaces/${ws.id}/members/${b.id}`);
    const h = (await a.get(`/api/tasks/${t.id}`)).body.history[0];
    expect(h.reason).toMatch(/Zuständigkeit entfernt/);
    const r = await app.inject({ method: 'GET', url: '/api/health' });
    expect(r.headers['content-security-policy']).toMatch(/default-src 'self'/);
  });

  it('Datensicherung: Warnung bei fehlgeschlagener Sicherung', async () => {
    const a = await user(app, 'Backup');
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '00:00' });
    await sql`INSERT INTO server_keys (name, value) VALUES ('backup_status', ${sql.json({ ok: false, at: new Date().toISOString() })})
              ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`;
    await runReminderCycle(sql, fakeSender);
    expect((await a.get('/api/notifications')).body.some((n: any) => n.kind === 'system')).toBe(true);
    expect((await a.get('/api/system/backup')).body.ok).toBe(false);
    await sql`DELETE FROM server_keys WHERE name = 'backup_status'`;
  });
});

describe('Assistentin (Etappe 4, mit Attrappe statt echter KI)', () => {
  type Step = (messages: any[]) => { content: any[]; stop_reason: string };
  const script: Step[] = [];
  const seen: any[] = [];
  const fake = {
    name: 'Attrappe', model: 'fake',
    create: async (params: any) => {
      seen.push({ ...params, messages: [...params.messages] });
      const step = script.shift();
      if (!step) throw new Error('kein Schritt mehr im Skript');
      const r = step(params.messages);
      return { id: 'msg', type: 'message', role: 'assistant', model: 'fake', stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 20 }, ...r } as any;
    },
  };
  const toolUse = (name: string, input: unknown, id = 'tu_' + Math.random().toString(16).slice(2)) =>
    ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' });
  const say = (text: string) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
  let ai: FastifyInstance;
  const as = (c: { cookie: string }) => async (method: string, url: string, payload?: unknown) => {
    const r = await ai.inject({ method: method as never, url, payload: payload as never, headers: { cookie: c.cookie } });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };

  beforeAll(async () => {
    const { buildApp } = await import('../src/app.js');
    ai = await buildApp({ sql, authRateLimit: 10_000, pushSender: fakeSender, aiProvider: fake as never });
  });
  afterAll(async () => { await ai.close(); });

  it('Zusammenfassung: mit/ohne Anhänge, gespeichert und nur bei Änderungen neu (Kosten)', async () => {
    const a = await user(app, 'Summa');
    const call = as(a);
    const ws = a.workspaces.privat;
    const c = (await a.post('/api/cases', { workspaceId: ws, title: 'Hausratversicherung' })).body;
    await a.post(`/api/cases/${c.id}/notes`, { body: 'Schaden gemeldet, Fotos geschickt' });
    const m = multipart({ workspaceId: ws, caseId: c.id }, [{ name: 'brief.txt', data: Buffer.from('Die Versicherung zahlt 480 Euro bis zum 20. Januar.') }]);
    expect((await ai.inject({ method: 'POST', url: '/api/documents', headers: { cookie: a.cookie, ...m.headers }, payload: m.payload })).statusCode).toBe(201);

    script.push(() => say('Stand: Schaden gemeldet, Antwort steht aus.'));
    const s1 = await call('POST', `/api/cases/${c.id}/summary`, { withAttachments: false });
    expect(s1.status).toBe(201);
    expect(s1.body.summary.text).toContain('Schaden gemeldet');
    const sent1 = JSON.stringify(seen.at(-1).messages);
    expect(sent1).toContain('Fotos geschickt');
    expect(sent1).not.toContain('480 Euro'); // ohne Anhänge: Inhalt der Anhänge nicht geschickt
    expect(seen.at(-1).tools).toBeUndefined();

    // erneut: gespeicherte Fassung, kein neuer KI-Aufruf
    const calls = seen.length;
    const again = await call('POST', `/api/cases/${c.id}/summary`, { withAttachments: false });
    expect(again.body.reused).toBe(true);
    expect(seen.length).toBe(calls);

    script.push(() => say('Die Versicherung zahlt 480 Euro bis 20. Januar.'));
    const s2 = await call('POST', `/api/cases/${c.id}/summary`, { withAttachments: true });
    expect(JSON.stringify(seen.at(-1).messages)).toContain('480 Euro');
    expect(s2.body.summary.withAttachments).toBe(true);

    // neuer Eintrag → als veraltet markiert
    await new Promise((r) => setTimeout(r, 20));
    await a.post(`/api/cases/${c.id}/notes`, { body: 'Geld ist da' });
    expect((await call('GET', `/api/cases/${c.id}/summary?withAttachments=false`)).body.summary.outdated).toBe(true);
    // Zusammenfassen ändert nichts an der Aufgabe
    expect((await a.get(`/api/cases/${c.id}`)).body.version).toBe(c.version);
    const b = await user(app, 'SummaFremd');
    expect((await as(b)('POST', `/api/cases/${c.id}/summary`, {})).status).toBe(404);
  });

  it('Durchsprache der nächsten Tage: Themenwahl, Wiedervorlage-Vorschlag erst nach Freigabe', async () => {
    const a = await user(app, 'Sekr');
    const call = as(a);
    const ws = a.workspaces.privat;
    const near = (await a.post('/api/cases', { workspaceId: ws, title: 'Angebot Dach', followUpAt: days(2), followUpKind: 'email' })).body;
    const far = (await a.post('/api/cases', { workspaceId: ws, title: 'Urlaub planen', followUpAt: days(12) })).body;
    const t3 = (await call('GET', '/api/assistant/review-topics?days=3')).body.map((t: any) => t.title);
    expect(t3).toContain('Angebot Dach');
    expect(t3).not.toContain('Urlaub planen');
    expect((await call('GET', '/api/assistant/review-topics?days=14')).body.map((t: any) => t.title)).toContain('Urlaub planen');
    expect((await call('GET', '/api/assistant/review-topics?days=5')).status).toBe(400);

    script.push(
      (msgs) => {
        const first = msgs[0].content[0].text;
        expect(first).toContain('Angebot Dach');
        expect(first).toContain(near.id);
        expect(first).not.toContain('Urlaub planen');
        return say('Fangen wir an: Beim Angebot fürs Dach steht übermorgen eine E-Mail an. Gibt es Neues?');
      },
    );
    const r = await call('POST', '/api/assistant/review', { days: 3, caseIds: [near.id] });
    expect(r.status).toBe(201);
    expect(r.body.text).toContain('Dach');
    script.push(
      () => toolUse('vorschlag_wiedervorlage_aufgabe', { vorgang_id: near.id, wiedervorlage_am: days(5), art: 'rueckfrage', notiz: 'Dachdecker anrufen', begruendung: 'Noch keine Antwort' }),
      () => say('Ich habe eine Rückfrage in fünf Tagen vorgeschlagen.'),
    );
    const r2 = await call('POST', `/api/assistant/conversations/${r.body.conversationId}/messages`, { text: 'Noch keine Antwort bekommen.' });
    expect(r2.body.proposals[0].summary).toContain('Rückfrage für „Angebot Dach“');
    expect((await a.get(`/api/cases/${near.id}`)).body.followUpKind).toBe('email'); // unverändert bis zur Freigabe
    await call('POST', `/api/assistant/proposals/${r2.body.proposals[0].id}/approve`);
    const after = (await a.get(`/api/cases/${near.id}`)).body;
    expect(after).toMatchObject({ followUpKind: 'rueckfrage', followUpNote: 'Dachdecker anrufen' });
    const h = (await a.get(`/api/cases/${near.id}/history`)).body;
    expect(h.find((e: any) => e.action === 'update' && e.origin === 'ki')).toBeTruthy();
    void far;
  });

  it('Gesprächsmodus: Antwort kommt als Datenstrom, mit Werkzeugen, kurzer Gesprächsstil, Verlauf gespeichert', async () => {
    const a = await user(app, 'Talk');
    const call = as(a);
    const conv = (await call('POST', '/api/assistant/conversations')).body;
    const sse = async (text: string) => {
      const r = await ai.inject({ method: 'POST', url: `/api/assistant/conversations/${conv.id}/messages/stream`, payload: { text }, headers: { cookie: a.cookie } });
      expect(r.headers['content-type']).toContain('text/event-stream');
      return r.body.split('\n\n').filter(Boolean).map((l: string) => JSON.parse(l.replace(/^data: /, '')));
    };
    script.push(() => toolUse('aufgabenliste', {}), () => say('Du hast heute nichts Dringendes. Möchtest du etwas planen?'));
    const ev = await sse('Was steht heute an?');
    const deltas = ev.filter((e: any) => e.t === 'delta').map((e: any) => e.text).join('');
    expect(deltas).toBe('Du hast heute nichts Dringendes. Möchtest du etwas planen?');
    expect(ev.at(-1)).toMatchObject({ t: 'done', text: deltas });
    const last = seen.at(-1);
    expect(JSON.stringify(last.messages[0])).toContain('Gesprächsmodus');
    const saved = (await call('GET', `/api/assistant/conversations/${conv.id}`)).body;
    expect(saved.messages.map((m: any) => m.displayText)).toEqual(['Was steht heute an?', deltas]); // Hinweis nicht sichtbar
    // Fehler der KI kommen als Ereignis, nichts halb gespeichert
    script.push(() => { throw new Error('kaputt'); });
    const err = await sse('Noch was?');
    expect(err.at(-1)).toMatchObject({ t: 'error', error: 'ai_failed' });
    expect((await call('GET', `/api/assistant/conversations/${conv.id}`)).body.messages).toHaveLength(2);
    // Fremdes Gespräch: normale 404 vor dem Datenstrom
    const b = await user(app, 'Fremd');
    const r = await ai.inject({ method: 'POST', url: `/api/assistant/conversations/${conv.id}/messages/stream`, payload: { text: 'x' }, headers: { cookie: b.cookie } });
    expect(r.statusCode).toBe(404);
  });

  it('ohne eingerichteten Anbieter bleibt die Assistentin aus, der Rest funktioniert', async () => {
    const a = await user(app, 'OhneKi');
    expect((await a.get('/api/assistant/status')).body.enabled).toBe(false);
    const c = await a.post('/api/assistant/conversations');
    expect((await a.post(`/api/assistant/conversations/${c.body.id}/messages`, { text: 'Hallo' })).status).toBe(503);
  });

  it('liest mit den Rechten der Person und ändert erst nach Freigabe (Herkunft KI)', async () => {
    const a = await user(app, 'Kira');
    const call = as(a);
    const ws = a.workspaces.privat;
    const kase = (await a.post('/api/cases', { workspaceId: ws, title: 'Heizungswartung' })).body;
    script.push(
      () => toolUse('vorgaenge_auflisten', {}),
      (msgs) => {
        const result = msgs.at(-1).content[0];
        expect(result.type).toBe('tool_result');
        expect(result.content).toContain('Heizungswartung');
        return toolUse('vorschlag_aufgabe_anlegen', {
          arbeitsbereich_id: ws, vorgang_id: kase.id, titel: 'Monteur anrufen', faellig_am: days(2), begruendung: 'Wartung steht an',
        });
      },
      (msgs) => {
        expect(msgs.at(-1).content[0].content).toContain('wartet auf Freigabe');
        return say('Ich habe vorgeschlagen, übermorgen den Monteur anzurufen.');
      },
    );
    const conv = (await call('POST', '/api/assistant/conversations')).body;
    const r = await call('POST', `/api/assistant/conversations/${conv.id}/messages`, { text: 'Was steht bei der Heizung an?' });
    expect(r.status).toBe(200);
    expect(r.body.text).toContain('Monteur');
    expect(r.body.proposals).toHaveLength(1);
    // Systemanweisung und Werkzeuge wurden mitgeschickt
    expect(JSON.stringify(seen.at(-1).system)).toContain('änderst selbst nie Daten');
    // Noch nichts angelegt
    const before = await a.get(`/api/cases/${kase.id}`);
    expect(before.body.tasks).toHaveLength(0);
    // Freigabe
    const ok = await call('POST', `/api/assistant/proposals/${r.body.proposals[0].id}/approve`);
    expect(ok.status).toBe(200);
    const after = await a.get(`/api/cases/${kase.id}`);
    expect(after.body.tasks.map((t: any) => t.title)).toEqual(['Monteur anrufen']);
    const [ev] = await sql`SELECT origin, approver_user_id, reason FROM change_events WHERE entity_id = ${after.body.tasks[0].id}`;
    expect(ev.origin).toBe('ki');
    expect(ev.approverUserId).toBe(a.id);
    expect(ev.reason).toMatch(/Vorschlag der Assistentin/);
    // Zweite Freigabe ist nicht möglich
    expect((await call('POST', `/api/assistant/proposals/${r.body.proposals[0].id}/approve`)).status).toBe(409);
    // Verlauf wird gespeichert und angezeigt
    const full = (await call('GET', `/api/assistant/conversations/${conv.id}`)).body;
    expect(full.messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    expect(full.proposals[0].status).toBe('ausgefuehrt');
    // Folgefrage schickt den gesamten bisherigen Verlauf (inkl. Werkzeugschritte) mit
    script.push(() => say('Gern.'));
    await call('POST', `/api/assistant/conversations/${conv.id}/messages`, { text: 'Danke' });
    expect(seen.at(-1).messages).toHaveLength(7);
  });

  it('fremde Daten und ungültige Vorschläge werden abgewiesen; Ablehnen ändert nichts', async () => {
    const a = await user(app, 'Kai');
    const b = await user(app, 'Fremd');
    const foreign = (await b.post('/api/cases', { workspaceId: b.workspaces.privat, title: 'Geheim' })).body;
    const call = as(a);
    script.push(
      () => toolUse('vorgang_lesen', { vorgang_id: foreign.id }),
      (msgs) => {
        expect(msgs.at(-1).content[0].content).toMatch(/^Fehler 40[34]/);
        return toolUse('vorschlag_notiz_hinzufuegen', { vorgang_id: foreign.id, text: 'x', begruendung: 'y' });
      },
      (msgs) => {
        expect(msgs.at(-1).content[0].is_error).toBe(true);
        return toolUse('vorschlag_vorgang_anlegen', { arbeitsbereich_id: a.workspaces.privat, titel: 'Steuer 2026', begruendung: 'neu' });
      },
      () => say('Erledigt.'),
    );
    const conv = (await call('POST', '/api/assistant/conversations')).body;
    const r = await call('POST', `/api/assistant/conversations/${conv.id}/messages`, { text: 'Test' });
    expect(r.body.proposals).toHaveLength(1);
    expect((await call('POST', `/api/assistant/proposals/${r.body.proposals[0].id}/reject`)).status).toBe(200);
    expect((await a.get('/api/cases')).body.some((c: any) => c.title === 'Steuer 2026')).toBe(false);
    // Vorschläge anderer Personen sind nicht freigebbar
    expect((await as(b)('POST', `/api/assistant/proposals/${r.body.proposals[0].id}/approve`)).status).toBe(404);
    // Gespräche anderer Personen sind nicht lesbar
    expect((await as(b)('GET', `/api/assistant/conversations/${conv.id}`)).status).toBe(404);
  });

  it('Wiedervorlage-Vorschlag ändert nie die verbindliche Frist', async () => {
    const a = await user(app, 'Frist');
    const t = (await a.post('/api/tasks', { workspaceId: a.workspaces.privat, title: 'Einspruch', dueAt: days(10), isHardDeadline: true, deadlineKind: 'rechtlich' })).body;
    const call = as(a);
    script.push(() => toolUse('vorschlag_wiedervorlage_setzen', { aufgabe_id: t.id, wiedervorlage_am: days(3), begruendung: 'Rechtzeitig vorbereiten' }), () => say('ok'));
    const conv = (await call('POST', '/api/assistant/conversations')).body;
    const r = await call('POST', `/api/assistant/conversations/${conv.id}/messages`, { text: 'Erinner mich' });
    await call('POST', `/api/assistant/proposals/${r.body.proposals[0].id}/approve`);
    const after = (await a.get(`/api/tasks/${t.id}`)).body;
    expect(after.dueAt).toBe(t.dueAt);
    expect(after.isHardDeadline).toBe(true);
    expect(after.followUpAt).not.toBeNull();
  });

  it('Tagesgrenze schützt vor Kosten; KI-Fehler werden verständlich gemeldet', async () => {
    const a = await user(app, 'Limit');
    const call = as(a);
    const conv = (await call('POST', '/api/assistant/conversations')).body;
    // Fehler des Anbieters: Skript leer → Ausnahme
    const err = await call('POST', `/api/assistant/conversations/${conv.id}/messages`, { text: 'Hallo' });
    expect(err.status).toBe(502);
    expect(err.body.message).toMatch(/nicht erreichbar/);
    // Verlauf bleibt sauber (keine halbe Nachricht)
    expect((await call('GET', `/api/assistant/conversations/${conv.id}`)).body.messages).toHaveLength(0);
    await sql`INSERT INTO ai_usage (user_id, day, input_tokens, output_tokens, requests) VALUES (${a.id}, current_date, 50000000, 0, 1)`;
    expect((await call('POST', `/api/assistant/conversations/${conv.id}/messages`, { text: 'Hallo' })).status).toBe(429);
  });
});

describe('To-do-Liste (Umbau Etappe 1 und 2)', () => {
  const upload = (cookie: string, fields: Record<string, string>, files: Array<{ name: string; data: Buffer }>) => {
    const m = multipart(fields, files);
    return app.inject({ method: 'POST', url: '/api/documents', headers: { cookie, ...m.headers }, payload: m.payload });
  };

  it('neue To-dos stehen oben, Reihenfolge per Verschieben, Erledigt wandert ins Archiv', async () => {
    const a = await user(app, 'Liste');
    const mk = async (title: string) => (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title })).body;
    const x = await mk('Erstes');
    const y = await mk('Zweites');
    const z = await mk('Drittes');
    const titles = async (s = 'offen') => (await a.get(`/api/todos?status=${s}`)).body.map((t: any) => t.title);
    expect(await titles()).toEqual(['Drittes', 'Zweites', 'Erstes']);

    expect((await a.post(`/api/todos/${x.id}/move`, { afterId: null })).status).toBe(200);
    expect(await titles()).toEqual(['Erstes', 'Drittes', 'Zweites']);
    await a.post(`/api/todos/${z.id}/move`, { afterId: y.id });
    expect(await titles()).toEqual(['Erstes', 'Zweites', 'Drittes']);
    // viele Verschiebungen auf dieselbe Lücke: Neu-Nummerierung hält die Reihenfolge
    for (let i = 0; i < 60; i++) {
      await a.post(`/api/todos/${i % 2 ? y.id : z.id}/move`, { afterId: x.id });
    }
    expect((await titles())[0]).toBe('Erstes');
    expect(await titles()).toHaveLength(3);
    const h = (await a.get(`/api/cases/${x.id}/history`)).body.map((e: any) => e.action);
    expect(h).toContain('reorder');

    const cur = (await a.get(`/api/cases/${y.id}`)).body;
    await a.post(`/api/cases/${y.id}/status`, { status: 'archiviert', version: cur.version });
    expect(await titles()).not.toContain('Zweites');
    expect(await titles('archiv')).toEqual(['Zweites']);

    const b = await user(app, 'Fremd');
    expect((await b.post(`/api/todos/${x.id}/move`, { afterId: null })).status).toBe(404);
  });

  it('Wiedervorlage mit Art löst neutrale Push-Erinnerung aus und endet beim Verschieben', async () => {
    const a = await user(app, 'WV');
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '00:00' });
    await a.post('/api/push/subscribe', {
      endpoint: 'https://web.push.apple.com/wv-1', keys: { p256dh: 'B'.repeat(40), auth: 'A'.repeat(16) }, deviceName: 'iPhone',
    });
    const c = (await a.post('/api/cases', {
      workspaceId: a.workspaces.privat, title: 'Steuerberater geheim', followUpAt: new Date(Date.now() - 60_000).toISOString(),
      followUpKind: 'rueckfrage', followUpNote: 'Belege nachfragen',
    })).body;
    expect(c).toMatchObject({ followUpKind: 'rueckfrage', followUpNote: 'Belege nachfragen' });
    expect((await a.patch(`/api/cases/${c.id}`, { version: c.version, followUpKind: 'unsinn' })).status).toBe(400);

    const now = new Date();
    await runReminderCycle(sql, fakeSender, now);
    await runReminderCycle(sql, fakeSender, new Date(now.getTime() + 60_000));
    const mine = pushLog.filter((p) => p.target.endpoint.endsWith('wv-1') && p.msg.url.startsWith('/todo/'));
    expect(mine).toHaveLength(1);
    expect(mine[0].msg.body).toBe('Eine Wiedervorlage ist fällig.');
    expect(mine[0].msg.url).toBe(`/todo/${c.id}`);
    expect(JSON.stringify(mine[0].msg)).not.toContain('geheim');

    const upd = await a.patch(`/api/cases/${c.id}`, { version: c.version, followUpAt: days(2), followUpKind: 'email' });
    expect(upd.status).toBe(200);
    await runReminderCycle(sql, fakeSender, new Date(now.getTime() + 120_000));
    const n = (await a.get('/api/notifications')).body.find((x: any) => x.kind === 'wiedervorlage');
    expect(n.resolvedAt).not.toBeNull();
    const h = (await a.get(`/api/cases/${c.id}/history`)).body;
    expect(h.some((e: any) => e.action === 'update' && e.after.followUpKind === 'email')).toBe(true);
  });

  it('Anhänge werden fest einem Dokumentationseintrag zugeordnet', async () => {
    const a = await user(app, 'Eintrag');
    const c = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Versicherung' })).body;
    const other = (await a.post('/api/cases', { workspaceId: a.workspaces.privat, title: 'Anderes' })).body;
    const n = (await a.post(`/api/cases/${c.id}/notes`, { body: 'Telefonat mit Versicherung, Unterlagen erhalten' })).body;
    expect(n.id).toBeTruthy();
    const pdf = await makePdf('Schreiben der Versicherung');
    const r = await upload(a.cookie, { workspaceId: a.workspaces.privat, caseId: c.id, noteId: n.id }, [{ name: 'brief.pdf', data: pdf }]);
    expect(r.statusCode).toBe(201);
    expect(r.json()[0].noteId).toBe(n.id);
    const wrong = await upload(a.cookie, { workspaceId: a.workspaces.privat, caseId: other.id, noteId: n.id }, [{ name: 'x.pdf', data: pdf }]);
    expect(wrong.statusCode).toBe(422);
    const b = await user(app, 'Fremd2');
    const foreign = await upload(b.cookie, { workspaceId: b.workspaces.privat, noteId: n.id }, [{ name: 'x.pdf', data: pdf }]);
    expect(foreign.statusCode).toBe(422);

    const cd = (await a.get(`/api/cases/${c.id}`)).body;
    expect(cd.documents).toHaveLength(1);
    expect(cd.documents[0].noteId).toBe(n.id);
    const list = (await a.get('/api/todos')).body.find((t: any) => t.id === c.id);
    expect(list).toMatchObject({ entryCount: 1, attachmentCount: 1 });
  });
});

describe('Überblick und Farbwelten (Umbau Etappe 3)', () => {
  it('zählt offene, fällige, liegengebliebene und erledigte Aufgaben', async () => {
    const a = await user(app, 'Blick');
    const w = a.workspaces.privat;
    const mk = async (title: string, extra = {}) => (await a.post('/api/cases', { workspaceId: w, title, ...extra })).body;
    await mk('Fällig', { followUpAt: new Date(Date.now() - 3600_000).toISOString() });
    await mk('Später', { followUpAt: days(5) });
    const alt = await mk('Ohne Termin');
    await sql`UPDATE cases SET updated_at = now() - interval '20 days', created_at = now() - interval '20 days' WHERE id = ${alt.id}`;
    const fertig = await mk('Fertig');
    await a.post(`/api/cases/${fertig.id}/status`, { status: 'archiviert', version: fertig.version });
    await a.patch('/api/settings', { openLimit: 2 });
    const o = (await a.get('/api/todos/overview')).body;
    expect(o).toMatchObject({ open: 3, overdue: 1, withoutFollowUp: 1, idle: 1, doneThisWeek: 1, openLimit: 2 });
    expect(o.weeks).toHaveLength(8);
    expect(o.weeks.at(-1)).toMatchObject({ done: 1, openAtEnd: 3 });
    expect(o.weeks.reduce((s: number, x: any) => s + x.created, 0)).toBe(4);
    expect(o.idleList[0].title).toBe('Ohne Termin');
    const b = await user(app, 'Blick2');
    expect((await b.get('/api/todos/overview')).body.open).toBe(0);
  });

  it('Farbwelt und Obergrenze werden gespeichert und geprüft', async () => {
    const a = await user(app, 'Farbe');
    expect((await a.get('/api/settings')).body).toMatchObject({ theme: 'klar', themeBackground: true, openLimit: null });
    const r = await a.patch('/api/settings', { theme: 'wald', themeBackground: false, openLimit: 15 });
    expect(r.body).toMatchObject({ theme: 'wald', themeBackground: false, openLimit: 15 });
    expect((await a.patch('/api/settings', { theme: 'pink-glitzer' })).status).toBe(400);
    expect((await a.patch('/api/settings', { openLimit: null })).body.openLimit).toBeNull();
  });
});

describe('Kalender-Abo (Umbau Etappe 5)', () => {
  it('liefert Wiedervorlagen und Fristen als ICS, neutral oder ausführlich; Link erneuerbar', async () => {
    const a = await user(app, 'Kal');
    const w = a.workspaces.privat;
    const c = (await a.post('/api/cases', { workspaceId: w, title: 'Scheidung Anwalt; geheim', followUpAt: days(2), followUpKind: 'rueckfrage', followUpNote: 'Kanzlei, anrufen' })).body;
    await a.post('/api/tasks', { workspaceId: w, caseId: c.id, title: 'Widerspruch einlegen', dueAt: days(9), isHardDeadline: true, deadlineKind: 'rechtlich' });
    expect((await a.get('/api/calendar')).body.active).toBe(false);
    const r = (await a.post('/api/calendar', {})).body;
    expect(r.webcal).toMatch(/^webcal:\/\/.+\/kalender\/[A-Za-z0-9_-]+\.ics$/);
    const path = new URL(r.url).pathname;
    const feed = await app.inject({ method: 'GET', url: path });
    expect(feed.statusCode).toBe(200);
    expect(feed.headers['content-type']).toContain('text/calendar');
    const body = feed.body;
    expect(body).toContain('BEGIN:VCALENDAR');
    expect(body.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(body).toContain('SUMMARY:Rückfrage (Organisationsassistent)');
    expect(body).toContain('SUMMARY:Frist (Organisationsassistent)');
    expect(body).toContain('TRIGGER:-P3D');
    expect(body).not.toContain('Scheidung'); // neutral: keine Inhalte
    expect(body.split('\r\n').every((l: string) => Buffer.byteLength(l) <= 75)).toBe(true);

    await a.patch('/api/calendar', { detailed: true });
    const detailed = (await app.inject({ method: 'GET', url: path })).body.replace(/\r\n /g, '');
    expect(detailed).toContain('SUMMARY:Rückfrage: Scheidung Anwalt\\; geheim');
    expect(detailed).toContain('Kanzlei\\, anrufen');

    // anderer Person: nichts; neuer Link macht alten ungültig; Abschalten
    const b = await user(app, 'Kal2');
    const rb = (await b.post('/api/calendar', {})).body;
    expect((await app.inject({ method: 'GET', url: new URL(rb.url).pathname })).body).not.toContain('VEVENT');
    const r2 = (await a.post('/api/calendar', {})).body;
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    await a.post('/api/calendar/delete', {});
    expect((await app.inject({ method: 'GET', url: new URL(r2.url).pathname })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/kalender/kurz.ics' })).statusCode).toBe(400);
  });
});

describe('Korrekturen aus der Prüfung vom 15.12.2026', () => {
  it('Aufgaben ohne Position (z. B. von der Assistentin) stehen oben und lassen sich genau platzieren', async () => {
    const a = await user(app, 'Ordnung');
    const w = a.workspaces.privat;
    const x = (await a.post('/api/cases', { workspaceId: w, title: 'Eins' })).body;
    const y = (await a.post('/api/cases', { workspaceId: w, title: 'Zwei' })).body;
    await a.post(`/api/todos/${x.id}/move`, { afterId: null }); // Eins, Zwei
    const [ki] = await sql<{ id: string }[]>`INSERT INTO cases (workspace_id, title, created_by) VALUES (${w}, 'Von KI', ${a.id}) RETURNING id`;
    const titles = async () => (await a.get('/api/todos')).body.map((t: any) => t.title);
    expect(await titles()).toEqual(['Von KI', 'Eins', 'Zwei']);
    await a.post(`/api/todos/${y.id}/move`, { afterId: ki.id });
    expect(await titles()).toEqual(['Von KI', 'Zwei', 'Eins']);
    await a.post(`/api/todos/${ki.id}/move`, { afterId: x.id });
    expect(await titles()).toEqual(['Zwei', 'Eins', 'Von KI']);
  });

  it('Reihenfolge gehört jeder Person selbst; Leser ändern nichts an den Aufgaben', async () => {
    const a = await user(app, 'OrdA');
    const r = await user(app, 'OrdLeser');
    const rEmail = (await r.get('/api/auth/me')).body.email;
    const shared = (await a.post('/api/workspaces', { name: 'Team-Reihenfolge', kind: 'gemeinsam' })).body;
    await a.post(`/api/workspaces/${shared.id}/members`, { email: rEmail, role: 'reader' });
    const p = (await a.post('/api/cases', { workspaceId: shared.id, title: 'P' })).body;
    const q = (await a.post('/api/cases', { workspaceId: shared.id, title: 'Q' })).body;
    const titles = async (who: typeof a) => (await who.get(`/api/todos?workspaceId=${shared.id}`)).body.map((t: any) => t.title);
    expect(await titles(a)).toEqual(['Q', 'P']);
    const before = (await sql`SELECT id, version, sort_key FROM cases WHERE workspace_id = ${shared.id} ORDER BY id`);
    expect((await r.post(`/api/todos/${p.id}/move`, { afterId: null })).status).toBe(200);
    expect(await titles(r)).toEqual(['P', 'Q']);
    expect(await titles(a)).toEqual(['Q', 'P']); // andere Person unberührt
    expect(await sql`SELECT id, version, sort_key FROM cases WHERE workspace_id = ${shared.id} ORDER BY id`).toEqual(before);
    expect(q.id).toBeTruthy();
  });

  it('Teilaufgaben in einer Aufgabe erinnern weiter, ohne Doppel zur Wiedervorlage', async () => {
    const a = await user(app, 'Teil');
    await a.patch('/api/settings', { quietStart: '00:00', quietEnd: '00:00' });
    const w = a.workspaces.privat;
    const at = new Date(Date.now() - 60_000).toISOString();
    const c = (await a.post('/api/cases', { workspaceId: w, title: 'Umzug', followUpAt: at })).body;
    const gleich = (await a.post('/api/tasks', { workspaceId: w, caseId: c.id, title: 'Gleich', dueAt: at })).body;
    const anders = (await a.post('/api/tasks', { workspaceId: w, caseId: c.id, title: 'Anders', dueAt: new Date(Date.now() - 120_000).toISOString() })).body;
    await runReminderCycle(sql, fakeSender, new Date());
    const n = (await sql`SELECT kind, task_id, url FROM notifications WHERE user_id = ${a.id}`);
    expect(n.filter((x: any) => x.kind === 'wiedervorlage')).toHaveLength(1);
    const faellig = n.filter((x: any) => x.kind === 'faellig');
    expect(faellig.map((x: any) => x.taskId)).toEqual([anders.id]);
    expect(faellig[0].url).toBe(`/todo/${c.id}`);
    expect(gleich.id).toBeTruthy();
  });

  it('Protokoll enthält den geheimen Kalender-Schlüssel nicht', async () => {
    const { maskUrl } = await import('../src/app.js');
    expect(maskUrl('/kalender/AbC_geheim-123.ics')).toBe('/kalender/***');
    expect(maskUrl('/api/search?q=Arzt')).toBe('/api/search');
  });
});

