// Enterprise enquiries (decision 2026-11-27): Enterprise is on contract, so the sign-up page
// sends an enquiry rather than a sale. See contracts/admin-portal/enterpriseEnquiry.contract.ts.
//
// - Anyone may send one, before any organisation exists: limited per client address and per
//   email address, each a keyed hash in redis-data (never the address itself), as sign-in is.
// - The person's own words only: a message matching a record-value pattern is refused, naming
//   the kinds matched, never the text (spec 8.5), as support tickets are.
// - Staff holding contracts.quote list them, newest first, and mark each contacted or closed;
//   each change is a version, so two members of staff never overwrite each other.
// - A closed enquiry is deleted a year after it closed: it holds a person's contact details and
//   nothing else needs it once the conversation is over.
// - The sovereign build has no self-serve sign-up, and so no enquiries.

import { randomInt } from 'node:crypto';
import type { EnquiryNeed, EnquiryStatus, EnquiryView } from '../../contracts/admin-portal/enterpriseEnquiry.contract.ts';
import { rateLimitKeys } from '../../infra/keyspaces.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { EnterpriseEnquiry } from '../../models/platform/enterpriseEnquiry.model.ts';
import { enterpriseEnquiryRepo, operatorRepo } from '../../repos/platform/index.repo.ts';
import { keyedHash } from '../../utils/crypto.util.ts';
import { normaliseEmail } from '../../utils/email.util.ts';
import { AppError, fromDatabaseError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { findValuePatterns } from '../../utils/redaction.util.ts';
import { nowOf, type AdminPortalDeps, type StaffContext } from './deps.service.ts';

/** Enquiries an hour from one client address, and to one email address. */
export const ENQUIRIES_PER_ADDRESS = 5;
export const ENQUIRIES_PER_EMAIL = 3;
/** How long a closed enquiry is kept. */
export const CLOSED_ENQUIRY_DAYS = 365;

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newReference = (): string => `ENQ-${Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

const notFound = (): AppError => new AppError('not_found', 'no such enquiry', { code: 'enquiry.not_found' });

export interface EnquiryInput {
  name: string; email: string; organisationName: string; jobTitle?: string | undefined; seats?: number | undefined;
  needs: readonly EnquiryNeed[]; message?: string | undefined; client?: { address?: string | undefined } | undefined;
}

export function createEnterpriseEnquiries(deps: AdminPortalDeps, identifierKey: Buffer) {
  const control = deps.databases.pool('control');

  async function limit(name: string, subject: Buffer, max: number): Promise<void> {
    const key = rateLimitKeys.key({ subject: subject.toString('hex'), limit: name });
    if (await deps.data.increment(rateLimitKeys, key, 1, { ttlSeconds: 3600 }) > max) {
      throw new AppError('rate_limited', 'too many enquiries; wait an hour and try again', {
        code: `enquiry.rate_limited.${name}`, retryAfterSeconds: 3600, details: { limit: max },
      });
    }
  }

  async function viewOf(db: Parameters<typeof operatorRepo.findById>[0], e: EnterpriseEnquiry): Promise<EnquiryView> {
    const handler = e.handledByOperatorId === null ? undefined : await operatorRepo.findById(db, e.handledByOperatorId);
    return {
      reference: e.reference, name: e.name, email: e.email, organisationName: e.organisationName, jobTitle: e.jobTitle, seats: e.seats,
      needs: e.needs as EnquiryNeed[], message: e.message, status: e.status, handledByName: handler?.displayName ?? null,
      handledAt: e.handledAt, closedAt: e.closedAt, createdAt: e.createdAt, version: e.version,
    };
  }

  return {
    async submit(input: EnquiryInput, correlationId: string): Promise<{ reference: string }> {
      if (deps.cell.sovereign) {
        throw new AppError('forbidden', 'the sovereign deployment is on contract: there is no sign-up here to enquire from', {
          code: 'enquiry.unavailable',
        });
      }
      if (input.client?.address !== undefined) await limit('enquiry_address', keyedHash(identifierKey, 'client_address', input.client.address), ENQUIRIES_PER_ADDRESS);
      await limit('enquiry_email', keyedHash(identifierKey, 'email', normaliseEmail(input.email)), ENQUIRIES_PER_EMAIL);
      if (input.message !== undefined) {
        const kinds = findValuePatterns(input.message);
        if (kinds.length > 0) {
          throw new AppError('validation', `the message looks like it holds ${kinds.join(', ')}: say what you need without the data itself`, {
            code: 'enquiry.values_refused', details: { kinds: kinds.join(', ') },
          });
        }
      }
      // A reference already taken (one in a trillion) is drawn again.
      for (let attempt = 0; ; attempt++) {
        const reference = newReference();
        try {
          await inTransaction(control, {}, (db) => enterpriseEnquiryRepo.insert(db, {
            id: uuidv7(), reference, name: input.name, email: normaliseEmail(input.email), organisationName: input.organisationName,
            jobTitle: input.jobTitle ?? null, seats: input.seats ?? null, needs: [...new Set(input.needs)], message: input.message ?? null,
          }));
          deps.logger.info('an Enterprise enquiry arrived', { event: 'enterprise_enquiry.received', resourceType: 'enterprise_enquiry', resourceId: reference, correlationId });
          return { reference };
        } catch (error) {
          if (attempt < 3 && fromDatabaseError(error).category === 'conflict') continue;
          throw error;
        }
      }
    },

    async list(_ctx: StaffContext, query: { status?: EnquiryStatus | undefined; limit: number }): Promise<{ enquiries: EnquiryView[] }> {
      return inTransaction(control, {}, async (db) => {
        const rows = await enterpriseEnquiryRepo.queue(db, query.status, query.limit);
        return { enquiries: await Promise.all(rows.map((e) => viewOf(db, e))) };
      }, { readOnly: true });
    },

    async update(ctx: StaffContext, reference: string, body: { status: 'contacted' | 'closed'; version: number }): Promise<EnquiryView> {
      return inTransaction(control, {}, async (db) => {
        const e = await enterpriseEnquiryRepo.lockByReference(db, reference);
        if (e === undefined) throw notFound();
        if (e.version !== body.version) {
          throw new AppError('conflict', 'the enquiry changed since you read it: read it again', { code: 'enquiry.stale' });
        }
        if (e.status === 'closed') throw new AppError('conflict', 'the enquiry is closed', { code: 'enquiry.closed' });
        const at = nowOf(deps).toISOString();
        const saved = await enterpriseEnquiryRepo.update(db, e.id, {
          status: body.status, handledByOperatorId: ctx.staff.operator.id, handledAt: at, closedAt: body.status === 'closed' ? at : null,
          version: e.version + 1,
        });
        deps.logger.info('an Enterprise enquiry moved on', {
          event: 'enterprise_enquiry.updated', resourceType: 'enterprise_enquiry', resourceId: reference, outcome: body.status,
          correlationId: ctx.correlationId,
        });
        return viewOf(db, saved!);
      });
    },

    /** Deletes enquiries closed more than a year ago; how many. */
    async purge(): Promise<number> {
      const before = new Date(nowOf(deps).getTime() - CLOSED_ENQUIRY_DAYS * 86_400_000).toISOString();
      return inTransaction(control, {}, (db) => enterpriseEnquiryRepo.purgeClosedBefore(db, before));
    },
  };
}

export type EnterpriseEnquiries = ReturnType<typeof createEnterpriseEnquiries>;
