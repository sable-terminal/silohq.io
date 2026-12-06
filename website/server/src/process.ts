// Runs the application on its port. On SIGTERM or SIGINT (when asked to handle signals) it stops
// taking connections, lets requests in flight finish within the drain time, then exits.

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import type { Config } from './config/index.config.ts';
import { log } from './infra/logger.infra.ts';

export interface RunningProcess {
  readonly port: number;
  /** Stops as on SIGTERM. Resolves true when every connection closed within the drain time. */
  stop(reason?: string): Promise<boolean>;
}

export async function runProcess(app: Express, config: Config, options: { handleSignals?: boolean } = {}): Promise<RunningProcess> {
  const server: Server = await new Promise((resolve, reject) => {
    const listening = app.listen(config.http.port, config.http.host, (error?: Error) => (error ? reject(error) : resolve(listening)));
  });
  const port = (server.address() as AddressInfo).port;
  log('info', 'process.listening', { host: config.http.host, port });

  let stopping: Promise<boolean> | undefined;
  const stop = (reason = 'stop'): Promise<boolean> => {
    stopping ??= new Promise<boolean>((resolve) => {
      log('info', 'process.stopping', { reason });
      const timer = setTimeout(() => {
        server.closeAllConnections();
        resolve(false);
      }, config.http.drainSeconds * 1000);
      server.close(() => {
        clearTimeout(timer);
        resolve(true);
      });
      server.closeIdleConnections();
    });
    return stopping;
  };

  if (options.handleSignals === true) {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => {
        void stop(signal).then((drained) => process.exit(drained ? 0 : 1));
      });
    }
  }
  return { port, stop };
}
