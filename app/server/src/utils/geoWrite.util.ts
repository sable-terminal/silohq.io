// Geographic files written (D354): features, each a geometry in WGS84 and its properties, as
// GeoJSON, KML, KMZ, GPX, a zipped Shapefile or a GeoPackage, each read back by geoFiles.util.ts
// as any such file is. Pure: no I/O.
//
// - GeoJSON: a FeatureCollection (RFC 7946), the export's head as its "silo.export" member.
// - KML (and KMZ, a zip holding doc.kml): a Placemark a feature, its properties as ExtendedData,
//   its name the first text property; points, lines, polygons with their holes, and multi-geometries.
// - GPX 1.1: points as waypoints, lines as tracks (a segment each, with times where the feature has
//   them). GPX holds no areas: polygons are left out and counted in its description, never drawn as lines.
// - Shapefile: one geometry type a set of files, so a mixed layer is a set each (name_points,
//   name_lines, name_polygons, name_multipoints) in one zip, each .shp, .shx, .dbf (attributes as
//   text, numbers and logicals, names cut to ten characters and kept distinct), .prj (WGS84) and
//   .cpg (UTF-8). Rings are written clockwise for an outer boundary and anticlockwise for a hole,
//   as the format has them.
// - GeoPackage 1.3: a SQLite file (sqliteWrite.util.ts) with its spatial reference systems, its
//   contents and geometry columns, and the feature table: an fid, the geometry as GeoPackage binary
//   (a header with its envelope, then WKB) and a column a property.

import type { Geometry, Position } from './geometry.util.ts';
import { bboxOf, orientRings } from './geometry.util.ts';
import { writeSqlite } from './sqliteWrite.util.ts';
import { zipFiles } from './zipWrite.util.ts';

export interface WriteFeature {
  geometry: Geometry;
  properties: Record<string, string | number | boolean | null>;
  times?: (string | null)[];
}
export interface GeoExport { name: string; meta: string; features: readonly WriteFeature[] }
export type GeoWriteFormat = 'geojson' | 'kml' | 'kmz' | 'gpx' | 'shapefile' | 'geopackage';

const xml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

/** The property names in the order first seen. */
function propertyNames(features: readonly WriteFeature[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of features) for (const k of Object.keys(f.properties)) if (!seen.has(k)) { seen.add(k); out.push(k); }
  return out;
}

// ----------------------------------------------------------------------------- GeoJSON

export function writeGeoJson(x: GeoExport): Buffer {
  return Buffer.from(JSON.stringify({
    type: 'FeatureCollection', name: x.name, 'silo.export': JSON.parse(x.meta),
    features: x.features.map((f) => ({ type: 'Feature', geometry: f.geometry, properties: f.properties })),
  }), 'utf8');
}

// ----------------------------------------------------------------------------- KML and KMZ

const coords = (ps: readonly Position[]) => ps.map(([lon, lat]) => `${lon},${lat}`).join(' ');

function kmlGeometry(g: Geometry): string {
  switch (g.type) {
    case 'Point': return `<Point><coordinates>${coords([g.coordinates])}</coordinates></Point>`;
    case 'LineString': return `<LineString><coordinates>${coords(g.coordinates)}</coordinates></LineString>`;
    case 'Polygon': return polygonKml(g.coordinates);
    case 'MultiPoint': return `<MultiGeometry>${g.coordinates.map((p) => kmlGeometry({ type: 'Point', coordinates: p })).join('')}</MultiGeometry>`;
    case 'MultiLineString': return `<MultiGeometry>${g.coordinates.map((l) => kmlGeometry({ type: 'LineString', coordinates: l })).join('')}</MultiGeometry>`;
    case 'MultiPolygon': return `<MultiGeometry>${g.coordinates.map(polygonKml).join('')}</MultiGeometry>`;
    case 'GeometryCollection': return `<MultiGeometry>${g.geometries.map(kmlGeometry).join('')}</MultiGeometry>`;
  }
}

function polygonKml(rings: readonly Position[][]): string {
  const [outer, ...holes] = rings;
  return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(outer ?? [])}</coordinates></LinearRing></outerBoundaryIs>${
    holes.map((h) => `<innerBoundaryIs><LinearRing><coordinates>${coords(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('')}</Polygon>`;
}

export function writeKml(x: GeoExport): Buffer {
  const placemarks = x.features.map((f) => {
    const name = Object.values(f.properties).find((v) => typeof v === 'string');
    const data = Object.entries(f.properties).map(([k, v]) => `<Data name="${xml(k)}"><value>${v === null ? '' : xml(String(v))}</value></Data>`).join('');
    return `<Placemark>${name === undefined ? '' : `<name>${xml(String(name))}</name>`}<ExtendedData>${data}</ExtendedData>${kmlGeometry(f.geometry)}</Placemark>`;
  });
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(x.name)}</name>`
    + `<ExtendedData><Data name="silo.export"><value>${xml(x.meta)}</value></Data></ExtendedData>\n${placemarks.join('\n')}\n</Document></kml>\n`, 'utf8');
}

export function writeKmz(x: GeoExport): Buffer {
  return zipFiles([['doc.kml', writeKml(x)]]);
}

// ----------------------------------------------------------------------------- GPX

export function writeGpx(x: GeoExport): { bytes: Buffer; areasLeftOut: number } {
  const waypoints: string[] = [];
  const tracks: string[] = [];
  let areasLeftOut = 0;
  const nameOf = (f: WriteFeature) => {
    const n = Object.values(f.properties).find((v) => typeof v === 'string');
    return n === undefined ? '' : `<name>${xml(String(n))}</name>`;
  };
  const visit = (g: Geometry, f: WriteFeature) => {
    if (g.type === 'Point') waypoints.push(`<wpt lat="${g.coordinates[1]}" lon="${g.coordinates[0]}">${nameOf(f)}</wpt>`);
    else if (g.type === 'MultiPoint') g.coordinates.forEach((p) => visit({ type: 'Point', coordinates: p }, f));
    else if (g.type === 'LineString') {
      const points = g.coordinates.map(([lon, lat], i) => `<trkpt lat="${lat}" lon="${lon}">${f.times?.[i] ? `<time>${xml(f.times[i]!)}</time>` : ''}</trkpt>`).join('');
      tracks.push(`<trk>${nameOf(f)}<trkseg>${points}</trkseg></trk>`);
    } else if (g.type === 'MultiLineString') {
      tracks.push(`<trk>${nameOf(f)}${g.coordinates.map((l) => `<trkseg>${l.map(([lon, lat]) => `<trkpt lat="${lat}" lon="${lon}"/>`).join('')}</trkseg>`).join('')}</trk>`);
    } else if (g.type === 'GeometryCollection') g.geometries.forEach((c) => visit(c, f));
    else areasLeftOut += 1;
  };
  for (const f of x.features) visit(f.geometry, f);
  const desc = `${x.meta}${areasLeftOut > 0 ? ` (${areasLeftOut} area${areasLeftOut === 1 ? '' : 's'} left out: GPX holds no areas)` : ''}`;
  return {
    bytes: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Silo" xmlns="http://www.topografix.com/GPX/1/1">`
      + `<metadata><name>${xml(x.name)}</name><desc>${xml(desc)}</desc></metadata>\n${waypoints.join('\n')}\n${tracks.join('\n')}\n</gpx>\n`, 'utf8'),
    areasLeftOut,
  };
}

// ----------------------------------------------------------------------------- Shapefile

const WGS84_PRJ = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

type ShapeKind = 'points' | 'lines' | 'polygons' | 'multipoints';
const SHAPE_TYPE: Readonly<Record<ShapeKind, number>> = { points: 1, lines: 3, polygons: 5, multipoints: 8 };

function shapeKindOf(g: Geometry): ShapeKind | undefined {
  switch (g.type) {
    case 'Point': return 'points';
    case 'MultiPoint': return 'multipoints';
    case 'LineString': case 'MultiLineString': return 'lines';
    case 'Polygon': case 'MultiPolygon': return 'polygons';
    default: return undefined;
  }
}

/** A shape's record content (after its record header). */
function shapeContent(kind: ShapeKind, g: Geometry): Buffer {
  if (kind === 'points') {
    const [x, y] = (g as { coordinates: Position }).coordinates;
    const b = Buffer.alloc(20);
    b.writeInt32LE(1, 0); b.writeDoubleLE(x, 4); b.writeDoubleLE(y, 12);
    return b;
  }
  const [minX, minY, maxX, maxY] = bboxOf(g);
  if (kind === 'multipoints') {
    const ps = (g as { coordinates: Position[] }).coordinates;
    const b = Buffer.alloc(40 + 16 * ps.length);
    b.writeInt32LE(8, 0); b.writeDoubleLE(minX, 4); b.writeDoubleLE(minY, 12); b.writeDoubleLE(maxX, 20); b.writeDoubleLE(maxY, 28);
    b.writeInt32LE(ps.length, 36);
    ps.forEach(([x, y], i) => { b.writeDoubleLE(x, 40 + i * 16); b.writeDoubleLE(y, 48 + i * 16); });
    return b;
  }
  // Parts: a line's or a ring's positions; polygons with the outer ring clockwise and holes anticlockwise.
  let parts: Position[][];
  if (kind === 'lines') parts = g.type === 'LineString' ? [g.coordinates] : (g as { coordinates: Position[][] }).coordinates;
  else {
    const oriented = orientRings(g) as { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown };
    const polygons = oriented.type === 'Polygon' ? [oriented.coordinates as Position[][]] : oriented.coordinates as Position[][][];
    // orientRings gives RFC 7946's (outer anticlockwise): the Shapefile has them the other way.
    parts = polygons.flatMap((rings) => rings.map((r) => [...r].reverse()));
  }
  const points = parts.flat();
  const b = Buffer.alloc(44 + 4 * parts.length + 16 * points.length);
  b.writeInt32LE(SHAPE_TYPE[kind], 0);
  b.writeDoubleLE(minX, 4); b.writeDoubleLE(minY, 12); b.writeDoubleLE(maxX, 20); b.writeDoubleLE(maxY, 28);
  b.writeInt32LE(parts.length, 36); b.writeInt32LE(points.length, 40);
  let at = 0;
  parts.forEach((p, i) => { b.writeInt32LE(at, 44 + i * 4); at += p.length; });
  const base = 44 + 4 * parts.length;
  points.forEach(([x, y], i) => { b.writeDoubleLE(x, base + i * 16); b.writeDoubleLE(y, base + 8 + i * 16); });
  return b;
}

function shpHeader(type: number, words: number, box: [number, number, number, number]): Buffer {
  const b = Buffer.alloc(100);
  b.writeInt32BE(9994, 0);
  b.writeInt32BE(words, 24);
  b.writeInt32LE(1000, 28);
  b.writeInt32LE(type, 32);
  b.writeDoubleLE(box[0], 36); b.writeDoubleLE(box[1], 44); b.writeDoubleLE(box[2], 52); b.writeDoubleLE(box[3], 60);
  return b;
}

/** A .dbf of the features' properties: C, N or L fields, names of at most ten characters kept distinct. */
function dbf(features: readonly WriteFeature[]): Buffer {
  const names = propertyNames(features);
  const taken = new Set<string>();
  const fields = names.map((name) => {
    const values = features.map((f) => f.properties[name] ?? null).filter((v) => v !== null);
    const type = values.length > 0 && values.every((v) => typeof v === 'boolean') ? 'L' : values.length > 0 && values.every((v) => typeof v === 'number') ? 'N' : 'C';
    let short = name.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 10) || 'field';
    for (let n = 2; taken.has(short.toUpperCase()); n++) short = `${short.slice(0, 10 - String(n).length)}${n}`;
    taken.add(short.toUpperCase());
    const decimals = type === 'N' ? Math.min(15, Math.max(0, ...values.map((v) => (String(v).split('.')[1] ?? '').length))) : 0;
    const text = (v: unknown) => (v === null || v === undefined ? '' : type === 'L' ? (v ? 'T' : 'F') : type === 'N' ? (v as number).toFixed(decimals) : String(v));
    const length = type === 'L' ? 1 : Math.min(254, Math.max(1, ...features.map((f) => Buffer.byteLength(text(f.properties[name] ?? null)))));
    return { name, short, type, length, decimals, text };
  });
  const headerLength = 32 + 32 * fields.length + 1;
  const recordLength = 1 + fields.reduce((n, f) => n + f.length, 0);
  const out = Buffer.alloc(headerLength + recordLength * features.length + 1, 0x20);
  out.fill(0, 0, headerLength);
  const now = new Date();
  out[0] = 0x03; out[1] = now.getUTCFullYear() - 1900; out[2] = now.getUTCMonth() + 1; out[3] = now.getUTCDate();
  out.writeUInt32LE(features.length, 4); out.writeUInt16LE(headerLength, 8); out.writeUInt16LE(recordLength, 10);
  out[29] = 0x00;
  fields.forEach((f, i) => {
    const at = 32 + i * 32;
    out.write(f.short, at, 'latin1');
    out[at + 11] = f.type.charCodeAt(0); out[at + 16] = f.length; out[at + 17] = f.decimals;
  });
  out[headerLength - 1] = 0x0d;
  features.forEach((feature, r) => {
    let at = headerLength + r * recordLength;
    out[at] = 0x20;
    at += 1;
    for (const f of fields) {
      let bytes = Buffer.from(f.text(feature.properties[f.name] ?? null), 'utf8');
      if (bytes.length > f.length) bytes = bytes.subarray(0, f.length);
      const cell = Buffer.alloc(f.length, 0x20);
      (f.type === 'N' ? bytes.copy(cell, f.length - bytes.length) : bytes.copy(cell, 0));
      cell.copy(out, at);
      at += f.length;
    }
  });
  out[out.length - 1] = 0x1a;
  return out;
}

export function writeShapefile(x: GeoExport): Buffer {
  const base = x.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'layer';
  const byKind = new Map<ShapeKind, WriteFeature[]>();
  for (const f of x.features) {
    const kind = shapeKindOf(f.geometry);
    if (kind !== undefined) byKind.set(kind, [...(byKind.get(kind) ?? []), f]);
  }
  const files: [string, Buffer][] = [];
  for (const [kind, features] of byKind) {
    const name = byKind.size === 1 ? base : `${base}_${kind}`;
    const contents = features.map((f) => shapeContent(kind, f.geometry));
    const boxes = features.map((f) => bboxOf(f.geometry));
    const box: [number, number, number, number] = [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
    const records: Buffer[] = [];
    const index: Buffer[] = [];
    let offset = 50;
    contents.forEach((c, i) => {
      const h = Buffer.alloc(8);
      h.writeInt32BE(i + 1, 0); h.writeInt32BE(c.length / 2, 4);
      records.push(h, c);
      const ix = Buffer.alloc(8);
      ix.writeInt32BE(offset, 0); ix.writeInt32BE(c.length / 2, 4);
      index.push(ix);
      offset += 4 + c.length / 2;
    });
    files.push([`${name}.shp`, Buffer.concat([shpHeader(SHAPE_TYPE[kind], offset, box), ...records])]);
    files.push([`${name}.shx`, Buffer.concat([shpHeader(SHAPE_TYPE[kind], 50 + 4 * contents.length, box), ...index])]);
    files.push([`${name}.dbf`, dbf(features)], [`${name}.prj`, Buffer.from(WGS84_PRJ, 'latin1')], [`${name}.cpg`, Buffer.from('UTF-8', 'latin1')]);
  }
  files.push(['silo-export.json', Buffer.from(x.meta, 'utf8')]);
  return zipFiles(files);
}

// ----------------------------------------------------------------------------- GeoPackage

/** Well-known binary, little-endian. */
export function toWkb(g: Geometry): Buffer {
  const parts: Buffer[] = [];
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); parts.push(b); };
  const pt = ([x, y]: Position) => { const b = Buffer.alloc(16); b.writeDoubleLE(x, 0); b.writeDoubleLE(y, 8); parts.push(b); };
  const ring = (ps: readonly Position[]) => { u32(ps.length); ps.forEach(pt); };
  const write = (geom: Geometry) => {
    parts.push(Buffer.from([1]));
    switch (geom.type) {
      case 'Point': u32(1); pt(geom.coordinates); break;
      case 'LineString': u32(2); ring(geom.coordinates); break;
      case 'Polygon': u32(3); u32(geom.coordinates.length); geom.coordinates.forEach(ring); break;
      case 'MultiPoint': u32(4); u32(geom.coordinates.length); geom.coordinates.forEach((p) => write({ type: 'Point', coordinates: p })); break;
      case 'MultiLineString': u32(5); u32(geom.coordinates.length); geom.coordinates.forEach((l) => write({ type: 'LineString', coordinates: l })); break;
      case 'MultiPolygon': u32(6); u32(geom.coordinates.length); geom.coordinates.forEach((p) => write({ type: 'Polygon', coordinates: p })); break;
      case 'GeometryCollection': u32(7); u32(geom.geometries.length); geom.geometries.forEach(write); break;
    }
  };
  write(g);
  return Buffer.concat(parts);
}

/** GeoPackage binary: GP, version 0, little-endian with an XY envelope, the srs id, the envelope, then WKB. */
function gpkgBlob(g: Geometry): Buffer {
  const head = Buffer.alloc(8 + 32);
  head.write('GP', 0, 'latin1');
  head[2] = 0;
  head[3] = 0b0000_0011; // little-endian, envelope [minx, maxx, miny, maxy]
  head.writeInt32LE(4326, 4);
  const [minX, minY, maxX, maxY] = bboxOf(g);
  head.writeDoubleLE(minX, 8); head.writeDoubleLE(maxX, 16); head.writeDoubleLE(minY, 24); head.writeDoubleLE(maxY, 32);
  return Buffer.concat([head, toWkb(g)]);
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function writeGeoPackage(x: GeoExport, at: Date): Buffer {
  const table = (x.name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1').slice(0, 60) || 'features').toLowerCase();
  const names = propertyNames(x.features).filter((n) => n.toLowerCase() !== 'fid' && n.toLowerCase() !== 'geom');
  const typeOf = (name: string) => {
    const values = x.features.map((f) => f.properties[name] ?? null).filter((v) => v !== null);
    if (values.length > 0 && values.every((v) => typeof v === 'boolean')) return 'BOOLEAN';
    if (values.length > 0 && values.every((v) => typeof v === 'number' && Number.isInteger(v))) return 'INTEGER';
    if (values.length > 0 && values.every((v) => typeof v === 'number')) return 'REAL';
    return 'TEXT';
  };
  const types = names.map(typeOf);
  const geometryTypes = new Set(x.features.map((f) => f.geometry.type.toUpperCase()));
  const geometryType = geometryTypes.size === 1 ? [...geometryTypes][0]! : 'GEOMETRY';
  const boxes = x.features.map((f) => bboxOf(f.geometry));
  const box = boxes.length === 0 ? [null, null, null, null] : [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
  const stamp = at.toISOString().replace(/\.\d{3}Z$/, '.000Z');
  const wgs84 = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';
  return writeSqlite([
    {
      name: 'gpkg_spatial_ref_sys',
      columns: ['srs_name TEXT NOT NULL', 'srs_id INTEGER NOT NULL PRIMARY KEY', 'organization TEXT NOT NULL', 'organization_coordsys_id INTEGER NOT NULL',
        'definition TEXT NOT NULL', 'description TEXT'],
      rows: [
        { rowid: -1, values: ['Undefined cartesian SRS', null, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system'] },
        { rowid: 0, values: ['Undefined geographic SRS', null, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system'] },
        { rowid: 4326, values: ['WGS 84 geodetic', null, 'EPSG', 4326, wgs84, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid'] },
      ],
    },
    {
      name: 'gpkg_contents',
      columns: ['table_name TEXT NOT NULL PRIMARY KEY', 'data_type TEXT NOT NULL', 'identifier TEXT UNIQUE', "description TEXT DEFAULT ''",
        "last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))", 'min_x DOUBLE', 'min_y DOUBLE', 'max_x DOUBLE', 'max_y DOUBLE', 'srs_id INTEGER'],
      constraints: ['CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)'],
      rows: [{ rowid: 1, values: [table, 'features', x.name, x.meta, stamp, ...box, 4326] }],
      autoIndexes: [[0], [2]],
    },
    {
      name: 'gpkg_geometry_columns',
      columns: ['table_name TEXT NOT NULL', 'column_name TEXT NOT NULL', 'geometry_type_name TEXT NOT NULL', 'srs_id INTEGER NOT NULL', 'z TINYINT NOT NULL', 'm TINYINT NOT NULL'],
      constraints: ['CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name)', 'CONSTRAINT uk_gc_table_name UNIQUE (table_name)',
        'CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name)', 'CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id)'],
      rows: [{ rowid: 1, values: [table, 'geom', geometryType, 4326, 0, 0] }],
      autoIndexes: [[0, 1], [0]],
    },
    {
      name: table,
      columns: ['fid INTEGER PRIMARY KEY', `geom ${geometryType}`, ...names.map((n, i) => `${quoted(n)} ${types[i]}`)],
      rows: x.features.map((f, i) => ({
        rowid: i + 1,
        values: [null, gpkgBlob(f.geometry), ...names.map((n, j) => {
          const v = f.properties[n] ?? null;
          return v === null ? null : types[j] === 'BOOLEAN' ? (v ? 1 : 0) : typeof v === 'boolean' ? String(v) : types[j] === 'TEXT' ? String(v) : v as number;
        })],
      })),
    },
  ], { applicationId: 0x47504b47, userVersion: 10_300 });
}

export function writeGeo(format: GeoWriteFormat, x: GeoExport, at: Date): { bytes: Buffer; note?: string } {
  switch (format) {
    case 'geojson': return { bytes: writeGeoJson(x) };
    case 'kml': return { bytes: writeKml(x) };
    case 'kmz': return { bytes: writeKmz(x) };
    case 'gpx': {
      const gpx = writeGpx(x);
      return { bytes: gpx.bytes, ...(gpx.areasLeftOut > 0 ? { note: `${gpx.areasLeftOut} areas left out: GPX holds no areas` } : {}) };
    }
    case 'shapefile': return { bytes: writeShapefile(x) };
    case 'geopackage': return { bytes: writeGeoPackage(x, at) };
  }
}
