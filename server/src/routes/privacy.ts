import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadScoped } from '../access.js';
import { SESSION_COOKIE, verifyPassword } from '../auth.js';
import type { Sql } from '../db.js';
import { HttpError } from '../errors.js';
import { recordChange } from '../history.js';
import { localStore } from '../storage.js';
import { idParams } from './util.js';

/**
 * Datenschutz (DSGVO): Löschen einzelner Einträge, vollständiger Export, Kontolöschung.
 * Die Historie bleibt als Nachweis bestehen, ihre Inhalte zum gelöschten Eintrag werden aber geschwärzt.
 */

const REDACTED = { geschwaerzt: true };

/** Schwärzt Vorher/Nachher und Begründung der passenden Historieneinträge (nur innerhalb einer Transaktion). */
async function redact(tx: Sql, where: ReturnType<Sql>) {
  await tx`SELECT set_config('orga.redaction', 'on', true)`;
  await tx`UPDATE change_events SET before = CASE WHEN before IS NULL THEN NULL ELSE ${tx.json(REDACTED)}::jsonb END,
             after = CASE WHEN after IS NULL THEN NULL ELSE ${tx.json(REDACTED)}::jsonb END, reason = ''
           WHERE ${where}`;
  await tx`SELECT set_config('orga.redaction', 'off', true)`;
}

async function removeFiles(keys: string[]) {
  for (const k of keys) await localStore.remove(k).catch(() => undefined);
}

export async function privacyRoutes(app: FastifyInstance) {
  const { sql } = app;
  const confirm = z.object({ confirm: z.literal(true) });

  // Aufgabe endgültig löschen (inkl. ihrer Notizen); Dokumente bleiben am Vorgang erhalten
  app.post('/api/tasks/:id/delete', async (req) => {
    const { id } = idParams.parse(req.params);
    confirm.parse(req.body);
    const t = await loadScoped<{ workspaceId: string; caseId: string | null }>(sql, 'tasks', id, req.user.id, 'editor');
    await sql.begin(async (tx) => {
      await tx`UPDATE tasks SET depends_on_task_id = NULL WHERE depends_on_task_id = ${id}`;
      const notes = await tx<{ id: string }[]>`DELETE FROM notes WHERE task_id = ${id} AND case_id IS NULL RETURNING id`;
      await tx`UPDATE notes SET task_id = NULL WHERE task_id = ${id}`;
      await tx`UPDATE documents SET task_id = NULL WHERE task_id = ${id}`;
      await tx`DELETE FROM tasks WHERE id = ${id}`;
      await redact(tx as never, tx`entity_type = 'task' AND entity_id = ${id}`);
      for (const n of notes) await redact(tx as never, tx`entity_type = 'note' AND entity_id = ${n.id}`);
      await recordChange(tx as never, {
        workspaceId: t.workspaceId, entityType: 'task', entityId: id, caseId: t.caseId, action: 'delete',
        userId: req.user.id, reason: 'Endgültig gelöscht',
      });
    });
    return { ok: true };
  });

  // Vorgang endgültig löschen: mit Aufgaben, Notizen, Dokumenten (Dateien) und Verknüpfungen
  app.post('/api/cases/:id/delete', async (req) => {
    const { id } = idParams.parse(req.params);
    confirm.parse(req.body);
    const c = await loadScoped<{ workspaceId: string; createdBy: string }>(sql, 'cases', id, req.user.id, 'editor');
    if (c.createdBy !== req.user.id && !['admin', 'owner'].includes(c._role)) {
      throw new HttpError(403, 'forbidden', 'Nur wer den Vorgang angelegt hat oder Administratoren dürfen ihn löschen');
    }
    const keys = await sql.begin(async (tx) => {
      const docs = await tx<{ storageKey: string }[]>`DELETE FROM documents WHERE case_id = ${id} RETURNING storage_key`;
      const taskIds = (await tx<{ id: string }[]>`SELECT id FROM tasks WHERE case_id = ${id}`).map((r) => r.id);
      await tx`UPDATE tasks SET depends_on_task_id = NULL WHERE depends_on_task_id = ANY(${taskIds}::uuid[])`;
      await tx`UPDATE documents SET task_id = NULL WHERE task_id = ANY(${taskIds}::uuid[])`;
      await tx`DELETE FROM notes WHERE case_id = ${id} OR task_id = ANY(${taskIds}::uuid[])`;
      await tx`DELETE FROM tasks WHERE case_id = ${id}`;
      await tx`UPDATE inbox_items SET case_id = NULL WHERE case_id = ${id}`;
      await tx`DELETE FROM cases WHERE id = ${id}`;
      await redact(tx as never, tx`case_id = ${id} OR (entity_type = 'task' AND entity_id = ANY(${taskIds}::uuid[]))`);
      await recordChange(tx as never, {
        workspaceId: c.workspaceId, entityType: 'case', entityId: id, action: 'delete', userId: req.user.id,
        reason: 'Endgültig gelöscht',
      });
      return docs.map((d) => d.storageKey);
    });
    await removeFiles(keys);
    return { ok: true };
  });

  app.post('/api/contacts/:id/delete', async (req) => {
    const { id } = idParams.parse(req.params);
    confirm.parse(req.body);
    const k = await loadScoped<{ workspaceId: string }>(sql, 'contacts', id, req.user.id, 'editor');
    await sql.begin(async (tx) => {
      await tx`DELETE FROM contacts WHERE id = ${id}`;
      await redact(tx as never, tx`entity_type = 'contact' AND entity_id = ${id}`);
      await recordChange(tx as never, {
        workspaceId: k.workspaceId, entityType: 'contact', entityId: id, action: 'delete', userId: req.user.id,
        reason: 'Endgültig gelöscht',
      });
    });
    return { ok: true };
  });

  app.post('/api/inbox/:id/delete', async (req) => {
    const { id } = idParams.parse(req.params);
    confirm.parse(req.body);
    const i = await loadScoped<{ workspaceId: string }>(sql, 'inbox_items', id, req.user.id, 'editor');
    await sql.begin(async (tx) => {
      await tx`DELETE FROM inbox_items WHERE id = ${id}`;
      await redact(tx as never, tx`entity_type = 'inbox' AND entity_id = ${id}`);
      await recordChange(tx as never, {
        workspaceId: i.workspaceId, entityType: 'inbox', entityId: id, action: 'delete', userId: req.user.id,
        reason: 'Endgültig gelöscht',
      });
    });
    return { ok: true };
  });

  // Vollständiger Export aller Daten, auf die die Person Zugriff hat (Auskunft / Datenübertragbarkeit)
  app.get('/api/me/export', async (req, reply) => {
    const uid = req.user.id;
    const ws = (await sql<{ workspaceId: string }[]>`SELECT workspace_id FROM memberships WHERE user_id = ${uid}`).map((r) => r.workspaceId);
    const inWs = (table: string) => sql`SELECT * FROM ${sql(table)} WHERE workspace_id = ANY(${ws}::uuid[])`;
    const strip = (rows: Array<Record<string, unknown>>) => rows.map(({ search, ...r }) => (void search, r));
    const data = {
      exportiertAm: new Date().toISOString(),
      hinweis: 'Vollständiger Export des Organisationsassistenten. Dateien sind als Metadaten enthalten und einzeln in der App herunterladbar.',
      konto: (await sql`SELECT id, email, display_name, time_zone, created_at FROM users WHERE id = ${uid}`)[0],
      einstellungen: (await sql`SELECT * FROM user_settings WHERE user_id = ${uid}`)[0] ?? null,
      assistentinGespraeche: await sql`SELECT c.id, c.title, c.created_at,
        (SELECT coalesce(json_agg(json_build_object('rolle', m.role, 'text', m.display_text, 'zeit', m.created_at) ORDER BY m.created_at), '[]')
         FROM assistant_messages m WHERE m.conversation_id = c.id AND m.display_text <> '') AS nachrichten,
        (SELECT coalesce(json_agg(json_build_object('vorschlag', p.summary, 'status', p.status, 'zeit', p.created_at) ORDER BY p.created_at), '[]')
         FROM assistant_proposals p WHERE p.conversation_id = c.id) AS vorschlaege
        FROM assistant_conversations c WHERE c.user_id = ${uid} ORDER BY c.created_at`,
      arbeitsbereiche: await sql`SELECT w.*, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id AND m.user_id = ${uid}`,
      vorgaenge: strip(await inWs('cases')),
      aufgaben: strip(await inWs('tasks')),
      notizen: strip(await inWs('notes')),
      zusammenfassungen: await inWs('case_summaries'),
      emailPostfach: (await sql`SELECT host, port, username, folder, created_at FROM mail_accounts WHERE user_id = ${uid}`)[0] ?? null,
      emailEingang: await sql`SELECT id, from_addr, to_addr, subject, sent_at, body, status, case_id, created_at FROM mail_messages WHERE user_id = ${uid}`,
      ansprechpartner: strip(await inWs('contacts')),
      eingangskorb: await inWs('inbox_items'),
      dokumente: strip(await sql`SELECT id, workspace_id, case_id, task_id, name, category, mime_type, size_bytes, scan_status,
                                       extracted_text, created_at FROM documents WHERE workspace_id = ANY(${ws}::uuid[])
                                       AND (mail_id IS NULL OR case_id IS NOT NULL OR uploaded_by = ${uid})`),
      reihenfolge: await sql`SELECT case_id, sort_key FROM case_order WHERE user_id = ${uid}`,
      historie: await inWs('change_events'),
      planungen: await sql`SELECT * FROM planning_sessions WHERE user_id = ${uid}`,
      planungspunkte: await sql`SELECT i.* FROM planning_items i JOIN planning_sessions s ON s.id = i.session_id WHERE s.user_id = ${uid}`,
      benachrichtigungen: await sql`SELECT kind, title, created_at, resolved_at FROM notifications WHERE user_id = ${uid}`,
      passkeys: await sql`SELECT name, created_at, last_used_at FROM passkeys WHERE user_id = ${uid}`,
      geraeteFuerPush: await sql`SELECT device_name, created_at FROM push_subscriptions WHERE user_id = ${uid}`,
    };
    const day = new Date().toISOString().slice(0, 10);
    reply.header('content-type', 'application/json; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="organisationsassistent-export-${day}.json"`);
    return JSON.stringify(data, null, 2);
  });

  // Konto löschen: eigene (nicht geteilte) Bereiche komplett, in geteilten Bereichen nur die Mitgliedschaft.
  app.post('/api/me/delete', async (req, reply) => {
    const body = z.object({ password: z.string().max(200), confirm: z.literal('LÖSCHEN') }).parse(req.body);
    const uid = req.user.id;
    const [u] = await sql<{ passwordHash: string }[]>`SELECT password_hash FROM users WHERE id = ${uid}`;
    if (!(await verifyPassword(u.passwordHash, body.password))) throw new HttpError(403, 'wrong_password', 'Das Passwort stimmt nicht');
    const shared = await sql<{ name: string }[]>`
      SELECT w.name FROM workspaces w JOIN memberships m ON m.workspace_id = w.id AND m.user_id = ${uid} AND m.role = 'owner'
      WHERE (SELECT count(*) FROM memberships x WHERE x.workspace_id = w.id) > 1
        AND (SELECT count(*) FROM memberships x WHERE x.workspace_id = w.id AND x.role = 'owner') = 1`;
    if (shared.length) {
      throw new HttpError(422, 'last_owner',
        `Du bist einzige Eigentümerin bzw. einziger Eigentümer von „${shared.map((s) => s.name).join('“, „')}“. Bitte zuerst eine andere Person zur Eigentümerin machen.`);
    }
    const keys = await sql.begin(async (tx) => {
      const own = (await tx<{ id: string }[]>`
        SELECT w.id FROM workspaces w JOIN memberships m ON m.workspace_id = w.id AND m.user_id = ${uid}
        WHERE (SELECT count(*) FROM memberships x WHERE x.workspace_id = w.id) = 1`).map((r) => r.id);
      const docs = await tx<{ storageKey: string }[]>`SELECT storage_key FROM documents WHERE workspace_id = ANY(${own}::uuid[])`;
      await tx`DELETE FROM workspaces WHERE id = ANY(${own}::uuid[])`; // löscht Inhalte und Historie mit
      await tx`DELETE FROM memberships WHERE user_id = ${uid}`;
      await tx`UPDATE tasks SET assignee_user_id = NULL WHERE assignee_user_id = ${uid}`;
      await tx`UPDATE cases SET responsible_user_id = NULL WHERE responsible_user_id = ${uid}`;
      await tx`DELETE FROM case_summaries WHERE created_by = ${uid}`;
      // Nicht zugeordnete E-Mails samt Anhängen entfernen (zugeordnete sind Einträge der Aufgabe)
      const mailDocs = await tx<{ storageKey: string }[]>`DELETE FROM documents WHERE case_id IS NULL
        AND mail_id IN (SELECT id FROM mail_messages WHERE user_id = ${uid}) RETURNING storage_key`;
      docs.push(...mailDocs);
      await tx`DELETE FROM mail_messages WHERE user_id = ${uid}`;
      for (const table of ['sessions', 'passkeys', 'push_subscriptions', 'notifications', 'planning_sessions', 'user_settings', 'webauthn_challenges', 'assistant_conversations', 'assistant_proposals', 'ai_usage', 'calendar_feeds', 'mail_accounts']) {
        await tx`DELETE FROM ${tx(table)} WHERE user_id = ${uid}`;
      }
      // Personendaten entfernen; die leere Hülle bleibt, damit Einträge in geteilten Bereichen gültig bleiben.
      await tx`UPDATE users SET email = ${'geloescht-' + uid + '@invalid'}, display_name = 'Gelöschtes Konto',
                 password_hash = '!', deleted_at = now() WHERE id = ${uid}`;
      return docs.map((d) => d.storageKey);
    });
    await removeFiles(keys);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // Zustand der letzten Datensicherung (schreibt deploy/backup.sh)
  app.get('/api/system/backup', async () => {
    const [b] = await sql<{ value: { ok: boolean; at: string; message?: string } }[]>`SELECT value FROM server_keys WHERE name = 'backup_status'`;
    return b?.value ?? null;
  });
}

