// Coordinates between the reference systems customers' data comes in (D310). Pure.
//
// - WGS84 longitude and latitude (EPSG:4326) is Silo's own: every geometry is held in it.
// - Web Mercator (EPSG:3857): the spherical projection web maps use.
// - Transverse Mercator by Krüger's series to the eighth order (Karney 2011), exact to well under
//   a millimetre within a zone: UTM (EPSG:326xx north, 327xx south) on WGS84, and British
//   National Grid (EPSG:27700) on Airy 1830.
// - British National Grid's datum, OSGB36, differs from WGS84 by up to about 120 m; it is reached
//   by the Ordnance Survey's seven-parameter Helmert transformation, which is good to about 5 m
//   (OSTN15, the definitive transformation, is a national grid of corrections not built in).
//   Grid references (TQ 30163 80078) are read and written at any even number of digits.
// - MGRS from UTM (and UPS is not covered: latitudes beyond 84°N and 80°S are refused).

export interface LonLat { lon: number; lat: number }
export interface EastNorth { easting: number; northing: number }

const RAD = Math.PI / 180;

export class CrsError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

// ----------------------------------------------------------------------------- ellipsoids

interface Ellipsoid { a: number; f: number }
export const WGS84: Ellipsoid = { a: 6_378_137, f: 1 / 298.257223563 };
export const AIRY1830: Ellipsoid = { a: 6_377_563.396, f: 1 / 299.3249646 };

// ----------------------------------------------------------------------------- Web Mercator

const R_MERCATOR = 6_378_137;
const MAX_MERCATOR_LAT = 85.05112878;

export function toWebMercator(p: LonLat): EastNorth {
  const lat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, p.lat));
  return { easting: R_MERCATOR * p.lon * RAD, northing: R_MERCATOR * Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2)) };
}

export function fromWebMercator(p: EastNorth): LonLat {
  return { lon: p.easting / R_MERCATOR / RAD, lat: (2 * Math.atan(Math.exp(p.northing / R_MERCATOR)) - Math.PI / 2) / RAD };
}

// ----------------------------------------------------------------------------- Transverse Mercator (Krüger)

interface TransverseMercator { ellipsoid: Ellipsoid; lat0: number; lon0: number; k0: number; falseEasting: number; falseNorthing: number }

function krueger(e: Ellipsoid) {
  const n = e.f / (2 - e.f);
  const n2 = n * n; const n3 = n2 * n; const n4 = n3 * n; const n5 = n4 * n; const n6 = n5 * n; const n7 = n6 * n; const n8 = n7 * n;
  const A = (e.a / (1 + n)) * (1 + n2 / 4 + n4 / 64 + n6 / 256 + (25 * n8) / 16384);
  const alpha = [
    0,
    n / 2 - (2 * n2) / 3 + (5 * n3) / 16 + (41 * n4) / 180 - (127 * n5) / 288 + (7891 * n6) / 37800 + (72161 * n7) / 387072 - (18975107 * n8) / 50803200,
    (13 * n2) / 48 - (3 * n3) / 5 + (557 * n4) / 1440 + (281 * n5) / 630 - (1983433 * n6) / 1935360 + (13769 * n7) / 28800 + (148003883 * n8) / 174182400,
    (61 * n3) / 240 - (103 * n4) / 140 + (15061 * n5) / 26880 + (167603 * n6) / 181440 - (67102379 * n7) / 29030400 + (79682431 * n8) / 79833600,
    (49561 * n4) / 161280 - (179 * n5) / 168 + (6601661 * n6) / 7257600 + (97445 * n7) / 49896 - (40176129013 * n8) / 7664025600,
    (34729 * n5) / 80640 - (3418889 * n6) / 1995840 + (14644087 * n7) / 9123840 + (2605413599 * n8) / 622702080,
    (212378941 * n6) / 319334400 - (30705481 * n7) / 10378368 + (175214326799 * n8) / 58118860800,
    (1522256789 * n7) / 1383782400 - (16759934899 * n8) / 3113510400,
    (1424729850961 * n8) / 743921418240,
  ];
  const beta = [
    0,
    n / 2 - (2 * n2) / 3 + (37 * n3) / 96 - n4 / 360 - (81 * n5) / 512 + (96199 * n6) / 604800 - (5406467 * n7) / 38707200 + (7944359 * n8) / 67737600,
    n2 / 48 + n3 / 15 - (437 * n4) / 1440 + (46 * n5) / 105 - (1118711 * n6) / 3870720 + (51841 * n7) / 1209600 + (24749483 * n8) / 348364800,
    (17 * n3) / 480 - (37 * n4) / 840 - (209 * n5) / 4480 + (5569 * n6) / 90720 + (9261899 * n7) / 58060800 - (6457463 * n8) / 17740800,
    (4397 * n4) / 161280 - (11 * n5) / 504 - (830251 * n6) / 7257600 + (466511 * n7) / 2494800 + (324154477 * n8) / 7664025600,
    (4583 * n5) / 161280 - (108847 * n6) / 3991680 - (8005831 * n7) / 63866880 + (22894433 * n8) / 124540416,
    (20648693 * n6) / 638668800 - (16363163 * n7) / 518918400 - (2204645983 * n8) / 12915302400,
    (219941297 * n7) / 5535129600 - (497323811 * n8) / 12454041600,
    (191773887257 * n8) / 3719607091200,
  ];
  return { n, A, alpha, beta, e: Math.sqrt(e.f * (2 - e.f)) };
}

/** The meridian distance's offset of the origin latitude, in the projection's terms. */
function originNorthing(tm: TransverseMercator, k: ReturnType<typeof krueger>): number {
  if (tm.lat0 === 0) return 0;
  // The northing of (lat0, lon0) on the unscaled projection, computed as for any point.
  return forwardRaw(tm, k, tm.lat0 * RAD, tm.lon0 * RAD).y;
}

function forwardRaw(tm: TransverseMercator, k: ReturnType<typeof krueger>, phi: number, lambda: number): { x: number; y: number } {
  const dl = lambda - tm.lon0 * RAD;
  const tau = Math.tan(phi);
  const sigma = Math.sinh(k.e * Math.atanh((k.e * tau) / Math.sqrt(1 + tau * tau)));
  const tauP = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
  const xiP = Math.atan2(tauP, Math.cos(dl));
  const etaP = Math.asinh(Math.sin(dl) / Math.sqrt(tauP * tauP + Math.cos(dl) ** 2));
  let xi = xiP;
  let eta = etaP;
  for (let j = 1; j <= 8; j++) {
    xi += k.alpha[j]! * Math.sin(2 * j * xiP) * Math.cosh(2 * j * etaP);
    eta += k.alpha[j]! * Math.cos(2 * j * xiP) * Math.sinh(2 * j * etaP);
  }
  return { x: tm.k0 * k.A * eta, y: tm.k0 * k.A * xi };
}

export function tmForward(tm: TransverseMercator, p: LonLat): EastNorth {
  const k = krueger(tm.ellipsoid);
  const { x, y } = forwardRaw(tm, k, p.lat * RAD, p.lon * RAD);
  return { easting: tm.falseEasting + x, northing: tm.falseNorthing + y - originNorthing(tm, k) };
}

export function tmInverse(tm: TransverseMercator, p: EastNorth): LonLat {
  const k = krueger(tm.ellipsoid);
  const xi = (p.northing - tm.falseNorthing + originNorthing(tm, k)) / (tm.k0 * k.A);
  const eta = (p.easting - tm.falseEasting) / (tm.k0 * k.A);
  let xiP = xi;
  let etaP = eta;
  for (let j = 1; j <= 8; j++) {
    xiP -= k.beta[j]! * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    etaP -= k.beta[j]! * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const sinhEtaP = Math.sinh(etaP);
  const sinXiP = Math.sin(xiP);
  const cosXiP = Math.cos(xiP);
  const tauP = sinXiP / Math.sqrt(sinhEtaP * sinhEtaP + cosXiP * cosXiP);
  // tau from tau' by Newton's method (Karney 2011, eqs 19 to 21).
  let tau = tauP;
  for (let i = 0; i < 10; i++) {
    const sigma = Math.sinh(k.e * Math.atanh((k.e * tau) / Math.sqrt(1 + tau * tau)));
    const tauI = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
    const delta = ((tauP - tauI) / Math.sqrt(1 + tauI * tauI)) * ((1 + (1 - k.e * k.e) * tau * tau) / ((1 - k.e * k.e) * Math.sqrt(1 + tau * tau)));
    tau += delta;
    if (Math.abs(delta) < 1e-12) break;
  }
  return { lat: Math.atan(tau) / RAD, lon: tm.lon0 + Math.atan2(sinhEtaP, cosXiP) / RAD };
}

// ----------------------------------------------------------------------------- UTM

export interface Utm extends EastNorth { zone: number; hemisphere: 'N' | 'S' }

const utmProjection = (zone: number, hemisphere: 'N' | 'S'): TransverseMercator => ({
  ellipsoid: WGS84, lat0: 0, lon0: zone * 6 - 183, k0: 0.9996, falseEasting: 500_000, falseNorthing: hemisphere === 'S' ? 10_000_000 : 0,
});

/** The UTM zone of a point, with Norway's and Svalbard's exceptions. */
export function utmZone(p: LonLat): number {
  let zone = Math.floor((p.lon + 180) / 6) + 1;
  if (zone > 60) zone = 60;
  if (p.lat >= 56 && p.lat < 64 && p.lon >= 3 && p.lon < 12) zone = 32;
  if (p.lat >= 72 && p.lat < 84) {
    if (p.lon >= 0 && p.lon < 9) zone = 31;
    else if (p.lon >= 9 && p.lon < 21) zone = 33;
    else if (p.lon >= 21 && p.lon < 33) zone = 35;
    else if (p.lon >= 33 && p.lon < 42) zone = 37;
  }
  return zone;
}

export function toUtm(p: LonLat, zone = utmZone(p)): Utm {
  if (p.lat > 84 || p.lat < -80) throw new CrsError('polar', 'UTM covers 80°S to 84°N; the poles are UPS, not covered');
  const hemisphere = p.lat >= 0 ? 'N' : 'S';
  return { zone, hemisphere, ...tmForward(utmProjection(zone, hemisphere), p) };
}

export function fromUtm(u: Utm): LonLat {
  if (!Number.isInteger(u.zone) || u.zone < 1 || u.zone > 60) throw new CrsError('zone', 'a UTM zone is 1 to 60');
  return tmInverse(utmProjection(u.zone, u.hemisphere), u);
}

/** EPSG codes for UTM on WGS84: 32601 to 32660 north, 32701 to 32760 south. */
export function utmOfEpsg(code: number): { zone: number; hemisphere: 'N' | 'S' } | undefined {
  if (code >= 32601 && code <= 32660) return { zone: code - 32600, hemisphere: 'N' };
  if (code >= 32701 && code <= 32760) return { zone: code - 32700, hemisphere: 'S' };
  return undefined;
}

// ----------------------------------------------------------------------------- MGRS

const LAT_BANDS = 'CDEFGHJKLMNPQRSTUVWXX';
const E100K = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const N100K = ['ABCDEFGHJKLMNPQRSTUV', 'FGHJKLMNPQRSTUVABCDE'];

/** MGRS at a precision of 1 m (5 digits each), or coarser with fewer. */
export function toMgrs(p: LonLat, digits = 5): string {
  if (p.lat > 84 || p.lat < -80) throw new CrsError('polar', 'MGRS beyond 84°N and 80°S is UPS, not covered');
  const u = toUtm(p);
  const band = LAT_BANDS[Math.floor((p.lat + 80) / 8)]!;
  const set = (u.zone - 1) % 3;
  const col = E100K[set]![Math.floor(u.easting / 100_000) - 1]!;
  const row = N100K[(u.zone - 1) % 2]![Math.floor(u.northing / 100_000) % 20]!;
  const scale = 10 ** (5 - digits);
  const e = String(Math.floor((u.easting % 100_000) / scale)).padStart(digits, '0');
  const n = String(Math.floor((u.northing % 100_000) / scale)).padStart(digits, '0');
  return `${u.zone}${band}${col}${row}${digits > 0 ? `${e}${n}` : ''}`;
}

/** An MGRS reference, read to the south-west corner of its square, as MGRS defines it. */
export function fromMgrs(reference: string): LonLat {
  const m = /^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d*)$/.exec(reference.replace(/\s+/g, '').toUpperCase());
  if (m === null || m[5]!.length % 2 !== 0 || m[5]!.length > 10) throw new CrsError('mgrs', `${reference} is not an MGRS reference`);
  const zone = Number(m[1]);
  const band = m[2]!;
  const set = (zone - 1) % 3;
  const colIndex = E100K[set]!.indexOf(m[3]!);
  const rowIndex = N100K[(zone - 1) % 2]!.indexOf(m[4]!);
  if (colIndex < 0 || rowIndex < 0 || zone < 1 || zone > 60) throw new CrsError('mgrs', `${reference} is not an MGRS reference`);
  const digits = m[5]!.length / 2;
  const scale = 10 ** (5 - digits);
  const easting = (colIndex + 1) * 100_000 + (digits === 0 ? 0 : Number(m[5]!.slice(0, digits)) * scale);
  let northing = rowIndex * 100_000 + (digits === 0 ? 0 : Number(m[5]!.slice(digits)) * scale);
  const hemisphere = band >= 'N' ? 'N' : 'S';
  // The row letters repeat every 2,000 km: the band's latitude decides which cycle (its bottom's
  // northing on the central meridian, the lowest in the band, to the 100 km square that holds it).
  const bandLat = -80 + LAT_BANDS.indexOf(band) * 8;
  const bandNorthing = Math.floor(toUtm({ lat: bandLat, lon: zone * 6 - 183 }, zone).northing / 100_000) * 100_000;
  while (northing < bandNorthing) northing += 2_000_000;
  return fromUtm({ zone, hemisphere, easting, northing });
}

// ----------------------------------------------------------------------------- British National Grid

const BNG: TransverseMercator = { ellipsoid: AIRY1830, lat0: 49, lon0: -2, k0: 0.9996012717, falseEasting: 400_000, falseNorthing: -100_000 };

/** Ordnance Survey's WGS84 (ETRS89) to OSGB36 Helmert parameters: translations in metres, rotations in arcseconds, scale in ppm. */
const OSGB36_HELMERT = { tx: -446.448, ty: 125.157, tz: -542.06, rx: -0.1502, ry: -0.247, rz: -0.8421, s: 20.4894 };

function toCartesian(p: LonLat, e: Ellipsoid, h = 0): [number, number, number] {
  const e2 = e.f * (2 - e.f);
  const phi = p.lat * RAD;
  const lambda = p.lon * RAD;
  const nu = e.a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  return [(nu + h) * Math.cos(phi) * Math.cos(lambda), (nu + h) * Math.cos(phi) * Math.sin(lambda), (nu * (1 - e2) + h) * Math.sin(phi)];
}

function fromCartesian([x, y, z]: [number, number, number], e: Ellipsoid): LonLat {
  const e2 = e.f * (2 - e.f);
  const p = Math.hypot(x, y);
  let phi = Math.atan2(z, p * (1 - e2));
  for (let i = 0; i < 10; i++) {
    const nu = e.a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const next = Math.atan2(z + e2 * nu * Math.sin(phi), p);
    if (Math.abs(next - phi) < 1e-13) { phi = next; break; }
    phi = next;
  }
  return { lat: phi / RAD, lon: Math.atan2(y, x) / RAD };
}

function helmert(xyz: [number, number, number], t: typeof OSGB36_HELMERT, sign: 1 | -1): [number, number, number] {
  const s = 1 + sign * t.s * 1e-6;
  const sec = RAD / 3600;
  const rx = sign * t.rx * sec; const ry = sign * t.ry * sec; const rz = sign * t.rz * sec;
  const [x, y, z] = xyz;
  return [
    sign * t.tx + s * x - rz * y + ry * z,
    sign * t.ty + rz * x + s * y - rx * z,
    sign * t.tz - ry * x + rx * y + s * z,
  ];
}

/** OSGB36 latitude and longitude from WGS84, by the Helmert transformation (about 5 m). */
export const wgs84ToOsgb36 = (p: LonLat): LonLat => fromCartesian(helmert(toCartesian(p, WGS84), OSGB36_HELMERT, 1), AIRY1830);
export const osgb36ToWgs84 = (p: LonLat): LonLat => fromCartesian(helmert(toCartesian(p, AIRY1830), OSGB36_HELMERT, -1), WGS84);

/** British National Grid easting and northing from WGS84 (about 5 m, see the header). */
export const toBng = (p: LonLat): EastNorth => tmForward(BNG, wgs84ToOsgb36(p));
export const fromBng = (p: EastNorth): LonLat => osgb36ToWgs84(tmInverse(BNG, p));
/** The projection alone, on OSGB36 coordinates: exact (the Ordnance Survey's worked examples). */
export const osgb36ToGrid = (p: LonLat): EastNorth => tmForward(BNG, p);
export const gridToOsgb36 = (p: EastNorth): LonLat => tmInverse(BNG, p);

/** A grid reference (TQ 30163 80078, NT2755072950, SU 12 34) as easting and northing, to the south-west corner of its square. */
export function fromGridReference(reference: string): EastNorth {
  const m = /^([HJNOST])([A-HJ-Z])\s*(\d*)\s*(\d*)$/.exec(reference.trim().toUpperCase());
  const digits = m === null ? '' : `${m[3]}${m[4]}`;
  if (m === null || digits.length % 2 !== 0 || digits.length > 10) throw new CrsError('grid_reference', `${reference} is not an Ordnance Survey grid reference`);
  const letter = (c: string) => { const i = c.charCodeAt(0) - 65; return i > 7 ? i - 1 : i; };
  const l1 = letter(m[1]!);
  const l2 = letter(m[2]!);
  const e100k = (((l1 - 2) % 5) * 5 + (l2 % 5));
  const n100k = (19 - Math.floor(l1 / 5) * 5) - Math.floor(l2 / 5);
  const half = digits.length / 2;
  const scale = 10 ** (5 - half);
  return {
    easting: e100k * 100_000 + (half === 0 ? 0 : Number(digits.slice(0, half)) * scale),
    northing: n100k * 100_000 + (half === 0 ? 0 : Number(digits.slice(half)) * scale),
  };
}

export function toGridReference(p: EastNorth, digits = 5): string {
  const e100k = Math.floor(p.easting / 100_000);
  const n100k = Math.floor(p.northing / 100_000);
  if (e100k < 0 || e100k > 6 || n100k < 0 || n100k > 12) throw new CrsError('grid_reference', 'the point is outside the National Grid');
  let l1 = (19 - n100k) - ((19 - n100k) % 5) + Math.floor((e100k + 10) / 5);
  let l2 = ((19 - n100k) * 5) % 25 + (e100k % 5);
  if (l1 > 7) l1 += 1;
  if (l2 > 7) l2 += 1;
  const scale = 10 ** (5 - digits);
  const e = String(Math.floor((p.easting % 100_000) / scale)).padStart(digits, '0');
  const n = String(Math.floor((p.northing % 100_000) / scale)).padStart(digits, '0');
  return `${String.fromCharCode(l1 + 65)}${String.fromCharCode(l2 + 65)} ${e} ${n}`.trimEnd();
}

// ----------------------------------------------------------------------------- by EPSG code

/** The reference systems Silo converts, by EPSG code. */
export const SUPPORTED_CRS = [4326, 3857, 27700, 'UTM (32601 to 32660, 32701 to 32760)'] as const;

/** A coordinate pair in the CRS an EPSG code names, to WGS84. */
export function toWgs84(code: number, x: number, y: number): LonLat {
  if (code === 4326) return { lon: x, lat: y };
  if (code === 3857 || code === 900913) return fromWebMercator({ easting: x, northing: y });
  if (code === 27700) return fromBng({ easting: x, northing: y });
  const utm = utmOfEpsg(code);
  if (utm !== undefined) return fromUtm({ ...utm, easting: x, northing: y });
  throw new CrsError('crs_unsupported', `EPSG:${code} is not a reference system Silo converts`);
}

/** WGS84 to the CRS an EPSG code names, as x and y. */
export function fromWgs84(code: number, p: LonLat): [number, number] {
  if (code === 4326) return [p.lon, p.lat];
  if (code === 3857 || code === 900913) { const m = toWebMercator(p); return [m.easting, m.northing]; }
  if (code === 27700) { const g = toBng(p); return [g.easting, g.northing]; }
  const utm = utmOfEpsg(code);
  if (utm !== undefined) { const u = toUtm(p, utm.zone); return [u.easting, u.northing]; }
  throw new CrsError('crs_unsupported', `EPSG:${code} is not a reference system Silo converts`);
}
