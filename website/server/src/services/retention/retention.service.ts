// What the website keeps, for as long as the privacy notice says (ENG-582): "For up to 24 months after our last contact
// with you, after which it is deleted." The website's only contact with someone is what it holds itself: an enquiry's is
// when it was received; a consultation's is the later of its last change and its meeting. Anything older than
// RETENTION_MONTHS (24) is deleted, rows and all; what becomes of a customer's details is their agreement's, kept elsewhere.

import type { ConsultationRepo } from '../../repos/consultation.repo.ts';
import type { EnquiryRepo } from '../../repos/enquiry.repo.ts';

export interface RetentionService {
  /** Deletes what is past its time; how many of each. */
  sweep(): Promise<{ enquiries: number; consultations: number; before: string }>;
}

/** The moment `months` calendar months before `now`, in UTC; a day that does not exist then is the month's last. */
export function monthsBefore(now: Date, months: number): Date {
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1, now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds(), now.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(now.getUTCDate(), lastDay));
  return target;
}

export function createRetentionService(deps: {
  enquiries: Pick<EnquiryRepo, 'deleteReceivedBefore'>;
  consultations: Pick<ConsultationRepo, 'deleteLastContactBefore'>;
  months: number;
  now?: () => Date;
}): RetentionService {
  return {
    async sweep() {
      const before = monthsBefore(deps.now?.() ?? new Date(), deps.months).toISOString();
      const enquiries = await deps.enquiries.deleteReceivedBefore(before);
      const consultations = await deps.consultations.deleteLastContactBefore(before);
      return { enquiries, consultations, before };
    },
  };
}
