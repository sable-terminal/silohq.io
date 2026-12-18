// Vendor schema packs (C.H.A.O.S stage 7, ENG-643), run by Silo staff in the fleet-control pod: author a pack from a
// vendor's public documentation (a JSON file: vendor, product, source, links), have a second person review it, withdraw
// one. Only reviewed and withdrawn packs reach the cells, signed, through each cell's Fleet agent. Never a customer's
// data: a pack says how a product's own tables join, as its vendor documents them.
//
// Usage:
//   node src/scripts/schemaPacks.script.ts author <operator id> <pack.json>
//   node src/scripts/schemaPacks.script.ts review <pack id> <reviewer id>   (not the author)
//   node src/scripts/schemaPacks.script.ts withdraw <pack id> <operator id>
//   node src/scripts/schemaPacks.script.ts list
//   (the fleet-control configuration: PG_DIRECTORY_URL, FLEET_ARTEFACT_DIR, FLEET_SIGNING_KEY)

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/index.config.ts';
import { packInput } from '../contracts/fleet-control/schemaPacks.contract.ts';
import { createLogger } from '../infra/logger.infra.ts';
import { openDatabases } from '../infra/postgres.infra.ts';
import { openFleetControl } from '../services/fleet-control/control.service.ts';

const USAGE = 'usage: schemaPacks.script.ts author <operator> <pack.json> | review <pack> <reviewer> | withdraw <pack> <operator> | list\n';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, a, b] = process.argv.slice(2);
  const valid = command === 'list' || (command === 'author' && a !== undefined && uuid.test(a) && b !== undefined)
    || ((command === 'review' || command === 'withdraw') && a !== undefined && uuid.test(a) && b !== undefined && uuid.test(b));
  if (!valid) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const config = loadConfig({ ...process.env, SILO_SERVICE: 'fleet-control' });
  const logger = createLogger({ service: 'fleet-control', cell: config.cell.id, release: config.release, level: 'info' });
  const databases = openDatabases(config.postgres, 'fleet-control', ['directory']);
  try {
    const { fleet } = await openFleetControl(config, databases, logger);
    const out = command === 'author' ? await fleet.authorPack({ ...packInput.parse(JSON.parse(readFileSync(b!, 'utf8'))), operatorId: a! })
      : command === 'review' ? await fleet.reviewPack(a!, b!)
        : command === 'withdraw' ? await fleet.withdrawPack(a!, b!)
          : await fleet.listPacks();
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (error) {
    process.stderr.write(`refused: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  } finally {
    await databases.close(5_000);
  }
}
