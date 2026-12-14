import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from './errors.js';

const run = promisify(execFile);

/**
 * Spracherkennung auf dem eigenen Server mit whisper.cpp (keine Weitergabe an Dritte).
 * Die Audiodatei existiert nur kurz in einem temporären Ordner und wird danach gelöscht.
 * Konfiguration über Umgebungsvariablen: WHISPER_MODEL (Pfad zum Modell, Pflicht),
 * WHISPER_CMD (Standard "whisper-cli"), FFMPEG_CMD (Standard "ffmpeg"), WHISPER_LANG (Standard "de"),
 * WHISPER_THREADS (optional, Anzahl Prozessorkerne).
 */
export function transcriptionAvailable() {
  return !!process.env.WHISPER_MODEL;
}

function threads(): string[] {
  const n = Number(process.env.WHISPER_THREADS);
  return Number.isInteger(n) && n > 0 ? ['-t', String(n)] : [];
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
    const { stdout } = await run(
      process.env.WHISPER_CMD ?? 'whisper-cli',
      ['-m', model, '-l', process.env.WHISPER_LANG ?? 'de', '-nt', '-np', ...threads(), '-f', wav],
      { timeout: 300_000, maxBuffer: 10_000_000 },
    );
    return stdout.replace(/\s+/g, ' ').trim();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'stt_failed', 'Die Aufnahme konnte nicht in Text umgewandelt werden');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
