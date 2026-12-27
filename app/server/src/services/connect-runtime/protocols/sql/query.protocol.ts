// The SQL engine's statement generator: the native part of a plan step as one SELECT in the
// connection's dialect. Generated, never written by hand (decision 2026-11-01):
// identifiers come only from the manifest and are quoted by the dialect; every value is a
// bound parameter; operators, directions and aggregates come from the builder's closed
// keyword list. Dialects differ here and only here: row limits, LIKE escaping and (D310) where
// things are. A geometry column is read as GeoJSON (WKT from SQL Server and Oracle) and filtered
// by each engine's own spatial functions on WGS84 (SRID 4326): PostGIS (on geography, metres),
// SQL Server (geography), Oracle Spatial (SDO operators, which need the column's spatial index),
// MySQL 8 (geographic SRS), Snowflake and BigQuery (GEOGRAPHY). Shapes go as GeoJSON, or WKT with
// their rings turned anticlockwise where the engine reads orientation. Databricks is not given
// spatial filters: they are computed in Silo. A manifest declares a spatial operator native only
// once conformance has run it on the source (spec 17.2).

import type { ManifestField, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit, StepFilter, StepWindow } from '../../../../contracts/connect/step.contract.ts';
import { ident, keyword, render, sql, type Dialect, type RenderedSql, type SqlFragment } from '../../../../utils/sqlBuilder.util.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { orientRings, toWkt } from '../../../../utils/geometry.util.ts';
import { boxPolygon, isSpatialOp, spatialOperand, type SpatialOperand } from '../../../../utils/spatialFilter.util.ts';
import { fixedWindow } from '../../../../utils/timeSeries.util.ts';

const COMPARISON = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;

// LIKE patterns: the value is matched literally. BigQuery escapes with a backslash and has
// no ESCAPE clause; every other grammar here takes ESCAPE '!'.
function likePattern(dialect: Dialect, value: string, kind: 'contains' | 'starts_with'): string {
  const escaped = dialect === 'bigquery' ? value.replace(/[\\%_]/g, (c) => `\\${c}`) : value.replace(/[!%_]/g, (c) => `!${c}`);
  return kind === 'contains' ? `%${escaped}%` : `${escaped}%`;
}

function like(dialect: Dialect, column: SqlFragment, pattern: string): SqlFragment {
  return dialect === 'bigquery' ? sql`${column} like ${pattern}` : sql`${column} like ${pattern} escape '!'`;
}

/** A spatial filter in the dialect's own functions (D310). */
function spatialCondition(dialect: Dialect, column: SqlFragment, operand: SpatialOperand): SqlFragment {
  const shape = operand.op === 'in_bbox' ? boxPolygon(operand.box) : operand.op === 'within_distance' ? undefined : orientRings(operand.geometry);
  const geojson = shape === undefined ? '' : JSON.stringify(shape);
  const wkt = shape === undefined ? '' : toWkt(shape);
  const meets = operand.op === 'in_bbox' ? 'intersects' : operand.op;
  switch (dialect) {
    case 'postgres':
      if (operand.op === 'within_distance') {
        return sql`ST_DWithin(${column}::geography, ST_SetSRID(ST_MakePoint(${operand.point[0]}, ${operand.point[1]}), 4326)::geography, ${operand.metres})`;
      }
      return meets === 'within' ? sql`ST_Within(${column}::geometry, ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326))`
        : sql`ST_Intersects(${column}::geometry, ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326))`;
    case 'sqlserver':
      if (operand.op === 'within_distance') return sql`${column}.STDistance(geography::Point(${operand.point[1]}, ${operand.point[0]}, 4326)) <= ${operand.metres}`;
      return meets === 'within' ? sql`${column}.STWithin(geography::STGeomFromText(${wkt}, 4326)) = 1`
        : sql`${column}.STIntersects(geography::STGeomFromText(${wkt}, 4326)) = 1`;
    case 'oracle':
      if (operand.op === 'within_distance') {
        return sql`SDO_WITHIN_DISTANCE(${column}, SDO_GEOMETRY(2001, 4326, SDO_POINT_TYPE(${operand.point[0]}, ${operand.point[1]}, NULL), NULL, NULL), ${`distance=${operand.metres} unit=M`}) = 'TRUE'`;
      }
      return meets === 'within' ? sql`SDO_INSIDE(${column}, SDO_GEOMETRY(${wkt}, 4326)) = 'TRUE'` : sql`SDO_ANYINTERACT(${column}, SDO_GEOMETRY(${wkt}, 4326)) = 'TRUE'`;
    case 'mysql':
      if (operand.op === 'within_distance') {
        return sql`ST_Distance(${column}, ST_GeomFromGeoJSON(${JSON.stringify({ type: 'Point', coordinates: operand.point })})) <= ${operand.metres}`;
      }
      return meets === 'within' ? sql`ST_Within(${column}, ST_GeomFromGeoJSON(${geojson}))` : sql`ST_Intersects(${column}, ST_GeomFromGeoJSON(${geojson}))`;
    case 'snowflake':
      if (operand.op === 'within_distance') return sql`ST_DWITHIN(${column}, ST_MAKEPOINT(${operand.point[0]}, ${operand.point[1]}), ${operand.metres})`;
      return meets === 'within' ? sql`ST_WITHIN(${column}, TO_GEOGRAPHY(${geojson}))` : sql`ST_INTERSECTS(${column}, TO_GEOGRAPHY(${geojson}))`;
    case 'bigquery':
      if (operand.op === 'within_distance') return sql`ST_DWITHIN(${column}, ST_GEOGPOINT(${operand.point[0]}, ${operand.point[1]}), ${operand.metres})`;
      return meets === 'within' ? sql`ST_WITHIN(${column}, ST_GEOGFROMGEOJSON(${geojson}))` : sql`ST_INTERSECTS(${column}, ST_GEOGFROMGEOJSON(${geojson}))`;
    case 'databricks':
      throw new AppError('validation', 'spatial filters on Databricks are computed in Silo, not by the source', { code: 'connect.spatial_not_native' });
  }
}

/**
 * D311: seconds since the Unix epoch of a timestamp column, each engine's own way; a time
 * without an offset (a timestamp without a zone) counts as UTC, as Silo reads it everywhere.
 */
function epochSeconds(dialect: Dialect, column: SqlFragment): SqlFragment {
  switch (dialect) {
    case 'postgres': return sql`extract(epoch from ${column})`;
    case 'sqlserver': return sql`datediff_big(second, cast('1970-01-01' as datetime2), ${column})`;
    case 'oracle': return sql`((cast(${column} as date) - date '1970-01-01') * 86400)`;
    case 'mysql': return sql`timestampdiff(second, '1970-01-01 00:00:00', ${column})`;
    case 'snowflake': return sql`date_part(epoch_second, ${column})`;
    case 'bigquery': return sql`unix_seconds(${column})`;
    case 'databricks': return sql`unix_timestamp(${column})`;
  }
}

/**
 * The start of the window a timestamp falls in, epoch milliseconds: floor((t - origin) / width)
 * * width + origin, the same arithmetic Silo does (utils/timeSeries.util.ts). SQL Server divides
 * integers as integers, so its width is a float.
 */
function windowStart(dialect: Dialect, column: SqlFragment, window: StepWindow): SqlFragment {
  const { width, origin } = fixedWindow(window.every, window.unit);
  const seconds = width / 1000;
  const at = origin / 1000;
  const divisor = dialect === 'sqlserver' ? sql`cast(${seconds} as float)` : sql`${seconds}`;
  return sql`(floor((${epochSeconds(dialect, column)} - ${at}) / ${divisor}) * ${seconds} + ${at}) * 1000`;
}

/** A field as the SELECT reads it: a geometry column as GeoJSON (WKT where the engine writes no GeoJSON), so Silo reads it whatever the engine (D310). */
function selectColumn(dialect: Dialect, column: SqlFragment, field: ManifestField): SqlFragment {
  if (field.type !== 'geometry') return column;
  switch (dialect) {
    case 'postgres': return sql`ST_AsGeoJSON(${column}::geometry)`;
    case 'sqlserver': return sql`${column}.STAsText()`;
    case 'oracle': return sql`SDO_UTIL.TO_WKTGEOMETRY(${column})`;
    case 'mysql': return sql`ST_AsGeoJSON(${column})`;
    case 'snowflake': return sql`ST_ASGEOJSON(${column})`;
    case 'bigquery': return sql`ST_ASGEOJSON(${column})`;
    case 'databricks': return column;
  }
}

function condition(dialect: Dialect, column: SqlFragment, filter: StepFilter): SqlFragment {
  if (isSpatialOp(filter.op)) {
    const operand = spatialOperand(filter.op, filter.value);
    if (typeof operand === 'string') throw new AppError('validation', operand, { code: 'step.filter_value' });
    return spatialCondition(dialect, column, operand);
  }
  switch (filter.op) {
    case 'eq': case 'ne': case 'lt': case 'lte': case 'gt': case 'gte':
      return sql`${column} ${keyword(COMPARISON[filter.op])} ${filter.value}`;
    case 'in':
      return sql`${column} in (${sql.list(filter.value as unknown[])})`;
    case 'contains':
    case 'starts_with':
      return like(dialect, column, likePattern(dialect, String(filter.value), filter.op));
    // D380: a database's search on one column: every word, contained, in any case (as Silo and the Object Index test it).
    case 'search': {
      const words = String(filter.value).split(/\s+/).filter((w) => w !== '');
      if (words.length === 0) return sql`1 = 1`;
      return sql`(${sql.join(words.map((w) => like(dialect, sql`lower(${column})`, likePattern(dialect, w.toLowerCase(), 'contains'))), sql` and `)})`;
    }
    case 'is_null':
      return sql`${column} is null`;
    case 'is_not_null':
      return sql`${column} is not null`;
    default:
      throw new AppError('integrity', `no SQL for ${filter.op}`, { code: 'step.filter_op' });
  }
}

function withRowLimit(dialect: Dialect, statement: SqlFragment, ordered: boolean, rows: number): SqlFragment {
  switch (dialect) {
    case 'sqlserver':
      // OFFSET ... FETCH needs an ORDER BY; an arbitrary order where the step names none.
      return ordered ? sql`${statement} offset 0 rows fetch next ${rows} rows only`
        : sql`${statement} order by (select null) offset 0 rows fetch next ${rows} rows only`;
    case 'oracle':
      return sql`${statement} fetch first ${rows} rows only`;
    case 'postgres': case 'mysql': case 'snowflake': case 'bigquery': case 'databricks':
      return sql`${statement} limit ${rows}`;
  }
}

/**
 * The native part as a statement. Columns are aliased to field names, so rows come back
 * keyed by field. fetch is the row limit: the step's native limit, or one past the bound so
 * an overflow is seen and refused.
 */
export function selectStatement(dialect: Dialect, object: ManifestObject, native: PushdownSplit['native'], fields: readonly ManifestField[],
  fetch: number): RenderedSql {
  if (object.source.kind !== 'sql') throw new AppError('integrity', 'an SQL object has an SQL source', { code: 'manifest.source_kind' });
  const source = object.source;
  const byName = new Map(object.fields.map((f) => [f.name, f]));
  const column = (name: string): SqlFragment => {
    const field = byName.get(name);
    if (field === undefined) throw new AppError('validation', 'the step names a field the object does not have', { code: 'step.field_unknown', details: { field: name } });
    if (field.key !== undefined) throw new AppError('integrity', 'a key of several columns is worked out once read, never in the database', { code: 'step.key_native' });
    return sql`${ident(field.column ?? field.name)}`;
  };
  // ENG-783: a key of several columns is read as its columns, and worked out from them (sql.protocol.ts).
  const read = [...new Map([...fields.filter((f) => f.key === undefined), ...fields.flatMap((f) => (f.key ?? []).map((k) => byName.get(k)!))]
    .filter((f) => f !== undefined).map((f) => [f.name, f])).values()];

  const table = source.schema === undefined ? ident(source.table) : ident(source.schema, source.table);
  // A table that refuses an unfiltered scan is read from the start of time on its partition column.
  const conditions = [
    ...(source.partitionColumn === undefined ? [] : [sql`${ident(source.partitionColumn)} >= ${new Date(0)}`]),
    ...native.filters.map((f) => condition(dialect, column(f.field), f)),
  ];
  const where = (statement: SqlFragment) => (conditions.length > 0 ? sql`${statement} where ${sql.join(conditions, sql` and `)}` : statement);
  const ordered = (statement: SqlFragment) => (native.sort.length > 0
    ? sql`${statement} order by ${sql.join(native.sort.map((s) => sql`${ident(s.field)} ${keyword(s.direction)}`), sql`, `)}` : statement);

  // D311: grouped by time window. The window is computed once, in a derived table, and grouped
  // by its alias, so every engine sees one expression with its values bound once.
  const window = native.aggregate?.window;
  if (native.aggregate !== null && window !== undefined) {
    const groups = native.aggregate.groupBy;
    const inputs = [...new Set(native.aggregate.measures.flatMap((m) => (m.field === undefined ? [] : [m.field])))];
    const inner = sql.join([
      sql`${windowStart(dialect, column(window.field), window)} as ${ident('w0')}`,
      ...groups.map((g, i) => sql`${column(g)} as ${ident(`g${i}`)}`),
      ...inputs.map((f, i) => sql`${column(f)} as ${ident(`m${i}`)}`),
    ], sql`, `);
    const outer = sql.join([
      sql`${ident('w0')} as ${ident(window.as)}`,
      ...groups.map((g, i) => sql`${ident(`g${i}`)} as ${ident(g)}`),
      ...native.aggregate.measures.map((m) => (m.field === undefined
        ? sql`count(*) as ${ident(m.as)}`
        : sql`${keyword(m.fn)}(${ident(`m${inputs.indexOf(m.field)}`)}) as ${ident(m.as)}`)),
    ], sql`, `);
    const keys = sql.join([ident('w0'), ...groups.map((_, i) => ident(`g${i}`))].map((k) => sql`${k}`), sql`, `);
    const statement = ordered(sql`select ${outer} from (${where(sql`select ${inner} from ${table}`)}) ${ident('w')} group by ${keys}`);
    return render(withRowLimit(dialect, statement, native.sort.length > 0, fetch), dialect);
  }

  let selected: SqlFragment;
  if (native.aggregate !== null) {
    const groups = native.aggregate.groupBy.map((g) => sql`${column(g)} as ${ident(g)}`);
    const measures = native.aggregate.measures.map((m) => (m.field === undefined
      ? sql`count(*) as ${ident(m.as)}`
      : sql`${keyword(m.fn)}(${column(m.field)}) as ${ident(m.as)}`));
    selected = sql.join([...groups, ...measures], sql`, `);
  } else {
    selected = sql.join(read.map((f) => sql`${selectColumn(dialect, column(f.name), f)} as ${ident(f.name)}`), sql`, `);
  }
  let statement = where(sql`select ${selected} from ${table}`);
  if (native.aggregate !== null && native.aggregate.groupBy.length > 0) {
    statement = sql`${statement} group by ${sql.join(native.aggregate.groupBy.map(column), sql`, `)}`;
  }
  return render(withRowLimit(dialect, ordered(statement), native.sort.length > 0, fetch), dialect);
}
