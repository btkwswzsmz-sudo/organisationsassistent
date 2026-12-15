#!/usr/bin/env node
// Testattrappe für whisper-server: lauscht auf --port, antwortet auf /health und /inference.
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
const log = process.env.FAKE_WHISPER_LOG;
if (log) appendFileSync(log, 'start ' + args.join(' ') + '\n');
let loaded = false;
setTimeout(() => { loaded = true; }, 300); // Modell lädt kurz
createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(loaded ? 200 : 503); res.end(); return; }
  if (req.url === '/inference' && req.method === 'POST') {
    let size = 0;
    req.on('data', (c) => { size += c.length; });
    req.on('end', () => {
      if (log) appendFileSync(log, 'inference ' + size + '\n');
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(' Termin beim Steuerberater\n vereinbaren \n');
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(port, '127.0.0.1');
