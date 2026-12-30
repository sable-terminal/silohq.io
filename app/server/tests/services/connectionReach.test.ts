// Whether each connected system is answering, said within minutes (ENG-818): every active connection is read lightly
// (one record of its first object, as the service); two failed checks in a row declare it not answering, from the first,
// its owner is told once, and Connections says so; a check that answers again ends it. A read refused for another
// reason (a login) says nothing against it.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getConnection, listConnections } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnectorMaintenanceService } from '../../src/routes/connector-maintenance/index.route.ts';
import { notAnswering } from '../../src/services/connector-maintenance/reach.service.ts';
import { AppError } from '../../src/utils/errors.util.ts';
import { inTx } from '../db/harness.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;

before(async () => {
  r = await startRecognitionCell([{
    definition: createConnectorMaintenanceService({ weekly: { intervalMs: 3_600_000 }, reach: { intervalMs: 100, everySeconds: 1, retrySeconds: 0.2, concurrency: 2 } }),
    name: 'connector-maintenance',
  }]);
});

after(async () => {
  await r?.close();
});

const query = async <T>(sql: string, params: unknown[]): Promise<T[]> =>
  (await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(sql, params))).rows as T[];

async function until<T>(what: string, read: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got !== undefined) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('whether a system answers (ENG-818)', () => {
  test('a system that stops answering is said within two checks, its owner told once; it ends when it answers again', async () => {
    // Both systems answer their first checks.
    await until('both checked and answering', async () => {
      const rows = await query<{ failures: number }>('select failures from connect.connection_reach where organisation_id = $1 and connection_id = any($2)', [r.cell.org, [r.crm, r.erp]]);
      return rows.length === 2 && rows.every((x) => x.failures === 0) ? rows : undefined;
    });

    // The CRM's first object stops answering (HTTP 503).
    r.failing.add('/v1/suppliers');
    const outage = await until('an outage declared', async () => (await query<{ id: string; reason: string; started_at: string; declared_at: string; ended_at: string | null }>(
      'select id, reason, started_at, declared_at, ended_at from connect.connection_outages where organisation_id = $1 and connection_id = $2', [r.cell.org, r.crm]))[0]);
    assert.equal(outage.ended_at, null);
    assert.ok(Date.parse(outage.started_at) < Date.parse(outage.declared_at), 'from the first failed check, declared at the second');
    assert.match(outage.reason, /^source\.|upstream|unavailable/);

    const listed = (await r.gateway.call(listConnections, { query: { limit: 100 } }, r.cell.as(r.root))).connections;
    assert.equal(Date.parse(listed.find((c) => c.id === r.crm)?.notAnswering?.since ?? ''), Date.parse(outage.started_at));
    assert.equal(listed.find((c) => c.id === r.erp)?.notAnswering, null, 'the other system still answers');
    assert.ok((await r.gateway.call(getConnection, { params: { connectionId: r.crm } }, r.cell.as(r.root))).notAnswering !== null);

    // Its owner is told once, however many checks fail.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const told = await query<{ n: string }>(
      `select count(*) as n from workspace.notifications where organisation_id = $1 and kind = 'connection_not_answering' and connection_outage_id = $2 and channel = 'in_app'`,
      [r.cell.org, outage.id]);
    assert.equal(Number(told[0]!.n), 1);
    assert.equal((await query('select id from connect.connection_outages where organisation_id = $1 and connection_id = $2', [r.cell.org, r.crm])).length, 1, 'one outage');

    // It answers again: the outage ends, and Connections no longer says it.
    r.failing.delete('/v1/suppliers');
    await until('the outage ended', async () => (await query<{ ended_at: string | null }>(
      'select ended_at from connect.connection_outages where id = $1', [outage.id]))[0]?.ended_at ?? undefined);
    const again = (await r.gateway.call(listConnections, { query: { limit: 100 } }, r.cell.as(r.root))).connections;
    assert.equal(again.find((c) => c.id === r.crm)?.notAnswering, null);
  });

  test('only a failure to answer counts: a refused login or a bound says nothing against the system', () => {
    assert.equal(notAnswering(new AppError('upstream', 'the source failed', { code: 'source.upstream' })), 'source.upstream');
    assert.equal(notAnswering(new AppError('source_unreachable', 'no route', { code: 'agent.unavailable' })), 'agent.unavailable');
    assert.equal(notAnswering(new AppError('timeout', 'too slow', { code: 'egress.timeout' })), 'egress.timeout');
    assert.equal(notAnswering(new AppError('unauthenticated', 'refused', { code: 'source.auth' })), undefined);
    assert.equal(notAnswering(new AppError('bounds', 'too many rows', { code: 'query.bound_rows_per_source' })), undefined);
    assert.equal(notAnswering(new Error('a bug')), undefined);
  });
});
