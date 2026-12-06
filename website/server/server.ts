// The entry point of the website server. Configuration problems are listed by variable name, never with a value, and
// the process exits 2. Where email is not set up, it says so: enquiries are still kept, and `npm run enquiries` lists
// them.

import { createApp } from './src/app.ts';
import { ConfigError, loadConfig, type Config } from './src/config/index.config.ts';
import { log } from './src/infra/logger.infra.ts';
import { createSmtpMailer } from './src/infra/mailer.infra.ts';
import { openDatabase } from './src/infra/sqlite.infra.ts';
import { runProcess } from './src/process.ts';
import { createEnquiryRepo } from './src/repos/enquiry.repo.ts';
import { createEnquiryService } from './src/services/enquiries/enquiry.service.ts';
import { describeError } from './src/utils/errors.util.ts';
import { startNotifyWorker } from './src/workers/notify.worker.ts';

let config: Config;
try {
  config = loadConfig();
} catch (error) {
  const problems = error instanceof ConfigError ? error.problems : ['configuration could not be read'];
  for (const problem of problems) log('error', 'config.refused', { problem });
  process.exit(2);
}

try {
  const db = openDatabase(config.enquiries.dbPath);
  const enquiries = createEnquiryService({
    repo: createEnquiryRepo(db),
    mailer: config.mail === undefined ? undefined : createSmtpMailer(config.mail),
    notifyTo: config.mail?.to,
    limit: { count: config.enquiries.limit, windowMinutes: config.enquiries.windowMinutes },
  });
  if (config.mail === undefined) {
    log('warn', 'enquiry.email_not_set_up', { message: 'enquiries are kept, but nobody is emailed: set SMTP_HOST, ENQUIRY_FROM and ENQUIRY_TO, or run npm run enquiries' });
  }
  const worker = startNotifyWorker(enquiries);
  const running = await runProcess(createApp(config, { enquiries }), config, { handleSignals: true });
  void running;
  process.once('exit', () => {
    worker.stop();
    db.close();
  });
} catch (error) {
  log('error', 'process.start_failed', describeError(error));
  process.exit(1);
}
