// Series Siloes (D311; contracts/siloes/series.contract.ts): copies of series held as Parquet
// files by series and day, with hourly and daily roll-ups, in the siloes bucket.
//
// - A series Silo answers as a source from its creation: a connection whose manifest (protocol
//   series, Silo's own store) has one object, points ($series, $time, $value), read by the
//   series engine in connect-runtime.
// - An append locks each series it writes (siloes.series_holdings, in key order) for its
//   transaction, so appends to a series take turns; for each day it touches it reads the day's
//   file, merges (a point at a held time replaces it), writes it, and replaces that day's hours
//   in the month's hourly roll-up and its row in the year's daily roll-up. The holdings keep each
//   series' points, bytes and first and last point; never its name.
// - The retention sweep (siloes-capture/retention.service.ts) removes whole days before the
//   Silo's window, and their roll-up rows.

import type { SiloView } from '../../contracts/siloes/siloes.contract.ts';
import { registerSiloSource } from '../../contracts/connect-registry/siloSource.contract.ts';
import type { ObjectKey } from '../../infra/objectStorage.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Silo } from '../../models/siloes/index.model.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { seriesHoldingRepo, siloRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import {
  dayFile, dayStart, decodePoints, decodeRollUp, encodePoints, encodeRollUp, hourFile, mergePoints, rawFile, replaceWindows, rollUp, seriesKey, seriesPrefix,
  DAY_MS, HOUR_MS, monthStart, yearStart,
} from '../../utils/seriesStore.util.ts';
import { instantOf, type Point } from '../../utils/timeSeries.util.ts';
import { loadSilo, loadSiloView, open, person, requireSiloes, type Context } from '../siloes-capture/deps.service.ts';
import { nameTaken } from '../siloes-capture/siloes.service.ts';
import { demand, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import { chosenStores, NOT_PERMITTED, recordStoreAcknowledged, type ImportDeps } from './import.service.ts';
import type { KeptInChoice } from '../../contracts/siloes/import.contract.ts';

/** The manifest a series Silo answers through. */
export function seriesManifestOf(silo: { id: string; name: string }): Record<string, unknown> {
  return {
    schemaVersion: '1',
    identity: { name: `${silo.name} (Silo)`.slice(0, 200), provider: 'Silo', version: '1.0.0' },
    transport: { viaAgent: false, store: { kind: 'silo', siloId: silo.id } },
    protocol: { kind: 'series' },
    auth: { strategy: 'none', fields: [] },
    objects: [{
      name: 'points', label: 'Points', identifier: ['series', 'at'],
      fields: [
        { name: 'series', type: 'string', nullable: false, path: '$series' },
        { name: 'at', type: 'date-time', nullable: false, path: '$time' },
        { name: 'value', type: 'number', nullable: false, path: '$value' },
      ],
      source: { kind: 'series' },
      pushdown: {
        filters: [{ field: 'series', ops: ['eq', 'in'] }, { field: 'at', ops: ['gte', 'gt', 'lt', 'lte'] }],
        aggregates: { functions: ['count', 'sum', 'min', 'max', 'avg'], groupBy: true, windows: true },
      },
    }],
  };
}

/** The Silo answers as a source (66.5), registered for the person who made it; with it the Silo is active. */
async function answerAsSource(deps: ImportDeps, ctx: Context, silo: Silo): Promise<void> {
  const pool = deps.databases.pool('control');
  const markingIds = await inTransaction(pool, ctx.request, async (db) => (await resourceMarkingRepo.markingsFor(db, 'silo', [silo.id])).map((m) => m.markingId),
    { readOnly: true });
  const source = await deps.services.call(registerSiloSource, {
    params: { siloId: silo.id }, body: { name: silo.name, document: seriesManifestOf(silo) as never, markingIds },
  }, { request: ctx.request, correlationId: ctx.correlationId });
  await inTransaction(pool, ctx.request, async (db) => {
    const fresh = (await siloRepo.findById(db, silo.id))!;
    await siloRepo.update(db, silo.id, {
      sourceConnectionId: source.connectionId, status: fresh.status === 'provisioning' ? 'active' : fresh.status, version: String(BigInt(fresh.version) + 1n) as never,
    });
  });
}

export async function createSeriesSilo(deps: ImportDeps, ctx: Context, input: {
  name: string; purpose: string; retentionDays: number; keptIn?: { files: NonNullable<KeptInChoice['files']> } | undefined; storeAcknowledged?: true | undefined;
}): Promise<SiloView> {
  await requireSiloes(deps, ctx);
  const creator = person(ctx);
  await demand(deps, ctx, 'silo.create', NOT_PERMITTED);
  // D326: the series' files kept in the organisation's own bucket or SFTP server, checked first.
  const kept = input.keptIn === undefined ? undefined : await chosenStores(deps, ctx, input.keptIn, input.storeAcknowledged);
  const organisationId = ctx.request.organisationId!;
  const id = uuidv7();
  const silo = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await siloRepo.insert(db, {
      id, organisationId, kind: 'series', name: input.name, purpose: input.purpose, retentionDays: input.retentionDays, location: deps.location,
      status: 'provisioning', storeRef: seriesPrefix(organisationId, id), createdBy: creator, ...(kept?.columns ?? {}),
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'silo_created', resource: { type: 'silo', id }, detail: { kind: 'series', retention_days: input.retentionDays, ...(kept?.detail ?? {}) }, service: 'siloes-import',
    });
    if (kept !== undefined) await recordStoreAcknowledged(db, ctx, id, kept.detail);
    return row;
  }).catch(nameTaken);
  await answerAsSource(deps, ctx, silo);
  return loadSiloView(deps, ctx, id);
}

export async function readSeriesSiloTotals(deps: ImportDeps, ctx: Context, siloId: string) {
  await requireSiloes(deps, ctx);
  await demand(deps, ctx, 'silo.import', NOT_PERMITTED);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const silo = await loadSilo(db, siloId, 'series');
    return { ...await seriesHoldingRepo.totals(db, siloId), connectionId: silo.sourceConnectionId };
  }, { readOnly: true });
}

const getOr = async (deps: ImportDeps, key: string): Promise<Buffer | undefined> => {
  try {
    return await deps.store.get('siloes', key as ObjectKey);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'storage.not_found') return undefined;
    throw error;
  }
};

export async function appendSeriesPoints(deps: ImportDeps, ctx: Context, siloId: string,
  input: { series: { name: string; points: { t: string | number; v: number }[] }[] }): Promise<{ series: number; points: number; days: number }> {
  await requireSiloes(deps, ctx);
  await demand(deps, ctx, 'silo.import', NOT_PERMITTED);
  const pool = deps.databases.pool('control');
  const silo = open(await inTransaction(pool, ctx.request, (db) => loadSilo(db, siloId, 'series'), { readOnly: true }));
  const now = deps.now();
  const keep = dayStart(now - silo.retentionDays * DAY_MS);
  // Each series' points by day, checked whole before anything is written.
  const bySeries = new Map<string, Map<number, Point[]>>();
  let refused = 0;
  for (const s of input.series) {
    const days = bySeries.get(s.name) ?? new Map<number, Point[]>();
    for (const p of s.points) {
      const t = instantOf(p.t);
      if (t === undefined || !Number.isFinite(p.v) || t < keep || t > now + DAY_MS) { refused += 1; continue; }
      const day = dayStart(t);
      days.set(day, [...days.get(day) ?? [], { t: Math.round(t), v: p.v }]);
    }
    bySeries.set(s.name, days);
  }
  if (refused > 0) {
    throw new AppError('validation', `${refused} points have a time that does not read, a value that is not a finite number, a time older than the Silo keeps, or a time more than a day ahead`, {
      code: 'series.points_refused', details: { refused },
    });
  }
  const prefix = silo.storeRef ?? seriesPrefix(silo.organisationId, silo.id);
  const keys = new Map([...bySeries.keys()].map((name) => [name, seriesKey(silo.id, name)]));
  let points = 0;
  let days = 0;
  await inTransaction(pool, ctx.request, async (db) => {
    const held = new Map((await seriesHoldingRepo.lockForWrite(db, silo.organisationId, silo.id, [...keys.values()])).map((h) => [h.seriesKey, h]));
    for (const [name, byDay] of bySeries) {
      const key = keys.get(name)!;
      const holding = held.get(key)!;
      let pointsDelta = 0;
      let bytesDelta = 0;
      let first = holding.firstAt === null ? Number.POSITIVE_INFINITY : Date.parse(holding.firstAt);
      let last = holding.lastAt === null ? Number.NEGATIVE_INFINITY : Date.parse(holding.lastAt);
      for (const [day, incoming] of [...byDay].sort(([a], [b]) => a - b)) {
        const rawKey = rawFile(prefix, key, day);
        const before = await getOr(deps, rawKey);
        const was = before === undefined ? [] : await decodePoints(before);
        const merged = mergePoints(was, incoming);
        const bytes = encodePoints(merged);
        await deps.store.put('siloes', rawKey as ObjectKey, bytes, 'application/vnd.apache.parquet');
        pointsDelta += merged.length - was.length;
        bytesDelta += bytes.length - (before?.length ?? 0);
        first = Math.min(first, merged[0]!.t);
        last = Math.max(last, merged.at(-1)!.t);
        // The day's own hours in the month's roll-up, and its row in the year's.
        const monthKey = hourFile(prefix, key, monthStart(day));
        const month = await getOr(deps, monthKey);
        await deps.store.put('siloes', monthKey as ObjectKey,
          encodeRollUp(replaceWindows(month === undefined ? [] : await decodeRollUp(month), day, day + DAY_MS, rollUp(merged, HOUR_MS))), 'application/vnd.apache.parquet');
        const yearKey = dayFile(prefix, key, yearStart(day));
        const year = await getOr(deps, yearKey);
        await deps.store.put('siloes', yearKey as ObjectKey,
          encodeRollUp(replaceWindows(year === undefined ? [] : await decodeRollUp(year), day, day + DAY_MS, rollUp(merged, DAY_MS))), 'application/vnd.apache.parquet');
        days += 1;
      }
      points += [...byDay.values()].reduce((n, list) => n + list.length, 0);
      await seriesHoldingRepo.update(db, { organisationId: silo.organisationId, siloId: silo.id, seriesKey: key }, {
        points: String(BigInt(holding.points) + BigInt(pointsDelta)), bytes: String(BigInt(holding.bytes) + BigInt(bytesDelta)),
        firstAt: new Date(first).toISOString(), lastAt: new Date(last).toISOString(),
      });
    }
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'series_points_appended', resource: { type: 'silo', id: silo.id }, detail: { series: bySeries.size, points, days }, service: 'siloes-import',
    });
  });
  return { series: bySeries.size, points, days };
}
