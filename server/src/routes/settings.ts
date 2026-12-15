import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Sql } from '../db.js';
import { REGIONS } from '../holidays.js';

const days = z.number().int().min(1).max(365);
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Uhrzeit im Format HH:MM');

export interface UserSettings {
  followupDays: Record<string, number>;
  planningWeekday: number;
  planningTime: string;
  dailyCapacity: number;
  quietStart: string;
  quietEnd: string;
  reminderRepeatHours: number;
  reminderMaxRepeats: number;
  pushEnabled: boolean;
  holidayRegion: string;
  onboardingDone: boolean;
  theme: string;
  themeBackground: boolean;
  openLimit: number | null;
}

export async function getSettings(sql: Sql, userId: string): Promise<UserSettings> {
  const [s] = await sql<UserSettings[]>`
    INSERT INTO user_settings (user_id) VALUES (${userId})
    ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
    RETURNING followup_days, planning_weekday, planning_time, daily_capacity, quiet_start, quiet_end,
      reminder_repeat_hours, reminder_max_repeats, push_enabled, holiday_region, onboarding_done,
      theme, theme_background, open_limit`;
  return s;
}

/** Persönliche Einstellungen (Wiedervorlagen, Planung, Ruhezeiten, Erinnerungen, Zeitzone). */
export async function settingsRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/settings', async (req) => {
    return { ...(await getSettings(sql, req.user.id)), timeZone: req.user.timeZone };
  });

  app.patch('/api/settings', async (req) => {
    const body = z
      .object({
        followupDays: z.object({ kritisch: days, hoch: days, normal: days, niedrig: days }).optional(),
        planningWeekday: z.number().int().min(0).max(6).optional(),
        planningTime: hhmm.optional(),
        dailyCapacity: z.number().int().min(1).max(50).optional(),
        quietStart: hhmm.optional(),
        quietEnd: hhmm.optional(),
        reminderRepeatHours: z.number().int().min(1).max(72).optional(),
        reminderMaxRepeats: z.number().int().min(0).max(10).optional(),
        pushEnabled: z.boolean().optional(),
        holidayRegion: z.enum(Object.keys(REGIONS) as [string, ...string[]]).optional(),
        onboardingDone: z.boolean().optional(),
        theme: z.enum(['klar', 'morgenrot', 'wald', 'ozean', 'lavendel', 'sonne', 'nacht']).optional(),
        themeBackground: z.boolean().optional(),
        openLimit: z.number().int().min(1).max(500).nullable().optional(),
        timeZone: z.string().max(64).refine((tz) => {
          try { new Intl.DateTimeFormat('de-DE', { timeZone: tz }); return true; } catch { return false; }
        }, 'Unbekannte Zeitzone').optional(),
      })
      .parse(req.body);
    const { timeZone, followupDays, ...rest } = body;
    await getSettings(sql, req.user.id);
    const fields: Record<string, unknown> = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (followupDays) fields.followupDays = sql.json(followupDays);
    if (Object.keys(fields).length) {
      await sql`UPDATE user_settings SET ${sql(fields as Record<string, never>)}, updated_at = now() WHERE user_id = ${req.user.id}`;
    }
    if (timeZone) await sql`UPDATE users SET time_zone = ${timeZone} WHERE id = ${req.user.id}`;
    return { ...(await getSettings(sql, req.user.id)), timeZone: timeZone ?? req.user.timeZone };
  });
}
