// npm run enquiries: the most recent enquiries, newest first, with whether the team was told of each. For when email is
// not set up, or to check nothing was missed. Prints to the terminal only.

import { loadConfig } from '../config/index.config.ts';
import { openEnquiryStore } from '../infra/store.infra.ts';
import { referenceOf } from '../services/enquiries/enquiry.service.ts';

const config = loadConfig();
// Hosted, with ENQUIRIES_DATABASE_URL set (from where that database can be reached); else the SQLite file.
const store = await openEnquiryStore(config);
const enquiries = await store.repo.recent(Number(process.argv[2] ?? 50));
if (enquiries.length === 0) process.stdout.write('No enquiries yet.\n');
for (const e of enquiries) {
  const told = e.notifiedAt !== null ? `emailed ${e.notifiedAt}` : e.notifyAttempts > 0 ? `not emailed yet (${e.notifyAttempts} tries; ${e.lastError ?? ''})` : 'not emailed';
  process.stdout.write([
    `${referenceOf(e.id)}  ${e.receivedAt}  ${e.interest}${e.industry === null ? '' : `  ${e.industry}`}  [${told}]`,
    `  ${e.name}${e.role === null ? '' : `, ${e.role}`}, ${e.company} <${e.email}>`,
    ...(e.message === null ? [] : e.message.split('\n').map((line) => `  > ${line}`)),
    '',
  ].join('\n'));
}
await store.close();
