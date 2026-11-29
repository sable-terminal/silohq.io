// A SQLite database file written from its tables (D354), through the file format itself
// (sqlite.org/fileformat2.html), with no database engine: what a GeoPackage export needs, read by
// any SQLite (and by sqliteFile.util.ts). Pure: no I/O.
//
// What it writes: a 4096-byte-page, UTF-8 database whose schema table (page 1) names each table
// with its CREATE TABLE text and root page, and each automatic index (a table's PRIMARY KEY on
// other than an INTEGER column, and its UNIQUE constraints) that SQLite expects beside it. A table
// is a rowid b-tree: leaf pages of records, interior pages above them where there is more than
// one, a record too long for its page carried on in overflow pages. An automatic index is an index
// b-tree of its columns and the rowid, in BINARY order. Values: NULL, integers (as the fewest bytes
// that hold them), 64-bit floats, text and blobs. A column declared INTEGER PRIMARY KEY is the
// row's rowid and stored as NULL in its record, as SQLite stores it. The header carries an
// application id and user version where given (a GeoPackage's GPKG and 10300).
//
// The schema line a table is stored with is composed here, from its column definitions and table
// constraints, as text the file carries for SQLite to parse when it opens it: never run by Silo,
// which has no SQLite engine (the SQL architecture test names this one template).
//
// Bounded to what an export holds: the schema fits on page 1, and an automatic index on one page.

const PAGE = 4096;
const USABLE = PAGE;

export type SqliteValue = null | number | bigint | string | Buffer;
export interface SqliteTable {
  name: string;
  /** Its column definitions, in order ('srs_id INTEGER NOT NULL PRIMARY KEY'). */
  columns: readonly string[];
  /** Its table constraints, after the columns ('CONSTRAINT pk PRIMARY KEY (a, b)'). */
  constraints?: readonly string[];
  /** The row's values in column order; rowid is the INTEGER PRIMARY KEY's value, or the row's place from 1. */
  rows: { rowid: number; values: SqliteValue[] }[];
  /** Automatic indexes, in the order SQLite numbers them (sqlite_autoindex_<table>_1, _2, ...): each the columns it covers, by their place. */
  autoIndexes?: number[][];
}

export class SqliteWriteError extends Error {}

const quotedName = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The table's schema line, as the schema table stores it and SQLite parses it. */
export function schemaLine(table: Pick<SqliteTable, 'name' | 'columns' | 'constraints'>): string {
  return `CREATE TABLE ${quotedName(table.name)} (${[...table.columns, ...(table.constraints ?? [])].join(', ')})`;
}

/** SQLite's varint: seven bits a byte, high first; nine bytes where it needs all 64 bits (a negative rowid). */
function varint(value: bigint): number[] {
  let v = BigInt.asUintN(64, value);
  if ((v & 0xff00000000000000n) !== 0n) {
    const out = new Array<number>(9);
    out[8] = Number(v & 0xffn);
    v >>= 8n;
    for (let i = 7; i >= 0; i--) {
      out[i] = Number(v & 0x7fn) | 0x80;
      v >>= 7n;
    }
    return out;
  }
  const out: number[] = [];
  do {
    out.unshift(Number(v & 0x7fn));
    v >>= 7n;
  } while (v > 0n);
  for (let i = 0; i < out.length - 1; i++) out[i]! |= 0x80;
  return out;
}

/** A record: its header of serial types, then its values. */
function record(values: readonly SqliteValue[]): Buffer {
  const types: number[] = [];
  const bodies: Buffer[] = [];
  for (const v of values) {
    if (v === null) {
      types.push(0);
      bodies.push(Buffer.alloc(0));
    } else if (typeof v === 'number' && !Number.isInteger(v)) {
      types.push(7);
      const b = Buffer.alloc(8);
      b.writeDoubleBE(v);
      bodies.push(b);
    } else if (typeof v === 'number' || typeof v === 'bigint') {
      const n = BigInt(v);
      if (n === 0n) { types.push(8); bodies.push(Buffer.alloc(0)); continue; }
      if (n === 1n) { types.push(9); bodies.push(Buffer.alloc(0)); continue; }
      const sizes: [number, number][] = [[1, 1], [2, 2], [3, 3], [4, 4], [5, 6], [6, 8]];
      const [type, size] = sizes.find(([, s]) => n >= -(1n << BigInt(s * 8 - 1)) && n < (1n << BigInt(s * 8 - 1)))!;
      types.push(type);
      const b = Buffer.alloc(size);
      let u = BigInt.asUintN(size * 8, n);
      for (let i = size - 1; i >= 0; i--) { b[i] = Number(u & 0xffn); u >>= 8n; }
      bodies.push(b);
    } else if (typeof v === 'string') {
      const b = Buffer.from(v, 'utf8');
      types.push(b.length * 2 + 13);
      bodies.push(b);
    } else {
      types.push(v.length * 2 + 12);
      bodies.push(v);
    }
  }
  const typeBytes = types.flatMap((t) => varint(BigInt(t)));
  // The header's own size counts itself.
  let headerSize = typeBytes.length + 1;
  if (varint(BigInt(headerSize)).length > 1) headerSize = typeBytes.length + varint(BigInt(typeBytes.length + 2)).length;
  return Buffer.concat([Buffer.from([...varint(BigInt(headerSize)), ...typeBytes]), ...bodies]);
}

class Pages {
  readonly pages: Buffer[] = [];
  /** A new page's number (from 2: page 1 is the schema's, written last). */
  allocate(): number {
    this.pages.push(Buffer.alloc(PAGE));
    return this.pages.length + 1;
  }
  page(n: number): Buffer {
    return this.pages[n - 2]!;
  }
}

/** A table leaf cell's local part and overflow pages, as SQLite splits a payload. */
function leafCell(pages: Pages, rowid: number, payload: Buffer, index: boolean): Buffer {
  const X = index ? Math.floor(((USABLE - 12) * 64) / 255) - 23 : USABLE - 35;
  const M = Math.floor(((USABLE - 12) * 32) / 255) - 23;
  const P = payload.length;
  let local = P;
  if (P > X) {
    const K = M + ((P - M) % (USABLE - 4));
    local = K <= X ? K : M;
  }
  const head = [...varint(BigInt(P)), ...(index ? [] : varint(BigInt(rowid)))];
  if (local === P) return Buffer.concat([Buffer.from(head), payload]);
  // Overflow: each page the next page's number, then its share of the rest.
  let rest = payload.subarray(local);
  const first = pages.allocate();
  let at = first;
  while (rest.length > 0) {
    const chunk = rest.subarray(0, USABLE - 4);
    rest = rest.subarray(chunk.length);
    const next = rest.length > 0 ? pages.allocate() : 0;
    const page = pages.page(at);
    page.writeUInt32BE(next, 0);
    chunk.copy(page, 4);
    at = next;
  }
  const pointer = Buffer.alloc(4);
  pointer.writeUInt32BE(first, 0);
  return Buffer.concat([Buffer.from(head), payload.subarray(0, local), pointer]);
}

/** Lays cells on a page from its end, the pointer array after the header: the page's type and its cells. */
function fillPage(page: Buffer, offset: number, type: number, cells: readonly Buffer[], rightMost?: number): void {
  const headerSize = type === 0x05 || type === 0x02 ? 12 : 8;
  let content = PAGE;
  cells.forEach((cell, i) => {
    content -= cell.length;
    cell.copy(page, content);
    page.writeUInt16BE(content, offset + headerSize + i * 2);
  });
  page[offset] = type;
  page.writeUInt16BE(0, offset + 1);
  page.writeUInt16BE(cells.length, offset + 3);
  page.writeUInt16BE(content === 65536 ? 0 : content, offset + 5);
  page[offset + 7] = 0;
  if (rightMost !== undefined) page.writeUInt32BE(rightMost, offset + 8);
}

const fits = (offset: number, type: number, cells: readonly Buffer[]): boolean =>
  offset + (type === 0x05 || type === 0x02 ? 12 : 8) + cells.length * 2 + cells.reduce((n, c) => n + c.length, 0) <= PAGE;

/** A rowid table's b-tree: its root page's number. */
function tableTree(pages: Pages, rows: SqliteTable['rows']): number {
  // Leaves: as many records as each holds.
  let level: { page: number; maxRowid: number }[] = [];
  let cells: Buffer[] = [];
  let maxRowid = 0;
  const flush = () => {
    const page = pages.allocate();
    fillPage(pages.page(page), 0, 0x0d, cells);
    level.push({ page, maxRowid });
    cells = [];
  };
  const sorted = [...rows].sort((a, b) => a.rowid - b.rowid);
  for (const row of sorted) {
    const cell = leafCell(pages, row.rowid, record(row.values), false);
    if (cells.length > 0 && !fits(0, 0x0d, [...cells, cell])) flush();
    cells.push(cell);
    maxRowid = row.rowid;
  }
  if (cells.length > 0 || level.length === 0) flush();
  // Interior pages until one root remains: each child but the last a cell of its page and largest rowid.
  while (level.length > 1) {
    const next: typeof level = [];
    let group: typeof level = [];
    const write = (children: typeof level) => {
      const page = pages.allocate();
      const interior = children.slice(0, -1).map((c) => {
        const b = Buffer.alloc(4);
        b.writeUInt32BE(c.page, 0);
        return Buffer.concat([b, Buffer.from(varint(BigInt(c.maxRowid)))]);
      });
      fillPage(pages.page(page), 0, 0x05, interior, children.at(-1)!.page);
      next.push({ page, maxRowid: children.at(-1)!.maxRowid });
    };
    // An interior cell is at most 13 bytes and its pointer 2: 270 children a page fit with room to spare.
    for (const child of level) {
      if (group.length === 270) {
        write(group);
        group = [];
      }
      group.push(child);
    }
    write(group);
    level = next;
  }
  return level[0]!.page;
}

/** Compares two index keys as SQLite does with BINARY collation: NULL, then numbers, then text, then blobs. */
function compareKeys(a: readonly SqliteValue[], b: readonly SqliteValue[]): number {
  const rank = (v: SqliteValue) => (v === null ? 0 : typeof v === 'number' || typeof v === 'bigint' ? 1 : typeof v === 'string' ? 2 : 3);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? null;
    const y = b[i] ?? null;
    if (rank(x) !== rank(y)) return rank(x) - rank(y);
    if (x === null || y === null) continue;
    if (rank(x) === 1) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
    } else {
      const c = Buffer.compare(Buffer.from(x as string | Buffer), Buffer.from(y as string | Buffer));
      if (c !== 0) return c;
    }
  }
  return 0;
}

export function writeSqlite(tables: readonly SqliteTable[], header: { applicationId?: number; userVersion?: number } = {}): Buffer {
  const pages = new Pages();
  const schema: SqliteValue[][] = [];
  for (const table of tables) {
    const root = tableTree(pages, table.rows);
    schema.push(['table', table.name, table.name, root, schemaLine(table)]);
    (table.autoIndexes ?? []).forEach((columns, i) => {
      const keys = table.rows.map((r) => [...columns.map((c) => r.values[c] ?? null), r.rowid] as SqliteValue[]).sort(compareKeys);
      const page = pages.allocate();
      const cells = keys.map((k) => leafCell(pages, 0, record(k), true));
      if (!fits(0, 0x0a, cells)) throw new SqliteWriteError(`the index on ${table.name} does not fit one page`);
      fillPage(pages.page(page), 0, 0x0a, cells);
      schema.push(['index', `sqlite_autoindex_${table.name}_${i + 1}`, table.name, page, null]);
    });
  }
  // Page 1: the header, then the schema table's single leaf.
  const first = Buffer.alloc(PAGE);
  const schemaCells = schema.map((row, i) => leafCell(pages, i + 1, record(row), false));
  if (!fits(100, 0x0d, schemaCells)) throw new SqliteWriteError('the schema does not fit its page');
  fillPage(first, 100, 0x0d, schemaCells);
  const total = pages.pages.length + 1;
  first.write('SQLite format 3\u0000', 0, 'latin1');
  first.writeUInt16BE(PAGE, 16);
  first[18] = 1; first[19] = 1; first[20] = 0; first[21] = 64; first[22] = 32; first[23] = 32;
  first.writeUInt32BE(1, 24); // file change counter
  first.writeUInt32BE(total, 28); // pages
  first.writeUInt32BE(0, 32); first.writeUInt32BE(0, 36); // no free pages
  first.writeUInt32BE(1, 40); // schema cookie
  first.writeUInt32BE(4, 44); // schema format
  first.writeUInt32BE(0, 48);
  first.writeUInt32BE(0, 52);
  first.writeUInt32BE(1, 56); // UTF-8
  first.writeUInt32BE(header.userVersion ?? 0, 60);
  first.writeUInt32BE(0, 64);
  first.writeUInt32BE(header.applicationId ?? 0, 68);
  first.writeUInt32BE(1, 92); // version-valid-for: the change counter
  first.writeUInt32BE(3_043_002, 96);
  return Buffer.concat([first, ...pages.pages]);
}
