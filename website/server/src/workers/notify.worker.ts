// Tells the team of enquiries and consultations not yet told: once at start (anything received while email was down),
// then every minute.

import { log } from '../infra/logger.infra.ts';
export interface Notifies {
  notifyPending(): Promise<number>;
}
import { describeError } from '../utils/errors.util.ts';

export function startNotifyWorker(services: Notifies | readonly Notifies[], everyMs = 60_000): { stop(): void } {
  const all = Array.isArray(services) ? services : [services as Notifies];
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const service of all) await service.notifyPending();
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
