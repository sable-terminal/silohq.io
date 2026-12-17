// ENG-628: the browser runner's server, the one process in its pod or container (browser.Dockerfile), and run on this
// machine by the local runner (infra/browserRunner.infra.ts). It starts headless Chromium behind Playwright's server and
// waits; Silo connects to it, operates the app under test and closes it. It holds nothing of Silo's: no credential but
// its own proxy's, no environment of the cell's.
//
// Its settings come in one variable, SILO_BROWSER, removed before Chromium starts:
// - port and wsPath: where Silo connects; the path is a secret of the run's, so nothing else that reaches the port can.
// - proxy: the browser's only way out, the run's own address on Silo's allowlisting proxy (infra/allowlistProxy.infra.ts),
//   which reaches the cell's own web client and gateway and nothing else. Loopback goes through it too (Playwright's
//   bypass rule <-loopback>), so a page cannot reach the pod itself.
// - executablePath: the local runner's Chrome; the image's own headless shell otherwise.
//
// Chromium's own sandbox is off (Playwright's default in a container: it needs privileges the pod is not given); the
// pod is the sandbox: the sandboxed runtime class, no capabilities, a read-only root, and a network policy that lets it
// reach only the proxy.

import { chromium } from 'playwright-core';

const READY = '@@silo-browser-ready@@';
let settings;
try {
  settings = JSON.parse(process.env.SILO_BROWSER ?? '');
} catch {
  settings = undefined;
}
delete process.env.SILO_BROWSER;
const ok = settings !== undefined && Number.isInteger(settings.port) && settings.port > 0 && settings.port < 65_536
  && typeof settings.wsPath === 'string' && /^\/[A-Za-z0-9_-]{32,128}$/.test(settings.wsPath)
  && typeof settings.proxy?.server === 'string' && /^http:\/\/[^/@\s]+$/.test(settings.proxy.server)
  && typeof settings.proxy.username === 'string' && typeof settings.proxy.password === 'string';
if (!ok) {
  process.stderr.write('the browser server was started without its settings\n');
  process.exit(2);
}

const server = await chromium.launchServer({
  headless: true,
  host: typeof settings.host === 'string' ? settings.host : '0.0.0.0',
  port: settings.port,
  wsPath: settings.wsPath,
  proxy: { server: settings.proxy.server, username: settings.proxy.username, password: settings.proxy.password },
  ...(typeof settings.executablePath === 'string' ? { executablePath: settings.executablePath } : {}),
  // Nothing of Chromium's own reaching out (updates, metrics, translation, sync), and /tmp rather than a small /dev/shm.
  args: [
    '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-domain-reliability',
    '--no-pings', '--disable-breakpad', '--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,InterestFeedContentSuggestions',
  ],
  handleSIGTERM: true,
  handleSIGINT: true,
});
process.stdout.write(`${READY}\n`);
const close = () => {
  void server.close().finally(() => process.exit(0));
};
process.on('SIGTERM', close);
process.on('SIGINT', close);
