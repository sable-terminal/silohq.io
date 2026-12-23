// Developer Mode's request history at the edge (ENG-722, docs/siloDeveloperMode.doc.md 2.7, 2.14): each request a
// developer credential makes is noted when its response finishes, and the notes go to the auth service in batches,
// about once a second or at BATCH_MAX, to be written as iam.developer_requests rows. The gateway holds no database.
//
// The history is diagnostic. A batch auth refuses or cannot be reached for is logged and dropped rather than held, so a
// long outage cannot grow the gateway's memory; a gateway that dies loses at most its unsent batch. Credits are counted
// by metering at its charge steps, never from this.

import { recordDeveloperRequests, type DeveloperRequest } from '../../contracts/auth/developerCredential.contract.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { uuidv7 } from '../../utils/id.util.ts';

const BATCH_MAX = 500;
/** Notes beyond this wait for no batch: dropped and counted, so memory stays bounded while auth is away. */
const PENDING_MAX = 5_000;

export interface DeveloperRequestRecorder {
  record(request: DeveloperRequest): void;
  /** Sends what is pending now (tests; shutdown). */
  flush(): Promise<void>;
  close(): Promise<void>;
}

export function createDeveloperRequestRecorder(services: ServiceClient, logger: Logger, intervalMs = 1_000): DeveloperRequestRecorder {
  let pending: DeveloperRequest[] = [];
  let dropped = 0;
  let sending: Promise<void> = Promise.resolve();

  const send = (): Promise<void> => {
    sending = sending.then(async () => {
      while (pending.length > 0) {
        const batch = pending.slice(0, BATCH_MAX);
        pending = pending.slice(batch.length);
        try {
          await services.call(recordDeveloperRequests, { body: { requests: batch } }, { correlationId: uuidv7() });
        } catch (error) {
          logger.failure('developer request history not recorded; the batch is dropped', error, {
            event: 'gateway.developer_requests_dropped', count: batch.length,
          });
        }
      }
      if (dropped > 0) {
        logger.warn('developer request history over its bound; notes dropped', { event: 'gateway.developer_requests_dropped', count: dropped });
        dropped = 0;
      }
    });
    return sending;
  };

  const timer = setInterval(() => { if (pending.length > 0) void send(); }, intervalMs);
  timer.unref();

  return {
    record(request) {
      if (pending.length >= PENDING_MAX) {
        dropped += 1;
        return;
      }
      pending.push(request);
      if (pending.length >= BATCH_MAX) void send();
    },
    flush: send,
    async close() {
      clearInterval(timer);
      await send();
    },
  };
}
