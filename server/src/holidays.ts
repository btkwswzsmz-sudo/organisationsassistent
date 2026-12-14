/**
 * Gesetzliche Feiertage in Deutschland (bundesweit und je Bundesland), ohne externe Daten.
 * Region: 'DE' (nur bundesweite) oder 'DE-BW', 'DE-BY', … (ISO 3166-2).
 */
export const REGIONS: Record<string, string> = {
  DE: 'Nur bundesweite Feiertage', 'DE-BW': 'Baden-Württemberg', 'DE-BY': 'Bayern', 'DE-BE': 'Berlin',
  'DE-BB': 'Brandenburg', 'DE-HB': 'Bremen', 'DE-HH': 'Hamburg', 'DE-HE': 'Hessen', 'DE-MV': 'Mecklenburg-Vorpommern',
  'DE-NI': 'Niedersachsen', 'DE-NW': 'Nordrhein-Westfalen', 'DE-RP': 'Rheinland-Pfalz', 'DE-SL': 'Saarland',
  'DE-SN': 'Sachsen', 'DE-ST': 'Sachsen-Anhalt', 'DE-SH': 'Schleswig-Holstein', 'DE-TH': 'Thüringen',
};

function easter(y: number): Date {
  // Gauß/Anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}
const key = (d: Date) => d.toISOString().slice(0, 10);
const plus = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);

const cache = new Map<string, Map<string, string>>();

export function holidays(year: number, region = 'DE'): Map<string, string> {
  const ck = `${year}:${region}`;
  const hit = cache.get(ck);
  if (hit) return hit;
  const e = easter(year);
  const d = (m: number, day: number) => new Date(Date.UTC(year, m - 1, day));
  const r = region.replace('DE-', '');
  const list: Array<[Date, string, string[] | null]> = [
    [d(1, 1), 'Neujahr', null],
    [d(1, 6), 'Heilige Drei Könige', ['BW', 'BY', 'ST']],
    [d(3, 8), 'Internationaler Frauentag', ['BE', 'MV']],
    [plus(e, -2), 'Karfreitag', null],
    [plus(e, 1), 'Ostermontag', null],
    [d(5, 1), 'Tag der Arbeit', null],
    [plus(e, 39), 'Christi Himmelfahrt', null],
    [plus(e, 50), 'Pfingstmontag', null],
    [plus(e, 60), 'Fronleichnam', ['BW', 'BY', 'HE', 'NW', 'RP', 'SL']],
    [d(8, 15), 'Mariä Himmelfahrt', ['SL']],
    [d(9, 20), 'Weltkindertag', ['TH']],
    [d(10, 3), 'Tag der Deutschen Einheit', null],
    [d(10, 31), 'Reformationstag', ['BB', 'HB', 'HH', 'MV', 'NI', 'SN', 'ST', 'SH', 'TH']],
    [d(11, 1), 'Allerheiligen', ['BW', 'BY', 'NW', 'RP', 'SL']],
    [d(12, 25), '1. Weihnachtstag', null],
    [d(12, 26), '2. Weihnachtstag', null],
  ];
  // Buß- und Bettag (Sachsen): Mittwoch vor dem 23. November
  const nov22 = d(11, 22);
  list.push([plus(nov22, -((nov22.getUTCDay() + 4) % 7)), 'Buß- und Bettag', ['SN']]);
  const map = new Map<string, string>();
  for (const [date, name, regions] of list) if (!regions || regions.includes(r)) map.set(key(date), name);
  cache.set(ck, map);
  return map;
}

/** Feiertagsname für einen lokalen Kalendertag (YYYY-MM-DD), sonst undefined. */
export function holidayName(dayKey: string, region = 'DE'): string | undefined {
  return holidays(Number(dayKey.slice(0, 4)), region).get(dayKey);
}
