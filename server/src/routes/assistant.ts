import type Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Sql } from '../db.js';
import { HttpError } from '../errors.js';
import { executeProposal, runTurn } from '../ai/assistant.js';
import type { AiProvider } from '../ai/provider.js';
import { idParams } from './util.js';

/** Tägliche Obergrenze (Eingabe+Ausgabe-Tokens) je Person – Schutz vor unerwarteten Kosten. */
const DAILY_LIMIT = Number(process.env.AI_DAILY_TOKEN_LIMIT ?? 400_000);

async function loadConversation(sql: Sql, id: string, userId: string) {
  const [c] = await sql<{ id: string; title: string }[]>`
    SELECT id, title FROM assistant_conversations WHERE id = ${id} AND user_id = ${userId}`;
  if (!c) throw new HttpError(404, 'not_found', 'Gespräch nicht gefunden');
  return c;
}

export async function assistantRoutes(app: FastifyInstance, opts: { provider: AiProvider | null }) {
  const { sql } = app;
  const provider = opts.provider;

  app.get('/api/assistant/status', async (req) => {
    const [u] = await sql<{ tokens: number }[]>`
      SELECT coalesce(sum(input_tokens + output_tokens), 0)::bigint AS tokens FROM ai_usage WHERE user_id = ${req.user.id} AND day = current_date`;
    return {
      enabled: !!provider,
      provider: provider?.name ?? null,
      tokensToday: Number(u?.tokens ?? 0),
      dailyLimit: DAILY_LIMIT,
    };
  });

  app.get('/api/assistant/conversations', async (req) => sql`
    SELECT id, title, created_at, updated_at FROM assistant_conversations
    WHERE user_id = ${req.user.id} ORDER BY updated_at DESC LIMIT 50`);

  app.post('/api/assistant/conversations', async (req, reply) => {
    const [c] = await sql`INSERT INTO assistant_conversations (user_id) VALUES (${req.user.id}) RETURNING id, title, created_at, updated_at`;
    return reply.status(201).send(c);
  });

  app.get('/api/assistant/conversations/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const c = await loadConversation(sql, id, req.user.id);
    const messages = await sql`
      SELECT id, role, display_text, created_at FROM assistant_messages
      WHERE conversation_id = ${id} AND display_text <> '' ORDER BY created_at, id`;
    const proposals = await sql`
      SELECT id, kind, summary, reason, status, result, created_at, decided_at, payload
      FROM assistant_proposals WHERE conversation_id = ${id} ORDER BY created_at`;
    return { ...c, messages, proposals };
  });

  app.post('/api/assistant/conversations/:id/delete', async (req) => {
    const { id } = idParams.parse(req.params);
    await loadConversation(sql, id, req.user.id);
    await sql`DELETE FROM assistant_conversations WHERE id = ${id}`;
    return { ok: true };
  });

  app.post('/api/assistant/conversations/:id/messages', async (req) => {
    if (!provider) throw new HttpError(503, 'ai_disabled', 'Die Assistentin ist noch nicht eingerichtet. Die App funktioniert ohne sie normal weiter.');
    const { id } = idParams.parse(req.params);
    const body = z.object({ text: z.string().trim().min(1).max(8000) }).parse(req.body);
    const conv = await loadConversation(sql, id, req.user.id);
    const [u] = await sql<{ tokens: number }[]>`
      SELECT coalesce(sum(input_tokens + output_tokens), 0)::bigint AS tokens FROM ai_usage WHERE user_id = ${req.user.id} AND day = current_date`;
    if (Number(u?.tokens ?? 0) >= DAILY_LIMIT) {
      throw new HttpError(429, 'ai_limit', 'Die Tagesgrenze für die Assistentin ist erreicht (Kostenschutz). Morgen geht es weiter.');
    }

    const rows = await sql<{ role: 'user' | 'assistant'; content: Anthropic.MessageParam['content'] }[]>`
      SELECT role, content FROM assistant_messages WHERE conversation_id = ${id} ORDER BY created_at, id`;
    const userMsg: Anthropic.MessageParam = { role: 'user', content: [{ type: 'text', text: body.text }] };
    const history: Anthropic.MessageParam[] = [...rows.map((r) => ({ role: r.role, content: r.content })), userMsg];

    let result;
    try {
      result = await runTurn(app, req, provider, id, history);
    } catch (err) {
      req.log.error({ err: err instanceof Error ? err.message : String(err) }, 'Assistentin: Anfrage fehlgeschlagen');
      throw new HttpError(502, 'ai_failed', 'Die Assistentin ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.');
    }

    // Verlauf erst nach Erfolg speichern (Benutzernachricht + alle Schritte), damit er nie halb ist.
    await sql.begin(async (tx) => {
      await tx`INSERT INTO assistant_messages (conversation_id, role, content, display_text)
               VALUES (${id}, 'user', ${tx.json(userMsg.content as never)}, ${body.text})`;
      for (let i = 0; i < result.created.length; i++) {
        const m = result.created[i];
        const isLast = i === result.created.length - 1;
        await tx`INSERT INTO assistant_messages (conversation_id, role, content, display_text, created_at)
                 VALUES (${id}, ${m.role}, ${tx.json(m.content as never)}, ${isLast ? result.text : ''},
                         clock_timestamp())`;
      }
      const title = conv.title === 'Gespräch' ? body.text.slice(0, 60) : conv.title;
      await tx`UPDATE assistant_conversations SET updated_at = now(), title = ${title} WHERE id = ${id}`;
    });
    const proposals = result.proposals.length
      ? await sql`SELECT id, kind, summary, reason, status, result, created_at, decided_at, payload
                  FROM assistant_proposals WHERE id = ANY(${result.proposals}::uuid[]) ORDER BY created_at`
      : [];
    return { text: result.text, proposals };
  });

  app.post('/api/assistant/proposals/:id/approve', async (req) => {
    const { id } = idParams.parse(req.params);
    const [p] = await sql<{ id: string; userId: string; kind: any; payload: any; reason: string; status: string }[]>`
      SELECT id, user_id, kind, payload, reason, status FROM assistant_proposals WHERE id = ${id} AND user_id = ${req.user.id}`;
    if (!p) throw new HttpError(404, 'not_found', 'Vorschlag nicht gefunden');
    if (p.status !== 'offen') throw new HttpError(409, 'decided', 'Über diesen Vorschlag wurde bereits entschieden');
    try {
      const out = await sql.begin(async (tx) => {
        const [locked] = await tx`SELECT status FROM assistant_proposals WHERE id = ${id} FOR UPDATE`;
        if (locked.status !== 'offen') throw new HttpError(409, 'decided', 'Über diesen Vorschlag wurde bereits entschieden');
        const r = await executeProposal(tx as never, p, req.user.id);
        await tx`UPDATE assistant_proposals SET status = 'ausgefuehrt', result = ${tx.json(r as never)}, decided_at = now() WHERE id = ${id}`;
        return r;
      });
      return { status: 'ausgefuehrt', result: out };
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) throw err;
      const message = err instanceof Error ? err.message : 'Fehler';
      await sql`UPDATE assistant_proposals SET status = 'fehlgeschlagen', result = ${sql.json({ error: message })}, decided_at = now() WHERE id = ${id}`;
      throw err;
    }
  });

  app.post('/api/assistant/proposals/:id/reject', async (req) => {
    const { id } = idParams.parse(req.params);
    const [p] = await sql`
      UPDATE assistant_proposals SET status = 'abgelehnt', decided_at = now()
      WHERE id = ${id} AND user_id = ${req.user.id} AND status = 'offen' RETURNING id`;
    if (!p) throw new HttpError(409, 'decided', 'Vorschlag nicht gefunden oder bereits entschieden');
    return { status: 'abgelehnt' };
  });
}
