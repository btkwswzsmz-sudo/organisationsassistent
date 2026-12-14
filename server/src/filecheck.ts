import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileTypeFromBuffer } from 'file-type';
import { HttpError } from './errors.js';

const run = promisify(execFile);

/** Erlaubte Dateitypen, erkannt am Dateiinhalt (nicht an der Endung). */
const ALLOWED = new Set([
  'application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text', 'application/x-cfb', // .doc/.xls (altes Office-Format)
  'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/ogg', 'video/mp4', 'video/webm',
]);
const TEXT_EXT = new Set(['.txt', '.md', '.csv']);

export async function detectType(data: Buffer, filename: string): Promise<string> {
  const ft = await fileTypeFromBuffer(data);
  if (ft && ALLOWED.has(ft.mime)) return ft.mime === 'application/x-cfb' ? 'application/msword' : ft.mime;
  const ext = path.extname(filename).toLowerCase();
  if (!ft && TEXT_EXT.has(ext)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(data);
      return ext === '.csv' ? 'text/csv' : 'text/plain';
    } catch { /* kein gültiger Text */ }
  }
  throw new HttpError(415, 'unsupported_type', `Dateityp von „${filename}“ wird nicht unterstützt`);
}

/**
 * Virenprüfung mit ClamAV, falls eingerichtet (CLAMSCAN_CMD, z. B. clamdscan oder clamscan).
 * Ohne Einrichtung wird die Datei als „nicht geprüft“ markiert und in der Oberfläche so angezeigt.
 */
export async function scan(data: Buffer): Promise<'sauber' | 'nicht_geprueft' | 'infiziert'> {
  const cmd = process.env.CLAMSCAN_CMD;
  if (!cmd) return 'nicht_geprueft';
  const dir = await mkdtemp(path.join(tmpdir(), 'orga-scan-'));
  const file = path.join(dir, 'upload');
  try {
    await writeFile(file, data, { mode: 0o600 });
    await run(cmd, ['--no-summary', file], { timeout: 120_000 });
    return 'sauber';
  } catch (e) {
    return (e as { code?: number }).code === 1 ? 'infiziert' : 'nicht_geprueft';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Text für die Volltextsuche (PDF, Word, Text). Fehler werden ignoriert, die Datei bleibt nutzbar. */
export async function extractText(data: Buffer, mime: string): Promise<string> {
  try {
    if (mime === 'application/pdf') {
      const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { text } = await pdfText(pdf, { mergePages: true });
      return String(text).slice(0, 500_000);
    }
    if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const mammoth = await import('mammoth');
      const { value } = await mammoth.extractRawText({ buffer: data });
      return value.slice(0, 500_000);
    }
    if (mime.startsWith('text/')) return data.toString('utf8').slice(0, 500_000);
  } catch { /* Text nicht extrahierbar */ }
  return '';
}
