// Tells the team of enquiries not yet told: once at start (anything received while email was down), then every minute.

import { log } from '../infra/logger.infra.ts';
import type { EnquiryService } from '../services/enquiries/enquiry.service.ts';
import { describeError } from '../utils/errors.util.ts';

export function startNotifyWorker(service: EnquiryService, everyMs = 60_000): { stop(): void } {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await service.notifyPending();
    } catch (error) {
      log('error', 'enquiry.notify_worker_failed', describeError(error));
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
