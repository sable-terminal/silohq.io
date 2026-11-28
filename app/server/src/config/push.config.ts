// Mobile push (decision 2026-11-14): Firebase Cloud Messaging in the commercial cells, APNs
// directly in the sovereign build (FCM is Google-owned). Off unless configured. Credentials
// are secrets: the FCM service account's JSON key, the APNs signing key (.p8).

import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';
import { parseSection, read, readSecret, zPositiveInt, type Env } from './env.config.ts';

/** The push services' hosts a commercial cell sends to; a sovereign cell, Apple's only (as for mobile push, D85). */
export const WEB_PUSH_HOSTS = {
  commercial: ['fcm.googleapis.com', '*.push.services.mozilla.com', 'web.push.apple.com', '*.notify.windows.com'],
  sovereign: ['web.push.apple.com'],
} as const;

export interface WebPushConfig {
  privateKey: string;
  /** mailto: or https: the push services' way to reach the cell's operator. */
  subject: string;
  hosts: readonly string[];
  timeoutMs: number;
  /** Tests only: http endpoints (a local push service). */
  insecure?: boolean;
}

export type PushConfig =
  | { provider: 'fcm'; projectId: string; clientEmail: string; privateKey: string; endpoint: string; tokenUrl: string; timeoutMs: number }
  | { provider: 'apns'; teamId: string; keyId: string; privateKey: string; topic: string; host: string; timeoutMs: number };

const fcm = z.object({
  projectId: z.string().regex(/^[a-z][a-z0-9-]{4,61}$/),
  serviceAccount: z.string().min(2),
  endpoint: z.url({ protocol: /^https?$/ }).default('https://fcm.googleapis.com'),
  tokenUrl: z.url({ protocol: /^https?$/ }).default('https://oauth2.googleapis.com/token'),
  timeoutMs: zPositiveInt(30_000).default(5_000),
});

const apns = z.object({
  teamId: z.string().regex(/^[A-Z0-9]{10}$/),
  keyId: z.string().regex(/^[A-Z0-9]{10}$/),
  privateKey: z.string().includes('PRIVATE KEY'),
  topic: z.string().min(3).max(200),
  host: z.url({ protocol: /^https?$/ }).default('https://api.push.apple.com'),
  timeoutMs: zPositiveInt(30_000).default(5_000),
});

const account = z.object({ client_email: z.email(), private_key: z.string().includes('PRIVATE KEY') });

export function loadPushConfig(env: Env, problems: string[]): PushConfig | undefined {
  const provider = read(env, 'PUSH_PROVIDER');
  if (provider === undefined || provider === 'none') return undefined;
  const sovereign = read(env, 'SILO_BUILD_TARGET') === 'sovereign';
  if (provider === 'fcm') {
    if (sovereign) {
      problems.push('PUSH_PROVIDER: FCM is Google-owned; the sovereign build sends through APNs directly');
      return undefined;
    }
    const parsed = parseSection(fcm, {
      projectId: read(env, 'FCM_PROJECT_ID'), serviceAccount: readSecret(env, 'FCM_SERVICE_ACCOUNT_KEY', problems),
      endpoint: read(env, 'FCM_ENDPOINT'), tokenUrl: read(env, 'FCM_TOKEN_URL'), timeoutMs: read(env, 'PUSH_TIMEOUT_MS'),
    }, { projectId: 'FCM_PROJECT_ID', serviceAccount: 'FCM_SERVICE_ACCOUNT_KEY', endpoint: 'FCM_ENDPOINT', tokenUrl: 'FCM_TOKEN_URL', timeoutMs: 'PUSH_TIMEOUT_MS' },
    problems);
    if (!parsed) return undefined;
    let key: z.infer<typeof account>;
    try {
      key = account.parse(JSON.parse(parsed.serviceAccount));
    } catch {
      problems.push('FCM_SERVICE_ACCOUNT_KEY: a service account JSON key with client_email and private_key');
      return undefined;
    }
    return { provider: 'fcm', projectId: parsed.projectId, clientEmail: key.client_email, privateKey: key.private_key, endpoint: parsed.endpoint,
      tokenUrl: parsed.tokenUrl, timeoutMs: parsed.timeoutMs };
  }
  if (provider === 'apns') {
    const parsed = parseSection(apns, {
      teamId: read(env, 'APNS_TEAM_ID'), keyId: read(env, 'APNS_KEY_ID'), privateKey: readSecret(env, 'APNS_PRIVATE_KEY', problems),
      topic: read(env, 'APNS_TOPIC'), host: read(env, 'APNS_HOST'), timeoutMs: read(env, 'PUSH_TIMEOUT_MS'),
    }, { teamId: 'APNS_TEAM_ID', keyId: 'APNS_KEY_ID', privateKey: 'APNS_PRIVATE_KEY', topic: 'APNS_TOPIC', host: 'APNS_HOST', timeoutMs: 'PUSH_TIMEOUT_MS' },
    problems);
    return parsed === undefined ? undefined : { provider: 'apns', ...parsed };
  }
  problems.push('PUSH_PROVIDER: fcm, apns or none');
  return undefined;
}

/**
 * Web Push (D309): the cell's VAPID key (an EC P-256 private key, PKCS#8 PEM) and the address
 * push services may reach its operator at (mailto: or https:). Off unless the key is set. A
 * sovereign cell sends to Apple's push service only, as its mobile push goes through APNs
 * directly (D85): a browser on another push service is refused when it registers.
 */
export function loadWebPushConfig(env: Env, problems: string[]): WebPushConfig | undefined {
  const privateKey = readSecret(env, 'WEB_PUSH_VAPID_PRIVATE_KEY', problems);
  if (privateKey === undefined) return undefined;
  try {
    const key = createPrivateKey(privateKey);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('not P-256');
  } catch {
    problems.push('WEB_PUSH_VAPID_PRIVATE_KEY: an EC P-256 private key in PKCS#8 PEM (openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256)');
    return undefined;
  }
  const subject = read(env, 'WEB_PUSH_SUBJECT');
  if (subject === undefined || !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
    problems.push('WEB_PUSH_SUBJECT: mailto: and the operator\'s address, or an https: URL (RFC 8292)');
    return undefined;
  }
  const timeout = zPositiveInt(30_000).default(5_000).safeParse(read(env, 'PUSH_TIMEOUT_MS'));
  const sovereign = read(env, 'SILO_BUILD_TARGET') === 'sovereign';
  return {
    privateKey, subject, hosts: sovereign ? WEB_PUSH_HOSTS.sovereign : WEB_PUSH_HOSTS.commercial, timeoutMs: timeout.success ? timeout.data : 5_000,
  };
}
