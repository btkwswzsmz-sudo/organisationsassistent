import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const days = z.number().int().min(1).max(365);

/** Persönliche Einstellungen (Standardintervalle für Wiedervorlagen, Zeitzone). */
export async function settingsRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/settings', async (req) => {
    const [s] = await sql<{ followupDays: Record<string, number> }[]>`
      INSERT INTO user_settings (user_id) VALUES (${req.user.id})
      ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
      RETURNING followup_days`;
    return { followupDays: s.followupDays, timeZone: req.user.timeZone };
  });

  app.patch('/api/settings', async (req) => {
    const body = z
      .object({
        followupDays: z.object({ kritisch: days, hoch: days, normal: days, niedrig: days }).optional(),
        timeZone: z.string().max(64).refine((tz) => {
          try { new Intl.DateTimeFormat('de-DE', { timeZone: tz }); return true; } catch { return false; }
        }, 'Unbekannte Zeitzone').optional(),
      })
      .parse(req.body);
    if (body.followupDays) {
      await sql`INSERT INTO user_settings (user_id, followup_days) VALUES (${req.user.id}, ${sql.json(body.followupDays)})
                ON CONFLICT (user_id) DO UPDATE SET followup_days = EXCLUDED.followup_days, updated_at = now()`;
    }
    if (body.timeZone) await sql`UPDATE users SET time_zone = ${body.timeZone} WHERE id = ${req.user.id}`;
    return { ok: true };
  });
}
