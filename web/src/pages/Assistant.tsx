import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../context';
import { MicButton } from '../components/MicButton';
import { useInvalidate } from '../components/TaskItem';
import { formatFull } from '../format';
import { chosenVoice, germanVoices, onVoicesReady, saveVoice, speak, speechOutputSupported, stopSpeaking } from '../voice';
import { isEndPhrase, listenOnce, SentenceSpeaker, streamMessage, transcribe, unlockSpeech, warmUpSpeech } from '../conversation';
import { IconMic } from '../icons';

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
          <p>Hier sprichst oder schreibst du mit deiner Assistentin. Sie kennt deine Aufgaben, Wiedervorlagen und Fristen, geht mit dir die nächsten Tage durch, macht Vorschläge und ändert erst etwas, wenn du es freigibst.</p>
          <p className="muted">Sie wird aktiv, sobald der KI-Anbieter mit Verarbeitung in der EU eingerichtet ist. Bis dahin funktioniert alles andere wie gewohnt.</p>
        </div>
      ) : (
        <>
          <p className="muted">Sie liest deine Daten nur, um zu helfen, und schlägt Änderungen vor – du entscheidest. Antwort per {status.data.provider}.</p>
          <ReviewStarter />
          <h2>Freies Gespräch</h2>
          <button className="btn" onClick={start}>Neues Gespräch</button>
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
  // Nach dem Start einer Durchsprache die erste Antwort gleich vorlesen
  const location = useLocation();
  useEffect(() => {
    const first = (location.state as { speak?: string } | null)?.speak;
    if (first && speakOn) speak(first);
  }, []);

  const [live, setLive] = useState('');
  const [talk, setTalk] = useState(false);
  /** Nachricht senden; die Antwort erscheint Stück für Stück und wird Satz für Satz vorgelesen. */
  const send = async (raw?: string, voice = false) => {
    const msg = (raw ?? text).trim();
    if (!msg || busy) return false;
    setBusy(true);
    setError(null);
    setPending(msg);
    setLive('');
    stopSpeaking();
    const speaker = new SentenceSpeaker(speakOn || voice);
    try {
      await streamMessage(id!, msg, voice, (d) => { setLive((x) => x + d); speaker.push(d); });
      if (!raw) setText('');
      await q.refetch();
      setLive('');
      setPending(null);
      setBusy(false);
      await speaker.finish();
      return true;
    } catch (e) {
      speaker.cancel();
      setError(e instanceof Error ? e.message : 'Fehler');
      setBusy(false);
      setPending(null);
      setLive('');
      return false;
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
        {busy && (live
          ? <li className="bubble assistant"><div style={{ whiteSpace: 'pre-wrap' }}>{live}</div></li>
          : <li className="bubble assistant muted">Denkt nach …</li>)}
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
      {talk ? (
        <VoiceMode onEnd={() => setTalk(false)} send={(t) => send(t, true)} error={error} />
      ) : (
      <div className="card sticky-actions">
        {error && <div className="alert error" role="alert">{error}</div>}
        <label className="field"><span className="sr-only">Nachricht an die Assistentin</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} style={{ minHeight: 56 }} placeholder="Schreiben oder Mikrofon antippen …"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        </label>
        <div className="wrap">
          <MicButton onText={(t) => { stopSpeaking(); send((text.trim() ? text.trim() + ' ' : '') + t); }} />
          <button className="btn primary" disabled={!text.trim() || busy} onClick={() => send()}>Senden</button>
          {typeof MediaRecorder !== 'undefined' && (
            <button className="btn talk-start" disabled={busy} onClick={() => { unlockSpeech(); setTalk(true); }}>
              <IconMic size={18} /> Gespräch (freihändig)
            </button>
          )}
        </div>
      </div>
      )}
    </>
  );
}

type Phase = 'hoert' | 'erkennt' | 'denkt' | 'spricht' | 'pause';
const phaseLabel: Record<Phase, string> = {
  hoert: 'Ich höre zu …', erkennt: 'Verstehe …', denkt: 'Denke nach …', spricht: 'Spreche … (zum Unterbrechen tippen)', pause: 'Pausiert',
};

/**
 * Freihändiger Gesprächsmodus: hört zu, erkennt selbst das Ende des Satzes, schickt ihn ab,
 * liest die Antwort vor und hört danach wieder zu. Beenden per Knopf oder „Danke, das war's“.
 */
function VoiceMode({ onEnd, send, error }: { onEnd: () => void; send: (t: string) => Promise<boolean>; error: string | null }) {
  const [phase, setPhase] = useState<Phase>('hoert');
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const running = useRef(true);
  const ctx = useRef<AudioContext | null>(null);
  const phaseRef = useRef<Phase>('hoert');
  const set = (p: Phase) => { phaseRef.current = p; setPhase(p); };

  useEffect(() => {
    running.current = true;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx.current = new AC();
    ctx.current.resume().catch(() => {});
    loop();
    return () => {
      running.current = false;
      abort.current?.abort();
      stopSpeaking();
      ctx.current?.close().catch(() => {});
    };
  }, []);

  const loop = async () => {
    let quiet = 0;
    while (running.current) {
      set('hoert');
      setNote(null);
      warmUpSpeech();
      abort.current = new AbortController();
      let blob: Blob | null;
      try {
        blob = await listenOnce({ ctx: ctx.current!, signal: abort.current.signal, onLevel: (l) => setLevel(l) });
      } catch {
        setNote('Kein Zugriff auf das Mikrofon. Bitte in den Einstellungen erlauben.');
        set('pause');
        return;
      }
      setLevel(0);
      if (!running.current) return;
      if (!blob) {
        if (++quiet >= 2) { setNote('Ich habe eine Weile nichts gehört und pausiere.'); set('pause'); return; }
        continue;
      }
      quiet = 0;
      set('erkennt');
      let t = '';
      try { t = await transcribe(blob); } catch (e) { setNote(e instanceof Error ? e.message : 'Nicht verstanden'); continue; }
      if (!running.current) return;
      if (!t) { setNote('Nicht verstanden, bitte noch einmal.'); continue; }
      setHeard(t);
      if (isEndPhrase(t)) { onEnd(); return; }
      set('denkt');
      const speaking = send(t);
      // Sobald der erste Satz vorgelesen wird, zeigt die Anzeige „Spreche“
      const watch = window.setInterval(() => { if (window.speechSynthesis?.speaking && phaseRef.current === 'denkt') set('spricht'); }, 150);
      const ok = await speaking;
      window.clearInterval(watch);
      if (!ok) { set('pause'); return; }
    }
  };

  const interrupt = () => {
    if (phaseRef.current === 'spricht' || phaseRef.current === 'denkt') stopSpeaking();
  };
  const resume = () => { unlockSpeech(); running.current = true; loop(); };

  return (
    <div className={`card sticky-actions voice-mode phase-${phase}`} onClick={interrupt}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="voice-row">
        <div className="voice-orb" style={{ transform: `scale(${1 + level * 0.2})` }} aria-hidden="true"><IconMic size={26} /></div>
        <div className="grow">
          <strong role="status" aria-live="polite">{phaseLabel[phase]}</strong>
          {heard && <div className="muted voice-heard">Du: „{heard}“</div>}
          {note && <div className="muted">{note}</div>}
        </div>
      </div>
      <div className="wrap" style={{ marginTop: 8 }}>
        {phase === 'pause' && <button className="btn primary" onClick={(e) => { e.stopPropagation(); resume(); }}>Weiter zuhören</button>}
        <button className="btn danger" onClick={(e) => { e.stopPropagation(); running.current = false; abort.current?.abort(); stopSpeaking(); onEnd(); }}>Gespräch beenden</button>
      </div>
      <p className="muted small-note" style={{ margin: '6px 0 0' }}>Sprich einfach los. Ich antworte nach einer kurzen Pause. Zum Beenden „Danke, das war's“ sagen.</p>
    </div>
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

interface Topic { id: string; title: string; followUpAt: string | null; followUpKind: string | null; followUpNote: string; nextDeadlineAt: string | null; reason: 'ueberfaellig' | 'wiedervorlage' | 'frist' | 'ohne' }
const reasonLabel = { ueberfaellig: 'überfällig', wiedervorlage: 'Wiedervorlage', frist: 'Frist', ohne: 'ohne Wiedervorlage' } as const;

/** Durchsprache: Zeitraum wählen (3/7/10/14 Tage), Themen ankreuzen, dann führt die Assistentin durch – per Sprache. */
function ReviewStarter() {
  const [days, setDays] = useState(7);
  const topics = useQuery({ queryKey: ['review-topics', days], queryFn: () => api<Topic[]>(`/api/assistant/review-topics?days=${days}`) });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (topics.data) setPicked(new Set(topics.data.filter((t) => t.reason !== 'ohne').map((t) => t.id)));
  }, [topics.data]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ conversationId: string; text: string }>('/api/assistant/review', { body: { days, caseIds: [...picked] } });
      navigate(`/assistent/${r.conversationId}`, { state: { speak: r.text } });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Fehler');
      setBusy(false);
    }
  };
  const list = topics.data ?? [];
  return (
    <section className="card" aria-label="Durchsprache">
      <h2 style={{ marginTop: 0 }}>Die nächsten Tage durchsprechen</h2>
      <p className="muted">Wähle den Zeitraum und die Themen. Die Assistentin geht sie nacheinander mit dir durch, du antwortest per Sprache oder Text. Einträge und Wiedervorlagen schlägt sie vor, du gibst frei.</p>
      <div className="tabs" role="group" aria-label="Zeitraum">
        {[3, 7, 10, 14].map((d) => <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>{d} Tage</button>)}
      </div>
      {topics.isLoading && <p className="muted">Lädt …</p>}
      {list.length === 0 && !topics.isLoading && <p className="empty">In diesem Zeitraum steht nichts an.</p>}
      <ul className="list">
        {list.map((t) => (
          <li key={t.id}>
            <label className="checkline topic-line">
              <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
              <span className="grow">{t.title}
                <span className="meta"> {t.followUpAt && <span className={t.reason === 'ueberfaellig' ? 'overdue' : ''}>{formatFull(t.followUpAt)}</span>}
                  {t.nextDeadlineAt && <span className="badge deadline">Frist {formatFull(t.nextDeadlineAt)}</span>}
                  {t.reason === 'ohne' && <span className="badge">{reasonLabel.ohne}</span>}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="wrap" style={{ marginTop: 8 }}>
        <button className="btn primary" disabled={!picked.size || busy} onClick={start}>
          {busy ? 'Assistentin bereitet vor …' : `Durchsprache starten (${picked.size} ${picked.size === 1 ? 'Thema' : 'Themen'})`}
        </button>
        {list.length > 0 && <button className="btn small" onClick={() => setPicked(picked.size === list.length ? new Set() : new Set(list.map((t) => t.id)))}>
          {picked.size === list.length ? 'Keins' : 'Alle'} auswählen</button>}
      </div>
    </section>
  );
}
