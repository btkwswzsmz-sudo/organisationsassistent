import type Anthropic from '@anthropic-ai/sdk';

/**
 * Schnittstelle zum KI-Modell. Bewusst schmal: eine Nachrichtenanfrage rein, eine Antwort raus.
 * So lässt sich der Anbieter austauschen (und in Tests durch eine Attrappe ersetzen).
 */
export interface AiProvider {
  name: string;
  model: string;
  create(params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>): Promise<Anthropic.Message>;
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
    create: (params) => client.messages.create({ ...params, model }),
  };
}
