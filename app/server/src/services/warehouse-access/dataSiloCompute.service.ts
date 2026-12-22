// The Data Silo's compute allowance, as the work that uses it sees it (ENG-692; Tommy, 22 December 2026, D-16).
//
// - Before a statement or load starts, the organisation's compute this period is checked against its allowance
//   (services/billing/computeAllowance.service.ts): once it is used, new statements and loads are refused, in plain
//   words, until Silo raises it. What is already running finishes. Exports never come here.
// - When one ends, how long it ran in the engine goes to metering as data_silo_compute_used, in the transaction that
//   ends it, through the outbox. Metering records it once and tells admins at 80% and 100%. A run that never reached the
//   engine used nothing and is not sent.

import { dataSiloComputeUsedMessage } from '../../contracts/metering/usage.contract.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import { outboxRepo } from '../../repos/platform/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { mustHaveCompute as mustHaveComputeLeft } from '../billing/computeAllowance.service.ts';
import type { AccessDeps } from './access.service.ts';

/** Refuses new work once the organisation's compute allowance is used; read in its own context. */
export function mustHaveCompute(deps: Pick<AccessDeps, 'config'>, db: Queryable): Promise<void> {
  return mustHaveComputeLeft(db, deps.config.dataSiloStartingComputeSeconds);
}

/** A run's elapsed time sent to metering, in the transaction that ended it. Nothing where it never ran. */
export async function recordComputeUsed(db: Queryable, correlationId: string, run: {
  organisationId: string; kind: 'statement' | 'load'; sourceId: string; membershipId: string; startedAt: string | null; finishedAt: string | null;
}): Promise<void> {
  if (run.startedAt === null || run.finishedAt === null) return;
  const elapsedMs = Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt));
  if (elapsedMs === 0) return;
  const payload = dataSiloComputeUsedMessage.schema.parse({
    organisationId: run.organisationId, kind: run.kind, sourceId: run.sourceId, membershipId: run.membershipId, elapsedMs,
    startedAt: new Date(run.startedAt).toISOString(), finishedAt: new Date(run.finishedAt).toISOString(),
  });
  await outboxRepo.insert(db, {
    id: uuidv7(), organisationId: run.organisationId, topic: dataSiloComputeUsedMessage.topic, orderingKey: run.organisationId,
    event: dataSiloComputeUsedMessage.name, schemaVersion: dataSiloComputeUsedMessage.version, payload, correlationId,
  });
}
