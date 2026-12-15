import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import type { Sql } from './db.js';
import { HttpError } from './errors.js';
import { SESSION_COOKIE, userForToken, type SessionUser } from './auth.js';
import { config } from './config.js';
import { authRoutes } from './routes/auth.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { todoRoutes } from './routes/todos.js';
import { summaryRoutes } from './routes/summary.js';
import { calendarRoutes } from './routes/calendar.js';
import { mailRoutes } from './routes/mail.js';
import { caseRoutes } from './routes/cases.js';
import { taskRoutes } from './routes/tasks.js';
import { contactRoutes } from './routes/contacts.js';
import { inboxRoutes } from './routes/inbox.js';
import { todayRoutes } from './routes/today.js';
import { searchRoutes } from './routes/search.js';
import { speechRoutes } from './routes/speech.js';
import { documentRoutes } from './routes/documents.js';
import { exportRoutes } from './routes/export.js';
import { passkeyRoutes } from './routes/passkeys.js';
import { settingsRoutes } from './routes/settings.js';
import { planningRoutes } from './routes/planning.js';
import { pushRoutes } from './routes/push.js';
import { assistantRoutes } from './routes/assistant.js';
import type { AiProvider } from './ai/provider.js';
import { privacyRoutes } from './routes/privacy.js';
import type { PushSender } from './notify.js';

declare module 'fastify' {
  interface FastifyInstance {
    sql: Sql;
  }
  interface FastifyRequest {
    user: SessionUser;
  }
}

export interface AppOptions {
  sql: Sql;
  logger?: boolean;
  allowRegistration?: boolean;
  /** Für Tests: Ersatz für den echten Web-Push-Versand. */
  pushSender?: PushSender;
  /** Max. Anmelde-/Registrierungsversuche pro Minute und IP (Standard 10). */
  authRateLimit?: number;
  /** KI-Anbieter für die Assistentin; null/fehlend = Assistentin aus (App funktioniert ohne KI). */
  aiProvider?: AiProvider | null;
}

const PUBLIC_ROUTES = new Set(['/api/health', '/api/auth/login', '/api/auth/register', '/api/auth/passkey/options', '/api/auth/passkey/verify']);

/** Für das Protokoll: ohne Abfrageparameter (Suchbegriffe) und ohne den geheimen Kalender-Schlüssel. */
export const maskUrl = (url: string) => url.split('?')[0].replace(/^\/kalender\/[^/]+/, '/kalender/***');

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger
      ? {
          redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
          // Ohne Abfrageparameter protokollieren: Suchbegriffe sind persönliche Daten.
          serializers: { req: (r: FastifyRequest) => ({ method: r.method, url: maskUrl(r.url), remoteAddress: r.ip }) },
        }
      : false,
    bodyLimit: 1_000_000,
    trustProxy: config.isProduction,
  });
  app.decorate('sql', opts.sql);
  app.decorateRequest('user', null as unknown as SessionUser);

  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  // Schutz gegen Cross-Site-Anfragen: schreibende Anfragen aus fremden Ursprüngen ablehnen.
  app.addHook('onRequest', async (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (!origin) return; // Nicht-Browser-Clients senden keinen Origin; Cookie ist zusätzlich SameSite=Lax.
    const allowed = new Set([config.appOrigin, `${req.protocol}://${req.headers.host}`]);
    if (!allowed.has(origin)) throw new HttpError(403, 'bad_origin', 'Anfrage aus unbekanntem Ursprung abgelehnt');
  });

  // Sicherheitsrichtlinie für die Web-App (Dokumentvorschau setzt eigene, strengere Header)
  app.addHook('onSend', async (_req, reply, payload) => {
    if (!reply.getHeader('content-security-policy')) {
      reply.header('content-security-policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
        "media-src 'self' blob:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self'; object-src 'none'; " +
        "base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
    }
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    return payload;
  });

  // Authentifizierung für alle /api-Routen außer den öffentlichen.
  app.addHook('preHandler', async (req: FastifyRequest) => {
    const url = req.routeOptions.url ?? req.url;
    if (!url.startsWith('/api/') || PUBLIC_ROUTES.has(url)) return;
    const token = req.cookies[SESSION_COOKIE];
    const user = token ? await userForToken(opts.sql, token) : null;
    if (!user) throw new HttpError(401, 'unauthenticated', 'Bitte anmelden');
    req.user = user;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: 'validation', message: 'Ungültige Eingabe', details: err.issues });
    }
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    }
    const pgCode = (err as { code?: string }).code;
    if (pgCode === '23505') return reply.status(409).send({ error: 'duplicate', message: 'Eintrag existiert bereits' });
    if (pgCode === '23503' || pgCode === '22P02') {
      return reply.status(400).send({ error: 'invalid_reference', message: 'Ungültiger Bezug' });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: 'request', message: (err as Error).message });
    req.log.error(err);
    return reply.status(500).send({ error: 'internal', message: 'Interner Fehler' });
  });

  app.get('/api/health', async () => {
    await opts.sql`SELECT 1`;
    return { ok: true };
  });

  await app.register(authRoutes, { allowRegistration: opts.allowRegistration ?? true, rateLimit: opts.authRateLimit ?? 10 });
  await app.register(workspaceRoutes);
  await app.register(caseRoutes);
  await app.register(todoRoutes);
  await app.register(taskRoutes);
  await app.register(contactRoutes);
  await app.register(inboxRoutes);
  await app.register(todayRoutes);
  await app.register(searchRoutes);
  await app.register(speechRoutes);
  await app.register(documentRoutes);
  await app.register(exportRoutes);
  await app.register(settingsRoutes);
  await app.register(planningRoutes);
  await app.register(pushRoutes, { sender: opts.pushSender });
  await app.register(assistantRoutes, { provider: opts.aiProvider ?? null });
  await app.register(summaryRoutes, { provider: opts.aiProvider ?? null });
  await app.register(calendarRoutes);
  await app.register(mailRoutes);
  await app.register(privacyRoutes);
  await app.register(passkeyRoutes, { rateLimit: opts.authRateLimit ?? 10 });

  // In Produktion liefert der Server die gebaute Web-App aus.
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found', message: 'Unbekannte Route' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
