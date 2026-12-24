// Developer Mode's controls (ENG-725, docs/siloDeveloperMode.doc.md 2.6): what an organisation's holders of
// developer.manage set for its credentials and signed-in tools, in Settings › Developer Mode.
//
// - Requests per minute for the organisation's Developer Mode traffic, per person and per credential or sign-in; the
//   cell's own limits hold beside them (D-28: plan ceilings come with billing).
// - Concurrency: requests in flight, and background jobs queued or running, per credential or sign-in and per person.
// - Credit budgets: tokens and simulations, each its own budget (D-29), per day or billing period, per credential or
//   sign-in and per person; at 80% and 100% the holders of developer.manage and the credential's or sign-in's owner are
//   told (D-30), and at 100% the organisation chooses to be told only or to refuse.
// - The scopes each kind may have: personal credentials, the organisation's applications, Silo's CLI and MCP bridge, and
//   tools that registered themselves. None turns a kind off.
// - The longest a credential and a sign-in may last, and how long a credential's secret may go unrotated.
// - The longest background work asked for from code may run, whatever its token (D-34, ENG-732).
// - The addresses credentials and signed-in tools may call from (CIDR), beside each credential's own.
//
// Reading them is open to code (a tool can say why it was refused); changing them is browser-only (D-31). A change
// applies on the next request and can be undone (D-32). Each change is an auth event.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { developerScope } from './developerScope.contract.ts';

/** The kinds of credential the policy sets scopes for. */
export const DEVELOPER_CLIENT_KINDS = ['credential', 'application', 'firstParty', 'registered'] as const;
export type DeveloperClientKind = typeof DEVELOPER_CLIENT_KINDS[number];

/** The most addresses the organisation's list, and a credential's, may hold. */
export const DEVELOPER_IP_ALLOW_MAX = 100;
export const DEVELOPER_CREDENTIAL_IP_ALLOW_MAX = 20;

/**
 * An address or a range: 203.0.113.7, 203.0.113.0/24, 2001:db8::/32. Checked and made a network by the auth service
 * (utils/cidr.util.ts), which names an entry that is neither (developer.address_invalid).
 */
export const cidrText = z.string().trim().min(1).max(50);

const perMinute = z.int().min(1).max(1_000_000).nullable();
const concurrent = z.int().min(1).max(10_000).nullable();
const tokens = z.int().min(1).max(1_000_000_000_000).nullable();
/** Whole simulations: a run counts one, a re-run the part of one the plan charges (ENG-734). */
const simulations = z.int().min(1).max(1_000_000).nullable();
const days = z.int().min(1).max(365);
/** Minutes background work from code may run: five minutes to a day. */
const jobMinutes = z.int().min(5).max(1440);
const scopeSet = z.array(developerScope).max(26).refine((s) => new Set(s).size === s.length, 'each scope once');
const instant = z.iso.datetime({ offset: true });

const policyFields = {
  requestsPerMinute: z.strictObject({ organisation: perMinute, person: perMinute, credential: perMinute }),
  concurrent: z.strictObject({ person: concurrent, credential: concurrent }),
  budget: z.strictObject({
    /** day, or the billing period (the month), in the organisation's calendar. */
    period: z.enum(['day', 'period']),
    personTokens: tokens,
    credentialTokens: tokens,
    personSimulations: simulations,
    credentialSimulations: simulations,
    /** At 100%: alert only tells; refuse stops work charged to that budget until the period ends or the budget is raised. */
    atLimit: z.enum(['alert', 'refuse']),
  }),
  scopes: z.strictObject({ credential: scopeSet, application: scopeSet, firstParty: scopeSet, registered: scopeSet }),
  lifetime: z.strictObject({ maxCredentialDays: days, maxGrantDays: days, rotationDays: days.nullable(), maxJobMinutes: jobMinutes }),
  ipAllow: z.array(cidrText).max(DEVELOPER_IP_ALLOW_MAX),
};

export const developerPolicyView = z.object({
  ...policyFields,
  ipAllow: z.array(z.string()),
  /** Null until someone first changes the defaults. */
  updatedAt: instant.nullable(),
  updatedByName: z.string().nullable(),
  /** 0 for the defaults; send it back with a change, which is refused if someone changed it meanwhile. */
  version: z.int().min(0),
});
export type DeveloperPolicyView = z.infer<typeof developerPolicyView>;

export const developerPolicyChange = z.strictObject({ ...policyFields, version: z.int().min(0) });
export type DeveloperPolicyChange = z.infer<typeof developerPolicyChange>;

export const readDeveloperPolicy = defineContract({
  service: 'auth', name: 'readDeveloperPolicy', method: 'GET', path: '/v1/developer/policy', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  /** For holders of developer.use or developer.manage (auth asks the policy service). */
  response: z.object({ policy: developerPolicyView }),
});

export const updateDeveloperPolicy = defineContract({
  service: 'auth', name: 'updateDeveloperPolicy', method: 'PUT', path: '/v1/developer/policy', callers: ['gateway'],
  // The whole policy, with the version it was read at: sending the same again changes nothing.
  context: 'organisation', idempotency: 'none',
  /** For holders of developer.manage across the organisation (auth asks the policy service). */
  body: developerPolicyChange,
  response: z.object({ policy: developerPolicyView }),
  maxBodyBytes: 16 * 1024,
});

/**
 * What the gateway enforces for one developer session, from its organisation's policy and its credential: requests per
 * minute and in flight, and the addresses it may call from (each list that is not empty must hold the address).
 */
export const developerControls = z.object({
  requestsPerMinute: z.object({ organisation: perMinute, person: perMinute, credential: perMinute }),
  concurrent: z.object({ person: concurrent, credential: concurrent }),
  ipAllow: z.array(z.string()),
  /** The credential's own; empty for a sign-in through OAuth. */
  credentialIpAllow: z.array(z.string()),
});
export type DeveloperControls = z.infer<typeof developerControls>;
