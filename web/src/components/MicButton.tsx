import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { IconMic, IconStop } from '../icons';

/**
 * Spracheingabe: Aufnahme im Browser, Umwandlung in Text auf dem eigenen Server (Whisper).
 * Das Mikrofon ist nur während der sichtbaren Aufnahme aktiv; die Aufnahme wird serverseitig
 * nach der Umwandlung gelöscht. Der Text landet bearbeitbar im Eingabefeld.
 */
export function MicButton({ onText }: { onText: (text: string) => void }) {
  const status = useQuery({ queryKey: ['speech-status'], queryFn: () => api<{ available: boolean }>('/api/speech/status'), staleTime: 300_000 });
  const [state, setState] = useState<'idle' | 'recording' | 'working'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    window.clearInterval(timer.current);
    rec.current?.stream.getTracks().forEach((t) => t.stop());
  }, []);

  if (!status.data?.available || typeof MediaRecorder === 'undefined') return null;

  const start = async () => {
    setError(null);
    // Modell auf dem Server schon laden, während gesprochen wird (Ergebnis kommt dann schneller)
    fetch('/api/speech/warmup', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const r = new MediaRecorder(stream);
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); // Mikrofon sofort freigeben
        window.clearInterval(timer.current);
        setState('working');
        try {
          const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
          const res = await fetch('/api/speech/transcribe', {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type.split(';')[0] }, body: blob,
          });
          const data = await res.json();
          if (!res.ok) throw new ApiError(res.status, data.error, data.message);
          if (data.text) onText(data.text);
          else setError('Es wurde nichts erkannt.');
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Umwandlung fehlgeschlagen');
        } finally {
          setState('idle');
        }
      };
      rec.current = r;
      r.start();
      setSeconds(0);
      timer.current = window.setInterval(() => setSeconds((s) => s + 1), 1000);
      setState('recording');
    } catch {
      setError('Kein Zugriff auf das Mikrofon. Bitte in den Browser-Einstellungen erlauben.');
    }
  };
  const stop = () => rec.current?.state === 'recording' && rec.current.stop();

  return (
    <div className="wrap" style={{ marginBottom: 8 }}>
      {state === 'recording' ? (
        <button type="button" className="btn danger" onClick={stop} aria-live="polite">
          <IconStop size={18} /> Aufnahme beenden ({seconds} s)
        </button>
      ) : (
        <button type="button" className="btn" onClick={start} disabled={state === 'working'}>
          <IconMic size={18} /> {state === 'working' ? 'Wird umgewandelt …' : 'Sprechen'}
        </button>
      )}
      {state === 'recording' && <span className="badge deadline" role="status">● Mikrofon aktiv</span>}
      {error && <span className="muted" role="alert">{error}</span>}
    </div>
  );
}
