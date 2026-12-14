import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type CaseSummary, type Priority } from '../api';
import { useApp } from '../context';
import { Dialog } from '../components/Dialog';
import { useInvalidate } from '../components/TaskItem';
import { caseStatusLabel, formatDue, isOverdue, priorityLabel } from '../format';
import { IconLock, IconPlus } from '../icons';

const filters = [['offen', 'Laufend'], ['abgeschlossen', 'Abgeschlossen'], ['archiviert', 'Archiv'], ['alle', 'Alle']] as const;

export function CasesPage() {
  const { scopeParam } = useApp();
  const [status, setStatus] = useState<string>('offen');
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['cases', scopeParam, status], queryFn: () => api<CaseSummary[]>(`/api/cases?status=${status}&${scopeParam}`) });
  return (
    <>
      <div className="row" style={{ alignItems: 'center' }}>
        <h1 className="grow">Vorgänge</h1>
        <button className="btn primary" onClick={() => setCreating(true)}><IconPlus size={18} /> Vorgang</button>
      </div>
      <div className="tabs" role="group" aria-label="Filter">
        {filters.map(([k, l]) => <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}
      </div>
      {q.data?.length === 0 && <p className="empty">Keine Vorgänge in dieser Ansicht.</p>}
      <ul className="list">
        {q.data?.map((c) => (
          <li key={c.id} className="card">
            <Link to={`/themen/${c.id}`} style={{ color: 'inherit', textDecoration: 'none', display: 'block' }}>
              <div style={{ fontWeight: 600 }}>{c.title}</div>
              <div className="meta">
                <span>{c.workspaceName}</span>
                {c.category && <span>· {c.category}</span>}
                {c.status !== 'aktiv' && <span className="badge">{caseStatusLabel[c.status]}</span>}
                {(c.priority === 'hoch' || c.priority === 'kritisch') && <span className="badge warn">{priorityLabel[c.priority]}</span>}
                {c.openTasks > 0 && <span>{c.openTasks} offen</span>}
                {c.nextDueAt && <span className={isOverdue(c.nextDueAt) ? 'overdue' : undefined}>nächste: {formatDue(c.nextDueAt)}</span>}
                {c.nextDeadlineAt && <span className="badge deadline"><IconLock size={13} /> Frist {formatDue(c.nextDeadlineAt)}</span>}
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {creating && <CaseEditor onClose={() => setCreating(false)} />}
    </>
  );
}

export function CaseEditor({ onClose, existing }: { onClose: () => void; existing?: any }) {
  const { writableWorkspaces, defaultWorkspaceId, toast } = useApp();
  const invalidate = useInvalidate();
  const navigate = useNavigate();
  const [f, setF] = useState({
    workspaceId: existing?.workspaceId ?? defaultWorkspaceId ?? '',
    title: existing?.title ?? '',
    category: existing?.category ?? '',
    tags: (existing?.tags ?? []).join(', '),
    priority: (existing?.priority ?? 'normal') as Priority,
    description: existing?.description ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));
  const save = async () => {
    const body = {
      title: f.title, category: f.category, priority: f.priority, description: f.description,
      tags: f.tags.split(',').map((t: string) => t.trim()).filter(Boolean),
    };
    try {
      if (existing) {
        await api(`/api/cases/${existing.id}`, { method: 'PATCH', body: { ...body, version: existing.version } });
        toast('Gespeichert');
        invalidate();
        onClose();
      } else {
        const c = await api('/api/cases', { body: { ...body, workspaceId: f.workspaceId } });
        invalidate();
        onClose();
        navigate(`/themen/${c.id}`);
      }
    } catch (e: any) {
      setError(e.status === 409 ? 'Der Vorgang wurde inzwischen auf einem anderen Gerät geändert. Bitte neu öffnen.' : e.message);
      if (e.status === 409) invalidate();
    }
  };
  return (
    <Dialog title={existing ? 'Vorgang bearbeiten' : 'Neuer Vorgang'} onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!f.title.trim() || !f.workspaceId}>Speichern</button>
    </>}>
      {error && <div className="alert error" role="alert">{error}</div>}
      {!existing && (
        <label className="field">Arbeitsbereich
          <select value={f.workspaceId} onChange={(e) => set('workspaceId', e.target.value)}>
            {writableWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
      <label className="field">Titel<input value={f.title} onChange={(e) => set('title', e.target.value)} autoFocus /></label>
      <div className="grid2">
        <label className="field">Kategorie<input value={f.category} onChange={(e) => set('category', e.target.value)} placeholder="z. B. Versicherung" /></label>
        <label className="field">Priorität
          <select value={f.priority} onChange={(e) => set('priority', e.target.value)}>
            {(Object.keys(priorityLabel) as Priority[]).map((k) => <option key={k} value={k}>{priorityLabel[k]}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Schlagwörter <span className="hint">(mit Komma getrennt)</span><input value={f.tags} onChange={(e) => set('tags', e.target.value)} /></label>
      <label className="field">Beschreibung<textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
    </Dialog>
  );
}
