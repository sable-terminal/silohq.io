// The admin portal's staff and their security keys from the command line, for what the console cannot do for itself
// (D-50, ENG-750), run in the admin portal's pod with its configuration:
//
// - first: the cell's first member of staff, while no other is active, with the one-time code they enrol their
//   security key with. Nobody is there yet to add them or issue it in the console. Their identity at the provider is
//   what the portal shows when it refuses someone it does not know.
// - code: a new enrolment code for a member of staff, for when nobody who holds staff.manage can issue one in the
//   console (a lost key, and nobody else to help). It revokes any code they had. Each use is logged.
//
// Usage:
//   node src/scripts/staffKeys.script.ts first <identity at the provider> <display name> <bpss|sc|dv> <uk|abroad>
//   node src/scripts/staffKeys.script.ts code <identity at the provider>

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/index.config.ts';
import { createLogger } from '../infra/logger.infra.ts';
import { inTransaction, openDatabases } from '../infra/postgres.infra.ts';
import { issueKeyEnrolmentByScript } from '../services/admin-portal/staffKeys.service.ts';

const USAGE = 'usage: staffKeys.script.ts first <identity> <display name> <bpss|sc|dv> <uk|abroad> | code <identity>\n';
const CLEARANCES = ['bpss', 'sc', 'dv'] as const;

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, subject, name, clearance, residence] = process.argv.slice(2);
  const valid = (command === 'first' && subject !== undefined && name !== undefined && CLEARANCES.includes(clearance as never)
      && (residence === 'uk' || residence === 'abroad'))
    || (command === 'code' && subject !== undefined);
  if (!valid) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const config = loadConfig({ ...process.env, SILO_SERVICE: 'admin-portal' });
  const logger = createLogger({ service: 'admin-portal', cell: config.cell.id, release: config.release, level: 'info' });
  const databases = openDatabases(config.postgres, 'admin-portal', ['control']);
  try {
    const issued = await inTransaction(databases.pool('control'), {}, (db) => issueKeyEnrolmentByScript(db, {
      idpSubject: subject!, hours: config.adminPortal.idp.keyEnrolmentHours, now: new Date(),
      ...(command === 'first' ? { first: { displayName: name!, clearance: clearance as (typeof CLEARANCES)[number], ukResident: residence === 'uk' } } : {}),
    }));
    if (command === 'first') logger.info('operator directory changed', { event: 'staff.operator_added_by_script', resourceType: 'operator', resourceId: issued.operator.id });
    logger.warn('a staff key enrolment code was issued by the script', { event: 'staff.key_enrolment_issued_by_script', resourceType: 'operator', resourceId: issued.operator.id });
    process.stdout.write(`${issued.operator.displayName}: enrol a security key with this code, before ${issued.expiresAt}:\n${issued.code}\n`);
  } catch (error) {
    process.stderr.write(`refused: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  } finally {
    await databases.close(5_000);
  }
}
