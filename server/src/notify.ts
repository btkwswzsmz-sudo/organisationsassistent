import { generateVAPIDKeys, sendNotification } from 'web-push';
import { config } from './config.js';
import type { Sql } from './db.js';
import { lastScheduledPlanning } from './planner.js';
import { addLocal, localParts, zonedTime } from './time.js';

/**
 * Hintergrunddienst für aktive Erinnerungen (läuft im Serverprozess, einmal pro Minute).
 * 1. erzeugt Benachrichtigungen für fällige Aufgaben/Wiedervorlagen, nahende Fristen und die Planung
 *    (dedupe_key verhindert Doppelte),
 * 2. markiert sie als erledigt, sobald der Anlass bearbeitet wurde (Wegwischen allein zählt nicht),
 * 3. stellt sie per Web-Push zu – nur mit neutralem Text, Ruhezeiten werden eingehalten,
 *    Wiederholung nach konfigurierbarem Abstand bis zur Höchstzahl.
 */

export interface PushMessage { title: string; body: string; url: string; tag: string }
export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export type PushSender = (target: PushTarget, msg: PushMessage) => Promise<{ gone?: boolean }>;

const NEUTRAL: Record<string, string> = {
  faellig: 'Eine Erinnerung ist fällig.',
  wiedervorlage: 'Eine Wiedervorlage ist fällig.',
  frist: 'Eine Frist rückt näher.',
  planung: 'Deine 14-Tage-Planung steht an.',
  test: 'Testnachricht: Benachrichtigungen funktionieren.',
  system: 'Die Datensicherung braucht Aufmerksamkeit.',
};
export const neutralText = (kind: string) => NEUTRAL[kind] ?? 'Es gibt etwas Neues.';

export async function vapidKeys(sql: Sql): Promise<{ publicKey: string; privateKey: string }> {
  const [k] = await sql<{ value: { publicKey: string; privateKey: string } }[]>`SELECT value FROM server_keys WHERE name = 'vapid'`;
  if (k) return k.value;
  const keys = generateVAPIDKeys();
  await sql`INSERT INTO server_keys (name, value) VALUES ('vapid', ${sql.json(keys)}) ON CONFLICT (name) DO NOTHING`;
  const [again] = await sql<{ value: { publicKey: string; privateKey: string } }[]>`SELECT value FROM server_keys WHERE name = 'vapid'`;
  return again.value;
}

export function webPushSender(sql: Sql): PushSender {
  return async (target, msg) => {
    const keys = await vapidKeys(sql);
    try {
      await sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        JSON.stringify(msg),
        { vapidDetails: { subject: config.appOrigin.startsWith('https:') ? config.appOrigin : 'mailto:admin@example.invalid', ...keys }, TTL: 3600, urgency: 'normal' },
      );
      return {};
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return { gone: true };
      throw e;
    }
  };
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
/** Liegt der Zeitpunkt in der Ruhezeit? Dann: Ende der Ruhezeit, sonst null. */
export function quietUntil(now: Date, tz: string, start: string, end: string): Date | null {
  const p = localParts(now, tz);
  const cur = p.hh * 60 + p.mm;
  const s = minutes(start), e = minutes(end);
  const inQuiet = s === e ? false : s < e ? cur >= s && cur < e : cur >= s || cur < e;
  if (!inQuiet) return null;
  const [eh, em] = end.split(':').map(Number);
  let until = zonedTime(p.y, p.m, p.d, eh, em, tz);
  if (until <= now) until = addLocal(until, tz, 'day', 1);
  return until;
}

export async function generateNotifications(sql: Sql, now = new Date()) {
  // Wiedervorlagen der To-dos (Empfänger: verantwortliche Person, sonst Ersteller)
  await sql`
    INSERT INTO notifications (user_id, workspace_id, kind, case_id, title, url, dedupe_key, next_send_at)
    SELECT r.uid, c.workspace_id, 'wiedervorlage', c.id, c.title, '/todo/' || c.id,
           'case:' || c.id || ':' || to_char(c.follow_up_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
           ${now}
    FROM cases c
    CROSS JOIN LATERAL (SELECT coalesce(c.responsible_user_id, c.created_by) AS uid) r
    JOIN memberships m ON m.workspace_id = c.workspace_id AND m.user_id = r.uid
    WHERE c.status IN ('aktiv', 'ruhend')
      AND c.follow_up_at <= ${now}
      AND c.follow_up_at > ${now}::timestamptz - interval '7 days'
    ON CONFLICT (user_id, dedupe_key) DO NOTHING`;

  // Fällige Teilaufgaben. Fällt der Termin genau auf die Wiedervorlage ihrer Aufgabe, erinnert schon diese
  // (keine doppelte Nachricht). Alle anderen Termine erinnern weiter selbst (Prüfung 15.12.2026).
  await sql`
    INSERT INTO notifications (user_id, workspace_id, kind, task_id, title, url, dedupe_key, next_send_at)
    SELECT r.uid, t.workspace_id, 'faellig', t.id, t.title, CASE WHEN t.case_id IS NOT NULL THEN '/todo/' || t.case_id ELSE '/aufgaben/' || t.id END,
           'task:' || t.id || ':' || to_char(coalesce(t.follow_up_at, t.due_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
           ${now}
    FROM tasks t
    CROSS JOIN LATERAL (SELECT coalesce(t.assignee_user_id, t.created_by) AS uid) r
    JOIN memberships m ON m.workspace_id = t.workspace_id AND m.user_id = r.uid
    WHERE t.status NOT IN ('erledigt', 'nicht_erforderlich')
      AND NOT EXISTS (SELECT 1 FROM cases c WHERE c.id = t.case_id AND c.follow_up_at = coalesce(t.follow_up_at, t.due_at))
      AND coalesce((t.notify->>'enabled')::boolean, true)
      AND coalesce(t.follow_up_at, t.due_at) <= ${now}
      AND coalesce(t.follow_up_at, t.due_at) > ${now}::timestamptz - interval '7 days'
    ON CONFLICT (user_id, dedupe_key) DO NOTHING`;

  // Verbindliche Fristen: 3 Tage und 1 Tag vorher
  for (const days of [3, 1]) {
    await sql`
      INSERT INTO notifications (user_id, workspace_id, kind, task_id, title, url, dedupe_key, next_send_at)
      SELECT r.uid, t.workspace_id, 'frist', t.id, 'Frist: ' || t.title, CASE WHEN t.case_id IS NOT NULL THEN '/todo/' || t.case_id ELSE '/aufgaben/' || t.id END,
             'frist:' || t.id || ':' || to_char(t.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') || ':' || ${days}::text,
             ${now}
      FROM tasks t
      CROSS JOIN LATERAL (SELECT coalesce(t.assignee_user_id, t.created_by) AS uid) r
      JOIN memberships m ON m.workspace_id = t.workspace_id AND m.user_id = r.uid
      WHERE t.is_hard_deadline AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
        AND t.due_at > ${now} AND t.due_at <= ${now}::timestamptz + make_interval(days => ${days})
      ON CONFLICT (user_id, dedupe_key) DO NOTHING`;
  }

  // Datensicherung: Warnung, wenn die letzte erfolgreiche Sicherung älter als 36 Stunden ist oder fehlschlug
  const [b] = await sql<{ value: { ok: boolean; at: string; lastOkAt?: string } }[]>`SELECT value FROM server_keys WHERE name = 'backup_status'`;
  if (b) {
    const lastOk = b.value.lastOkAt ? new Date(b.value.lastOkAt) : null;
    if (!b.value.ok || !lastOk || now.getTime() - lastOk.getTime() > 36 * 3600_000) {
      const day = now.toISOString().slice(0, 10);
      await sql`
        INSERT INTO notifications (user_id, kind, title, url, dedupe_key, next_send_at)
        SELECT DISTINCT m.user_id, 'system', 'Datensicherung fehlgeschlagen oder überfällig – bitte melden', '/mehr',
               ${'backup:' + day}, ${now}::timestamptz
        FROM memberships m WHERE m.role = 'owner'
        ON CONFLICT (user_id, dedupe_key) DO NOTHING`;
    }
  }

  // Planung fällig
  const users = await sql<{ id: string; timeZone: string; planningWeekday: number; planningTime: string; last: Date | null }[]>`
    SELECT u.id, u.time_zone, s.planning_weekday, s.planning_time,
      (SELECT max(created_at) FROM planning_sessions p WHERE p.user_id = u.id) AS last
    FROM users u JOIN user_settings s ON s.user_id = u.id`;
  for (const u of users) {
    const at = lastScheduledPlanning(now, u.timeZone, u.planningWeekday, u.planningTime);
    if (now.getTime() - at.getTime() > 2 * 86400_000) continue; // nicht rückwirkend erinnern
    if (u.last && u.last >= at) continue;
    await sql`
      INSERT INTO notifications (user_id, kind, title, url, dedupe_key, next_send_at)
      VALUES (${u.id}, 'planung', '14-Tage-Planung steht an', '/planung', ${'planung:' + at.toISOString()}, ${now})
      ON CONFLICT (user_id, dedupe_key) DO NOTHING`;
  }
}

/** Anlass bearbeitet → Benachrichtigung erledigt (auch bei Änderung von Termin oder Stand). */
export async function resolveNotifications(sql: Sql, now = new Date()) {
  await sql`
    UPDATE notifications n SET resolved_at = ${now}, next_send_at = NULL
    FROM cases c
    WHERE n.case_id = c.id AND n.resolved_at IS NULL AND n.kind = 'wiedervorlage'
      AND (c.status NOT IN ('aktiv', 'ruhend') OR c.follow_up_at IS NULL OR c.follow_up_at > ${now}
           OR n.dedupe_key <> 'case:' || c.id || ':' || to_char(c.follow_up_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'))`;
  await sql`
    UPDATE notifications n SET resolved_at = ${now}, next_send_at = NULL
    FROM tasks t
    WHERE n.task_id = t.id AND n.resolved_at IS NULL AND n.kind = 'faellig'
      AND (t.status IN ('erledigt', 'nicht_erforderlich') OR t.updated_at > n.created_at
           OR coalesce(t.follow_up_at, t.due_at) IS NULL OR coalesce(t.follow_up_at, t.due_at) > ${now})`;
  await sql`
    UPDATE notifications n SET resolved_at = ${now}, next_send_at = NULL
    FROM tasks t
    WHERE n.task_id = t.id AND n.resolved_at IS NULL AND n.kind = 'frist'
      AND (t.status IN ('erledigt', 'nicht_erforderlich') OR NOT t.is_hard_deadline OR t.due_at <= ${now})`;
  await sql`
    UPDATE notifications n SET resolved_at = ${now}, next_send_at = NULL
    WHERE n.kind = 'system' AND n.resolved_at IS NULL
      AND EXISTS (SELECT 1 FROM server_keys k WHERE k.name = 'backup_status' AND (k.value->>'ok')::boolean
                  AND (k.value->>'lastOkAt')::timestamptz > n.created_at)`;
  await sql`
    UPDATE notifications n SET resolved_at = ${now}, next_send_at = NULL
    WHERE n.kind = 'planung' AND n.resolved_at IS NULL
      AND EXISTS (SELECT 1 FROM planning_sessions p WHERE p.user_id = n.user_id AND p.created_at >= n.created_at)`;
}

export async function deliverNotifications(sql: Sql, send: PushSender, now = new Date()) {
  const due = await sql<Array<{
    id: string; userId: string; kind: string; url: string; sendCount: number; timeZone: string;
    quietStart: string; quietEnd: string; reminderRepeatHours: number; reminderMaxRepeats: number; pushEnabled: boolean;
  }>>`
    SELECT n.id, n.user_id, n.kind, n.url, n.send_count, u.time_zone, s.quiet_start, s.quiet_end,
      s.reminder_repeat_hours, s.reminder_max_repeats, s.push_enabled
    FROM notifications n JOIN users u ON u.id = n.user_id JOIN user_settings s ON s.user_id = n.user_id
    WHERE n.resolved_at IS NULL AND n.next_send_at <= ${now}
    ORDER BY n.next_send_at LIMIT 500`;
  let sent = 0;
  for (const n of due) {
    const quiet = quietUntil(now, n.timeZone, n.quietStart, n.quietEnd);
    if (quiet) {
      await sql`UPDATE notifications SET next_send_at = ${quiet} WHERE id = ${n.id}`;
      continue;
    }
    if (n.pushEnabled) {
      const subs = await sql<Array<PushTarget & { id: string }>>`
        SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ${n.userId}`;
      for (const s of subs) {
        try {
          const r = await send(s, { title: 'Organisationsassistent', body: neutralText(n.kind), url: n.url, tag: n.id });
          if (r.gone) await sql`DELETE FROM push_subscriptions WHERE id = ${s.id}`;
          else await sql`UPDATE push_subscriptions SET last_ok_at = ${now}, fail_count = 0 WHERE id = ${s.id}`;
          sent++;
        } catch {
          await sql`UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ${s.id}`;
        }
      }
    }
    const count = n.sendCount + 1;
    const next = count <= n.reminderMaxRepeats ? new Date(now.getTime() + n.reminderRepeatHours * 3600_000) : null;
    await sql`UPDATE notifications SET send_count = ${count}, last_sent_at = ${now}, next_send_at = ${next} WHERE id = ${n.id}`;
  }
  // dauerhaft fehlerhafte Abos entfernen
  await sql`DELETE FROM push_subscriptions WHERE fail_count >= 10`;
  return sent;
}

export async function runReminderCycle(sql: Sql, send: PushSender, now = new Date()) {
  await generateNotifications(sql, now);
  await resolveNotifications(sql, now);
  return deliverNotifications(sql, send, now);
}

export function startReminderService(sql: Sql, log: { error: (o: unknown, m?: string) => void }) {
  const send = webPushSender(sql);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runReminderCycle(sql, send);
    } catch (e) {
      log.error(e, 'Erinnerungsdienst');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, 60_000);
  setTimeout(tick, 5_000);
  return () => clearInterval(timer);
}
