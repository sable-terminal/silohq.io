// The pushdown compiler's rules (spec 14.5): only what the manifest declares is pushed
// down, and a limit or sort only when nothing residual could change its meaning; and the
// SQL engine's generated statement in each dialect.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { manifestSchema, type Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import { planStep, type PlanStepInput } from '../../src/contracts/connect/step.contract.ts';
import { selectStatement } from '../../src/services/connect-runtime/protocols/sql/query.protocol.ts';
import { applyResidual } from '../../src/services/connect-runtime/engine.service.ts';
import { objectOf, restPatches, splitPushdown, withoutFailing } from '../../src/services/pushdown-compiler/compile.service.ts';
import { runSuite } from '../../src/services/conformance/suite.service.ts';
import { protocolIssues } from '../../src/services/connect-runtime/protocols/checks.protocol.ts';

const sqlManifest = (dialect: string): Manifest => manifestSchema.parse({
  schemaVersion: '1', identity: { name: 'Orders', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: true },
  protocol: { kind: 'sql', dialect }, auth: { strategy: 'none' },
  objects: [{
    name: 'orders', identifier: ['id'],
    fields: [{ name: 'id', type: 'integer' }, { name: 'region', type: 'string', column: 'Region Name' }, { name: 'amount', type: 'number' },
      { name: 'note', type: 'string' }],
    source: { kind: 'sql', schema: 'sales', table: 'orders' },
    pushdown: {
      filters: [{ field: 'id', ops: ['eq', 'in', 'gt'] }, { field: 'note', ops: ['contains', 'search'] }],
      sort: [{ field: 'amount' }],
      aggregates: { functions: ['count', 'sum'], groupBy: true },
    },
  }],
});

const restManifest: Manifest = manifestSchema.parse({
  schemaVersion: '1', identity: { name: 'CRM', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: 'https://api.example.com' },
  protocol: { kind: 'rest' }, auth: { strategy: 'none' }, params: [{ name: 'portal', label: 'Portal' }],
  objects: [{
    name: 'deals', identifier: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'stage', type: 'string' }, { name: 'amount', type: 'number' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/deals' }, records: { jsonata: 'items' } },
    pushdown: {
      filters: [
        { field: 'stage', ops: ['eq', 'in'], patch: { cel: 'op == "in" ? {"query": {"stages": value.join(",")}} : {"query": {"stage": value}}' } },
      ],
      sort: [{ field: 'amount', patch: { cel: '{"query": {"order": field + ":" + direction, "portal": params.portal}}' } }],
      limit: { patch: { cel: '{"query": {"per_page": string(limit)}}' } },
    },
  }],
});

const split = (m: Manifest, step: PlanStepInput) => splitPushdown(m, objectOf(m, step.object), planStep.parse(step));

describe('the split (spec 14.5)', () => {
  const m = sqlManifest('postgres');

  test('a filter is native exactly when its field and operator are declared', () => {
    const s = split(m, { object: 'orders', filters: [{ field: 'id', op: 'gt', value: 3 }, { field: 'id', op: 'lt', value: 9 }, { field: 'region', op: 'eq', value: 'n' }] });
    assert.deepEqual(s.native.filters.map((f) => f.op), ['gt']);
    assert.deepEqual(s.residual.filters.map((f) => `${f.field}.${f.op}`), ['id.lt', 'region.eq']);
  });

  test('a limit is native only when nothing residual could change which rows it keeps', () => {
    assert.equal(split(m, { object: 'orders', limit: 5 }).native.limit, 5);
    assert.equal(split(m, { object: 'orders', limit: 5, sort: [{ field: 'amount', direction: 'desc' }] }).native.limit, 5);
    const residualFilter = split(m, { object: 'orders', limit: 5, filters: [{ field: 'region', op: 'eq', value: 'n' }] });
    assert.equal(residualFilter.native.limit, null);
    assert.equal(residualFilter.residual.limit, 5);
    const residualSort = split(m, { object: 'orders', limit: 5, sort: [{ field: 'amount' }, { field: 'region' }] });
    assert.deepEqual([residualSort.native.sort, residualSort.native.limit], [[], null], 'sort is native only as a whole');
  });

  test('a source that lists newest first only: its sort and a limit are native newest first, and oldest first is sorted in Silo', () => {
    const newest = manifestSchema.parse({
      ...JSON.parse(JSON.stringify(restManifest)),
      objects: [{ ...JSON.parse(JSON.stringify(restManifest.objects[0])), pushdown: { filters: [], sort: [{ field: 'amount', patch: { cel: '{}' }, directions: ['desc'] }], limit: { patch: { cel: '{"query": {"per_page": string(limit)}}' } } } }],
    });
    const latest = split(newest, { object: 'deals', limit: 1, sort: [{ field: 'amount', direction: 'desc' }] });
    assert.deepEqual([latest.native.sort.length, latest.native.limit, latest.residual.sort.length, latest.residual.limit], [1, 1, 0, null]);
    const earliest = split(newest, { object: 'deals', limit: 1, sort: [{ field: 'amount', direction: 'asc' }] });
    assert.deepEqual([earliest.native.sort.length, earliest.native.limit, earliest.residual.sort.length, earliest.residual.limit], [0, null, 1, 1]);
    // Declared without directions: both, as before.
    assert.equal(split(restManifest, { object: 'deals', limit: 1, sort: [{ field: 'amount', direction: 'asc' }] }).native.limit, 1);
  });

  test('an aggregate is native when every function, grouping and filter is', () => {
    const native = split(m, { object: 'orders', aggregate: { groupBy: ['region'], measures: [{ fn: 'sum', field: 'amount', as: 'total' }] }, sort: [{ field: 'total', direction: 'desc' }], limit: 2 });
    assert.ok(native.native.aggregate !== null);
    assert.deepEqual([native.native.sort.length, native.native.limit], [1, 2]);
    const avg = split(m, { object: 'orders', aggregate: { measures: [{ fn: 'avg', field: 'amount', as: 'mean' }] } });
    assert.equal(avg.native.aggregate, null);
    const filtered = split(m, { object: 'orders', filters: [{ field: 'region', op: 'eq', value: 'n' }], aggregate: { measures: [{ fn: 'count', as: 'n' }] } });
    assert.equal(filtered.native.aggregate, null, 'a residual filter must apply before the aggregate');
    assert.equal(split(restManifest, { object: 'deals', aggregate: { measures: [{ fn: 'count', as: 'n' }] } }).native.aggregate, null, 'REST never aggregates at source');
  });

  test('unknown fields are refused', () => {
    assert.throws(() => split(m, { object: 'orders', fields: ['nope'] }), { code: 'step.field_unknown' });
    assert.throws(() => split(m, { object: 'orders', sort: [{ field: 'total' }] }), { code: 'step.field_unknown' });
  });

  test('REST: the native part becomes the manifest\'s patches, with parameters', async () => {
    const object = objectOf(restManifest, 'deals');
    const s = splitPushdown(restManifest, object, planStep.parse({
      object: 'deals', filters: [{ field: 'stage', op: 'in', value: ['won', 'lost'] }], sort: [{ field: 'amount', direction: 'desc' }], limit: 20,
    }));
    assert.deepEqual(await restPatches(object, s.native, { portal: 'p-9' }, new Date()), [
      { query: { stages: 'won,lost' } }, { query: { order: 'amount:desc', portal: 'p-9' } }, { query: { per_page: '20' } },
    ]);
  });

  test('the residual part: filter, aggregate, sort, limit, nulls last', () => {
    const rows = [{ r: 'n', a: 3 }, { r: 's', a: 1 }, { r: 'n', a: null }, { r: 's', a: 5 }, { r: 'e', a: 2 }];
    assert.deepEqual(applyResidual(rows, {
      filters: [{ field: 'a', op: 'is_not_null' }], aggregate: { groupBy: ['r'], measures: [{ fn: 'sum', field: 'a', as: 't' }, { fn: 'count', as: 'n' }] },
      sort: [{ field: 't', direction: 'desc' }], limit: 2,
    }), [{ r: 's', t: 6, n: 2 }, { r: 'n', t: 3, n: 1 }]);
    assert.deepEqual(applyResidual(rows, { filters: [], aggregate: null, sort: [{ field: 'a', direction: 'asc' }], limit: null }).map((r) => r.a), [1, 2, 3, 5, null]);
  });
});

describe('generated SQL in each dialect', () => {
  const step = (m: Manifest) => split(m, {
    object: 'orders', filters: [{ field: 'id', op: 'in', value: [1, 2] }, { field: 'note', op: 'contains', value: '50%_off' }],
    sort: [{ field: 'amount', direction: 'desc' }], limit: 10,
  }).native;
  const fields = (m: Manifest) => objectOf(m, 'orders').fields.slice(0, 2);
  const statement = (dialect: string) => {
    const m = sqlManifest(dialect);
    return selectStatement(dialect as never, objectOf(m, 'orders'), step(m), fields(m), 10);
  };

  test('postgres: quoted identifiers, numbered placeholders, LIMIT, LIKE ... ESCAPE', () => {
    const s = statement('postgres');
    assert.equal(s.text, 'select "id" as "id", "Region Name" as "region" from "sales"."orders" where "id" in ($1, $2) and "note" like $3 escape \'!\' order by "amount" desc limit $4');
    assert.deepEqual(s.values, [1, 2, '%50!%!_off%', 10]);
  });

  test('sqlserver: brackets, named placeholders, OFFSET ... FETCH', () => {
    const s = statement('sqlserver');
    assert.match(s.text, /^select \[id\] as \[id\], \[Region Name\] as \[region\] from \[sales\]\.\[orders\] where \[id\] in \(@p1, @p2\)/);
    assert.match(s.text, /order by \[amount\] desc offset 0 rows fetch next @p4 rows only$/);
    const m = sqlManifest('sqlserver');
    const unordered = selectStatement('sqlserver', objectOf(m, 'orders'), split(m, { object: 'orders', limit: 3 }).native, fields(m), 3);
    assert.match(unordered.text, /order by \(select null\) offset 0 rows fetch next @p1 rows only$/);
  });

  test('oracle: FETCH FIRST; mysql: backticks and ?; bigquery: backslash LIKE escapes, no ESCAPE clause', () => {
    assert.match(statement('oracle').text, /order by "amount" desc fetch first :4 rows only$/);
    assert.match(statement('mysql').text, /^select `id` as `id`.* where `id` in \(\?, \?\) and `note` like \? escape '!' order by `amount` desc limit \?$/);
    const bq = statement('bigquery');
    assert.match(bq.text, /`note` like @p3 order by/);
    assert.equal(bq.values[2], '%50\\%\\_off%');
  });

  test('D380 revised in D400: a database\'s search is every word in any case, as Silo matches it', () => {
    const m = sqlManifest('postgres');
    const s = selectStatement('postgres', objectOf(m, 'orders'), split(m, { object: 'orders', filters: [{ field: 'note', op: 'search', value: 'Royal MINT' }] }).native, fields(m), 10);
    assert.match(s.text, /where \(lower\("note"\) like \$1 escape '!' and lower\("note"\) like \$2 escape '!'\)/);
    assert.deepEqual(s.values.slice(0, 2), ['%royal%', '%mint%']);
    const bq = sqlManifest('bigquery');
    assert.match(selectStatement('bigquery', objectOf(bq, 'orders'), split(bq, { object: 'orders', filters: [{ field: 'note', op: 'search', value: 'Royal' }] }).native, fields(bq), 10).text,
      /lower\(`note`\) like @p1/);
  });

  test('an aggregate statement: functions from the keyword list, aliases quoted, grouped by column', () => {
    const m = sqlManifest('postgres');
    const s = selectStatement('postgres', objectOf(m, 'orders'),
      split(m, { object: 'orders', aggregate: { groupBy: ['region'], measures: [{ fn: 'count', as: 'n' }, { fn: 'sum', field: 'amount', as: 'total' }] } }).native,
      [], 101);
    assert.equal(s.text, 'select "Region Name" as "region", count(*) as "n", sum("amount") as "total" from "sales"."orders" group by "Region Name" limit $1');
  });
});

describe('where things are, in each dialect and in Silo (D310)', () => {
  const geoManifest = (dialect: string): Manifest => manifestSchema.parse({
    schemaVersion: '1', identity: { name: 'Assets', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: true },
    protocol: { kind: 'sql', dialect }, auth: { strategy: 'none' },
    objects: [{
      name: 'pumps', identifier: ['id'],
      fields: [{ name: 'id', type: 'integer' }, { name: 'site', type: 'geometry', column: 'geom' }],
      source: { kind: 'sql', table: 'pumps' },
      pushdown: { filters: [{ field: 'site', ops: ['within_distance', 'within', 'intersects', 'in_bbox'] }] },
    }],
  });
  const area = JSON.stringify({ type: 'Polygon', coordinates: [[[-0.15, 51.49], [-0.15, 51.51], [-0.11, 51.51], [-0.11, 51.49], [-0.15, 51.49]]] });
  const sqlOf = (dialect: string, filter: NonNullable<PlanStepInput['filters']>[number]) => {
    const m = geoManifest(dialect);
    const s = split(m, { object: 'pumps', filters: [filter] });
    assert.equal(s.native.filters.length, 1, 'declared: native');
    return selectStatement(dialect as never, objectOf(m, 'pumps'), s.native, objectOf(m, 'pumps').fields, 10);
  };

  test('each engine\'s own functions on WGS84, every value bound, a geometry column read as GeoJSON or WKT', () => {
    const near = { field: 'site', op: 'within_distance' as const, value: [-0.1246, 51.5007, 500] };
    const pg = sqlOf('postgres', near);
    assert.equal(pg.text, 'select "id" as "id", ST_AsGeoJSON("geom"::geometry) as "site" from "pumps" where ST_DWithin("geom"::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3) limit $4');
    assert.deepEqual(pg.values, [-0.1246, 51.5007, 500, 10]);
    assert.match(sqlOf('sqlserver', near).text, /\[geom\]\.STAsText\(\) as \[site\].* where \[geom\]\.STDistance\(geography::Point\(@p1, @p2, 4326\)\) <= @p3/);
    assert.deepEqual(sqlOf('sqlserver', near).values.slice(0, 3), [51.5007, -0.1246, 500], 'SQL Server\'s Point takes latitude first');
    const ora = sqlOf('oracle', near);
    assert.match(ora.text, /SDO_UTIL\.TO_WKTGEOMETRY\("geom"\) as "site".* where SDO_WITHIN_DISTANCE\("geom", SDO_GEOMETRY\(2001, 4326, SDO_POINT_TYPE\(:1, :2, NULL\), NULL, NULL\), :3\) = 'TRUE'/);
    assert.equal(ora.values[2], 'distance=500 unit=M');
    assert.match(sqlOf('mysql', near).text, /ST_AsGeoJSON\(`geom`\) as `site`.* where ST_Distance\(`geom`, ST_GeomFromGeoJSON\(\?\)\) <= \?/);
    assert.match(sqlOf('snowflake', near).text, /ST_DWITHIN\("geom", ST_MAKEPOINT\(\?, \?\), \?\)|ST_DWITHIN\("geom", ST_MAKEPOINT\(:1, :2\), :3\)/);
    assert.match(sqlOf('bigquery', near).text, /ST_ASGEOJSON\(`geom`\) as `site`.* where ST_DWITHIN\(`geom`, ST_GEOGPOINT\(@p1, @p2\), @p3\)/);
    assert.throws(() => sqlOf('databricks', near), { code: 'connect.spatial_not_native' });
  });

  test('shapes go as GeoJSON, or WKT turned anticlockwise where the engine reads orientation; a box is intersecting it', () => {
    const inside = { field: 'site', op: 'within' as const, value: area };
    const pg = sqlOf('postgres', inside);
    assert.match(pg.text, /ST_Within\("geom"::geometry, ST_SetSRID\(ST_GeomFromGeoJSON\(\$1\), 4326\)\)/);
    const ss = sqlOf('sqlserver', inside);
    assert.match(ss.text, /\[geom\]\.STWithin\(geography::STGeomFromText\(@p1, 4326\)\) = 1/);
    assert.equal(ss.values[0], 'POLYGON ((-0.15 51.49, -0.11 51.49, -0.11 51.51, -0.15 51.51, -0.15 51.49))', 'the clockwise ring given is turned anticlockwise');
    assert.match(sqlOf('oracle', { field: 'site', op: 'intersects', value: area }).text, /SDO_ANYINTERACT\("geom", SDO_GEOMETRY\(:1, 4326\)\) = 'TRUE'/);
    const box = sqlOf('postgres', { field: 'site', op: 'in_bbox', value: [-1, 51, 1, 52] });
    assert.match(box.text, /ST_Intersects\("geom"::geometry, ST_SetSRID\(ST_GeomFromGeoJSON\(\$1\), 4326\)\)/);
    assert.deepEqual(JSON.parse(String(box.values[0])), { type: 'Polygon', coordinates: [[[-1, 51], [1, 51], [1, 52], [-1, 52], [-1, 51]]] });
  });

  test('computed in Silo with the same meaning where the source does not: points in every form, shapes, nothing that is not a place', () => {
    const m = geoManifest('postgres');
    const rows = [
      { id: 1, site: '{"type":"Point","coordinates":[-0.1195,51.5033]}' }, { id: 2, site: 'POINT (-0.12 51.6)' }, { id: 3, site: { lat: 51.5007, lon: -0.1246 } },
      { id: 4, site: null }, { id: 5, site: 'somewhere' },
    ];
    const residual = (filter: NonNullable<PlanStepInput['filters']>[number]) => {
      const step = planStep.parse({ object: 'pumps', filters: [filter] });
      void m;
      return applyResidual(rows as never, { filters: step.filters, aggregate: null, sort: [], limit: null }).map((r) => r['id']);
    };
    assert.deepEqual(residual({ field: 'site', op: 'within_distance', value: [-0.1246, 51.5007, 500] }), [1, 3]);
    assert.deepEqual(residual({ field: 'site', op: 'within', value: area }), [1, 3]);
    assert.deepEqual(residual({ field: 'site', op: 'in_bbox', value: [-0.2, 51.55, 0, 51.7] }), [2]);
    assert.throws(() => planStep.parse({ object: 'pumps', filters: [{ field: 'site', op: 'within_distance', value: [0, 0] }] }), /longitude, latitude, metres/);
    assert.throws(() => planStep.parse({ object: 'pumps', filters: [{ field: 'site', op: 'within', value: '{"type":"Point","coordinates":[0,0]}' }] }), /polygon/);
  });
});

describe('time windows: by the source where it declares them, else in Silo, the same windows either way (D311)', () => {
  const readings = (dialect: string, windows = true): Manifest => manifestSchema.parse({
    schemaVersion: '1', identity: { name: 'Historian', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: true },
    protocol: { kind: 'sql', dialect }, auth: { strategy: 'none' },
    objects: [{
      name: 'readings', identifier: ['tag', 'at'],
      fields: [{ name: 'tag', type: 'string' }, { name: 'at', type: 'date-time', column: 'Sample Time' }, { name: 'value', type: 'number' }],
      source: { kind: 'sql', schema: 'hist', table: 'readings' },
      pushdown: { filters: [{ field: 'tag', ops: ['eq'] }, { field: 'at', ops: ['gte', 'lt'] }], aggregates: { functions: ['count', 'avg', 'max'], groupBy: true, windows } },
    }],
  });
  const windowed = (extra: object = {}) => ({
    object: 'readings', filters: [{ field: 'tag', op: 'eq', value: 'P1' }, { field: 'at', op: 'gte', value: '2026-11-26T00:00:00.000Z' }],
    aggregate: { groupBy: [], window: { field: 'at', every: 15, unit: 'minute', as: 'w' }, measures: [{ fn: 'avg', field: 'value', as: 'v' }, { fn: 'count', as: 'n' }] },
    sort: [{ field: 'w', direction: 'asc' }], ...extra,
  }) as PlanStepInput;

  test('native only where the manifest declares windows; a window groups by a timestamp, and its name is its own', () => {
    assert.notEqual(split(readings('postgres'), windowed()).native.aggregate, null);
    assert.deepEqual(split(readings('postgres'), windowed()).native.sort, [{ field: 'w', direction: 'asc' }], 'sorted by the window as the source groups');
    const residual = split(readings('postgres', false), windowed());
    assert.deepEqual([residual.native.aggregate, residual.residual.aggregate?.window?.as], [null, 'w']);
    assert.throws(() => split(readings('postgres'), windowed({ aggregate: { window: { field: 'tag', every: 1, unit: 'hour', as: 'w' }, measures: [{ fn: 'count', as: 'n' }] } })),
      (e: { code?: string }) => e.code === 'step.window_field');
    assert.equal(planStep.safeParse(windowed({ aggregate: { window: { field: 'at', every: 1, unit: 'hour', as: 'n' }, measures: [{ fn: 'count', as: 'n' }] } })).success, false);
    assert.equal(planStep.safeParse(windowed({ aggregate: { window: { field: 'at', every: 1, unit: 'month', as: 'w' }, measures: [{ fn: 'count', as: 'n' }] } })).success, false,
      'months are rolled up from days by Silo: a source buckets fixed widths');
  });

  test('a window failing conformance is computed in Silo from then on', () => {
    const m = withoutFailing(readings('postgres'), [{ object: 'readings', field: 'at', op: 'window' }]);
    assert.equal(objectOf(m, 'readings').pushdown.aggregates!.windows, false);
    assert.equal(split(m, windowed()).native.aggregate, null);
  });

  test('each engine\'s own seconds since the epoch, the window computed once in a derived table and grouped by its alias', () => {
    const statement = (dialect: string) => {
      const m = readings(dialect);
      return selectStatement(dialect as never, objectOf(m, 'readings'), split(m, windowed()).native, [], 1001);
    };
    const pg = statement('postgres');
    assert.equal(pg.text, 'select "w0" as "w", avg("m0") as "v", count(*) as "n" from (select (floor((extract(epoch from "Sample Time") - $1) / $2) * $3 + $4) * 1000 as "w0", '
      + '"value" as "m0" from "hist"."readings" where "tag" = $5 and "Sample Time" >= $6) "w" group by "w0" order by "w" asc limit $7');
    assert.deepEqual(pg.values, [0, 900, 900, 0, 'P1', '2026-11-26T00:00:00.000Z', 1001]);
    const expected: Record<string, RegExp> = {
      sqlserver: /datediff_big\(second, cast\('1970-01-01' as datetime2\), \[Sample Time\]\) - @p1\) \/ cast\(@p2 as float\)\).* group by \[w0\] order by \[w\] asc offset 0 rows fetch next @p\d+ rows only$/,
      oracle: /\(\(cast\("Sample Time" as date\) - date '1970-01-01'\) \* 86400\).*\) "w" group by "w0" order by "w" asc fetch first :\d+ rows only$/,
      mysql: /timestampdiff\(second, '1970-01-01 00:00:00', `Sample Time`\).* group by `w0` order by `w` asc limit \?$/,
      snowflake: /date_part\(epoch_second, "Sample Time"\)/,
      bigquery: /unix_seconds\(`Sample Time`\)/,
      databricks: /unix_timestamp\(`Sample Time`\)/,
    };
    for (const [dialect, pattern] of Object.entries(expected)) assert.match(statement(dialect).text, pattern, dialect);
    const weeks = readings('postgres');
    const weekly = selectStatement('postgres', objectOf(weeks, 'readings'),
      split(weeks, windowed({ aggregate: { groupBy: ['tag'], window: { field: 'at', every: 1, unit: 'week', as: 'w' }, measures: [{ fn: 'max', field: 'value', as: 'top' }] } })).native, [], 10);
    assert.match(weekly.text, /, "tag" as "g0", "value" as "m0" from .* group by "w0", "g0"/);
    assert.deepEqual(weekly.values.slice(0, 4), [345_600, 604_800, 604_800, 345_600], 'weeks from Monday 5 January 1970');
  });

  test('in Silo: the same windows, times with or without an offset read as instants, a time that does not read its own group', () => {
    const rows = [
      { tag: 'P1', at: '2026-11-26T00:14:59Z', value: 1 }, { tag: 'P1', at: '2026-11-26T01:10:00+01:00', value: 3 },
      { tag: 'P1', at: '2026-11-26 00:15:00', value: 5 }, { tag: 'P2', at: '2026-11-26T00:20:00.000Z', value: 7 }, { tag: 'P1', at: 'soon', value: 9 },
    ];
    const out = applyResidual(rows, { filters: [], sort: [{ field: 'w', direction: 'asc' }], limit: null,
      aggregate: { groupBy: ['tag'], window: { field: 'at', every: 15, unit: 'minute', as: 'w' }, measures: [{ fn: 'sum', field: 'value', as: 's' }] } });
    const quarter = Date.UTC(2026, 10, 26, 0, 15);
    assert.deepEqual(out, [
      { tag: 'P1', w: quarter - 15 * 60_000, s: 4 }, { tag: 'P1', w: quarter, s: 5 }, { tag: 'P2', w: quarter, s: 7 }, { tag: 'P1', w: null, s: 9 },
    ]);
    const since = applyResidual(rows.slice(0, 4), { filters: [{ field: 'at', op: 'gt', value: '2026-11-26T00:10:00.000Z' }], sort: [{ field: 'at', direction: 'asc' }], limit: null, aggregate: null });
    assert.deepEqual(since.map((r) => r['value']), [1, 5, 7], '01:10 at +01:00 is 00:10 UTC, not after it; 00:15 without an offset is UTC, after it, and in order');
  });

  test('conformance checks a declared window against the rows it reads: an honest source passes, one bucketing by its own clock fails', async () => {
    const m = readings('postgres');
    const data = Array.from({ length: 40 }, (_, i) => ({ tag: 'P1', at: new Date(Date.UTC(2026, 10, 25, 20) + i * 15 * 60_000).toISOString(), value: i }));
    const honest = async (s: PlanStepInput) => {
      const p = planStep.parse(s);
      return { rows: applyResidual([...data], { filters: p.filters, sort: p.sort, limit: p.limit ?? null, aggregate: p.aggregate ?? null }), stats: { pages: 1, sourceRows: data.length, typeMismatches: 0, retries: 0 } };
    };
    const local = async (s: PlanStepInput) => {
      const out = await honest(s);
      // Days on a clock five hours behind UTC.
      if (planStep.parse(s).aggregate?.window !== undefined) {
        const shifted = data.map((r) => ({ ...r, at: new Date(Date.parse(r.at) - 5 * 3_600_000).toISOString() }));
        const p = planStep.parse(s);
        return { ...out, rows: applyResidual(shifted, { filters: [], sort: [], limit: null, aggregate: p.aggregate! }) };
      }
      return out;
    };
    const outcome = async (read: typeof honest) => (await runSuite(m, ['read', 'filter_pushdown'], read as never, new AbortController().signal))
      .find((t) => t.id === 'filter_pushdown.aggregate.readings.window')?.outcome;
    assert.equal(await outcome(honest), 'passed');
    assert.equal(await outcome(local), 'failed');
  });
});

describe('a table keyed by several columns (ENG-783)', () => {
  const keyed = (extra: Record<string, unknown> = {}): Manifest => manifestSchema.parse({
    schemaVersion: '1', identity: { name: 'Visits', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: true },
    protocol: { kind: 'sql', dialect: 'postgres' }, auth: { strategy: 'none' },
    objects: [{
      name: 'visit_part', identifier: ['row_key'],
      fields: [{ name: 'visit_ref', type: 'string' }, { name: 'part_no', type: 'string' }, { name: 'qty', type: 'integer' },
        { name: 'row_key', type: 'string', nullable: false, key: ['visit_ref', 'part_no'] }],
      source: { kind: 'sql', schema: 'fieldops', table: 'visit_part' }, ...extra,
    }],
  });
  test('read as its columns, never asked of the database itself', () => {
    const m = keyed();
    const o = objectOf(m, 'visit_part');
    const s = selectStatement('postgres', o, splitPushdown(m, o, planStep.parse({ object: 'visit_part' })).native, [o.fields[3]!, o.fields[2]!], 10);
    assert.equal(s.text, 'select "qty" as "qty", "visit_ref" as "visit_ref", "part_no" as "part_no" from "fieldops"."visit_part" limit $1');
    assert.deepEqual(protocolIssues(m), []);
  });
  test('its parts are the object\'s own columns; it is never pushed down; only SQL has one', () => {
    const bad = keyed();
    bad.objects[0]!.fields[3] = { ...bad.objects[0]!.fields[3]!, key: ['visit_ref', 'nothing'] };
    assert.deepEqual(protocolIssues(bad).map((i) => i.code), ['manifest.key_fields_unknown']);
    const pushed = keyed({ pushdown: { filters: [{ field: 'row_key', ops: ['eq'] }], sort: [] } });
    assert.ok(protocolIssues(pushed).some((i) => i.code === 'manifest.key_pushdown'));
    assert.throws(() => manifestSchema.parse({ ...keyed(), objects: [{ ...keyed().objects[0]!, fields: [...keyed().objects[0]!.fields.slice(0, 3), { name: 'row_key', type: 'integer', key: ['visit_ref', 'part_no'] }] }] }));
  });
});
