import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type Task } from '../api';
import { useInvalidate } from '../components/TaskItem';
import { useApp } from '../context';
import { TaskItem } from '../components/TaskItem';
import { formatDue } from '../format';
import { IconLock } from '../icons';

interface Today {
  checkIns: Task[]; overdue: Task[]; today: Task[]; waiting: Task[]; deadlines: Task[];
  staleCases: Array<{ id: string; title: string; updatedAt: string; workspaceName: string; missingFollowup: boolean }>;
  inboxCount: number;
}

export function TodayPage() {
  const { scopeParam, user } = useApp();
  const q = useQuery({ queryKey: ['today', scopeParam], queryFn: () => api<Today>(`/api/today?${scopeParam}`), refetchInterval: 60_000 });
  const d = q.data;
  const due = useQuery({ queryKey: ['planning-due'], queryFn: () => api<{ due: boolean; openSessionId: string | null }>('/api/planning/due') });
  const hour = new Date().getHours();
  const greet = hour < 11 ? 'Guten Morgen' : hour < 18 ? 'Hallo' : 'Guten Abend';
  const date = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  return (
    <>
      <h1>{greet}, {user.displayName.split(' ')[0]}</h1>
      <p className="muted">{date}</p>
      {q.isError && <div className="alert error">Konnte Tagesübersicht nicht laden.</div>}
      <Onboarding />
      {d && (
        <>
          {due.data?.due && (
            <div className="alert warn">
              Deine 14-Tage-Planung steht an. <Link to={due.data.openSessionId ? `/planung/${due.data.openSessionId}` : '/planung'}>Jetzt planen</Link>
            </div>
          )}
          {d.inboxCount > 0 && (
            <div className="alert">
              <Link to="/eingang">{d.inboxCount} {d.inboxCount === 1 ? 'Eintrag' : 'Einträge'} im Eingangskorb</Link> noch zuordnen.
            </div>
          )}
          <Section title="Nachfragen" hint="Zeitfenster abgelaufen, Stand fehlt" items={d.checkIns} checkIn />
          <Section title="Überfällig" items={d.overdue} />
          <Section title="Heute" items={d.today} empty="Für heute steht nichts an." alwaysShow />
          {d.deadlines.length > 0 && (
            <>
              <h2 className="section-title">Wichtige Fristen <span className="count">nächste 14 Tage</span></h2>
              <ul className="list">
                {d.deadlines.map((t) => (
                  <li key={t.id} className="card row">
                    <IconLock />
                    <div className="grow">
                      <strong>{t.title}</strong>
                      <div className="meta">{formatDue(t.dueAt)}{t.caseTitle && <Link to={`/themen/${t.caseId}`}>{t.caseTitle}</Link>}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          <Section title="Warten auf Rückmeldung" items={d.waiting} link="/warteliste" />
          {d.staleCases.length > 0 && (
            <>
              <h2 className="section-title">Vorgänge, die Aufmerksamkeit brauchen</h2>
              <ul className="list">
                {d.staleCases.map((c) => (
                  <li key={c.id} className="card">
                    <Link to={`/themen/${c.id}`}><strong>{c.title}</strong></Link>
                    <div className="meta">
                      {c.missingFollowup ? <span className="badge warn">keine nächste Wiedervorlage</span> : <span className="badge">lange nicht aktualisiert</span>}
                      <span>{c.workspaceName}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}

function Section(props: { title: string; items: Task[]; hint?: string; empty?: string; alwaysShow?: boolean; checkIn?: boolean; link?: string }) {
  if (!props.items.length && !props.alwaysShow) return null;
  return (
    <>
      <h2 className="section-title">
        <span>{props.title} <span className="count">({props.items.length})</span></span>
        {props.link && <Link to={props.link} style={{ fontSize: '0.9rem', fontWeight: 400 }}>Alle</Link>}
      </h2>
      {props.hint && <p className="muted" style={{ marginTop: -6, fontSize: '0.9rem' }}>{props.hint}</p>}
      {props.items.length === 0 ? (
        <p className="empty">{props.empty}</p>
      ) : (
        <ul className="list">{props.items.map((t) => <TaskItem key={t.id} task={t} checkIn={props.checkIn} />)}</ul>
      )}
    </>
  );
}

/** Kurze Einführung für ein neues Konto; verschwindet nach „Verstanden“ (auf allen Geräten). */
function Onboarding() {
  const s = useQuery({ queryKey: ['settings'], queryFn: () => api<{ onboardingDone: boolean }>('/api/settings') });
  const invalidate = useInvalidate();
  if (!s.data || s.data.onboardingDone) return null;
  const done = async () => {
    try { await api('/api/settings', { method: 'PATCH', body: { onboardingDone: true } }); } finally { invalidate(); }
  };
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Willkommen! So funktioniert es</h2>
      <ul style={{ paddingLeft: 18, margin: '0 0 12px' }}>
        <li><strong>Vorgang</strong>: eine länger laufende Angelegenheit, z. B. „Nebenkostenabrechnung 2026“. Darin sammelst du Aufgaben, Notizen, Dokumente und Ansprechpartner.</li>
        <li><strong>Aufgabe</strong>: ein konkreter Schritt mit Datum. Eine <strong>verbindliche Frist</strong> wird nie automatisch verschoben.</li>
        <li><strong>Eingangskorb</strong>: alles, was dir schnell einfällt, erst einmal mit „+“ festhalten und später zuordnen.</li>
        <li><strong>Heute</strong>: zeigt, was fällig ist; die <strong>Planung</strong> schaut alle zwei Wochen gemeinsam mit dir nach vorn.</li>
      </ul>
      <div className="wrap">
        <button className="btn primary" onClick={() => { window.dispatchEvent(new Event('orga:capture')); done(); }}>Ersten Gedanken festhalten</button>
        <button className="btn" onClick={done}>Verstanden</button>
      </div>
    </div>
  );
}
