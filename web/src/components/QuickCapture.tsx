import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../context';
import { Dialog } from './Dialog';
import { TaskEditor } from './TaskEditor';
import { useInvalidate } from './TaskItem';

/**
 * Schnellerfassung mit wenigen Tipps. Standardziel ist der Eingangskorb; von dort wird später zugeordnet.
 * Tipp: Auf dem iPhone kann die Diktierfunktion der Tastatur genutzt werden. Eigene Spracherfassung mit
 * EU-Verarbeitung folgt in Etappe 4.
 */
export function QuickCapture({ onClose }: { onClose: () => void }) {
  const { writableWorkspaces, defaultWorkspaceId, toast } = useApp();
  const invalidate = useInvalidate();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [ws, setWs] = useState(defaultWorkspaceId ?? '');
  const [asTask, setAsTask] = useState(false);

  const firstLine = text.trim().split('\n')[0].slice(0, 300);

  const toInbox = async () => {
    await api('/api/inbox', { body: { workspaceId: ws, body: text.trim() } });
    invalidate();
    toast('Im Eingangskorb abgelegt');
    onClose();
  };
  const asCase = async () => {
    const c = await api('/api/cases', { body: { workspaceId: ws, title: firstLine, description: text.trim().split('\n').slice(1).join('\n') } });
    invalidate();
    onClose();
    navigate(`/themen/${c.id}`);
  };

  if (asTask) return <TaskEditor workspaceId={ws} initialTitle={firstLine} onClose={onClose} />;
  return (
    <Dialog
      title="Schnell erfassen"
      onClose={onClose}
      actions={<>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn" disabled={!firstLine} onClick={asCase}>Als Vorgang</button>
        <button className="btn" disabled={!firstLine} onClick={() => setAsTask(true)}>Als Aufgabe …</button>
        <button className="btn primary" disabled={!text.trim() || !ws} onClick={toInbox}>In den Eingangskorb</button>
      </>}
    >
      <label className="field">Was möchtest du festhalten?
        <textarea value={text} onChange={(e) => setText(e.target.value)} autoFocus
          placeholder="z. B. Frau Muster von der Hausverwaltung wegen Nebenkostenabrechnung zurückrufen" />
      </label>
      {writableWorkspaces.length > 1 && (
        <label className="field">Arbeitsbereich
          <select value={ws} onChange={(e) => setWs(e.target.value)}>
            {writableWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
    </Dialog>
  );
}
