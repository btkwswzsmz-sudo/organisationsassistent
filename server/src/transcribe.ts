import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from './errors.js';

const run = promisify(execFile);

/**
 * Spracherkennung auf dem eigenen Server mit whisper.cpp (keine Weitergabe an Dritte).
 * Die Audiodatei existiert nur kurz in einem temporären Ordner und wird danach gelöscht.
 *
 * Schnell und kostenlos (Etappe 3 des Umbaus):
 *  - Das Modell bleibt in einem lokalen whisper-server geladen (nur 127.0.0.1), statt bei jeder Aufnahme neu
 *    geladen zu werden. Er startet beim Beginn einer Aufnahme vor („Aufwärmen“) und beendet sich nach
 *    WHISPER_IDLE_MINUTES (Standard 30) ohne Nutzung, damit der kleine Server Arbeitsspeicher zurückbekommt.
 *  - Schnelle Dekodierung (greedy statt Strahlsuche mit 5 Kandidaten), kaum Qualitätsverlust beim Diktat.
 *  - Fällt der whisper-server aus, wird wie bisher whisper-cli genutzt.
 *
 * Konfiguration über Umgebungsvariablen: WHISPER_MODEL (Pfad zum Modell, Pflicht),
 * WHISPER_CMD (Standard "whisper-cli"), WHISPER_SERVER_CMD (Standard "whisper-server", "off" = abschalten),
 * WHISPER_SERVER_PORT (Standard 8178), FFMPEG_CMD (Standard "ffmpeg"), WHISPER_LANG (Standard "de"),
 * WHISPER_THREADS (optional, Anzahl Prozessorkerne), WHISPER_IDLE_MINUTES.
 */
export function transcriptionAvailable() {
  return !!process.env.WHISPER_MODEL;
}

function threads(): string[] {
  const n = Number(process.env.WHISPER_THREADS);
  return Number.isInteger(n) && n > 0 ? ['-t', String(n)] : [];
}
const lang = () => process.env.WHISPER_LANG ?? 'de';

// ---------- dauerhaft geladenes Modell ----------
interface Resident { proc: ChildProcess; port: number; model: string; ready: Promise<boolean>; timer?: NodeJS.Timeout }
let resident: Resident | null = null;
let serverBroken = false; // nach einem Fehlstart nicht ständig neu versuchen (bis zum Neustart der App)

const serverCmd = () => process.env.WHISPER_SERVER_CMD ?? 'whisper-server';
const idleMs = () => Math.max(1, Number(process.env.WHISPER_IDLE_MINUTES ?? 30)) * 60_000;

function stopResident() {
  if (!resident) return;
  clearTimeout(resident.timer);
  resident.proc.kill('SIGTERM');
  resident = null;
}
process.once('exit', stopResident);

function touch(r: Resident) {
  clearTimeout(r.timer);
  r.timer = setTimeout(stopResident, idleMs());
  r.timer.unref();
}

async function waitHealthy(port: number, proc: ChildProcess, timeoutMs: number, failed: () => boolean): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (failed() || proc.exitCode !== null || proc.signalCode !== null) return false;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch { /* lädt noch */ }
    await new Promise((res) => setTimeout(res, 200));
  }
  return false;
}

/** Startet den lokalen whisper-server (falls nötig). Liefert ihn, sobald er bereit ist, sonst null. */
function ensureResident(): Resident | null {
  const model = process.env.WHISPER_MODEL;
  if (!model || serverBroken || serverCmd() === 'off') return null;
  if (resident && resident.model === model && resident.proc.exitCode === null) {
    touch(resident);
    return resident;
  }
  stopResident();
  const port = Number(process.env.WHISPER_SERVER_PORT ?? 8178);
  const proc = spawn(serverCmd(), [
    '-m', model, '-l', lang(), ...threads(), '--host', '127.0.0.1', '--port', String(port), '-nt', '-bs', '1', '-bo', '1',
  ], { stdio: 'ignore' });
  const r: Resident = { proc, port, model, ready: Promise.resolve(false) };
  let spawnFailed = false;
  r.ready = new Promise<boolean>((resolve) => {
    proc.once('error', () => { spawnFailed = true; resolve(false); }); // z. B. Programm nicht installiert
    waitHealthy(port, proc, 120_000, () => spawnFailed).then(resolve);
  }).then((ok) => {
    if (!ok) {
      serverBroken = true;
      if (resident === r) stopResident();
    }
    return ok;
  });
  proc.once('exit', () => { if (resident === r) resident = null; });
  resident = r;
  touch(r);
  return r;
}

/** Beim Start einer Aufnahme: Modell schon laden, während gesprochen wird. */
export function warmUp(): void {
  if (transcriptionAvailable()) ensureResident();
}

async function viaServer(wav: Buffer): Promise<string | null> {
  const r = ensureResident();
  if (!r || !(await r.ready)) return null;
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav');
  form.append('response_format', 'text');
  form.append('temperature', '0');
  try {
    const res = await fetch(`http://127.0.0.1:${r.port}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(300_000) });
    if (!res.ok) return null;
    touch(r);
    return (await res.text()).replace(/\s+/g, ' ').trim();
  } catch {
    return null;
  }
}

async function viaCli(model: string, wav: string): Promise<string> {
  const { stdout } = await run(
    process.env.WHISPER_CMD ?? 'whisper-cli',
    ['-m', model, '-l', lang(), '-nt', '-np', '-bs', '1', ...threads(), '-f', wav],
    { timeout: 300_000, maxBuffer: 10_000_000 },
  );
  return stdout.replace(/\s+/g, ' ').trim();
}

export async function transcribe(audio: Buffer): Promise<string> {
  const model = process.env.WHISPER_MODEL;
  if (!model) {
    throw new HttpError(503, 'stt_unavailable', 'Spracherkennung ist auf diesem Server noch nicht eingerichtet');
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'orga-stt-'));
  try {
    const input = path.join(dir, 'input');
    const wav = path.join(dir, 'audio.wav');
    await writeFile(input, audio, { mode: 0o600 });
    await run(process.env.FFMPEG_CMD ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { timeout: 60_000 });
    const fast = await viaServer(await readFile(wav));
    return fast ?? (await viaCli(model, wav));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'stt_failed', 'Die Aufnahme konnte nicht in Text umgewandelt werden');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Nur für Tests: Zustand zurücksetzen. */
export function resetTranscriber() {
  stopResident();
  serverBroken = false;
}
