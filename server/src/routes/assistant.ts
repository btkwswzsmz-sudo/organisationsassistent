import type Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Sql } from '../db.js';
import { HttpError } from '../errors.js';
import { executeProposal, runTurn } from '../ai/assistant.js';
import type { AiProvider } from '../ai/provider.js';
import { idParams } from './util.js';

import { DAILY_LIMIT, assertAiBudget, tokensToday } from '../ai/usage.js';
import { memberWorkspaceIds } from '../access.js';
import { uuid } from './util.js';

async function loadConversation(sql: Sql, id: string, userId: string) {
  const [c] = await sql<{ id: string; title: string }[]>`
    SELECT id, title FROM assistant_conversations WHERE id = ${id} AND user_id = ${userId}`;
  if (!c) throw new HttpError(404, 'not_found', 'Gespräch nicht gefunden');
  return c;
}

export async function assistantRoutes(app: FastifyInstance, opts: { provider: AiProvider | null }) {
  const { sql } = app;
  const provider = opts.provider;

  app.get('/api/assistant/status', async (req) => ({
    enabled: !!provider,
    provider: provider?.name ?? null,
    tokensToday: await tokensToday(sql, req.user.id),
    dailyLimit: DAILY_LIMIT,
  }));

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

  /** Nachricht senden, KI antworten lassen und den Verlauf erst nach Erfolg speichern (nie halb). */
  async function send(req: FastifyRequest, id: string, modelText: string, displayText: string, title?: string,
    opts: { onText?: (delta: string) => void; model?: string; signal?: AbortSignal } = {}) {
    if (!provider) throw new HttpError(503, 'ai_disabled', 'Die Assistentin ist noch nicht eingerichtet. Die App funktioniert ohne sie normal weiter.');
    const conv = await loadConversation(sql, id, req.user.id);
    await assertAiBudget(sql, req.user.id);
    const rows = await sql<{ role: 'user' | 'assistant'; content: Anthropic.MessageParam['content'] }[]>`
      SELECT role, content FROM assistant_messages WHERE conversation_id = ${id} ORDER BY created_at, id`;
    const userMsg: Anthropic.MessageParam = { role: 'user', content: [{ type: 'text', text: modelText }] };
    const history: Anthropic.MessageParam[] = [...rows.map((r) => ({ role: r.role, content: r.content })), userMsg];

    let result;
    try {
      result = await runTurn(app, req, provider, id, history, opts);
    } catch (err) {
      req.log.error({ err: err instanceof Error ? err.message : String(err) }, 'Assistentin: Anfrage fehlgeschlagen');
      throw new HttpError(502, 'ai_failed', 'Die Assistentin ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.');
    }
    await sql.begin(async (tx) => {
      await tx`INSERT INTO assistant_messages (conversation_id, role, content, display_text)
               VALUES (${id}, 'user', ${tx.json(userMsg.content as never)}, ${displayText})`;
      for (let i = 0; i < result.created.length; i++) {
        const m = result.created[i];
        const isLast = i === result.created.length - 1;
        await tx`INSERT INTO assistant_messages (conversation_id, role, content, display_text, created_at)
                 VALUES (${id}, ${m.role}, ${tx.json(m.content as never)}, ${isLast ? result.text : ''},
                         clock_timestamp())`;
      }
      const newTitle = title ?? (conv.title === 'Gespräch' ? displayText.slice(0, 60) : conv.title);
      await tx`UPDATE assistant_conversations SET updated_at = now(), title = ${newTitle} WHERE id = ${id}`;
    });
    const proposals = result.proposals.length
      ? await sql`SELECT id, kind, summary, reason, status, result, created_at, decided_at, payload
                  FROM assistant_proposals WHERE id = ANY(${result.proposals}::uuid[]) ORDER BY created_at`
      : [];
    return { text: result.text, proposals };
  }

  app.post('/api/assistant/conversations/:id/messages', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ text: z.string().trim().min(1).max(8000) }).parse(req.body);
    return send(req, id, body.text, body.text);
  });

  /**
   * Gesprächsmodus: wie oben, aber die Antwort kommt Stück für Stück (Server-Sent Events), damit das Gerät
   * den ersten Satz schon vorlesen kann, während der Rest noch entsteht. Nutzt das schnellere Gesprächsmodell.
   */
  app.post('/api/assistant/conversations/:id/messages/stream', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ text: z.string().trim().min(1).max(8000), voice: z.boolean().default(true) }).parse(req.body);
    if (!provider) throw new HttpError(503, 'ai_disabled', 'Die Assistentin ist noch nicht eingerichtet. Die App funktioniert ohne sie normal weiter.');
    await loadConversation(sql, id, req.user.id); // Fehler vor dem Start des Streams als normale Antwort
    const modelText = body.voice
      ? `${body.text}\n\n(Gesprochen im Gesprächsmodus: antworte kurz und natürlich wie im Gespräch, ohne Aufzählungszeichen oder Formatierung.)`
      : body.text;
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff', connection: 'keep-alive',
    });
    const write = (o: unknown) => { if (!raw.writableEnded) raw.write(`data: ${JSON.stringify(o)}\n\n`); };
    // Verbindung abgebrochen (App geschlossen, Netz weg): KI-Anfrage sofort beenden, damit keine Kosten weiterlaufen
    const abort = new AbortController();
    raw.on('close', () => { if (!raw.writableFinished) abort.abort(); });
    try {
      const r = await send(req, id, modelText, body.text, undefined, {
        onText: (d) => write({ t: 'delta', text: d }),
        model: body.voice ? provider.chatModel : undefined,
        signal: abort.signal,
      });
      write({ t: 'done', ...r });
    } catch (err) {
      const e = err instanceof HttpError ? err : new HttpError(500, 'internal', 'Interner Fehler');
      write({ t: 'error', error: e.code, message: e.message });
    } finally {
      raw.end();
    }
  });

  // ---------- Durchsprache der nächsten Tage (Etappe 4) ----------
  const reviewQuery = z.object({ days: z.coerce.number().int().refine((d) => [3, 7, 10, 14].includes(d), 'Zeitraum 3, 7, 10 oder 14 Tage') });
  const topics = async (userId: string, days: number) => {
    const ws = await memberWorkspaceIds(sql, userId);
    return sql<Array<{ id: string; title: string; followUpAt: Date | null; followUpKind: string | null; followUpNote: string; nextDeadlineAt: Date | null; deadlineTitle: string | null; lastEntry: string | null; lastEntryAt: Date | null; reason: string }>>`
      SELECT c.id, c.title, c.follow_up_at, c.follow_up_kind, c.follow_up_note, d.due_at AS next_deadline_at, d.title AS deadline_title,
        n.body AS last_entry, n.created_at AS last_entry_at,
        CASE WHEN c.follow_up_at < now() THEN 'ueberfaellig'
             WHEN c.follow_up_at <= now() + make_interval(days => ${days}) THEN 'wiedervorlage'
             WHEN d.due_at IS NOT NULL THEN 'frist' ELSE 'ohne' END AS reason
      FROM cases c
      LEFT JOIN LATERAL (SELECT t.due_at, t.title FROM tasks t WHERE t.case_id = c.id AND t.is_hard_deadline
        AND t.status NOT IN ('erledigt', 'nicht_erforderlich') AND t.due_at <= now() + make_interval(days => ${days})
        ORDER BY t.due_at LIMIT 1) d ON true
      LEFT JOIN LATERAL (SELECT body, created_at FROM notes WHERE case_id = c.id ORDER BY created_at DESC LIMIT 1) n ON true
      WHERE c.workspace_id = ANY(${ws}::uuid[]) AND c.status IN ('aktiv', 'ruhend')
        AND (c.follow_up_at <= now() + make_interval(days => ${days}) OR d.due_at IS NOT NULL OR c.follow_up_at IS NULL)
      ORDER BY (c.follow_up_at IS NULL), least(c.follow_up_at, d.due_at), c.sort_key
      LIMIT 60`;
  };

  app.get('/api/assistant/review-topics', async (req) => {
    const { days } = reviewQuery.parse(req.query);
    return topics(req.user.id, days);
  });

  app.post('/api/assistant/review', async (req, reply) => {
    if (!provider) throw new HttpError(503, 'ai_disabled', 'Die Assistentin ist noch nicht eingerichtet. Die App funktioniert ohne sie normal weiter.');
    const body = z.object({ days: z.number().int().refine((d) => [3, 7, 10, 14].includes(d)), caseIds: z.array(uuid).min(1).max(30) }).parse(req.body);
    const all = await topics(req.user.id, body.days);
    const chosen = all.filter((t) => body.caseIds.includes(t.id));
    if (!chosen.length) throw new HttpError(422, 'no_topics', 'Bitte mindestens ein Thema auswählen');
    const tz = req.user.timeZone;
    const fmt = (d: Date | null) => d ? new Intl.DateTimeFormat('de-DE', { timeZone: tz, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(d)) : '';
    const art: Record<string, string> = { rueckfrage: 'Rückfrage', email: 'E-Mail', abarbeiten: 'Abarbeiten', frei: 'frei' };
    const lines = chosen.map((t, i) => [
      `${i + 1}. ${t.title} (vorgang_id ${t.id})`,
      t.followUpAt ? `   Wiedervorlage: ${fmt(t.followUpAt)}, ${art[t.followUpKind ?? ''] ?? ''}${t.followUpNote ? ` – ${t.followUpNote}` : ''}${t.reason === 'ueberfaellig' ? ' (überfällig)' : ''}` : '   Keine Wiedervorlage.',
      t.nextDeadlineAt ? `   Verbindliche Frist: ${t.deadlineTitle} am ${fmt(t.nextDeadlineAt)}` : '',
      t.lastEntry ? `   Letzter Eintrag (${fmt(t.lastEntryAt)}): ${t.lastEntry.slice(0, 300)}` : '   Noch keine Einträge.',
    ].filter(Boolean).join('\n'));
    const modelText = [
      `Lass uns die nächsten ${body.days} Tage durchsprechen. Das sind die Themen, die ich ausgewählt habe:`,
      ...lines,
      '',
      'Geh sie bitte nacheinander mit mir durch, immer nur ein Thema auf einmal: Sag kurz, worum es geht und was ansteht, und frag mich, was es Neues gibt oder was ich tun will. ' +
      'Wenn ich etwas berichte, schlag einen passenden Dokumentationseintrag und, wenn sinnvoll, eine neue Wiedervorlage vor. Dann weiter zum nächsten Thema. ' +
      'Die Angaben oben reichen meist; lies eine Aufgabe nur nach, wenn du mehr brauchst. Fang jetzt mit Thema 1 an.',
    ].join('\n');
    const display = `Durchsprache der nächsten ${body.days} Tage: ${chosen.map((t) => t.title).join(', ')}`;
    const [conv] = await sql<{ id: string }[]>`INSERT INTO assistant_conversations (user_id, title) VALUES (${req.user.id}, ${`Durchsprache: nächste ${body.days} Tage`}) RETURNING id`;
    try {
      const r = await send(req, conv.id, modelText, display, `Durchsprache: nächste ${body.days} Tage`);
      return reply.status(201).send({ conversationId: conv.id, ...r });
    } catch (err) {
      await sql`DELETE FROM assistant_conversations WHERE id = ${conv.id}`;
      throw err;
    }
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
