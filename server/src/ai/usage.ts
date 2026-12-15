import type { Sql } from '../db.js';
import { HttpError } from '../errors.js';

/** Tägliche Obergrenze (Eingabe+Ausgabe-Tokens) je Person – Schutz vor unerwarteten Kosten. */
export const DAILY_LIMIT = Number(process.env.AI_DAILY_TOKEN_LIMIT ?? 400_000);

export async function tokensToday(sql: Sql, userId: string) {
  const [u] = await sql<{ tokens: number }[]>`
    SELECT coalesce(sum(input_tokens + output_tokens), 0)::bigint AS tokens FROM ai_usage WHERE user_id = ${userId} AND day = current_date`;
  return Number(u?.tokens ?? 0);
}

export async function assertAiBudget(sql: Sql, userId: string) {
  if ((await tokensToday(sql, userId)) >= DAILY_LIMIT) {
    throw new HttpError(429, 'ai_limit', 'Die Tagesgrenze für die KI ist erreicht (Kostenschutz). Morgen geht es weiter.');
  }
}

export async function logAiUsage(sql: Sql, userId: string, usage: { input_tokens: number; output_tokens: number }) {
  await sql`
    INSERT INTO ai_usage (user_id, day, input_tokens, output_tokens, requests)
    VALUES (${userId}, current_date, ${usage.input_tokens}, ${usage.output_tokens}, 1)
    ON CONFLICT (user_id, day) DO UPDATE SET input_tokens = ai_usage.input_tokens + EXCLUDED.input_tokens,
      output_tokens = ai_usage.output_tokens + EXCLUDED.output_tokens, requests = ai_usage.requests + 1`;
}
