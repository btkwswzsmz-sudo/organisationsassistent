import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ImapFlow } from 'imapflow';
import type { Sql } from '../src/db.js';
import { decryptSecret, encryptSecret, importRaw, isPrivateAddress } from '../src/mail.js';
import { makePdf, setup, user } from './helpers.js';

let app: FastifyInstance;
let sql: Sql;

beforeAll(async () => {
  process.env.MAIL_SECRET_KEY = 'test-schluessel-nur-fuer-tests';
  ({ app, sql } = await setup());
});
afterAll(async () => {
  await app.close();
  await sql.end();
});

/** Synthetische Test-Mail mit PDF-Anhang und einem nicht erlaubten Anhang. */
async function sampleMail(id: string, subject: string) {
  const pdf = (await makePdf('Rechnung Nr. 4711 – Testdaten')).toString('base64').replace(/(.{76})/g, '$1\r\n');
  return Buffer.from([
    'From: Erika Muster <erika@example.test>',
    'To: ablage@example.test',
    `Subject: ${subject}`,
    `Message-ID: <${id}@example.test>`,
    'Date: Mon, 14 Dec 2026 09:30:00 +0100',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="GRENZE"',
    '',
    '--GRENZE',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    'Hallo, anbei die Rechnung. Bitte bis Freitag prüfen.',
    '--GRENZE',
    'Content-Type: application/pdf; name="Rechnung.pdf"',
    'Content-Disposition: attachment; filename="Rechnung.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    pdf,
    '--GRENZE',
    'Content-Type: application/octet-stream; name="programm.exe"',
    'Content-Disposition: attachment; filename="programm.exe"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('MZ\x90\x00binär').toString('base64'),
    '--GRENZE--',
    '',
  ].join('\r\n'));
}

describe('E-Mail-Eingang (Umbau Etappe 5)', () => {
  it('verschlüsselt das Postfach-Passwort umkehrbar und nicht im Klartext', () => {
    const enc = encryptSecret('Geheimes-Kennwort-1');
    expect(enc).not.toContain('Geheimes');
    expect(decryptSecret(enc)).toBe('Geheimes-Kennwort-1');
    expect(encryptSecret('Geheimes-Kennwort-1')).not.toBe(enc); // zufälliger IV
    const [v, iv, tag, data] = enc.split(':');
    const kaputt = [v, iv, tag, Buffer.from('x' + data).toString()].join(':');
    expect(() => decryptSecret(kaputt)).toThrow();
  });

  it('übernimmt Mail mit geprüften Anhängen; Zuordnung als Eintrag mit festen Anhängen; keine Doppelten', async () => {
    const a = await user(app, 'Mia');
    const ws = a.workspaces.geschaeftlich;
    const id = await importRaw(sql, { userId: a.id, workspaceId: ws }, await sampleMail('m1', 'Rechnung Dezember'), 'x');
    expect(id).toBeTruthy();
    expect(await importRaw(sql, { userId: a.id, workspaceId: ws }, await sampleMail('m1', 'Rechnung Dezember'), 'x')).toBeNull();

    const list = (await a.get('/api/mail')).body;
    expect(list).toHaveLength(1);
    expect(list[0].subject).toBe('Rechnung Dezember');
    expect(list[0].body).toContain('bis Freitag');
    expect(list[0].skipped).toContain('programm.exe');
    const names = list[0].attachments.map((d: { name: string }) => d.name).sort();
    expect(names).toEqual(['E-Mail Rechnung Dezember.eml', 'Rechnung.pdf']);
    expect((await a.get('/api/mail/count')).body.neu).toBe(1);
    // Vor der Zuordnung nicht in der allgemeinen Dokumentenliste
    expect((await a.get('/api/documents')).body).toHaveLength(0);

    const c = (await a.post('/api/cases', { workspaceId: ws, title: 'Buchhaltung' })).body;
    const r = await a.post(`/api/mail/${id}/assign`, { caseId: c.id });
    expect(r.status).toBe(200);
    const detail = (await a.get(`/api/cases/${c.id}`)).body;
    const note = detail.notes.find((n: { kind: string }) => n.kind === 'email');
    expect(note.body).toContain('E-Mail von Erika Muster');
    expect(note.body).toContain('Betreff: Rechnung Dezember');
    const docs = (await a.get(`/api/documents?caseId=${c.id}`)).body;
    expect(docs).toHaveLength(2);
    expect(docs.every((d: { noteId: string }) => d.noteId === note.id)).toBe(true);
    const pdf = docs.find((d: { name: string }) => d.name === 'Rechnung.pdf');
    expect((await app.inject({ method: 'GET', url: `/api/documents/${pdf.id}/file`, headers: { cookie: a.cookie } })).statusCode).toBe(200);
    const hist = (await a.get(`/api/cases/${c.id}/history`)).body;
    expect(hist.some((h: { reason: string }) => h.reason === 'E-Mail zugeordnet')).toBe(true);
    // Zweites Mal geht nicht
    expect((await a.post(`/api/mail/${id}/assign`, { caseId: c.id })).status).toBe(409);
    expect((await a.get('/api/mail/count')).body.neu).toBe(0);
  });

  it('neue Aufgabe aus Mail, Verwerfen löscht Anhänge, fremde Mails und Aufgaben sind tabu', async () => {
    const a = await user(app, 'Nils');
    const b = await user(app, 'Olga');
    const ws = a.workspaces.privat;
    const m2 = await importRaw(sql, { userId: a.id, workspaceId: ws }, await sampleMail('m2', 'Kündigung Fitnessstudio'), 'x');
    const m3 = await importRaw(sql, { userId: a.id, workspaceId: ws }, await sampleMail('m3', 'Werbung'), 'x');

    // Olga darf Nils' Mails weder sehen noch zuordnen; Nils nicht in Olgas Aufgabe
    expect((await b.get('/api/mail')).body).toHaveLength(0);
    const fremd = (await b.post('/api/cases', { workspaceId: b.workspaces.privat, title: 'Olgas Aufgabe' })).body;
    expect((await b.post(`/api/mail/${m2}/new-case`, {})).status).toBe(404);
    expect((await a.post(`/api/mail/${m2}/assign`, { caseId: fremd.id })).status).toBe(404);

    const r = await a.post(`/api/mail/${m2}/new-case`, {});
    expect(r.status).toBe(201);
    const todos = (await a.get('/api/todos')).body;
    expect(todos[0].title).toBe('Kündigung Fitnessstudio');
    expect(todos[0].attachmentCount).toBe(2);

    const before = (await sql`SELECT count(*)::int AS n FROM documents WHERE mail_id = ${m3!}`)[0].n;
    expect(before).toBe(2);
    expect((await a.post(`/api/mail/${m3}/discard`)).status).toBe(200);
    expect((await sql`SELECT count(*)::int AS n FROM documents WHERE mail_id = ${m3!}`)[0].n).toBe(0);
    const [row] = await sql`SELECT status, body FROM mail_messages WHERE id = ${m3!}`;
    expect(row).toEqual({ status: 'verworfen', body: '' });
    // Verworfene Mail wird nicht erneut übernommen
    expect(await importRaw(sql, { userId: a.id, workspaceId: ws }, await sampleMail('m3', 'Werbung'), 'x')).toBeNull();
  });

  it('Postfach einrichten prüft die Verbindung und speichert das Passwort nur verschlüsselt', async () => {
    const a = await user(app, 'Paul');
    const ws = a.workspaces.privat;
    expect((await a.get('/api/mail/account')).body).toEqual({ available: true, account: null });
    const bad = await a.patch('/api/mail/account', {});
    expect(bad.status).toBe(404); // nur PUT
    const r = await app.inject({
      method: 'PUT', url: '/api/mail/account', headers: { cookie: a.cookie },
      payload: { host: '127.0.0.1', port: 1, username: 'x', password: 'y', workspaceId: ws },
    });
    expect(r.statusCode).toBe(422);
    // Server im eigenen Netz (localhost, private Adressen) sind gesperrt; keine technischen Fehlertexte
    expect(r.json().message).toMatch(/nicht erlaubt/);
    const fremd = await app.inject({
      method: 'PUT', url: '/api/mail/account', headers: { cookie: a.cookie },
      payload: { host: 'imap.example.test', username: 'x', password: 'y', workspaceId: '00000000-0000-4000-8000-000000000000' },
    });
    expect(fremd.statusCode).toBe(404);
  });

  // Ende-zu-Ende gegen einen echten IMAP-Server (lokaler Dovecot), nur wenn MAIL_TEST_IMAP gesetzt ist:
  // MAIL_TEST_IMAP=127.0.0.1:10993:benutzer:passwort
  const imap = process.env.MAIL_TEST_IMAP?.split(':');
  it.skipIf(!imap)('holt Mails per IMAP ab, markiert sie gelesen und löscht nichts', async () => {
    const [host, port, username, password] = imap!;
    process.env.MAIL_TLS_INSECURE = '1';
    process.env.MAIL_ALLOW_PRIVATE_HOSTS = '1'; // lokaler Test-Mailserver
    const box = new ImapFlow({ host, port: Number(port), secure: true, auth: { user: username, pass: password }, logger: false, tls: { rejectUnauthorized: false } });
    await box.connect();
    await box.mailboxOpen('INBOX');
    if (box.mailbox && box.mailbox.exists) await box.messageDelete('1:*');
    const stamp = Date.now();
    await box.append('INBOX', await sampleMail(`imap-a-${stamp}`, 'Per IMAP eins'));
    await box.append('INBOX', await sampleMail(`imap-b-${stamp}`, 'Per IMAP zwei'));

    const a = await user(app, 'Quirin');
    const put = await app.inject({
      method: 'PUT', url: '/api/mail/account', headers: { cookie: a.cookie },
      payload: { host, port: Number(port), username, password, workspaceId: a.workspaces.privat },
    });
    expect(put.statusCode).toBe(200);
    const [stored] = await sql`SELECT password_enc FROM mail_accounts WHERE user_id = ${a.id}`;
    expect(stored.passwordEnc).not.toContain(password);
    const acc = (await a.get('/api/mail/account')).body.account;
    expect(acc.passwordEnc).toBeUndefined();

    expect((await a.post('/api/mail/check')).body.imported).toBe(2);
    expect((await a.post('/api/mail/check')).body.imported).toBe(0); // nichts doppelt
    await box.append('INBOX', await sampleMail(`imap-c-${stamp}`, 'Per IMAP drei'));
    expect((await a.post('/api/mail/check')).body.imported).toBe(1);
    const subjects = (await a.get('/api/mail')).body.map((m: { subject: string }) => m.subject).sort();
    expect(subjects).toEqual(['Per IMAP drei', 'Per IMAP eins', 'Per IMAP zwei']);

    // Passwort beim Ändern weglassen = bisheriges behalten
    const keep = await app.inject({
      method: 'PUT', url: '/api/mail/account', headers: { cookie: a.cookie },
      payload: { host, port: Number(port), username, password: '', workspaceId: a.workspaces.geschaeftlich },
    });
    expect(keep.statusCode).toBe(200);

    await box.mailboxClose();
    const status = await box.status('INBOX', { messages: true, unseen: true });
    expect(status.messages).toBe(3); // Abruf löscht nichts
    expect(status.unseen).toBe(0);   // als gelesen markiert

    // Verwerfen löscht auf dem Mailserver, auch eine Kopie im Papierkorb; andere Mails bleiben
    const trash = (await box.list()).find((x) => x.name === 'Trash') ? 'Trash' : (await box.mailboxCreate('Trash')).path;
    await box.append(trash, await sampleMail(`imap-b-${stamp}`, 'Per IMAP zwei'));
    await box.append(trash, await sampleMail(`fremd-${stamp}`, 'Andere Mail im Papierkorb'));
    const zwei = (await a.get('/api/mail')).body.find((m: { subject: string }) => m.subject === 'Per IMAP zwei');
    const d = await a.post(`/api/mail/${zwei.id}/discard`);
    expect(d.body).toEqual({ ok: true, serverDeleted: true });
    expect((await box.status('INBOX', { messages: true })).messages).toBe(2);
    expect((await box.status(trash, { messages: true })).messages).toBe(1);
    await box.mailboxOpen('INBOX');
    const left = [];
    for await (const msg of box.fetch('1:*', { envelope: true })) left.push(msg.envelope!.subject);
    expect(left.sort()).toEqual(['Per IMAP drei', 'Per IMAP eins']);
    await box.mailboxClose();
    await box.mailboxDelete(trash);
    const [row] = await sql`SELECT server_delete FROM mail_messages WHERE id = ${zwei.id}`;
    expect(row.serverDelete).toBe('erledigt');
    await box.logout();

    const wrong = await app.inject({
      method: 'PUT', url: '/api/mail/account', headers: { cookie: a.cookie },
      payload: { host, port: Number(port), username, password: 'falsch', workspaceId: a.workspaces.privat },
    });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().message).toMatch(/Anmeldung/);
  });

  it('Prüfung 15.12.: Null-Zeichen blockieren den Abruf nicht, Text liegt nach Zuordnung nur im Eintrag', async () => {
    const a = await user(app, 'Paula');
    const ws = a.workspaces.privat;
    const raw = Buffer.from([
      'From: Test <t@example.test>', 'To: ablage@example.test', 'Subject: Mit Null\u0000zeichen',
      'Message-ID: <nul-1@example.test>', 'Content-Type: text/plain; charset=utf-8', '', 'Text mit \u0000 darin', '',
    ].join('\r\n'));
    const id = await importRaw(sql, { userId: a.id, workspaceId: ws }, raw, 'x');
    expect(id).toBeTruthy();
    const [m] = await sql`SELECT subject, body FROM mail_messages WHERE id = ${id!}`;
    expect(m.body).toContain('Text mit');
    expect(m.subject).not.toContain('\u0000');

    const c = (await a.post('/api/cases', { workspaceId: ws, title: 'Ablage' })).body;
    expect((await a.post(`/api/mail/${id}/assign`, { caseId: c.id })).status).toBe(200);
    expect((await sql`SELECT body FROM mail_messages WHERE id = ${id!}`)[0].body).toBe('');
    const assigned = (await a.get('/api/mail?status=zugeordnet')).body;
    expect(assigned[0].body).toContain('Text mit'); // aus dem Eintrag
  });

  it('Prüfung 15.12.: gesperrte Adressen für Mailserver', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.20.0.1', '169.254.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ['85.215.1.1', '2a01:4f8::1', '172.32.0.1']) expect(isPrivateAddress(ip)).toBe(false);
  });

  it('Prüfung 15.12.: nicht zugeordnete Mail-Anhänge bleiben im gemeinsamen Bereich privat', async () => {
    const a = await user(app, 'Rosa');
    const b = await user(app, 'Sven');
    const [shared] = await sql<{ id: string }[]>`INSERT INTO workspaces (name, kind, created_by) VALUES ('Gemeinsam Test', 'gemeinsam', ${a.id}) RETURNING id`;
    await sql`INSERT INTO memberships (workspace_id, user_id, role) VALUES (${shared.id}, ${a.id}, 'owner'), (${shared.id}, ${b.id}, 'editor')`;
    const id = await importRaw(sql, { userId: a.id, workspaceId: shared.id }, await sampleMail('geteilt-1', 'Privat im Team'), 'x');
    const [doc] = await sql<{ id: string }[]>`SELECT id FROM documents WHERE mail_id = ${id!} AND name = 'Rechnung.pdf'`;
    const get = (who: typeof a) => app.inject({ method: 'GET', url: `/api/documents/${doc.id}/file`, headers: { cookie: who.cookie } });
    expect((await get(b)).statusCode).toBe(404);
    expect((await get(a)).statusCode).toBe(200);
    expect((await b.patch(`/api/documents/${doc.id}`, { version: 1, name: 'x' })).status).toBe(404);
    const ex = await b.get('/api/me/export');
    expect(ex.status).toBe(200);
    const exp = JSON.stringify(ex.body);
    expect(exp).toContain('dokumente');
    expect(exp).not.toContain('Rechnung Nr. 4711');
  });
});
