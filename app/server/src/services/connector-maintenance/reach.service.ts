// ENG-818: whether each connected system is answering, said within minutes. The ENG-804 trial stopped one system at 02:57
// and an hour later Home still said "All 12 systems live", as health was set by the weekly re-check alone.
//
// 1. Every active connection signed in once for everyone is read lightly every CHECK_EVERY: one record of its first
//    object, through the connector, as the service (the weekly re-check's standing), never metered.
// 2. A read that fails because the system did not answer (unreachable, unavailable, timed out, a server error) is one
//    failure; one that answers, even with no records, ends the run. Anything else (a login refused, a bound) says nothing
//    about whether it answers, and is left to the re-check and the sign-in repair.
// 3. A failure is checked again after RETRY_AFTER; a second in a row declares an outage, from the first: the connection's
//    owner is told once, Connections and Home say it, until a check answers again.
// A system read through a feed (Kafka, MQTT, mail, files) is not read like this; nor is one each person signs in to.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { manifestSchema, manifestForConnection } from '../../contracts/connect/manifest.contract.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { connectionOutageRepo, connectionReachRepo, connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { MaintenanceDeps } from './deps.service.ts';

/** How often each system is read. */
export const CHECK_EVERY_SECONDS = 15 * 60;
/** After a failure, how soon it is read again: a second failure in a row declares it not answering. */
export const RETRY_AFTER_SECONDS = 2 * 60;
/** A light read waits this long at most. */
const READ_TIMEOUT_MS = 30_000;
/** Protocols answered request by request, so one record can be asked for. */
const READABLE = new Set(['rest', 'sql', 'graphql', 'soap', 'odata']);
/** Error categories that mean the system did not answer. */
const NOT_ANSWERING = new Set(['source_unreachable', 'unavailable', 'upstream', 'timeout']);

export type ReachOutcome = 'answered' | 'not_answering' | 'failing' | 'skipped';

/** Whether a read's failure says the system is not answering (pure). */
export function notAnswering(error: unknown): string | undefined {
  if (!isAppError(error)) return undefined;
  if (NOT_ANSWERING.has(error.category)) return error.code.slice(0, 200);
  return undefined;
}

export function createReach(deps: MaintenanceDeps) {
  const control = deps.databases.pool('control');

  /** One connection read lightly, and its reach recorded; an outage declared or ended where the run says so. */
  async function check(organisationId: string, connectionId: string): Promise<ReachOutcome> {
    const request = { organisationId };
    const correlationId = uuidv7();
    const found = await inTransaction(control, request, async (db) => {
      const connection = await connectionRepo.findById(db, connectionId);
      const manifestRow = connection === undefined ? undefined : await connectorManifestRepo.findById(db, connection.manifestId);
      const reach = await connectionReachRepo.findByKey(db, { organisationId, connectionId });
      return { connection, manifestRow, reach };
    }, { readOnly: true });
    const { connection, manifestRow, reach } = found;
    if (connection === undefined || manifestRow === undefined || connection.status !== 'active' || connection.signIn !== 'shared') return 'skipped';
    const parsed = manifestSchema.safeParse(manifestRow.document);
    if (!parsed.success) return 'skipped';
    const manifest = manifestForConnection(parsed.data, connection);
    const object = READABLE.has(manifest.protocol.kind) ? manifest.objects[0] : undefined;
    const now = new Date().toISOString();
    if (object === undefined) {
      // Not read this way: recorded as checked, so it is not taken again before the interval.
      await inTransaction(control, request, (db) => connectionReachRepo.put(db, { organisationId, connectionId, checkedAt: now, failures: 0 }));
      return 'skipped';
    }
    let failure: string | undefined;
    try {
      await deps.services.call(readObject, { body: { connectionId, reason: 'query', step: { object: object.name, limit: 1 } } },
        { request, correlationId, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.any([deps.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]) });
    } catch (error) {
      failure = notAnswering(error) ?? (error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : undefined);
      if (failure === undefined) {
        // It answered, if not as asked (a login, a bound): this check says nothing against it.
        deps.logger.info('a reach check read failed for a reason other than the system not answering', {
          event: 'maintenance.reach_other', organisationId, resourceId: connectionId, ...(isAppError(error) ? { errorCode: error.code } : {}),
        });
      }
    }
    if (failure === undefined) {
      await inTransaction(control, request, async (db) => {
        if (reach?.outageId != null) await connectionOutageRepo.update(db, reach.outageId, { endedAt: now });
        await connectionReachRepo.put(db, { organisationId, connectionId, checkedAt: now, failures: 0 });
      });
      if (reach?.outageId != null) {
        deps.logger.info('a system answers again', { event: 'maintenance.reach_restored', organisationId, resourceId: connectionId });
      }
      return 'answered';
    }
    const failures = (reach?.failures ?? 0) + 1;
    const failingSince = reach?.failingSince ?? now;
    if (failures < 2 || reach?.outageId != null) {
      await inTransaction(control, request, (db) => connectionReachRepo.put(db, {
        organisationId, connectionId, checkedAt: now, failures, failingSince, reason: failure, outageId: reach?.outageId ?? null,
      }));
      return reach?.outageId != null ? 'not_answering' : 'failing';
    }
    const outageId = uuidv7();
    await inTransaction(control, request, async (db) => {
      await connectionOutageRepo.insert(db, { id: outageId, organisationId, connectionId, startedAt: failingSince, declaredAt: now, reason: failure });
      await connectionReachRepo.put(db, { organisationId, connectionId, checkedAt: now, failures, failingSince, reason: failure, outageId });
    });
    deps.logger.warn('a system stopped answering', { event: 'maintenance.reach_lost', organisationId, resourceId: connectionId, errorCode: failure });
    // Its owner is told once, in the product and by email (what it is about and a link, never a value).
    try {
      await deps.services.call(raiseNotification, {
        body: { recipientMembershipId: connection.owningMembershipId, kind: 'connection_not_answering', source: { connectionOutageId: outageId }, channels: ['in_app', 'email'] },
      }, { request, correlationId });
    } catch (error) {
      deps.logger.failure('the owner of a system that stopped answering could not be told', error, {
        event: 'maintenance.reach_notice_failed', organisationId, resourceId: connectionId,
      });
    }
    return 'not_answering';
  }

  return { check };
}

export type Reach = ReturnType<typeof createReach>;
