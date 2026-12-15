import { ApiError } from './api';
import { chosenVoice, speechOutputSupported } from './voice';

/**
 * Bausteine für den freihändigen Gesprächsmodus:
 * - Zuhören mit automatischer Erkennung von Sprechbeginn und -ende (Lautstärke, läuft nur im Gerät)
 * - Umwandlung in Text auf dem eigenen Server
 * - Antwort der Assistentin Stück für Stück empfangen und Satz für Satz vorlesen
 */

export async function transcribe(blob: Blob): Promise<string> {
  const res = await fetch('/api/speech/transcribe', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type.split(';')[0] || 'audio/webm' }, body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Umwandlung fehlgeschlagen');
  return (data.text ?? '').trim();
}

export const warmUpSpeech = () =>
  fetch('/api/speech/warmup', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});

export interface ListenOptions {
  ctx: AudioContext;
  signal: AbortSignal;
  onLevel?: (level: number, speaking: boolean) => void;
  /** Stille nach dem Sprechen, bis die Aufnahme endet (ms). */
  silenceMs?: number;
  /** So lange wird auf den Sprechbeginn gewartet (ms). */
  waitMs?: number;
  maxMs?: number;
}

/**
 * Hört zu, bis gesprochen und danach eine kurze Pause gemacht wurde. Liefert die Aufnahme oder null,
 * wenn niemand gesprochen hat. Das Mikrofon ist nur während des Zuhörens an.
 */
export async function listenOnce(o: ListenOptions): Promise<Blob | null> {
  const silenceMs = o.silenceMs ?? 1100;
  const waitMs = o.waitMs ?? 30_000;
  const maxMs = o.maxMs ?? 60_000;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const src = o.ctx.createMediaStreamSource(stream);
  const an = o.ctx.createAnalyser();
  an.fftSize = 1024;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.start(250);

  return new Promise<Blob | null>((resolve, reject) => {
    const started = performance.now();
    let floor = 0.01, calib = 0, calibN = 0;
    let speechAt = 0, loudMs = 0, lastLoud = 0, spoke = false;
    let finished = false;
    const finish = (keep: boolean) => {
      if (finished) return;
      finished = true;
      window.clearInterval(timer);
      o.signal.removeEventListener('abort', onAbort);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        src.disconnect();
        resolve(keep && spoke ? new Blob(chunks, { type: rec.mimeType || 'audio/webm' }) : null);
      };
      if (rec.state !== 'inactive') rec.stop(); else rec.onstop?.(new Event('stop'));
    };
    const onAbort = () => finish(false);
    o.signal.addEventListener('abort', onAbort);
    const step = 50;
    const timer = window.setInterval(() => {
      try {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        const now = performance.now();
        const t = now - started;
        if (t < 350) { calib += rms; calibN++; floor = Math.max(0.004, calib / calibN); return; } // Grundrauschen messen
        const threshold = Math.max(floor * 2.5, 0.015);
        const loud = rms > threshold;
        if (loud) { loudMs += step; lastLoud = now; if (!speechAt && loudMs >= 150) { speechAt = now; spoke = true; } }
        else if (!speechAt) loudMs = Math.max(0, loudMs - step);
        else if (!spoke) loudMs = 0;
        o.onLevel?.(Math.min(1, rms / (threshold * 3)), !!speechAt);
        if (speechAt && now - lastLoud > silenceMs) finish(true);
        else if (!speechAt && t > waitMs) finish(false);
        else if (t > maxMs) finish(true);
      } catch (e) {
        finish(false);
        reject(e);
      }
    }, step);
  });
}

/** Antwort der Assistentin als Datenstrom (Server-Sent Events) empfangen. */
export async function streamMessage(conversationId: string, text: string, voice: boolean, onDelta: (d: string) => void, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(`/api/assistant/conversations/${conversationId}/messages/stream`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice }), signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'offline', 'Keine Verbindung zum Server.');
  }
  if (!res.ok || !res.body) {
    const d = await res.json().catch(() => ({}));
    throw new ApiError(res.status, d.error ?? 'error', d.message ?? 'Die Assistentin ist gerade nicht erreichbar.');
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let final: { text: string; proposals: unknown[] } | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).replace(/^data: /, '');
      buf = buf.slice(i + 2);
      if (!line.trim()) continue;
      const ev = JSON.parse(line);
      if (ev.t === 'delta') onDelta(ev.text);
      else if (ev.t === 'done') final = { text: ev.text, proposals: ev.proposals ?? [] };
      else if (ev.t === 'error') throw new ApiError(502, ev.error, ev.message);
    }
  }
  if (!final) throw new ApiError(502, 'incomplete', 'Die Antwort wurde unterbrochen.');
  return final;
}

const clean = (t: string) => t.replace(/[*_#`>]+/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1').replace(/^\s*[-•]\s+/gm, '');

/**
 * Liest Text Satz für Satz vor, sobald ein Satz vollständig ist. done() meldet, wenn alles gesprochen wurde.
 */
export class SentenceSpeaker {
  private buf = '';
  private queued = 0;
  private closed = false;
  private resolveIdle: (() => void) | null = null;
  private cancelled = false;
  private idle = new Promise<void>((r) => { this.resolveIdle = r; });

  constructor(private enabled = speechOutputSupported()) {}

  push(delta: string) {
    if (this.cancelled) return;
    this.buf += delta;
    // Satzende: . ! ? : oder Zeilenumbruch, gefolgt von Leerraum; Mindestlänge, damit „z. B.“ nicht trennt
    const re = /[.!?…:](?=\s)|\n/g;
    let m: RegExpExecArray | null;
    let cut = -1;
    while ((m = re.exec(this.buf))) {
      if (m.index + 1 >= 24 || this.buf[m.index] === '\n') { cut = m.index + 1; }
    }
    if (cut > 0) {
      const sentence = this.buf.slice(0, cut);
      this.buf = this.buf.slice(cut);
      this.say(sentence);
    }
  }

  /** Rest vorlesen; liefert ein Promise, das endet, wenn alles gesprochen ist. */
  finish() {
    if (this.buf.trim()) this.say(this.buf);
    this.buf = '';
    this.closed = true;
    this.check();
    // Sicherheitsnetz: manche Browser melden das Ende nach „Abbrechen“ nicht
    if (this.resolveIdle && speechOutputSupported()) {
      let silent = 0;
      const w = window.setInterval(() => {
        if (!this.resolveIdle) { window.clearInterval(w); return; }
        silent = window.speechSynthesis.speaking || window.speechSynthesis.pending ? 0 : silent + 1;
        if (silent >= 4) { this.queued = 0; this.check(); window.clearInterval(w); }
      }, 250);
    }
    return this.idle;
  }

  cancel() {
    this.cancelled = true;
    this.closed = true;
    if (speechOutputSupported()) window.speechSynthesis.cancel();
    this.queued = 0;
    this.check();
  }

  private say(text: string) {
    const t = clean(text).trim();
    if (!t || !this.enabled) return;
    const u = new SpeechSynthesisUtterance(t);
    const v = chosenVoice();
    if (v) u.voice = v;
    u.lang = v?.lang ?? 'de-DE';
    u.rate = 1.05;
    this.queued++;
    const end = () => { this.queued = Math.max(0, this.queued - 1); this.check(); };
    u.onend = end;
    u.onerror = end;
    window.speechSynthesis.speak(u);
  }

  private check() {
    if (this.closed && this.queued === 0 && this.resolveIdle) {
      this.resolveIdle();
      this.resolveIdle = null;
    }
  }
}

/** iOS gibt die Sprachausgabe erst nach einer Berührung frei: einmal beim Start „leer“ sprechen. */
export function unlockSpeech() {
  if (!speechOutputSupported()) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  window.speechSynthesis.speak(u);
}

/** Sätze, mit denen das Gespräch beendet wird (werden nicht an die Assistentin geschickt). */
export const isEndPhrase = (t: string) =>
  /^(ok(ay)?,?\s*)?(danke(schön)?,?\s*)?(das war'?s|das wär'?s|ende|stopp?|tschüss|beenden|gespräch beenden|danke(schön)?)[.!]*$/i.test(t.trim());
