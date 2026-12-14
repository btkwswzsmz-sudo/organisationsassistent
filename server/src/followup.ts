import type { Sql } from './db.js';
import { holidayName } from './holidays.js';
import { addLocal, localParts, zonedTime } from './time.js';

export interface FollowUpSuggestion {
  dueAt: string;
  days: number;
  basis: 'historie' | 'standard';
  reasons: string[];
}

interface TaskLike {
  id: string;
  caseId: string | null;
  contactId: string | null;
  priority: 'niedrig' | 'normal' | 'hoch' | 'kritisch';
  postponeCount: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Regelbasierter Vorschlag für die nächste Wiedervorlage (funktioniert ohne KI).
 * Grundlage: bisherige Rückfrageabstände im Vorgang bzw. beim Ansprechpartner,
 * sonst das konfigurierbare Standardintervall je Priorität. Verbindliche Fristen werden berücksichtigt.
 */
export async function suggestFollowUp(
  sql: Sql, task: TaskLike, userId: string, tz: string, now = new Date(),
): Promise<FollowUpSuggestion> {
  const reasons: string[] = [];
  const scope = task.caseId ? sql`t.case_id = ${task.caseId}` : task.contactId ? sql`t.contact_id = ${task.contactId}` : null;
  let days: number | null = null;
  let basis: FollowUpSuggestion['basis'] = 'standard';

  if (scope) {
    const done = await sql<{ completedAt: Date }[]>`
      SELECT t.completed_at FROM tasks t
      WHERE ${scope} AND t.type = 'rueckfrage' AND t.status = 'erledigt' AND t.completed_at IS NOT NULL
      ORDER BY t.completed_at DESC LIMIT 10`;
    const gaps: number[] = [];
    for (let i = 0; i < done.length - 1; i++) {
      const g = (done[i].completedAt.getTime() - done[i + 1].completedAt.getTime()) / 86400_000;
      if (g >= 0.5) gaps.push(g);
    }
    if (gaps.length >= 1) {
      days = Math.max(1, Math.round(median(gaps)));
      basis = 'historie';
      reasons.push(
        `Bisherige Rückfragen ${task.caseId ? 'in diesem Vorgang' : 'bei diesem Ansprechpartner'} lagen im Mittel (Median aus ${gaps.length} Abständen) ${days} Tage auseinander.`,
      );
    }
  }
  if (days === null) {
    const [s] = await sql<{ followupDays: Record<string, number> }[]>`SELECT followup_days FROM user_settings WHERE user_id = ${userId}`;
    days = s?.followupDays?.[task.priority] ?? 7;
    reasons.push(`Keine ausreichende Historie – Standardintervall für Priorität „${task.priority}“: ${days} Tage.`);
  }

  // Vorschlag auf 9:00 Uhr Ortszeit legen
  const base = addLocal(now, tz, 'day', days);
  const p = localParts(base, tz);
  let due = zonedTime(p.y, p.m, p.d, 9, 0, tz);

  // Wochenende und gesetzliche Feiertage vermeiden
  const [reg] = await sql<{ holidayRegion: string }[]>`SELECT holiday_region FROM user_settings WHERE user_id = ${userId}`;
  const region = reg?.holidayRegion ?? 'DE';
  const skipped: string[] = [];
  for (let i = 0; i < 10; i++) {
    const lp = localParts(due, tz);
    const k = `${lp.y}-${String(lp.m).padStart(2, '0')}-${String(lp.d).padStart(2, '0')}`;
    const hol = holidayName(k, region);
    if (lp.weekday !== 0 && lp.weekday !== 6 && !hol) break;
    skipped.push(hol ?? 'Wochenende');
    due = addLocal(due, tz, 'day', 1);
  }
  if (skipped.length) reasons.push(`Auf den nächsten Werktag gelegt (${[...new Set(skipped)].join(', ')}).`);

  // Vor einer verbindlichen Frist im selben Vorgang nachfassen
  if (task.caseId) {
    const [dl] = await sql<{ dueAt: Date; title: string }[]>`
      SELECT due_at, title FROM tasks
      WHERE case_id = ${task.caseId} AND is_hard_deadline AND id <> ${task.id}
        AND status NOT IN ('erledigt', 'nicht_erforderlich') AND due_at > ${now}
      ORDER BY due_at LIMIT 1`;
    if (dl && due.getTime() > dl.dueAt.getTime() - 86400_000) {
      // Wiedervorlage muss VOR der Frist liegen: zwei Tage vorher (9:00, kein Wochenende), sonst auf halber Strecke.
      const dp = localParts(addLocal(dl.dueAt, tz, 'day', -2), tz);
      let candidate = zonedTime(dp.y, dp.m, dp.d, 9, 0, tz);
      const cwd = localParts(candidate, tz).weekday;
      if (cwd === 6 || cwd === 0) candidate = addLocal(candidate, tz, 'day', cwd === 6 ? -1 : -2);
      if (candidate.getTime() <= now.getTime() + 3600_000) {
        const half = now.getTime() + (dl.dueAt.getTime() - now.getTime()) / 2;
        candidate = new Date(Math.ceil(half / 900_000) * 900_000); // auf Viertelstunde
        if (candidate >= dl.dueAt) candidate = new Date(half);
      }
      due = candidate;
      reasons.push(`Vor die verbindliche Frist „${dl.title}“ gelegt, damit noch Zeit zum Handeln bleibt.`);
    }
  }
  if (task.postponeCount >= 2) {
    reasons.push(`Hinweis: Diese Aufgabe wurde bereits ${task.postponeCount}-mal verschoben.`);
  }
  return { dueAt: due.toISOString(), days, basis, reasons };
}
