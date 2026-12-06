// npm run enquiries: the most recent enquiries, newest first, with whether the team was told of each. For when email is
// not set up, or to check nothing was missed. Prints to the terminal only.

import { loadConfig } from '../config/index.config.ts';
import { openDatabase } from '../infra/sqlite.infra.ts';
import { createEnquiryRepo } from '../repos/enquiry.repo.ts';
import { referenceOf } from '../services/enquiries/enquiry.service.ts';

const config = loadConfig();
const db = openDatabase(config.enquiries.dbPath);
const enquiries = createEnquiryRepo(db).recent(Number(process.argv[2] ?? 50));
if (enquiries.length === 0) process.stdout.write('No enquiries yet.\n');
for (const e of enquiries) {
  const told = e.notifiedAt !== null ? `emailed ${e.notifiedAt}` : e.notifyAttempts > 0 ? `not emailed yet (${e.notifyAttempts} tries; ${e.lastError ?? ''})` : 'not emailed';
  process.stdout.write([
    `${referenceOf(e.id)}  ${e.receivedAt}  ${e.interest}  [${told}]`,
    `  ${e.name}${e.role === null ? '' : `, ${e.role}`}, ${e.company} <${e.email}>`,
    ...(e.message === null ? [] : e.message.split('\n').map((line) => `  > ${line}`)),
    '',
  ].join('\n'));
}
db.close();
