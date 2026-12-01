// npm run try's BigQuery (D400): the tests' stand-in (server/tests/services/warehouse.helper.ts), which answers the
// statement shapes Silo's own generators write, kept in tryData.local/<port>/bigquery.json so what an Import Silo loaded
// (files read, a pipeline's table kept) is there after a restart. Each change is saved half a second after it; the
// stand-in's record of calls and statements, which the tests read, is let go each time so it never grows.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createFakeBigQuery, type FakeBigQuery } from '../../server/tests/services/warehouse.helper.ts';

interface Saved {
  projects: string[];
  datasets: [string, { kmsKeyRef: string | null; maxTimeTravelHours: number | null }][];
  tables: [string, { columns: { name: string; type: string; mode: 'NULLABLE' | 'REQUIRED' | 'REPEATED' }[]; rows: [string, Record<string, unknown>][]; appended: Record<string, unknown>[] }][];
}

const CHANGES = ['ensureProject', 'deleteProject', 'ensureDataset', 'deleteDataset', 'setDatasetKey', 'run', 'loadRows', 'loadFromStorage'] as const;

export function createKeptBigQuery(file: string): FakeBigQuery {
  const bq = createFakeBigQuery();
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
    for (const p of saved.projects) bq.projects.add(p);
    for (const [k, d] of saved.datasets) bq.datasets.set(k, d);
    for (const [k, t] of saved.tables) bq.tables.set(k, { columns: t.columns, rows: new Map(t.rows), appended: t.appended });
  }
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const data: Saved = {
        projects: [...bq.projects], datasets: [...bq.datasets],
        tables: [...bq.tables].map(([k, t]) => [k, { columns: t.columns, rows: [...t.rows], appended: t.appended }]),
      };
      writeFileSync(`${file}.tmp`, JSON.stringify(data));
      renameSync(`${file}.tmp`, file);
      bq.calls.length = 0;
      bq.statements.length = 0;
    }, 500);
    timer.unref();
  };
  if (process.env['SILO_TRY_WAREHOUSE_LOG'] === '1') {
    const run = bq.run.bind(bq);
    bq.run = async (...args: Parameters<typeof run>) => {
      const statement = args[1];
      try {
        const out = await run(...args);
        console.log('WAREHOUSE', statement.text.slice(0, 400), JSON.stringify(statement.values).slice(0, 200), '=>', JSON.stringify(out).slice(0, 200));
        return out;
      } catch (error) {
        console.log('WAREHOUSE FAILED', statement.text.slice(0, 400), (error as Error).message);
        throw error;
      }
    };
  }
  for (const name of CHANGES) {
    const original = (bq[name] as (...args: unknown[]) => Promise<unknown>).bind(bq);
    (bq as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      try {
        return await original(...args);
      } finally {
        save();
      }
    };
  }
  return bq;
}
