import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type CaseSummary, type HistoryEvent, type Task } from '../api';
import { useApp } from '../context';
import { HistoryList } from '../components/HistoryList';
import { DeleteDialog } from '../components/DeleteDialog';
import { TaskEditor } from '../components/TaskEditor';
import { TaskItem, useInvalidate } from '../components/TaskItem';
import { Dialog } from '../components/Dialog';
import { caseStatusLabel, formatFull, priorityLabel } from '../format';
import { CaseEditor } from './Cases';
import { MicButton } from '../components/MicButton';
import { DocumentSection, type Doc } from '../components/Documents';
import { IconBack, IconEdit, IconPlus } from '../icons';

interface CaseDetail {
  id: string; workspaceId: string; title: string; description: string; category: string; tags: string[];
  status: 'aktiv' | 'ruhend' | 'abgeschlossen' | 'archiviert'; priority: 'niedrig' | 'normal' | 'hoch' | 'kritisch';
  createdAt: string; updatedAt: string; closedAt: string | null; version: number; role: string;
  workspace: { id: string; name: string; kind: string };
  tasks: Task[];
  contacts: Array<{ id: string; name: string; organisation: string; email: string; phone: string; role: string }>;
  notes: Array<{ id: string; kind: string; body: string; createdAt: string; author: string; taskId: string | null; taskTitle: string | null }>;
  links: Array<{ id: string; title: string; status: string }>;
  documents: Doc[];
}

export function CaseDetailPage() {
  const { id } = useParams();
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['case', id], queryFn: () => api<CaseDetail>(`/api/cases/${id}`) });
  const history = useQuery({ queryKey: ['case', id, 'history'], queryFn: () => api<HistoryEvent[]>(`/api/cases/${id}/history`) });
  const [dialog, setDialog] = useState<null | 'edit' | 'task' | 'contact' | 'link' | 'delete'>(null);
  const navigate = useNavigate();
  const [showDone, setShowDone] = useState(false);
  const [note, setNote] = useState('');
  const [noteKind, setNoteKind] = useState<'notiz' | 'gespraech'>('notiz');

  if (q.isError) return <div className="alert error">Vorgang nicht gefunden oder keine Berechtigung.</div>;
  const c = q.data;
  if (!c) return <p className="muted">Lädt …</p>;
  const canEdit = c.role !== 'reader';
  const open = c.tasks.filter((t) => !['erledigt', 'nicht_erforderlich'].includes(t.status));
  const done = c.tasks.filter((t) => ['erledigt', 'nicht_erforderlich'].includes(t.status));
  const tasks = open.map((t) => ({ ...t, caseTitle: c.title }));

  const setStatus = async (status: CaseDetail['status']) => {
    try {
      await api(`/api/cases/${c.id}/status`, { body: { status, version: c.version } });
      invalidate();
      toast(`Vorgang ${caseStatusLabel[status].toLowerCase()}`);
    } catch (e: any) {
      toast(e.message);
      invalidate();
    }
  };
  const addNote = async () => {
    try {
      await api(`/api/cases/${c.id}/notes`, { body: { body: note, kind: noteKind } });
      setNote('');
      invalidate();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Notiz konnte nicht gespeichert werden');
    }
  };

  return (
    <>
      <Link to={`/todo/${id}`} className="btn small" style={{ marginBottom: 8 }}><IconBack size={16} /> Zum To-do</Link>
      <div className="row">
        <h1 className="grow">{c.title}</h1>
        {canEdit && <button className="iconbtn" aria-label="Vorgang bearbeiten" onClick={() => setDialog('edit')}><IconEdit size={18} /></button>}
      </div>
      <div className="meta" style={{ marginBottom: 10 }}>
        <span className="badge">{caseStatusLabel[c.status]}</span>
        <span>{c.workspace.name}</span>
        {c.category && <span>· {c.category}</span>}
        <span>· Priorität {priorityLabel[c.priority]}</span>
        {c.tags.map((t) => <span key={t} className="badge">{t}</span>)}
      </div>
      {c.description && <p style={{ whiteSpace: 'pre-wrap' }}>{c.description}</p>}
      <p className="muted" style={{ fontSize: '0.85rem' }}>Angelegt {formatFull(c.createdAt)} · zuletzt aktualisiert {formatFull(c.updatedAt)}</p>
      <div className="wrap" style={{ marginBottom: 8 }}>
        <a className="btn small" href={`/api/cases/${c.id}/export.pdf`}>Als PDF exportieren</a>
      </div>
      {canEdit && (
        <div className="wrap">
          {(c.status === 'aktiv' || c.status === 'ruhend') && <>
            <button className="btn small" onClick={() => setStatus('abgeschlossen')}>Abschließen</button>
            <button className="btn small" onClick={() => setStatus(c.status === 'aktiv' ? 'ruhend' : 'aktiv')}>{c.status === 'aktiv' ? 'Ruhend setzen' : 'Wieder aktiv'}</button>
          </>}
          {c.status === 'abgeschlossen' && <button className="btn small" onClick={() => setStatus('archiviert')}>Archivieren</button>}
          {(c.status === 'abgeschlossen' || c.status === 'archiviert') && <button className="btn small" onClick={() => setStatus('aktiv')}>Reaktivieren</button>}
        </div>
      )}

      <h2 className="section-title">
        <span>Aufgaben & Wiedervorlagen <span className="count">({open.length})</span></span>
        {canEdit && <button className="btn small" onClick={() => setDialog('task')}><IconPlus size={16} /> Neu</button>}
      </h2>
      {open.length === 0 && <p className="empty">Keine offenen Aufgaben. Soll eine Wiedervorlage angelegt werden?</p>}
      <ul className="list">{tasks.map((t) => <TaskItem key={t.id} task={t} showCase={false} />)}</ul>
      {done.length > 0 && (
        <button className="btn small" onClick={() => setShowDone(!showDone)}>{showDone ? 'Erledigte ausblenden' : `Erledigte anzeigen (${done.length})`}</button>
      )}
      {showDone && <ul className="list" style={{ marginTop: 10 }}>{done.map((t) => <TaskItem key={t.id} task={t} showCase={false} />)}</ul>}

      <h2 className="section-title">
        <span>Ansprechpartner <span className="count">({c.contacts.length})</span></span>
        {canEdit && <button className="btn small" onClick={() => setDialog('contact')}><IconPlus size={16} /> Zuordnen</button>}
      </h2>
      <ul className="list">
        {c.contacts.map((k) => (
          <li key={k.id} className="card">
            <Link to={`/kontakte/${k.id}`}><strong>{k.name}</strong></Link>
            <div className="meta">{k.role && <span>{k.role}</span>}{k.organisation && <span>· {k.organisation}</span>}{k.phone && <a href={`tel:${k.phone}`}>{k.phone}</a>}{k.email && <a href={`mailto:${k.email}`}>{k.email}</a>}</div>
          </li>
        ))}
      </ul>

      <DocumentSection workspaceId={c.workspaceId} caseId={c.id} docs={c.documents} canEdit={canEdit} />

      <h2>Notizen & Gesprächsergebnisse</h2>
      {canEdit && (
        <div className="card">
          <label className="field"><span className="sr-only">Neue Notiz</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notiz oder Gesprächsergebnis festhalten …" />
          </label>
          <MicButton onText={(t) => setNote((s) => (s.trim() ? s.trim() + ' ' : '') + t)} />
          <div className="wrap">
            <select value={noteKind} onChange={(e) => setNoteKind(e.target.value as 'notiz' | 'gespraech')} style={{ width: 'auto', margin: 0 }} aria-label="Art der Notiz">
              <option value="notiz">Notiz</option>
              <option value="gespraech">Gesprächsergebnis</option>
            </select>
            <button className="btn primary" disabled={!note.trim()} onClick={addNote}>Speichern</button>
          </div>
        </div>
      )}
      <ul className="list">
        {c.notes.map((n) => (
          <li key={n.id} className="card">
            <div className="meta">{n.kind === 'gespraech' && <span className="badge info">Gespräch</span>}{n.taskTitle && <span className="badge">zu: {n.taskTitle}</span>}<span>{formatFull(n.createdAt)}</span><span>· {n.author}</span></div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
          </li>
        ))}
      </ul>

      <h2 className="section-title">
        <span>Verknüpfte Vorgänge <span className="count">({c.links.length})</span></span>
        {canEdit && <button className="btn small" onClick={() => setDialog('link')}><IconPlus size={16} /> Verknüpfen</button>}
      </h2>
      <ul className="list">
        {c.links.map((l) => <li key={l.id} className="card"><Link to={`/themen/${l.id}`}>{l.title}</Link> <span className="badge">{caseStatusLabel[l.status as CaseDetail['status']]}</span></li>)}
      </ul>

      <div style={{ marginTop: 20 }}>{history.data && <HistoryList events={history.data} />}</div>
      {canEdit && <p style={{ marginTop: 20 }}><button className="btn small danger" onClick={() => setDialog('delete')}>Vorgang löschen …</button></p>}

      {dialog === 'delete' && (
        <DeleteDialog what="Vorgang" url={`/api/cases/${c.id}/delete`}
          detail={`Gelöscht werden „${c.title}“ mit allen Aufgaben, Notizen und Dokumenten.`}
          onClose={() => setDialog(null)}
          onDeleted={() => { toast('Vorgang gelöscht'); invalidate(); navigate('/themen'); }} />
      )}
      {dialog === 'edit' && <CaseEditor existing={c} onClose={() => setDialog(null)} />}
      {dialog === 'task' && <TaskEditor workspaceId={c.workspaceId} caseId={c.id} onClose={() => setDialog(null)} />}
      {dialog === 'contact' && <AssignContact c={c} onClose={() => setDialog(null)} />}
      {dialog === 'link' && <LinkCase c={c} onClose={() => setDialog(null)} />}
    </>
  );
}

function AssignContact({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const invalidate = useInvalidate();
  const contacts = useQuery({ queryKey: ['contacts', c.workspaceId], queryFn: () => api<any[]>(`/api/contacts?workspaceId=${c.workspaceId}`) });
  const [contactId, setContactId] = useState('');
  const [newName, setNewName] = useState('');
  const [role, setRole] = useState('');
  const save = async () => {
    let id = contactId;
    if (!id && newName.trim()) id = (await api('/api/contacts', { body: { workspaceId: c.workspaceId, name: newName } })).id;
    if (id) await api(`/api/cases/${c.id}/contacts`, { body: { contactId: id, role } });
    invalidate();
    onClose();
  };
  return (
    <Dialog title="Ansprechpartner zuordnen" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!contactId && !newName.trim()}>Zuordnen</button>
    </>}>
      <label className="field">Vorhandener Ansprechpartner
        <select value={contactId} onChange={(e) => setContactId(e.target.value)}>
          <option value="">– neu anlegen –</option>
          {contacts.data?.filter((k) => !c.contacts.some((x) => x.id === k.id)).map((k) => <option key={k.id} value={k.id}>{k.name}{k.organisation ? ` (${k.organisation})` : ''}</option>)}
        </select>
      </label>
      {!contactId && <label className="field">Name (neu)<input value={newName} onChange={(e) => setNewName(e.target.value)} /></label>}
      <label className="field">Rolle in diesem Vorgang <span className="hint">(optional)</span><input value={role} onChange={(e) => setRole(e.target.value)} placeholder="z. B. Sachbearbeiterin" /></label>
    </Dialog>
  );
}

function LinkCase({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const invalidate = useInvalidate();
  const cases = useQuery({ queryKey: ['cases', c.workspaceId, 'alle'], queryFn: () => api<CaseSummary[]>(`/api/cases?workspaceId=${c.workspaceId}&status=alle`) });
  const [target, setTarget] = useState('');
  const save = async () => {
    await api(`/api/cases/${c.id}/links`, { body: { linkedCaseId: target } });
    invalidate();
    onClose();
  };
  return (
    <Dialog title="Vorgang verknüpfen" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!target}>Verknüpfen</button>
    </>}>
      <label className="field">Vorgang im selben Arbeitsbereich
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">– auswählen –</option>
          {cases.data?.filter((x) => x.id !== c.id && !c.links.some((l) => l.id === x.id)).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
        </select>
      </label>
    </Dialog>
  );
}
