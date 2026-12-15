import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped, requireRole } from '../access.js';
import { HttpError } from '../errors.js';
import { recordChange } from '../history.js';
import { decryptSecret, deletePendingOnServer, encryptSecret, fetchMailbox, mailConfigured, testConnection, type MailAccount } from '../mail.js';
import { localStore } from '../storage.js';
import { idParams, uuid } from './util.js';

type MailRow = {
  id: string; userId: string; workspaceId: string; fromAddr: string; subject: string; sentAt: Date | null;
  body: string; status: 'neu' | 'zugeordnet' | 'verworfen';
};

const accountBody = z.object({
  host: z.string().trim().min(3).max(200).regex(/^[a-zA-Z0-9.-]+$/, 'Ungültige Serveradresse'),
  port: z.coerce.number().int().min(1).max(65535).default(993),
  secure: z.boolean().default(true),
  username: z.string().trim().min(1).max(300),
  /** Leer lassen = bisheriges Passwort behalten (nur beim Ändern). */
  password: z.string().max(500).default(''),
  folder: z.string().trim().min(1).max(200).default('INBOX'),
  workspaceId: uuid,
});

/**
 * E-Mail-Eingang (Etappe 5, Teil 2): Postfach einrichten, Mails ansehen und je Mail entscheiden:
 * als Eintrag zu einer Aufgabe, als neue Aufgabe oder verwerfen. Nichts wird automatisch zugeordnet.
 */
export async function mailRoutes(app: FastifyInstance) {
  const { sql } = app;

  const loadMail = async (id: string, userId: string) => {
    const [m] = await sql<MailRow[]>`SELECT * FROM mail_messages WHERE id = ${id} AND user_id = ${userId}`;
    if (!m) throw new HttpError(404, 'not_found', 'E-Mail nicht gefunden');
    if (m.status !== 'neu') throw new HttpError(409, 'already_done', 'Diese E-Mail wurde bereits bearbeitet');
    return m;
  };

  /** Offene Löschaufträge gelten nur für das bisherige Postfach – nie in einem anderen Postfach löschen. */
  const cancelPendingDeletes = (userId: string) => sql`
    UPDATE mail_messages SET server_delete = 'fehler', server_delete_error = 'Postfach gewechselt oder entfernt'
    WHERE user_id = ${userId} AND server_delete = 'offen'`;

  /** Mail im selben Schritt als bearbeitet markieren: zwei gleichzeitige Klicks ordnen nie doppelt zu. */
  const claim = async (tx: typeof sql, id: string) => {
    const [r] = await tx`SELECT id FROM mail_messages WHERE id = ${id} AND status = 'neu' FOR UPDATE`;
    if (!r) throw new HttpError(409, 'already_done', 'Diese E-Mail wurde bereits bearbeitet');
  };

  app.get('/api/mail/account', async (req) => {
    const [a] = await sql`
      SELECT host, port, secure, username, folder, workspace_id, enabled, last_check_at, last_ok_at, last_error
      FROM mail_accounts WHERE user_id = ${req.user.id}`;
    return { available: mailConfigured(), account: a ?? null };
  });

  app.put('/api/mail/account', async (req) => {
    if (!mailConfigured()) throw new HttpError(503, 'mail_off', 'Der E-Mail-Abruf ist auf dem Server noch nicht eingeschaltet');
    const body = accountBody.parse(req.body);
    await requireRole(sql, req.user.id, body.workspaceId, 'editor');
    const [existing] = await sql<{ passwordEnc: string; host: string; username: string }[]>`
      SELECT password_enc, host, username FROM mail_accounts WHERE user_id = ${req.user.id}`;
    let password = body.password;
    if (!password) {
      // Passwort nur behalten, wenn Server und Benutzername gleich bleiben
      if (!existing || existing.host !== body.host || existing.username !== body.username) {
        throw new HttpError(400, 'password_required', 'Bitte das Passwort des Postfachs eingeben');
      }
      password = decryptSecret(existing.passwordEnc);
    }
    const test = await testConnection({ ...body, password });
    if (!test.ok) throw new HttpError(422, 'mail_connect', test.error);
    const enc = encryptSecret(password);
    if (existing && (existing.host !== body.host || existing.username !== body.username)) {
      await cancelPendingDeletes(req.user.id);
    }
    await sql`
      INSERT INTO mail_accounts (user_id, workspace_id, host, port, secure, username, password_enc, folder)
      VALUES (${req.user.id}, ${body.workspaceId}, ${body.host}, ${body.port}, ${body.secure}, ${body.username}, ${enc}, ${body.folder})
      ON CONFLICT (user_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, host = EXCLUDED.host, port = EXCLUDED.port,
        secure = EXCLUDED.secure, username = EXCLUDED.username, password_enc = EXCLUDED.password_enc,
        uidvalidity = CASE WHEN mail_accounts.host = EXCLUDED.host AND mail_accounts.username = EXCLUDED.username
                            AND mail_accounts.folder = EXCLUDED.folder THEN mail_accounts.uidvalidity END,
        folder = EXCLUDED.folder, enabled = true, last_error = NULL`;
    return { ok: true, messages: test.messages };
  });

  app.post('/api/mail/account/delete', async (req) => {
    await cancelPendingDeletes(req.user.id);
    await sql`DELETE FROM mail_accounts WHERE user_id = ${req.user.id}`;
    return { ok: true };
  });

  // Jetzt abrufen (sonst automatisch alle paar Minuten)
  app.post('/api/mail/check', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => {
    if (!mailConfigured()) throw new HttpError(503, 'mail_off', 'Der E-Mail-Abruf ist auf dem Server noch nicht eingeschaltet');
    const [a] = await sql<MailAccount[]>`SELECT * FROM mail_accounts WHERE user_id = ${req.user.id}`;
    if (!a) throw new HttpError(404, 'not_found', 'Kein Postfach eingerichtet');
    try {
      return { imported: await fetchMailbox(sql, a) };
    } catch {
      const [r] = await sql<{ lastError: string }[]>`SELECT last_error FROM mail_accounts WHERE user_id = ${req.user.id}`;
      throw new HttpError(502, 'mail_fetch', r?.lastError ?? 'Abruf fehlgeschlagen');
    }
  });

  app.get('/api/mail', async (req) => {
    const q = z.object({ status: z.enum(['neu', 'zugeordnet', 'verworfen']).default('neu') }).parse(req.query);
    return sql`
      SELECT m.id, m.from_addr, m.to_addr, m.subject, m.sent_at, m.created_at,
        CASE WHEN m.status = 'zugeordnet' THEN coalesce(n.body, '') ELSE m.body END AS body, m.skipped, m.status, m.case_id,
        c.title AS case_title,
        (SELECT coalesce(json_agg(json_build_object('id', d.id, 'name', d.name, 'mimeType', d.mime_type,
           'sizeBytes', d.size_bytes, 'scanStatus', d.scan_status) ORDER BY d.created_at), '[]')
         FROM documents d WHERE d.mail_id = m.id) AS attachments
      FROM mail_messages m LEFT JOIN cases c ON c.id = m.case_id LEFT JOIN notes n ON n.id = m.note_id
      WHERE m.user_id = ${req.user.id} AND m.status = ${q.status}
      ORDER BY coalesce(m.sent_at, m.created_at) DESC LIMIT 200`;
  });

  app.get('/api/mail/count', async (req) => {
    const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM mail_messages WHERE user_id = ${req.user.id} AND status = 'neu'`;
    return { neu: r.n };
  });

  /** Mail als Eintrag (mit Anhängen) an eine Aufgabe hängen. */
  const attach = async (m: MailRow, caseId: string, workspaceId: string, userId: string, tx: typeof sql) => {
    await claim(tx, m.id);
    const when = m.sentAt ? new Date(m.sentAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' }) : '';
    const text = [`E-Mail von ${m.fromAddr || 'unbekannt'}${when ? ` (${when})` : ''}`, `Betreff: ${m.subject || '(ohne Betreff)'}`, '', m.body]
      .join('\n').slice(0, 20000);
    const [n] = await tx<{ id: string }[]>`INSERT INTO notes (workspace_id, case_id, kind, body, created_by)
      VALUES (${workspaceId}, ${caseId}, 'email', ${text}, ${userId}) RETURNING id`;
    await tx`UPDATE documents SET case_id = ${caseId}, note_id = ${n.id}, workspace_id = ${workspaceId}, updated_at = now()
             WHERE mail_id = ${m.id}`;
    // Der Text steht jetzt im Eintrag; die Kopie in der Mail wird geleert (Löschen des Eintrags löscht ihn wirklich).
    await tx`UPDATE mail_messages SET status = 'zugeordnet', case_id = ${caseId}, note_id = ${n.id}, decided_at = now(), body = '',
             workspace_id = ${workspaceId} WHERE id = ${m.id}`;
    await tx`UPDATE cases SET updated_at = now() WHERE id = ${caseId}`;
    await recordChange(tx as never, {
      workspaceId, entityType: 'note', entityId: n.id, caseId, action: 'create', userId,
      after: { kind: 'email', von: m.fromAddr, betreff: m.subject }, reason: 'E-Mail zugeordnet',
    });
    return n.id;
  };

  app.post('/api/mail/:id/assign', async (req) => {
    const { id } = idParams.parse(req.params);
    const { caseId } = z.object({ caseId: uuid }).parse(req.body);
    const m = await loadMail(id, req.user.id);
    const c = await loadScoped<{ workspaceId: string }>(sql, 'cases', caseId, req.user.id, 'editor');
    const noteId = await sql.begin((tx) => attach(m, caseId, c.workspaceId, req.user.id, tx as never));
    return { ok: true, caseId, noteId };
  });

  app.post('/api/mail/:id/new-case', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ title: z.string().trim().min(1).max(300).optional(), workspaceId: uuid.optional() }).parse(req.body ?? {});
    const m = await loadMail(id, req.user.id);
    const workspaceId = body.workspaceId ?? m.workspaceId;
    await requireRole(sql, req.user.id, workspaceId, 'editor');
    const title = body.title || m.subject || 'E-Mail ohne Betreff';
    const caseId = await sql.begin(async (tx) => {
      await claim(tx as never, m.id);
      const [c] = await tx<{ id: string }[]>`
        INSERT INTO cases (workspace_id, title, responsible_user_id, created_by)
        VALUES (${workspaceId}, ${title.slice(0, 300)}, ${req.user.id}, ${req.user.id})
        RETURNING id`;
      await recordChange(tx as never, {
        workspaceId, entityType: 'case', entityId: c.id, caseId: c.id, action: 'create', userId: req.user.id,
        after: { title }, reason: 'Aus E-Mail angelegt',
      });
      await attach(m, c.id, workspaceId, req.user.id, tx as never);
      return c.id;
    });
    return reply.status(201).send({ ok: true, caseId });
  });

  // Verwerfen: Anhänge und Text werden gelöscht, nur ein Vermerk bleibt (damit die Mail nicht erneut übernommen wird).
  app.post('/api/mail/:id/discard', async (req) => {
    const { id } = idParams.parse(req.params);
    await loadMail(id, req.user.id);
    const keys = await sql.begin(async (tx) => {
      await claim(tx as never, id);
      const docs = await tx<{ storageKey: string }[]>`DELETE FROM documents WHERE mail_id = ${id} AND case_id IS NULL RETURNING storage_key`;
      await tx`UPDATE mail_messages SET status = 'verworfen', body = '', skipped = '', decided_at = now(),
        server_delete = 'offen' WHERE id = ${id}`;
      return docs.map((d) => d.storageKey);
    });
    for (const k of keys) await localStore.remove(k).catch(() => {});
    // Sofort auch auf dem Mailserver löschen; klappt das nicht, versucht es der Hintergrunddienst erneut.
    let serverDeleted = false;
    const [acc] = await sql<MailAccount[]>`SELECT * FROM mail_accounts WHERE user_id = ${req.user.id}`;
    if (acc && mailConfigured()) {
      try { serverDeleted = (await deletePendingOnServer(sql, acc)) > 0; } catch { /* später erneut */ }
    }
    return { ok: true, serverDeleted };
  });
}
