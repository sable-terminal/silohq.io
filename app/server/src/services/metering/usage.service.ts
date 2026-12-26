// Usage messages on metering.usage (spec 9.2), as the outbox relay publishes them: each a
// message of the outbox catalogue in its envelope { organisationId, occurredAt,
// correlationId, payload }, the outbox row id as the event id.
//
// - storage_measured (spec 67.6, 68.8, 69.7, 74.1): Siloes byte counts become rows in
//   billing.storage_measurements, each once (its point key), with storage_measured.
// - model_usage (spec 7.8, 52.6, 73.5): the provider tokens a model call consumed. Never
//   a charge: tokens are charged by operation weight at the operation's own charge step
//   (73.1, the charge contract), and a refusal, a cache hit or a rephrase is never charged
//   (73.2) whatever the provider used, so recording this as a charge would charge twice or
//   charge what must not be. It is the provider's side of the cost: for an AI FDE task,
//   the task's provider token counts are recomputed from platform.model_calls, so a
//   redelivered or reordered message changes nothing. Provider cost in pounds needs a
//   price per route, which the route data does not carry yet (README).
//
// - A Data Silo measurement is compared with the organisation's storage allowance in force (ENG-682): reaching 80% or
//   100% is recorded once per allowance, in the measurement's transaction, and the organisation's admins (billing.view)
//   are told, in the product and by email. A notice that does not go out stays unsent and is sent with the next
//   measurement, or when this one is redelivered. Writing never stops at the allowance.
// - data_silo_compute_used (ENG-692, D-16): each Data Silo statement and load's elapsed time becomes a row in
//   billing.compute_usage, once each. The period's usage is then compared with the compute allowance in force, or the
//   starting allowance, and 80% and 100% are recorded once per allowance and period and told to admins as storage's
//   are. At 100% warehouse-access refuses new statements and loads (services/billing/computeAllowance.service.ts).
//
// A message that can never be recorded (malformed, naming a Silo this organisation does
// not hold) is logged and dropped rather than redelivered for ever; a failure of the
// database itself is redelivered.

import { modelUsageMessage } from '../../contracts/model-gateway/events.contract.ts';
import { dataSiloComputeUsedMessage, storageMeasuredMessage } from '../../contracts/metering/usage.contract.ts';
import { envelopeOf, outboxMessage, type Envelope } from '../../contracts/outbox-relay/catalogue.contract.ts';
import { decode, type DurableEnvelope } from '../../infra/bus.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import {
  computeAllowanceWarningRepo, computeUsageRepo, storageAllowanceRepo, storageAllowanceWarningRepo, storageMeasurementRepo,
} from '../../repos/billing/index.repo.ts';
import { computeStanding, thresholdsReached as computeThresholdsReached } from '../billing/computeAllowance.service.ts';
import { roleAssignmentRepo } from '../../repos/iam/index.repo.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { fdeTaskRepo } from '../../repos/fde/index.repo.ts';
import { isAppError, type AppError } from '../../utils/errors.util.ts';
import { recordEvent, type MeteringDeps } from './deps.service.ts';

/** recorded: written; duplicate: written before; noted: nothing to write (usage outside a task); dropped: never recordable. */
export type UsageOutcome = 'recorded' | 'duplicate' | 'noted' | 'dropped' | 'not_ours';

type Deps = Pick<MeteringDeps, 'databases' | 'logger' | 'services' | 'settings'>;

/** A constraint the message breaks (no such organisation or Silo here, values that do not add up): it never passes on redelivery. */
const neverRecordable = (error: unknown): error is AppError =>
  isAppError(error) && (error.category === 'conflict' || error.category === 'validation') && error.retryable === false;

/** The shares of the allowance its admins are told of (ENG-682). */
export const ALLOWANCE_THRESHOLDS = [80, 100] as const;

/** The thresholds a measurement reaches, against an allowance. */
export const thresholdsReached = (usedBytes: number, allowanceBytes: number): number[] =>
  ALLOWANCE_THRESHOLDS.filter((t) => usedBytes * 100 >= allowanceBytes * t);

/**
 * Everything the organisation holds, after a measurement of any store, against the allowance in force (D-59: storage
 * bought upfront covers every byte Silo holds; one recorded for the Data Silo alone before is read as the whole): each
 * threshold it reaches, recorded once per allowance.
 */
async function checkAllowance(db: Queryable, m: { organisationId: string; measuredAt: string }, correlationId: string): Promise<void> {
  const day = m.measuredAt.slice(0, 10);
  const allowance = (await storageAllowanceRepo.inForce(db, 'all', day)) ?? (await storageAllowanceRepo.inForce(db, 'data_silo', day));
  if (allowance === undefined) return;
  const held = await storageMeasurementRepo.heldNow(db);
  const bytesHeld = held.total;
  for (const threshold of thresholdsReached(bytesHeld, Number(allowance.allowanceBytes))) {
    const id = uuidv7();
    if (!await storageAllowanceWarningRepo.recordOnce(db, { id, organisationId: m.organisationId, allowanceId: allowance.id, threshold, usedBytes: String(bytesHeld), measuredAt: m.measuredAt })) continue;
    await recordEvent(db, {
      organisationId: m.organisationId, correlationId, event: 'storage_allowance_reached', actor: { kind: 'service', service: 'metering' },
      resource: { type: 'storage_allowance', id: allowance.id }, detail: { threshold, used_bytes: bytesHeld, allowance_bytes: Number(allowance.allowanceBytes) },
    });
  }
}

/** The organisation's admins (billing.view) told of each threshold reached that they have not been told of yet. */
async function tellAdmins(deps: Deps, organisationId: string, correlationId: string): Promise<void> {
  const pool = deps.databases.pool('control');
  const { unsent, admins } = await inTransaction(pool, { organisationId }, async (db) => ({
    unsent: await storageAllowanceWarningRepo.unsent(db), admins: await roleAssignmentRepo.holdersOf(db, 'billing.view'),
  }), { readOnly: true });
  for (const warning of unsent) {
    for (const recipientMembershipId of admins) {
      await deps.services.call(raiseNotification, {
        body: { recipientMembershipId, kind: 'storage_allowance_reached', source: { storageAllowanceWarningId: warning.id }, channels: ['in_app', 'email'] },
      }, { request: { organisationId }, correlationId });
    }
    await inTransaction(pool, { organisationId }, (db) => storageAllowanceWarningRepo.update(db, warning.id, { notifiedAt: new Date().toISOString() }));
  }
}

/** The organisation's compute this period against its allowance: each threshold reached, recorded once per allowance and period. */
async function checkCompute(deps: Deps, db: Queryable, organisationId: string, correlationId: string): Promise<void> {
  const s = await computeStanding(db, deps.settings.dataSiloStartingComputeSeconds);
  for (const threshold of computeThresholdsReached(s.usedMs, s.period.allowanceSeconds)) {
    const usedSeconds = Math.floor(s.usedMs / 1000);
    if (!await computeAllowanceWarningRepo.recordOnce(db, {
      id: uuidv7(), organisationId, allowanceId: s.period.allowanceId, periodStart: s.period.start, threshold,
      usedSeconds: String(usedSeconds), allowanceSeconds: String(s.period.allowanceSeconds), reachedAt: new Date().toISOString(),
    })) continue;
    await recordEvent(db, {
      organisationId, correlationId, event: 'compute_allowance_reached', actor: { kind: 'service', service: 'metering' },
      resource: s.period.allowanceId === null ? null : { type: 'compute_allowance', id: s.period.allowanceId },
      detail: { threshold, used_seconds: usedSeconds, allowance_seconds: s.period.allowanceSeconds, period: s.period.kind },
    });
  }
}

/** The organisation's admins (billing.view) told of each compute threshold reached that they have not been told of yet. */
async function tellAdminsOfCompute(deps: Deps, organisationId: string, correlationId: string): Promise<void> {
  const pool = deps.databases.pool('control');
  const { unsent, admins } = await inTransaction(pool, { organisationId }, async (db) => ({
    unsent: await computeAllowanceWarningRepo.unsent(db), admins: await roleAssignmentRepo.holdersOf(db, 'billing.view'),
  }), { readOnly: true });
  for (const warning of unsent) {
    for (const recipientMembershipId of admins) {
      await deps.services.call(raiseNotification, {
        body: { recipientMembershipId, kind: 'compute_allowance_reached', source: { computeAllowanceWarningId: warning.id }, channels: ['in_app', 'email'] },
      }, { request: { organisationId }, correlationId });
    }
    await inTransaction(pool, { organisationId }, (db) => computeAllowanceWarningRepo.update(db, warning.id, { notifiedAt: new Date().toISOString() }));
  }
}

async function recordCompute(deps: Deps, log: Deps['logger'], envelope: Envelope<typeof dataSiloComputeUsedMessage.schema>): Promise<UsageOutcome> {
  const m = envelope.payload;
  if (m.organisationId !== envelope.organisationId) {
    log.error('a usage message names another organisation than its envelope', { event: 'metering.usage_dropped', reason: 'organisation' });
    return 'dropped';
  }
  try {
    const outcome = await inTransaction(deps.databases.pool('control'), { organisationId: m.organisationId }, async (db) => {
      const recorded = await computeUsageRepo.recordOnce(db, {
        id: uuidv7(), organisationId: m.organisationId, kind: m.kind, sourceId: m.sourceId, membershipId: m.membershipId,
        elapsedMs: String(m.elapsedMs), startedAt: m.startedAt, finishedAt: m.finishedAt,
      });
      if (!recorded) return 'duplicate' as const;
      await checkCompute(deps, db, m.organisationId, envelope.correlationId);
      return 'recorded' as const;
    });
    // Also on a redelivery: a notice that did not go out the first time goes now.
    await tellAdminsOfCompute(deps, m.organisationId, envelope.correlationId);
    return outcome;
  } catch (error) {
    // An organisation this cell does not hold never appears on redelivery (ENG-720): redelivered, it failed for ever.
    if (neverRecordable(error)) {
      log.error('a usage message cannot be recorded', { event: 'metering.usage_dropped', reason: error.code, organisationId: m.organisationId });
      return 'dropped';
    }
    throw error;
  }
}

export async function handleUsage(deps: Deps, message: DurableEnvelope): Promise<UsageOutcome> {
  const spec = outboxMessage('metering.usage', message.name, message.version);
  if (spec !== storageMeasuredMessage && spec !== modelUsageMessage && spec !== dataSiloComputeUsedMessage) {
    // Another producer's message on the topic, or a version this build does not know.
    deps.logger.warn('a usage message this build does not read', { event: 'metering.usage_unknown', eventId: message.eventId });
    return 'not_ours';
  }
  const log = deps.logger.child({ eventId: message.eventId, topic: spec.topic });
  let envelope: Envelope<typeof spec.schema>;
  try {
    envelope = decode({ bus: 'durable', topic: spec.topic, name: spec.name, version: spec.version, schema: envelopeOf(spec.schema) },
      message.data) as Envelope<typeof spec.schema>;
  } catch (error) {
    log.error('a usage message does not match its schema', { event: 'metering.usage_dropped', reason: isAppError(error) ? error.code : 'schema' });
    return 'dropped';
  }
  if (spec === dataSiloComputeUsedMessage) return recordCompute(deps, log, envelope as Envelope<typeof dataSiloComputeUsedMessage.schema>);
  return spec === storageMeasuredMessage
    ? recordStorage(deps, log, envelope as Envelope<typeof storageMeasuredMessage.schema>)
    : recordModelUsage(deps, envelope as Envelope<typeof modelUsageMessage.schema>);
}

async function recordStorage(deps: Deps, log: Deps['logger'], envelope: Envelope<typeof storageMeasuredMessage.schema>)
  : Promise<UsageOutcome> {
  const m = envelope.payload;
  if (m.organisationId !== envelope.organisationId) {
    log.error('a usage message names another organisation than its envelope', { event: 'metering.usage_dropped', reason: 'organisation' });
    return 'dropped';
  }
  try {
    const outcome = await inTransaction(deps.databases.pool('control'), { organisationId: m.organisationId }, async (db) => {
      const row = await storageMeasurementRepo.insertIfAbsent(db, {
        id: m.measurementId, organisationId: m.organisationId, siloId: m.siloId, store: m.store, bytesHeld: m.bytesHeld,
        bytesScanned: m.bytesScanned, bytesEgressed: m.bytesEgressed, providerCost: m.providerCost, costStorage: m.costStorage,
        costCompute: m.costCompute, costEgress: m.costEgress, period: m.period, measuredAt: m.measuredAt,
      });
      if (row === undefined) return 'duplicate';
      await recordEvent(db, {
        organisationId: m.organisationId, correlationId: envelope.correlationId, event: 'storage_measured',
        actor: { kind: 'service', service: 'metering' }, resource: { type: 'silo', id: m.siloId },
        detail: { store: m.store, period: m.period, bytes_held: m.bytesHeld, bytes_scanned: m.bytesScanned, provider_cost: m.providerCost },
      });
      await checkAllowance(db, { organisationId: m.organisationId, measuredAt: m.measuredAt }, envelope.correlationId);
      return 'recorded' as const;
    });
    // Also on a redelivery: a notice that did not go out the first time goes now.
    await tellAdmins(deps, m.organisationId, envelope.correlationId);
    return outcome;
  } catch (error) {
    // A constraint (no such Silo here, costs that do not add up) never passes on redelivery.
    if (neverRecordable(error)) {
      log.error('a usage message cannot be recorded', { event: 'metering.usage_dropped', reason: error.code, organisationId: m.organisationId });
      return 'dropped';
    }
    throw error;
  }
}

async function recordModelUsage(deps: Deps, envelope: Envelope<typeof modelUsageMessage.schema>): Promise<UsageOutcome> {
  const usage = envelope.payload;
  if (usage.taskId === null) return 'noted';
  const task = await inTransaction(deps.databases.pool('control'), { organisationId: envelope.organisationId }, (db) =>
    fdeTaskRepo.recomputeProviderTokens(db, envelope.organisationId, usage.taskId!));
  return task === undefined ? 'noted' : 'recorded';
}
