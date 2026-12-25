// Developer Mode's controls (ENG-725, contracts/auth/developerPolicy.contract.ts; docs/siloDeveloperMode.doc.md 2.6).
//
// - The policy is one row per organisation (iam.developer_policies); with none, the defaults hold: no limits beyond the
//   cell's, every scope for every kind, a year's lifetime, no rotation, any address.
// - Reading it needs developer.use or developer.manage; changing it, developer.manage across the organisation, and only in
//   a browser (the gateway's route is browser-only, D-31). A change names the version it was read at, and is refused if
//   someone changed it meanwhile. Each change is an auth event naming the fields changed and their new limits.
// - It applies on the next request and can be undone (D-32): the credential and OAuth services check it when a credential
//   or application is made, on the consent and device pages, at each exchange and token, and on every request
//   (resolveBearer), and the gateway, metering and background jobs hold its limits.

import {
  DEVELOPER_CREDENTIAL_MAX_DAYS, DEVELOPER_SCOPES, type DeveloperScope,
} from '../../contracts/auth/developerCredential.contract.ts';
import type {
  DeveloperClientKind, DeveloperControls, DeveloperPolicyChange, DeveloperPolicyView,
} from '../../contracts/auth/developerPolicy.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { DeveloperCredential } from '../../models/iam/developerCredential.model.ts';
import type { DeveloperPolicy } from '../../models/iam/developerPolicy.model.ts';
import type { OauthGrant } from '../../models/iam/oauthGrant.model.ts';
import { developerCredentialRepo, developerPolicyRepo } from '../../repos/iam/index.repo.ts';
import { addressAllowed, normaliseCidrs } from '../../utils/cidr.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { demand, holds } from './developerCredentials.service.ts';

const DAY_MS = 86_400_000;
/** Background work from code runs at most six hours unless the organisation says otherwise (ENG-732). */
export const DEVELOPER_JOB_MINUTES = 360;

/** The policy as the services apply it. */
export interface DeveloperRules {
  requestsPerMinute: { organisation: number | null; person: number | null; credential: number | null };
  concurrent: { person: number | null; credential: number | null };
  budget: {
    period: 'day' | 'period'; personTokens: number | null; credentialTokens: number | null;
    personSimulations: number | null; credentialSimulations: number | null; atLimit: 'alert' | 'refuse';
  };
  scopes: Record<DeveloperClientKind, DeveloperScope[]>;
  lifetime: { maxCredentialDays: number; maxGrantDays: number; rotationDays: number | null; maxJobMinutes: number };
  ipAllow: string[];
}

export const DEFAULT_RULES: DeveloperRules = {
  requestsPerMinute: { organisation: null, person: null, credential: null },
  concurrent: { person: null, credential: null },
  budget: { period: 'period', personTokens: null, credentialTokens: null, personSimulations: null, credentialSimulations: null, atLimit: 'alert' },
  scopes: { credential: [...DEVELOPER_SCOPES], application: [...DEVELOPER_SCOPES], firstParty: [...DEVELOPER_SCOPES], registered: [...DEVELOPER_SCOPES] },
  lifetime: { maxCredentialDays: DEVELOPER_CREDENTIAL_MAX_DAYS, maxGrantDays: 365, rotationDays: null, maxJobMinutes: DEVELOPER_JOB_MINUTES },
  ipAllow: [],
};

const tokensOf = (value: string | null): number | null => (value === null ? null : Number(value));

export function rulesOf(row: DeveloperPolicy | undefined): DeveloperRules {
  if (row === undefined) return DEFAULT_RULES;
  return {
    requestsPerMinute: { organisation: row.requestsPerMinuteOrganisation, person: row.requestsPerMinutePerson, credential: row.requestsPerMinuteCredential },
    concurrent: { person: row.concurrentPerPerson, credential: row.concurrentPerCredential },
    budget: {
      period: row.budgetPeriod, personTokens: tokensOf(row.budgetTokensPerson), credentialTokens: tokensOf(row.budgetTokensCredential),
      personSimulations: row.budgetSimulationsPerson, credentialSimulations: row.budgetSimulationsCredential, atLimit: row.budgetAction,
    },
    scopes: {
      credential: row.credentialScopes as DeveloperScope[], application: row.applicationScopes as DeveloperScope[],
      firstParty: row.firstPartyScopes as DeveloperScope[], registered: row.registeredScopes as DeveloperScope[],
    },
    lifetime: { maxCredentialDays: row.maxCredentialDays, maxGrantDays: row.maxGrantDays, rotationDays: row.rotationDays, maxJobMinutes: row.maxJobMinutes },
    ipAllow: row.ipAllow,
  };
}

/** The organisation's rules, in a transaction under its context. */
export async function rulesIn(db: Queryable, organisationId: string): Promise<DeveloperRules> {
  return rulesOf(await developerPolicyRepo.findByOrganisationId(db, organisationId));
}

// ----------------------------------------------------------------------------- what the rules say

const KIND_WORDS: Record<DeveloperClientKind, string> = {
  credential: 'personal developer credentials',
  application: 'the organisation\'s applications',
  firstParty: 'Silo\'s CLI and MCP bridge',
  registered: 'tools that registered themselves',
};

/** The kind an OAuth grant's client is, as the policy names it. */
export const kindOfGrant = (grant: Pick<OauthGrant, 'clientKind'>): DeveloperClientKind =>
  grant.clientKind === 'first_party' ? 'firstParty' : grant.clientKind;

/** Scopes narrowed to what the rules allow the kind. */
export const narrowScopes = (scopes: readonly string[], rules: DeveloperRules, kind: DeveloperClientKind): DeveloperScope[] =>
  scopes.filter((scope) => rules.scopes[kind].includes(scope as DeveloperScope)) as DeveloperScope[];

export function kindRefusal(kind: DeveloperClientKind): AppError {
  return new AppError('forbidden', `your organisation does not allow ${KIND_WORDS[kind]}: an admin can change this in Settings, Developer Mode`, {
    code: 'developer.kind_not_allowed', details: { kind },
  });
}

/**
 * A session left with none of its scopes once the organisation's controls have narrowed them (ENG-726): the kind is still
 * allowed, but none of what this credential or sign-in was given.
 */
export function noScopesLeft(kind: DeveloperClientKind): AppError {
  return new AppError('forbidden', kind === 'credential'
    ? 'your organisation no longer allows any of this credential\'s scopes: make one with scopes it allows'
    : 'your organisation no longer allows any of the scopes this sign-in has: sign in again to ask for ones it allows', {
    code: 'developer.scope_not_allowed', details: { kind },
  });
}

/** Refused when the rules give the kind no scopes: the kind is turned off. */
export function requireKind(rules: DeveloperRules, kind: DeveloperClientKind): void {
  if (rules.scopes[kind].length === 0) throw kindRefusal(kind);
}

/** Refused when scopes asked for are ones the rules do not allow the kind. */
export function requireScopesAllowed(scopes: readonly string[], rules: DeveloperRules, kind: DeveloperClientKind): void {
  requireKind(rules, kind);
  const refused = scopes.filter((scope) => !rules.scopes[kind].includes(scope as DeveloperScope));
  if (refused.length > 0) {
    throw new AppError('validation', `your organisation does not allow ${KIND_WORDS[kind]} the ${refused[0]} scope`, {
      code: 'developer.scope_not_allowed', details: { scope: refused[0]!, kind },
    });
  }
}

/** When a credential's secret must be rotated by, where the rules require it. */
export function rotationDueAt(rules: DeveloperRules, credential: Pick<DeveloperCredential, 'createdAt' | 'rotatedAt'>): string | null {
  if (rules.lifetime.rotationDays === null) return null;
  return new Date(Date.parse(credential.rotatedAt ?? credential.createdAt) + rules.lifetime.rotationDays * DAY_MS).toISOString();
}

/** Refused when a credential has outlived the longest lifetime the rules allow, or is overdue for rotation. */
export function requireCredentialCurrent(rules: DeveloperRules, credential: Pick<DeveloperCredential, 'createdAt' | 'rotatedAt'>, at = Date.now()): void {
  if (Date.parse(credential.createdAt) + rules.lifetime.maxCredentialDays * DAY_MS <= at) {
    throw new AppError('forbidden', `your organisation allows credentials to last ${rules.lifetime.maxCredentialDays} days: make a new one`, {
      code: 'developer.lifetime_exceeded', details: { maxDays: rules.lifetime.maxCredentialDays },
    });
  }
  const due = rotationDueAt(rules, credential);
  if (due !== null && Date.parse(due) <= at) {
    throw new AppError('forbidden', `your organisation requires a credential's secret to be rotated every ${rules.lifetime.rotationDays} days: rotate it in Developer, Credentials and tools`, {
      code: 'developer.rotation_due', details: { rotationDays: rules.lifetime.rotationDays!, dueAt: due },
    });
  }
}

/** Refused when a sign-in has outlived the longest the rules allow. */
export function requireGrantCurrent(rules: DeveloperRules, grant: Pick<OauthGrant, 'createdAt'>, at = Date.now()): void {
  if (Date.parse(grant.createdAt) + rules.lifetime.maxGrantDays * DAY_MS <= at) {
    throw new AppError('forbidden', `your organisation allows a sign-in to a tool to last ${rules.lifetime.maxGrantDays} days: sign in to it again`, {
      code: 'developer.lifetime_exceeded', details: { maxDays: rules.lifetime.maxGrantDays },
    });
  }
}

export function addressRefusal(): AppError {
  return new AppError('forbidden', 'this credential may not be used from this address: an admin sets the addresses allowed in Settings, Developer Mode', {
    code: 'developer.ip_not_allowed',
  });
}

/** Refused when the caller's address is outside the organisation's list or the credential's own. */
export function requireAddress(rules: DeveloperRules, credentialRanges: readonly string[], address: string | undefined): void {
  if (!addressAllowed(address, [rules.ipAllow, credentialRanges])) throw addressRefusal();
}

/** What the gateway enforces for a session. */
export const controlsOf = (rules: DeveloperRules, credentialRanges: readonly string[]): DeveloperControls => ({
  requestsPerMinute: rules.requestsPerMinute, concurrent: rules.concurrent, ipAllow: rules.ipAllow, credentialIpAllow: [...credentialRanges],
});

/** An allow-list as it is saved: each entry its network, once each; refused naming the first that is neither address nor range. */
export function rangesOf(list: readonly string[]): string[] {
  const result = normaliseCidrs(list);
  if ('invalid' in result) {
    throw new AppError('validation', `${result.invalid.slice(0, 50)} is not an IP address or a range such as 203.0.113.0/24`, {
      code: 'developer.address_invalid', details: { entry: result.invalid.slice(0, 50) },
    });
  }
  return result.ranges;
}

// ----------------------------------------------------------------------------- reading and changing

function viewOf(rules: DeveloperRules, row: DeveloperPolicy | undefined, updatedByName: string | null): DeveloperPolicyView {
  return {
    requestsPerMinute: rules.requestsPerMinute, concurrent: rules.concurrent, budget: rules.budget, scopes: rules.scopes,
    lifetime: rules.lifetime, ipAllow: rules.ipAllow,
    updatedAt: row?.updatedAt ?? null, updatedByName, version: row?.version ?? 0,
  };
}

export async function readPolicy(deps: AuthDeps, ctx: HandlerContext): Promise<{ policy: DeveloperPolicyView }> {
  if (ctx.request.membershipId === undefined || (!await holds(deps, ctx, 'developer.use') && !await holds(deps, ctx, 'developer.manage'))) {
    throw new AppError('forbidden', 'Developer Mode\'s controls are for people with Developer Mode or who manage it', {
      code: 'auth.not_permitted', details: { permission: 'developer.use' },
    });
  }
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await developerPolicyRepo.findByOrganisationId(db, ctx.request.organisationId!);
    const name = row === undefined ? null : await developerCredentialRepo.ownerName(db, row.updatedBy);
    return { policy: viewOf(rulesOf(row), row, name) };
  }, { readOnly: true });
}

const invalid = (message: string, field: string): AppError =>
  new AppError('validation', message, { code: 'developer.policy_invalid', details: { field } });

/** The rules a change asks for, checked: each finer limit within the coarser one, rotation within the lifetime. */
function rulesFrom(change: DeveloperPolicyChange): DeveloperRules {
  const { requestsPerMinute: rpm, concurrent, budget, lifetime } = change;
  const within = (finer: number | null, coarser: number | null) => finer === null || coarser === null || finer <= coarser;
  if (!within(rpm.person, rpm.organisation)) throw invalid('a person\'s requests per minute cannot be more than the organisation\'s', 'requestsPerMinute.person');
  if (!within(rpm.credential, rpm.person)) throw invalid('a credential\'s requests per minute cannot be more than a person\'s', 'requestsPerMinute.credential');
  if (!within(concurrent.credential, concurrent.person)) throw invalid('a credential\'s concurrency cannot be more than a person\'s', 'concurrent.credential');
  if (!within(budget.credentialTokens, budget.personTokens)) throw invalid('a credential\'s budget cannot be more than a person\'s', 'budget.credentialTokens');
  if (!within(budget.credentialSimulations, budget.personSimulations)) {
    throw invalid('a credential\'s simulation budget cannot be more than a person\'s', 'budget.credentialSimulations');
  }
  if (lifetime.rotationDays !== null && lifetime.rotationDays > lifetime.maxCredentialDays) {
    throw invalid('rotation must be due within a credential\'s longest lifetime', 'lifetime.rotationDays');
  }
  return {
    requestsPerMinute: rpm, concurrent, budget, lifetime,
    scopes: {
      credential: [...change.scopes.credential], application: [...change.scopes.application],
      firstParty: [...change.scopes.firstParty], registered: [...change.scopes.registered],
    },
    ipAllow: rangesOf(change.ipAllow),
  };
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/** What changed, for the audit event: each limit's new value ('none' for no limit); counts for scopes and addresses. */
function changesBetween(before: DeveloperRules, after: DeveloperRules): Record<string, string | number> {
  const changed: Record<string, string | number> = {};
  const limit = (key: string, a: number | string | null, b: number | string | null) => { if (a !== b) changed[key] = b ?? 'none'; };
  limit('requests_per_minute_organisation', before.requestsPerMinute.organisation, after.requestsPerMinute.organisation);
  limit('requests_per_minute_person', before.requestsPerMinute.person, after.requestsPerMinute.person);
  limit('requests_per_minute_credential', before.requestsPerMinute.credential, after.requestsPerMinute.credential);
  limit('concurrent_per_person', before.concurrent.person, after.concurrent.person);
  limit('concurrent_per_credential', before.concurrent.credential, after.concurrent.credential);
  limit('budget_period', before.budget.period, after.budget.period);
  limit('budget_tokens_person', before.budget.personTokens, after.budget.personTokens);
  limit('budget_tokens_credential', before.budget.credentialTokens, after.budget.credentialTokens);
  limit('budget_simulations_person', before.budget.personSimulations, after.budget.personSimulations);
  limit('budget_simulations_credential', before.budget.credentialSimulations, after.budget.credentialSimulations);
  limit('budget_action', before.budget.atLimit, after.budget.atLimit);
  limit('max_credential_days', before.lifetime.maxCredentialDays, after.lifetime.maxCredentialDays);
  limit('max_grant_days', before.lifetime.maxGrantDays, after.lifetime.maxGrantDays);
  limit('rotation_days', before.lifetime.rotationDays, after.lifetime.rotationDays);
  limit('max_job_minutes', before.lifetime.maxJobMinutes, after.lifetime.maxJobMinutes);
  const scopeKeys: Record<DeveloperClientKind, string> = {
    credential: 'credential_scopes', application: 'application_scopes', firstParty: 'first_party_scopes', registered: 'registered_scopes',
  };
  for (const kind of Object.keys(scopeKeys) as DeveloperClientKind[]) {
    if (!sameSet(before.scopes[kind], after.scopes[kind])) changed[scopeKeys[kind]] = after.scopes[kind].length;
  }
  if (!sameSet(before.ipAllow, after.ipAllow)) changed['address_ranges'] = after.ipAllow.length;
  return changed;
}

export async function updatePolicy(deps: AuthDeps, ctx: HandlerContext, change: DeveloperPolicyChange): Promise<{ policy: DeveloperPolicyView }> {
  const membershipId = await demand(deps, ctx, 'developer.manage');
  const organisationId = ctx.request.organisationId!;
  const rules = rulesFrom(change);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await developerPolicyRepo.findByOrganisationId(db, organisationId);
    if ((row?.version ?? 0) !== change.version) {
      throw new AppError('conflict', 'someone changed Developer Mode\'s controls since you opened them: look again, then make your change', {
        code: 'developer.policy_changed', details: { version: row?.version ?? 0 },
      });
    }
    const before = rulesOf(row);
    const changed = changesBetween(before, rules);
    if (Object.keys(changed).length === 0) return { policy: viewOf(before, row, row === undefined ? null : await developerCredentialRepo.ownerName(db, row.updatedBy)) };
    const columns = {
      requestsPerMinuteOrganisation: rules.requestsPerMinute.organisation, requestsPerMinutePerson: rules.requestsPerMinute.person,
      requestsPerMinuteCredential: rules.requestsPerMinute.credential, concurrentPerPerson: rules.concurrent.person,
      concurrentPerCredential: rules.concurrent.credential, budgetPeriod: rules.budget.period,
      budgetTokensPerson: rules.budget.personTokens === null ? null : String(rules.budget.personTokens),
      budgetTokensCredential: rules.budget.credentialTokens === null ? null : String(rules.budget.credentialTokens),
      budgetSimulationsPerson: rules.budget.personSimulations, budgetSimulationsCredential: rules.budget.credentialSimulations,
      budgetAction: rules.budget.atLimit, credentialScopes: rules.scopes.credential, applicationScopes: rules.scopes.application,
      firstPartyScopes: rules.scopes.firstParty, registeredScopes: rules.scopes.registered, maxCredentialDays: rules.lifetime.maxCredentialDays,
      maxGrantDays: rules.lifetime.maxGrantDays, rotationDays: rules.lifetime.rotationDays, maxJobMinutes: rules.lifetime.maxJobMinutes,
      ipAllow: rules.ipAllow, updatedBy: membershipId,
    };
    const saved = row === undefined
      ? await developerPolicyRepo.insert(db, { organisationId, ...columns })
      : (await developerPolicyRepo.update(db, organisationId, { ...columns, version: row.version + 1 }))!;
    await recordAuthEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'developer_policy_changed', membershipId,
      detail: { ...changed, version: saved.version },
    });
    return { policy: viewOf(rulesOf(saved), saved, await developerCredentialRepo.ownerName(db, membershipId)) };
  });
}
