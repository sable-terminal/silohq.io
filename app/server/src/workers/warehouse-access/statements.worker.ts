// Housekeeping for the Data Silo's SQL page (ENG-687): every hour, in every organisation, results past their day and
// statements past 30 days are removed (siloes.sweep_data_silo_statements); and (ENG-703) exports past their keeping have
// their files removed. Counts only are logged.

import type { Worker } from '../../infra/service.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { dataSiloStatementRepo } from '../../repos/siloes/index.repo.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import { sweepExports } from '../../services/warehouse-access/dataSiloExport.service.ts';
import { sleep } from '../../utils/time.util.ts';

const EVERY_MS = 60 * 60 * 1000;
const BATCH = 5_000;

/** One pass: batches removed until a batch comes back short. */
export async function sweepStatements(deps: Pick<AccessDeps, 'databases'>, now: Date = new Date()): Promise<{ results: number; statements: number }> {
  const total = { results: 0, statements: 0 };
  for (;;) {
    const gone = await inTransaction(deps.databases.pool('control'), {}, (db) => dataSiloStatementRepo.sweep(db, now.toISOString(), BATCH));
    total.results += gone.results;
    total.statements += gone.statements;
    if (gone.results < BATCH && gone.statements < BATCH) return total;
  }
}

export function statementsSweepWorker(deps: AccessDeps): Worker {
  return {
    name: 'warehouse-access-statements-sweep',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(EVERY_MS, signal).catch(() => undefined);
        if (signal.aborted) break;
        try {
          const gone = await sweepStatements(deps);
          if (gone.results + gone.statements > 0) deps.logger.info('Data Silo statements swept', { event: 'data_silo.statements_swept', ...gone });
          const exportsRemoved = await sweepExports(deps);
          if (exportsRemoved > 0) deps.logger.info('Data Silo exports past their keeping removed', { event: 'data_silo.exports_swept', count: exportsRemoved });
        } catch (error) {
          deps.logger.failure('the Data Silo\'s statements could not be swept; the next pass tries again', error, { event: 'data_silo.sweep_failed' });
        }
      }
    },
  };
}
