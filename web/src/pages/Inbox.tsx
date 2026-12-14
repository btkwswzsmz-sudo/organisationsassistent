import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type CaseSummary } from '../api';
import { useApp } from '../context';
import { Dialog } from '../components/Dialog';
import { useInvalidate } from '../components/TaskItem';
import { formatFull, fromLocalInput, typeLabel } from '../format';

interface Item { id: string; workspaceId: string; workspaceName: string; body: string; createdAt: string }

export function InboxPage() {
  const { scopeParam } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['inbox', scopeParam], queryFn: () => api<Item[]>(`/api/inbox?${scopeParam}`) });
  const [assigning, setAssigning] = useState<Item | null>(null);
  const discard = async (i: Item) => {
    await api(`/api/inbox/${i.id}/discard`, { body: {} });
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
      {assigning && <AssignDialog item={assigning} onClose={() => setAssigning(null)} />}
    </>
  );
}

function AssignDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const cases = useQuery({ queryKey: ['cases', item.workspaceId, 'offen'], queryFn: () => api<CaseSummary[]>(`/api/cases?workspaceId=${item.workspaceId}`) });
  const [caseId, setCaseId] = useState('');
  const [asNote, setAsNote] = useState(true);
  const [makeTask, setMakeTask] = useState(false);
  const [title, setTitle] = useState(item.body.split('\n')[0].slice(0, 300));
  const [type, setType] = useState<'aktion' | 'rueckfrage' | 'erinnerung'>('aktion');
  const [due, setDue] = useState('');
  const save = async () => {
    try {
      await api(`/api/inbox/${item.id}/assign`, {
        body: {
          caseId: caseId || null,
          asNote: !!caseId && asNote,
          task: makeTask ? { title, type, dueAt: fromLocalInput(due) } : null,
        },
      });
      toast('Zugeordnet');
      invalidate();
      onClose();
    } catch (e: any) {
      toast(e.message);
    }
  };
  return (
    <Dialog title="Zuordnen" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!caseId && !makeTask}>Übernehmen</button>
    </>}>
      <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p>
      <label className="field">Vorgang
        <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
          <option value="">– keinem Vorgang –</option>
          {cases.data?.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
      </label>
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
