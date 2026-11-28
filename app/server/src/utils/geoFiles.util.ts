// Geographic files (D310): their features, each a geometry in WGS84 and its properties, read
// from the file's bytes, never from what a client says it is.
//
// - GeoJSON: a FeatureCollection, a Feature or a bare geometry (RFC 7946: WGS84 already).
// - KML and KMZ (a zip holding doc.kml, or its only .kml): each Placemark's Point, LineString,
//   Polygon (outer and inner boundaries), MultiGeometry and gx:Track (its when and coord
//   pairs: a track with its times), with its name, description and ExtendedData values.
// - GPX: waypoints (points), routes (lines) and tracks (a line per segment, with each point's
//   time where it has one: a track over time), with their names and elevations.
// - Shapefile (a zip of .shp, .dbf, .prj and .cpg): points, lines, polygons (outer rings
//   clockwise, holes anticlockwise, each hole given to the ring that holds it) and multipoints,
//   with Z and M variants read and dropped to 2D; the .dbf's attributes by its field types; the
//   .prj's reference system recognised (WGS84, British National Grid, Web Mercator, UTM) and
//   converted; one Silo does not know is refused, never guessed.
// - GeoPackage (SQLite): every feature table its gpkg_contents names, by gpkg_geometry_columns,
//   each geometry blob's srs converted; read from the SQLite file format itself (sqliteFile.util:
//   no database engine, no SQL).
//
// Bounded: 500,000 features and 10,000,000 positions a file; past that the file is refused.
// XML with a DTD is refused, as everywhere in Silo.

import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { fromGeoJson, fromGeoPackage, positionsOf, reproject, type Geometry, type Position } from './geometry.util.ts';
import { openSqliteFile, SqliteFileError } from './sqliteFile.util.ts';
import { zipContents, zipEntries } from './zip.util.ts';

export const MAX_FEATURES = 500_000;
export const MAX_FILE_POSITIONS = 10_000_000;

export type GeoFormat = 'geojson' | 'kml' | 'kmz' | 'gpx' | 'shapefile' | 'geopackage';

export interface GeoFeature {
  geometry: Geometry;
  properties: Record<string, string | number | boolean | null>;
  /** A track's times, one per position of its line, where the file gives them (ISO 8601). */
  times?: (string | null)[];
  /** The layer or table it came from, where the file has more than one. */
  layer?: string;
}

export interface GeoFile { format: GeoFormat; features: GeoFeature[]; layers: string[] }

export class GeoFileError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

const refuse = (reason: string, message: string): never => { throw new GeoFileError(reason, message); };

class Bounds {
  features = 0;
  positions = 0;
  add(f: GeoFeature): GeoFeature {
    this.features += 1;
    this.positions += positionsOf(f.geometry).length;
    if (this.features > MAX_FEATURES) refuse('too_large', `a file holds at most ${MAX_FEATURES} features`);
    if (this.positions > MAX_FILE_POSITIONS) refuse('too_large', `a file holds at most ${MAX_FILE_POSITIONS} positions`);
    return f;
  }
}

const scalar = (v: unknown): string | number | boolean | null =>
  v === null || v === undefined ? null : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? v : JSON.stringify(v);

// ----------------------------------------------------------------------------- sniffing

/** What a geographic file is, from its bytes and name; undefined where it is not one. */
export function sniffGeo(bytes: Buffer, filename: string): GeoFormat | undefined {
  if (bytes.subarray(0, 16).toString('latin1') === 'SQLite format 3\u0000') return /\.gpkg$/i.test(filename) ? 'geopackage' : undefined;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return /\.kmz$/i.test(filename) ? 'kmz' : /\.zip$/i.test(filename) ? 'shapefile' : undefined;
  const head = bytes.subarray(0, 4096).toString('utf8').replace(/^﻿/, '').trimStart();
  if (head.startsWith('{')) return /"type"\s*:\s*"(FeatureCollection|Feature|Point|MultiPoint|LineString|MultiLineString|Polygon|MultiPolygon|GeometryCollection)"/.test(head) ? 'geojson' : undefined;
  if (head.startsWith('<')) return /<kml[\s>]/.test(head) ? 'kml' : /<gpx[\s>]/.test(head) ? 'gpx' : undefined;
  return undefined;
}

// ----------------------------------------------------------------------------- GeoJSON

function readGeoJson(bytes: Buffer): GeoFeature[] {
  let doc: unknown;
  try {
    doc = JSON.parse(bytes.toString('utf8').replace(/^﻿/, ''));
  } catch {
    return refuse('unreadable', 'the file is not JSON');
  }
  const bounds = new Bounds();
  const feature = (f: { geometry?: unknown; properties?: Record<string, unknown> | null }) => bounds.add({
    geometry: fromGeoJson(f.geometry),
    properties: Object.fromEntries(Object.entries(f.properties ?? {}).map(([k, v]) => [k, scalar(v)])),
  });
  const d = doc as { type?: string; features?: unknown[] };
  if (d.type === 'FeatureCollection') {
    return (Array.isArray(d.features) ? d.features : []).filter((f) => (f as { geometry?: unknown }).geometry !== null)
      .map((f) => feature(f as never));
  }
  if (d.type === 'Feature') return [feature(d as never)];
  return [bounds.add({ geometry: fromGeoJson(doc), properties: {} })];
}

// ----------------------------------------------------------------------------- XML (KML, GPX)

type XmlNode = Record<string, unknown>;

function parseXml(bytes: Buffer): XmlNode {
  const text = bytes.toString('utf8').replace(/^﻿/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) refuse('dtd', 'XML with a document type definition is refused');
  try {
    return new XMLParser({
      ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false,
      processEntities: true, htmlEntities: true, trimValues: true, isArray: (name) => [
        'Placemark', 'Folder', 'Document', 'Point', 'LineString', 'Polygon', 'innerBoundaryIs', 'MultiGeometry', 'Track', 'when', 'coord', 'Data', 'SimpleData',
        'SchemaData', 'wpt', 'rte', 'rtept', 'trk', 'trkseg', 'trkpt', 'LinearRing',
      ].includes(name),
    }).parse(text) as XmlNode;
  } catch {
    return refuse('unreadable', 'the file is not well-formed XML');
  }
}

const arr = (v: unknown): XmlNode[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]) as XmlNode[];
const textOf = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  const t = (v as XmlNode)['#text'];
  return t === undefined ? undefined : String(t);
};

function kmlCoordinates(text: string | undefined): Position[] {
  if (text === undefined) return refuse('coordinates', 'a KML geometry has no coordinates');
  return text.trim().split(/\s+/).filter((t) => t !== '').map((t) => {
    const [x, y] = t.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) refuse('coordinates', 'a KML coordinate is longitude,latitude[,altitude]');
    return [x!, y!] as Position;
  });
}

function kmlGeometries(node: XmlNode): { geometry: Geometry; times?: (string | null)[] }[] {
  const out: { geometry: Geometry; times?: (string | null)[] }[] = [];
  for (const p of arr(node['Point'])) out.push({ geometry: { type: 'Point', coordinates: kmlCoordinates(textOf(p['coordinates']))[0]! } });
  for (const l of arr(node['LineString'])) out.push({ geometry: { type: 'LineString', coordinates: kmlCoordinates(textOf(l['coordinates'])) } });
  for (const poly of arr(node['Polygon'])) {
    const ring = (b: unknown) => kmlCoordinates(textOf(arr((b as XmlNode)['LinearRing'])[0]?.['coordinates']));
    const outer = ring(poly['outerBoundaryIs']);
    out.push({ geometry: { type: 'Polygon', coordinates: [outer, ...arr(poly['innerBoundaryIs']).map(ring)] } });
  }
  for (const m of arr(node['MultiGeometry'])) out.push(...kmlGeometries(m));
  for (const t of arr(node['Track'])) {
    const coords = arr(t['coord']).map((c) => { const [x, y] = String(textOf(c) ?? '').trim().split(/\s+/).map(Number); return [x!, y!] as Position; });
    const times = arr(t['when']).map((w) => textOf(w) ?? null);
    if (coords.length >= 2) out.push({ geometry: { type: 'LineString', coordinates: coords }, times: times.length === coords.length ? times : coords.map(() => null) });
    else if (coords.length === 1) out.push({ geometry: { type: 'Point', coordinates: coords[0]! } });
  }
  return out;
}

function readKml(bytes: Buffer): GeoFeature[] {
  const root = parseXml(bytes)['kml'] as XmlNode | undefined;
  if (root === undefined) return refuse('unreadable', 'the file is not KML');
  const bounds = new Bounds();
  const features: GeoFeature[] = [];
  // A container's own placemarks, then those of the folders in it.
  const walk = (node: XmlNode, layer: string | undefined) => {
    for (const pm of arr(node['Placemark'])) {
      const properties: GeoFeature['properties'] = {};
      const name = textOf(pm['name']);
      const description = textOf(pm['description']);
      if (name !== undefined) properties['name'] = name;
      if (description !== undefined) properties['description'] = description;
      const extended = pm['ExtendedData'] as XmlNode | undefined;
      for (const d of arr(extended?.['Data'])) properties[String(d['@name'])] = textOf(d['value']) ?? null;
      for (const sd of arr(extended?.['SchemaData']).flatMap((s) => arr(s['SimpleData']))) properties[String(sd['@name'])] = textOf(sd) ?? null;
      const geometries = kmlGeometries(pm);
      if (geometries.length === 0) continue;
      const geometry: Geometry = geometries.length === 1 ? geometries[0]!.geometry : { type: 'GeometryCollection', geometries: geometries.map((g) => g.geometry) };
      const times = geometries.length === 1 ? geometries[0]!.times : undefined;
      features.push(bounds.add({ geometry, properties, ...(times === undefined ? {} : { times }), ...(layer === undefined ? {} : { layer }) }));
    }
    for (const container of [...arr(node['Document']), ...arr(node['Folder'])]) walk(container, textOf(container['name']) ?? layer);
  };
  walk(root, undefined);
  return features;
}

function readGpx(bytes: Buffer): GeoFeature[] {
  const root = parseXml(bytes)['gpx'] as XmlNode | undefined;
  if (root === undefined) return refuse('unreadable', 'the file is not GPX');
  const bounds = new Bounds();
  const point = (p: XmlNode): Position => {
    const lon = Number(p['@lon']); const lat = Number(p['@lat']);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) refuse('coordinates', 'a GPX point has lat and lon');
    return [lon, lat];
  };
  const named = (n: XmlNode): GeoFeature['properties'] => {
    const out: GeoFeature['properties'] = {};
    for (const key of ['name', 'desc', 'type', 'ele', 'time']) if (textOf(n[key]) !== undefined) out[key] = textOf(n[key])!;
    return out;
  };
  const features: GeoFeature[] = [];
  for (const w of arr(root['wpt'])) features.push(bounds.add({ geometry: { type: 'Point', coordinates: point(w) }, properties: named(w), layer: 'waypoints' }));
  for (const r of arr(root['rte'])) {
    const pts = arr(r['rtept']);
    if (pts.length >= 2) features.push(bounds.add({ geometry: { type: 'LineString', coordinates: pts.map(point) }, properties: named(r), layer: 'routes' }));
  }
  for (const t of arr(root['trk'])) {
    arr(t['trkseg']).forEach((seg, i) => {
      const pts = arr(seg['trkpt']);
      if (pts.length < 2) return;
      features.push(bounds.add({
        geometry: { type: 'LineString', coordinates: pts.map(point) }, properties: { ...named(t), segment: i + 1 },
        times: pts.map((p) => textOf(p['time']) ?? null), layer: 'tracks',
      }));
    });
  }
  return features;
}

// ----------------------------------------------------------------------------- zips (KMZ, Shapefile)

async function unzip(bytes: Buffer): Promise<Map<string, Buffer>> {
  const source = { size: bytes.length, read: async (start: number, end: number) => bytes.subarray(start, end) };
  const archive = await zipEntries(source).catch(() => refuse('unreadable', 'the file is not a zip archive Silo reads'));
  if (archive.entries.reduce((n, e) => n + e.size, 0) > 1024 * 1024 * 1024) refuse('too_large', 'the archive unpacks to more than 1 GB');
  const files = new Map<string, Buffer>();
  for await (const { entry, body } of zipContents(source, archive)) {
    if (!entry.name.endsWith('/')) files.set(entry.name, body);
  }
  return files;
}

// ----------------------------------------------------------------------------- Shapefile

/** The reference system a .prj names, as an EPSG code; undefined where Silo does not know it. */
export function prjEpsg(prj: string): number | undefined {
  const authority = /AUTHORITY\["EPSG",\s*"?(\d+)"?\]\s*\]\s*$/i.exec(prj.trim());
  if (authority !== null) return Number(authority[1]);
  const name = /^\s*(PROJCS|GEOGCS)\["([^"]+)"/i.exec(prj);
  if (name === null) return undefined;
  const n = name[2]!.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  if (name[1]!.toUpperCase() === 'GEOGCS' && /wgs_?1984|wgs_?84/.test(n)) return 4326;
  if (/british_national_grid|osgb_?1936_british_national_grid/.test(n)) return 27700;
  if (/web_mercator|pseudo_mercator|popular_visualisation/.test(n)) return 3857;
  const utm = /wgs_?(?:19)?84_utm_zone_(\d{1,2})([ns])/.exec(n);
  if (utm !== null) return (utm[2] === 'n' ? 32600 : 32700) + Number(utm[1]);
  return undefined;
}

function signedArea(r: Position[]): number {
  let a = 0;
  for (let i = 1; i < r.length; i++) a += (r[i - 1]![0] * r[i]![1]) - (r[i]![0] * r[i - 1]![1]);
  return a / 2;
}

function ringContains(r: Position[], p: Position): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i]!; const [xj, yj] = r[j]!;
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function shpGeometry(rec: Buffer): Geometry | undefined {
  const type = rec.readInt32LE(0);
  if (type === 0) return undefined;
  const base = type % 10;
  if (base === 1) return { type: 'Point', coordinates: [rec.readDoubleLE(4), rec.readDoubleLE(12)] };
  if (base === 8) {
    const n = rec.readInt32LE(36);
    return { type: 'MultiPoint', coordinates: Array.from({ length: n }, (_, i) => [rec.readDoubleLE(40 + i * 16), rec.readDoubleLE(48 + i * 16)] as Position) };
  }
  if (base !== 3 && base !== 5) refuse('shapefile', `shape type ${type} is not read`);
  const parts = rec.readInt32LE(36);
  const points = rec.readInt32LE(40);
  const starts = Array.from({ length: parts }, (_, i) => rec.readInt32LE(44 + i * 4));
  const at = 44 + parts * 4;
  const pts = Array.from({ length: points }, (_, i) => [rec.readDoubleLE(at + i * 16), rec.readDoubleLE(at + 8 + i * 16)] as Position);
  const rings = starts.map((s, i) => pts.slice(s, i + 1 < parts ? starts[i + 1] : points));
  if (base === 3) return rings.length === 1 ? { type: 'LineString', coordinates: rings[0]! } : { type: 'MultiLineString', coordinates: rings };
  // Outer rings run clockwise (negative signed area), holes anticlockwise; each hole goes to the outer ring that holds it.
  const outers = rings.filter((r) => signedArea(r) < 0).map((r) => [r]);
  const holes = rings.filter((r) => signedArea(r) >= 0);
  if (outers.length === 0) return { type: 'Polygon', coordinates: rings.map((r) => r) };
  for (const h of holes) (outers.find((o) => ringContains(o[0]!, h[0]!)) ?? outers[0]!).push(h);
  return outers.length === 1 ? { type: 'Polygon', coordinates: outers[0]! } : { type: 'MultiPolygon', coordinates: outers };
}

function readDbf(bytes: Buffer, encoding: string): GeoFeature['properties'][] {
  const records = bytes.readUInt32LE(4);
  const headerSize = bytes.readUInt16LE(8);
  const recordSize = bytes.readUInt16LE(10);
  const fields: { name: string; type: string; length: number; decimals: number }[] = [];
  for (let at = 32; at < headerSize - 1 && bytes[at] !== 0x0d; at += 32) {
    fields.push({
      name: bytes.subarray(at, at + 11).toString('latin1').replace(/\0.*$/, ''), type: String.fromCharCode(bytes[at + 11]!),
      length: bytes[at + 16]!, decimals: bytes[at + 17]!,
    });
  }
  const decoder = new TextDecoder(encoding);
  const out: GeoFeature['properties'][] = [];
  for (let r = 0; r < records; r++) {
    const start = headerSize + r * recordSize;
    if (start + recordSize > bytes.length) break;
    const row: GeoFeature['properties'] = {};
    let at = start + 1;
    for (const f of fields) {
      const raw = decoder.decode(bytes.subarray(at, at + f.length)).trim();
      at += f.length;
      row[f.name] = raw === '' ? null
        : f.type === 'N' || f.type === 'F' ? (Number.isFinite(Number(raw)) ? Number(raw) : null)
          : f.type === 'L' ? (/^[YyTt]$/.test(raw) ? true : /^[NnFf]$/.test(raw) ? false : null)
            : f.type === 'D' && /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}` : raw;
    }
    out.push(row);
  }
  return out;
}

async function readShapefile(bytes: Buffer): Promise<{ features: GeoFeature[]; layers: string[] }> {
  const files = await unzip(bytes);
  const shps = [...files.keys()].filter((n) => /\.shp$/i.test(n) && !n.includes('__MACOSX'));
  if (shps.length === 0) refuse('shapefile', 'the zip holds no .shp');
  const bounds = new Bounds();
  const features: GeoFeature[] = [];
  const layers: string[] = [];
  for (const shpName of shps) {
    const stem = shpName.replace(/\.shp$/i, '');
    const sibling = (ext: string) => [...files.entries()].find(([n]) => n.toLowerCase() === `${stem}.${ext}`.toLowerCase())?.[1];
    const shp = files.get(shpName)!;
    const prj = sibling('prj')?.toString('utf8');
    const epsg = prj === undefined ? 4326 : prjEpsg(prj);
    if (epsg === undefined) refuse('crs_unsupported', `${path.basename(shpName)}'s reference system is not one Silo converts`);
    const cpg = sibling('cpg')?.toString('latin1').trim().toLowerCase();
    const dbf = sibling('dbf');
    const rows = dbf === undefined ? [] : readDbf(dbf, cpg === undefined || cpg === '' ? 'latin1' : cpg.replace(/^utf-?8$/, 'utf-8'));
    const layer = path.basename(stem);
    layers.push(layer);
    if (shp.length < 100 || shp.readInt32BE(0) !== 9994) refuse('shapefile', `${path.basename(shpName)} is not a shapefile`);
    let at = 100;
    let index = 0;
    while (at + 8 <= shp.length) {
      const length = shp.readInt32BE(at + 4) * 2;
      const rec = shp.subarray(at + 8, at + 8 + length);
      at += 8 + length;
      const geometry = rec.length >= 4 ? shpGeometry(rec) : undefined;
      const properties = rows[index] ?? {};
      index += 1;
      if (geometry === undefined) continue;
      features.push(bounds.add({ geometry: epsg === 4326 ? geometry : reproject(geometry, epsg!), properties, layer }));
    }
  }
  return { features, layers };
}

// ----------------------------------------------------------------------------- GeoPackage

async function readGeoPackage(bytes: Buffer): Promise<{ features: GeoFeature[]; layers: string[] }> {
  try {
    const db = openSqliteFile(bytes);
    const contents = db.table('gpkg_contents');
    const columns = db.table('gpkg_geometry_columns');
    if (contents === undefined || columns === undefined) return refuse('unreadable', 'the file is SQLite but not a GeoPackage: it has no gpkg_contents and gpkg_geometry_columns');
    const featureTables = new Set([...db.read(contents)].filter((r) => r['data_type'] === 'features').map((r) => String(r['table_name'])));
    const layers = [...db.read(columns)]
      .map((r) => ({ t: String(r['table_name']), g: String(r['column_name']) }))
      .filter((x) => featureTables.has(x.t))
      .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    const bounds = new Bounds();
    const features: GeoFeature[] = [];
    for (const { t, g } of layers) {
      const table = db.table(t);
      if (table === undefined) return refuse('unreadable', `the GeoPackage names a feature table, ${t}, that it does not hold`);
      for (const row of db.read(table)) {
        const blob = row[g];
        if (!(blob instanceof Uint8Array)) continue;
        const properties: GeoFeature['properties'] = {};
        for (const [k, v] of Object.entries(row)) if (k !== g) properties[k] = v instanceof Uint8Array ? null : scalar(typeof v === 'bigint' ? Number(v) : v);
        features.push(bounds.add({ geometry: fromGeoPackage(Buffer.from(blob)).geometry, properties, layer: t }));
      }
    }
    return { features, layers: layers.map((x) => x.t) };
  } catch (error) {
    if (error instanceof GeoFileError) throw error;
    if (error instanceof SqliteFileError) return refuse('unreadable', `the GeoPackage could not be read: ${error.message}`);
    if (error instanceof Error && 'reason' in error) throw new GeoFileError(String((error as { reason: unknown }).reason), error.message);
    return refuse('unreadable', 'the file is not a GeoPackage Silo reads');
  }
}

// ----------------------------------------------------------------------------- any

export async function readGeoFile(bytes: Buffer, filename: string): Promise<GeoFile> {
  const format = sniffGeo(bytes, filename);
  if (format === undefined) return refuse('not_geographic', 'the file is not GeoJSON, KML, KMZ, GPX, a zipped Shapefile or a GeoPackage');
  const layersOf = (features: GeoFeature[]) => [...new Set(features.map((f) => f.layer).filter((l): l is string => l !== undefined))];
  switch (format) {
    case 'geojson': return { format, features: readGeoJson(bytes), layers: [] };
    case 'kml': { const features = readKml(bytes); return { format, features, layers: layersOf(features) }; }
    case 'gpx': { const features = readGpx(bytes); return { format, features, layers: layersOf(features) }; }
    case 'kmz': {
      const files = await unzip(bytes);
      const kml = files.get('doc.kml') ?? [...files.entries()].find(([n]) => /\.kml$/i.test(n))?.[1];
      if (kml === undefined) return refuse('unreadable', 'the KMZ holds no KML');
      const features = readKml(kml);
      return { format, features, layers: layersOf(features) };
    }
    case 'shapefile': return { format, ...(await readShapefile(bytes)) };
    case 'geopackage': return { format, ...(await readGeoPackage(bytes)) };
  }
}
