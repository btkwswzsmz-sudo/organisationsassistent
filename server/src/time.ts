/**
 * Zeitzonen-Hilfen ohne externe Bibliothek. Alle Daten werden in UTC gespeichert;
 * Kalenderrechnungen (Wiederholungen, "heute", Wochenenden) erfolgen in der Zeitzone des Benutzers,
 * damit Sommer-/Winterzeitwechsel die Uhrzeit nicht verschieben.
 */
export interface LocalParts { y: number; m: number; d: number; hh: number; mm: number; weekday: number }

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(date: Date, tz: string): LocalParts & { ss: number } {
  const p = Object.fromEntries(fmt(tz).formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, ss: +p.second, weekday: WD[p.weekday],
  };
}

function offsetMs(date: Date, tz: string) {
  const p = localParts(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(date.getTime() / 1000) * 1000;
}

/** Erzeugt den UTC-Zeitpunkt für eine lokale Uhrzeit in der angegebenen Zeitzone. */
export function zonedTime(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let result = guess - offsetMs(new Date(guess), tz);
  const second = guess - offsetMs(new Date(result), tz);
  if (second !== result) result = second;
  return new Date(result);
}

/** Addiert Kalendertage/-monate in lokaler Zeit (Uhrzeit bleibt über DST-Wechsel gleich). */
export function addLocal(date: Date, tz: string, unit: 'day' | 'week' | 'month' | 'year', n: number): Date {
  const p = localParts(date, tz);
  let { y, m, d } = p;
  if (unit === 'day') d += n;
  if (unit === 'week') d += 7 * n;
  if (unit === 'month' || unit === 'year') {
    const total = (unit === 'year' ? 12 * n : n) + (m - 1);
    y += Math.floor(total / 12);
    m = (((total % 12) + 12) % 12) + 1;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    d = Math.min(d, lastDay); // 31. Januar + 1 Monat = 28./29. Februar
  }
  const norm = new Date(Date.UTC(y, m - 1, d));
  return zonedTime(norm.getUTCFullYear(), norm.getUTCMonth() + 1, norm.getUTCDate(), p.hh, p.mm, tz);
}

export function startOfLocalDay(date: Date, tz: string): Date {
  const p = localParts(date, tz);
  return zonedTime(p.y, p.m, p.d, 0, 0, tz);
}
