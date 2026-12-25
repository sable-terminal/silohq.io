// A server that speaks the MySQL protocol (ENG-693; Tommy, 22 December 2026, D-19 2A), so customers' own tools reach
// the Data Silo through Silo, with any MySQL driver (JDBC, ODBC, the mysql client, mysql2), never the engine itself.
// What it does with a sign-in and a statement is its handler's: this module is only the protocol.
//
// - TLS is required. A client that does not ask for it is refused before it can send a password.
// - Sign-in is caching_sha2_password's full authentication, which over TLS sends the password itself: the handler
//   checks it against what it keeps (a hash). A client starting with another method is switched to it; no other is
//   offered.
// - Statements are the text protocol (COM_QUERY), one at a time, with results as text; LOAD DATA LOCAL and several
//   statements at once are never offered.
// - Prepared statements on the server (ENG-716), for tools that prepare (JDBC with useServerPrepStmts, several BI
//   connectors, mysql2's execute): COM_STMT_PREPARE counts the statement's placeholders and keeps it, COM_STMT_EXECUTE
//   reads the values bound (the binary protocol, long data included) and hands statement and values to the handler,
//   whose answer is sent back in binary rows. Binding the values is the handler's (utils/sqlScript), never this
//   module's. COM_STMT_RESET and COM_STMT_CLOSE as MySQL has them. At most 256 statements kept on a connection.
// - What drivers send to set a connection up is answered here, not run: SET (autocommit off refused, as statements are
//   committed as they run), BEGIN refused for the same reason, COMMIT and ROLLBACK with nothing open, USE (the handler
//   decides), SHOW VARIABLES and SHOW WARNINGS, and SELECTs of only system variables, functions such as DATABASE() and
//   literals (SELECT 1). The variables' values are the handler's, read from the engine.
// - Limits: connections at once, a sign-in within ten seconds, a connection idle for an hour closed, a statement of at
//   most 1 MB. A packet of more than 16 MB in one piece is refused.
//
// Built from the MySQL client/server protocol documentation (dev.mysql.com/doc/dev/mysql-server/latest/PAGE_PROTOCOL);
// checked against mysql2 and the mysql command-line client (tests/services/dataSiloTools.test.ts).

import { randomBytes } from 'node:crypto';
import { placeholderOffsets, type BoundValue } from '../utils/sqlScript.util.ts';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';

export type MysqlReply =
  | { kind: 'ok'; affectedRows?: number; info?: string }
  | { kind: 'rows'; columns: readonly { name: string; type: string }[]; rows: readonly (readonly (string | null)[])[] }
  | { kind: 'error'; code: number; state: string; message: string };

export interface MysqlSignIn {
  username: string;
  password: string;
  /** The database named as the client connected, if any. */
  database: string | null;
  remoteAddress: string;
}

export interface MysqlHandler<S> {
  /** A sign-in checked: the connection's session, or why it is refused (said to the client). */
  signIn(input: MysqlSignIn): Promise<{ ok: true; session: S } | { ok: false; message: string }>;
  /** A database chosen (USE, or as the client connected): ok, or an error. */
  useDatabase(session: S, database: string): Promise<MysqlReply>;
  /** One statement, as the client wrote it; signal ends when the client goes away. */
  statement(session: S, sql: string, signal: AbortSignal): Promise<MysqlReply>;
  /** A prepared statement run with the values bound to its placeholders, in order (ENG-716). Absent: prepared statements are refused. */
  execute?(session: S, sql: string, values: readonly BoundValue[], signal: AbortSignal): Promise<MysqlReply>;
  /** The connection's end, however it came. */
  closed(session: S): void;
  /** A failure of the handler's own, for the log: the client is told only that the statement failed. */
  failed(error: unknown): void;
}

export interface MysqlServerOptions {
  host: string;
  port: number;
  tls: { cert: string; key: string };
  /** What the server calls itself: a MySQL 8 version, so drivers use their current behaviour. */
  serverVersion: string;
  /** The session variables a driver asks for, as text; any other is null. */
  variables: Readonly<Record<string, string>>;
  maxConnections: number;
  /** Tests: shorter waits. */
  signInSeconds?: number;
  idleSeconds?: number;
}

export interface MysqlServer {
  readonly port: number;
  /** Connections open now. */
  connections(): number;
  close(): Promise<void>;
}

// ----------------------------------------------------------------------------- the protocol's constants

const CLIENT = {
  LONG_PASSWORD: 0x1, FOUND_ROWS: 0x2, LONG_FLAG: 0x4, CONNECT_WITH_DB: 0x8, NO_SCHEMA: 0x10, ODBC: 0x40, IGNORE_SPACE: 0x100,
  PROTOCOL_41: 0x200, INTERACTIVE: 0x400, SSL: 0x800, IGNORE_SIGPIPE: 0x1000, TRANSACTIONS: 0x2000, RESERVED: 0x4000,
  SECURE_CONNECTION: 0x8000, MULTI_RESULTS: 0x20000, PLUGIN_AUTH: 0x80000, CONNECT_ATTRS: 0x100000,
  PLUGIN_AUTH_LENENC_CLIENT_DATA: 0x200000, DEPRECATE_EOF: 0x1000000,
} as const;

// No LOCAL_FILES (a statement could ask the client for its files), no MULTI_STATEMENTS, no compression.
const SERVER_CAPABILITIES = CLIENT.LONG_PASSWORD | CLIENT.FOUND_ROWS | CLIENT.LONG_FLAG | CLIENT.CONNECT_WITH_DB | CLIENT.NO_SCHEMA
  | CLIENT.ODBC | CLIENT.IGNORE_SPACE | CLIENT.PROTOCOL_41 | CLIENT.INTERACTIVE | CLIENT.SSL | CLIENT.IGNORE_SIGPIPE
  | CLIENT.TRANSACTIONS | CLIENT.RESERVED | CLIENT.SECURE_CONNECTION | CLIENT.MULTI_RESULTS | CLIENT.PLUGIN_AUTH
  | CLIENT.CONNECT_ATTRS | CLIENT.PLUGIN_AUTH_LENENC_CLIENT_DATA | CLIENT.DEPRECATE_EOF;

const COM = {
  QUIT: 0x01, INIT_DB: 0x02, QUERY: 0x03, FIELD_LIST: 0x04, STATISTICS: 0x09, PING: 0x0e, STMT_PREPARE: 0x16, STMT_EXECUTE: 0x17,
  STMT_SEND_LONG_DATA: 0x18, STMT_CLOSE: 0x19, STMT_RESET: 0x1a, SET_OPTION: 0x1b, RESET_CONNECTION: 0x1f,
} as const;
const MAX_PREPARED = 256;

const STATUS_AUTOCOMMIT = 0x0002;
const UTF8MB4_GENERAL_CI = 45;
const BINARY = 63;
const MAX_PAYLOAD = 0xffffff;
const MAX_STATEMENT_BYTES = 1024 * 1024;
const PLUGIN = 'caching_sha2_password';

/** The errors a client is sent: MySQL's own numbers and states, so drivers react as they would to MySQL. */
export const MYSQL_ERRORS = {
  accessDenied: { code: 1045, state: '28000' },
  unknownDatabase: { code: 1049, state: '42000' },
  syntax: { code: 1064, state: '42000' },
  emptyQuery: { code: 1065, state: '42000' },
  tooManyConnections: { code: 1040, state: '08004' },
  noSuchTable: { code: 1146, state: '42S02' },
  notAllowed: { code: 1227, state: '42000' },
  notSupported: { code: 1235, state: '42000' },
  interrupted: { code: 1317, state: '70100' },
  timeout: { code: 3024, state: 'HY000' },
  secureTransport: { code: 3159, state: 'HY000' },
  unknownCommand: { code: 1047, state: '08S01' },
  failed: { code: 1105, state: 'HY000' },
} as const;

export function mysqlError(kind: keyof typeof MYSQL_ERRORS, message: string): MysqlReply {
  return { kind: 'error', ...MYSQL_ERRORS[kind], message };
}

/** MySQL's column type codes, by the names Silo's engine adapter gives a result's columns. */
const TYPE_CODES = new Map<string, number>([
  ['DECIMAL', 0], ['TINY', 1], ['SHORT', 2], ['LONG', 3], ['FLOAT', 4], ['DOUBLE', 5], ['NULL', 6], ['TIMESTAMP', 7], ['LONGLONG', 8],
  ['INT24', 9], ['DATE', 10], ['TIME', 11], ['DATETIME', 12], ['YEAR', 13], ['NEWDATE', 14], ['VARCHAR', 15], ['BIT', 16], ['JSON', 245],
  ['NEWDECIMAL', 246], ['ENUM', 247], ['SET', 248], ['TINY_BLOB', 249], ['MEDIUM_BLOB', 250], ['LONG_BLOB', 251], ['BLOB', 252],
  ['VAR_STRING', 253], ['STRING', 254], ['GEOMETRY', 255],
]);
const NUMERIC = new Set(['DECIMAL', 'NEWDECIMAL', 'TINY', 'SHORT', 'LONG', 'FLOAT', 'DOUBLE', 'LONGLONG', 'INT24', 'YEAR', 'BIT']);

// ----------------------------------------------------------------------------- writing packets

/** A length-encoded integer. */
function lenencInt(n: number): Buffer {
  if (n < 251) return Buffer.from([n]);
  if (n < 0x10000) return Buffer.from([0xfc, n & 0xff, (n >> 8) & 0xff]);
  if (n < 0x1000000) return Buffer.from([0xfd, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff]);
  const b = Buffer.alloc(9);
  b[0] = 0xfe;
  b.writeBigUInt64LE(BigInt(n), 1);
  return b;
}

const lenencString = (s: string | Buffer): Buffer => {
  const bytes = typeof s === 'string' ? Buffer.from(s, 'utf8') : s;
  return Buffer.concat([lenencInt(bytes.length), bytes]);
};

const u16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

function okPayload(affectedRows: number, info: string, header = 0x00): Buffer {
  return Buffer.concat([Buffer.from([header]), lenencInt(affectedRows), lenencInt(0), u16(STATUS_AUTOCOMMIT), u16(0), Buffer.from(info, 'utf8')]);
}

function errPayload(code: number, state: string, message: string): Buffer {
  return Buffer.concat([Buffer.from([0xff]), u16(code), Buffer.from(`#${state.padEnd(5, '0').slice(0, 5)}`, 'ascii'), Buffer.from(message.slice(0, 1000), 'utf8')]);
}

const eofPayload = (): Buffer => Buffer.concat([Buffer.from([0xfe]), u16(0), u16(STATUS_AUTOCOMMIT)]);

function columnPayload(name: string, type: string): Buffer {
  const code = TYPE_CODES.get(type) ?? TYPE_CODES.get('VAR_STRING')!;
  const numeric = NUMERIC.has(type);
  return Buffer.concat([
    lenencString('def'), lenencString(''), lenencString(''), lenencString(''), lenencString(name), lenencString(name),
    lenencInt(0x0c), u16(numeric ? BINARY : UTF8MB4_GENERAL_CI), u32(numeric ? 65 : 1_048_576), Buffer.from([code]),
    u16(numeric ? 0x80 : 0), Buffer.from([type === 'FLOAT' || type === 'DOUBLE' || type === 'DECIMAL' || type === 'NEWDECIMAL' ? 0x1f : 0]), u16(0),
  ]);
}

function rowPayload(row: readonly (string | null)[]): Buffer {
  return Buffer.concat(row.map((v) => (v === null ? Buffer.from([0xfb]) : lenencString(v))));
}

// ----------------------------------------------------------------------------- the binary protocol (ENG-716)

const INTEGER_TYPES = new Set(['TINY', 'SHORT', 'LONG', 'INT24', 'LONGLONG', 'YEAR']);
const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_TEXT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/;
const MIN_I64 = -(2n ** 63n);
const MAX_I64 = 2n ** 63n - 1n;

/**
 * The type a column is sent as in binary rows, from the engine's type and its values as text: integers as LONGLONG,
 * floating point as DOUBLE, dates and date-times as theirs, decimals as NEWDECIMAL (text, as MySQL sends them), and
 * anything else, or any column with a value that does not fit its type, as text.
 */
function binaryTypeOf(type: string, values: readonly (string | null)[]): string {
  const present = values.filter((v): v is string => v !== null);
  if (INTEGER_TYPES.has(type) && present.every((v) => /^-?\d{1,20}$/.test(v) && BigInt(v) >= MIN_I64 && BigInt(v) <= MAX_I64)) return 'LONGLONG';
  if ((type === 'FLOAT' || type === 'DOUBLE') && present.every((v) => Number.isFinite(Number(v)) && v.trim() !== '')) return 'DOUBLE';
  if (type === 'DATE' && present.every((v) => DATE_TEXT.test(v))) return 'DATE';
  if ((type === 'DATETIME' || type === 'TIMESTAMP') && present.every((v) => DATETIME_TEXT.test(v))) return 'DATETIME';
  if (type === 'DECIMAL' || type === 'NEWDECIMAL') return 'NEWDECIMAL';
  return 'VAR_STRING';
}

function binaryValue(type: string, v: string): Buffer {
  if (type === 'LONGLONG') { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; }
  if (type === 'DOUBLE') { const b = Buffer.alloc(8); b.writeDoubleLE(Number(v)); return b; }
  if (type === 'DATE') {
    const [, y, m, d] = DATE_TEXT.exec(v)!;
    return Buffer.concat([Buffer.from([4]), u16(Number(y)), Buffer.from([Number(m), Number(d)])]);
  }
  if (type === 'DATETIME') {
    const [, y, mo, d, h, mi, se, frac] = DATETIME_TEXT.exec(v)!;
    const parts = Buffer.concat([u16(Number(y)), Buffer.from([Number(mo), Number(d), Number(h), Number(mi), Number(se)])]);
    if (frac === undefined) return Buffer.concat([Buffer.from([7]), parts]);
    return Buffer.concat([Buffer.from([11]), parts, u32(Number(frac.padEnd(6, '0')))]);
  }
  return lenencString(v);
}

/** A row in the binary protocol: its header, the null map (offset 2) and each value in its column's type. */
function binaryRowPayload(row: readonly (string | null)[], types: readonly string[]): Buffer {
  const nulls = Buffer.alloc(Math.floor((row.length + 7 + 2) / 8));
  const values: Buffer[] = [];
  row.forEach((v, i) => {
    if (v === null) nulls[Math.floor((i + 2) / 8)]! |= 1 << ((i + 2) % 8);
    else values.push(binaryValue(types[i]!, v));
  });
  return Buffer.concat([Buffer.from([0x00]), nulls, ...values]);
}

const PARAM_TYPE = { DECIMAL: 0, TINY: 1, SHORT: 2, LONG: 3, FLOAT: 4, DOUBLE: 5, NULL: 6, TIMESTAMP: 7, LONGLONG: 8, INT24: 9, DATE: 10, TIME: 11,
  DATETIME: 12, YEAR: 13, NEWDECIMAL: 246, TINY_BLOB: 249, MEDIUM_BLOB: 250, LONG_BLOB: 251, BLOB: 252 } as const;
const BLOB_TYPES = new Set<number>([PARAM_TYPE.TINY_BLOB, PARAM_TYPE.MEDIUM_BLOB, PARAM_TYPE.LONG_BLOB, PARAM_TYPE.BLOB, 16 /* BIT */, 255 /* GEOMETRY */]);

/** A length-encoded integer read at an offset: its value and the offset after it. */
function readLenenc(b: Buffer, at: number): [number, number] {
  const first = b[at]!;
  if (first < 0xfb) return [first, at + 1];
  if (first === 0xfc) return [b.readUInt16LE(at + 1), at + 3];
  if (first === 0xfd) return [b.readUIntLE(at + 1, 3), at + 4];
  if (first === 0xfe) return [Number(b.readBigUInt64LE(at + 1)), at + 9];
  throw new RangeError('not a length');
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** One bound value, read in its type from the execute packet: the value and the offset after it. */
function readParam(b: Buffer, at: number, type: number, unsigned: boolean): [BoundValue, number] {
  switch (type) {
    case PARAM_TYPE.NULL: return [null, at];
    case PARAM_TYPE.TINY: return [unsigned ? b.readUInt8(at) : b.readInt8(at), at + 1];
    case PARAM_TYPE.SHORT: case PARAM_TYPE.YEAR: return [unsigned ? b.readUInt16LE(at) : b.readInt16LE(at), at + 2];
    case PARAM_TYPE.LONG: case PARAM_TYPE.INT24: return [unsigned ? b.readUInt32LE(at) : b.readInt32LE(at), at + 4];
    case PARAM_TYPE.LONGLONG: return [unsigned ? b.readBigUInt64LE(at) : b.readBigInt64LE(at), at + 8];
    case PARAM_TYPE.FLOAT: return [b.readFloatLE(at), at + 4];
    case PARAM_TYPE.DOUBLE: return [b.readDoubleLE(at), at + 8];
    case PARAM_TYPE.DATE: case PARAM_TYPE.DATETIME: case PARAM_TYPE.TIMESTAMP: {
      const length = b[at]!;
      const p = at + 1;
      if (length === 0) return ['0000-00-00 00:00:00', p];
      const date = `${String(b.readUInt16LE(p)).padStart(4, '0')}-${pad2(b[p + 2]!)}-${pad2(b[p + 3]!)}`;
      if (length === 4) return [date, p + 4];
      const time = `${pad2(b[p + 4]!)}:${pad2(b[p + 5]!)}:${pad2(b[p + 6]!)}`;
      return [length >= 11 ? `${date} ${time}.${String(b.readUInt32LE(p + 7)).padStart(6, '0')}` : `${date} ${time}`, p + length];
    }
    case PARAM_TYPE.TIME: {
      const length = b[at]!;
      const p = at + 1;
      if (length === 0) return ['00:00:00', p];
      const hours = b.readUInt32LE(p + 1) * 24 + b[p + 5]!;
      const text = `${b[p] === 1 ? '-' : ''}${pad2(hours)}:${pad2(b[p + 6]!)}:${pad2(b[p + 7]!)}${length >= 12 ? `.${String(b.readUInt32LE(p + 8)).padStart(6, '0')}` : ''}`;
      return [text, p + length];
    }
    default: {
      const [length, p] = readLenenc(b, at);
      const bytes = b.subarray(p, p + length);
      if (type === PARAM_TYPE.DECIMAL || type === PARAM_TYPE.NEWDECIMAL) return [{ decimal: bytes.toString('ascii') }, p + length];
      return [BLOB_TYPES.has(type) ? Buffer.from(bytes) : bytes.toString('utf8'), p + length];
    }
  }
}

interface Prepared { sql: string; params: number; types: { type: number; unsigned: boolean }[] | undefined; longData: Map<number, Buffer[]> }

// ----------------------------------------------------------------------------- reading packets

/** Gathers a stream's bytes into packets (a payload of 16 MB is continued in the next; refused here). */
class PacketReader {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly onPacket: (seq: number, payload: Buffer) => void;
  private readonly onTooLarge: () => void;
  constructor(onPacket: (seq: number, payload: Buffer) => void, onTooLarge: () => void) {
    this.onPacket = onPacket;
    this.onTooLarge = onTooLarge;
  }
  push(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUIntLE(0, 3);
      if (length === MAX_PAYLOAD) {
        this.onTooLarge();
        return;
      }
      if (this.buffer.length < 4 + length) return;
      const seq = this.buffer[3]!;
      const payload = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      this.onPacket(seq, payload);
    }
  }
  /** What has arrived past the last whole packet. */
  rest(): Buffer {
    const r = this.buffer;
    this.buffer = Buffer.alloc(0);
    return r;
  }
}

class Cursor {
  private at = 0;
  private readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }
  get left(): number { return this.b.length - this.at; }
  u8(): number { if (this.left < 1) throw new Error('short packet'); return this.b[this.at++]!; }
  u32(): number { if (this.left < 4) throw new Error('short packet'); const v = this.b.readUInt32LE(this.at); this.at += 4; return v; }
  skip(n: number): void { if (this.left < n) throw new Error('short packet'); this.at += n; }
  bytes(n: number): Buffer { if (this.left < n) throw new Error('short packet'); const v = this.b.subarray(this.at, this.at + n); this.at += n; return v; }
  nulString(): string {
    const end = this.b.indexOf(0, this.at);
    if (end === -1) { const v = this.b.subarray(this.at).toString('utf8'); this.at = this.b.length; return v; }
    const v = this.b.subarray(this.at, end).toString('utf8');
    this.at = end + 1;
    return v;
  }
  lenencInt(): number {
    const first = this.u8();
    if (first < 0xfb) return first;
    if (first === 0xfc) { const v = this.b.readUInt16LE(this.at); this.at += 2; return v; }
    if (first === 0xfd) { const v = this.b.readUIntLE(this.at, 3); this.at += 3; return v; }
    if (first === 0xfe) { const v = Number(this.b.readBigUInt64LE(this.at)); this.at += 8; return v; }
    throw new Error('bad length');
  }
  rest(): Buffer { const v = this.b.subarray(this.at); this.at = this.b.length; return v; }
}

interface HandshakeResponse { capabilities: number; username: string; authResponse: Buffer; database: string | null; plugin: string }

function readHandshakeResponse(payload: Buffer): HandshakeResponse {
  const c = new Cursor(payload);
  const capabilities = c.u32();
  if ((capabilities & CLIENT.PROTOCOL_41) === 0) throw new Error('protocol 4.1 required');
  c.skip(4 + 1 + 23);
  const username = c.nulString();
  let authResponse: Buffer;
  if (capabilities & CLIENT.PLUGIN_AUTH_LENENC_CLIENT_DATA) authResponse = c.bytes(c.lenencInt());
  else if (capabilities & CLIENT.SECURE_CONNECTION) authResponse = c.bytes(c.u8());
  else authResponse = Buffer.from(c.nulString(), 'utf8');
  const database = (capabilities & CLIENT.CONNECT_WITH_DB) && c.left > 0 ? c.nulString() : '';
  // A client naming none starts with the protocol's oldest method; either way it is not this one, and is switched.
  const plugin = (capabilities & CLIENT.PLUGIN_AUTH) && c.left > 0 ? c.nulString() : '';
  return { capabilities, username, authResponse, database: database === '' ? null : database, plugin };
}

// ----------------------------------------------------------------------------- answered here

/** Comments and the closing semicolon taken off, for recognising what drivers send. */
function bare(sql: string): string {
  return sql.replace(/^(?:\s|\/\*[\s\S]*?\*\/|(?:--|#)[^\n]*\n)+/, '').replace(/[\s;]+$/, '');
}

const SELECT_ITEM = /^(?:@@(?:(?:session|global|local)\.)?([a-z_][a-z0-9_]*)|(database|schema|version|user|current_user|session_user|system_user|connection_id|last_insert_id)\(\s*\)|current_user|(-?\d+(?:\.\d+)?)|'((?:[^'\\]|\\.)*)')(?:\s+(?:as\s+)?(`[^`]+`|[a-z_][a-z0-9_]*|'[^']*'))?$/i;

/** Splits a select list at its top-level commas; undefined if it holds a bracket or quote it cannot follow. */
function selectItems(list: string): string[] | undefined {
  const items: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i]!;
    if (quote !== null) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) { items.push(list.slice(start, i).trim()); start = i + 1; }
  }
  if (quote !== null || depth !== 0) return undefined;
  items.push(list.slice(start).trim());
  return items;
}

interface Local { database: string | null; username: string; connectionId: number }

/** A connection-setup query answered here, or undefined to run it. */
function answerLocally(sql: string, local: Local, options: MysqlServerOptions): MysqlReply | { use: string } | undefined {
  const s = bare(sql);
  const vars: Record<string, string> = { ...options.variables, version: options.serverVersion };
  const variable = (name: string): string | null => vars[name.toLowerCase()] ?? null;
  if (/^set\b/i.test(s)) {
    if (/^set\s+(?:(?:@@(?:session|local)\.|@@|session\s+|local\s+))?autocommit\s*(?:=|:=)\s*(?:0|off|false)\b/i.test(s)) {
      return mysqlError('notSupported', 'Transactions are not available: each statement is committed as it runs. Leave autocommit on.');
    }
    return { kind: 'ok' };
  }
  if (/^(?:begin(?:\s+work)?|start\s+transaction\b.*|xa\b.*)$/i.test(s)) {
    return mysqlError('notSupported', 'Transactions are not available: each statement is committed as it runs.');
  }
  if (/^(?:commit|rollback)(?:\s+work)?$/i.test(s)) return { kind: 'ok' };
  const use = /^use\s+(`[^`]+`|[A-Za-z0-9_$]+)$/i.exec(s);
  if (use !== null) return { use: use[1]!.replace(/^`|`$/g, '') };
  if (/^show\s+(?:warnings|errors)(?:\s+limit\s+\d+(?:\s*,\s*\d+)?)?$/i.test(s)) {
    return { kind: 'rows', columns: [{ name: 'Level', type: 'VAR_STRING' }, { name: 'Code', type: 'LONG' }, { name: 'Message', type: 'VAR_STRING' }], rows: [] };
  }
  const show = /^show\s+(?:(?:session|global|local)\s+)?variables(?:\s+like\s+'([^']*)'|\s+where\s+([\s\S]+))?$/i.exec(s);
  if (show !== null) {
    let names = Object.keys(vars).sort();
    if (show[1] !== undefined) {
      const like = new RegExp(`^${show[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 'i');
      names = names.filter((n) => like.test(n));
    } else if (show[2] !== undefined) {
      const asked = [...show[2].matchAll(/'([^']+)'/g)].map((m) => m[1]!.toLowerCase());
      names = names.filter((n) => asked.includes(n));
    }
    return {
      kind: 'rows', columns: [{ name: 'Variable_name', type: 'VAR_STRING' }, { name: 'Value', type: 'VAR_STRING' }],
      rows: names.map((n) => [n, vars[n] ?? '']),
    };
  }
  const select = /^select\s+([\s\S]+?)(?:\s+limit\s+\d+)?$/i.exec(s);
  if (select === null || /\bfrom\b/i.test(select[1]!)) return undefined;
  const items = selectItems(select[1]!);
  if (items === undefined) return undefined;
  const columns: { name: string; type: string }[] = [];
  const row: (string | null)[] = [];
  for (const item of items) {
    const m = SELECT_ITEM.exec(item);
    if (m === null) return undefined;
    const alias = m[5]?.replace(/^[`']|[`']$/g, '');
    const text = item.replace(/\s+(?:as\s+)?(?:`[^`]+`|[a-z_][a-z0-9_]*|'[^']*')$/i, '');
    let value: string | null;
    let type = 'VAR_STRING';
    if (m[1] !== undefined) value = variable(m[1]);
    else if (m[3] !== undefined) { value = m[3]; type = m[3].includes('.') ? 'NEWDECIMAL' : 'LONGLONG'; }
    else if (m[4] !== undefined) value = m[4].replace(/\\(.)/g, '$1');
    else {
      const fn = (m[2] ?? 'current_user').toLowerCase();
      if (fn === 'database' || fn === 'schema') value = local.database;
      else if (fn === 'version') value = options.serverVersion;
      else if (fn === 'connection_id') { value = String(local.connectionId); type = 'LONGLONG'; }
      else if (fn === 'last_insert_id') { value = '0'; type = 'LONGLONG'; }
      else value = `${local.username}@%`;
    }
    columns.push({ name: alias ?? text, type });
    row.push(value);
  }
  return { kind: 'rows', columns, rows: [row] };
}

// ----------------------------------------------------------------------------- a connection

let nextConnectionId = 1;

class Connection<S> {
  private seq = 0;
  private capabilities = 0;
  private session: S | undefined;
  private username = '';
  private database: string | null = null;
  private busy = false;
  private closed = false;
  /** Prepared statements on the server (ENG-716), by their id. */
  private readonly prepared = new Map<number, Prepared>();
  private nextStatementId = 1;
  private readonly abort = new AbortController();
  /** The client's own socket: every timer is kept on it, since it carries the TLS bytes too. */
  private readonly raw: net.Socket;
  private socket: net.Socket | tls.TLSSocket;
  private reader: PacketReader;
  private stage: 'ssl' | 'response' | 'auth' | 'command' = 'ssl';
  private pending: HandshakeResponse | undefined;
  // Twenty bytes, none of them zero (the second part is sent ending in one).
  private readonly scramble: Buffer = Buffer.from(randomBytes(20).map((b) => (b & 0x7f) || 1));
  readonly id = nextConnectionId++;

  private readonly options: MysqlServerOptions;
  private readonly handler: MysqlHandler<S>;
  private readonly onEnd: () => void;

  constructor(raw: net.Socket, options: MysqlServerOptions, handler: MysqlHandler<S>, onEnd: () => void) {
    this.options = options;
    this.handler = handler;
    this.onEnd = onEnd;
    this.raw = raw;
    this.socket = raw;
    this.reader = new PacketReader((seq, payload) => this.packet(seq, payload), () => this.end());
    raw.setNoDelay(true);
    raw.setTimeout((options.signInSeconds ?? 10) * 1000);
    raw.on('timeout', () => this.end());
    raw.on('data', this.onRawData);
    raw.on('error', () => this.end());
    raw.on('close', () => this.end());
    this.send(this.handshake());
  }

  private readonly onRawData = (chunk: Buffer) => this.reader.push(chunk);

  private handshake(): Buffer {
    return Buffer.concat([
      Buffer.from([10]), Buffer.from(`${this.options.serverVersion}\0`, 'utf8'), u32(this.id),
      this.scramble.subarray(0, 8), Buffer.from([0]), u16(SERVER_CAPABILITIES & 0xffff), Buffer.from([UTF8MB4_GENERAL_CI]),
      u16(STATUS_AUTOCOMMIT), u16((SERVER_CAPABILITIES >>> 16) & 0xffff), Buffer.from([21]), Buffer.alloc(10),
      this.scramble.subarray(8, 20), Buffer.from([0]), Buffer.from(`${PLUGIN}\0`, 'ascii'),
    ]);
  }

  private send(payload: Buffer, seq?: number): void {
    if (this.closed) return;
    let s = seq ?? this.seq;
    let at = 0;
    do {
      const piece = payload.subarray(at, at + MAX_PAYLOAD);
      const header = Buffer.alloc(4);
      header.writeUIntLE(piece.length, 0, 3);
      header[3] = s & 0xff;
      this.socket.write(Buffer.concat([header, piece]));
      s += 1;
      at += piece.length;
      // A payload of exactly 16 MB is followed by an empty one.
      if (piece.length === MAX_PAYLOAD && at === payload.length) {
        const empty = Buffer.alloc(4);
        empty[3] = s & 0xff;
        this.socket.write(empty);
        s += 1;
      }
    } while (at < payload.length);
    this.seq = s;
  }

  private refuse(kind: keyof typeof MYSQL_ERRORS, message: string): void {
    const e = MYSQL_ERRORS[kind];
    this.send(errPayload(e.code, e.state, message));
    this.end();
  }

  private packet(seq: number, payload: Buffer): void {
    this.seq = (seq + 1) & 0xff;
    try {
      if (this.stage === 'ssl') return this.onFirstResponse(payload);
      if (this.stage === 'response') return this.onHandshakeResponse(payload);
      if (this.stage === 'auth') return void this.onPassword(payload);
      return void this.onCommand(payload);
    } catch {
      this.refuse('failed', 'The connection could not be read as the MySQL protocol.');
    }
  }

  /** The client's first answer: a request for TLS (32 bytes), or a sign-in without it, which is refused. */
  private onFirstResponse(payload: Buffer): void {
    const capabilities = payload.length >= 4 ? payload.readUInt32LE(0) : 0;
    if (payload.length !== 32 || (capabilities & CLIENT.SSL) === 0) {
      this.refuse('secureTransport', 'Connections to the Data Silo must use TLS: turn on SSL (useSSL=true, sslMode=REQUIRED or --ssl-mode=REQUIRED).');
      return;
    }
    const raw = this.raw;
    raw.removeListener('data', this.onRawData);
    // The client starts TLS straight after asking for it, so the start of its hello may have come with the request: the
    // TLS layer reads through a stream that gives it those bytes first, then the socket's.
    const early = this.reader.rest();
    const carrier = new Duplex({
      read() { raw.resume(); },
      write(chunk: Buffer, _encoding, done) { raw.write(chunk, (error) => done(error ?? null)); },
      final(done) { raw.end(); done(); },
    });
    if (early.length > 0) carrier.push(early);
    raw.on('data', (chunk: Buffer) => { if (!carrier.push(chunk)) raw.pause(); });
    raw.on('end', () => carrier.push(null));
    const secure = new tls.TLSSocket(carrier, {
      isServer: true,
      secureContext: tls.createSecureContext({ cert: this.options.tls.cert, key: this.options.tls.key, minVersion: 'TLSv1.2' }),
    });
    this.socket = secure;
    this.stage = 'response';
    secure.on('data', (chunk: Buffer) => this.reader.push(chunk));
    secure.on('error', () => this.end());
    secure.on('close', () => this.end());
  }

  private onHandshakeResponse(payload: Buffer): void {
    const response = readHandshakeResponse(payload);
    this.capabilities = response.capabilities & SERVER_CAPABILITIES;
    this.pending = response;
    this.username = response.username;
    this.stage = 'auth';
    if (response.plugin === PLUGIN) {
      // Full authentication: over TLS the client sends the password itself.
      this.send(Buffer.from([0x01, 0x04]));
      return;
    }
    // Another method: switched to caching_sha2_password, whose answer is then asked for in full.
    this.send(Buffer.concat([Buffer.from([0xfe]), Buffer.from(`${PLUGIN}\0`, 'ascii'), this.scramble, Buffer.from([0])]));
    this.switched = true;
  }

  private switched = false;

  private async onPassword(payload: Buffer): Promise<void> {
    if (this.switched) {
      // The answer to the switch is a scramble; the password itself is asked for next.
      this.switched = false;
      this.send(Buffer.from([0x01, 0x04]));
      return;
    }
    await this.signIn(payload);
  }

  private async signIn(raw: Buffer): Promise<void> {
    this.stage = 'command';
    const end = raw.indexOf(0);
    const password = (end === -1 ? raw : raw.subarray(0, end)).toString('utf8');
    const response = this.pending!;
    this.pending = undefined;
    if (password === '' || response.username === '') {
      this.refuse('accessDenied', 'Sign in with the user name and password made for your tool on the Data Silo page.');
      return;
    }
    let outcome: Awaited<ReturnType<MysqlHandler<S>['signIn']>>;
    try {
      outcome = await this.handler.signIn({ username: response.username, password, database: response.database, remoteAddress: this.raw.remoteAddress ?? '' });
    } catch (error) {
      this.handler.failed(error);
      this.refuse('failed', 'Signing in failed. Try again shortly.');
      return;
    }
    if (!outcome.ok) {
      this.refuse('accessDenied', outcome.message);
      return;
    }
    this.session = outcome.session;
    if (response.database !== null) {
      const used = await this.use(response.database);
      if (used.kind === 'error') {
        this.send(errPayload(used.code, used.state, used.message));
        this.end();
        return;
      }
    }
    this.raw.setTimeout((this.options.idleSeconds ?? 3_600) * 1000);
    this.send(okPayload(0, ''));
  }

  private async use(database: string): Promise<MysqlReply> {
    let reply: MysqlReply;
    try {
      reply = await this.handler.useDatabase(this.session!, database);
    } catch (error) {
      this.handler.failed(error);
      reply = mysqlError('failed', 'The database could not be chosen.');
    }
    if (reply.kind !== 'error') this.database = database;
    return reply;
  }

  private async onCommand(payload: Buffer): Promise<void> {
    if (this.session === undefined) return;
    if (this.busy) {
      this.refuse('failed', 'One statement at a time.');
      return;
    }
    const command = payload[0];
    const body = payload.subarray(1);
    if (command === COM.QUIT) return this.end();
    if (command === COM.PING || command === COM.RESET_CONNECTION) return this.reply({ kind: 'ok' });
    if (command === COM.SET_OPTION) return this.send(eofPayload());
    if (command === COM.STATISTICS) return this.send(Buffer.from('Uptime: 0', 'ascii'));
    if (command === COM.FIELD_LIST) return this.send((this.capabilities & CLIENT.DEPRECATE_EOF) ? okPayload(0, '', 0xfe) : eofPayload());
    if (command === COM.STMT_PREPARE) return this.prepare(body);
    if (command === COM.STMT_EXECUTE) return this.execute(body);
    if (command === COM.STMT_SEND_LONG_DATA) {
      // No reply: the value's next piece, kept for the parameter until the statement runs.
      const statement = body.length >= 6 ? this.prepared.get(body.readUInt32LE(0)) : undefined;
      if (statement !== undefined) {
        const param = body.readUInt16LE(4);
        const pieces = statement.longData.get(param) ?? [];
        const held = pieces.reduce((n, piece) => n + piece.length, 0);
        if (held + body.length - 6 <= MAX_STATEMENT_BYTES) statement.longData.set(param, [...pieces, Buffer.from(body.subarray(6))]);
      }
      return;
    }
    if (command === COM.STMT_CLOSE) {
      // No reply.
      if (body.length >= 4) this.prepared.delete(body.readUInt32LE(0));
      return;
    }
    if (command === COM.STMT_RESET) {
      const statement = body.length >= 4 ? this.prepared.get(body.readUInt32LE(0)) : undefined;
      if (statement === undefined) return this.reply(mysqlError('unknownCommand', 'That prepared statement is not known on this connection.'));
      statement.longData.clear();
      return this.reply({ kind: 'ok' });
    }
    if (command === COM.INIT_DB) {
      this.busy = true;
      try {
        return this.reply(await this.use(body.toString('utf8')));
      } finally {
        this.busy = false;
      }
    }
    if (command !== COM.QUERY) return this.reply(mysqlError('unknownCommand', 'That command is not available.'));
    if (body.length > MAX_STATEMENT_BYTES) return this.reply(mysqlError('notSupported', 'A statement may be at most 1 MB.'));
    const sql = body.toString('utf8');
    if (bare(sql) === '') return this.reply(mysqlError('emptyQuery', 'Query was empty.'));
    this.busy = true;
    // A long statement is not idleness.
    this.raw.setTimeout(0);
    try {
      const local = answerLocally(sql, { database: this.database, username: this.username, connectionId: this.id }, this.options);
      if (local !== undefined && 'use' in local) return this.reply(await this.use(local.use));
      if (local !== undefined) return this.reply(local);
      let reply: MysqlReply;
      try {
        reply = await this.handler.statement(this.session, sql, this.abort.signal);
      } catch (error) {
        this.handler.failed(error);
        reply = mysqlError('failed', 'The Data Silo could not run the statement.');
      }
      this.reply(reply);
    } finally {
      this.busy = false;
      if (!this.closed) this.raw.setTimeout((this.options.idleSeconds ?? 3_600) * 1000);
    }
  }

  /** COM_STMT_PREPARE: the statement kept, its placeholders counted; its columns are said when it runs. */
  private prepare(body: Buffer): void {
    if (this.handler.execute === undefined) {
      return this.reply(mysqlError('notSupported', 'Prepared statements on the server are not available: let the driver prepare them itself (useServerPrepStmts=false, the usual setting).'));
    }
    if (body.length > MAX_STATEMENT_BYTES) return this.reply(mysqlError('notSupported', 'A statement may be at most 1 MB.'));
    const sql = body.toString('utf8');
    if (bare(sql) === '') return this.reply(mysqlError('emptyQuery', 'Query was empty.'));
    if (this.prepared.size >= MAX_PREPARED) {
      return this.reply(mysqlError('notSupported', `At most ${MAX_PREPARED} prepared statements are kept on a connection: close some first.`));
    }
    const params = placeholderOffsets(sql).length;
    if (params > 0xffff) return this.reply(mysqlError('syntax', 'Too many placeholders in one statement.'));
    const id = this.nextStatementId++;
    this.prepared.set(id, { sql, params, types: undefined, longData: new Map() });
    this.send(Buffer.concat([Buffer.from([0x00]), u32(id), u16(0), u16(params), Buffer.from([0x00]), u16(0)]));
    if (params > 0) {
      for (let i = 0; i < params; i++) this.send(columnPayload('?', 'VAR_STRING'));
      if ((this.capabilities & CLIENT.DEPRECATE_EOF) === 0) this.send(eofPayload());
    }
  }

  /** COM_STMT_EXECUTE: the values bound read in their types, the statement run with them by the handler, rows sent in binary. */
  private async execute(body: Buffer): Promise<void> {
    const statement = body.length >= 9 ? this.prepared.get(body.readUInt32LE(0)) : undefined;
    if (statement === undefined) return this.reply(mysqlError('unknownCommand', 'That prepared statement is not known on this connection.'));
    let values: BoundValue[];
    try {
      values = this.boundValues(statement, body);
    } catch {
      return this.reply(mysqlError('syntax', 'The values bound to the statement could not be read.'));
    } finally {
      statement.longData.clear();
    }
    this.busy = true;
    this.raw.setTimeout(0);
    try {
      let reply: MysqlReply;
      try {
        reply = await this.handler.execute!(this.session!, statement.sql, values, this.abort.signal);
      } catch (error) {
        this.handler.failed(error);
        reply = mysqlError('failed', 'The Data Silo could not run the statement.');
      }
      if (reply.kind !== 'rows') return this.reply(reply);
      const deprecateEof = (this.capabilities & CLIENT.DEPRECATE_EOF) !== 0;
      const types = reply.columns.map((c, i) => binaryTypeOf(c.type, reply.rows.map((r) => r[i] ?? null)));
      this.send(lenencInt(reply.columns.length));
      reply.columns.forEach((c, i) => this.send(columnPayload(c.name, types[i]!)));
      if (!deprecateEof) this.send(eofPayload());
      for (const row of reply.rows) this.send(binaryRowPayload(row, types));
      this.send(deprecateEof ? okPayload(0, '', 0xfe) : eofPayload());
    } finally {
      this.busy = false;
      if (!this.closed) this.raw.setTimeout((this.options.idleSeconds ?? 3_600) * 1000);
    }
  }

  /** The values an execute packet binds, in placeholder order; types as last sent where the client does not send them again. */
  private boundValues(statement: Prepared, body: Buffer): BoundValue[] {
    if (statement.params === 0) return [];
    let at = 9;
    const nullMap = body.subarray(at, at + Math.floor((statement.params + 7) / 8));
    at += nullMap.length;
    const newTypes = body[at++] === 1;
    if (newTypes) {
      statement.types = [];
      for (let i = 0; i < statement.params; i++) {
        statement.types.push({ type: body[at]!, unsigned: (body[at + 1]! & 0x80) !== 0 });
        at += 2;
      }
    }
    if (statement.types === undefined) throw new RangeError('no types bound');
    const values: BoundValue[] = [];
    for (let i = 0; i < statement.params; i++) {
      if ((nullMap[Math.floor(i / 8)]! & (1 << (i % 8))) !== 0) { values.push(null); continue; }
      const long = statement.longData.get(i);
      if (long !== undefined) {
        const bytes = Buffer.concat(long);
        values.push(BLOB_TYPES.has(statement.types[i]!.type) ? bytes : bytes.toString('utf8'));
        continue;
      }
      const [value, next] = readParam(body, at, statement.types[i]!.type, statement.types[i]!.unsigned);
      if (next > body.length) throw new RangeError('past the packet');
      values.push(value);
      at = next;
    }
    return values;
  }

  private reply(reply: MysqlReply): void {
    if (reply.kind === 'error') return this.send(errPayload(reply.code, reply.state, reply.message));
    if (reply.kind === 'ok') return this.send(okPayload(reply.affectedRows ?? 0, reply.info ?? ''));
    const deprecateEof = (this.capabilities & CLIENT.DEPRECATE_EOF) !== 0;
    this.send(lenencInt(reply.columns.length));
    for (const c of reply.columns) this.send(columnPayload(c.name, c.type));
    if (!deprecateEof) this.send(eofPayload());
    for (const row of reply.rows) this.send(rowPayload(row));
    this.send(deprecateEof ? okPayload(0, '', 0xfe) : eofPayload());
  }

  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    this.socket.end();
    // Whatever is still owed is written, then the socket closes.
    setTimeout(() => this.raw.destroy(), 1_000).unref();
    if (this.session !== undefined) this.handler.closed(this.session);
    this.onEnd();
  }
}

// ----------------------------------------------------------------------------- the server

export async function startMysqlServer<S>(options: MysqlServerOptions, handler: MysqlHandler<S>): Promise<MysqlServer> {
  const open = new Set<Connection<S>>();
  const server = net.createServer((socket) => {
    if (open.size >= options.maxConnections) {
      // Refused at once, in the protocol's words: the handshake's place takes an error.
      const e = MYSQL_ERRORS.tooManyConnections;
      const payload = errPayload(e.code, e.state, 'The Data Silo has too many connections. Try again shortly.');
      const header = Buffer.alloc(4);
      header.writeUIntLE(payload.length, 0, 3);
      socket.end(Buffer.concat([header, payload]));
      return;
    }
    const connection: Connection<S> = new Connection(socket, options, handler, () => open.delete(connection));
    open.add(connection);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : options.port,
    connections: () => open.size,
    async close() {
      for (const c of [...open]) c.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
