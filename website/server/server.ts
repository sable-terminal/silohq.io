// The entry point of the website server. Configuration problems are listed by variable name, never with a value, and
// the process exits 2. Where email is not set up, it says so: enquiries are still kept, and `npm run enquiries` lists
// them.

import { createApp } from './src/app.ts';
import { ConfigError, loadConfig, type Config } from './src/config/index.config.ts';
import { log } from './src/infra/logger.infra.ts';
import { createSmtpMailer } from './src/infra/mailer.infra.ts';
import { createCalcomScheduler } from './src/infra/scheduler.infra.ts';
import { openEnquiryStore } from './src/infra/store.infra.ts';
import { runProcess } from './src/process.ts';
import { createConsultationService, DURATION_MINUTES } from './src/services/consultations/consultation.service.ts';
import { createEnquiryService } from './src/services/enquiries/enquiry.service.ts';
import { createRetentionService } from './src/services/retention/retention.service.ts';
import { describeError } from './src/utils/errors.util.ts';
import { startNotifyWorker } from './src/workers/notify.worker.ts';
import { startRetentionWorker } from './src/workers/retention.worker.ts';

let config: Config;
try {
  config = loadConfig();
} catch (error) {
  const problems = error instanceof ConfigError ? error.problems : ['configuration could not be read'];
  for (const problem of problems) log('error', 'config.refused', { problem });
  process.exit(2);
}

try {
  const store = await openEnquiryStore(config);
  log('info', 'enquiry.store', { kind: store.kind });
  const mailer = config.mail === undefined ? undefined : createSmtpMailer(config.mail);
  const enquiries = createEnquiryService({
    repo: store.repo,
    mailer,
    notifyTo: config.mail?.to,
    limit: { count: config.enquiries.limit, windowMinutes: config.enquiries.windowMinutes },
  });
  if (config.mail === undefined) {
    log('warn', 'enquiry.email_not_set_up', { message: 'enquiries are kept, but nobody is emailed: set SMTP_HOST, ENQUIRY_FROM and ENQUIRY_TO, or run npm run enquiries' });
  }
  const c = config.consultations;
  const consultations = createConsultationService({
    repo: store.consultations,
    hosts: c.hosts.map((h) => ({
      key: h.key,
      scheduler: createCalcomScheduler({ apiUrl: c.apiUrl, appUrl: c.appUrl, apiKey: h.apiKey, eventTypeId: h.eventTypeId, durationMinutes: DURATION_MINUTES }),
    })),
    mailer,
    notifyTo: c.notifyTo,
    webhookSecret: c.webhookSecret,
    rules: { days: c.days, timeZone: c.timeZone, weeksAhead: c.weeksAhead },
  });
  if (c.hosts.length === 0) {
    log('warn', 'consultation.not_set_up', { message: 'online booking is closed: set CALCOM_HOSTS' });
  } else {
    log('info', 'consultation.hosts', { hosts: c.hosts.map((h) => h.key) });
  }
  const worker = startNotifyWorker([enquiries, consultations]);
  // The privacy notice's promise: deleted RETENTION_MONTHS (24) after the last contact.
  const retention = startRetentionWorker(createRetentionService({ enquiries: store.repo, consultations: store.consultations, months: config.enquiries.retentionMonths }));
  const running = await runProcess(createApp(config, { enquiries, consultations }), config, { handleSignals: true });
  void running;
  process.once('exit', () => {
    worker.stop();
    retention.stop();
    void store.close();
  });
} catch (error) {
  log('error', 'process.start_failed', describeError(error));
  process.exit(1);
}
