// What an organisation's model calls have cost since a moment, read from platform.model_calls on a local Silo's database,
// for a paid benchmark's ceiling (ENG-654): at Anthropic's (or Google's, for Gemini) list prices in US dollars, by the model each call named, its
// thinking counted as output and its cached input as full-price input, so the figure errs high, never low. A model this
// does not know is priced as the dearest, Opus. Every call carries the 10% Claude costs at a regional or EU endpoint on
// Vertex AI (ENG-577), where runs go since 1 Jan 2027, so a Vertex run is never under-counted either.

import pg from 'pg';

const PRICES: { match: RegExp; inPerM: number; outPerM: number }[] = [
  // Gemini on Vertex AI, as a UK cell routes it (europe-west2), at Google's list prices for a regional endpoint where they
  // differ (3.5 Flash), so a run on Gemini is counted at what it costs, not as Opus.
  { match: /gemini-3(\.\d+)?-flash/i, inPerM: 1.65, outPerM: 9.9 },
  { match: /gemini-2\.5-pro/i, inPerM: 1.25, outPerM: 10 },
  { match: /gemini-2\.5-flash/i, inPerM: 0.3, outPerM: 2.5 },
  { match: /gemini-embedding/i, inPerM: 0.15, outPerM: 0 },
  { match: /haiku/i, inPerM: 0.1, outPerM: 0.5 },
  { match: /sonnet/i, inPerM: 2, outPerM: 10 },
  { match: /fable|mythos/i, inPerM: 8, outPerM: 40 },
  { match: /opus/i, inPerM: 4, outPerM: 20 },
];
const DEAREST = { inPerM: 8, outPerM: 40 };
const REGIONAL_PREMIUM = 1.1;

export async function spentUsd(databaseUrl: string, organisationId: string, since: Date): Promise<{ usd: number; calls: number }> {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    const { rows } = await client.query<{ model: string; calls: string; input: string; output: string }>(
      `select model, count(*) as calls, sum(input_tokens) as input, sum(output_tokens + thinking_tokens) as output
       from platform.model_calls where organisation_id = $1 and occurred_at >= $2 group by model`, [organisationId, since.toISOString()]);
    let usd = 0;
    let calls = 0;
    for (const r of rows) {
      const price = PRICES.find((p) => p.match.test(r.model)) ?? DEAREST;
      usd += ((Number(r.input) * price.inPerM + Number(r.output) * price.outPerM) / 1_000_000) * REGIONAL_PREMIUM;
      calls += Number(r.calls);
    }
    return { usd, calls };
  } finally {
    await client.end();
  }
}

/**
 * One caller's tokens since a moment (ENG-653, D-51): calls, input, output (thinking counted), and the parts of the input
 * read from and written to the prompt cache (ENG-663).
 */
export async function callerTokens(databaseUrl: string, organisationId: string, since: Date, caller: string)
  : Promise<{ calls: number; input: number; output: number; cacheRead: number; cacheWrite: number }> {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    const { rows } = await client.query<{ calls: string; input: string; output: string; read: string; write: string }>(
      `select count(*) as calls, coalesce(sum(input_tokens), 0) as input, coalesce(sum(output_tokens + thinking_tokens), 0) as output,
              coalesce(sum(cache_read_tokens), 0) as read, coalesce(sum(cache_write_tokens), 0) as write
       from platform.model_calls where organisation_id = $1 and occurred_at >= $2 and caller_service = $3`, [organisationId, since.toISOString(), caller]);
    const r = rows[0]!;
    return { calls: Number(r.calls), input: Number(r.input), output: Number(r.output), cacheRead: Number(r.read), cacheWrite: Number(r.write) };
  } finally {
    await client.end();
  }
}
