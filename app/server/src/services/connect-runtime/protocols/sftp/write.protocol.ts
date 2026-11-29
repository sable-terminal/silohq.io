// The files engine's writes (D350): a plan's created records dropped as one file in the source's
// directory, in the source's format, so the system that reads that folder takes them as it takes
// any file; and that file withdrawn again, by an undo, while it still holds exactly what was
// written. For SFTP and a file share alike, through the channel their files are read through.
//
// - EDI (D352): an X12 or EDIFACT interchange holding a transaction for each record, its segments
//   from writes.edi.segments and its envelope Silo's (utils/edi.util.ts).
// - The file: CSV with a header of the fields' paths in the order the manifest declares them
//   (RFC 4180 quoting, the source's delimiter, CRLF line ends, null an empty cell), or JSON Lines,
//   one object a record with each field at its path. Its name from writes.file.name, whose {date}
//   and {time} are the plan's moment (UTC) and {key} is the write's own, the same on a retry, so a
//   retried write finds its own file and is not written twice.
// - Created whole and never over another file; then read back by the writer, whose SHA-256 must
//   match what was written, or the write is not applied. Its records are not looked up afterwards:
//   the system that takes the file may already have.
// - A delete (an undo) names the file dropped and its SHA-256: removed only while it still holds
//   exactly those bytes; gone (taken) or changed is a conflict, and nothing is removed.

import { createHash } from 'node:crypto';
import type { WriteResult } from '../../../../contracts/connect-runtime/write.contract.ts';
import type { FileShareSource, ManifestObject, SftpSource } from '../../../../contracts/connect/manifest.contract.ts';
import { SFTP_MAX_WRITE_BYTES } from '../../../../contracts/credential/connectionCredential.contract.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { EdiError, writeEdi } from '../../../../utils/edi.util.ts';
import { compileExpression } from '../../../expression-evaluator/evaluator.service.ts';
import { SourceError, type ReadContext } from '../../engine.service.ts';

export interface FileWrite {
  key: string;
  operation: string;
  identifier?: string | undefined;
  values: Record<string, unknown>;
  /** A delete: the file it withdraws, as the drop's receipt recorded it. */
  prior?: Record<string, unknown> | null | undefined;
}

const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** A cell as RFC 4180 writes it: quoted where it holds the delimiter, a quote or a line end. */
function cell(value: unknown, delimiter: string): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** A value placed at a dot path in a record. */
function setPath(record: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let at = record;
  for (const part of parts.slice(0, -1)) {
    if (typeof at[part] !== 'object' || at[part] === null) at[part] = {};
    at = at[part] as Record<string, unknown>;
  }
  at[parts.at(-1)!] = value;
}

/** The file's bytes: the records in the source's format. */
export function fileContent(object: ManifestObject, records: readonly Record<string, unknown>[]): Buffer {
  const source = object.source as SftpSource | FileShareSource;
  if (source.format === 'csv') {
    const header = object.fields.map((f) => cell(f.path ?? f.name, source.delimiter)).join(source.delimiter);
    const lines = records.map((r) => object.fields.map((f) => cell(r[f.name] ?? null, source.delimiter)).join(source.delimiter));
    return Buffer.from(`${[header, ...lines].join('\r\n')}\r\n`, 'utf8');
  }
  return Buffer.from(records.map((r) => {
    const out: Record<string, unknown> = {};
    for (const f of object.fields) if (f.name in r) setPath(out, f.path ?? f.name, r[f.name] ?? null);
    return JSON.stringify(out);
  }).join('\n') + '\n', 'utf8');
}

/** The file's name: the template with the plan's moment and the write's own key. */
export function fileName(template: string, at: Date, keys: readonly string[]): string {
  const iso = at.toISOString();
  const key = sha256Hex(Buffer.from([...keys].sort().join('\n'))).slice(0, 12);
  return template.replaceAll('{date}', iso.slice(0, 10).replaceAll('-', '')).replaceAll('{time}', iso.slice(11, 19).replaceAll(':', '')).replaceAll('{key}', key);
}

const failed = (op: FileWrite, meaning: NonNullable<WriteResult['error']>['meaning'], code: string, identifier: string | null): WriteResult =>
  ({ key: op.key, outcome: 'failed', identifier, error: { meaning, code } });

/** What a plan sends (D350): a file written whole, or one withdrawn while it holds the bytes of its SHA-256. */
export interface FileStatement {
  id: string;
  kind: 'write' | 'remove';
  directory: string;
  name: string;
  contentBase64?: string;
  sha256: string;
}

/** How a statement turned out: as the server reported it, or why not. */
export type FileAnswer =
  | { kind: 'write'; size: number; sha256: string; existed?: boolean }
  | { kind: 'remove'; outcome: 'removed' | 'gone' | 'changed' }
  | { kind: 'error'; meaning: NonNullable<WriteResult['error']>['meaning']; code: string };

export interface FilePlan {
  statements: FileStatement[];
  /** The operations each statement carries, by its id. */
  carried: Map<string, FileWrite[]>;
  /** Operations refused before anything is sent. */
  refused: Map<string, WriteResult>;
}

/**
 * D352: an EDI file's bytes: each record's segments from the manifest's expression, wrapped in the
 * interchange's envelope with control numbers from the write's keys.
 */
async function ediContent(object: ManifestObject, records: readonly Record<string, unknown>[], keys: readonly string[], at: Date): Promise<Buffer> {
  const source = object.source as SftpSource | FileShareSource;
  const spec = object.writes?.edi;
  if (spec === undefined || (source.format !== 'x12' && source.format !== 'edifact')) {
    throw new AppError('validation', `the manifest names no interchange for ${object.name}`, { code: 'write.edi_undeclared' });
  }
  const expression = compileExpression('write.body', 'jsonata', spec.segments.jsonata);
  const transactions: unknown[][][] = [];
  for (const record of records) {
    const segments = await expression.evaluate({ input: record, identifier: null, params: {} }, at);
    if (!Array.isArray(segments) || !segments.every((seg) => Array.isArray(seg))) {
      throw new AppError('validation', 'the segments expression gives a list of segments, each [id, element, ...]', { code: 'write.edi_segments' });
    }
    transactions.push(segments as unknown[][]);
  }
  try {
    const text = writeEdi({
      standard: source.format, sender: spec.sender, receiver: spec.receiver, type: spec.type, version: spec.version, functional: spec.functional,
      syntax: spec.syntax, usage: spec.usage,
    }, transactions, [...keys].sort().join('\n'), at);
    return Buffer.from(text, 'latin1');
  } catch (error) {
    if (error instanceof EdiError) throw new AppError('validation', error.message, { code: error.code });
    throw error;
  }
}

/** The statements a plan sends, the same for the same plan (its moment and keys), as an agent's grant covers them. */
export async function filePlan(object: ManifestObject, idField: string, operations: readonly FileWrite[], at: Date): Promise<FilePlan> {
  const source = object.source as SftpSource | FileShareSource;
  const template = object.writes?.file?.name;
  if (template === undefined) throw new AppError('validation', `the manifest names no file for ${object.name} to drop`, { code: 'write.file_undeclared' });
  const plan: FilePlan = { statements: [], carried: new Map(), refused: new Map() };
  const identifierOf = (op: FileWrite): string | null => (op.values[idField] === undefined || op.values[idField] === null ? null : String(op.values[idField]));
  for (const op of operations) {
    if (op.operation !== 'create' && op.operation !== 'delete') plan.refused.set(op.key, failed(op, 'validation', 'write.file_not_editable', op.identifier ?? null));
  }
  const creates = operations.filter((op) => op.operation === 'create');
  if (creates.length > 0) {
    const edi = source.format === 'x12' || source.format === 'edifact';
    let content: Buffer;
    try {
      content = edi ? await ediContent(object, creates.map((op) => op.values), creates.map((op) => op.key), at) : fileContent(object, creates.map((op) => op.values));
    } catch (error) {
      if (!(error instanceof AppError) || error.category !== 'validation') throw error;
      for (const op of creates) plan.refused.set(op.key, failed(op, 'validation', error.code, identifierOf(op)));
      content = Buffer.alloc(0);
    }
    if (plan.refused.has(creates[0]!.key)) {
      // Refused before anything is sent.
    } else if (content.length > SFTP_MAX_WRITE_BYTES) {
      for (const op of creates) plan.refused.set(op.key, failed(op, 'bounds', 'write.file_too_large', identifierOf(op)));
    } else {
      plan.statements.push({
        id: 'w', kind: 'write', directory: source.directory, name: fileName(template, at, creates.map((op) => op.key)),
        contentBase64: content.toString('base64'), sha256: sha256Hex(content),
      });
      plan.carried.set('w', creates);
    }
  }
  // Withdrawals, one file at a time: every record of a file shares its outcome.
  const byFile = new Map<string, FileWrite[]>();
  for (const op of operations.filter((o) => o.operation === 'delete')) {
    const file = typeof op.prior?.['file'] === 'string' ? op.prior['file'] : '';
    const sha256 = op.prior?.['sha256'];
    if (file === '' || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
      plan.refused.set(op.key, failed(op, 'validation', 'write.file_unknown', op.identifier ?? null));
      continue;
    }
    byFile.set(`${file}\u0000${sha256}`, [...(byFile.get(`${file}\u0000${sha256}`) ?? []), op]);
  }
  [...byFile].forEach(([at2, ops], i) => {
    const [name, sha256] = at2.split('\u0000') as [string, string];
    plan.statements.push({ id: `r${i}`, kind: 'remove', directory: source.directory, name, sha256 });
    plan.carried.set(`r${i}`, ops);
  });
  return plan;
}

/** Each operation's outcome from its statement's answer. */
export function fileResults(plan: FilePlan, operations: readonly FileWrite[], idField: string, answers: ReadonlyMap<string, FileAnswer>): WriteResult[] {
  const results = new Map(plan.refused);
  const identifierOf = (op: FileWrite): string | null => (op.operation === 'create'
    ? (op.values[idField] === undefined || op.values[idField] === null ? null : String(op.values[idField])) : op.identifier ?? null);
  for (const statement of plan.statements) {
    const answer = answers.get(statement.id);
    for (const op of plan.carried.get(statement.id) ?? []) {
      const identifier = identifierOf(op);
      if (answer === undefined) results.set(op.key, { key: op.key, outcome: 'not_attempted', identifier, error: null });
      else if (answer.kind === 'error') results.set(op.key, failed(op, answer.meaning, answer.code, identifier));
      else if (answer.kind === 'write') {
        // What the server holds must be what was written.
        results.set(op.key, answer.sha256 === statement.sha256
          ? { key: op.key, outcome: 'applied', identifier, error: null, file: { name: statement.name, sha256: answer.sha256, size: answer.size } }
          : failed(op, 'upstream', 'write.file_unconfirmed', identifier));
      } else {
        results.set(op.key, answer.outcome === 'removed'
          ? { key: op.key, outcome: 'applied', identifier, error: null, file: { name: statement.name, sha256: statement.sha256, size: 0, removed: true } }
          : failed(op, 'conflict', answer.outcome === 'gone' ? 'write.file_taken' : 'write.file_changed', identifier));
      }
    }
  }
  return operations.map((op) => results.get(op.key)!);
}

/** A failure as a statement's answer. */
export function fileError(error: unknown): FileAnswer {
  const code = error instanceof AppError ? error.code : 'write.failed';
  const meaning = error instanceof SourceError ? error.meaning : error instanceof AppError && error.category === 'conflict' ? 'conflict' as const : 'upstream' as const;
  return { kind: 'error', meaning, code };
}

/** Through the credential service (SFTP from the cell): each statement in turn. */
export async function fileWrite(ctx: ReadContext, object: ManifestObject, idField: string, operations: readonly FileWrite[], at: Date): Promise<WriteResult[]> {
  const plan = await filePlan(object, idField, operations, at);
  const answers = new Map<string, FileAnswer>();
  for (const st of plan.statements) {
    try {
      const answer = st.kind === 'write'
        ? await ctx.files({ kind: 'write', directory: st.directory, name: st.name, contentBase64: st.contentBase64! })
        : await ctx.files({ kind: 'remove', directory: st.directory, name: st.name, sha256: st.sha256, maxBytes: SFTP_MAX_WRITE_BYTES });
      if (answer.kind !== st.kind) throw new AppError('integrity', 'the file channel answered with something else', { code: 'sftp.reply_unexpected' });
      answers.set(st.id, answer as FileAnswer);
    } catch (error) {
      answers.set(st.id, fileError(error));
    }
  }
  return fileResults(plan, operations, idField, answers);
}
