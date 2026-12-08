// npm run consultations: the most recent consultations, newest first: when, with whom, their status at the provider,
// who booked and about what, and whether the team was told. Prints to the terminal only.

import { TOPICS, type Topic } from '../contracts/consultations/consultation.contract.ts';
import { loadConfig } from '../config/index.config.ts';
import { openEnquiryStore } from '../infra/store.infra.ts';
import { referenceOf } from '../services/consultations/consultation.service.ts';

const config = loadConfig();
const zone = config.consultations.timeZone;
const when = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
// Hosted, with ENQUIRIES_DATABASE_URL set (from where that database can be reached); else the SQLite file.
const store = await openEnquiryStore(config);
const list = await store.consultations.recent(Number(process.argv[2] ?? 50));
if (list.length === 0) process.stdout.write('No consultations yet.\n');
for (const c of list) {
  const told = c.notifiedAt !== null ? `emailed ${c.notifiedAt}` : c.notifyAttempts > 0 ? `not emailed yet (${c.notifyAttempts} tries; ${c.lastError ?? ''})` : 'not emailed';
  process.stdout.write([
    `${referenceOf(c.id)}  ${when(c.startAt)} (${zone})  ${c.status}  with ${c.hostName ?? 'nobody yet'}  [${told}]`,
    `  ${c.name}, ${c.jobTitle}, ${c.company} <${c.email}>${c.marketingConsent ? '  (updates: yes)' : ''}`,
    `  ${TOPICS[c.topic as Topic] ?? c.topic}${c.industry === null ? '' : `; ${c.industry}`}; from ${c.originPage ?? 'unknown'}${c.campaign === null ? '' : `; ${c.campaign}`}`,
    ...c.message.split('\n').map((line) => `  > ${line}`),
    '',
  ].join('\n'));
}
await store.close();
