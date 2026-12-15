import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../context';
import { formatFull } from '../format';

export interface Overview {
  open: number; overdue: number; dueToday: number; withoutFollowUp: number; idle: number; deadlineSoon: number;
  doneThisWeek: number; doneLastWeek: number; openLimit: number | null;
  weeks: Array<{ weekStart: string; created: number; done: number; openAtEnd: number }>;
  idleList: Array<{ id: string; title: string; updatedAt: string }>;
}

export function useOverview() {
  const { scopeParam } = useApp();
  return useQuery({
    queryKey: ['todos', 'overview', scopeParam],
    queryFn: () => api<Overview>(`/api/todos/overview${scopeParam ? '?' + scopeParam : ''}`),
  });
}

// Eigene, wechselnde Ermutigungen (eine pro Tag)
const CHEERS = [
  'Ein Schritt nach dem anderen – du bist dran.',
  'Kleine Schritte bringen auch ans Ziel.',
  'Heute eine Sache erledigen ist besser als morgen drei planen.',
  'Klarer Kopf, klare Liste.',
  'Was du heute abschließt, wartet morgen nicht mehr auf dich.',
  'Fang mit dem Leichtesten an – der Rest folgt.',
  'Ordnung ist halbe Arbeit. Die andere Hälfte schaffst du auch.',
];

/** Kurze, motivierende Zeile über der Liste (auf Grundlage echter Zahlen). */
export function motivation(o: Overview): { text: string; warn?: boolean } {
  if (o.openLimit && o.open > o.openLimit) {
    return { text: `${o.open} offene Aufgaben – mehr als deine Grenze von ${o.openLimit}. Vielleicht kann etwas ins Archiv oder warten?`, warn: true };
  }
  if (o.overdue > 0) return { text: `${o.overdue} ${o.overdue === 1 ? 'Wiedervorlage ist' : 'Wiedervorlagen sind'} fällig. Eine davon jetzt angehen?`, warn: true };
  if (o.doneThisWeek > 0) {
    const more = o.doneThisWeek > o.doneLastWeek && o.doneLastWeek > 0 ? ' Mehr als letzte Woche!' : '';
    return { text: `Diese Woche schon ${o.doneThisWeek} erledigt.${more} Weiter so!` };
  }
  if (o.open === 0) return { text: 'Alles erledigt. Genieß den freien Kopf!' };
  const day = Math.floor(Date.now() / 86400_000);
  return { text: (o.overdue === 0 ? 'Nichts überfällig. ' : '') + CHEERS[day % CHEERS.length] };
}

const weekLabel = (iso: string) => {
  const d = new Date(iso + 'T12:00:00');
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
};

/** Überwachung: Kennzahlen und Wochenverlauf der offenen und erledigten Aufgaben. */
export function OverviewPage() {
  const q = useOverview();
  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (q.error || !q.data) return <div className="alert error">{(q.error as Error)?.message}</div>;
  const o = q.data;
  const m = motivation(o);
  const over = !!o.openLimit && o.open > o.openLimit;
  return (
    <>
      <h1>Überblick</h1>
      <p className={'motivation' + (m.warn ? ' warn' : '')}>{m.text}</p>
      <div className="kpis">
        <Kpi n={o.open} label={o.openLimit ? `offen (Grenze ${o.openLimit})` : 'offen'} warn={over} to="/" />
        <Kpi n={o.overdue} label="Wiedervorlage fällig" warn={o.overdue > 0} to="/" />
        <Kpi n={o.dueToday} label="heute dran" to="/" />
        <Kpi n={o.withoutFollowUp} label="ohne Wiedervorlage" to="/" />
        <Kpi n={o.deadlineSoon} label="Frist in 14 Tagen" warn={o.deadlineSoon > 0} to="/" />
        <Kpi n={o.doneThisWeek} label={`diese Woche erledigt (Vorwoche ${o.doneLastWeek})`} to="/archiv" />
      </div>

      <h2>Offene Aufgaben am Wochenende</h2>
      <Bars values={o.weeks.map((w) => w.openAtEnd)} labels={o.weeks.map((w) => weekLabel(w.weekStart))} unit="offen" limit={o.openLimit} />
      <h2>Erledigt pro Woche</h2>
      <Bars values={o.weeks.map((w) => w.done)} labels={o.weeks.map((w) => weekLabel(w.weekStart))} unit="erledigt" />
      <details style={{ marginTop: 10 }}>
        <summary className="summary-btn">Als Tabelle</summary>
        <table className="data">
          <thead><tr><th>Woche ab</th><th>neu</th><th>erledigt</th><th>offen am Ende</th></tr></thead>
          <tbody>{o.weeks.map((w) => <tr key={w.weekStart}><td>{weekLabel(w.weekStart)}</td><td>{w.created}</td><td>{w.done}</td><td>{w.openAtEnd}</td></tr>)}</tbody>
        </table>
      </details>

      {o.idleList.length > 0 && (
        <>
          <h2>Seit über 2 Wochen unberührt</h2>
          <ul className="list">
            {o.idleList.map((t) => (
              <li key={t.id} className="card"><Link to={`/todo/${t.id}`}>{t.title}</Link>
                <div className="meta">zuletzt geändert {formatFull(t.updatedAt)}</div></li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small-note">Die Grenze für offene Aufgaben stellst du unter <Link to="/mehr">Mehr</Link> ein.</p>
    </>
  );
}

function Kpi({ n, label, warn, to }: { n: number; label: string; warn?: boolean; to: string }) {
  return (
    <Link to={to} className={'kpi' + (warn ? ' warn' : '')}>
      <div className="num">{n}</div>
      <div className="lbl">{label}</div>
    </Link>
  );
}

/** Ein Datenreihen-Säulendiagramm (eine Farbe, Werte direkt beschriftet, Tabelle als Alternative). */
function Bars({ values, labels, unit, limit }: { values: number[]; labels: string[]; unit: string; limit?: number | null }) {
  const max = Math.max(1, ...values, limit ?? 0);
  return (
    <div role="img" aria-label={values.map((v, i) => `${labels[i]}: ${v} ${unit}`).join(', ')} style={{ paddingTop: 20, position: 'relative' }}>
      <div className="bars" style={{ position: 'relative' }}>
        {limit ? <div className="limit-line" style={{ bottom: `${(limit / max) * 100}%` }}><span>Grenze {limit}</span></div> : null}
        {values.map((v, i) => (
          <div key={i} className="bar" tabIndex={0} title={`Woche ab ${labels[i]}: ${v} ${unit}`}
            style={{ height: `${(v / max) * 100}%` }}>
            <span className="bar-val">{v}</span>
          </div>
        ))}
      </div>
      <div className="bars-x">{labels.map((l) => <span key={l}>{l}</span>)}</div>
    </div>
  );
}
