import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../context';
import { MicButton } from '../components/MicButton';
import { formatDue, formatFull, fromLocalInput, priorityLabel, toLocalInput } from '../format';
import { IconLock } from '../icons';

export interface PlanEntry {
  taskId: string; title: string; at: string; source: 'faellig' | 'wiedervorlage'; priority: keyof typeof priorityLabel;
  isHardDeadline: boolean; caseId: string | null; caseTitle: string | null; workspaceName: string; marker?: 'neu' | 'verschoben';
}
interface PlanDay { date: string; weekday: number; items: PlanEntry[] }
interface Item {
  id: string; kind: string; origin: string; taskId: string | null; caseId: string | null; caseTitle?: string | null;
  workspaceName?: string | null; title: string; reason: string; previous: any; proposed: any; needsReview: boolean;
  status: 'vorgeschlagen' | 'bestaetigt' | 'abgelehnt' | 'zurueckgestellt' | 'ausgefuehrt' | 'fehlgeschlagen' | 'notiert';
  result: string; createdTaskId: string | null;
}
interface Session {
  id: string; status: 'offen' | 'abgeschlossen' | 'abgebrochen'; rangeStart: string; rangeEnd: string; summary: string;
  notes: string; version: number; createdAt: string; completedAt: string | null; channel: string; workspaceId: string | null;
  baseline: { days: PlanDay[]; overdue: PlanEntry[]; capacity: number };
  proposedPlan: { days: PlanDay[]; overdue: PlanEntry[] };
  items: Item[];
}

const kindLabel: Record<string, string> = {
  verschieben: 'Entlasten', neu_planen: 'Neu planen', wiedervorlage: 'Wiedervorlage', zwischenreminder: 'Zwischenreminder',
  hinweis: 'Hinweis', entscheidung: 'Entscheidung', offen: 'Offene Frage', naechster_schritt: 'Nächster Schritt',
};
const statusLabel: Record<Item['status'], string> = {
  vorgeschlagen: 'Vorgeschlagen', bestaetigt: 'Freigegeben', abgelehnt: 'Abgelehnt', zurueckgestellt: 'Zurückgestellt',
  ausgefuehrt: 'Umgesetzt', fehlgeschlagen: 'Fehlgeschlagen', notiert: 'Notiert',
};
const statusClass: Record<Item['status'], string> = {
  vorgeschlagen: 'info', bestaetigt: 'ok', abgelehnt: '', zurueckgestellt: 'warn', ausgefuehrt: 'ok', fehlgeschlagen: 'deadline', notiert: '',
};
const OWN = ['entscheidung', 'offen', 'naechster_schritt'];
const dayFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' });
const fmtDayKey = (key: string) => dayFmt.format(new Date(`${key}T12:00:00`));

export function PlanningPage() {
  const { scope, toast } = useApp();
  const nav = useNavigate();
  const due = useQuery({ queryKey: ['planning-due'], queryFn: () => api<{ due: boolean; openSessionId: string | null; scheduledAt: string }>('/api/planning/due') });
  const list = useQuery({ queryKey: ['planning-list'], queryFn: () => api<Array<Session & { itemCount: number }>>('/api/planning/sessions') });
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const s = await api<Session>('/api/planning/sessions', { body: { workspaceId: scope === 'alle' ? null : scope } });
      nav(`/planung/${s.id}`);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h1>14-Tage-Planung</h1>
      <p className="muted">Die App schaut auf die nächsten 14 Tage, erkennt volle Tage, Überfälliges, Fristen ohne Vorbereitung und fehlende Wiedervorlagen und macht Vorschläge. Geändert wird nur, was du freigibst. Jede Planung wird als Protokoll gespeichert.</p>
      {due.data?.openSessionId && (
        <div className="alert">Eine Planung ist noch offen. <Link to={`/planung/${due.data.openSessionId}`}>Weitermachen</Link></div>
      )}
      {due.data?.due && !due.data.openSessionId && <div className="alert warn">Deine regelmäßige Planung steht an (seit {formatFull(due.data.scheduledAt)}).</div>}
      <button className="btn primary" onClick={start} disabled={busy}>{busy ? 'Plane …' : 'Neue Planung starten'}</button>
      <span className="muted" style={{ marginLeft: 10, fontSize: '0.9rem' }}>für {scope === 'alle' ? 'alle Bereiche' : 'den gewählten Bereich'}</span>
      <h2 className="section-title">Bisherige Planungen</h2>
      {list.data?.length === 0 && <p className="empty">Noch keine Planung durchgeführt.</p>}
      <ul className="list">
        {list.data?.map((s) => (
          <li key={s.id} className="card">
            <Link to={`/planung/${s.id}`}><strong>Planung vom {formatFull(s.createdAt)}</strong></Link>
            <div className="meta">
              <span className={`badge ${s.status === 'offen' ? 'info' : ''}`}>{s.status === 'offen' ? 'offen' : s.status}</span>
              <span>{dateFmt.format(new Date(s.rangeStart))} – {dateFmt.format(new Date(new Date(s.rangeEnd).getTime() - 1))}</span>
              {s.summary && <span>{s.summary}</span>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export function PlanningSessionPage() {
  const { id } = useParams();
  const { toast, user } = useApp();
  const qc = useQueryClient();
  const key = ['planning', id];
  const q = useQuery({ queryKey: key, queryFn: () => api<Session>(`/api/planning/sessions/${id}`) });
  const [tab, setTab] = useState<'vorschlaege' | 'plan' | 'protokoll'>('vorschlaege');
  const s = q.data;
  if (q.isError) return <div className="alert error">Planung nicht gefunden.</div>;
  if (!s) return <p className="muted">Lädt …</p>;
  const open = s.status === 'offen';
  const refresh = (data?: Session) => {
    if (data) qc.setQueryData(key, data);
    else qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['planning-list'] });
    qc.invalidateQueries({ queryKey: ['planning-due'] });
  };
  const decide = async (it: Item, status: Item['status'], value?: string) => {
    try {
      await api(`/api/planning/items/${it.id}`, { method: 'PATCH', body: { status, value } });
      refresh();
    } catch (e: any) { toast(e.message); }
  };
  const confirmed = s.items.filter((i) => i.status === 'bestaetigt').length;
  const undecided = s.items.filter((i) => i.status === 'vorgeschlagen').length;
  const execute = async () => {
    try {
      const r = await api<{ executed: number; failed: number; session: Session }>(`/api/planning/sessions/${id}/execute`, { body: {} });
      refresh(r.session);
      qc.invalidateQueries({ queryKey: ['today'] });
      toast(`${r.executed} umgesetzt${r.failed ? `, ${r.failed} fehlgeschlagen` : ''}`);
    } catch (e: any) { toast(e.message); }
  };
  const complete = async () => {
    try {
      refresh(await api<Session>(`/api/planning/sessions/${id}/complete`, { body: {} }));
      setTab('protokoll');
    } catch (e: any) { toast(e.message); }
  };
  const proposals = s.items.filter((i) => !OWN.includes(i.kind));
  return (
    <>
      <p><Link to="/planung">← Alle Planungen</Link></p>
      <h1>Planung vom {formatFull(s.createdAt)}</h1>
      <div className="meta" style={{ marginBottom: 12 }}>
        <span className={`badge ${open ? 'info' : 'ok'}`}>{open ? 'offen' : s.status}</span>
        <span>Zeitraum {dateFmt.format(new Date(s.rangeStart))} – {dateFmt.format(new Date(new Date(s.rangeEnd).getTime() - 1))}</span>
        <span>· {user.displayName}</span>
      </div>
      <div className="tabs" role="group" aria-label="Ansicht">
        <button aria-pressed={tab === 'vorschlaege'} onClick={() => setTab('vorschlaege')}>Vorschläge ({proposals.length})</button>
        <button aria-pressed={tab === 'plan'} onClick={() => setTab('plan')}>Bisher / Vorgeschlagen</button>
        <button aria-pressed={tab === 'protokoll'} onClick={() => setTab('protokoll')}>Protokoll</button>
      </div>

      {tab === 'vorschlaege' && (
        <>
          {proposals.length === 0 && <p className="empty">Keine Vorschläge – deine nächsten 14 Tage sehen gut aus.</p>}
          <ul className="list">
            {proposals.map((it) => <ProposalCard key={it.id} it={it} open={open} onDecide={decide} />)}
          </ul>
          {open && <OwnEntries sessionId={s.id} items={s.items} onChange={() => refresh()} />}
          {open && <Notes s={s} onSaved={refresh} />}
          {open && (
            <div className="card sticky-actions">
              <div className="wrap">
                <button className="btn primary" onClick={execute} disabled={!confirmed}>Freigegebene umsetzen ({confirmed})</button>
                <button className="btn" onClick={complete} disabled={confirmed > 0}>Planung abschließen</button>
                {undecided > 0 && <span className="muted" style={{ fontSize: '0.9rem' }}>{undecided} noch unentschieden – sie bleiben im Protokoll als offen stehen.</span>}
              </div>
            </div>
          )}
        </>
      )}
      {tab === 'plan' && <PlanCompare s={s} />}
      {tab === 'protokoll' && <Protocol s={s} />}
    </>
  );
}

function ProposalCard({ it, open, onDecide }: { it: Item; open: boolean; onDecide: (it: Item, st: Item['status'], v?: string) => void }) {
  const [editing, setEditing] = useState(false);
  const current = it.proposed?.field ? it.proposed.value : it.proposed?.newTask?.dueAt ?? null;
  const [value, setValue] = useState(toLocalInput(current));
  const decidable = open && !['ausgefuehrt', 'notiert'].includes(it.status);
  return (
    <li className={`card ${it.needsReview ? 'attention' : ''}`}>
      <div className="meta" style={{ marginBottom: 4 }}>
        <span className="badge">{kindLabel[it.kind] ?? it.kind}</span>
        <span className={`badge ${statusClass[it.status]}`}>{statusLabel[it.status]}</span>
        {it.needsReview && <span className="badge warn">Bitte prüfen</span>}
        {it.workspaceName && <span>{it.workspaceName}</span>}
        {it.caseId && it.caseTitle && <Link to={`/themen/${it.caseId}`}>{it.caseTitle}</Link>}
      </div>
      <strong>{it.title}</strong>
      <div className="muted" style={{ fontSize: '0.92rem', marginTop: 4 }}>{it.reason}</div>
      {it.previous && current && (
        <div style={{ fontSize: '0.9rem', marginTop: 6 }}>
          bisher: {formatDue(it.previous.followUpAt ?? it.previous.dueAt)} → vorgeschlagen: <strong>{formatDue(current)}</strong>
        </div>
      )}
      {it.result && <div className={it.status === 'fehlgeschlagen' ? 'overdue' : 'muted'} style={{ fontSize: '0.9rem', marginTop: 4 }}>{it.result}</div>}
      {decidable && it.proposed && (
        <div className="wrap" style={{ marginTop: 10 }}>
          <button className="btn small primary" onClick={() => onDecide(it, 'bestaetigt')} aria-pressed={it.status === 'bestaetigt'}>Übernehmen</button>
          <button className="btn small" onClick={() => onDecide(it, 'abgelehnt')}>Ablehnen</button>
          <button className="btn small" onClick={() => onDecide(it, 'zurueckgestellt')}>Später</button>
          {current && <button className="btn small" onClick={() => setEditing(!editing)}>Anderer Termin</button>}
          {it.status !== 'vorgeschlagen' && <button className="btn small" onClick={() => onDecide(it, 'vorgeschlagen')}>Zurücksetzen</button>}
        </div>
      )}
      {editing && (
        <div className="wrap" style={{ marginTop: 8 }}>
          <input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} style={{ maxWidth: 260 }} aria-label="Neuer Termin" />
          <button className="btn small primary" disabled={!value} onClick={() => { onDecide(it, 'bestaetigt', fromLocalInput(value)!); setEditing(false); }}>Mit diesem Termin übernehmen</button>
        </div>
      )}
    </li>
  );
}

function OwnEntries({ sessionId, items, onChange }: { sessionId: string; items: Item[]; onChange: () => void }) {
  const { toast } = useApp();
  const [kind, setKind] = useState('entscheidung');
  const [title, setTitle] = useState('');
  const own = items.filter((i) => OWN.includes(i.kind));
  const add = async () => {
    try {
      await api(`/api/planning/sessions/${sessionId}/items`, { body: { kind, title } });
      setTitle('');
      onChange();
    } catch (e: any) { toast(e.message); }
  };
  return (
    <>
      <h2 className="section-title">Eigene Punkte</h2>
      <div className="card">
        {own.length > 0 && (
          <ul className="list" style={{ marginBottom: 10 }}>
            {own.map((i) => <li key={i.id} style={{ minHeight: 32 }}><span className="badge">{kindLabel[i.kind]}</span> {i.title}</li>)}
          </ul>
        )}
        <div className="grid2">
          <label className="field">Art
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="entscheidung">Entscheidung</option>
              <option value="offen">Offene Frage</option>
              <option value="naechster_schritt">Nächster Schritt</option>
            </select>
          </label>
          <label className="field">Text
            <div className="row" style={{ alignItems: 'center', gap: 8 }}>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. Urlaub in KW 3 berücksichtigen" />
              <MicButton onText={(t) => setTitle((x) => (x ? x + ' ' : '') + t)} />
            </div>
          </label>
        </div>
        <button className="btn small" onClick={add} disabled={!title.trim()}>Hinzufügen</button>
      </div>
    </>
  );
}

function Notes({ s, onSaved }: { s: Session; onSaved: (d: Session) => void }) {
  const { toast } = useApp();
  const [notes, setNotes] = useState(s.notes);
  const save = async () => {
    if (notes === s.notes) return;
    try {
      onSaved(await api<Session>(`/api/planning/sessions/${s.id}`, { method: 'PATCH', body: { notes, version: s.version } }));
    } catch (e: any) { toast(e.message); }
  };
  return (
    <>
      <h2 className="section-title"><span>Notizen zur Planung</span><MicButton onText={(t) => setNotes((x) => (x ? x + ' ' : '') + t)} /></h2>
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={save} aria-label="Notizen zur Planung" />
      <button className="btn small" style={{ marginTop: 6 }} onClick={save} disabled={notes === s.notes}>Notizen speichern</button>
    </>
  );
}

function DayList({ day, capacity }: { day: PlanDay; capacity: number }) {
  const full = day.items.length > capacity;
  return (
    <div>
      <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>
        {fmtDayKey(day.date)} <span className={full ? 'overdue' : 'muted'} style={{ fontWeight: 400 }}>({day.items.length}{full ? ' – voll' : ''})</span>
      </div>
      <ul className="list" style={{ fontSize: '0.88rem' }}>
        {day.items.map((e, k) => (
          <li key={e.taskId + k} style={{ padding: '2px 0' }}>
            {e.isHardDeadline && <IconLock size={14} />} {new Date(e.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} {e.title}
            {e.marker && <span className={`badge ${e.marker === 'neu' ? 'ok' : 'info'}`} style={{ marginLeft: 6 }}>{e.marker}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function PlanCompare({ s }: { s: Session }) {
  const cap = s.baseline.capacity;
  return (
    <>
      <p className="muted" style={{ fontSize: '0.9rem' }}>Links der Plan zu Beginn der Sitzung, rechts mit allen nicht abgelehnten Vorschlägen. Schloss = verbindliche Frist. Tagesgrenze: {cap} Punkte.</p>
      {s.baseline.overdue.length > 0 && (
        <div className="card attention">
          <strong>Überfällig zu Beginn ({s.baseline.overdue.length})</strong>
          <ul className="list" style={{ fontSize: '0.88rem' }}>{s.baseline.overdue.map((e) => <li key={e.taskId}>{e.isHardDeadline && <IconLock size={14} />} {e.title} <span className="muted">({formatDue(e.at)})</span></li>)}</ul>
        </div>
      )}
      {s.baseline.days.map((d, i) => {
        const p = s.proposedPlan.days[i];
        if (!d.items.length && !p.items.length) return null;
        return (
          <div key={d.date} className="card grid2">
            <div><div className="muted" style={{ fontSize: '0.78rem' }}>bisher</div><DayList day={d} capacity={cap} /></div>
            <div><div className="muted" style={{ fontSize: '0.78rem' }}>vorgeschlagen</div><DayList day={p} capacity={cap} /></div>
          </div>
        );
      })}
    </>
  );
}

function Protocol({ s }: { s: Session }) {
  const by = (pred: (i: Item) => boolean) => s.items.filter(pred);
  const section = (title: string, items: Item[], show = (i: Item) => <>{i.title}{i.result && i.status !== 'ausgefuehrt' ? ` – ${i.result}` : ''}</>) => (
    <>
      <h3>{title} <span className="muted" style={{ fontWeight: 400 }}>({items.length})</span></h3>
      {items.length === 0 ? <p className="empty">–</p> : (
        <ul>{items.map((i) => <li key={i.id}>{show(i)}{i.needsReview && <span className="badge warn" style={{ marginLeft: 6 }}>zur Prüfung</span>}</li>)}</ul>
      )}
    </>
  );
  const baseCount = s.baseline.days.reduce((n, d) => n + d.items.length, 0);
  const fullDays = s.baseline.days.filter((d) => d.items.length > s.baseline.capacity).length;
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>Planungsprotokoll</h2>
      <dl className="meta" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 12px' }}>
        <dt>Datum</dt><dd style={{ margin: 0 }}>{formatFull(s.createdAt)}{s.completedAt ? ` (abgeschlossen ${formatFull(s.completedAt)})` : ' (noch offen)'}</dd>
        <dt>Zeitraum</dt><dd style={{ margin: 0 }}>{dateFmt.format(new Date(s.rangeStart))} – {dateFmt.format(new Date(new Date(s.rangeEnd).getTime() - 1))}</dd>
        <dt>Eingabe</dt><dd style={{ margin: 0 }}>{s.channel === 'oberflaeche' ? 'Bildschirm' : s.channel}</dd>
        <dt>Bereiche</dt><dd style={{ margin: 0 }}>{s.workspaceId ? 'ein Arbeitsbereich' : 'alle eigenen Bereiche'}</dd>
      </dl>
      <h3>Zusammenfassung</h3>
      <p>{s.summary || 'Wird beim Abschluss erstellt.'}</p>
      <h3>Ursprüngliche Planung</h3>
      <p>{baseCount} Termine in 14 Tagen, {s.baseline.overdue.length} überfällig, {fullDays} Tage über der Grenze von {s.baseline.capacity}.</p>
      {section('Umgesetzt', by((i) => i.status === 'ausgefuehrt'), (i) => <>{i.title}{i.createdTaskId ? ' (neue Aufgabe)' : ''}</>)}
      {section('Freigegeben, noch nicht umgesetzt', by((i) => i.status === 'bestaetigt'))}
      {section('Abgelehnt', by((i) => i.status === 'abgelehnt'))}
      {section('Zurückgestellt', by((i) => i.status === 'zurueckgestellt'))}
      {section('Fehlgeschlagen', by((i) => i.status === 'fehlgeschlagen'))}
      {section('Unentschieden (vorgeschlagen)', by((i) => i.status === 'vorgeschlagen'))}
      {section('Hinweise', by((i) => i.kind === 'hinweis'), (i) => <>{i.title} – {i.reason}</>)}
      {section('Entscheidungen', by((i) => i.kind === 'entscheidung'))}
      {section('Offene Fragen', by((i) => i.kind === 'offen'))}
      {section('Nächste Schritte', by((i) => i.kind === 'naechster_schritt'))}
      <h3>Notizen</h3>
      <p style={{ whiteSpace: 'pre-wrap' }}>{s.notes || '–'}</p>
      <p className="muted" style={{ fontSize: '0.85rem' }}>Alle Vorschläge stammen aus festen Regeln (keine KI). Umgesetzte Änderungen stehen mit Herkunft „Gemeinsam entwickelt“ im Verlauf der jeweiligen Aufgabe.</p>
    </div>
  );
}
