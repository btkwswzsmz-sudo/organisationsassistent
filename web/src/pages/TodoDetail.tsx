import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type FollowUpKind, type HistoryEvent, type Task } from '../api';
import { useApp } from '../context';
import { deadlineHeading, followUpText, formatFull, isOverdue } from '../format';
import { DeleteDialog } from '../components/DeleteDialog';
import { DocumentSection, kind as docKind, PreviewDialog, size, type Doc } from '../components/Documents';
import { HistoryList } from '../components/HistoryList';
import { MicButton } from '../components/MicButton';
import { IconBack, IconFile, IconUpload } from '../icons';
import { FollowUpFields } from './Todos';
import { speak, speechOutputSupported, stopSpeaking } from '../voice';

interface Entry { id: string; kind: string; body: string; createdAt: string; author: string; taskId: string | null; taskTitle: string | null }
interface TodoDetail {
  id: string; workspaceId: string; title: string; status: 'aktiv' | 'ruhend' | 'abgeschlossen' | 'archiviert';
  version: number; followUpAt: string | null; followUpKind: FollowUpKind | null; followUpNote: string;
  role: string; workspace: { id: string; name: string }; tasks: Task[]; notes: Entry[]; documents: Doc[];
  createdAt: string;
}

/** Detailseite eines To-dos: Wiedervorlage, Dokumentationsverlauf mit Anhängen, alle Anhänge, Erledigt/Löschen. */
export function TodoDetailPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useApp();
  const q = useQuery({ queryKey: ['case', id], queryFn: () => api<TodoDetail>(`/api/cases/${id}`) });
  const hist = useQuery({ queryKey: ['case-history', id], queryFn: () => api<HistoryEvent[]>(`/api/cases/${id}/history`) });
  const [tab, setTab] = useState<'verlauf' | 'anhaenge'>('verlauf');
  const [deleting, setDeleting] = useState(false);
  const refresh = () => qc.invalidateQueries();

  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (q.error || !q.data) {
    return <div className="alert error">{q.error instanceof ApiError && q.error.status === 404 ? 'Diese Aufgabe gibt es nicht (mehr).' : (q.error as Error)?.message}</div>;
  }
  const c = q.data;
  const canEdit = c.role !== 'reader';
  const open = c.status === 'aktiv' || c.status === 'ruhend';
  const deadlines = c.tasks.filter((t) => t.isHardDeadline && !['erledigt', 'nicht_erforderlich'].includes(t.status));

  const setStatus = async (status: 'archiviert' | 'aktiv') => {
    try {
      await api(`/api/cases/${id}/status`, { body: { status, version: c.version } });
      await refresh();
      if (status === 'archiviert') {
        toast('Erledigt und archiviert', { label: 'Rückgängig', run: async () => {
          const cur = await api<TodoDetail>(`/api/cases/${id}`);
          await api(`/api/cases/${id}/status`, { body: { status: 'aktiv', version: cur.version } });
          refresh();
        } });
        nav('/');
      } else toast('Wieder geöffnet');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Fehler');
    }
  };

  return (
    <>
      <Link to={open ? '/' : '/archiv'} className="btn small" style={{ marginBottom: 10 }}><IconBack size={16} /> {open ? 'Aufgaben' : 'Archiv'}</Link>
      <TitleEditor c={c} canEdit={canEdit} />
      <div className="meta" style={{ marginBottom: 12 }}>
        <span className="badge">{c.workspace.name}</span>
        {!open && <span className="badge ok">erledigt</span>}
        <span>angelegt {formatFull(c.createdAt)}</span>
      </div>

      {deadlines.length > 0 && (
        <div className="alert warn" role="note">
          {deadlines.map((t) => (
            <div key={t.id}><strong>{deadlineHeading(t.deadlineKind)}:</strong> {t.title}, {formatFull(t.dueAt)}</div>
          ))}
          <div className="muted">Fristen werden nie automatisch verschoben.</div>
        </div>
      )}

      {open && <FollowUpCard c={c} canEdit={canEdit} />}

      <SummaryCard caseId={c.id} hasAttachments={c.documents.length > 0} />

      <div className="tabs" role="group" aria-label="Ansicht" style={{ marginTop: 18 }}>
        <button aria-pressed={tab === 'verlauf'} onClick={() => setTab('verlauf')}>Dokumentation ({c.notes.length})</button>
        <button aria-pressed={tab === 'anhaenge'} onClick={() => setTab('anhaenge')}>Alle Anhänge ({c.documents.length})</button>
      </div>
      {tab === 'verlauf' ? (
        <>
          {canEdit && <EntryComposer c={c} />}
          <Timeline notes={c.notes} docs={c.documents} />
        </>
      ) : (
        <DocumentSection workspaceId={c.workspaceId} caseId={c.id} docs={c.documents} canEdit={canEdit} />
      )}

      {canEdit && (
        <div className="wrap" style={{ marginTop: 24 }}>
          {open
            ? <button className="btn primary" onClick={() => setStatus('archiviert')}>Erledigt – ins Archiv</button>
            : <button className="btn" onClick={() => setStatus('aktiv')}>Wieder öffnen</button>}
          <button className="btn danger" onClick={() => setDeleting(true)}>Löschen …</button>
          <Link className="btn small" to={`/themen/${c.id}/details`}>Erweiterte Ansicht</Link>
        </div>
      )}
      <div style={{ marginTop: 16 }}>{hist.data && <HistoryList events={hist.data} />}</div>
      {deleting && (
        <DeleteDialog what="Aufgabe" url={`/api/cases/${id}/delete`}
          detail={`„${c.title}“ mit ${c.notes.length} Einträgen und ${c.documents.length} Anhängen.`}
          onClose={() => setDeleting(false)} onDeleted={() => { toast('Aufgabe gelöscht'); qc.invalidateQueries(); nav('/'); }} />
      )}
    </>
  );
}

function TitleEditor({ c, canEdit }: { c: TodoDetail; canEdit: boolean }) {
  const [v, setV] = useState(c.title);
  const qc = useQueryClient();
  const { toast } = useApp();
  useEffect(() => setV(c.title), [c.title]);
  if (!canEdit) return <h1>{c.title}</h1>;
  const save = async () => {
    const t = v.trim();
    if (!t || t === c.title) { setV(c.title); return; }
    try {
      await api(`/api/cases/${c.id}`, { method: 'PATCH', body: { version: c.version, title: t } });
      qc.invalidateQueries();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
      setV(c.title);
    }
  };
  return (
    <h1 style={{ margin: '0 0 4px' }}>
      <label><span className="sr-only">Überschrift</span>
        <textarea className="title-input" rows={1} value={v} maxLength={300} onChange={(e) => setV(e.target.value.replace(/\n/g, ' '))} onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }} />
      </label>
    </h1>
  );
}

function FollowUpCard({ c, canEdit }: { c: TodoDetail; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [fu, setFu] = useState({ at: c.followUpAt, kind: c.followUpKind, note: c.followUpNote });
  const qc = useQueryClient();
  const { toast } = useApp();
  useEffect(() => setFu({ at: c.followUpAt, kind: c.followUpKind, note: c.followUpNote }), [c.followUpAt, c.followUpKind, c.followUpNote]);
  const save = async (v: typeof fu) => {
    try {
      await api(`/api/cases/${c.id}`, {
        method: 'PATCH',
        body: { version: c.version, followUpAt: v.at, followUpKind: v.at ? (v.kind ?? 'abarbeiten') : v.kind, followUpNote: v.note },
      });
      setEditing(false);
      qc.invalidateQueries();
      toast(v.at ? 'Wiedervorlage gespeichert' : 'Wiedervorlage entfernt');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
    }
  };
  return (
    <section className={'card' + (isOverdue(c.followUpAt) ? ' attention' : '')} aria-label="Wiedervorlage">
      <div className="row" style={{ alignItems: 'center' }}>
        <div className="grow">
          <div className="muted" style={{ fontSize: '0.85rem' }}>Wiedervorlage</div>
          <strong className={isOverdue(c.followUpAt) ? 'overdue' : ''}>
            {c.followUpAt ? followUpText(c.followUpKind, '', c.followUpAt) : 'keine'}
          </strong>
          {c.followUpNote && <div>{c.followUpNote}</div>}
        </div>
        {canEdit && !editing && <button className="btn small" onClick={() => setEditing(true)}>{c.followUpAt ? 'Ändern' : 'Setzen'}</button>}
      </div>
      {editing && (
        <div style={{ marginTop: 12 }}>
          <FollowUpFields at={fu.at} kind={fu.kind} note={fu.note} onChange={setFu} />
          <div className="wrap">
            <button className="btn primary" disabled={!fu.at && !c.followUpAt} onClick={() => save(fu)}>Speichern</button>
            {c.followUpAt && <button className="btn" onClick={() => save({ at: null, kind: null, note: '' })}>Entfernen</button>}
            <button className="btn" onClick={() => { setEditing(false); setFu({ at: c.followUpAt, kind: c.followUpKind, note: c.followUpNote }); }}>Abbrechen</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Neuer Dokumentationseintrag; Datum und Uhrzeit setzt der Server. Anhänge werden fest diesem Eintrag zugeordnet. */
function EntryComposer({ c }: { c: TodoDetail }) {
  const draftKey = `orga:entry-draft:${c.id}`;
  const [text, setText] = useState(() => localStorage.getItem(draftKey) ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Eintrag schon gespeichert, nur der Anhang fehlt noch: erneut nur hochladen, keinen zweiten Eintrag anlegen
  const [pendingNoteId, setPendingNoteId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const { toast } = useApp();
  useEffect(() => { if (text) localStorage.setItem(draftKey, text); else localStorage.removeItem(draftKey); }, [text]);
  useEffect(() => { if (!files.length) setPendingNoteId(null); }, [files.length]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      let noteId = pendingNoteId;
      if (!noteId) {
        const body = text.trim() || (files.length === 1 ? `Anhang: ${files[0].name}` : `${files.length} Anhänge`);
        const n = await api<{ id: string }>(`/api/cases/${c.id}/notes`, { body: { body } });
        noteId = n.id;
        setText('');
        if (files.length) setPendingNoteId(n.id);
      }
      if (files.length) {
        const fd = new FormData();
        fd.append('workspaceId', c.workspaceId);
        fd.append('caseId', c.id);
        fd.append('noteId', noteId);
        for (const f of files) fd.append('file', f, f.name);
        const res = await fetch('/api/documents', { method: 'POST', body: fd, credentials: 'same-origin' });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(`Eintrag gespeichert, aber Anhang nicht: ${d.message ?? 'Fehler beim Hochladen'}. „Speichern“ versucht nur den Anhang erneut.`);
        }
      }
      setPendingNoteId(null);
      setFiles([]);
      toast('Eintrag gespeichert');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
    } finally {
      setBusy(false);
      qc.invalidateQueries();
    }
  };
  return (
    <section className="card" aria-label="Neuer Eintrag">
      {error && <div className="alert error" role="alert">{error}</div>}
      <label className="field">Neuer Eintrag <span className="hint">(Datum und Uhrzeit werden automatisch gespeichert)</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={20000}
          placeholder="Was ist passiert? z. B. Telefonat, Ergebnis, nächste Schritte"
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (text.trim() || files.length)) save(); }} />
      </label>
      <MicButton onText={(t) => setText((x) => (x ? x + ' ' : '') + t)} />
      {files.length > 0 && (
        <ul className="list attach-list">
          {files.map((f, i) => (
            <li key={i} className="attach-chip">
              <IconFile size={16} /> {f.name} <span className="muted">({size(f.size)})</span>
              <button className="linklike" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`${f.name} entfernen`}>entfernen</button>
            </li>
          ))}
        </ul>
      )}
      <div className="wrap">
        <button className="btn" type="button" onClick={() => input.current?.click()}><IconUpload size={16} /> Anhang</button>
        <input ref={input} type="file" multiple hidden
          accept=".pdf,.doc,.docx,.xlsx,.pptx,.odt,.txt,.md,.csv,.eml,image/*,audio/*,video/mp4"
          onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
        <button className="btn primary" disabled={busy || (!text.trim() && !files.length)} onClick={save}>
          {busy ? 'Speichert …' : 'Eintrag speichern'}
        </button>
      </div>
    </section>
  );
}

function Timeline({ notes, docs }: { notes: Entry[]; docs: Doc[] }) {
  const [preview, setPreview] = useState<Doc | null>(null);
  if (!notes.length) return <p className="empty">Noch keine Einträge.</p>;
  return (
    <>
      <ol className="list timeline">
        {notes.map((n) => {
          const att = docs.filter((d) => d.noteId === n.id);
          return (
            <li key={n.id} className="timeline-item">
              <div className="meta"><strong>{formatFull(n.createdAt)}</strong> · {n.author}{n.taskTitle && <> · zu „{n.taskTitle}“</>}{n.kind === 'email' && <> · <span className="badge info">E-Mail</span></>}</div>
              <div className="entry-body">{n.body}</div>
              {att.length > 0 && (
                <ul className="list attach-list">
                  {att.map((d) => (
                    <li key={d.id}>
                      <button className="attach-chip" onClick={() => setPreview(d)}>
                        <IconFile size={16} /> {d.name} <span className="muted">({docKind(d.mimeType)}, {size(d.sizeBytes)})</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
      {preview && <PreviewDialog doc={preview} onClose={() => setPreview(null)} />}
    </>
  );
}


interface Summary { id: string; withAttachments: boolean; text: string; createdAt: string; createdByName: string; outdated: boolean }

/** KI-Zusammenfassung (Etappe 4): auf Knopfdruck, mit oder ohne Anhänge; gespeichert, neu nur bei Änderungen. */
function SummaryCard({ caseId, hasAttachments }: { caseId: string; hasAttachments: boolean }) {
  const [withAtt, setWithAtt] = useState(false);
  const q = useQuery({
    queryKey: ['summary', caseId, withAtt],
    queryFn: () => api<{ enabled: boolean; summary: Summary | null }>(`/api/cases/${caseId}/summary?withAttachments=${withAtt}`),
  });
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => stopSpeaking(), []);
  if (!q.data?.enabled) return null;
  const s = q.data.summary;
  const make = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/cases/${caseId}/summary`, { body: { withAttachments: withAtt, force } });
      await qc.invalidateQueries({ queryKey: ['summary', caseId] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Fehler');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card summary-card" aria-label="Zusammenfassung">
      <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="grow">Zusammenfassung</strong>
        {hasAttachments && (
          <div className="tabs" role="group" aria-label="Umfang" style={{ marginBottom: 0 }}>
            <button aria-pressed={!withAtt} onClick={() => setWithAtt(false)}>ohne Anhänge</button>
            <button aria-pressed={withAtt} onClick={() => setWithAtt(true)}>mit Anhängen</button>
          </div>
        )}
      </div>
      {error && <div className="alert error" role="alert" style={{ marginTop: 8 }}>{error}</div>}
      {s ? (
        <>
          <p className="summary-text" style={{ marginTop: 8 }}>{s.text}</p>
          <div className="meta">
            <span>Stand {formatFull(s.createdAt)}{s.withAttachments ? ', mit Anhängen' : ''}</span>
            {s.outdated && <span className="badge warn">seitdem geändert</span>}
          </div>
          <div className="wrap" style={{ marginTop: 8 }}>
            {s.outdated && <button className="btn small primary" disabled={busy} onClick={() => make(false)}>{busy ? 'Fasst zusammen …' : 'Aktualisieren'}</button>}
            {speechOutputSupported() && <button className="btn small" onClick={() => speak(s.text)}>Vorlesen</button>}
            {!s.outdated && <button className="btn small" disabled={busy} onClick={() => make(true)}>{busy ? 'Fasst zusammen …' : 'Neu erstellen'}</button>}
          </div>
        </>
      ) : (
        <div className="wrap" style={{ marginTop: 8 }}>
          <button className="btn small" disabled={busy} onClick={() => make(false)}>
            {busy ? 'Fasst zusammen …' : withAtt ? 'Mit Anhängen zusammenfassen' : 'Zusammenfassen'}
          </button>
          <span className="muted" style={{ fontSize: '0.85rem' }}>{withAtt ? 'Liest auch den Text der Anhänge (dauert länger, kostet etwas mehr).' : 'Fasst Einträge, Wiedervorlage und Fristen zusammen.'}</span>
        </div>
      )}
    </section>
  );
}
