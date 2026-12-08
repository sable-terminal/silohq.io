// Receiving an enquiry: checked, kept, then the team told. It is kept before the person is answered, so an enquiry the
// person was thanked for is never lost; telling the team happens after, and is retried by the notification worker until
// it succeeds (or is listed by `npm run enquiries` if email is not set up).

import { randomUUID } from 'node:crypto';
import { log } from '../../infra/logger.infra.ts';
import type { Mailer } from '../../infra/mailer.infra.ts';
import type { Enquiry } from '../../models/enquiry.model.ts';
import type { EnquiryRepo } from '../../repos/enquiry.repo.ts';
import type { EnquiryRequest } from '../../contracts/enquiries/enquiry.contract.ts';
import { AppError, describeError } from '../../utils/errors.util.ts';

const INTEREST: Record<Enquiry['interest'], string> = { demonstration: 'A demonstration', pilot: 'A founding customer pilot', other: 'Something else' };

/** How many times telling the team is tried before an enquiry is left for `npm run enquiries`. */
export const MAX_NOTIFY_ATTEMPTS = 20;

export interface EnquiryDeps {
  repo: EnquiryRepo;
  /** Undefined: email is not set up; enquiries are kept and listed by `npm run enquiries`. */
  mailer: Mailer | undefined;
  notifyTo: string | undefined;
  limit: { count: number; windowMinutes: number };
  now?: () => Date;
}

/** The reference a person may quote: the start of the enquiry's id. */
export const referenceOf = (id: string): string => id.slice(0, 8).toUpperCase();

export function createEnquiryService(deps: EnquiryDeps) {
  const now = deps.now ?? (() => new Date());

  async function notify(enquiry: Enquiry): Promise<boolean> {
    if (deps.mailer === undefined || deps.notifyTo === undefined) return false;
    try {
      await deps.mailer.send({
        to: deps.notifyTo,
        replyTo: enquiry.email,
        subject: `Website enquiry: ${INTEREST[enquiry.interest]} (${enquiry.company})`,
        text: [
          `${INTEREST[enquiry.interest]}, from the website.`,
          '',
          `Name: ${enquiry.name}`,
          `Email: ${enquiry.email}`,
          `Organisation: ${enquiry.company}`,
          `Role: ${enquiry.role ?? 'not given'}`,
          `Industry: ${enquiry.industry ?? 'not given'}`,
          `Received: ${enquiry.receivedAt}`,
          `Reference: ${referenceOf(enquiry.id)}`,
          '',
          enquiry.message ?? '(No message.)',
        ].join('\n'),
      });
      await deps.repo.markNotified(enquiry.id, now().toISOString());
      log('info', 'enquiry.notified', { reference: referenceOf(enquiry.id) });
      return true;
    } catch (error) {
      await deps.repo.markFailed(enquiry.id, describeError(error).error).catch(() => undefined);
      log('warn', 'enquiry.notify_failed', { reference: referenceOf(enquiry.id), ...describeError(error) });
      return false;
    }
  }

  return {
    /** Keeps the enquiry and answers with its reference; a form-filling program's is answered the same and not kept. */
    async receive(input: EnquiryRequest): Promise<{ reference: string }> {
      if (input.website !== undefined && input.website.trim() !== '') return { reference: referenceOf(randomUUID()) };
      const since = new Date(now().getTime() - deps.limit.windowMinutes * 60_000).toISOString();
      if (await deps.repo.countFromEmailSince(input.email, since) >= deps.limit.count) {
        throw new AppError('rate_limited', 'we already have several enquiries from this address: we will be in touch', 'enquiry.too_many');
      }
      const id = randomUUID();
      await deps.repo.insert({
        id, receivedAt: now().toISOString(), name: input.name, email: input.email, company: input.company, role: input.role,
        interest: input.interest, message: input.message, industry: input.industry,
      });
      log('info', 'enquiry.received', { reference: referenceOf(id), interest: input.interest, industry: input.industry });
      const kept = (await deps.repo.find(id))!;
      void notify(kept);
      return { reference: referenceOf(id) };
    },

    /**
     * Tells the team of every enquiry not yet told (the worker's tick), leaving the last two minutes' to the first try
     * made when each arrived, so nobody is emailed twice. Returns how many were told.
     */
    async notifyPending(): Promise<number> {
      let told = 0;
      const settled = new Date(now().getTime() - 2 * 60_000).toISOString();
      for (const enquiry of await deps.repo.pendingNotification(MAX_NOTIFY_ATTEMPTS, settled, 50)) if (await notify(enquiry)) told += 1;
      return told;
    },
  };
}

export type EnquiryService = ReturnType<typeof createEnquiryService>;
