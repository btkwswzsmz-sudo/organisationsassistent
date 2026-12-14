import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type FollowUpSuggestion, type Task, type TaskStatus } from '../api';
import { useApp } from '../context';
import {
  addDays, deadlineKindLabel, formatDue, formatFull, fromLocalInput, isOverdue, priorityLabel, recurrenceLabel,
  statusLabel, toLocalInput, typeLabel,
} from '../format';
import { IconCheck, IconClock, IconEdit, IconLock, IconRepeat } from '../icons';
import { Dialog } from './Dialog';
import { MicButton } from './MicButton';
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
          <div style={{ fontWeight: 600, textDecoration: done ? 'line-through' : undefined }}>
            <Link to={`/aufgaben/${t.id}`} className="plainlink">{t.title}</Link>
          </div>
          <div className="meta">
            {t.dueAt && (
              <span className={overdue ? 'overdue' : undefined}>
                {overdue ? 'Überfällig: ' : ''}{formatDue(t.dueAt)}
                {t.windowEndAt && ` – ${formatDue(t.windowEndAt)}`}
              </span>
            )}
            {t.followUpAt && !done && (
              <span className={isOverdue(t.followUpAt) ? 'overdue' : undefined}>
                <IconClock size={13} /> Wiedervorlage {formatDue(t.followUpAt)}
              </span>
            )}
            {showCase && t.caseTitle && <Link to={`/themen/${t.caseId}`}>{t.caseTitle}</Link>}
            {t.contactName && <span>· {t.contactName}</span>}
            {t.assigneeName && t.assigneeUserId !== user.id && <span>· für {t.assigneeName}</span>}
            <TaskBadges t={t} />
          </div>
          {t.lastNote && (
            <div className="muted" style={{ fontSize: '0.9rem' }}>
              Zuletzt ({formatDue(t.lastNote.createdAt)}): {t.lastNote.body}
              {(t.noteCount ?? 0) > 1 && ` · ${t.noteCount} Einträge`}
            </div>
          )}
          {t.resultNote && <div className="muted" style={{ fontSize: '0.9rem' }}>Ergebnis: {t.resultNote}</div>}
          {checkIn && !done && (
            <div className="wrap" style={{ marginTop: 8 }}>
              <button className="btn small primary" onClick={() => setDialog('complete')}>Erledigt</button>
              <button className="btn small" onClick={() => setDialog('status')}>Stand & Wiedervorlage</button>
              <button className="btn small" onClick={() => setDialog('postpone')} disabled={t.isHardDeadline}>Verschieben</button>
            </div>
          )}
        </div>
        {!done && !checkIn && (
          <>
            <button className="btn small" aria-label={`Stand dokumentieren oder Wiedervorlage für „${t.title}“ setzen`} onClick={() => setDialog('status')}>
              <IconClock size={16} /> <span className="hide-narrow">Wiedervorlage</span>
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
      onError(e); // Dialog bleibt offen, damit das Ergebnis nicht verloren geht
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

/** Stand dokumentieren: Notiz, Status und eigene Wiedervorlage in einem Schritt, ohne abzuschließen. */
function StatusDialog({ task, onClose, onPostpone }: { task: Task; onClose: () => void; onPostpone: () => void }) {
  const invalidate = useInvalidate();
  const onError = useErrorToast();
  const { toast } = useApp();
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<TaskStatus>(task.status === 'offen' || task.status === 'verschoben' ? 'warten' : task.status);
  const [followUp, setFollowUp] = useState(toLocalInput(task.followUpAt));
  const presets = followUpPresets();

  const save = async () => {
    try {
      await api(`/api/tasks/${task.id}/progress`, {
        body: { version: task.version, note, status, followUpAt: followUp ? fromLocalInput(followUp) : null },
      });
      toast(followUp ? `Wiedervorlage ${formatDue(fromLocalInput(followUp))} gesetzt` : 'Stand gespeichert');
      invalidate();
      onClose();
    } catch (e) {
      onError(e); // Notiz bleibt im Dialog erhalten
    }
  };
  const [dropReason, setDropReason] = useState<string | null>(null);
  const finish = async (s: TaskStatus) => {
    // Verbindliche Frist fällt nur mit Begründung weg
    if (s === 'nicht_erforderlich' && task.isHardDeadline && dropReason === null) { setDropReason(''); return; }
    try {
      await api(`/api/tasks/${task.id}/status`, {
        body: {
          status: s, version: task.version, resultNote: note || undefined,
          ...(s === 'nicht_erforderlich' && task.isHardDeadline ? { confirmDeadlineChange: true, reason: dropReason } : {}),
        },
      });
      invalidate();
      onClose();
    } catch (e) {
      onError(e);
    }
  };
  const options: TaskStatus[] = ['warten', 'in_bearbeitung', 'teilweise', 'offen'];
  return (
    <Dialog title="Stand & Wiedervorlage" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!note.trim() && !followUp && status === task.status}>Speichern</button>
    </>}>
      <p><strong>{task.title}</strong>{task.lastNote && <><br /><span className="muted">Zuletzt: {task.lastNote.body}</span></>}</p>
      <label className="field">Was ist passiert? <span className="hint">(wird an der Aufgabe und im Vorgang dokumentiert)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="z. B. Anwalt nicht erreicht, Rückrufwunsch hinterlassen" />
      </label>
      <MicButton onText={(t) => setNote((s) => (s.trim() ? s.trim() + ' ' : '') + t)} />
      <div className="field">Stand
        <div className="tabs" role="group" aria-label="Stand" style={{ marginTop: 4 }}>
          {options.map((o) => <button key={o} type="button" aria-pressed={status === o} onClick={() => setStatus(o)}>{statusLabel[o]}</button>)}
        </div>
      </div>
      <div className="field">Wiedervorlage
        <div className="tabs" role="group" aria-label="Wiedervorlage" style={{ marginTop: 4 }}>
          {presets.map(([label, iso]) => (
            <button key={label} type="button" aria-pressed={followUp === toLocalInput(iso)} onClick={() => setFollowUp(toLocalInput(iso))}>{label}</button>
          ))}
          <button type="button" aria-pressed={!followUp} onClick={() => setFollowUp('')}>Keine</button>
        </div>
        <input type="datetime-local" value={followUp} onChange={(e) => setFollowUp(e.target.value)} aria-label="Wiedervorlage Datum und Uhrzeit" />
      </div>
      {task.isHardDeadline && <p className="muted"><IconLock size={14} /> Die verbindliche Frist ({formatDue(task.dueAt)}) bleibt unverändert.</p>}
      <div className="wrap" style={{ marginTop: 8 }}>
        <button className="btn small" onClick={() => finish('erledigt')}>Erledigt</button>
        <button className="btn small" onClick={() => finish('nicht_erforderlich')}>Nicht mehr erforderlich</button>
        {!task.isHardDeadline && <button className="btn small" onClick={onPostpone}>Fälligkeit verschieben …</button>}
      </div>
      {dropReason !== null && (
        <div className="alert warn" style={{ marginTop: 10 }}>
          <strong>Verbindliche Frist wirklich nicht mehr nötig?</strong>
          <label className="field" style={{ marginTop: 6 }}>Begründung <span className="hint">(Pflicht, wird im Verlauf festgehalten)</span>
            <input value={dropReason} onChange={(e) => setDropReason(e.target.value)} placeholder="z. B. Bescheid wurde aufgehoben" autoFocus />
          </label>
          <div className="wrap">
            <button className="btn small primary" disabled={!dropReason.trim()} onClick={() => finish('nicht_erforderlich')}>Ja, Frist entfällt</button>
            <button className="btn small" onClick={() => setDropReason(null)}>Abbrechen</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Schnellwahl: in 1 Stunde, heute 12/15 Uhr (falls noch nicht vorbei), morgen 9 Uhr, in 3 Tagen */
export function followUpPresets(): Array<[string, string]> {
  const now = new Date();
  const at = (dayOffset: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, 0, 0, 0); return d; };
  const list: Array<[string, Date]> = [['In 1 Std.', new Date(Math.ceil((now.getTime() + 3600_000) / 900_000) * 900_000)]];
  for (const h of [12, 15, 17]) if (at(0, h) > new Date(now.getTime() + 30 * 60_000)) list.push([`Heute ${h}:00`, at(0, h)]);
  list.push(['Morgen 9:00', at(1, 9)], ['In 3 Tagen', at(3, 9)]);
  return list.map(([l, d]) => [l, d.toISOString()]);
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
      onClose();
    } catch (e) {
      onError(e);
    }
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
