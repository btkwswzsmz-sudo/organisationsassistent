import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../context';
import { MicButton } from '../components/MicButton';
import { useInvalidate } from '../components/TaskItem';
import { formatFull } from '../format';
import { chosenVoice, germanVoices, onVoicesReady, saveVoice, speak, speechOutputSupported, stopSpeaking } from '../voice';

interface Proposal {
  id: string; kind: string; summary: string; reason: string; status: 'offen' | 'ausgefuehrt' | 'abgelehnt' | 'fehlgeschlagen';
  result: any; payload: any;
}
interface Conversation {
  id: string; title: string;
  messages: Array<{ id: string; role: 'user' | 'assistant'; displayText: string; createdAt: string }>;
  proposals: Proposal[];
}
interface Status { enabled: boolean; provider: string | null; tokensToday: number; dailyLimit: number }

const SPEAK_KEY = 'orga:assistant-speak';

export function AssistantPage() {
  const status = useQuery({ queryKey: ['assistant-status'], queryFn: () => api<Status>('/api/assistant/status') });
  const list = useQuery({ queryKey: ['assistant-conversations'], queryFn: () => api<Array<{ id: string; title: string; updatedAt: string }>>('/api/assistant/conversations') });
  const navigate = useNavigate();
  const { toast } = useApp();
  const start = async () => {
    try {
      const c = await api<{ id: string }>('/api/assistant/conversations', { body: {} });
      navigate(`/assistent/${c.id}`);
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
  };
  if (status.isLoading) return <p className="muted">Lädt …</p>;
  return (
    <>
      <h1>Assistentin</h1>
      {!status.data?.enabled ? (
        <div className="card">
          <p><span className="badge info">Noch nicht eingerichtet</span></p>
          <p>Hier sprichst oder schreibst du mit deiner Assistentin. Sie kennt deine Vorgänge, Aufgaben und Fristen, macht Vorschläge und ändert erst etwas, wenn du es freigibst.</p>
          <p className="muted">Sie wird aktiv, sobald der KI-Anbieter mit Verarbeitung in der EU eingerichtet ist. Bis dahin funktioniert alles andere wie gewohnt.</p>
        </div>
      ) : (
        <>
          <p className="muted">Sie liest deine Daten nur, um zu helfen, und schlägt Änderungen vor – du entscheidest. Antwort per {status.data.provider}.</p>
          <button className="btn primary" onClick={start}>Neues Gespräch</button>
          {(list.data?.length ?? 0) > 0 && (
            <>
              <h2>Bisherige Gespräche</h2>
              <ul className="list">
                {list.data!.map((c) => (
                  <li key={c.id} className="card"><Link to={`/assistent/${c.id}`}><strong>{c.title}</strong></Link><div className="meta">{formatFull(c.updatedAt)}</div></li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <VoiceSettings />
    </>
  );
}

export function ConversationPage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['assistant-conversation', id], queryFn: () => api<Conversation>(`/api/assistant/conversations/${id}`) });
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [speakOn, setSpeakOn] = useState(() => localStorage.getItem(SPEAK_KEY) !== 'aus');
  const [pending, setPending] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [q.data?.messages.length, pending]);
  useEffect(() => () => stopSpeaking(), []);

  const send = async (raw?: string) => {
    const msg = (raw ?? text).trim();
    if (!msg || busy) return;
    setBusy(true);
    setError(null);
    setPending(msg);
    try {
      const r = await api<{ text: string }>(`/api/assistant/conversations/${id}/messages`, { body: { text: msg } });
      setText('');
      await q.refetch();
      if (speakOn && r.text) speak(r.text);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Fehler');
    } finally {
      setBusy(false);
      setPending(null);
    }
  };
  const decide = async (p: Proposal, action: 'approve' | 'reject') => {
    try {
      await api(`/api/assistant/proposals/${p.id}/${action}`, { body: {} });
      toast(action === 'approve' ? 'Übernommen' : 'Abgelehnt');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Fehler');
    }
    invalidate();
  };
  const toggleSpeak = () => {
    const next = !speakOn;
    setSpeakOn(next);
    localStorage.setItem(SPEAK_KEY, next ? 'an' : 'aus');
    if (!next) stopSpeaking();
  };

  if (q.isError) return <div className="alert error">Gespräch nicht gefunden.</div>;
  if (!q.data) return <p className="muted">Lädt …</p>;
  const open = q.data.proposals.filter((p) => p.status === 'offen');
  const decided = q.data.proposals.filter((p) => p.status !== 'offen');
  return (
    <>
      <div className="row" style={{ alignItems: 'center' }}>
        <Link to="/assistent" className="btn small">Alle Gespräche</Link>
        <div className="grow" />
        {speechOutputSupported() && (
          <button className="btn small" aria-pressed={speakOn} onClick={toggleSpeak}>{speakOn ? 'Vorlesen an' : 'Vorlesen aus'}</button>
        )}
      </div>
      <ul className="chat" aria-live="polite">
        {q.data.messages.length === 0 && !pending && (
          <li className="muted">Frag zum Beispiel: „Was steht diese Woche an?“, „Erinnere mich Donnerstag an den Rückruf bei der Hausverwaltung“ oder diktiere ein Gesprächsergebnis.</li>
        )}
        {q.data.messages.map((m) => (
          <li key={m.id} className={`bubble ${m.role}`}>
            <div style={{ whiteSpace: 'pre-wrap' }}>{m.displayText}</div>
            {m.role === 'assistant' && speechOutputSupported() && (
              <button className="linklike" style={{ fontSize: '0.8rem' }} onClick={() => speak(m.displayText)}>Vorlesen</button>
            )}
          </li>
        ))}
        {pending && <li className="bubble user" style={{ opacity: 0.7 }}>{pending}</li>}
        {busy && <li className="bubble assistant muted">Denkt nach …</li>}
      </ul>
      {open.length > 0 && (
        <section>
          <h2>Vorschläge zur Freigabe</h2>
          <ul className="list">
            {open.map((p) => (
              <li key={p.id} className="card attention">
                <strong>{p.summary}</strong>
                {p.reason && <div className="muted" style={{ fontSize: '0.9rem' }}>Begründung: {p.reason}</div>}
                <div className="wrap" style={{ marginTop: 8 }}>
                  <button className="btn small primary" onClick={() => decide(p, 'approve')}>Übernehmen</button>
                  <button className="btn small" onClick={() => decide(p, 'reject')}>Ablehnen</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {decided.length > 0 && (
        <details style={{ marginTop: 12 }}>
          <summary className="muted">Entschiedene Vorschläge ({decided.length})</summary>
          <ul className="list">
            {decided.map((p) => (
              <li key={p.id} className="card">
                {p.summary}{' '}
                <span className={`badge ${p.status === 'ausgefuehrt' ? 'ok' : p.status === 'fehlgeschlagen' ? 'warn' : ''}`}>
                  {p.status === 'ausgefuehrt' ? 'übernommen' : p.status}
                </span>
                {p.result?.caseId && <> · <Link to={`/themen/${p.result.caseId}`}>Zum Vorgang</Link></>}
                {!p.result?.caseId && p.result?.taskId && <> · <Link to={`/aufgaben/${p.result.taskId}`}>Zur Aufgabe</Link></>}
                {p.status === 'fehlgeschlagen' && p.result?.error && <div className="muted">{p.result.error}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div ref={endRef} />
      <div className="card sticky-actions">
        {error && <div className="alert error" role="alert">{error}</div>}
        <label className="field"><span className="sr-only">Nachricht an die Assistentin</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} style={{ minHeight: 56 }} placeholder="Schreiben oder Mikrofon antippen …"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        </label>
        <div className="wrap">
          <MicButton onText={(t) => { stopSpeaking(); send((text.trim() ? text.trim() + ' ' : '') + t); }} />
          <button className="btn primary" disabled={!text.trim() || busy} onClick={() => send()}>Senden</button>
        </div>
      </div>
    </>
  );
}

function VoiceSettings() {
  const [, setTick] = useState(0);
  useEffect(() => onVoicesReady(() => setTick((n) => n + 1)), []);
  if (!speechOutputSupported()) return null;
  const voices = germanVoices();
  const current = chosenVoice();
  return (
    <>
      <h2>Stimme</h2>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>Vorgelesen wird mit einer Stimme deines Geräts – der Text verlässt dabei das Gerät nicht. Am iPhone/Mac gibt es unter Einstellungen → Bedienungshilfen → Gesprochene Inhalte → Stimmen → Deutsch zusätzliche, natürlichere Stimmen (z. B. „Anna (Premium)“) zum kostenlosen Laden.</p>
        {voices.length === 0 ? <p className="empty">Keine deutsche Stimme gefunden.</p> : (
          <div className="wrap">
            <select value={current?.voiceURI ?? ''} onChange={(e) => { saveVoice(e.target.value); setTick((n) => n + 1); }} style={{ maxWidth: 320 }} aria-label="Stimme wählen">
              {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name}</option>)}
            </select>
            <button className="btn" onClick={() => speak('Hallo! Ich bin deine Assistentin. Was kann ich für dich tun?')}>Probehören</button>
          </div>
        )}
      </div>
    </>
  );
}
