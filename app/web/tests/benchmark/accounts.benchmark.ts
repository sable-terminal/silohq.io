// The benchmark's organisations (D407): one fresh organisation for each run, so nothing connected before shapes what
// Silo understands. Writes tests/tryData.local/benchmark/accounts.json (not committed: it holds a password), the list a
// Silo seeds when started with SILO_TRY_ACCOUNTS_FILE naming it. Run again to add more; existing ones are kept.
//
//   node tests/benchmark/accounts.benchmark.ts [count, default 12]

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ACCOUNTS, OUT } from './run.benchmark.ts';

const count = Number(process.argv[2] ?? 12);
const existing: { organisation: { slug: string } }[] = existsSync(ACCOUNTS) ? JSON.parse(readFileSync(ACCOUNTS, 'utf8')) : [];
const password = existsSync(ACCOUNTS) && existing.length > 0 ? (existing[0] as unknown as { person: { password: string } }).person.password : randomBytes(18).toString('base64url');
const accounts = [...existing];
for (let i = existing.length + 1; i <= count; i++) {
  accounts.push({
    organisation: { name: `Benchmark ${i}`, slug: `bench-${i}` },
    person: { firstName: 'Benchmark', lastName: 'Runner', email: `runner@bench-${i}.example`, jobTitle: 'Operations director', password },
  } as never);
}
mkdirSync(OUT, { recursive: true });
writeFileSync(ACCOUNTS, JSON.stringify(accounts, null, 1));
console.log(`${accounts.length} benchmark organisations in ${ACCOUNTS}`);
