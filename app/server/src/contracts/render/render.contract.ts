// render (the catalogue: server-side export rendering; spec 41.2): turns a compiled plan's
// result into a document placed in Files, under the caller's own access at that moment.
//
// The result is the executor's, re-run for the caller (a fresh result from the data plane
// when the same plan ran for the same permissions within its life, so a Cron's report is the
// answer its run saw). Redaction is to what the caller may see, not to what the plan asks
// for: a redacted property is stated as omitted, never left as a gap; masked values stay
// masked; a disputed value is printed as disputed. Flags survive (invariant 10): the
// coverage of the answer and its undecided values are printed with it, and so are its
// markings (invariant 7), at the head of the document.
//
// Formats: CSV, a spreadsheet (.xlsx) and a PDF, each printing the same head and table
// (services/render/document.service.ts); and (D353) TSV, fixed-width, JSON, NDJSON, XML,
// Parquet, Avro and Iceberg, each carrying the same head (formats.service.ts). The workbook and the PDF are written by Silo's own
// code, with no library and nothing fetched or parsed (standard PDF fonts, no embedding), so
// rendering needs no sandbox beyond the service's own: it reads nothing but the answer.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { exportSource, fileView } from '../files/file.contract.ts';

/**
 * CSV, a spreadsheet and a PDF; and (D353) every format a table is read in: TSV, fixed-width text,
 * JSON, NDJSON, XML, Parquet, Avro and an Iceberg table, zipped (services/render/formats.service.ts).
 */
export const RENDER_FORMATS = ['csv', 'xlsx', 'pdf', 'tsv', 'fixed_width', 'json', 'ndjson', 'xml', 'parquet', 'avro', 'iceberg',
  // D354: an answer holding geometry, as a map.
  'geojson', 'kml', 'kmz', 'gpx', 'shapefile', 'geopackage'] as const;
export type RenderFormat = (typeof RENDER_FORMATS)[number];

/** Each format's file extension and media type. */
export const FORMAT_FILES: Readonly<Record<RenderFormat, { extension: string; contentType: string }>> = {
  csv: { extension: 'csv', contentType: 'text/csv' },
  xlsx: { extension: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  pdf: { extension: 'pdf', contentType: 'application/pdf' },
  tsv: { extension: 'tsv', contentType: 'text/tab-separated-values' },
  fixed_width: { extension: 'txt', contentType: 'text/plain' },
  json: { extension: 'json', contentType: 'application/json' },
  ndjson: { extension: 'ndjson', contentType: 'application/x-ndjson' },
  xml: { extension: 'xml', contentType: 'application/xml' },
  parquet: { extension: 'parquet', contentType: 'application/vnd.apache.parquet' },
  avro: { extension: 'avro', contentType: 'application/avro' },
  iceberg: { extension: 'iceberg.zip', contentType: 'application/zip' },
  geojson: { extension: 'geojson', contentType: 'application/geo+json' },
  kml: { extension: 'kml', contentType: 'application/vnd.google-earth.kml+xml' },
  kmz: { extension: 'kmz', contentType: 'application/vnd.google-earth.kmz' },
  gpx: { extension: 'gpx', contentType: 'application/gpx+xml' },
  shapefile: { extension: 'shp.zip', contentType: 'application/zip' },
  geopackage: { extension: 'gpkg', contentType: 'application/geopackage+sqlite3' },
};

export const renderExport = defineContract({
  // workspace: an export asked for from a page, made by its background job (4 Dec 2026).
  service: 'render', name: 'renderExport', method: 'POST', path: '/v1/exports', callers: ['gateway', 'scheduler', 'workspace'],
  // A retry under the same key returns the file it made, never a second one.
  shed: 'export_render', context: 'organisation', idempotency: 'keyed',
  // Callers wait this long for it (the UI walkthrough: a route's listener otherwise cuts it off at 30 seconds).
  timeoutMs: 120_000,
  body: z.strictObject({
    /** The compiled plan whose result is exported (ontology.compiled_manifests). */
    planId: z.uuid(),
    format: z.enum(RENDER_FORMATS).default('csv'),
    name: z.string().trim().min(1).max(200),
    source: exportSource,
    folderId: z.uuid().optional(),
  }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('exported'), file: fileView, rows: z.int() }),
    /** The plan could not run for the caller now (a bound, a source, the ontology): nothing was stored. */
    z.object({ outcome: z.literal('refused'), code: z.string(), reason: z.string() }),
  ]),
  status: 201, maxBodyBytes: 4096,
});
