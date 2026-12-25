// Security keys the admin portal checks itself (ADMIN_PORTAL_KEY_CHECK=portal; D-50, ENG-750), for a staff provider
// whose tokens do not say how the person signed in, as Google Workspace's do not. Strong authentication is then ours
// to perform: a staff session exists only once one of the member of staff's own keys answers, bound to the portal's
// origin, after the provider has named them.
//
// - The step: the provider's answer settles who the person is and what their groups let them do. That is held, under
//   a step token the browser keeps, for five minutes; the key's answer is checked against it and used once.
// - Keys: WebAuthn by @simplewebauthn/server (challenge used once, origin, relying party, user presence, signature).
//   The public key and counter are kept, never a secret; an assertion moves the counter forward with a compare-and-set,
//   so a replayed or cloned key shows itself.
// - Enrolment: a first key, or a replacement for a lost one, needs a one-time code. Another member of staff who holds
//   staff.manage issues it, never for themselves; the first member of staff's comes from the admin portal's script
//   (src/scripts/staffKeys.script.ts). A new code revokes the last; it is used once, within
//   ADMIN_PORTAL_KEY_ENROLMENT_HOURS. Signed in, a member of staff adds more keys (a spare) and removes one while
//   another remains; staff.manage removes all of someone's keys when they are lost.
// - Not tenant data: each change is logged, as the operator directory's are.

import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { StaffCapability } from '../../contracts/admin-portal/capability.contract.ts';
import { staffKeyChallengeKeys, staffKeyStepKeys } from '../../infra/keyspaces.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Operator } from '../../models/platform/operator.model.ts';
import type { OperatorKey } from '../../models/platform/operatorKey.model.ts';
import { operatorKeyEnrolmentRepo, operatorKeyRepo, operatorRepo } from '../../repos/platform/index.repo.ts';
import { base64url, randomBytes, sha256 } from '../../utils/crypto.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { base32Encode } from '../../utils/totp.util.ts';
import { nowOf, type AdminPortalDeps, type Staff, type StaffContext } from './deps.service.ts';

const STEP_SECONDS = 300;
const MAX_ATTEMPTS = 5;
const RP_NAME = 'Silo admin portal';

export interface KeyStep { token: string; enrol: boolean; expiresAt: string }

export interface StaffKeyView { id: string; name: string; transports: string[]; createdAt: string; lastUsedAt: string | null }

const hex = (b: Buffer): string => b.toString('hex');
const stepKey = (token: string) => staffKeyStepKeys.key({ stepHash: hex(sha256(Buffer.from(`silo.staff.key-step.v1\u0000${token}`, 'utf8'))) });
const credentialIdOf = (key: OperatorKey): string => key.credentialId.toString('base64url');
const viewOf = (key: OperatorKey): StaffKeyView => ({
  id: key.id, name: key.name, transports: key.transports, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt,
});

const stepExpired = (): AppError =>
  new AppError('unauthenticated', 'this sign-in has expired or was already used; start again', { code: 'staff.sign_in_invalid' });
const keyRefused = (): AppError =>
  new AppError('unauthenticated', 'the security key\'s answer could not be verified; start again', { code: 'staff.key_refused' });
const codeRefused = (): AppError =>
  new AppError('unauthenticated', 'that enrolment code is not right, was already used or has expired; ask for a new one', { code: 'staff.key_enrolment_invalid' });

/** A code a person can read out or paste: four groups of five letters and digits (100 bits). */
function newCode(): string {
  return base32Encode(randomBytes(13)).slice(0, 20).match(/.{5}/g)!.join('-');
}

/** A code as typed, without its dashes or spaces, in upper case: what is hashed. */
const normalisedCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase();
const codeHashOf = (code: string): Buffer => sha256(Buffer.from(`silo.staff.key-enrolment.v1\u0000${normalisedCode(code)}`, 'utf8'));

/**
 * Issues a member of staff a one-time code to enrol a security key, revoking any code they had. `issuedBy` is the
 * member of staff who issued it, or null for the admin portal's script.
 */
export async function issueKeyEnrolmentCode(db: Queryable, input: { operatorId: string; issuedBy: string | null; hours: number; now: Date })
  : Promise<{ code: string; expiresAt: string }> {
  const code = newCode();
  const expiresAt = new Date(input.now.getTime() + input.hours * 3_600_000).toISOString();
  await operatorKeyEnrolmentRepo.revokeLive(db, input.operatorId);
  await operatorKeyEnrolmentRepo.insert(db, {
    id: uuidv7(), operatorId: input.operatorId, codeHash: codeHashOf(code), issuedBy: input.issuedBy, issuedAt: input.now.toISOString(), expiresAt,
  });
  return { code, expiresAt };
}

/**
 * The admin portal's script (src/scripts/staffKeys.script.ts): the cell's first member of staff, while no other is
 * active, with their code; or a new code for an active member of staff when nobody who holds staff.manage can issue one.
 */
export async function issueKeyEnrolmentByScript(db: Queryable, input: {
  first?: { displayName: string; clearance: Operator['clearance']; ukResident: boolean } | undefined;
  idpSubject: string; hours: number; now: Date;
}): Promise<{ operator: Operator; code: string; expiresAt: string }> {
  let operator: Operator | undefined;
  if (input.first !== undefined) {
    const active = (await operatorRepo.list(db, { limit: 500 })).filter((o) => o.status === 'active');
    if (active.length > 0) throw new AppError('conflict', 'there is already an active member of staff: they add others and issue codes in the console', { code: 'staff.not_first' });
    operator = await operatorRepo.insert(db, {
      id: uuidv7(), idpSubject: input.idpSubject, displayName: input.first.displayName, clearance: input.first.clearance, ukResident: input.first.ukResident,
    });
  } else {
    operator = await operatorRepo.findByIdpSubject(db, input.idpSubject);
    if (operator === undefined || operator.status !== 'active') throw new AppError('not_found', 'no active member of staff has that identity', { code: 'staff.operator_not_found' });
  }
  return { operator, ...await issueKeyEnrolmentCode(db, { operatorId: operator.id, issuedBy: null, hours: input.hours, now: input.now }) };
}

export function createStaffKeys(deps: AdminPortalDeps, admit: {
  /** The operator, if they may still sign in here now. */
  operator(operatorId: string): Promise<Operator>;
  /** The staff session for an operator whose key answered. */
  establish(operator: Operator, capabilities: StaffCapability[], correlationId: string): Promise<{ token: string; staff: Staff }>;
}) {
  const control = deps.databases.pool('control');
  const rp = (): { origin: string; rpID: string } => {
    const origin = deps.config.publicOrigin;
    if (origin === undefined) throw new AppError('configuration', 'security keys need the portal\'s public origin (ADMIN_PORTAL_PUBLIC_ORIGIN)', { code: 'staff.idp_unconfigured' });
    return { origin, rpID: new URL(origin).hostname };
  };
  const keysOf = (operatorId: string): Promise<OperatorKey[]> =>
    inTransaction(control, {}, (db) => operatorKeyRepo.listForOperator(db, operatorId), { readOnly: true });
  // Who issued a code is kept on its row (issued_by); the log says what changed, for whom.
  const log = (event: string, operatorId: string, correlationId: string): void => {
    deps.logger.info('staff security keys changed', { event, resourceType: 'operator', resourceId: operatorId, correlationId });
  };

  const registrationOptions = async (operator: Operator, keys: OperatorKey[]) => generateRegistrationOptions({
    rpName: RP_NAME, rpID: rp().rpID, userName: operator.displayName, userDisplayName: operator.displayName,
    userID: Buffer.from(operator.id.replaceAll('-', ''), 'hex'), attestationType: 'none',
    excludeCredentials: keys.map((k) => ({ id: credentialIdOf(k) })),
    authenticatorSelection: { residentKey: 'discouraged', userVerification: 'preferred', authenticatorAttachment: 'cross-platform' },
  });

  const verifyNewKey = async (response: RegistrationResponseJSON, expectedChallenge: string) => {
    const { origin, rpID } = rp();
    let verified: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verified = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
    } catch {
      throw keyRefused();
    }
    if (!verified.verified) throw keyRefused();
    return verified.registrationInfo.credential;
  };

  const insertKey = async (db: Queryable, operatorId: string, credential: Awaited<ReturnType<typeof verifyNewKey>>, name: string): Promise<OperatorKey> => {
    try {
      return await operatorKeyRepo.insert(db, {
        id: uuidv7(), operatorId, credentialId: Buffer.from(credential.id, 'base64url'), publicKey: Buffer.from(credential.publicKey),
        signCount: String(credential.counter), transports: credential.transports ?? [], name,
      });
    } catch (error) {
      if (error instanceof AppError && error.category === 'conflict') {
        throw new AppError('conflict', 'this security key is already registered', { code: 'staff.key_already_registered' });
      }
      throw error;
    }
  };

  return {
    /** After the provider's answer: the step the browser finishes with a key. */
    async begin(operator: Operator, capabilities: StaffCapability[]): Promise<KeyStep> {
      const token = base64url(randomBytes(32));
      await deps.data.put(staffKeyStepKeys, stepKey(token), { operatorId: operator.id, capabilities, attempts: 0 }, { ttlSeconds: STEP_SECONDS });
      const keys = await keysOf(operator.id);
      return { token, enrol: keys.length === 0, expiresAt: new Date(nowOf(deps).getTime() + STEP_SECONDS * 1000).toISOString() };
    },

    /**
     * The key's ceremony for a step: an assertion by one of the member of staff's keys; or, with an enrolment code, a new
     * key's registration (a first key, or one to replace a lost key).
     */
    async options(input: { token: string; enrolmentCode?: string | undefined })
      : Promise<{ ceremony: 'assert' | 'register'; options: Record<string, unknown> & { challenge: string } }> {
      const key = stepKey(input.token);
      const step = await deps.data.read(staffKeyStepKeys, key);
      if (step === undefined) throw stepExpired();
      const operator = await admit.operator(step.operatorId);
      const keys = await keysOf(operator.id);
      if (input.enrolmentCode === undefined) {
        if (keys.length === 0) {
          throw new AppError('validation', 'you have no security key here yet: enter the enrolment code a colleague gave you', { code: 'staff.key_enrolment_needed' });
        }
        const options = await generateAuthenticationOptions({ rpID: rp().rpID, allowCredentials: keys.map((k) => ({ id: credentialIdOf(k) })), userVerification: 'preferred' });
        await deps.data.put(staffKeyStepKeys, key, { ...step, ceremony: 'assert', challenge: options.challenge }, { ttlSeconds: STEP_SECONDS });
        return { ceremony: 'assert', options: options as unknown as Record<string, unknown> & { challenge: string } };
      }
      const enrolment = await inTransaction(control, {}, (db) => operatorKeyEnrolmentRepo.findByCodeHash(db, codeHashOf(input.enrolmentCode!)), { readOnly: true });
      const live = enrolment !== undefined && enrolment.operatorId === operator.id && enrolment.usedAt === null && enrolment.revokedAt === null
        && Date.parse(enrolment.expiresAt) > nowOf(deps).getTime();
      if (!live) {
        const attempts = step.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) await deps.data.remove(staffKeyStepKeys, key);
        else await deps.data.put(staffKeyStepKeys, key, { ...step, attempts }, { ttlSeconds: STEP_SECONDS });
        throw codeRefused();
      }
      const options = await registrationOptions(operator, keys);
      await deps.data.put(staffKeyStepKeys, key, { ...step, ceremony: 'register', challenge: options.challenge, enrolmentId: enrolment.id }, { ttlSeconds: STEP_SECONDS });
      return { ceremony: 'register', options: options as unknown as Record<string, unknown> & { challenge: string } };
    },

    /** The key's answer: checked, the step used, and the staff session established. */
    async finish(input: { token: string; response: Record<string, unknown>; name?: string | undefined }, correlationId: string) {
      const key = stepKey(input.token);
      const step = await deps.data.read(staffKeyStepKeys, key);
      // Used once: only the caller whose removal took it goes on.
      if (step === undefined || await deps.data.remove(staffKeyStepKeys, key) !== 1) throw stepExpired();
      if (step.challenge === undefined || step.ceremony === undefined) throw stepExpired();
      const operator = await admit.operator(step.operatorId);
      const capabilities = step.capabilities as StaffCapability[];

      if (step.ceremony === 'register') {
        const credential = await verifyNewKey(input.response as unknown as RegistrationResponseJSON, step.challenge);
        await inTransaction(control, {}, async (db) => {
          if (step.enrolmentId === undefined || !await operatorKeyEnrolmentRepo.use(db, step.enrolmentId, operator.id)) throw codeRefused();
          await insertKey(db, operator.id, credential, input.name ?? 'Security key');
        });
        log('staff.key_enrolled', operator.id, correlationId);
        return admit.establish(operator, capabilities, correlationId);
      }

      const response = input.response as unknown as AuthenticationResponseJSON;
      const found = (await keysOf(operator.id)).find((k) => credentialIdOf(k) === response.id);
      if (found === undefined) throw keyRefused();
      const { origin, rpID } = rp();
      let verified: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
      try {
        verified = await verifyAuthenticationResponse({
          response, expectedChallenge: step.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
          credential: { id: credentialIdOf(found), publicKey: new Uint8Array(found.publicKey), counter: Number(found.signCount),
            transports: found.transports as AuthenticatorTransport[] },
        });
      } catch {
        throw keyRefused();
      }
      if (!verified.verified) throw keyRefused();
      const moved = await inTransaction(control, {}, (db) =>
        operatorKeyRepo.acceptCounter(db, found.id, Number(found.signCount), verified.authenticationInfo.newCounter));
      if (!moved) {
        deps.logger.warn('a staff security key answered with a counter that did not move forward', { event: 'staff.key_counter', resourceType: 'operator', resourceId: operator.id, correlationId });
        throw keyRefused();
      }
      return admit.establish(operator, capabilities, correlationId);
    },

    // --------------------------------------------------------------------- signed in: the member of staff's own keys

    async list(ctx: StaffContext): Promise<{ keys: StaffKeyView[] }> {
      return { keys: (await keysOf(ctx.staff.operator.id)).map(viewOf) };
    },

    async startAdding(ctx: StaffContext): Promise<{ options: Record<string, unknown> & { challenge: string } }> {
      const options = await registrationOptions(ctx.staff.operator, await keysOf(ctx.staff.operator.id));
      await deps.data.put(staffKeyChallengeKeys, staffKeyChallengeKeys.key({ sessionKey: ctx.staff.sessionKey }), { challenge: options.challenge },
        { ttlSeconds: STEP_SECONDS });
      return { options: options as unknown as Record<string, unknown> & { challenge: string } };
    },

    async add(ctx: StaffContext, input: { response: Record<string, unknown>; name: string }): Promise<StaffKeyView> {
      const key = staffKeyChallengeKeys.key({ sessionKey: ctx.staff.sessionKey });
      const held = await deps.data.read(staffKeyChallengeKeys, key);
      if (held === undefined || await deps.data.remove(staffKeyChallengeKeys, key) !== 1) {
        throw new AppError('validation', 'start adding the key again', { code: 'staff.key_challenge_missing' });
      }
      const credential = await verifyNewKey(input.response as unknown as RegistrationResponseJSON, held.challenge);
      const added = await inTransaction(control, {}, (db) => insertKey(db, ctx.staff.operator.id, credential, input.name));
      log('staff.key_added', ctx.staff.operator.id, ctx.correlationId);
      return viewOf(added);
    },

    async remove(ctx: StaffContext, keyId: string): Promise<void> {
      const outcome = await inTransaction(control, {}, (db) => operatorKeyRepo.removeIfNotLast(db, ctx.staff.operator.id, keyId));
      if (outcome === 'missing') throw new AppError('not_found', 'no such security key', { code: 'staff.key_not_found' });
      if (outcome === 'last') {
        throw new AppError('conflict', 'this is your only security key: add another before removing it', { code: 'staff.key_last' });
      }
      log('staff.key_removed', ctx.staff.operator.id, ctx.correlationId);
    },

    // --------------------------------------------------------------------- staff.manage: someone else's keys

    async issueEnrolment(ctx: StaffContext, operatorId: string): Promise<{ code: string; expiresAt: string }> {
      if (operatorId === ctx.staff.operator.id) {
        throw new AppError('forbidden', 'another member of staff issues your enrolment code', { code: 'staff.not_yourself' });
      }
      const issued = await inTransaction(control, {}, async (db) => {
        const operator = await operatorRepo.findById(db, operatorId);
        if (operator === undefined || operator.status === 'removed') throw new AppError('not_found', 'no such member of staff', { code: 'staff.operator_not_found' });
        return issueKeyEnrolmentCode(db, { operatorId, issuedBy: ctx.staff.operator.id, hours: deps.config.idp.keyEnrolmentHours, now: nowOf(deps) });
      });
      log('staff.key_enrolment_issued', operatorId, ctx.correlationId);
      return issued;
    },

    async keyCounts(operatorIds: readonly string[]): Promise<Map<string, number>> {
      return inTransaction(control, {}, (db) => operatorKeyRepo.countByOperator(db, operatorIds), { readOnly: true });
    },

    async removeAllFor(ctx: StaffContext, operatorId: string): Promise<{ removed: number }> {
      if (operatorId === ctx.staff.operator.id) {
        throw new AppError('forbidden', 'another member of staff removes your keys; remove one of your own from Your security keys', { code: 'staff.not_yourself' });
      }
      const removed = await inTransaction(control, {}, async (db) => {
        if (await operatorRepo.findById(db, operatorId) === undefined) throw new AppError('not_found', 'no such member of staff', { code: 'staff.operator_not_found' });
        await operatorKeyEnrolmentRepo.revokeLive(db, operatorId);
        return operatorKeyRepo.removeAllForOperator(db, operatorId);
      });
      log('staff.keys_removed', operatorId, ctx.correlationId);
      return { removed };
    },
  };
}

export type StaffKeys = ReturnType<typeof createStaffKeys>;
