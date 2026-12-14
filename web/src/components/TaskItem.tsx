import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type FollowUpSuggestion, type Task, type TaskStatus } from '../api';
import { useApp } from '../context';
import {
  addDays, deadlineKindLabel, formatDue, formatFull, fromLocalInput, isOverdue, priorityLabel, recurrenceLabel,
  statusLabel, toLocalInput, typeLabel,
} from '../format';
import { IconCheck, IconEdit, IconHourglass, IconLock, IconRepeat } from '../icons';
import { Dialog } from './Dialog';
import { TaskEditor } from './TaskEditor';

const DONE: TaskStatus[] = ['erledigt', 'nicht_erforderlich'];

export function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

export function TaskBadges({ t }: { t: Task }) {
  return (
    <>
      {t.isHardDeadline && (
        <span className="badge deadline"><IconLock size={13} /> {deadlineKindLabel[t.deadlineKind ?? 'sonstig']}</span>
      )}
      {t.type !== 'aktion' && <span className="badge info">{typeLabel[t.type]}</span>}
      {(t.priority === 'hoch' || t.priority === 'kritisch') && <span className="badge warn">{priorityLabel[t.priority]}</span>}
      {!['offen', 'erledigt'].includes(t.status) && <span className="badge">{statusLabel[t.status]}</span>}
      {t.recurrence && <span className="badge"><IconRepeat size={13} /> {recurrenceLabel[t.recurrence.freq]}</span>}
    </>
  );
}

/** Eine Aufgabe mit Ein-Tipp-Aktionen: erledigen, Status setzen, verschieben, bearbeiten. */
export function TaskItem({ task: t, showCase = true, checkIn = false }: { task: Task; showCase?: boolean; checkIn?: boolean }) {
  const { user } = useApp();
  const [dialog, setDialog] = useState<null | 'complete' | 'status' | 'postpone' | 'edit'>(null);
  const done = DONE.includes(t.status);
  const overdue = !done && isOverdue(t.dueAt);
  return (
    <li className={`card${checkIn ? ' attention' : ''}`}>
      <div className="row">
        <button
          className={`check${done ? ' done' : ''}`}
          aria-label={done ? `${t.title}: erledigt` : `${t.title} erledigen`}
          disabled={done}
          onClick={() => setDialog('complete')}
        >
          {done && <IconCheck size={16} />}
        </button>
        <div className="grow">
          {checkIn && <div className="muted" style={{ fontSize: '0.88rem' }}>Wie ist der Stand?</div>}
          <div style={{ fontWeight: 600, textDecoration: done ? 'line-through' : undefined }}>{t.title}</div>
          <div className="meta">
            {t.dueAt && (
              <span className={overdue ? 'overdue' : undefined}>
                {overdue ? 'Überfällig: ' : ''}{formatDue(t.dueAt)}
                {t.windowEndAt && ` – ${formatDue(t.windowEndAt)}`}
              </span>
            )}
            {showCase && t.caseTitle && <Link to={`/themen/${t.caseId}`}>{t.caseTitle}</Link>}
            {t.contactName && <span>· {t.contactName}</span>}
            {t.assigneeName && t.assigneeUserId !== user.id && <span>· für {t.assigneeName}</span>}
            <TaskBadges t={t} />
          </div>
          {t.resultNote && <div className="muted" style={{ fontSize: '0.9rem' }}>Ergebnis: {t.resultNote}</div>}
          {checkIn && !done && (
            <div className="wrap" style={{ marginTop: 8 }}>
              <button className="btn small primary" onClick={() => setDialog('complete')}>Erledigt</button>
              <button className="btn small" onClick={() => setDialog('status')}>Stand melden</button>
              <button className="btn small" onClick={() => setDialog('postpone')} disabled={t.isHardDeadline}>Verschieben</button>
            </div>
          )}
        </div>
        {!done && !checkIn && (
          <>
            <button className="iconbtn" aria-label={`Stand von „${t.title}“ melden`} onClick={() => setDialog('status')}>
              <IconHourglass size={18} />
            </button>
            <button className="iconbtn" aria-label={`„${t.title}“ bearbeiten`} onClick={() => setDialog('edit')}>
              <IconEdit size={18} />
            </button>
          </>
        )}
      </div>
      {dialog === 'complete' && <CompleteDialog task={t} onClose={() => setDialog(null)} />}
      {dialog === 'status' && <StatusDialog task={t} onClose={() => setDialog(null)} onPostpone={() => setDialog('postpone')} />}
      {dialog === 'postpone' && <PostponeDialog task={t} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && <TaskEditor workspaceId={t.workspaceId} task={t} onClose={() => setDialog(null)} />}
    </li>
  );
}

function useErrorToast() {
  const { toast } = useApp();
  const invalidate = useInvalidate();
  return (e: unknown) => {
    if (e instanceof ApiError && e.status === 409) {
      toast('Inzwischen auf einem anderen Gerät geändert – Ansicht wurde aktualisiert.');
      invalidate();
    } else toast(e instanceof Error ? e.message : 'Fehler');
  };
}

function CompleteDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [suggestion, setSuggestion] = useState<FollowUpSuggestion | null>(null);
  const invalidate = useInvalidate();
  const onError = useErrorToast();
  const { toast } = useApp();
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api<{ followUpSuggestion: FollowUpSuggestion | null; next: Task | null }>(`/api/tasks/${task.id}/status`, {
        body: { status: 'erledigt', version: task.version, resultNote: note || undefined },
      });
      invalidate();
      if (r.next) toast(`Nächste Wiederholung angelegt: ${formatDue(r.next.dueAt)}`);
      if (r.followUpSuggestion) setSuggestion(r.followUpSuggestion);
      else onClose();
    } catch (e) {
      onError(e);
      onClose();
    } finally {
      setBusy(false);
    }
  };
  if (suggestion) return <FollowUpDialog task={task} suggestion={suggestion} onClose={onClose} />;
  return (
    <Dialog
      title="Erledigt"
      onClose={onClose}
      actions={<>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={submit} disabled={busy}>Als erledigt markieren</button>
      </>}
    >
      <p><strong>{task.title}</strong></p>
      <label className="field">Ergebnis <span className="hint">(optional)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="z. B. Rückruf erhalten, Angebot kommt bis Freitag" />
      </label>
    </Dialog>
  );
}

/** Begründeter Wiedervorlage-Vorschlag: bestätigen, ändern oder ablehnen. */
function FollowUpDialog({ task, suggestion, onClose }: { task: Task; suggestion: FollowUpSuggestion; onClose: () => void }) {
  const [due, setDue] = useState(toLocalInput(suggestion.dueAt));
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const accept = async () => {
    try {
      await api('/api/tasks', {
        body: {
          workspaceId: task.workspaceId, caseId: task.caseId, contactId: task.contactId, type: 'rueckfrage',
          title: task.title.startsWith('Nachfassen: ') ? task.title : `Nachfassen: ${task.title}`,
          priority: task.priority, dueAt: fromLocalInput(due),
        },
      });
      toast('Wiedervorlage angelegt');
      invalidate();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Fehler');
    }
    onClose();
  };
  return (
    <Dialog
      title="Nächste Wiedervorlage?"
      onClose={onClose}
      actions={<>
        <button className="btn" onClick={onClose}>Keine Wiedervorlage</button>
        <button className="btn primary" onClick={accept}>Übernehmen</button>
      </>}
    >
      <p>Vorschlag: <strong>{formatFull(fromLocalInput(due))}</strong></p>
      <ul>{suggestion.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <label className="field">Datum anpassen
        <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
    </Dialog>
  );
}

function StatusDialog({ task, onClose, onPostpone }: { task: Task; onClose: () => void; onPostpone: () => void }) {
  const invalidate = useInvalidate();
  const onError = useErrorToast();
  const [note, setNote] = useState(task.resultNote ?? '');
  const set = async (status: TaskStatus) => {
    try {
      await api(`/api/tasks/${task.id}/status`, { body: { status, version: task.version, resultNote: note || undefined } });
      invalidate();
    } catch (e) {
      onError(e);
    }
    onClose();
  };
  const options: TaskStatus[] = ['in_bearbeitung', 'warten', 'teilweise', 'offen', 'nicht_erforderlich'];
  return (
    <Dialog title="Stand melden" onClose={onClose} actions={<button className="btn" onClick={onClose}>Abbrechen</button>}>
      <p><strong>{task.title}</strong> · aktuell: {statusLabel[task.status]}</p>
      <label className="field">Notiz zum Stand <span className="hint">(optional)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="stack">
        <button className="btn primary" style={{ width: '100%' }} onClick={() => set('erledigt')}>Erledigt</button>
        {options.filter((o) => o !== task.status).map((o) => (
          <button key={o} className="btn" style={{ width: '100%' }} onClick={() => set(o)}>{statusLabel[o]}</button>
        ))}
        {task.isHardDeadline ? (
          <p className="muted"><IconLock size={14} /> Verbindliche Fristen lassen sich nicht einfach verschieben.</p>
        ) : (
          <button className="btn" style={{ width: '100%' }} onClick={onPostpone}>Verschieben …</button>
        )}
      </div>
    </Dialog>
  );
}

function PostponeDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  const invalidate = useInvalidate();
  const onError = useErrorToast();
  const [custom, setCustom] = useState(toLocalInput(addDays(1)));
  const [reason, setReason] = useState('');
  const go = async (iso: string | null) => {
    if (!iso) return;
    try {
      await api(`/api/tasks/${task.id}/postpone`, { body: { until: iso, version: task.version, reason } });
      invalidate();
    } catch (e) {
      onError(e);
    }
    onClose();
  };
  if (task.isHardDeadline) {
    return (
      <Dialog title="Verbindliche Frist" onClose={onClose} actions={<button className="btn" onClick={onClose}>Verstanden</button>}>
        <p>Verbindliche Fristen werden nie automatisch oder nebenbei verschoben. Ändere sie bei Bedarf bewusst über „Bearbeiten“ mit Begründung.</p>
      </Dialog>
    );
  }
  return (
    <Dialog title="Verschieben" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={() => go(fromLocalInput(custom))}>Verschieben</button>
    </>}>
      <p><strong>{task.title}</strong></p>
      <div className="wrap" style={{ marginBottom: 12 }}>
        <button className="btn small" onClick={() => go(addDays(1))}>Morgen</button>
        <button className="btn small" onClick={() => go(addDays(3))}>In 3 Tagen</button>
        <button className="btn small" onClick={() => go(addDays(7))}>In 1 Woche</button>
      </div>
      <label className="field">Anderes Datum
        <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
      </label>
      <label className="field">Grund <span className="hint">(optional, hilft später bei Vorschlägen)</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
    </Dialog>
  );
}
