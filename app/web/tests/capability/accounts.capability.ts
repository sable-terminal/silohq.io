// The capability tests' organisations (ENG-621): a fresh one for each run, so nothing set up before shapes what Silo
// builds. Writes tests/tryData.local/capability/accounts.json (not committed: it holds a password), the list the test
// Silo seeds when started with SILO_TRY_ACCOUNTS_FILE naming it. Each organisation has the person who asks for the
// capabilities (an operations director, administrator) and, for the multi-user objective, a planner and a buyer.
//
//   node tests/capability/accounts.capability.ts [count, default 6]

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tryData.local', 'capability');
export const ACCOUNTS = path.join(OUT, 'accounts.json');

export interface CapabilityAccount {
  organisation: { name: string; slug: string };
  person: { firstName: string; lastName: string; email: string; jobTitle: string; password: string };
  contract: { seats: number; tokensPerSeat: number; simulationsPerSeat: number };
}

export function readCapabilityAccounts(): CapabilityAccount[] {
  return existsSync(ACCOUNTS) ? JSON.parse(readFileSync(ACCOUNTS, 'utf8')) as CapabilityAccount[] : [];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const count = Number(process.argv[2] ?? 6);
  const existing = readCapabilityAccounts();
  const password = existing[0]?.person.password ?? randomBytes(18).toString('base64url');
  const accounts = [...existing];
  for (let i = existing.length + 1; i <= count; i++) {
    accounts.push({
      organisation: { name: `Capability ${i}`, slug: `cap-${i}` },
      person: { firstName: 'Morgan', lastName: 'Hale', email: `ops@cap-${i}.example`, jobTitle: 'Operations director', password },
      // Room for the AI FDE to build eight capabilities: the most tokens a seat may have.
      contract: { seats: 5, tokensPerSeat: 1_000_000, simulationsPerSeat: 100 },
    });
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(ACCOUNTS, JSON.stringify(accounts, null, 1));
  console.log(`${accounts.length} capability organisations in ${ACCOUNTS}`);
}
