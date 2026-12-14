import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type CaseSummary } from '../api';
import { useApp } from '../context';
import { Dialog } from '../components/Dialog';
import { useInvalidate } from '../components/TaskItem';
import { formatFull, fromLocalInput, typeLabel } from '../format';

interface Item { id: string; workspaceId: string; workspaceName: string; body: string; createdAt: string }

export function InboxPage() {
  const { scopeParam, toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['inbox', scopeParam], queryFn: () => api<Item[]>(`/api/inbox?${scopeParam}`) });
  const [assigning, setAssigning] = useState<Item | null>(null);
  const [showDiscarded, setShowDiscarded] = useState(false);
  const restore = async (i: Item) => {
    try {
      await api(`/api/inbox/${i.id}/restore`, { body: {} });
      toast('Wiederhergestellt');
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
    invalidate();
  };
  // Verwerfen ist umkehrbar: Eintrag landet bei „Verworfene“ und kann zurückgeholt werden
  const discard = async (i: Item) => {
    try {
      await api(`/api/inbox/${i.id}/discard`, { body: {} });
      toast('Verworfen', { label: 'Rückgängig', run: () => restore(i) });
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
    invalidate();
  };
  return (
    <>
      <h1>Eingangskorb</h1>
      <p className="muted">Schnell Erfasstes, das noch einem Vorgang oder einer Aufgabe zugeordnet werden soll.</p>
      {q.data?.length === 0 && <p className="empty">Der Eingangskorb ist leer.</p>}
      <ul className="list">
        {q.data?.map((i) => (
          <li key={i.id} className="card">
            <div style={{ whiteSpace: 'pre-wrap' }}>{i.body}</div>
            <div className="meta">{formatFull(i.createdAt)} · {i.workspaceName}</div>
            <div className="wrap" style={{ marginTop: 8 }}>
              <button className="btn small primary" onClick={() => setAssigning(i)}>Zuordnen …</button>
              <button className="btn small" onClick={() => discard(i)}>Verwerfen</button>
            </div>
          </li>
        ))}
      </ul>
      <p style={{ marginTop: 16 }}>
        <button className="btn small" onClick={() => setShowDiscarded(!showDiscarded)} aria-expanded={showDiscarded}>
          {showDiscarded ? 'Verworfene ausblenden' : 'Verworfene anzeigen'}
        </button>
      </p>
      {showDiscarded && <DiscardedList onRestore={restore} />}
      {assigning && <AssignDialog item={assigning} onClose={() => setAssigning(null)} />}
    </>
  );
}

function DiscardedList({ onRestore }: { onRestore: (i: Item) => void }) {
  const { scopeParam, toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['inbox', scopeParam, 'verworfen'], queryFn: () => api<Item[]>(`/api/inbox?status=verworfen&${scopeParam}`) });
  const [deleting, setDeleting] = useState<Item | null>(null);
  const del = async () => {
    if (!deleting) return;
    try {
      await api(`/api/inbox/${deleting.id}/delete`, { body: { confirm: true } });
      toast('Endgültig gelöscht');
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
    setDeleting(null);
    invalidate();
  };
  return (
    <section>
      <h2>Verworfene Einträge</h2>
      {q.data?.length === 0 && <p className="empty">Keine verworfenen Einträge.</p>}
      <ul className="list">
        {q.data?.map((i) => (
          <li key={i.id} className="card">
            <div className="muted" style={{ whiteSpace: 'pre-wrap' }}>{i.body}</div>
            <div className="meta">{formatFull(i.createdAt)} · {i.workspaceName}</div>
            <div className="wrap" style={{ marginTop: 8 }}>
              <button className="btn small" onClick={() => onRestore(i)}>Wiederherstellen</button>
              <button className="btn small danger" onClick={() => setDeleting(i)}>Endgültig löschen …</button>
            </div>
          </li>
        ))}
      </ul>
      {deleting && (
        <Dialog title="Endgültig löschen?" onClose={() => setDeleting(null)} actions={<>
          <button className="btn" onClick={() => setDeleting(null)}>Abbrechen</button>
          <button className="btn danger" onClick={del}>Endgültig löschen</button>
        </>}>
          <p>Der Eintrag wird gelöscht und in der Historie geschwärzt. Das lässt sich nicht rückgängig machen.</p>
          <p className="muted">Hinweis: In den nächtlichen Datensicherungen bleibt er bis zu deren Ablauf enthalten.</p>
        </Dialog>
      )}
    </section>
  );
}

function AssignDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const cases = useQuery({ queryKey: ['cases', item.workspaceId, 'offen'], queryFn: () => api<CaseSummary[]>(`/api/cases?workspaceId=${item.workspaceId}`) });
  const [caseId, setCaseId] = useState('');
  const [newCase, setNewCase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [asNote, setAsNote] = useState(true);
  const [makeTask, setMakeTask] = useState(false);
  const [title, setTitle] = useState(item.body.split('\n')[0].slice(0, 300));
  const [type, setType] = useState<'aktion' | 'rueckfrage' | 'erinnerung'>('aktion');
  const [due, setDue] = useState('');
  const save = async () => {
    try {
      await api(`/api/inbox/${item.id}/assign`, {
        body: {
          caseId: caseId && caseId !== 'neu' ? caseId : null,
          newCaseTitle: caseId === 'neu' ? newCase.trim() : undefined,
          asNote: !!caseId && asNote,
          task: makeTask ? { title, type, dueAt: fromLocalInput(due) } : null,
        },
      });
      toast('Zugeordnet');
      invalidate();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Fehler');
    }
  };
  return (
    <Dialog title="Zuordnen" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={(!caseId && !makeTask) || (caseId === 'neu' && !newCase.trim())}>Übernehmen</button>
    </>}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p>
      <label className="field">Vorgang
        <select value={caseId} onChange={(e) => { setCaseId(e.target.value); if (e.target.value === 'neu' && !newCase) setNewCase(item.body.split('\n')[0].slice(0, 300)); }}>
          <option value="">– keinem Vorgang –</option>
          <option value="neu">+ Neuer Vorgang …</option>
          {cases.data?.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
      </label>
      {caseId === 'neu' && <label className="field">Titel des neuen Vorgangs<input value={newCase} onChange={(e) => setNewCase(e.target.value)} autoFocus /></label>}
      {caseId && <label className="checkline"><input type="checkbox" checked={asNote} onChange={(e) => setAsNote(e.target.checked)} />Als Notiz im Vorgang speichern</label>}
      <label className="checkline"><input type="checkbox" checked={makeTask} onChange={(e) => setMakeTask(e.target.checked)} />Aufgabe daraus machen</label>
      {makeTask && (
        <>
          <label className="field">Titel<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <div className="grid2">
            <label className="field">Art
              <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
                {(Object.keys(typeLabel) as Array<keyof typeof typeLabel>).map((k) => <option key={k} value={k}>{typeLabel[k]}</option>)}
              </select>
            </label>
            <label className="field">Fällig<input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          </div>
        </>
      )}
    </Dialog>
  );
}
