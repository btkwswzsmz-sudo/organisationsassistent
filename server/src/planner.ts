import type { Sql } from './db.js';
import { suggestFollowUp } from './followup.js';
import { holidayName } from './holidays.js';
import { addLocal, localParts, startOfLocalDay, zonedTime } from './time.js';

/**
 * 14-Tage-Planung (regelbasiert, ohne KI): erstellt den bisherigen Plan als Momentaufnahme und
 * Vorschläge (Entlastung voller Tage, Neuplanung von Überfälligem, Zwischenreminder vor Fristen,
 * fehlende Wiedervorlagen). Es wird nichts geändert – Änderungen erst nach Freigabe (siehe executeItem).
 */

export const PLAN_DAYS = 14;
const PRIO_RANK = { niedrig: 0, normal: 1, hoch: 2, kritisch: 3 } as const;
type Prio = keyof typeof PRIO_RANK;

export interface PlanEntry {
  taskId: string;
  title: string;
  at: string;
  source: 'faellig' | 'wiedervorlage';
  priority: Prio;
  type: string;
  status: string;
  isHardDeadline: boolean;
  caseId: string | null;
  caseTitle: string | null;
  workspaceId: string;
  workspaceName: string;
  version: number;
  marker?: 'neu' | 'verschoben';
}
export interface PlanDay { date: string; weekday: number; holiday?: string; items: PlanEntry[] }
export interface Baseline {
  days: PlanDay[];
  overdue: PlanEntry[];
  capacity: number;
  timeZone: string;
}
export interface Proposal {
  kind: 'verschieben' | 'neu_planen' | 'wiedervorlage' | 'zwischenreminder' | 'hinweis';
  workspaceId: string;
  taskId?: string;
  caseId?: string | null;
  title: string;
  reason: string;
  previous?: Record<string, unknown>;
  proposed?: Record<string, unknown>;
  needsReview?: boolean;
}

export const dayKey = (d: Date, tz: string) => {
  const p = localParts(d, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
};
const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const fmtDay = (d: Date, tz: string) => {
  const p = localParts(d, tz);
  return `${WEEKDAYS[p.weekday]}, ${String(p.d).padStart(2, '0')}.${String(p.m).padStart(2, '0')}.`;
};
/** Gleiche Uhrzeit (lokal) an einem anderen Tag; ohne Uhrzeit 9:00. */
function atDay(dayStart: Date, tz: string, timeOf: Date | null, fallbackHour = 9): Date {
  const p = localParts(dayStart, tz);
  const t = timeOf ? localParts(timeOf, tz) : null;
  const hh = t && (t.hh !== 0 || t.mm !== 0) ? t.hh : fallbackHour;
  const mm = t && (t.hh !== 0 || t.mm !== 0) ? t.mm : 0;
  return zonedTime(p.y, p.m, p.d, hh, mm, tz);
}

interface Settings { dailyCapacity: number; holidayRegion?: string }

export async function buildPlan(
  sql: Sql, userId: string, ws: string[], tz: string, now: Date, settings: Settings,
): Promise<{ rangeStart: Date; rangeEnd: Date; baseline: Baseline; proposals: Proposal[] }> {
  const rangeStart = startOfLocalDay(now, tz);
  const rangeEnd = addLocal(rangeStart, tz, 'day', PLAN_DAYS);
  const dayStarts = Array.from({ length: PLAN_DAYS }, (_, i) => addLocal(rangeStart, tz, 'day', i));

  const rows = await sql<Array<Record<string, any>>>`
    SELECT t.id, t.title, t.type, t.status, t.priority, t.due_at, t.follow_up_at, t.window_end_at, t.is_hard_deadline,
      t.case_id, t.contact_id, t.postpone_count, t.version, t.workspace_id, c.title AS case_title, w.name AS workspace_name
    FROM tasks t JOIN workspaces w ON w.id = t.workspace_id LEFT JOIN cases c ON c.id = t.case_id
    WHERE t.workspace_id = ANY(${ws}::uuid[]) AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
      AND (t.assignee_user_id = ${userId} OR t.assignee_user_id IS NULL)`;

  const entry = (r: Record<string, any>): PlanEntry & { _at: Date } => {
    const at: Date = r.followUpAt ?? r.dueAt;
    return {
      taskId: r.id, title: r.title, at: at.toISOString(), _at: at,
      source: r.followUpAt ? 'wiedervorlage' : 'faellig',
      priority: r.priority, type: r.type, status: r.status, isHardDeadline: r.isHardDeadline,
      caseId: r.caseId, caseTitle: r.caseTitle, workspaceId: r.workspaceId, workspaceName: r.workspaceName,
      version: r.version,
    };
  };
  const strip = ({ _at, ...e }: PlanEntry & { _at: Date }): PlanEntry => (void _at, e);

  const dated = rows.filter((r) => r.followUpAt ?? r.dueAt).map(entry).sort((a, b) => +a._at - +b._at);
  const days: PlanDay[] = dayStarts.map((d) => ({
    date: dayKey(d, tz), weekday: localParts(d, tz).weekday, holiday: holidayName(dayKey(d, tz), settings.holidayRegion), items: [],
  }));
  const idx = new Map(days.map((d, i) => [d.date, i]));
  const overdue: Array<PlanEntry & { _at: Date }> = [];
  for (const e of dated) {
    if (e._at < rangeStart) overdue.push(e);
    else if (e._at < rangeEnd) days[idx.get(dayKey(e._at, tz))!].items.push(strip(e));
  }
  // Fristen behalten ihre Fälligkeit auch dann im Blick, wenn eine eigene Wiedervorlage davor liegt.
  const baseline: Baseline = { days, overdue: overdue.map(strip), capacity: settings.dailyCapacity, timeZone: tz };

  // ---------- Vorschläge ----------
  const load = days.map((d) => d.items.length);
  const isWorkday = (i: number) => days[i].weekday !== 0 && days[i].weekday !== 6 && !holidayName(days[i].date, settings.holidayRegion);
  const lateToday = localParts(now, tz).hh >= 16;
  const lightest = (from: number, to: number, maxLoad = Infinity) => {
    let best = -1;
    for (let i = Math.max(from, lateToday ? 1 : 0); i < Math.min(to, PLAN_DAYS); i++) {
      if (!isWorkday(i) || load[i] >= maxLoad) continue;
      if (best < 0 || load[i] < load[best]) best = i;
    }
    return best;
  };
  const proposals: Proposal[] = [];
  const touched = new Set<string>();
  const prev = (r: Record<string, any>) => ({
    dueAt: r.dueAt, followUpAt: r.followUpAt, status: r.status, version: r.version, priority: r.priority,
  });
  const byId = new Map(rows.map((r) => [r.id as string, r]));

  // 1. Überfälliges neu planen (verbindliche Fristen nie verschieben – nur Hinweis)
  for (const e of overdue) {
    const r = byId.get(e.taskId)!;
    if (r.isHardDeadline && !r.followUpAt) {
      proposals.push({
        kind: 'hinweis', workspaceId: r.workspaceId, taskId: r.id, caseId: r.caseId, needsReview: true,
        title: `Frist abgelaufen: ${r.title}`,
        reason: `Die verbindliche Frist war am ${fmtDay(r.dueAt, tz)} – bitte klären, ob sie erledigt ist oder bewusst geändert werden muss. Sie wird nicht automatisch verschoben.`,
      });
      continue;
    }
    const target = lightest(0, 5);
    if (target < 0) continue;
    const field = r.followUpAt ? 'followUpAt' : 'dueAt';
    const value = atDay(dayStarts[target], tz, e._at);
    proposals.push({
      kind: 'neu_planen', workspaceId: r.workspaceId, taskId: r.id, caseId: r.caseId,
      title: `${r.title} → ${fmtDay(value, tz)}`,
      reason: `Überfällig seit ${fmtDay(e._at, tz)} – Vorschlag: auf einen Tag mit wenig Last legen (${load[target]} Punkte geplant).`,
      previous: prev(r), proposed: { field, value: value.toISOString() },
    });
    load[target]++;
    touched.add(r.id);
  }

  // 2. Volle Tage entlasten
  for (let i = 0; i < PLAN_DAYS; i++) {
    const excess = load[i] - settings.dailyCapacity;
    if (excess <= 0) continue;
    const movable = days[i].items
      .filter((e) => !e.isHardDeadline && e.priority !== 'kritisch' && !touched.has(e.taskId))
      .sort((a, b) => PRIO_RANK[a.priority] - PRIO_RANK[b.priority] || +new Date(b.at) - +new Date(a.at));
    for (const e of movable.slice(0, excess)) {
      const target = lightest(i + 1, PLAN_DAYS, settings.dailyCapacity);
      if (target < 0) break;
      const r = byId.get(e.taskId)!;
      const value = atDay(dayStarts[target], tz, new Date(e.at));
      proposals.push({
        kind: 'verschieben', workspaceId: r.workspaceId, taskId: r.id, caseId: r.caseId,
        title: `${r.title} → ${fmtDay(value, tz)}`,
        reason: `Am ${fmtDay(dayStarts[i], tz)} sind ${days[i].items.length} Punkte geplant (deine Grenze: ${settings.dailyCapacity}). Priorität „${r.priority}“, keine verbindliche Frist.`,
        previous: prev(r), proposed: { field: r.followUpAt ? 'followUpAt' : 'dueAt', value: value.toISOString() },
      });
      load[i]--; load[target]++;
      touched.add(r.id);
    }
  }

  // 3. Zwischenreminder vor verbindlichen Fristen im Zeitraum
  const deadlines = rows.filter((r) => r.isHardDeadline && r.dueAt && r.dueAt > now && r.dueAt < rangeEnd);
  for (const r of deadlines) {
    const [prep] = await sql`
      SELECT 1 FROM tasks t WHERE t.id <> ${r.id} AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
        AND (t.depends_on_task_id = ${r.id} OR t.title = ${'Vorbereitung: ' + r.title}
             OR (${r.caseId}::uuid IS NOT NULL AND t.case_id = ${r.caseId}
                 AND coalesce(t.follow_up_at, t.due_at) BETWEEN ${now} AND ${r.dueAt}))
      LIMIT 1`;
    if (prep) continue;
    // drei Arbeitstage vorher, frühestens morgen bzw. heute
    let d = startOfLocalDay(r.dueAt, tz);
    for (let n = 0; n < 3; ) {
      d = addLocal(d, tz, 'day', -1);
      const wd = localParts(d, tz).weekday;
      if (wd !== 0 && wd !== 6 && !holidayName(dayKey(d, tz), settings.holidayRegion)) n++;
    }
    let when = zonedTime(...ymd(d, tz), 9, 0, tz);
    const earliest = lateToday ? atDay(addLocal(rangeStart, tz, 'day', 1), tz, null) : new Date(Math.max(+now, +atDay(rangeStart, tz, null)));
    if (when < earliest) when = earliest;
    if (when >= r.dueAt) continue;
    proposals.push({
      kind: 'zwischenreminder', workspaceId: r.workspaceId, caseId: r.caseId, taskId: r.id,
      title: `Zwischenreminder ${fmtDay(when, tz)}: Vorbereitung „${r.title}“`,
      reason: `Verbindliche Frist am ${fmtDay(r.dueAt, tz)} ohne vorherige Erinnerung oder Aufgabe im Vorgang.`,
      proposed: {
        newTask: {
          title: `Vorbereitung: ${r.title}`, type: 'erinnerung', priority: r.priority === 'kritisch' ? 'kritisch' : 'hoch',
          dueAt: when.toISOString(), caseId: r.caseId, workspaceId: r.workspaceId,
          description: `Zwischenreminder aus der 14-Tage-Planung zur verbindlichen Frist am ${fmtDay(r.dueAt, tz)}.`,
        },
      },
    });
  }

  // 4. Wartende Punkte ohne Wiedervorlage
  for (const r of rows) {
    if (touched.has(r.id) || r.status !== 'warten' || r.followUpAt || (r.dueAt && r.dueAt > now)) continue;
    const s = await suggestFollowUp(sql, r as never, userId, tz, now);
    proposals.push({
      kind: 'wiedervorlage', workspaceId: r.workspaceId, taskId: r.id, caseId: r.caseId,
      title: `Wiedervorlage für „${r.title}“ am ${fmtDay(new Date(s.dueAt), tz)}`,
      reason: `Wartet auf Rückmeldung ohne eigene Wiedervorlage. ${s.reasons.join(' ')}`,
      previous: prev(r), proposed: { field: 'followUpAt', value: s.dueAt },
    });
    touched.add(r.id);
  }

  // 5. Aktive Vorgänge ohne offene Wiedervorlage oder lange nicht aktualisiert
  const cases = await sql<Array<{ id: string; title: string; workspaceId: string; updatedAt: Date; missing: boolean }>>`
    SELECT c.id, c.title, c.workspace_id, c.updated_at,
      NOT EXISTS (SELECT 1 FROM tasks t WHERE t.case_id = c.id AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
                  AND coalesce(t.follow_up_at, t.due_at) IS NOT NULL) AS missing
    FROM cases c WHERE c.workspace_id = ANY(${ws}::uuid[]) AND c.status = 'aktiv'
    ORDER BY c.updated_at LIMIT 200`;
  let added = 0;
  for (const c of cases) {
    const ageDays = Math.floor((+now - +c.updatedAt) / 86400_000);
    if (c.missing && added < 5) {
      const target = lightest(1, 8, settings.dailyCapacity);
      if (target < 0) continue;
      const when = atDay(dayStarts[target], tz, null);
      proposals.push({
        kind: 'wiedervorlage', workspaceId: c.workspaceId, caseId: c.id,
        title: `Wiedervorlage „${c.title}“ am ${fmtDay(when, tz)}`,
        reason: `Aktiver Vorgang ohne offene Aufgabe mit Termin${ageDays >= 30 ? `, zuletzt vor ${ageDays} Tagen aktualisiert` : ''}.`,
        proposed: {
          newTask: {
            title: `Wiedervorlage: ${c.title}`, type: 'erinnerung', priority: 'normal', dueAt: when.toISOString(),
            caseId: c.id, workspaceId: c.workspaceId, description: 'Wiedervorlage aus der 14-Tage-Planung.',
          },
        },
      });
      load[target]++;
      added++;
    } else if (!c.missing && ageDays >= 30) {
      proposals.push({
        kind: 'hinweis', workspaceId: c.workspaceId, caseId: c.id,
        title: `Lange nicht aktualisiert: ${c.title}`,
        reason: `Zuletzt vor ${ageDays} Tagen aktualisiert. Ist der Stand noch aktuell?`,
      });
    }
  }
  return { rangeStart, rangeEnd, baseline, proposals };
}

function ymd(d: Date, tz: string): [number, number, number] {
  const p = localParts(d, tz);
  return [p.y, p.m, p.d];
}

/**
 * Gegenüberstellung: wendet Vorschläge (vorgeschlagen/bestätigt/ausgeführt) auf den bisherigen Plan an.
 * Abgelehnte und zurückgestellte Vorschläge bleiben unberücksichtigt.
 */
export function projectPlan(baseline: Baseline, items: Array<{ status: string; taskId: string | null; proposed: any; kind: string }>) {
  const tz = baseline.timeZone;
  const days: PlanDay[] = baseline.days.map((d) => ({ ...d, items: d.items.map((e) => ({ ...e })) }));
  const overdue = baseline.overdue.map((e) => ({ ...e }));
  const index = new Map(days.map((d, i) => [d.date, i]));
  const active = items.filter((i) => ['vorgeschlagen', 'bestaetigt', 'ausgefuehrt'].includes(i.status) && i.proposed);
  for (const it of active) {
    if (it.proposed.field && it.taskId) {
      let e: PlanEntry | undefined;
      for (const d of days) {
        const k = d.items.findIndex((x) => x.taskId === it.taskId);
        if (k >= 0) { e = d.items.splice(k, 1)[0]; break; }
      }
      if (!e) {
        const k = overdue.findIndex((x) => x.taskId === it.taskId);
        if (k >= 0) e = overdue.splice(k, 1)[0];
      }
      if (!e) continue;
      const at = new Date(it.proposed.value);
      const i = index.get(dayKey(at, tz));
      if (i !== undefined) days[i].items.push({ ...e, at: at.toISOString(), source: it.proposed.field === 'followUpAt' ? 'wiedervorlage' : 'faellig', marker: 'verschoben' });
    } else if (it.proposed.newTask) {
      const n = it.proposed.newTask;
      const at = new Date(n.dueAt);
      const i = index.get(dayKey(at, tz));
      if (i !== undefined) {
        days[i].items.push({
          taskId: '', title: n.title, at: at.toISOString(), source: 'faellig', priority: n.priority, type: n.type,
          status: 'offen', isHardDeadline: false, caseId: n.caseId ?? null, caseTitle: null,
          workspaceId: n.workspaceId, workspaceName: '', version: 0, marker: 'neu',
        });
      }
    }
  }
  for (const d of days) d.items.sort((a, b) => +new Date(a.at) - +new Date(b.at));
  return { days, overdue };
}

/** Letzter geplanter Planungszeitpunkt (Wochentag + Uhrzeit) vor oder gleich now. */
export function lastScheduledPlanning(now: Date, tz: string, weekday: number, time: string): Date {
  const [hh, mm] = time.split(':').map(Number);
  let d = startOfLocalDay(now, tz);
  for (let i = 0; i < 8; i++) {
    const p = localParts(d, tz);
    if (p.weekday === weekday) {
      const at = zonedTime(p.y, p.m, p.d, hh, mm, tz);
      if (at <= now) return at;
    }
    d = addLocal(d, tz, 'day', -1);
  }
  return addLocal(now, tz, 'week', -1);
}
