// Closed Enterprise enquiries are deleted a year after they closed (decision 2026-11-27): they
// hold a person's contact details and nothing needs them once the conversation is over. Daily,
// and at start.

import type { Logger } from '../../infra/logger.infra.ts';
import type { Worker } from '../../infra/service.infra.ts';
import type { EnterpriseEnquiries } from '../../services/admin-portal/enterpriseEnquiries.service.ts';
import { sleep } from '../../utils/time.util.ts';

const DAY_MS = 86_400_000;

export function enquiryRetentionWorker(enquiries: EnterpriseEnquiries, logger: Logger, intervalMs = DAY_MS): Worker {
  return {
    name: 'admin-portal-enquiry-retention',
    async run(signal) {
      while (!signal.aborted) {
        try {
          const deleted = await enquiries.purge();
          if (deleted > 0) logger.info('closed Enterprise enquiries deleted', { event: 'enterprise_enquiry.purged', count: deleted });
        } catch (error) {
          logger.failure('the Enterprise enquiry retention sweep failed', error, { event: 'enterprise_enquiry.purge_failed' });
        }
        await sleep(intervalMs, signal).catch(() => undefined);
      }
    },
  };
}
