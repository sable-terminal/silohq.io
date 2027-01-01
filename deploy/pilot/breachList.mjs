// The Pwned Passwords dataset auth checks a new password against (spec 55.3; infra/breachList.infra.ts), for a cell that
// keeps it on its own disk (the pilot host, ENG-866). Run once by deploy/pilot/install.ts as a Job, from the server image.
//
//   node breachList.mjs <directory> download   every prefix's range from the Pwned Passwords range API, as its own
//                                              downloader fetches them: 1,048,576 files of SUFFIX:COUNT lines
//                                              (about 40 GB), 32 at a time, each written whole; run again, it keeps
//                                              what it has and fetches the rest. Only the five-character prefixes are
//                                              sent, never a password or a hash (invariant 11).
//   node breachList.mjs <directory> empty      every prefix file, empty, for a laptop proof: the check runs and finds
//                                              nothing breached.
//
// It writes .complete in the directory when every prefix is there.

import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [dir, mode] = process.argv.slice(2);
if (!dir || !['download', 'empty'].includes(mode ?? '')) {
  console.error('usage: node breachList.mjs <directory> download|empty');
  process.exit(2);
}
const TOTAL = 16 ** 5;
const prefix = (n) => n.toString(16).toUpperCase().padStart(5, '0');
const target = (p) => path.join(dir, `${p}.txt`);

async function fetchRange(p) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(`https://api.pwnedpasswords.com/range/${p}`, {
        headers: { 'user-agent': 'silo-breach-list', 'add-padding': 'false' }, signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return await res.text();
      if (res.status !== 429 && res.status < 500) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      if (attempt >= 8) throw new Error(`prefix ${p}: ${error instanceof Error ? error.message : error}`);
    }
    await new Promise((r) => setTimeout(r, Math.min(30_000, 500 * 2 ** attempt)));
  }
}

await mkdir(dir, { recursive: true });
let next = 0;
let done = 0;
const started = Date.now();
async function worker() {
  while (next < TOTAL) {
    const p = prefix(next++);
    if (!existsSync(target(p))) {
      const body = mode === 'empty' ? '' : await fetchRange(p);
      // Whole or not at all: a partial file would read as a range missing some hashes.
      await writeFile(`${target(p)}.part`, body);
      await rename(`${target(p)}.part`, target(p));
    }
    done += 1;
    if (done % 65_536 === 0) console.log(`${done} of ${TOTAL} prefixes (${Math.round((Date.now() - started) / 1000)}s)`);
  }
}
await Promise.all(Array.from({ length: mode === 'empty' ? 8 : 32 }, worker));
await writeFile(path.join(dir, '.complete'), `${mode} ${new Date().toISOString()}\n`);
console.log(`all ${TOTAL} prefixes are in ${dir} (${mode})`);
