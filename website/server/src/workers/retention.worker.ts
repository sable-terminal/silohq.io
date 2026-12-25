// Deletes what the website no longer keeps (ENG-582): once at start, then every six hours. It logs how many, never who.

import { log } from '../infra/logger.infra.ts';
import type { RetentionService } from '../services/retention/retention.service.ts';
import { describeError } from '../utils/errors.util.ts';

export function startRetentionWorker(retention: RetentionService, everyMs = 6 * 60 * 60_000): { stop(): void } {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const done = await retention.sweep();
      if (done.enquiries + done.consultations > 0) log('info', 'retention.deleted', { enquiries: done.enquiries, consultations: done.consultations, before: done.before });
    } catch (error) {
      log('error', 'retention.failed', describeError(error));
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
