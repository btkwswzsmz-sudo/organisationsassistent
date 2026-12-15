import type { FastifyInstance } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { HttpError } from '../errors.js';

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/** Text für ICS maskieren (RFC 5545) und lange Zeilen falten. */
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line: string) {
  const out: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 74) {
    let cut = 74;
    while (Buffer.byteLength(rest.slice(0, cut)) > 74) cut--;
    out.push(rest.slice(0, cut));
    rest = ' ' + rest.slice(cut);
  }
  out.push(rest);
  return out.join('\r\n');
}
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Kalender-Abo (Etappe 5): Wiedervorlagen und verbindliche Fristen als abonnierbarer Kalender
 * (iPhone, Mac, Outlook, Google). Nur lesend. Standardmäßig mit neutralen Titeln – Kalenderdienste
 * (z. B. iCloud-Synchronisierung) sehen dann keine Inhalte; ausführliche Titel nur auf ausdrücklichen Wunsch.
 */
export async function calendarRoutes(app: FastifyInstance) {
  const { sql } = app;
  const origin = () => config.appOrigin.replace(/\/$/, '');

  app.get('/api/calendar', async (req) => {
    const [f] = await sql<{ detailed: boolean; createdAt: Date; lastUsedAt: Date | null }[]>`
      SELECT detailed, created_at, last_used_at FROM calendar_feeds WHERE user_id = ${req.user.id}`;
    return f ? { active: true, ...f } : { active: false };
  });

  // Neuen geheimen Link erzeugen (ein alter wird damit ungültig). Der Link wird nur dieses eine Mal angezeigt.
  app.post('/api/calendar', async (req) => {
    const body = z.object({ detailed: z.boolean().default(false) }).parse(req.body ?? {});
    const token = randomBytes(24).toString('base64url');
    await sql`
      INSERT INTO calendar_feeds (user_id, token_hash, detailed) VALUES (${req.user.id}, ${hash(token)}, ${body.detailed})
      ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, detailed = EXCLUDED.detailed,
        created_at = now(), last_used_at = NULL`;
    const url = `${origin()}/kalender/${token}.ics`;
    return { url, webcal: url.replace(/^https?:/, 'webcal:'), detailed: body.detailed };
  });

  app.patch('/api/calendar', async (req) => {
    const body = z.object({ detailed: z.boolean() }).parse(req.body);
    const r = await sql`UPDATE calendar_feeds SET detailed = ${body.detailed} WHERE user_id = ${req.user.id} RETURNING detailed`;
    if (!r.length) throw new HttpError(404, 'not_found', 'Kein Kalender-Abo eingerichtet');
    return { detailed: body.detailed };
  });

  app.post('/api/calendar/delete', async (req) => {
    await sql`DELETE FROM calendar_feeds WHERE user_id = ${req.user.id}`;
    return { ok: true };
  });

  // Der Abo-Link selbst (ohne Anmeldung, geschützt durch das Geheimnis im Link)
  app.get('/kalender/:file', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { file } = z.object({ file: z.string().regex(/^[A-Za-z0-9_-]{20,64}\.ics$/) }).parse(req.params);
    const token = file.slice(0, -4);
    const [f] = await sql<{ userId: string; detailed: boolean; timeZone: string }[]>`
      SELECT f.user_id, f.detailed, u.time_zone FROM calendar_feeds f JOIN users u ON u.id = f.user_id
      WHERE f.token_hash = ${hash(token)} AND u.deleted_at IS NULL`;
    if (!f) throw new HttpError(404, 'not_found', 'Kalender nicht gefunden');
    await sql`UPDATE calendar_feeds SET last_used_at = now() WHERE user_id = ${f.userId}`;

    const ws = (await sql<{ workspaceId: string }[]>`SELECT workspace_id FROM memberships WHERE user_id = ${f.userId}`).map((r) => r.workspaceId);
    const followUps = await sql<{ id: string; title: string; followUpAt: Date; followUpKind: string | null; followUpNote: string; updatedAt: Date }[]>`
      SELECT id, title, follow_up_at, follow_up_kind, follow_up_note, updated_at FROM cases
      WHERE workspace_id = ANY(${ws}::uuid[]) AND status IN ('aktiv', 'ruhend') AND follow_up_at IS NOT NULL
        AND follow_up_at > now() - interval '14 days' AND follow_up_at < now() + interval '365 days'
        AND coalesce(responsible_user_id, created_by) = ${f.userId}`;
    const deadlines = await sql<{ id: string; caseId: string | null; title: string; caseTitle: string | null; dueAt: Date; updatedAt: Date }[]>`
      SELECT t.id, t.case_id, t.title, c.title AS case_title, t.due_at, t.updated_at FROM tasks t LEFT JOIN cases c ON c.id = t.case_id
      WHERE t.workspace_id = ANY(${ws}::uuid[]) AND t.is_hard_deadline AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
        AND t.due_at > now() - interval '14 days' AND t.due_at < now() + interval '365 days'`;

    const kind: Record<string, string> = { rueckfrage: 'Rückfrage', email: 'E-Mail', abarbeiten: 'Abarbeiten', frei: 'Wiedervorlage' };
    const now = stamp(new Date());
    const host = new URL(origin()).hostname;
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Organisationsassistent//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'X-WR-CALNAME:Organisationsassistent', `X-WR-TIMEZONE:${f.timeZone}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
    for (const c of followUps) {
      const what = kind[c.followUpKind ?? ''] ?? 'Wiedervorlage';
      const summary = f.detailed ? `${what}: ${c.title}` : `${what} (Organisationsassistent)`;
      const desc = f.detailed && c.followUpNote ? `${c.followUpNote}\n` : '';
      const start = new Date(c.followUpAt);
      lines.push('BEGIN:VEVENT', `UID:wv-${c.id}-${stamp(start)}@${host}`, `DTSTAMP:${now}`, `LAST-MODIFIED:${stamp(new Date(c.updatedAt))}`,
        `DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(start.getTime() + 15 * 60_000))}`,
        `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc(desc + 'In der App öffnen: ' + origin() + '/todo/' + c.id)}`,
        `URL:${origin()}/todo/${c.id}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
    }
    for (const t of deadlines) {
      const due = new Date(t.dueAt);
      const summary = f.detailed ? `Frist: ${t.title}${t.caseTitle && t.caseTitle !== t.title ? ` (${t.caseTitle})` : ''}` : 'Frist (Organisationsassistent)';
      const link = t.caseId ? `${origin()}/todo/${t.caseId}` : `${origin()}/aufgaben/${t.id}`;
      lines.push('BEGIN:VEVENT', `UID:frist-${t.id}@${host}`, `DTSTAMP:${now}`, `LAST-MODIFIED:${stamp(new Date(t.updatedAt))}`,
        `DTSTART:${stamp(new Date(due.getTime() - 30 * 60_000))}`, `DTEND:${stamp(due)}`,
        `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc('Verbindliche Frist. In der App öffnen: ' + link)}`, `URL:${link}`,
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(summary)}`, 'TRIGGER:-P3D', 'END:VALARM',
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(summary)}`, 'TRIGGER:-P1D', 'END:VALARM',
        'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    reply.header('content-type', 'text/calendar; charset=utf-8')
      .header('cache-control', 'private, max-age=300')
      .header('content-disposition', 'inline; filename="organisationsassistent.ics"');
    return lines.map(fold).join('\r\n') + '\r\n';
  });
}
