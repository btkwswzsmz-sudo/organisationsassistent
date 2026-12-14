import type { Sql } from './db.js';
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

  // Wochenende vermeiden
  const wd = localParts(due, tz).weekday;
  if (wd === 6 || wd === 0) {
    due = addLocal(due, tz, 'day', wd === 6 ? 2 : 1);
    reasons.push('Auf Montag gelegt, weil der Termin auf ein Wochenende fiele.');
  }

  // Vor einer verbindlichen Frist im selben Vorgang nachfassen
  if (task.caseId) {
    const [dl] = await sql<{ dueAt: Date; title: string }[]>`
      SELECT due_at, title FROM tasks
      WHERE case_id = ${task.caseId} AND is_hard_deadline AND id <> ${task.id}
        AND status NOT IN ('erledigt', 'nicht_erforderlich') AND due_at > ${now}
      ORDER BY due_at LIMIT 1`;
    if (dl && due.getTime() > dl.dueAt.getTime() - 86400_000) {
      const candidate = addLocal(dl.dueAt, tz, 'day', -2);
      const tomorrow = addLocal(now, tz, 'day', 1);
      due = candidate.getTime() > tomorrow.getTime() ? candidate : tomorrow;
      reasons.push(`Vorgezogen wegen der verbindlichen Frist „${dl.title}“.`);
    }
  }
  if (task.postponeCount >= 2) {
    reasons.push(`Hinweis: Diese Aufgabe wurde bereits ${task.postponeCount}-mal verschoben.`);
  }
  return { dueAt: due.toISOString(), days, basis, reasons };
}
