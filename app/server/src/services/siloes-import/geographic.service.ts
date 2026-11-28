// Geographic files into an Import Silo (D310): GeoJSON, KML, KMZ, GPX, a zipped Shapefile or a
// GeoPackage read as a table, so the Silo's definition, drafting and processing treat it as they
// treat a CSV. Each feature is a row: its geometry as GeoJSON in WGS84 (geometry), the layer it
// came from where the file has more than one (layer), each of its properties as a column, and a
// track's times, one per position of its line, as a JSON list (times). Mapped in the ontology, the
// geometry column becomes a point or shape property that every spatial filter and the map read.

import { readGeoFile, sniffGeo, type GeoFormat } from '../../utils/geoFiles.util.ts';

export const GEO_CONTENT_TYPES: Readonly<Record<GeoFormat, string>> = {
  geojson: 'application/geo+json',
  kml: 'application/vnd.google-earth.kml+xml',
  kmz: 'application/vnd.google-earth.kmz',
  gpx: 'application/gpx+xml',
  shapefile: 'application/x-shapefile+zip',
  geopackage: 'application/geopackage+sqlite3',
};
export type GeoContentType = (typeof GEO_CONTENT_TYPES)[GeoFormat];

export const geographicType = (bytes: Buffer, filename: string): GeoContentType | undefined => {
  const format = sniffGeo(bytes, filename);
  return format === undefined ? undefined : GEO_CONTENT_TYPES[format];
};

/** A geographic file as a header and rows of text cells, as a delimited file reads. */
export async function geographicTable(bytes: Buffer, filename: string): Promise<{ header: string[]; rows: Record<string, string>[] }> {
  const file = await readGeoFile(bytes, filename);
  const layered = file.layers.length > 1;
  const timed = file.features.some((f) => f.times !== undefined);
  const columns: string[] = [];
  const seen = new Set<string>(['geometry', 'layer', 'times']);
  for (const f of file.features) for (const k of Object.keys(f.properties)) if (!seen.has(k)) { seen.add(k); columns.push(k); }
  const header = ['geometry', ...(layered ? ['layer'] : []), ...columns, ...(timed ? ['times'] : [])];
  const rows = file.features.map((f) => {
    const row: Record<string, string> = { geometry: JSON.stringify(f.geometry) };
    if (layered) row['layer'] = f.layer ?? '';
    for (const k of columns) { const v = f.properties[k]; row[k] = v === null || v === undefined ? '' : String(v); }
    if (timed) row['times'] = f.times === undefined ? '' : JSON.stringify(f.times);
    return row;
  });
  return { header, rows };
}
