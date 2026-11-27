// The payment provider the billing service uses (spec 74.5): Silo's own platform
// supplier, reached only through src/infra/payments/. Nothing else in the product reads
// it (spec 71.4). Compiled out of the sovereign build with the 'stripe' capability.
//
// Values Fleet delivers:
// - PAYMENTS_API_URL: the provider's API base; a local fake in tests.
// - PAYMENTS_API_KEY, PAYMENTS_WEBHOOK_SECRET: secrets, as NAME or NAME_FILE.
// - PAYMENTS_WEBHOOK_TOLERANCE_SECONDS: how old a signed webhook may be (default 300).
// - No prices: the self-serve plan's prices are Silo's own (contracts/billing/pricing.contract.ts,
//   D301), sent with each checkout and subscription change, so what a person is shown is what is
//   charged. Silo keeps one provider product per priced item (seats, tokens, simulations,
//   systems), made the first time a checkout needs it.
// - PAYMENTS_SIMULATION_TOPUP_PENCE: the per-simulation top-up price. Unset until the
//   open decision of spec 73.7 is settled, and simulation purchases are refused until then.
// - PAYMENTS_VAT_TAX_RATE: the provider's tax rate for UK VAT (exclusive), applied to a pilot's
//   fee (decision 2026-11-27) and to a subscription (D301). Unset, neither can be bought: both
//   are priced plus VAT.

import { z } from 'zod';
import { parseSection, read, readSecret, zPositiveInt, type Env } from './env.config.ts';

export const TERMS = ['monthly', 'annual'] as const;
/** The header the provider's webhooks carry their signature in; the gateway forwards it verbatim to billing. */
export const PAYMENT_SIGNATURE_HEADER = 'stripe-signature';
export type Term = (typeof TERMS)[number];

const schema = z.object({
  apiUrl: z.url({ protocol: /^https?$/ }).default('https://api.stripe.com'),
  apiKey: z.string().min(8).optional(),
  webhookSecret: z.string().min(8).optional(),
  webhookToleranceSeconds: zPositiveInt(3600).default(300),
  timeoutMs: zPositiveInt(60_000).default(10_000),
  simulationTopupPence: zPositiveInt(1_000_000).optional(),
  vatTaxRateId: z.string().regex(/^txr_[A-Za-z0-9]{3,250}$/, 'must be a tax rate identifier').optional(),
});

export interface PaymentsConfig {
  apiUrl: string;
  apiKey: string | undefined;
  webhookSecret: string | undefined;
  webhookToleranceSeconds: number;
  timeoutMs: number;
  simulationTopupPence: number | undefined;
  /** UK VAT as the provider's tax rate; a pilot and a subscription are sold only with it. */
  vatTaxRateId: string | undefined;
}

export function loadPaymentsConfig(env: Env, problems: string[]): PaymentsConfig | undefined {
  const parsed = parseSection(schema, {
    apiUrl: read(env, 'PAYMENTS_API_URL'),
    apiKey: readSecret(env, 'PAYMENTS_API_KEY', problems),
    webhookSecret: readSecret(env, 'PAYMENTS_WEBHOOK_SECRET', problems),
    webhookToleranceSeconds: read(env, 'PAYMENTS_WEBHOOK_TOLERANCE_SECONDS'),
    timeoutMs: read(env, 'PAYMENTS_TIMEOUT_MS'),
    simulationTopupPence: read(env, 'PAYMENTS_SIMULATION_TOPUP_PENCE'),
    vatTaxRateId: read(env, 'PAYMENTS_VAT_TAX_RATE'),
  }, {
    apiUrl: 'PAYMENTS_API_URL', apiKey: 'PAYMENTS_API_KEY', webhookSecret: 'PAYMENTS_WEBHOOK_SECRET',
    webhookToleranceSeconds: 'PAYMENTS_WEBHOOK_TOLERANCE_SECONDS', timeoutMs: 'PAYMENTS_TIMEOUT_MS',
    simulationTopupPence: 'PAYMENTS_SIMULATION_TOPUP_PENCE', vatTaxRateId: 'PAYMENTS_VAT_TAX_RATE',
  }, problems);
  if (!parsed) return undefined;
  return {
    apiUrl: parsed.apiUrl.replace(/\/+$/, ''),
    apiKey: parsed.apiKey,
    webhookSecret: parsed.webhookSecret,
    webhookToleranceSeconds: parsed.webhookToleranceSeconds,
    timeoutMs: parsed.timeoutMs,
    simulationTopupPence: parsed.simulationTopupPence,
    vatTaxRateId: parsed.vatTaxRateId,
  };
}
