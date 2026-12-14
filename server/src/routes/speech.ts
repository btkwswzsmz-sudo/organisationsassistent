import type { FastifyInstance } from 'fastify';
import { HttpError } from '../errors.js';
import { transcribe, transcriptionAvailable } from '../transcribe.js';

export async function speechRoutes(app: FastifyInstance) {
  // Audio wird als Rohdaten (audio/webm, audio/mp4, …) gesendet, max. 25 MB (ca. 20–30 Minuten).
  app.addContentTypeParser(/^audio\/|^application\/octet-stream/, { parseAs: 'buffer', bodyLimit: 25_000_000 },
    (_req, body, done) => done(null, body));

  app.get('/api/speech/status', async () => ({ available: transcriptionAvailable() }));

  app.post('/api/speech/transcribe', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, 'no_audio', 'Keine Aufnahme erhalten');
    const text = await transcribe(body);
    return { text };
  });
}
