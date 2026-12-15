// The entry point of the sandbox runner (ENG-629; src/utils/sandboxRunner.util.ts): the only process that runs
// sandboxed code. `--ipc` serves the service process that started it as a child; `--listen <port>` serves the cell's
// services as a runner pod. It reads no configuration and opens nothing: it is given nothing to hold.

import { serveOverHttp, serveOverIpc } from './src/utils/sandboxRunner.util.ts';

const [mode, port] = process.argv.slice(2);
if (mode === '--ipc') {
  serveOverIpc();
} else if (mode === '--listen' && port !== undefined && /^\d{1,5}$/.test(port)) {
  const server = await serveOverHttp(Number(port));
  const address = server.address();
  process.stderr.write(`${JSON.stringify({ level: 'info', event: 'sandbox_runner.listening', port: typeof address === 'object' && address !== null ? address.port : Number(port) })}\n`);
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
} else {
  process.stderr.write('usage: node sandboxRunner.ts --ipc | --listen <port>\n');
  process.exit(2);
}
