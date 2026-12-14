import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Sql } from '../src/db.js';
import { makePdf, multipart, setup, user } from './helpers.js';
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
    expect(s.reasons.join(' ')).toMatch(/verbindlichen Frist/);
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
