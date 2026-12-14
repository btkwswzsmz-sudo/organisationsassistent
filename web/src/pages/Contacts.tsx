import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../context';
import { Dialog } from '../components/Dialog';
import { DeleteDialog } from '../components/DeleteDialog';
import { useInvalidate } from '../components/TaskItem';
import { caseStatusLabel, formatDue, statusLabel, typeLabel } from '../format';
import { IconBack, IconEdit, IconPlus } from '../icons';

export function ContactsPage() {
  const { scopeParam } = useApp();
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['contacts', scopeParam], queryFn: () => api<any[]>(`/api/contacts?${scopeParam}`) });
  return (
    <>
      <div className="row" style={{ alignItems: 'center' }}>
        <h1 className="grow">Ansprechpartner</h1>
        <button className="btn primary" onClick={() => setCreating(true)}><IconPlus size={18} /> Neu</button>
      </div>
      {q.data?.length === 0 && <p className="empty">Noch keine Ansprechpartner.</p>}
      <ul className="list">
        {q.data?.map((k) => (
          <li key={k.id} className="card">
            <Link to={`/kontakte/${k.id}`}><strong>{k.name}</strong></Link>
            <div className="meta">
              {k.organisation && <span>{k.organisation}</span>}
              <span>· {k.workspaceName}</span>
              <span>· {k.caseCount} {k.caseCount === 1 ? 'Vorgang' : 'Vorgänge'}</span>
              {k.openFollowups > 0 && <span className="badge info">{k.openFollowups} {k.openFollowups === 1 ? 'offene Rückfrage' : 'offene Rückfragen'}</span>}
            </div>
          </li>
        ))}
      </ul>
      {creating && <ContactEditor onClose={() => setCreating(false)} />}
    </>
  );
}

export function ContactDetailPage() {
  const { id } = useParams();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['contact', id], queryFn: () => api<any>(`/api/contacts/${id}`) });
  if (q.isError) return <div className="alert error">Nicht gefunden oder keine Berechtigung.</div>;
  const k = q.data;
  if (!k) return <p className="muted">Lädt …</p>;
  const open = k.tasks.filter((t: any) => !['erledigt', 'nicht_erforderlich'].includes(t.status));
  const past = k.tasks.filter((t: any) => ['erledigt', 'nicht_erforderlich'].includes(t.status));
  return (
    <>
      <Link to="/kontakte" className="btn small" style={{ marginBottom: 8 }}><IconBack size={16} /> Ansprechpartner</Link>
      <div className="row">
        <h1 className="grow">{k.name}</h1>
        {k.accessRole !== 'reader' && <button className="iconbtn" aria-label="Bearbeiten" onClick={() => setEditing(true)}><IconEdit size={18} /></button>}
      </div>
      <div className="card">
        {k.organisation && <div>{k.organisation}{k.role && ` · ${k.role}`}</div>}
        {k.phone && <div><a href={`tel:${k.phone}`}>{k.phone}</a></div>}
        {k.email && <div><a href={`mailto:${k.email}`}>{k.email}</a></div>}
        {k.notes && <p style={{ whiteSpace: 'pre-wrap' }}>{k.notes}</p>}
      </div>
      <h2>Offene Angelegenheiten ({open.length})</h2>
      {open.length === 0 && <p className="empty">Nichts offen.</p>}
      <ul className="list">{open.map((t: any) => <TaskLine key={t.id} t={t} />)}</ul>
      <h2>Vorgänge ({k.cases.length})</h2>
      <ul className="list">
        {k.cases.map((c: any) => <li key={c.id} className="card"><Link to={`/themen/${c.id}`}>{c.title}</Link> <span className="badge">{caseStatusLabel[c.status as keyof typeof caseStatusLabel]}</span>{c.role && <span className="muted"> · {c.role}</span>}</li>)}
      </ul>
      {past.length > 0 && <>
        <h2>Bisherige Rücksprachen ({past.length})</h2>
        <ul className="list">{past.map((t: any) => <TaskLine key={t.id} t={t} />)}</ul>
      </>}
      {k.accessRole !== 'reader' && <p style={{ marginTop: 20 }}><button className="btn small danger" onClick={() => setDeleting(true)}>Ansprechpartner löschen …</button></p>}
      {editing && <ContactEditor existing={k} onClose={() => setEditing(false)} />}
      {deleting && (
        <DeleteDialog what="Ansprechpartner" url={`/api/contacts/${k.id}/delete`}
          detail={`Gelöscht werden die Kontaktdaten von ${k.name}. Aufgaben und Vorgänge bleiben erhalten, nur die Verknüpfung entfällt.`}
          onClose={() => setDeleting(false)}
          onDeleted={() => { toast('Ansprechpartner gelöscht'); invalidate(); navigate('/kontakte'); }} />
      )}
    </>
  );
}

function TaskLine({ t }: { t: any }) {
  return (
    <li className="card">
      <strong>{t.title}</strong>
      <div className="meta">
        <span className="badge">{typeLabel[t.type as keyof typeof typeLabel]}</span>
        <span>{statusLabel[t.status as keyof typeof statusLabel]}</span>
        {t.dueAt && <span>· {formatDue(t.completedAt ?? t.dueAt)}</span>}
        {t.caseTitle && <Link to={`/themen/${t.caseId}`}>{t.caseTitle}</Link>}
      </div>
      {t.resultNote && <div className="muted">Ergebnis: {t.resultNote}</div>}
    </li>
  );
}

function ContactEditor({ existing, onClose }: { existing?: any; onClose: () => void }) {
  const { writableWorkspaces, defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const [f, setF] = useState({
    workspaceId: existing?.workspaceId ?? defaultWorkspaceId ?? '',
    name: existing?.name ?? '', organisation: existing?.organisation ?? '', role: existing?.role ?? '',
    email: existing?.email ?? '', phone: existing?.phone ?? '', notes: existing?.notes ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));
  const save = async () => {
    const { workspaceId, ...rest } = f;
    try {
      if (existing) await api(`/api/contacts/${existing.id}`, { method: 'PATCH', body: { ...rest, version: existing.version } });
      else await api('/api/contacts', { body: f });
      invalidate();
      onClose();
    } catch (e: any) {
      setError(e.message);
    }
  };
  return (
    <Dialog title={existing ? 'Ansprechpartner bearbeiten' : 'Neuer Ansprechpartner'} onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!f.name.trim()}>Speichern</button>
    </>}>
      {error && <div className="alert error">{error}</div>}
      {!existing && writableWorkspaces.length > 1 && (
        <label className="field">Arbeitsbereich
          <select value={f.workspaceId} onChange={(e) => set('workspaceId', e.target.value)}>
            {writableWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
      <label className="field">Name<input value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus /></label>
      <div className="grid2">
        <label className="field">Organisation<input value={f.organisation} onChange={(e) => set('organisation', e.target.value)} /></label>
        <label className="field">Funktion<input value={f.role} onChange={(e) => set('role', e.target.value)} /></label>
        <label className="field">E-Mail<input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></label>
        <label className="field">Telefon<input type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></label>
      </div>
      <label className="field">Notizen<textarea value={f.notes} onChange={(e) => set('notes', e.target.value)} /></label>
    </Dialog>
  );
}
