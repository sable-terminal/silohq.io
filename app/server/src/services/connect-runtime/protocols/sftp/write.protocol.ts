// The files engine's writes (D350): a plan's created records dropped as one file in the source's
// directory, in the source's format, so the system that reads that folder takes them as it takes
// any file; and that file withdrawn again, by an undo, while it still holds exactly what was
// written. For SFTP and a file share alike, through the channel their files are read through.
//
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

export async function fileWrite(ctx: ReadContext, object: ManifestObject, idField: string, operations: readonly FileWrite[], at: Date): Promise<WriteResult[]> {
  const source = object.source as SftpSource | FileShareSource;
  const template = object.writes?.file?.name;
  if (template === undefined) throw new AppError('validation', `the manifest names no file for ${object.name} to drop`, { code: 'write.file_undeclared' });
  const results = new Map<string, WriteResult>();
  const creates = operations.filter((op) => op.operation === 'create');
  const deletes = operations.filter((op) => op.operation === 'delete');
  for (const op of operations) {
    if (op.operation !== 'create' && op.operation !== 'delete') results.set(op.key, failed(op, 'validation', 'write.file_not_editable', op.identifier ?? null));
  }

  if (creates.length > 0) {
    const name = fileName(template, at, creates.map((op) => op.key));
    const identifierOf = (op: FileWrite): string | null => (op.values[idField] === undefined || op.values[idField] === null ? null : String(op.values[idField]));
    const content = fileContent(object, creates.map((op) => op.values));
    if (content.length > SFTP_MAX_WRITE_BYTES) {
      for (const op of creates) results.set(op.key, failed(op, 'bounds', 'write.file_too_large', identifierOf(op)));
    } else {
      try {
        const answer = await ctx.files({ kind: 'write', directory: source.directory, name, contentBase64: content.toString('base64') });
        if (answer.kind !== 'write') throw new AppError('integrity', 'the file channel answered a write with something else', { code: 'sftp.reply_unexpected' });
        // What the server holds must be what was written.
        const intact = answer.sha256 === sha256Hex(content);
        for (const op of creates) {
          results.set(op.key, intact
            ? { key: op.key, outcome: 'applied', identifier: identifierOf(op), error: null, file: { name, sha256: answer.sha256, size: answer.size } }
            : failed(op, 'upstream', 'write.file_unconfirmed', identifierOf(op)));
        }
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'write.failed';
        const meaning = error instanceof SourceError ? error.meaning : error instanceof AppError && error.category === 'conflict' ? 'conflict' as const : 'upstream' as const;
        for (const op of creates) results.set(op.key, failed(op, meaning, code, identifierOf(op)));
      }
    }
  }

  // Withdrawals, one file at a time: every record of a file shares its outcome.
  const byFile = new Map<string, FileWrite[]>();
  for (const op of deletes) {
    const file = typeof op.prior?.['file'] === 'string' ? op.prior['file'] : '';
    byFile.set(file, [...(byFile.get(file) ?? []), op]);
  }
  for (const [file, ops] of byFile) {
    const sha256 = ops[0]!.prior?.['sha256'];
    if (file === '' || typeof sha256 !== 'string') {
      for (const op of ops) results.set(op.key, failed(op, 'validation', 'write.file_unknown', op.identifier ?? null));
      continue;
    }
    try {
      const answer = await ctx.files({ kind: 'remove', directory: source.directory, name: file, sha256, maxBytes: SFTP_MAX_WRITE_BYTES });
      if (answer.kind !== 'remove') throw new AppError('integrity', 'the file channel answered a removal with something else', { code: 'sftp.reply_unexpected' });
      for (const op of ops) {
        results.set(op.key, answer.outcome === 'removed'
          ? { key: op.key, outcome: 'applied', identifier: op.identifier ?? null, error: null, file: { name: file, sha256, size: 0, removed: true } }
          : failed(op, 'conflict', answer.outcome === 'gone' ? 'write.file_taken' : 'write.file_changed', op.identifier ?? null));
      }
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'write.failed';
      for (const op of ops) results.set(op.key, failed(op, error instanceof SourceError ? error.meaning : 'upstream', code, op.identifier ?? null));
    }
  }
  return operations.map((op) => results.get(op.key)!);
}
