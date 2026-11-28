// The fixed library of pure functions an expression may call (spec 14.2): hashes, HMAC,
// encodings, canonical query strings, time formats and link header parsing; and (D310) where
// things are: distance on the ellipsoid, inside, intersecting, within a box. No network, file,
// environment, clock or randomness. Additions are Silo releases.

import { createHash, createHmac } from 'node:crypto';
import { bboxOf, distanceToMetres, inBBox, intersects, positionsOf, readGeometry, within, type Geometry } from '../../utils/geometry.util.ts';

const bytesOf = (value: string | Uint8Array): Buffer => (typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value));

export function sha256(value: string | Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(bytesOf(value)).digest());
}

export function hmacSha256(key: string | Uint8Array, message: string | Uint8Array): Uint8Array {
  return new Uint8Array(createHmac('sha256', bytesOf(key)).update(bytesOf(message)).digest());
}

export const hex = (value: Uint8Array): string => Buffer.from(value).toString('hex');
export const base64 = (value: Uint8Array): string => Buffer.from(value).toString('base64');
export const base64url = (value: Uint8Array): string => Buffer.from(value).toString('base64url');

export function base64Decode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(text)) throw new RangeError('not base64');
  return new Uint8Array(Buffer.from(text.replaceAll('-', '+').replaceAll('_', '/'), 'base64'));
}

/** RFC 3986 percent-encoding: everything but unreserved characters. */
export const urlEncode = (text: string): string =>
  encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const scalarText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'bigint' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return value;
  throw new TypeError('a query value is a scalar');
};

/** Keys sorted by code point, keys and values RFC 3986 encoded, joined key=value&... */
export function canonicalQuery(query: Record<string, unknown> | Map<unknown, unknown>): string {
  const entries = query instanceof Map ? [...query.entries()].map(([k, v]) => [String(k), v] as const) : Object.entries(query);
  return entries
    .map(([key, value]) => [urlEncode(key), urlEncode(scalarText(value))] as const)
    .sort(([a, va], [b, vb]) => (a < b ? -1 : a > b ? 1 : va < vb ? -1 : va > vb ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .reduce((all, pair) => (all === '' ? pair : `${all}&${pair}`), '');
}

export const epochSeconds = (at: Date): bigint => BigInt(Math.floor(at.getTime() / 1000));
export const epochMillis = (at: Date): bigint => BigInt(at.getTime());
export const rfc3339 = (at: Date): string => at.toISOString().replace(/\.\d{3}Z$/, 'Z');
/** RFC 7231 IMF-fixdate, as HTTP Date headers carry it. */
export const httpDate = (at: Date): string => at.toUTCString();

/** RFC 8288 Link header: each rel to its URL. Unparseable parts are ignored. */
export function parseLinkHeader(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.slice(0, 16_384).split(/,(?=\s*<)/)) {
    const match = /^\s*<([^>]*)>(.*)$/.exec(part);
    if (!match) continue;
    const rel = /;\s*rel\s*=\s*"?([^";]+)"?/i.exec(match[2]!)?.[1];
    if (rel === undefined) continue;
    for (const name of rel.trim().split(/\s+/)) out[name.toLowerCase()] ??= match[1]!;
  }
  return out;
}

/** The path of an absolute or relative URL, for paging by a link the source returns. */
export function urlPath(text: string): string {
  return new URL(text, 'https://relative.invalid').pathname;
}

/** The query parameters of a URL, each name to its first value. */
export function urlQuery(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URL(text, 'https://relative.invalid').searchParams) out[k] ??= v;
  return out;
}

// ----------------------------------------------------------------------------- where things are (D310)

const num = (v: unknown): number | undefined => (typeof v === 'bigint' ? Number(v) : typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * A geometry from what a record or an expression holds: GeoJSON (a map or its text), WKT or WKB
 * text, a map with lat and lon (or latitude and longitude), or a [lon, lat] list. Anything else is
 * an error, so a filter leaves the row out rather than guess where it is.
 */
export function geoOf(value: unknown): Geometry {
  const v = value instanceof Map ? Object.fromEntries(value) : value;
  if (Array.isArray(v) && v.length === 2 && num(v[0]) !== undefined && num(v[1]) !== undefined) return point(num(v[0])!, num(v[1])!);
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) {
    const o = v as Record<string, unknown>;
    const lat = num(o['lat'] ?? o['latitude']);
    const lon = num(o['lon'] ?? o['lng'] ?? o['longitude']);
    if (lat !== undefined && lon !== undefined && o['type'] === undefined) return point(lon, lat);
    return readGeometry(JSON.parse(JSON.stringify(o, (_k, x) => (typeof x === 'bigint' ? Number(x) : x instanceof Map ? Object.fromEntries(x) : x))));
  }
  return readGeometry(v);
}

function point(lon: number, lat: number): Geometry {
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) throw new RangeError('a point outside longitude -180 to 180 and latitude -90 to 90');
  return { type: 'Point', coordinates: [lon, lat] };
}

/** Metres between two geometries on the WGS84 ellipsoid: 0 where they meet. */
export function geoDistance(a: unknown, b: unknown): number {
  const x = geoOf(a);
  const y = geoOf(b);
  if (x.type === 'Point') return distanceToMetres(x.coordinates, y);
  if (y.type === 'Point') return distanceToMetres(y.coordinates, x);
  if (intersects(x, y)) return 0;
  let best = Infinity;
  for (const p of positionsOf(x)) best = Math.min(best, distanceToMetres(p, y));
  for (const q of positionsOf(y)) best = Math.min(best, distanceToMetres(q, x));
  return best;
}

export const geoWithinDistance = (a: unknown, b: unknown, metres: unknown): boolean => {
  const m = num(metres);
  if (m === undefined || m < 0) throw new RangeError('a distance is a number of metres, not negative');
  return geoDistance(a, b) <= m;
};
export const geoWithin = (a: unknown, b: unknown): boolean => within(geoOf(a), geoOf(b));
export const geoIntersects = (a: unknown, b: unknown): boolean => intersects(geoOf(a), geoOf(b));
export function geoInBBox(a: unknown, box: readonly unknown[]): boolean {
  const b = box.map(num);
  if (b.length !== 4 || b.some((x) => x === undefined)) throw new RangeError('a box is [west, south, east, north] in degrees');
  return inBBox(geoOf(a), b as [number, number, number, number]);
}
/** The box [west, south, east, north] around a geometry. */
export const geoBBox = (a: unknown): number[] => bboxOf(geoOf(a));
