import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, notFound } from '../errors.js';
import { neutralText, vapidKeys, webPushSender, type PushSender } from '../notify.js';
import { idParams } from './util.js';

// Nur bekannte Push-Dienste der Browserhersteller (verhindert, dass der Server beliebige Adressen aufruft).
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/, /^android\.googleapis\.com$/];
const endpoint = z.string().url().max(2000).refine((u) => {
  const url = new URL(u);
  return url.protocol === 'https:' && PUSH_HOSTS.some((h) => h.test(url.hostname));
}, 'Unbekannter Push-Dienst');

/** Web-Push-Abos, In-App-Benachrichtigungen (Alternative ohne Push-Berechtigung). */
export async function pushRoutes(app: FastifyInstance, opts: { sender?: PushSender }) {
  const { sql } = app;
  const send = opts.sender ?? webPushSender(sql);

  app.get('/api/push/key', async () => ({ publicKey: (await vapidKeys(sql)).publicKey }));

  app.post('/api/push/subscribe', async (req, reply) => {
    const body = z.object({
      endpoint, keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
      deviceName: z.string().max(100).default(''),
    }).parse(req.body);
    await sql`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device_name)
      VALUES (${req.user.id}, ${body.endpoint}, ${body.keys.p256dh}, ${body.keys.auth}, ${body.deviceName})
      ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
        device_name = EXCLUDED.device_name, fail_count = 0`;
    reply.code(201);
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    const body = z.object({ endpoint: z.string().max(2000) }).parse(req.body);
    await sql`DELETE FROM push_subscriptions WHERE endpoint = ${body.endpoint} AND user_id = ${req.user.id}`;
    return { ok: true };
  });

  app.get('/api/push/devices', async (req) => sql`
    SELECT id, device_name, created_at, last_ok_at FROM push_subscriptions WHERE user_id = ${req.user.id} ORDER BY created_at`);

  app.delete('/api/push/devices/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const r = await sql`DELETE FROM push_subscriptions WHERE id = ${id} AND user_id = ${req.user.id}`;
    if (!r.count) throw notFound('Gerät');
    return { ok: true };
  });

  app.post('/api/push/test', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const subs = await sql<Array<{ id: string; endpoint: string; p256dh: string; auth: string }>>`
      SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ${req.user.id}`;
    if (!subs.length) throw new HttpError(422, 'no_device', 'Auf diesem Konto ist noch kein Gerät für Benachrichtigungen angemeldet');
    let ok = 0;
    for (const s of subs) {
      try {
        const r = await send(s, { title: 'Organisationsassistent', body: neutralText('test'), url: '/', tag: 'test' });
        if (r.gone) await sql`DELETE FROM push_subscriptions WHERE id = ${s.id}`;
        else ok++;
      } catch (e) {
        req.log.warn(e, 'Push-Test fehlgeschlagen');
      }
    }
    return { sent: ok, devices: subs.length };
  });

  // In-App-Liste: offene Erinnerungen bleiben sichtbar, bis der Anlass bearbeitet ist
  app.get('/api/notifications', async (req) => sql`
    SELECT n.id, n.kind, n.title, n.url, n.created_at, n.read_at, n.resolved_at, n.send_count, n.task_id
    FROM notifications n
    WHERE n.user_id = ${req.user.id} AND (n.resolved_at IS NULL OR n.resolved_at > now() - interval '2 days')
      AND (n.workspace_id IS NULL OR EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = n.workspace_id AND m.user_id = n.user_id))
    ORDER BY n.resolved_at IS NULL DESC, n.created_at DESC LIMIT 100`);

  app.post('/api/notifications/:id/read', async (req) => {
    const { id } = idParams.parse(req.params);
    const r = await sql`UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = ${id} AND user_id = ${req.user.id}`;
    if (!r.count) throw notFound('Benachrichtigung');
    return { ok: true };
  });
}
