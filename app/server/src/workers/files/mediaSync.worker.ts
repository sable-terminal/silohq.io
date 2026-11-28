// Media set syncs on their schedules (D312): due syncs claimed across organisations
// (files.claim_due_media_syncs, identifiers only, leased), each run as its own principal.

import type { Worker } from '../../infra/service.infra.ts';
import type { FilesDeps } from '../../services/files/deps.service.ts';
import { runDueSyncs } from '../../services/files/mediaSync.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

export function mediaSyncWorker(deps: FilesDeps, everySeconds = 60): Worker {
  return {
    name: 'files-media-sync',
    async run(signal) {
      while (!signal.aborted) {
        await runDueSyncs(deps, uuidv7()).catch((error: unknown) => deps.logger.failure('the media sync pass failed; the next one retries', error, { event: 'files.media_sync_pass_failed' }));
        await sleep(everySeconds * 1000, signal).catch(() => undefined);
      }
    },
  };
}
