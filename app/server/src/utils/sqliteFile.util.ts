// A SQLite database file read from its bytes (D310): the tables' rows walked through the file
// format itself (sqlite.org/fileformat2.html), with no database engine and no SQL, for the files
// people upload that happen to be SQLite (a GeoPackage). Read only, and bounded against a hostile
// file: every page is visited at most once per walk, the depth of a b-tree is capped, and a
// payload that runs past its pages is refused.
//
// What it reads: the schema table (page 1), each table's b-tree (interior and leaf table pages,
// overflow chains), and each record's values by serial type (NULL, integers of 1 to 8 bytes,
// 64-bit floats, 0 and 1, blobs and text in the file's encoding). A column declared INTEGER
// PRIMARY KEY is the row's rowid, as SQLite stores it. Column names come from the table's
// CREATE TABLE text, parsed for its column list only. Index b-trees and WITHOUT ROWID tables are
// not read (a GeoPackage's feature tables are ordinary rowid tables). A database in WAL mode is
// read as its main file holds it: changes still in a -wal file are not there.

export class SqliteFileError extends Error {}

export type SqliteValue = null | number | bigint | string | Uint8Array;

export interface SqliteTable { name: string; rootPage: number; columns: string[]; rowidColumn: number | null; sql: string }

const MAX_DEPTH = 40;
const MAX_ROWS = 2_000_000;

const fail = (why: string): never => { throw new SqliteFileError(why); };

export function openSqliteFile(bytes: Uint8Array) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 512 || buf.toString('latin1', 0, 16) !== 'SQLite format 3\u0000') fail('not a SQLite database file');
  const rawSize = buf.readUInt16BE(16);
  const pageSize = rawSize === 1 ? 65_536 : rawSize;
  if (pageSize < 512 || pageSize > 65_536 || (pageSize & (pageSize - 1)) !== 0) fail('the page size is not one SQLite writes');
  const usable = pageSize - buf.readUInt8(20);
  if (usable < 480) fail('too little usable space per page');
  const encoding = buf.readUInt32BE(56);
  const decoder = encoding === 2 ? new TextDecoder('utf-16le') : encoding === 3 ? new TextDecoder('utf-16be') : new TextDecoder('utf-8');
  const pages = Math.floor(buf.length / pageSize);

  const page = (n: number): Buffer => {
    if (!Number.isInteger(n) || n < 1 || n > pages) fail(`a page number (${n}) outside the file`);
    return buf.subarray((n - 1) * pageSize, n * pageSize);
  };

  /** A varint at an offset: its value (as a bigint) and its length. */
  const varint = (b: Buffer, at: number): [bigint, number] => {
    let value = 0n;
    for (let i = 0; i < 9; i++) {
      if (at + i >= b.length) fail('a varint runs past its page');
      const byte = b[at + i]!;
      if (i === 8) return [(value << 8n) | BigInt(byte), 9];
      value = (value << 7n) | BigInt(byte & 0x7f);
      if ((byte & 0x80) === 0) return [value, i + 1];
    }
    return fail('an unreadable varint');
  };

  /** A cell's payload: what is on its page, and the rest from its overflow chain. */
  const payload = (p: Buffer, at: number, size: number): Buffer => {
    const maxLocal = usable - 35;
    if (size <= maxLocal) {
      if (at + size > p.length) fail('a payload runs past its page');
      return p.subarray(at, at + size);
    }
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
    const k = minLocal + ((size - minLocal) % (usable - 4));
    const local = k <= maxLocal ? k : minLocal;
    if (at + local + 4 > p.length) fail('a payload runs past its page');
    const parts = [p.subarray(at, at + local)];
    let got = local;
    let next = p.readUInt32BE(at + local);
    const seen = new Set<number>();
    while (got < size) {
      if (next === 0 || seen.has(next)) fail('an overflow chain ends early or loops');
      seen.add(next);
      const o = page(next);
      const take = Math.min(usable - 4, size - got);
      parts.push(o.subarray(4, 4 + take));
      got += take;
      next = o.readUInt32BE(0);
    }
    return Buffer.concat(parts, size);
  };

  /** A record's values by serial type. */
  const record = (data: Buffer): SqliteValue[] => {
    const [headerSize, h] = varint(data, 0);
    const end = Number(headerSize);
    if (end > data.length) fail('a record header runs past its record');
    const types: bigint[] = [];
    for (let at = h; at < end;) {
      const [t, n] = varint(data, at);
      types.push(t);
      at += n;
    }
    let at = end;
    return types.map((t) => {
      const type = Number(t);
      const take = (n: number) => {
        if (at + n > data.length) fail('a value runs past its record');
        const v = data.subarray(at, at + n);
        at += n;
        return v;
      };
      switch (type) {
        case 0: return null;
        case 1: return take(1).readInt8(0);
        case 2: return take(2).readInt16BE(0);
        case 3: return take(3).readIntBE(0, 3);
        case 4: return take(4).readInt32BE(0);
        case 5: return take(6).readIntBE(0, 6);
        case 6: { const v = take(8).readBigInt64BE(0); return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v; }
        case 7: return take(8).readDoubleBE(0);
        case 8: return 0;
        case 9: return 1;
        default:
          if (type < 12) return fail('a reserved serial type');
          return type % 2 === 0 ? new Uint8Array(take((type - 12) / 2)) : decoder.decode(take((type - 13) / 2));
      }
    });
  };

  /** Every row of a table b-tree, in rowid order: its rowid and its values. */
  function* rows(rootPage: number): Generator<{ rowid: bigint; values: SqliteValue[] }> {
    const seen = new Set<number>();
    let count = 0;
    function* walk(n: number, depth: number): Generator<{ rowid: bigint; values: SqliteValue[] }> {
      if (depth > MAX_DEPTH) fail('a b-tree deeper than any SQLite writes');
      if (seen.has(n)) fail('a b-tree that loops');
      seen.add(n);
      const p = page(n);
      const base = n === 1 ? 100 : 0;
      const kind = p[base];
      const cells = p.readUInt16BE(base + 3);
      if (kind === 0x05) {
        const pointers = base + 12;
        for (let i = 0; i < cells; i++) {
          const at = p.readUInt16BE(pointers + i * 2);
          yield* walk(p.readUInt32BE(at), depth + 1);
        }
        yield* walk(p.readUInt32BE(base + 8), depth + 1);
      } else if (kind === 0x0d) {
        const pointers = base + 8;
        for (let i = 0; i < cells; i++) {
          let at = p.readUInt16BE(pointers + i * 2);
          const [size, a] = varint(p, at);
          at += a;
          const [rowid, b] = varint(p, at);
          at += b;
          if (++count > MAX_ROWS) fail(`a table of more than ${MAX_ROWS} rows`);
          yield { rowid: BigInt.asIntN(64, rowid), values: record(payload(p, at, Number(size))) };
        }
      } else {
        fail(`page ${n} is not a table b-tree page`);
      }
    }
    yield* walk(rootPage, 0);
  }

  const tables: SqliteTable[] = [];
  for (const { values } of rows(1)) {
    const [type, name, , rootPage, sql] = values;
    if (type !== 'table' || typeof name !== 'string' || typeof sql !== 'string' || typeof rootPage !== 'number' || rootPage < 1) continue;
    if (/\bwithout\s+rowid\b/i.test(sql)) continue;
    const { columns, rowidColumn } = columnsOf(sql);
    tables.push({ name, rootPage, columns, rowidColumn, sql });
  }

  return {
    tables,
    table: (name: string) => tables.find((t) => t.name.toLowerCase() === name.toLowerCase()),
    /** A table's rows as objects by column name; an INTEGER PRIMARY KEY column holds the rowid; columns added later and absent from old rows are null. */
    *read(table: SqliteTable): Generator<Record<string, SqliteValue>> {
      for (const { rowid, values } of rows(table.rootPage)) {
        const row: Record<string, SqliteValue> = {};
        table.columns.forEach((c, i) => {
          const v = i === table.rowidColumn ? (rowid >= BigInt(Number.MIN_SAFE_INTEGER) && rowid <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rowid) : rowid) : values[i] ?? null;
          row[c] = v;
        });
        yield row;
      }
    },
  };
}

export type SqliteFile = ReturnType<typeof openSqliteFile>;

const unquote = (name: string): string => {
  const first = name[0];
  if ((first === '"' || first === '`' || first === "'") && name.endsWith(first)) return name.slice(1, -1).replaceAll(first + first, first);
  if (first === '[' && name.endsWith(']')) return name.slice(1, -1);
  return name;
};

/** A CREATE TABLE's column names, in order, and which (if any) is the rowid (INTEGER PRIMARY KEY). */
export function columnsOf(sql: string): { columns: string[]; rowidColumn: number | null } {
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  if (open < 0 || close < open) fail('a table definition with no column list');
  const body = sql.slice(open + 1, close);
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quote !== null) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '[') quote = ']';
    else if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ',' && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  const columns: string[] = [];
  const types: string[] = [];
  let rowidColumn: number | null = null;
  let tablePrimaryKey: string[] | undefined;
  for (const part of parts.map((p) => p.trim()).filter((p) => p !== '')) {
    const key = /^(?:constraint\s+\S+\s+)?primary\s+key\s*\(([^)]*)\)/i.exec(part);
    if (key !== null) { tablePrimaryKey = key[1]!.split(',').map((c) => unquote(c.trim().split(/\s+/)[0]!)); continue; }
    if (/^(constraint|unique|check|foreign\s+key)\b/i.test(part)) continue;
    const m = /^("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|'(?:[^']|'')*'|\S+)\s*(.*)$/s.exec(part);
    if (m === null) continue;
    const rest = m[2]!;
    // SQLite's rowid alias: declared type exactly INTEGER, and the primary key (not DESC).
    if (/^integer(?![\w(])/i.test(rest) && /\bprimary\s+key\b/i.test(rest) && !/\bprimary\s+key\s+desc\b/i.test(rest)) rowidColumn = columns.length;
    columns.push(unquote(m[1]!));
    types.push(rest);
  }
  if (rowidColumn === null && tablePrimaryKey?.length === 1) {
    const at = columns.findIndex((c) => c.toLowerCase() === tablePrimaryKey![0]!.toLowerCase());
    if (at >= 0 && /^integer(?![\w(])/i.test(types[at]!)) rowidColumn = at;
  }
  return { columns, rowidColumn };
}
