import type { Priority, TaskStatus, TaskType } from './api';

export const statusLabel: Record<TaskStatus, string> = {
  offen: 'Offen', in_bearbeitung: 'In Bearbeitung', warten: 'Warten auf Rückmeldung', teilweise: 'Teilweise erledigt',
  erledigt: 'Erledigt', verschoben: 'Verschoben', nicht_erforderlich: 'Nicht mehr erforderlich',
};
export const typeLabel: Record<TaskType, string> = { aktion: 'Aufgabe', rueckfrage: 'Rückfrage', erinnerung: 'Erinnerung' };
export const priorityLabel: Record<Priority, string> = { niedrig: 'Niedrig', normal: 'Normal', hoch: 'Hoch', kritisch: 'Kritisch' };
export const caseStatusLabel = { aktiv: 'Aktiv', ruhend: 'Ruhend', abgeschlossen: 'Abgeschlossen', archiviert: 'Archiviert' } as const;
export const kindLabel = { privat: 'Privat', geschaeftlich: 'Geschäftlich', gemeinsam: 'Gemeinsam' } as const;
export const roleLabel = { owner: 'Eigentümer', admin: 'Administrator', editor: 'Bearbeiter', reader: 'Leser' } as const;
export const originLabel = { benutzer: 'Benutzer', ki: 'KI-initiiert', gemeinsam: 'Gemeinsam entwickelt', system: 'Systemregel' } as const;
export const deadlineKindLabel = { rechtlich: 'rechtliche Frist', vertraglich: 'vertragliche Frist', sonstig: 'verbindliche Frist' } as const;
/** Überschrift mit großem Anfangsbuchstaben, z. B. „Verbindliche Frist“, „Rechtliche Frist“. */
export function deadlineHeading(kind: keyof typeof deadlineKindLabel | null | undefined): string {
  const l = deadlineKindLabel[kind ?? 'sonstig'];
  return l.charAt(0).toUpperCase() + l.slice(1);
}
export const recurrenceLabel = { daily: 'täglich', weekly: 'wöchentlich', monthly: 'monatlich', yearly: 'jährlich' } as const;

const dayFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const fullFmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });

function startOfDay(d: Date) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

/** "heute 10:00", "morgen 09:00", "Mo., 22.12. 09:00" */
export function formatDue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = Math.round((startOfDay(d).getTime() - startOfDay(new Date()).getTime()) / 86400_000);
  const time = d.getHours() === 0 && d.getMinutes() === 0 ? '' : ' ' + timeFmt.format(d);
  if (diff === 0) return 'heute' + time;
  if (diff === 1) return 'morgen' + time;
  if (diff === -1) return 'gestern' + time;
  return dayFmt.format(d) + time;
}
export const formatFull = (iso: string | null) => (iso ? fullFmt.format(new Date(iso)) : '');
export const isOverdue = (iso: string | null) => !!iso && new Date(iso).getTime() < Date.now();

/** ISO-Zeitpunkt -> Wert für <input type="datetime-local"> in lokaler Zeit */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);

export function addDays(n: number, hour = 9): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

export const followUpKindLabel = { rueckfrage: 'Rückfrage', email: 'E-Mail', abarbeiten: 'Abarbeiten', frei: 'Eigene Notiz' } as const;
/** Kurztext der Wiedervorlage, z. B. „Rückfrage · morgen 09:00“ */
export function followUpText(kind: keyof typeof followUpKindLabel | null, note: string, at: string | null) {
  const what = kind === 'frei' && note ? note : kind ? followUpKindLabel[kind] : '';
  return [what, formatDue(at)].filter(Boolean).join(' · ');
}
