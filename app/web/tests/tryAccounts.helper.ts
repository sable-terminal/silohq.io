// People's own accounts for `npm run try` (tryLocally.script.ts), read from tryAccounts.local.json
// beside this file, which is not committed because it holds passwords. Each is an organisation of
// its own beside acme, on Enterprise as a countersigned contract leaves one (billing's activation,
// contracts.service.ts, does not run here): the active contract, its entitlement with Enterprise's
// capabilities and no limit on connections, its seats with one assigned to the person, and their
// allowances for the month in full. The person is the organisation's super admin, with their
// address already confirmed and their job title, as a completed sign-up leaves them.
//
// tryAccounts.local.json is a list of:
//   { "organisation": { "name": "Silo", "slug": "silo" },
//     "person": { "firstName": "…", "lastName": "…", "email": "…", "jobTitle": "…", "password": "…" },
//     "contract": { "seats": 25, "tokensPerSeat": 5000, "simulationsPerSeat": 50 } }   (contract optional)

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { grantAllowance } from '../../server/src/contracts/metering/allowance.contract.ts';
import { login } from '../../server/src/contracts/auth/session.contract.ts';
import { provisionOrganisation } from '../../server/src/db/scripts/provision.script.ts';
import { withTransaction } from '../../server/src/infra/postgres.infra.ts';
import {
  contractRepo, entitlementRepo, seatRepo, simulationAllowanceRepo, tokenAllowanceRepo,
} from '../../server/src/repos/billing/index.repo.ts';
import { membershipRepo, organisationRepo, userRepo } from '../../server/src/repos/iam/index.repo.ts';
import { operatorRepo } from '../../server/src/repos/platform/index.repo.ts';
import { ENTERPRISE_CAPABILITIES } from '../../server/src/services/billing/plans.service.ts';
import { uuidv7 } from '../../server/src/utils/id.util.ts';
import { CELL_ID } from '../../server/tests/db/fixtures.helper.ts';
import type { startRecognitionCell } from '../../server/tests/services/recognition.helper.ts';

// SILO_TRY_ACCOUNTS_FILE: another list (a second Silo with accounts of its own).
export const ACCOUNTS_FILE = process.env['SILO_TRY_ACCOUNTS_FILE'] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'tryAccounts.local.json');

export interface TryAccount {
  organisation: { name: string; slug: string };
  person: { firstName: string; lastName: string; email: string; jobTitle?: string; password: string };
  contract?: { seats?: number; tokensPerSeat?: number; simulationsPerSeat?: number };
}

export interface Seeded { slug: string; email: string; name: string; seats: number }

const GIB = 1024 ** 3;

function check(value: unknown, at: number): TryAccount {
  const problem = (what: string) => new Error(`${ACCOUNTS_FILE}, account ${at + 1}: ${what}`);
  const a = value as Partial<TryAccount> | null;
  const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  if (a === null || typeof a !== 'object') throw problem('not an object');
  if (!text(a.organisation?.name)) throw problem('organisation.name is required');
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(a.organisation?.slug ?? '')) throw problem('organisation.slug: lower-case letters, digits and hyphens');
  for (const key of ['firstName', 'lastName', 'email', 'password'] as const) if (!text(a.person?.[key])) throw problem(`person.${key} is required`);
  if (!a.person!.email.includes('@')) throw problem('person.email is not an address');
  const whole = (v: unknown, min: number, max: number) => v === undefined || (Number.isInteger(v) && (v as number) >= min && (v as number) <= max);
  if (!whole(a.contract?.seats, 1, 10_000) || !whole(a.contract?.tokensPerSeat, 0, 1_000_000) || !whole(a.contract?.simulationsPerSeat, 0, 1_000)) {
    throw problem('contract: seats 1 to 10,000, tokensPerSeat 0 to 1,000,000, simulationsPerSeat 0 to 1,000');
  }
  return a as TryAccount;
}

/** The accounts in tryAccounts.local.json; none when there is no such file. */
export function readAccounts(): TryAccount[] {
  if (!existsSync(ACCOUNTS_FILE)) return [];
  const parsed: unknown = JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`${ACCOUNTS_FILE}: a list of accounts`);
  return parsed.map(check);
}

/**
 * Creates each account in the running cell, as Enterprise. One whose organisation is already there
 * (Silo keeps its data between runs) is left as its people have made it.
 */
export async function seedAccounts(r: Awaited<ReturnType<typeof startRecognitionCell>>, accounts: TryAccount[]): Promise<Seeded[]> {
  const seeded: Seeded[] = [];
  for (const account of accounts) {
    const seats = account.contract?.seats ?? 25;
    const there = await withTransaction(r.cell.migrate, {}, (db) => organisationRepo.findBySlug(db, account.organisation.slug));
    if (there !== undefined) {
      seeded.push({ slug: account.organisation.slug, email: account.person.email, name: `${account.person.firstName} ${account.person.lastName}`, seats });
      continue;
    }
    const tokensPerSeat = account.contract?.tokensPerSeat ?? 5_000;
    const simulationsPerSeat = account.contract?.simulationsPerSeat ?? 50;
    // 4% of a month's tokens a day, as Business's limit is reckoned (D301).
    const dailyTokenLimit = Math.max(20, Math.round(tokensPerSeat / 25));
    const { person, organisation } = account;
    const created = await withTransaction(r.cell.migrate, {}, async (db) => {
      const made = await provisionOrganisation(db, {
        slug: organisation.slug, name: organisation.name, email: person.email, firstName: person.firstName, lastName: person.lastName,
        password: person.password, cellId: CELL_ID, plan: 'enterprise', timeZone: 'Europe/London',
      }, { ARGON2_MEMORY_KIB: '1024', ARGON2_PASSES: '1' });
      const now = new Date().toISOString();
      await userRepo.update(db, made.userId, { emailVerifiedAt: now });
      if (person.jobTitle !== undefined) await membershipRepo.update(db, made.membershipId, { jobTitle: person.jobTitle });

      // The member of staff who quoted and countersigned it.
      const operator = await operatorRepo.insert(db, {
        id: uuidv7(), idpSubject: `try-${organisation.slug}`, displayName: 'Silo staff (local)', clearance: 'sc', ukResident: true,
      });
      const start = now.slice(0, 10);
      const end = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
      const contract = await contractRepo.insert(db, {
        id: uuidv7(), organisationId: made.organisationId, status: 'active', platformFee: '0', seatCount: seats, seatRate: '0',
        tokenAllocation: String(tokensPerSeat), dailyTokenLimit, simulationAllocation: simulationsPerSeat,
        storageIncludedBytes: String(100 * GIB), capabilities: ['sso', 'scim', 'custom_roles'], termStart: start, termEnd: end,
        paymentTerms: 'Net 30', signedBy: `${person.firstName} ${person.lastName}`, countersignedAt: now, countersignedBy: operator.id,
        createdBy: operator.id,
      });
      await entitlementRepo.insertEffectiveNow(db, {
        id: uuidv7(), organisationId: made.organisationId, seats, tokensPerSeatPeriod: tokensPerSeat, simulationsPerSeatPeriod: simulationsPerSeat,
        dailyTokenLimit, storageIncludedBytes: contract.storageIncludedBytes,
        capabilities: [...contract.capabilities, ...ENTERPRISE_CAPABILITIES], source: 'contract', subscriptionId: null, contractId: contract.id,
        connectionsLimit: null, liveObjectsLimit: null,
      });
      for (let n = 0; n < seats; n++) {
        await seatRepo.insert(db, {
          id: uuidv7(), organisationId: made.organisationId, contractId: contract.id, planTier: 'enterprise',
          ...(n === 0 ? { membershipId: made.membershipId, status: 'assigned' as const } : {}),
        });
      }
      // No scope: as a new organisation, its first is made where it is first needed.
      return made;
    });

    // The month's allowances as metering grants them on a seat's assignment, then raised to the
    // whole month: a first grant is prorated to what is left of it.
    const session = await r.gateway.call(login, { body: { organisationSlug: organisation.slug, email: person.email, password: person.password } });
    const granted = await r.cell.client('auth').call(grantAllowance, { body: { membershipId: created.membershipId } },
      { request: { organisationId: created.organisationId, membershipId: created.membershipId, sessionId: session.sessionId } });
    await withTransaction(r.cell.migrate, {}, async (db) => {
      await tokenAllowanceRepo.raiseCurrent(db, created.organisationId, tokensPerSeat - granted.tokens.granted, dailyTokenLimit);
      await simulationAllowanceRepo.raiseCurrent(db, created.organisationId, simulationsPerSeat - granted.simulations.granted);
    });
    seeded.push({ slug: organisation.slug, email: person.email, name: `${person.firstName} ${person.lastName}`, seats });
  }
  return seeded;
}
