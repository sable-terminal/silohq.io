// The snapshot of version 1 of the API (Developer Mode, ENG-724): the OpenAPI document reduced to one line per operation
// and per field (services/gateway/openApi.service.ts apiSurface), kept in src/contracts/gateway/apiV1.snapshot.txt.
// tests/architecture/apiSpecification.test.ts fails while it is not current, and fails on any change that would break a
// caller written against it: a route removed before its sunset, a field removed or changed, a response field that may
// now be missing or null, an input that became required or no longer takes a value. Adding is never breaking: record it
// by running this script.
//
// Usage: node src/scripts/apiSnapshot.script.ts                    records additions; refuses a breaking change
//        node src/scripts/apiSnapshot.script.ts --accept-breaking  records a breaking change too (before v1 has callers
//                                                                   outside Silo, or with a new major version beside it)
//        node src/scripts/apiSnapshot.script.ts --check            fails if the snapshot is not current

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_ROUTES } from '../contracts/gateway/routeTable.contract.ts';
import { SIDE_ENDPOINTS } from '../contracts/gateway/sideEndpoints.contract.ts';
import { apiSurface, breakingChanges, openApiDocument } from '../services/gateway/openApi.service.ts';

const SERVER_DIR = path.resolve(import.meta.dirname, '../..');
export const API_SNAPSHOT_FILE = path.join(SERVER_DIR, 'src/contracts/gateway/apiV1.snapshot.txt');

/** The current surface of the API. */
export const currentSurface = (): string => apiSurface(openApiDocument(PUBLIC_ROUTES, 'https://silo.example', SIDE_ENDPOINTS));

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = currentSurface();
  const recorded = await readFile(API_SNAPSHOT_FILE, 'utf8').catch(() => '');
  const relative = path.relative(process.cwd(), API_SNAPSHOT_FILE);
  if (process.argv.includes('--check')) {
    if (recorded !== text) {
      process.stderr.write(`${relative} is not current: run node src/scripts/apiSnapshot.script.ts in app/server\n`);
      process.exit(1);
    }
  } else {
    const broken = recorded === '' ? [] : breakingChanges(recorded, text, new Date().toISOString().slice(0, 10));
    if (broken.length > 0 && !process.argv.includes('--accept-breaking')) {
      process.stderr.write(`refused: ${broken.length} breaking change(s) to v1 of the API:\n  ${broken.slice(0, 50).join('\n  ')}\n`
        + 'Keep what callers rely on (add beside it, deprecate the old with a sunset), or record it with --accept-breaking.\n');
      process.exit(1);
    }
    await writeFile(API_SNAPSHOT_FILE, text);
    process.stdout.write(`wrote ${relative}${broken.length > 0 ? ` (accepting ${broken.length} breaking change(s))` : ''}\n`);
  }
}
