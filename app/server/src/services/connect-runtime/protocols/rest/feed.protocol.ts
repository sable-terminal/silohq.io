// Files over HTTPS (D306): a REST object whose body is a published file rather than a JSON API:
// sanctions lists (OFSI's CSV, the UN's and the EU's XML), registers, price files and the like.
// The body is decoded here into what the object's records expression reads; the rest of the REST
// engine (the request, paging, the records expression, fields by path) is unchanged.
//
// - Archives: gzip, or a zip holding the file (the member by name pattern, or its only file),
//   each entry checked against its CRC-32 (utils/zip.util.ts); nothing inflates past
//   MAX_INFLATED_BYTES.
// - Text in the encoding the manifest names (UTF-8 by default, its byte order mark dropped).
// - JSON: as the JSON engine reads it. NDJSON: one object a line. CSV and TSV: RFC 4180, a
//   number of lines skipped before the header (a title line above it), then a header row naming
//   the columns, or none, when columns are c1, c2 and so on; an empty cell is null.
//   Fixed width: each column by its first character (from 1) and width, trimmed.
// - XML: parsed into a tree (attributes under @, text under #text, values left as text), never
//   with a document type: a DOCTYPE or an ENTITY declaration is refused before parsing, so no
//   entity is expanded and no external resource is reached.
// Every refusal names what was wrong, never a record's value. Pure but for inflating.

import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import type { RestSource } from '../../../../contracts/connect/manifest.contract.ts';
import { parseDelimitedRecords } from '../../../../utils/delimited.util.ts';
import { zipContents, zipEntries } from '../../../../utils/zip.util.ts';
import { SourceError } from '../../engine.service.ts';
import { patternMatcher } from '../sftp/sftp.protocol.ts';
import { EdiError, parseEdi } from '../../../../utils/edi.util.ts';

const gunzipAsync = promisify(gunzip);

/** No feed inflates past this. */
export const MAX_INFLATED_BYTES = 256 * 1024 * 1024;

const refuse = (reason: string, details: Record<string, string | number> = {}) => new SourceError('validation', { reason, ...details });

/** Whether a REST object reads a file rather than JSON from an API. */
export const isFeed = (source: RestSource): boolean => source.format !== 'json' || source.archive !== undefined;

async function unpack(source: RestSource, body: Buffer): Promise<Buffer> {
  const archive = source.archive;
  if (archive === undefined) return body;
  if (archive.kind === 'gzip') {
    try {
      return await gunzipAsync(body, { maxOutputLength: MAX_INFLATED_BYTES });
    } catch {
      throw refuse('feed_gzip_unreadable');
    }
  }
  const zip = { size: body.length, read: async (start: number, end: number) => body.subarray(start, end) };
  let listed;
  try {
    listed = await zipEntries(zip);
  } catch {
    throw refuse('feed_zip_unreadable');
  }
  const files = listed.entries.filter((e) => !e.name.endsWith('/'));
  const matches = archive.member === undefined ? files : files.filter((e) => patternMatcher(archive.member!)(e.name.split('/').at(-1)!));
  if (matches.length !== 1) throw refuse(archive.member === undefined ? 'feed_zip_not_one_file' : 'feed_zip_member_not_one', { matched: matches.length });
  if (matches[0]!.size > MAX_INFLATED_BYTES) throw refuse('feed_too_large', { limit: MAX_INFLATED_BYTES });
  try {
    for await (const { entry, body: contents } of zipContents(zip, { ...listed, entries: [matches[0]!] })) {
      if (entry.name === matches[0]!.name) return contents;
    }
  } catch {
    throw refuse('feed_zip_unreadable');
  }
  throw refuse('feed_zip_unreadable');
}

function textOf(source: RestSource, bytes: Buffer): string {
  const text = new TextDecoder(source.encoding, { fatal: false }).decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const xml = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text', parseTagValue: false, parseAttributeValue: false,
  trimValues: true, processEntities: true, htmlEntities: false, ignoreDeclaration: true, ignorePiTags: true,
});

/**
 * D326: a reply's body as an expression reads it: XML parsed as feeds are (never with a DOCTYPE),
 * JSON parsed, anything else its text.
 */
export function replyTree(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('<')) {
    if (/<!DOCTYPE|<!ENTITY/i.test(trimmed)) throw refuse('feed_xml_doctype');
    try {
      return xml.parse(trimmed);
    } catch {
      throw refuse('feed_xml_unreadable');
    }
  }
  try {
    return trimmed === '' ? null : JSON.parse(trimmed);
  } catch {
    return text;
  }
}

/** The body decoded into what the records expression reads (see the header). */
export async function decodeFeed(source: RestSource, body: Buffer): Promise<unknown> {
  const bytes = await unpack(source, body);
  const text = textOf(source, bytes);
  switch (source.format) {
    case 'json': {
      try {
        return text.trim() === '' ? null : JSON.parse(text);
      } catch {
        throw refuse('response_not_json');
      }
    }
    case 'ndjson': {
      const records: unknown[] = [];
      text.split(/\r?\n/).forEach((line, i) => {
        if (line.trim() === '') return;
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          value = undefined;
        }
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw refuse('feed_line_not_object', { line: i + 1 });
        records.push(value);
      });
      return records;
    }
    case 'csv': {
      const options = source.csv ?? { delimiter: ',', skipRows: 0, header: true };
      const rows = parseDelimitedRecords(text, options.delimiter).slice(options.skipRows);
      const header = options.header ? rows.shift()?.map((h) => h.trim()) : undefined;
      if (options.header && header === undefined) throw refuse('feed_no_header');
      const width = header?.length ?? Math.max(0, ...rows.map((r) => r.length));
      const names = header ?? Array.from({ length: width }, (_, i) => `c${i + 1}`);
      return rows.map((r) => Object.fromEntries(names.map((n, i) => [n, (r[i] ?? '') === '' ? null : r[i]])));
    }
    case 'fixed_width': {
      const columns = source.columns ?? [];
      return text.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => Object.fromEntries(columns.map((c) => {
        const cell = line.slice(c.start - 1, c.start - 1 + c.width).trim();
        return [c.name, cell === '' ? null : cell];
      })));
    }
    case 'x12':
    case 'edifact': {
      // D352: the interchange's tree, for the records expression (transactions, their segments and fields).
      try {
        const interchange = parseEdi(text);
        if (interchange.standard !== source.format) throw refuse('feed_edi_standard');
        return interchange;
      } catch (error) {
        if (error instanceof EdiError) throw refuse('feed_edi_invalid', { edi: error.code });
        throw error;
      }
    }
    case 'xml': {
      if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw refuse('feed_xml_doctype');
      try {
        return xml.parse(text);
      } catch {
        throw refuse('feed_xml_unreadable');
      }
    }
  }
}
