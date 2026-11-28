// Geometry (D310): read from what sources hold, held as GeoJSON in WGS84, and tested where a
// source cannot test it. Pure.
//
// - Read: GeoJSON (an object, or its text), WKT and EWKT (SRID=27700;POINT(...)), WKB and EWKB
//   (bytes, or hex as PostGIS and others print them), and a GeoPackage's geometry blob (its
//   header, then WKB). Coordinates in another reference system come with its EPSG code and are
//   converted (crs.util.ts). Z and M values are read and dropped: geometry here is 2D.
// - Distance on the WGS84 ellipsoid by Vincenty's inverse formula (to well under a millimetre),
//   falling back to Karney's series-free great-ellipse estimate for nearly antipodal points
//   where it does not converge (to about 0.5%). A point's distance to a line or a shape is
//   measured on a local projection around the point: within 0.1% to 100 km.
// - Containment and intersection are planar in longitude and latitude, as PostGIS's geometry
//   type is: right for shapes that do not cross the antimeridian or a pole; a shape that does is
//   refused, never answered wrongly. A polygon's holes are honoured; a point on a boundary is
//   inside (as ST_Intersects, not ST_Contains).

import { CrsError, toWgs84 } from './crs.util.ts';

export type Position = [number, number];
export type Geometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'MultiPoint'; coordinates: Position[] }
  | { type: 'LineString'; coordinates: Position[] }
  | { type: 'MultiLineString'; coordinates: Position[][] }
  | { type: 'Polygon'; coordinates: Position[][] }
  | { type: 'MultiPolygon'; coordinates: Position[][][] }
  | { type: 'GeometryCollection'; geometries: Geometry[] };

export class GeometryError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** At most this many positions in one geometry read: a larger one is refused, never cut. */
export const MAX_POSITIONS = 1_000_000;

const fail = (reason: string, message: string): never => { throw new GeometryError(reason, message); };

// ----------------------------------------------------------------------------- reading

function position(value: unknown, count: { n: number }): Position {
  if (!Array.isArray(value) || value.length < 2 || value.length > 4 || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    return fail('coordinates', 'a position is two to four finite numbers');
  }
  count.n += 1;
  if (count.n > MAX_POSITIONS) fail('too_large', `a geometry has at most ${MAX_POSITIONS} positions`);
  return [value[0] as number, value[1] as number];
}

const list = <T>(value: unknown, read: (v: unknown) => T, min: number, what: string): T[] => {
  if (!Array.isArray(value) || value.length < min) return fail('coordinates', `${what} has at least ${min}`);
  return value.map(read);
};

function ring(value: unknown, count: { n: number }): Position[] {
  const r = list(value, (p) => position(p, count), 4, 'a ring');
  const [first, last] = [r[0]!, r[r.length - 1]!];
  if (first[0] !== last[0] || first[1] !== last[1]) fail('ring_open', 'a polygon\'s ring ends where it starts');
  return r;
}

/** A GeoJSON geometry (or a Feature's), checked. */
export function fromGeoJson(value: unknown, count = { n: 0 }, depth = 0): Geometry {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return fail('geojson', 'the text is not GeoJSON');
    }
  }
  if (value === null || typeof value !== 'object') return fail('geojson', 'GeoJSON is an object');
  const g = value as { type?: unknown; coordinates?: unknown; geometries?: unknown; geometry?: unknown };
  if (g.type === 'Feature') return fromGeoJson(g.geometry, count, depth);
  switch (g.type) {
    case 'Point': return { type: 'Point', coordinates: position(g.coordinates, count) };
    case 'MultiPoint': return { type: 'MultiPoint', coordinates: list(g.coordinates, (p) => position(p, count), 1, 'a multipoint') };
    case 'LineString': return { type: 'LineString', coordinates: list(g.coordinates, (p) => position(p, count), 2, 'a line') };
    case 'MultiLineString': return { type: 'MultiLineString', coordinates: list(g.coordinates, (l) => list(l, (p) => position(p, count), 2, 'a line'), 1, 'a multiline') };
    case 'Polygon': return { type: 'Polygon', coordinates: list(g.coordinates, (r) => ring(r, count), 1, 'a polygon') };
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: list(g.coordinates, (p) => list(p, (r) => ring(r, count), 1, 'a polygon'), 1, 'a multipolygon') };
    case 'GeometryCollection':
      if (depth > 4) return fail('geojson', 'collections nest at most four deep');
      return { type: 'GeometryCollection', geometries: list(g.geometries, (x) => fromGeoJson(x, count, depth + 1), 0, 'a collection') };
    default: return fail('geojson', 'not a GeoJSON geometry type');
  }
}

/** WKT or EWKT; with an SRID other than 4326, its coordinates converted to WGS84. */
export function fromWkt(text: string): { geometry: Geometry; srid: number | undefined } {
  const ewkt = /^\s*SRID=(\d+);(.*)$/is.exec(text);
  const body = (ewkt === null ? text : ewkt[2]!).trim();
  let at = 0;
  const count = { n: 0 };
  const skip = () => { while (at < body.length && /\s/.test(body[at]!)) at += 1; };
  const word = (): string => { skip(); const m = /^[A-Za-z]+/.exec(body.slice(at)); if (m === null) fail('wkt', 'a geometry type was expected'); at += m![0].length; return m![0].toUpperCase(); };
  const expect = (c: string) => { skip(); if (body[at] !== c) fail('wkt', `'${c}' was expected at ${at}`); at += 1; };
  const peek = () => { skip(); return body[at]; };
  const number = (): number => { skip(); const m = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(body.slice(at)); if (m === null) fail('wkt', `a number was expected at ${at}`); at += m![0].length; return Number(m![0]); };
  const pos = (): Position => {
    const values = [number(), number()];
    while (/[-+.\d]/.test(peek() ?? '')) values.push(number());
    return position(values.slice(0, 4), count);
  };
  const seq = <T>(item: () => T): T[] => { expect('('); const out = [item()]; while (peek() === ',') { at += 1; out.push(item()); } expect(')'); return out; };
  const ringOf = (): Position[] => { const r = seq(pos); return ring(r, { n: 0 }); };
  const geometry = (depth: number): Geometry => {
    const type = word();
    skip();
    // Z, M and ZM tags.
    const tag = /^(ZM|Z|M)\b/i.exec(body.slice(at));
    if (tag !== null) at += tag[0].length;
    if (/^EMPTY/i.test(body.slice(at).trimStart())) fail('empty', 'an empty geometry stands for nothing');
    switch (type) {
      case 'POINT': return { type: 'Point', coordinates: seq(pos)[0]! };
      case 'MULTIPOINT': return { type: 'MultiPoint', coordinates: seq(() => (peek() === '(' ? seq(pos)[0]! : pos())) };
      case 'LINESTRING': return { type: 'LineString', coordinates: seq(pos) };
      case 'MULTILINESTRING': return { type: 'MultiLineString', coordinates: seq(() => seq(pos)) };
      case 'POLYGON': return { type: 'Polygon', coordinates: seq(ringOf) };
      case 'MULTIPOLYGON': return { type: 'MultiPolygon', coordinates: seq(() => seq(ringOf)) };
      case 'GEOMETRYCOLLECTION':
        if (depth > 4) return fail('wkt', 'collections nest at most four deep');
        return { type: 'GeometryCollection', geometries: seq(() => geometry(depth + 1)) };
      default: return fail('wkt', `${type} is not a WKT geometry type`);
    }
  };
  const g = geometry(0);
  skip();
  if (at !== body.length) fail('wkt', 'text follows the geometry');
  const srid = ewkt === null ? undefined : Number(ewkt[1]);
  return { geometry: srid === undefined || srid === 4326 ? g : reproject(g, srid), srid };
}

/** WKB or EWKB (bytes, or their hex); with an SRID other than 4326, converted to WGS84. */
export function fromWkb(input: Buffer | string): { geometry: Geometry; srid: number | undefined } {
  const bytes = typeof input === 'string' ? (/^([0-9a-fA-F]{2})+$/.test(input) ? Buffer.from(input, 'hex') : fail('wkb', 'not hexadecimal WKB')) : input;
  let at = 0;
  let srid: number | undefined;
  const count = { n: 0 };
  const need = (n: number) => { if (at + n > bytes.length) fail('wkb', 'the WKB ends early'); };
  const read = (depth: number): Geometry => {
    need(5);
    const little = bytes[at] === 1;
    if (bytes[at] !== 0 && bytes[at] !== 1) fail('wkb', 'a WKB geometry starts with its byte order');
    at += 1;
    const u32 = () => { need(4); const v = little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at); at += 4; return v; };
    const f64 = () => { need(8); const v = little ? bytes.readDoubleLE(at) : bytes.readDoubleBE(at); at += 8; return v; };
    const raw = u32();
    // EWKB's flags (Z, M, SRID) in the high bits; ISO's Z, M and ZM as 1000, 2000 and 3000 added.
    const ewkbZ = (raw & 0x80000000) !== 0;
    const ewkbM = (raw & 0x40000000) !== 0;
    if ((raw & 0x20000000) !== 0) srid = u32();
    const code = raw & 0x0fffffff;
    const iso = Math.floor(code / 1000);
    const base = code % 1000;
    const dims = 2 + (ewkbZ || iso === 1 || iso === 3 ? 1 : 0) + (ewkbM || iso === 2 || iso === 3 ? 1 : 0);
    const pt = (): Position => {
      const values: number[] = [];
      for (let i = 0; i < dims; i++) values.push(f64());
      return position(values, count);
    };
    const n = () => { const k = u32(); if (k > MAX_POSITIONS) fail('too_large', 'a WKB count past the bound'); return k; };
    const pts = (): Position[] => Array.from({ length: n() }, pt);
    switch (base) {
      case 1: return { type: 'Point', coordinates: pt() };
      case 2: return { type: 'LineString', coordinates: pts() };
      case 3: return { type: 'Polygon', coordinates: Array.from({ length: n() }, () => ring(pts(), { n: 0 })) };
      case 4: return { type: 'MultiPoint', coordinates: Array.from({ length: n() }, () => (read(depth + 1) as { coordinates: Position }).coordinates) };
      case 5: return { type: 'MultiLineString', coordinates: Array.from({ length: n() }, () => (read(depth + 1) as { coordinates: Position[] }).coordinates) };
      case 6: return { type: 'MultiPolygon', coordinates: Array.from({ length: n() }, () => (read(depth + 1) as { coordinates: Position[][] }).coordinates) };
      case 7:
        if (depth > 4) return fail('wkb', 'collections nest at most four deep');
        return { type: 'GeometryCollection', geometries: Array.from({ length: n() }, () => read(depth + 1)) };
      default: return fail('wkb', `WKB type ${base} is not read`);
    }
  };
  const g = read(0);
  const point = g.type === 'Point' ? g.coordinates : undefined;
  if (point !== undefined && Number.isNaN(point[0])) fail('empty', 'an empty point stands for nothing');
  return { geometry: srid === undefined || srid === 4326 || srid === 0 ? g : reproject(g, srid), srid };
}

/** A GeoPackage geometry blob (its GP header, then WKB), converted from the srs id its header names where that is not 4326. */
export function fromGeoPackage(blob: Buffer): { geometry: Geometry; srid: number } {
  if (blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) fail('geopackage', 'a GeoPackage geometry starts with GP');
  const flags = blob[3]!;
  if ((flags & 0x10) !== 0) fail('empty', 'an empty geometry stands for nothing');
  const little = (flags & 1) === 1;
  const srid = little ? blob.readInt32LE(4) : blob.readInt32BE(4);
  const envelope = [0, 32, 48, 48, 64][(flags >> 1) & 7];
  if (envelope === undefined) return fail('geopackage', 'an envelope code GeoPackage does not define');
  const wkb = fromWkb(blob.subarray(8 + envelope));
  return { geometry: srid === 4326 || srid <= 0 ? wkb.geometry : reproject(wkb.geometry, srid), srid };
}

/** Any of the above, by what it looks like: an object or {…} text GeoJSON; hex or bytes WKB; else WKT. */
export function readGeometry(value: unknown): Geometry {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const b = Buffer.from(value);
    return b[0] === 0x47 && b[1] === 0x50 ? fromGeoPackage(b).geometry : fromWkb(b).geometry;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if (t.startsWith('{')) return fromGeoJson(t);
    if (/^(00|01)[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) return fromWkb(t).geometry;
    return fromWkt(t).geometry;
  }
  return fromGeoJson(value);
}

/** Every position of a geometry, converted from an EPSG code's reference system to WGS84. */
export function reproject(g: Geometry, srid: number): Geometry {
  const p = (q: Position): Position => {
    try {
      const w = toWgs84(srid, q[0], q[1]);
      return [w.lon, w.lat];
    } catch (error) {
      if (error instanceof CrsError) return fail('crs_unsupported', error.message);
      throw error;
    }
  };
  switch (g.type) {
    case 'Point': return { type: 'Point', coordinates: p(g.coordinates) };
    case 'MultiPoint': return { type: 'MultiPoint', coordinates: g.coordinates.map(p) };
    case 'LineString': return { type: 'LineString', coordinates: g.coordinates.map(p) };
    case 'MultiLineString': return { type: 'MultiLineString', coordinates: g.coordinates.map((l) => l.map(p)) };
    case 'Polygon': return { type: 'Polygon', coordinates: g.coordinates.map((r) => r.map(p)) };
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: g.coordinates.map((poly) => poly.map((r) => r.map(p))) };
    case 'GeometryCollection': return { type: 'GeometryCollection', geometries: g.geometries.map((x) => reproject(x, srid)) };
  }
}

// ----------------------------------------------------------------------------- writing

const fmt = (p: Position) => `${p[0]} ${p[1]}`;

/** WKT, for a source's own functions (ST_GeomFromText and its kin). */
export function toWkt(g: Geometry): string {
  const ring = (r: Position[]) => `(${r.map(fmt).join(', ')})`;
  switch (g.type) {
    case 'Point': return `POINT (${fmt(g.coordinates)})`;
    case 'MultiPoint': return `MULTIPOINT (${g.coordinates.map((p) => `(${fmt(p)})`).join(', ')})`;
    case 'LineString': return `LINESTRING ${ring(g.coordinates)}`;
    case 'MultiLineString': return `MULTILINESTRING (${g.coordinates.map(ring).join(', ')})`;
    case 'Polygon': return `POLYGON (${g.coordinates.map(ring).join(', ')})`;
    case 'MultiPolygon': return `MULTIPOLYGON (${g.coordinates.map((poly) => `(${poly.map(ring).join(', ')})`).join(', ')})`;
    case 'GeometryCollection': return `GEOMETRYCOLLECTION (${g.geometries.map(toWkt).join(', ')})`;
  }
}

// ----------------------------------------------------------------------------- measuring

export type BBox = [number, number, number, number];

export function positionsOf(g: Geometry): Position[] {
  switch (g.type) {
    case 'Point': return [g.coordinates];
    case 'MultiPoint': case 'LineString': return g.coordinates;
    case 'MultiLineString': case 'Polygon': return g.coordinates.flat();
    case 'MultiPolygon': return g.coordinates.flat(2);
    case 'GeometryCollection': return g.geometries.flatMap(positionsOf);
  }
}

export function bboxOf(g: Geometry): BBox {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of positionsOf(g)) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

/** Longitude and latitude within their ranges; a shape that spans more than 180° of longitude is taken to cross the antimeridian, and refused. */
export function checkWgs84(g: Geometry): void {
  const [x0, y0, x1, y1] = bboxOf(g);
  if (x0 < -180 || x1 > 180 || y0 < -90 || y1 > 90) fail('range', 'longitude is -180 to 180 and latitude -90 to 90');
  if (g.type !== 'Point' && g.type !== 'MultiPoint' && x1 - x0 > 180) fail('antimeridian', 'a shape crossing the antimeridian is not tested here');
}

const A = 6_378_137;
const F = 1 / 298.257223563;
const B = A * (1 - F);
const RAD = Math.PI / 180;

/** Metres between two positions on the WGS84 ellipsoid (Vincenty; see the header). */
export function distanceMetres(p: Position, q: Position): number {
  const L = (q[0] - p[0]) * RAD;
  const U1 = Math.atan((1 - F) * Math.tan(p[1] * RAD));
  const U2 = Math.atan((1 - F) * Math.tan(q[1] * RAD));
  const sinU1 = Math.sin(U1); const cosU1 = Math.cos(U1); const sinU2 = Math.sin(U2); const cosU2 = Math.cos(U2);
  let lambda = L;
  for (let i = 0; i < 200; i++) {
    const sinL = Math.sin(lambda); const cosL = Math.cos(lambda);
    const sinSigma = Math.sqrt((cosU2 * sinL) ** 2 + (cosU1 * sinU2 - sinU1 * cosU2 * cosL) ** 2);
    if (sinSigma === 0) return 0;
    const cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosL;
    const sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinL) / sinSigma;
    const cos2Alpha = 1 - sinAlpha * sinAlpha;
    const cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cos2Alpha;
    const C = (F / 16) * cos2Alpha * (4 + F * (4 - 3 * cos2Alpha));
    const previous = lambda;
    lambda = L + (1 - C) * F * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM ** 2)));
    if (Math.abs(lambda - previous) < 1e-12) {
      const u2 = (cos2Alpha * (A * A - B * B)) / (B * B);
      const Ak = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
      const Bk = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
      const dSigma = Bk * sinSigma * (cos2SigmaM + (Bk / 4) * (cosSigma * (-1 + 2 * cos2SigmaM ** 2) - (Bk / 6) * cos2SigmaM * (-3 + 4 * sinSigma ** 2) * (-3 + 4 * cos2SigmaM ** 2)));
      return B * Ak * (sigma - dSigma);
    }
  }
  // Nearly antipodal: the mean-radius great circle, within about 0.5%.
  const dLat = (q[1] - p[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p[1] * RAD) * Math.cos(q[1] * RAD) * Math.sin(L / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Metres from a point to a segment, on a local equirectangular projection around the point. */
function toSegment(p: Position, a: Position, b: Position): number {
  const k = Math.cos(p[1] * RAD);
  const ax = (a[0] - p[0]) * k; const ay = a[1] - p[1];
  const bx = (b[0] - p[0]) * k; const by = b[1] - p[1];
  const dx = bx - ax; const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
  const nearest: Position = [p[0] + (ax + t * dx) / (k === 0 ? 1 : k), p[1] + ay + t * dy];
  return distanceMetres(p, nearest);
}

/** Whether a point is inside a polygon (its first ring, outside its holes); a point on the boundary is inside. */
function inPolygon(p: Position, rings: Position[][]): boolean {
  const inRing = (r: Position[]): 'in' | 'out' | 'edge' => {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i]!; const [xj, yj] = r[j]!;
      // On the edge: collinear and between.
      const cross = (p[0] - xi) * (yj - yi) - (p[1] - yi) * (xj - xi);
      if (Math.abs(cross) < 1e-12 && p[0] >= Math.min(xi, xj) - 1e-12 && p[0] <= Math.max(xi, xj) + 1e-12
        && p[1] >= Math.min(yi, yj) - 1e-12 && p[1] <= Math.max(yi, yj) + 1e-12) return 'edge';
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside ? 'in' : 'out';
  };
  const outer = inRing(rings[0]!);
  if (outer === 'out') return false;
  if (outer === 'edge') return true;
  return rings.slice(1).every((hole) => inRing(hole) !== 'in');
}

const polygonsOf = (g: Geometry): Position[][][] => g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates
  : g.type === 'GeometryCollection' ? g.geometries.flatMap(polygonsOf) : [];
const linesOf = (g: Geometry): Position[][] => g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates
  : g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : g.type === 'GeometryCollection' ? g.geometries.flatMap(linesOf) : [];
const pointsOf = (g: Geometry): Position[] => g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates
  : g.type === 'GeometryCollection' ? g.geometries.flatMap(pointsOf) : [];

/** Metres from a point to the nearest part of a geometry: 0 inside a shape. */
export function distanceToMetres(p: Position, g: Geometry): number {
  if (polygonsOf(g).some((poly) => inPolygon(p, poly))) return 0;
  let best = Infinity;
  for (const q of pointsOf(g)) best = Math.min(best, distanceMetres(p, q));
  for (const line of linesOf(g)) for (let i = 1; i < line.length; i++) best = Math.min(best, toSegment(p, line[i - 1]!, line[i]!));
  return best;
}

function segmentsCross(a: Position, b: Position, c: Position, d: Position): boolean {
  const o = (p: Position, q: Position, r: Position) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const on = (p: Position, q: Position, r: Position) => Math.min(p[0], r[0]) <= q[0] && q[0] <= Math.max(p[0], r[0]) && Math.min(p[1], r[1]) <= q[1] && q[1] <= Math.max(p[1], r[1]);
  const o1 = o(a, b, c); const o2 = o(a, b, d); const o3 = o(c, d, a); const o4 = o(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && on(a, c, b)) || (o2 === 0 && on(a, d, b)) || (o3 === 0 && on(c, a, d)) || (o4 === 0 && on(c, b, d));
}

const bboxesMeet = (a: BBox, b: BBox) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** Whether two geometries share any point (ST_Intersects). */
export function intersects(a: Geometry, b: Geometry): boolean {
  if (!bboxesMeet(bboxOf(a), bboxOf(b))) return false;
  const pa = pointsOf(a); const pb = pointsOf(b);
  const la = linesOf(a); const lb = linesOf(b);
  const ya = polygonsOf(a); const yb = polygonsOf(b);
  if (pa.some((p) => pb.some((q) => p[0] === q[0] && p[1] === q[1]))) return true;
  if (pa.some((p) => yb.some((poly) => inPolygon(p, poly))) || pb.some((p) => ya.some((poly) => inPolygon(p, poly)))) return true;
  const onSegment = (p: Position, a: Position, b: Position) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) < 1e-12
    && p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
  const onLine = (p: Position, lines: Position[][]) => lines.some((l) => l.some((q, i) => i > 0 && onSegment(p, l[i - 1]!, q)));
  if (pa.some((p) => onLine(p, lb)) || pb.some((p) => onLine(p, la))) return true;
  for (const l1 of la) for (const l2 of lb) for (let i = 1; i < l1.length; i++) for (let j = 1; j < l2.length; j++) {
    if (segmentsCross(l1[i - 1]!, l1[i]!, l2[j - 1]!, l2[j]!)) return true;
  }
  // A line or shape wholly inside a shape crosses no edge: one of its points is inside.
  if (la.some((l) => yb.some((poly) => inPolygon(l[0]!, poly))) || lb.some((l) => ya.some((poly) => inPolygon(l[0]!, poly)))) return true;
  return false;
}

/** Whether every point of a is in b (ST_Within, with a's boundary allowed on b's): every vertex inside, and no edge crossing out. */
export function within(a: Geometry, b: Geometry): boolean {
  const shapes = polygonsOf(b);
  if (shapes.length === 0) return false;
  if (!positionsOf(a).every((p) => shapes.some((poly) => inPolygon(p, poly)))) return false;
  const o = (p: Position, q: Position, r: Position) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const properlyCross = (p1: Position, p2: Position, q1: Position, q2: Position) =>
    o(p1, p2, q1) * o(p1, p2, q2) < 0 && o(q1, q2, p1) * o(q1, q2, p2) < 0;
  const edges = shapes.flat();
  for (const l of linesOf(a)) for (let i = 1; i < l.length; i++) {
    for (const r of edges) for (let j = 1; j < r.length; j++) if (properlyCross(l[i - 1]!, l[i]!, r[j - 1]!, r[j]!)) return false;
  }
  return true;
}

/** Whether a geometry is within metres of a point (ST_DWithin on geography). */
export const withinDistance = (g: Geometry, point: Position, metres: number): boolean => distanceToMetres(point, g) <= metres;

/** Whether a geometry meets a bounding box [west, south, east, north]. */
export function inBBox(g: Geometry, box: BBox): boolean {
  const [w, s, e, n] = box;
  return intersects(g, { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
}

const finite = (v: unknown): number | undefined => (typeof v === 'bigint' ? Number(v) : typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * A geometry from whatever holds one: GeoJSON (an object or its text), WKT or WKB (text or bytes),
 * an object with lat and lon (or latitude and longitude, or lng), or a [lon, lat] pair. Anything
 * else is a GeometryError: never a guess at where something is.
 */
export function toGeometry(value: unknown): Geometry {
  const v = value instanceof Map ? Object.fromEntries(value) : value;
  if (Array.isArray(v) && v.length === 2 && finite(v[0]) !== undefined && finite(v[1]) !== undefined) return lonLat(finite(v[0])!, finite(v[1])!);
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) {
    const o = v as Record<string, unknown>;
    const lat = finite(o['lat'] ?? o['latitude']);
    const lon = finite(o['lon'] ?? o['lng'] ?? o['longitude']);
    if (lat !== undefined && lon !== undefined && o['type'] === undefined) return lonLat(lon, lat);
    return fromGeoJson(JSON.parse(JSON.stringify(o, (_k, x) => (typeof x === 'bigint' ? Number(x) : x instanceof Map ? Object.fromEntries(x) : x))));
  }
  return readGeometry(v);
}

function lonLat(lon: number, lat: number): Geometry {
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) throw new GeometryError('out_of_range', 'a point outside longitude -180 to 180 and latitude -90 to 90');
  return { type: 'Point', coordinates: [lon, lat] };
}

/** Each polygon ring turned so the outer one runs anticlockwise and holes clockwise (RFC 7946; geography types read rings by it). */
export function orientRings(g: Geometry): Geometry {
  const area = (ring: Position[]) => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + (p[0] * q[1] - q[0] * p[1]); }, 0) / 2;
  const turn = (rings: Position[][]) => rings.map((ring, i) => ((i === 0) === (area(ring) < 0) ? [...ring].reverse() : ring));
  switch (g.type) {
    case 'Polygon': return { type: 'Polygon', coordinates: turn(g.coordinates) };
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: g.coordinates.map(turn) };
    case 'GeometryCollection': return { type: 'GeometryCollection', geometries: g.geometries.map(orientRings) };
    default: return g;
  }
}
