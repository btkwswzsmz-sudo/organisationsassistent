import { createReadStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';

/**
 * Dateiablage (austauschbar). Lokal: Verzeichnis außerhalb des Webroots mit zufälligen Dateinamen.
 * Für den Serverbetrieb ist ein EU-Objektspeicher mit Verschlüsselung vorgesehen (gleiches Interface).
 */
export interface FileStore {
  put(data: Buffer): Promise<string>;
  read(key: string): NodeJS.ReadableStream;
  remove(key: string): Promise<void>;
}

const safeKey = (key: string) => {
  if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error('ungültiger Speicherschlüssel');
  return key;
};

export const localStore: FileStore = {
  async put(data) {
    const key = randomUUID();
    const dir = path.join(config.storageDir, key.slice(0, 2));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(dir, key), data, { mode: 0o600, flag: 'wx' });
    return key;
  },
  read(key) {
    safeKey(key);
    return createReadStream(path.join(config.storageDir, key.slice(0, 2), key));
  },
  async remove(key) {
    safeKey(key);
    await rm(path.join(config.storageDir, key.slice(0, 2), key), { force: true });
  },
};
