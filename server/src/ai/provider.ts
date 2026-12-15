import type Anthropic from '@anthropic-ai/sdk';

/**
 * Schnittstelle zum KI-Modell. Bewusst schmal: eine Nachrichtenanfrage rein, eine Antwort raus.
 * So lässt sich der Anbieter austauschen (und in Tests durch eine Attrappe ersetzen).
 */
export interface AiProvider {
  name: string;
  model: string;
  /** Modell für Zusammenfassungen (AI_MODEL_SUMMARY, sonst wie model) – lässt sich günstiger wählen. */
  summaryModel?: string;
  /** Modell fürs gesprochene Gespräch (AI_MODEL_CHAT, sonst wie model) – schneller antwortend. */
  chatModel?: string;
  create(params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>, opts?: { model?: string; signal?: AbortSignal }): Promise<Anthropic.Message>;
  /** Wie create, liefert den Text aber schon während des Schreibens (für sofortiges Vorlesen). */
  stream?(params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>, opts: { model?: string; signal?: AbortSignal }, onText: (delta: string) => void): Promise<Anthropic.Message>;
}

/**
 * Liefert den eingerichteten Anbieter oder null (dann bleibt die Assistentin aus, die App funktioniert normal).
 *
 * AI_PROVIDER=bedrock  → Claude über Amazon Bedrock in der EU-Region (AI_AWS_REGION, Standard eu-central-1 = Frankfurt).
 *   Zugangsdaten: AWS_BEARER_TOKEN_BEDROCK oder AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY (in deploy/.env).
 */
export async function providerFromEnv(env = process.env): Promise<AiProvider | null> {
  if (env.AI_PROVIDER !== 'bedrock') return null;
  const region = env.AI_AWS_REGION ?? 'eu-central-1';
  if (!region.startsWith('eu-')) throw new Error('AI_AWS_REGION muss eine EU-Region sein (Datenverarbeitung nur in der EU)');
  const { AnthropicBedrockMantle } = await import('@anthropic-ai/bedrock-sdk');
  const client = new AnthropicBedrockMantle({ awsRegion: region, maxRetries: 2, timeout: 120_000 });
  const model = env.AI_MODEL ?? 'anthropic.claude-opus-5-5';
  return {
    name: `Claude (Amazon Bedrock, ${region})`,
    model,
    summaryModel: env.AI_MODEL_SUMMARY ?? model,
    chatModel: env.AI_MODEL_CHAT ?? model,
    create: (params, opts) => client.messages.create({ ...params, model: opts?.model ?? model }, { signal: opts?.signal }),
    stream: (params, opts, onText) => {
      const s = client.messages.stream({ ...params, model: opts.model ?? model } as never, { signal: opts.signal });
      s.on('text', (d: string) => onText(d));
      return s.finalMessage();
    },
  };
}
