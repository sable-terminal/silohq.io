// The ledger contract invoices are raised in (ENG-714, docs/siloBilling.doc.md 2.3): Silo Technologies' own accounts in
// Xero, a platform supplier as the payment provider is, its protocol in infra/ledger alone. Reached only through the
// credential service (which holds the tokens and makes every call) and the billing service (which decides what to raise
// and mirrors what the ledger says). Stripe Invoicing remains where the ledger is not connected. The ledger needs the
// internet: an air-gapped install never connects it.
//
// Values Fleet delivers (Silo's app with the ledger, registered at developer.xero.com, D-48):
// - LEDGER_CLIENT_ID; LEDGER_CLIENT_SECRET (a secret, as NAME or NAME_FILE): the app. Unset, the ledger cannot be connected.
// - LEDGER_REDIRECT_URI: where the ledger returns the member of staff who connects it, the staff console's
//   /settings/xero/callback/ on the staff host. Default: ADMIN_PORTAL_PUBLIC_ORIGIN's.
// - LEDGER_WEBHOOK_KEY (a secret): signs the ledger's webhooks to Silo.
// - LEDGER_LOGIN_URL, LEDGER_IDENTITY_URL, LEDGER_API_URL: the ledger's own; a stand-in in tests.
// - LEDGER_SALES_ACCOUNT_CODE (default 200, a UK chart's Sales) and LEDGER_TAX_TYPE (default OUTPUT2, UK VAT at 20% on
//   sales): what each invoice line is coded to.
// - LEDGER_POLL_SECONDS (default 900): how often unpaid invoices are read back, for any change a webhook missed.

import { z } from 'zod';
import { parseSection, read, readSecret, zPositiveInt, type Env } from './env.config.ts';

/** The header the ledger's webhooks carry their signature in (base64 HMAC-SHA256 of the body under LEDGER_WEBHOOK_KEY). */
export const LEDGER_SIGNATURE_HEADER = 'x-xero-signature';
/** The most a ledger webhook may be. */
export const MAX_LEDGER_EVENT_BYTES = 256 * 1024;

/** What Silo asks the ledger for: invoices and their contacts, kept connected (refresh tokens). */
export const LEDGER_SCOPES = ['openid', 'offline_access', 'accounting.transactions', 'accounting.contacts'] as const;

const schema = z.object({
  clientId: z.string().min(8).max(200).optional(),
  clientSecret: z.string().min(8).max(500).optional(),
  redirectUri: z.url({ protocol: /^https?$/ }).optional(),
  webhookKey: z.string().min(8).max(500).optional(),
  loginUrl: z.url({ protocol: /^https?$/ }).default('https://login.xero.com/identity/connect/authorize'),
  identityUrl: z.url({ protocol: /^https?$/ }).default('https://identity.xero.com'),
  apiUrl: z.url({ protocol: /^https?$/ }).default('https://api.xero.com'),
  salesAccountCode: z.string().regex(/^[A-Za-z0-9.-]{1,10}$/).default('200'),
  taxType: z.string().regex(/^[A-Z0-9]{2,20}$/).default('OUTPUT2'),
  pollSeconds: zPositiveInt(86_400).default(900),
});

export interface LedgerAppConfig {
  clientId: string;
  clientSecret: string | undefined;
  redirectUri: string | undefined;
  webhookKey: string | undefined;
  loginUrl: string;
  identityUrl: string;
  apiUrl: string;
  salesAccountCode: string;
  taxType: string;
  pollSeconds: number;
}

export interface LedgerConfig {
  /** Undefined where Silo's ledger app is not configured: contract invoices go through Stripe, or are recorded by hand. */
  app: LedgerAppConfig | undefined;
}

export function loadLedgerConfig(env: Env, problems: string[], defaults: { staffOrigin: string | undefined }): LedgerConfig | undefined {
  const parsed = parseSection(schema, {
    clientId: read(env, 'LEDGER_CLIENT_ID'),
    clientSecret: readSecret(env, 'LEDGER_CLIENT_SECRET', problems),
    redirectUri: read(env, 'LEDGER_REDIRECT_URI'),
    webhookKey: readSecret(env, 'LEDGER_WEBHOOK_KEY', problems),
    loginUrl: read(env, 'LEDGER_LOGIN_URL'),
    identityUrl: read(env, 'LEDGER_IDENTITY_URL'),
    apiUrl: read(env, 'LEDGER_API_URL'),
    salesAccountCode: read(env, 'LEDGER_SALES_ACCOUNT_CODE'),
    taxType: read(env, 'LEDGER_TAX_TYPE'),
    pollSeconds: read(env, 'LEDGER_POLL_SECONDS'),
  }, {
    clientId: 'LEDGER_CLIENT_ID', clientSecret: 'LEDGER_CLIENT_SECRET', redirectUri: 'LEDGER_REDIRECT_URI', webhookKey: 'LEDGER_WEBHOOK_KEY',
    loginUrl: 'LEDGER_LOGIN_URL', identityUrl: 'LEDGER_IDENTITY_URL', apiUrl: 'LEDGER_API_URL', salesAccountCode: 'LEDGER_SALES_ACCOUNT_CODE',
    taxType: 'LEDGER_TAX_TYPE', pollSeconds: 'LEDGER_POLL_SECONDS',
  }, problems);
  if (!parsed) return undefined;
  if (parsed.clientId === undefined) return { app: undefined };
  const trim = (url: string) => url.replace(/\/+$/, '');
  return {
    app: {
      clientId: parsed.clientId,
      clientSecret: parsed.clientSecret,
      redirectUri: parsed.redirectUri ?? (defaults.staffOrigin === undefined ? undefined : `${trim(defaults.staffOrigin)}/settings/xero/callback/`),
      webhookKey: parsed.webhookKey,
      loginUrl: parsed.loginUrl,
      identityUrl: trim(parsed.identityUrl),
      apiUrl: trim(parsed.apiUrl),
      salesAccountCode: parsed.salesAccountCode,
      taxType: parsed.taxType,
      pollSeconds: parsed.pollSeconds,
    },
  };
}
