import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../context';
import { Dialog } from './Dialog';
import { TaskEditor } from './TaskEditor';
import { MicButton } from './MicButton';
import { useInvalidate } from './TaskItem';

const DRAFT_KEY = 'orga:quickcapture-draft';

/**
 * Schnellerfassung mit wenigen Tipps. Standardziel ist der Eingangskorb; von dort wird später zugeordnet.
 * Im geöffneten Vorgang kann direkt als Notiz zu diesem Vorgang gespeichert werden.
 * Der Text wird als Entwurf auf dem Gerät gehalten, bis er gespeichert ist (kein Verlust bei Fehlern).
 * Spracheingabe über MicButton (Whisper auf dem eigenen Server).
 */
export function QuickCapture({ onClose }: { onClose: () => void }) {
  const { writableWorkspaces, defaultWorkspaceId, toast } = useApp();
  const invalidate = useInvalidate();
  const navigate = useNavigate();
  const location = useLocation();
  const caseId = matchPath('/themen/:id', location.pathname)?.params.id;
  // Arbeitsbereich des geöffneten Vorgangs (aus dem Cache der Vorgangsseite)
  const openCase = useQuery({ queryKey: ['case', caseId], queryFn: () => api<{ workspaceId: string }>(`/api/cases/${caseId}`), enabled: !!caseId });
  const [text, setText] = useState(() => localStorage.getItem(DRAFT_KEY) ?? '');
  const [ws, setWs] = useState(defaultWorkspaceId ?? '');
  const [asTask, setAsTask] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (text) localStorage.setItem(DRAFT_KEY, text);
    else localStorage.removeItem(DRAFT_KEY);
  }, [text]);

  const firstLine = text.trim().split('\n')[0].slice(0, 300);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      localStorage.removeItem(DRAFT_KEY);
    } catch (err) {
      // Dialog bleibt offen, Text bleibt erhalten
      setError(err instanceof Error ? err.message : 'Speichern fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  };

  const toInbox = () => run(async () => {
    await api('/api/inbox', { body: { workspaceId: ws, body: text.trim() } });
    invalidate();
    toast('Im Eingangskorb abgelegt');
    onClose();
  });
  const toCaseNote = () => run(async () => {
    await api(`/api/cases/${caseId}/notes`, { body: { body: text.trim() } });
    invalidate();
    toast('Als Notiz zum Vorgang gespeichert');
    onClose();
  });
  const asCase = () => run(async () => {
    const c = await api('/api/cases', { body: { workspaceId: ws, title: firstLine, description: text.trim().split('\n').slice(1).join('\n') } });
    invalidate();
    onClose();
    navigate(`/themen/${c.id}`);
  });
  const primary = caseId ? toCaseNote : toInbox;
  const canSave = !!text.trim() && (!!caseId || !!ws) && !busy;

  if (asTask) {
    return <TaskEditor workspaceId={caseId ? openCase.data?.workspaceId : ws} caseId={caseId} initialTitle={firstLine}
      onClose={() => { localStorage.removeItem(DRAFT_KEY); onClose(); }} />;
  }
  return (
    <Dialog
      title="Schnell erfassen"
      onClose={onClose}
      actions={<>
        <button className="btn" onClick={onClose}>Schließen</button>
        {!caseId && <button className="btn" disabled={!firstLine || busy} onClick={asCase}>Als Vorgang</button>}
        <button className="btn" disabled={!firstLine || busy} onClick={() => setAsTask(true)}>Als Aufgabe …</button>
        {caseId && <button className="btn" disabled={!canSave} onClick={toInbox}>In den Eingangskorb</button>}
        <button className="btn primary" disabled={!canSave} onClick={primary}>
          {caseId ? 'Als Notiz zu diesem Vorgang' : 'In den Eingangskorb'}
        </button>
      </>}
    >
      {error && <div className="alert error" role="alert">{error}</div>}
      <label className="field">Was möchtest du festhalten?
        <textarea value={text} onChange={(e) => setText(e.target.value)} autoFocus
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSave) { e.preventDefault(); primary(); } }}
          placeholder="z. B. Frau Muster von der Hausverwaltung wegen Nebenkostenabrechnung zurückrufen" />
        <span className="hint">Speichern mit ⌘ + Enter (Mac) bzw. Strg + Enter. Ein nicht gespeicherter Text bleibt als Entwurf erhalten.</span>
      </label>
      <MicButton onText={(t) => setText((s) => (s.trim() ? s.trim() + ' ' : '') + t)} />
      {!caseId && writableWorkspaces.length > 1 && (
        <label className="field">Arbeitsbereich
          <select value={ws} onChange={(e) => setWs(e.target.value)}>
            {writableWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
    </Dialog>
  );
}
