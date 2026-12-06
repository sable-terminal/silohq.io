// The entry point of the website server. Configuration problems are listed by variable name,
// never with a value, and the process exits 2.

import { createApp } from './src/app.ts';
import { ConfigError, loadConfig, type Config } from './src/config/index.config.ts';
import { log } from './src/infra/logger.infra.ts';
import { runProcess } from './src/process.ts';
import { describeError } from './src/utils/errors.util.ts';

let config: Config;
try {
  config = loadConfig();
} catch (error) {
  const problems = error instanceof ConfigError ? error.problems : ['configuration could not be read'];
  for (const problem of problems) log('error', 'config.refused', { problem });
  process.exit(2);
}

try {
  await runProcess(createApp(), config, { handleSignals: true });
} catch (error) {
  log('error', 'process.start_failed', describeError(error));
  process.exit(1);
}
