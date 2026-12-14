import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, type CaseSummary, type Priority, type Task, type TaskType } from '../api';
import { useApp } from '../context';
import { fromLocalInput, priorityLabel, toLocalInput, typeLabel } from '../format';
import { Dialog } from './Dialog';
import { followUpPresets, useInvalidate } from './TaskItem';

interface Props {
  workspaceId?: string;
  caseId?: string | null;
  task?: Task;
  initialTitle?: string;
  onClose: () => void;
}

/** Anlegen und Bearbeiten von Aufgaben, Rückfragen, Erinnerungen und verbindlichen Fristen. */
export function TaskEditor({ workspaceId, caseId, task, initialTitle, onClose }: Props) {
  const { writableWorkspaces, defaultWorkspaceId, toast, user } = useApp();
  const invalidate = useInvalidate();
  const [ws, setWs] = useState(task?.workspaceId ?? workspaceId ?? defaultWorkspaceId ?? '');
  const [f, setF] = useState({
    title: task?.title ?? initialTitle ?? '',
    description: task?.description ?? '',
    type: (task?.type ?? 'aktion') as TaskType,
    priority: (task?.priority ?? 'normal') as Priority,
    caseId: task?.caseId ?? caseId ?? '',
    contactId: task?.contactId ?? '',
    assigneeUserId: task ? (task.assigneeUserId ?? '') : user.id,
    dueAt: toLocalInput(task?.dueAt ?? null),
    windowEndAt: toLocalInput(task?.windowEndAt ?? null),
    isHardDeadline: task?.isHardDeadline ?? false,
    deadlineKind: task?.deadlineKind ?? 'rechtlich',
    recurrence: task?.recurrence?.freq ?? '',
  });
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  const enabled = !!ws;
  const cases = useQuery({ queryKey: ['cases', ws, 'offen'], queryFn: () => api<CaseSummary[]>(`/api/cases?workspaceId=${ws}`), enabled });
  const contacts = useQuery({ queryKey: ['contacts', ws], queryFn: () => api<any[]>(`/api/contacts?workspaceId=${ws}`), enabled });
  const members = useQuery({ queryKey: ['members', ws], queryFn: () => api<any[]>(`/api/workspaces/${ws}/members`), enabled });

  const deadlineTouched =
    !!task?.isHardDeadline &&
    (fromLocalInput(f.dueAt) !== (task.dueAt ? new Date(task.dueAt).toISOString() : null) || !f.isHardDeadline);

  const save = async () => {
    setError(null);
    const payload = {
      title: f.title,
      description: f.description,
      type: f.type,
      priority: f.priority,
      caseId: f.caseId || null,
      contactId: f.contactId || null,
      assigneeUserId: f.assigneeUserId || null,
      dueAt: fromLocalInput(f.dueAt),
      windowEndAt: fromLocalInput(f.windowEndAt),
      isHardDeadline: f.isHardDeadline,
      deadlineKind: f.isHardDeadline ? f.deadlineKind : null,
      recurrence: f.recurrence ? { freq: f.recurrence, interval: 1 } : null,
    };
    try {
      if (task) {
        await api(`/api/tasks/${task.id}`, {
          method: 'PATCH',
          body: { ...payload, version: task.version, confirmDeadlineChange: confirm, reason },
        });
      } else {
        await api('/api/tasks', { body: { ...payload, workspaceId: ws } });
      }
      invalidate();
      toast(task ? 'Gespeichert' : payload.dueAt ? 'Angelegt'
        : 'Angelegt. Ohne Datum erscheint die Aufgabe nicht unter „Heute“ – du findest sie im Vorgang oder über die Suche.');
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setError('Diese Aufgabe wurde inzwischen auf einem anderen Gerät geändert. Bitte schließen und erneut öffnen.');
        invalidate();
      } else setError(e instanceof Error ? e.message : 'Fehler');
    }
  };

  return (
    <Dialog
      title={task ? 'Aufgabe bearbeiten' : 'Neue Aufgabe'}
      onClose={onClose}
      actions={<>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={save} disabled={!f.title.trim() || !ws}>Speichern</button>
      </>}
    >
      {error && <div className="alert error" role="alert">{error}</div>}
      {!task && !caseId && writableWorkspaces.length > 1 && (
        <label className="field">Arbeitsbereich
          <select value={ws} onChange={(e) => { setWs(e.target.value); set('caseId', ''); set('contactId', ''); set('assigneeUserId', user.id); }}>
            {writableWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
      <label className="field">Titel
        <input value={f.title} onChange={(e) => set('title', e.target.value)} autoFocus required />
      </label>
      <div className="field">Fällig – Schnellwahl
        <div className="tabs" role="group" aria-label="Fälligkeit Schnellwahl" style={{ marginTop: 4 }}>
          {[...followUpPresets(), nextWeek()].map(([label, iso]) => (
            <button key={label} type="button" aria-pressed={f.dueAt === toLocalInput(iso)} onClick={() => set('dueAt', toLocalInput(iso))}>{label}</button>
          ))}
          <button type="button" aria-pressed={!f.dueAt} onClick={() => set('dueAt', '')}>Ohne Datum</button>
        </div>
      </div>
      <div className="grid2">
        <label className="field">Art
          <select value={f.type} onChange={(e) => set('type', e.target.value as TaskType)}>
            {(Object.keys(typeLabel) as TaskType[]).map((k) => <option key={k} value={k}>{typeLabel[k]}</option>)}
          </select>
        </label>
        <label className="field">Priorität
          <select value={f.priority} onChange={(e) => set('priority', e.target.value as Priority)}>
            {(Object.keys(priorityLabel) as Priority[]).map((k) => <option key={k} value={k}>{priorityLabel[k]}</option>)}
          </select>
        </label>
        <label className="field">Fällig / Beginn
          <input type="datetime-local" value={f.dueAt} onChange={(e) => set('dueAt', e.target.value)} />
        </label>
        <label className="field">Ende Zeitfenster <span className="hint">(optional)</span>
          <input type="datetime-local" value={f.windowEndAt} onChange={(e) => set('windowEndAt', e.target.value)} />
        </label>
      </div>
      <label className="checkline">
        <input type="checkbox" checked={f.isHardDeadline} onChange={(e) => set('isHardDeadline', e.target.checked)} />
        Verbindliche Frist (wird nie automatisch verschoben)
      </label>
      {f.isHardDeadline && (
        <label className="field">Art der Frist
          <select value={f.deadlineKind} onChange={(e) => set('deadlineKind', e.target.value as typeof f.deadlineKind)}>
            <option value="rechtlich">Rechtlich</option>
            <option value="vertraglich">Vertraglich</option>
            <option value="sonstig">Sonstige</option>
          </select>
        </label>
      )}
      {deadlineTouched && (
        <div className="alert warn">
          <p><strong>Du änderst eine verbindliche Frist.</strong> Bitte bestätige das ausdrücklich und nenne den Grund.</p>
          <label className="checkline"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />Ja, Frist bewusst ändern</label>
          <label className="field">Grund<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </div>
      )}
      <div className="grid2">
        <label className="field">Vorgang
          <select value={f.caseId ?? ''} onChange={(e) => set('caseId', e.target.value)}>
            <option value="">– kein Vorgang –</option>
            {cases.data?.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            {task?.caseId && !cases.data?.some((c) => c.id === task.caseId) && <option value={task.caseId}>{task.caseTitle ?? 'aktueller Vorgang'}</option>}
          </select>
        </label>
        <label className="field">Ansprechpartner
          <select value={f.contactId ?? ''} onChange={(e) => set('contactId', e.target.value)}>
            <option value="">– keiner –</option>
            {contacts.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="field">Verantwortlich
          <select value={f.assigneeUserId ?? ''} onChange={(e) => set('assigneeUserId', e.target.value)}>
            <option value="">– niemand –</option>
            {members.data?.filter((m) => m.role !== 'reader').map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}
          </select>
        </label>
        <label className="field">Wiederholung
          <select value={f.recurrence} onChange={(e) => set('recurrence', e.target.value)}>
            <option value="">keine</option>
            <option value="daily">täglich</option>
            <option value="weekly">wöchentlich</option>
            <option value="monthly">monatlich</option>
            <option value="yearly">jährlich</option>
          </select>
        </label>
      </div>
      <label className="field">Beschreibung
        <textarea value={f.description} onChange={(e) => set('description', e.target.value)} />
      </label>
    </Dialog>
  );
}

/** Nächster Montag 9:00 */
function nextWeek(): [string, string] {
  const d = new Date();
  d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  d.setHours(9, 0, 0, 0);
  return ['Nächste Woche', d.toISOString()];
}
