import { lookup } from 'node:dns/promises';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type { Sql } from './db.js';
import { detectType, extractText, htmlToText, scan } from './filecheck.js';
import { localStore } from './storage.js';

/**
 * E-Mail-Abruf (Etappe 5, Teil 2): liest ein eigenes Postfach per IMAP (nur lesend, markiert als gelesen,
 * löscht nichts) und legt neue Mails im „E-Mail-Eingang“ der App ab. Die Person entscheidet je Mail,
 * ob sie Eintrag einer Aufgabe, neue Aufgabe oder verworfen wird.
 */

// ---------- Passwort verschlüsseln (AES-256-GCM, Schlüssel nur in der Umgebung) ----------
function key(): Buffer | null {
  const k = process.env.MAIL_SECRET_KEY;
  if (!k) return null;
  return createHash('sha256').update(k).digest(); // beliebig lange Zeichenkette → 32 Byte
}
export const mailConfigured = () => !!key();

export function encryptSecret(plain: string): string {
  const k = key();
  if (!k) throw new Error('MAIL_SECRET_KEY fehlt');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}
export function decryptSecret(stored: string): string {
  const k = key();
  if (!k) throw new Error('MAIL_SECRET_KEY fehlt');
  const [v, iv, tag, enc] = stored.split(':');
  if (v !== 'v1') throw new Error('Unbekanntes Format');
  const d = createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}

export interface MailAccount {
  userId: string; workspaceId: string; host: string; port: number; secure: boolean; username: string;
  passwordEnc: string; folder: string; uidvalidity: string | null; lastUid: string;
}

const MAX_MAIL_BYTES = 30 * 1024 * 1024;
/** PostgreSQL lehnt Null-Zeichen in Text ab; eine einzige solche Mail darf den Abruf nicht blockieren. */
const clean = (s: string) => s.replace(/\u0000/g, '');

/** Mailserver im eigenen Netz (localhost, private Adressen) sind nicht erlaubt. */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '');
  if (v.includes(':')) return v === '::1' || v === '::' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
  const [a, b] = v.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
async function hostAllowed(host: string): Promise<boolean> {
  if (process.env.MAIL_ALLOW_PRIVATE_HOSTS === '1') return true; // nur für lokale Tests
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.length > 0 && !addrs.some((x) => isPrivateAddress(x.address));
  } catch {
    return true; // nicht auflösbar: die Verbindung scheitert ohnehin mit „nicht gefunden“
  }
}
const MAX_PER_RUN = 50;

export function imapClient(a: { host: string; port: number; secure: boolean; username: string; password: string }) {
  return new ImapFlow({
    host: a.host, port: a.port, secure: a.secure, auth: { user: a.username, pass: a.password },
    logger: false, socketTimeout: 60_000, connectionTimeout: 20_000,
    tls: { rejectUnauthorized: process.env.MAIL_TLS_INSECURE !== '1' }, // nur für lokale Tests abschaltbar
  });
}

/** Verbindung testen (beim Speichern der Zugangsdaten). Liefert null oder eine verständliche Fehlermeldung. */
export async function testConnection(a: { host: string; port: number; secure: boolean; username: string; password: string; folder: string }) {
  if (!(await hostAllowed(a.host))) {
    return { ok: false as const, error: 'Diese Serveradresse ist nicht erlaubt – bitte die Adresse des Mail-Anbieters eingeben' };
  }
  const client = imapClient(a);
  try {
    await client.connect();
    const box = await client.mailboxOpen(a.folder, { readOnly: true });
    return { ok: true as const, messages: box.exists };
  } catch (e) {
    const err = e as { authenticationFailed?: boolean; code?: string; message?: string };
    const msg = err.authenticationFailed ? 'Anmeldung am Postfach fehlgeschlagen – Benutzername oder Passwort prüfen'
      : err.code === 'ENOTFOUND' ? 'Mailserver nicht gefunden – Adresse prüfen'
      : err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' ? 'Mailserver nicht erreichbar – Adresse und Port prüfen'
      : /mailbox|folder|nonexistent|not exist/i.test(err.message ?? '') ? 'Ordner im Postfach nicht gefunden – Ordnername prüfen'
      : 'Verbindung fehlgeschlagen – Adresse, Port und Verschlüsselung prüfen';
    return { ok: false as const, error: msg };
  } finally {
    await client.logout().catch(() => client.close());
  }
}

const fmtAddr = (a: ParsedMail['from']) =>
  (a?.value ?? []).map((v) => (v.name ? `${v.name} <${v.address ?? ''}>` : v.address ?? '')).join(', ');

/** Eine Rohmail übernehmen: Text, Anhänge (geprüft) und die Originalmail (.eml) speichern. */
export interface ImapRef { folder: string; uidvalidity: string; uid: number }

export async function importRaw(sql: Sql, account: { userId: string; workspaceId: string }, raw: Buffer, fallbackId: string, ref?: ImapRef) {
  const m: ParsedMail = await simpleParser(raw);
  const messageId = clean(m.messageId ?? '').trim().slice(0, 900) || `<${fallbackId}@ohne-id>`;
  const [exists] = await sql`SELECT 1 FROM mail_messages WHERE user_id = ${account.userId} AND message_id = ${messageId}`;
  if (exists) return null;
  const body = clean((m.text?.trim() || htmlToText(String(m.html || ''))).slice(0, 200_000));
  const files: Array<{ name: string; data: Buffer; mime: string; status: string; text: string }> = [];
  const skipped: string[] = [];
  for (const att of m.attachments ?? []) {
    if (att.related && att.contentDisposition !== 'attachment') continue; // eingebettete Logos o. Ä.
    const name = (att.filename || 'Anhang').slice(0, 200);
    try {
      const mime = await detectType(att.content, name);
      const status = await scan(att.content);
      if (status === 'infiziert') { skipped.push(`„${name}“ wurde als Schadsoftware erkannt und nicht übernommen`); continue; }
      files.push({ name: clean(name), data: att.content, mime, status, text: clean(await extractText(att.content, mime)) });
    } catch {
      skipped.push(`„${name}“ hat einen nicht unterstützten Dateityp und wurde nicht übernommen`);
    }
  }
  const subject = clean(m.subject ?? '').slice(0, 500);
  const original = { name: `E-Mail ${subject.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 80).trim() || 'ohne Betreff'}.eml`, data: raw, mime: 'message/rfc822', status: await scan(raw), text: '' };
  const stored: string[] = [];
  try {
    return await sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO mail_messages (user_id, workspace_id, message_id, from_addr, to_addr, subject, sent_at, body, skipped,
          imap_folder, imap_uidvalidity, imap_uid)
        VALUES (${account.userId}, ${account.workspaceId}, ${messageId}, ${clean(fmtAddr(m.from)).slice(0, 500)},
          ${clean(Array.isArray(m.to) ? m.to.map((t) => t.text).join(', ') : m.to?.text ?? '').slice(0, 1000)},
          ${subject}, ${m.date && !isNaN(m.date.getTime()) ? m.date : null}, ${body}, ${clean(skipped.join('\n'))},
          ${ref?.folder ?? null}, ${ref?.uidvalidity ?? null}, ${ref?.uid ?? null})
        ON CONFLICT (user_id, message_id) DO NOTHING RETURNING id`;
      if (!row) return null;
      for (const f of [...files, ...(original.status === 'infiziert' ? [] : [original])]) {
        const k = await localStore.put(f.data);
        stored.push(k);
        await tx`
          INSERT INTO documents (workspace_id, mail_id, name, original_name, category, mime_type, size_bytes, sha256, storage_key,
            scan_status, extracted_text, uploaded_by)
          VALUES (${account.workspaceId}, ${row.id}, ${f.name}, ${f.name}, 'E-Mail', ${f.mime}, ${f.data.length},
            ${createHash('sha256').update(f.data).digest('hex')}, ${k}, ${f.status}, ${f.text}, ${account.userId})`;
      }
      return row.id;
    });
  } catch (e) {
    for (const k of stored) await localStore.remove(k).catch(() => {});
    throw e;
  }
}

/** Hinweis-Eintrag für eine Mail, die nicht übernommen werden konnte (zu groß oder nicht lesbar). */
async function importPlaceholder(sql: Sql, a: { userId: string; workspaceId: string }, env: { messageId?: string; subject?: string; from?: Array<{ name?: string; address?: string }>; date?: Date | string } | undefined,
  fallbackId: string, ref: ImapRef, note: string) {
  const messageId = clean(env?.messageId ?? '').trim().slice(0, 900) || `<${fallbackId}@ohne-id>`;
  const from = (env?.from ?? []).map((v) => (v.name ? `${v.name} <${v.address ?? ''}>` : v.address ?? '')).join(', ');
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO mail_messages (user_id, workspace_id, message_id, from_addr, subject, sent_at, body, skipped,
      imap_folder, imap_uidvalidity, imap_uid)
    VALUES (${a.userId}, ${a.workspaceId}, ${messageId}, ${clean(from).slice(0, 500)}, ${clean(env?.subject ?? '').slice(0, 500)},
      ${env?.date && !isNaN(new Date(env.date).getTime()) ? new Date(env.date) : null}, '', ${note},
      ${ref.folder}, ${ref.uidvalidity}, ${ref.uid})
    ON CONFLICT (user_id, message_id) DO NOTHING RETURNING id`;
  return !!row;
}

/** Neue Mails eines Postfachs abholen (seit der zuletzt übernommenen UID). */
export async function fetchMailbox(sql: Sql, a: MailAccount) {
  const client = imapClient({ ...a, password: decryptSecret(a.passwordEnc) });
  let imported = 0;
  await sql`UPDATE mail_accounts SET last_check_at = now() WHERE user_id = ${a.userId}`;
  try {
    await client.connect();
    const lock = await client.getMailboxLock(a.folder);
    try {
      const box = client.mailbox as { uidValidity: bigint; uidNext: number };
      const validity = String(box.uidValidity);
      let lastUid = a.uidvalidity === validity ? Number(a.lastUid) : 0;
      if (a.uidvalidity !== validity) {
        // Erster Abruf oder Postfach neu angelegt: alles übernehmen (Doppelte verhindert die Message-ID)
        await sql`UPDATE mail_accounts SET uidvalidity = ${validity}, last_uid = 0 WHERE user_id = ${a.userId}`;
      }
      const uids = ((await client.search({ uid: `${lastUid + 1}:*` }, { uid: true })) || [])
        .filter((u) => u > lastUid).sort((x, y) => x - y).slice(0, MAX_PER_RUN);
      for (const uid of uids) {
        const ref = { folder: a.folder, uidvalidity: validity, uid };
        const msg = await client.fetchOne(String(uid), { source: true, size: true, envelope: true }, { uid: true });
        if (msg && msg.source && (msg.size ?? msg.source.length) <= MAX_MAIL_BYTES) {
          try {
            const id = await importRaw(sql, a, msg.source, `${validity}-${uid}`, ref);
            if (id) imported++;
          } catch {
            // Eine fehlerhafte Mail darf den Abruf nicht dauerhaft blockieren: Hinweis ablegen und weitermachen.
            if (await importPlaceholder(sql, a, msg.envelope, `${validity}-${uid}`, ref,
              'Diese E-Mail konnte nicht gelesen werden. Bitte im Mailprogramm ansehen.')) imported++;
          }
          await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }).catch(() => {});
        } else if (msg) {
          if (await importPlaceholder(sql, a, msg.envelope, `${validity}-${uid}`, ref,
            'Diese E-Mail ist größer als 30 MB und wurde nicht übernommen. Bitte im Mailprogramm ansehen.')) imported++;
        }
        lastUid = uid;
        await sql`UPDATE mail_accounts SET last_uid = ${lastUid} WHERE user_id = ${a.userId}`;
      }
    } finally {
      lock.release();
    }
    await sql`UPDATE mail_accounts SET last_ok_at = now(), last_error = NULL WHERE user_id = ${a.userId}`;
  } catch (e) {
    const err = e as { authenticationFailed?: boolean; message?: string };
    const msg = err.authenticationFailed ? 'Anmeldung am Postfach fehlgeschlagen' : `Abruf fehlgeschlagen: ${err.message ?? 'unbekannt'}`;
    await sql`UPDATE mail_accounts SET last_error = ${msg} WHERE user_id = ${a.userId}`;
    throw e;
  } finally {
    await client.logout().catch(() => client.close());
  }
  return imported;
}

/** Alle eingerichteten Postfächer abrufen (Hintergrunddienst, alle paar Minuten). */
export async function fetchAllMailboxes(sql: Sql, log?: { warn: (o: unknown, m: string) => void }) {
  if (!mailConfigured()) return;
  const accounts = await sql<MailAccount[]>`SELECT * FROM mail_accounts WHERE enabled`;
  for (const a of accounts) {
    try { await deletePendingOnServer(sql, a); } catch (e) { log?.warn({ user: a.userId, err: (e as Error).message }, 'Löschen auf dem Mailserver fehlgeschlagen'); }
    try { await fetchMailbox(sql, a); } catch (e) { log?.warn({ user: a.userId, err: (e as Error).message }, 'E-Mail-Abruf fehlgeschlagen'); }
  }
}

export function startMailService(sql: Sql, log: { warn: (o: unknown, m: string) => void }) {
  const minutes = Math.max(1, Number(process.env.MAIL_CHECK_MINUTES ?? 5));
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await fetchAllMailboxes(sql, log); } finally { running = false; }
  };
  const t = setInterval(tick, minutes * 60_000);
  t.unref();
  setTimeout(tick, 30_000).unref();
  return () => clearInterval(t);
}

const TRASH_NAMES = /^(trash|papierkorb|gel(ö|oe)schte (objekte|elemente|nachrichten)|deleted( items| messages)?|bin)$/i;

/**
 * Verworfene E-Mails auch auf dem Mailserver endgültig löschen (Wunsch Norman): im abgerufenen Ordner
 * und – falls der Anbieter sie dorthin verschiebt – im Papierkorb („Gelöschte Objekte“). Gesucht wird über die
 * UID und zur Sicherheit über die Message-ID, damit nie eine andere Mail getroffen wird.
 */
export async function deletePendingOnServer(sql: Sql, a: MailAccount) {
  type Pending = { id: string; messageId: string; imapFolder: string | null; imapUidvalidity: string | null; imapUid: string | null };
  const pending = await sql<Pending[]>`
    SELECT id, message_id, imap_folder, imap_uidvalidity, imap_uid FROM mail_messages
    WHERE user_id = ${a.userId} AND server_delete = 'offen' ORDER BY decided_at LIMIT 100`;
  if (!pending.length) return 0;
  const client = imapClient({ ...a, password: decryptSecret(a.passwordEnc) });
  let done = 0;
  try {
    await client.connect();
    const boxes = await client.list();
    const trash = boxes.filter((b) => b.specialUse === '\\Trash' || TRASH_NAMES.test(b.name)).map((b) => b.path);
    const byFolder = new Map<string, Pending[]>();
    for (const p of pending) {
      const f = p.imapFolder ?? a.folder;
      byFolder.set(f, [...(byFolder.get(f) ?? []), p]);
    }
    const realId = (mid: string) => !mid.endsWith('@ohne-id>');
    const deleteIn = async (folder: string, p: Pending, useUid: boolean) => {
      const lock = await client.getMailboxLock(folder);
      try {
        const box = client.mailbox as { uidValidity: bigint };
        const uids = new Set<number>();
        if (useUid && p.imapUid && p.imapUidvalidity === String(box.uidValidity)) {
          // UID nur verwenden, wenn die Message-ID dazu passt
          const m = await client.fetchOne(String(p.imapUid), { envelope: true }, { uid: true });
          if (m && m.envelope && (m.envelope.messageId ?? '').trim() === p.messageId) uids.add(Number(p.imapUid));
        }
        if (realId(p.messageId)) {
          for (const u of (await client.search({ header: { 'message-id': p.messageId } }, { uid: true })) || []) uids.add(u);
        }
        if (uids.size) await client.messageDelete([...uids].join(','), { uid: true }); // \Deleted + EXPUNGE = endgültig
        return uids.size;
      } finally {
        lock.release();
      }
    };
    for (const [folder, list] of byFolder) {
      for (const p of list) {
        try {
          await deleteIn(folder, p, true);
          for (const t of trash) if (t !== folder) await deleteIn(t, p, false);
          await sql`UPDATE mail_messages SET server_delete = 'erledigt', server_delete_error = NULL WHERE id = ${p.id}`;
          done++;
        } catch (e) {
          await sql`UPDATE mail_messages SET server_delete_attempts = server_delete_attempts + 1,
            server_delete = CASE WHEN server_delete_attempts >= 9 THEN 'fehler' ELSE 'offen' END,
            server_delete_error = ${(e as Error).message.slice(0, 300)} WHERE id = ${p.id}`;
        }
      }
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
  return done;
}
