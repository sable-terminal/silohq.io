// HL7 v2 messages sent (D308): the cell's half of mllp.send. Each operation is one message, its
// custom action's: the header from the manifest (MSH-3 to MSH-6, MSH-9, MSH-12 the protocol's
// version), MSH-7 the plan's moment, MSH-10 a control id derived from the operation's key (so
// the same operation sent again, by the agent after a broken connection or by a retried
// mutation, carries the same id, by which a receiver knows a repeat), MSH-11 P, or T while the
// connection is verified (conformance's write class). Its fields are the body's result over the
// inputs, by path, each escaped, in the declared segments only, ordered as declared. The
// statements go to the agent on the grant actions signed for exactly them; the agent sends them
// in order, each waiting for its acknowledgement.

import { createHash } from 'node:crypto';
import type { SignedExecutionGrant } from '../../../../contracts/actions/grant.contract.ts';
import type { WriteResult } from '../../../../contracts/connect-runtime/write.contract.ts';
import type { CustomAction, Hl7Message, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { Connection } from '../../../../models/connect/connection.model.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { Hl7Error, newMessage, parsePath, serialise, set, type Message } from '../../../../utils/hl7.util.ts';
import { compileExpression } from '../../../expression-evaluator/evaluator.service.ts';
import type { AgentMllpResult, AgentMllpStatement } from '../../agent.service.ts';
import type { ReadContext } from '../../engine.service.ts';

/** A message larger than this is refused: the agent's and the listener's bound. */
export const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;

interface Operation {
  key: string;
  identifier?: string | undefined;
  values: Record<string, unknown>;
  customAction?: string | undefined;
}

/** MSH-10 for an operation: 20 characters, the same whenever the same operation is sent. */
export function controlIdFor(connectionId: string, key: string): string {
  return createHash('sha256').update(`${connectionId}\u0000${key}`).digest('hex').slice(0, 20).toUpperCase();
}

/** The custom action an operation sends, as the manifest declares it. */
export function messageOf(object: ManifestObject, customAction: string | undefined): CustomAction & { hl7: Hl7Message } {
  const declared = object.writes?.custom.find((c) => c.name === customAction);
  if (declared?.hl7 === undefined) {
    throw new AppError('validation', `the manifest declares no message ${customAction ?? ''} on ${object.name}`, { code: 'write.operation_undeclared', details: { operation: 'custom' } });
  }
  return declared as CustomAction & { hl7: Hl7Message };
}

/** The receiver at the manifest's base, its parameters filled: mllp(s)://host:port. */
export function receiverOf(ctx: ReadContext): string {
  const template = ctx.manifest.transport.baseUrl;
  const filled = template?.replace(/\{params\.([a-z][a-z0-9_]*)\}/g, (_, name: string) => {
    const value = ctx.params[name] ?? '';
    if (/[/?#@\s]/.test(value)) throw new AppError('validation', `params.${name} is not a host or port`, { code: 'connection.parameter_invalid', details: { parameter: name } });
    return value;
  });
  const m = filled === undefined ? null : /^(mllps?):\/\/([^\s/?#@:]+|\[[0-9a-fA-F:.]+\])(?::(\d{1,5}))?\/?$/.exec(filled);
  if (m === null || (m[3] !== undefined && (Number(m[3]) < 1 || Number(m[3]) > 65_535))) {
    throw new AppError('integrity', 'an HL7 connection that sends names its receiver: mllp://host:port', { code: 'manifest.base_url_invalid' });
  }
  return `${m[1]}://${m[2]}:${m[3] ?? '2575'}`;
}

const refuse = (code: string, message: string, details?: Record<string, string>): never => {
  throw new AppError('validation', message, { code, ...(details === undefined ? {} : { details }) });
};

/** The body's result as path and text pairs: an object of path to value, or a list of {path, value}. */
function pairsOf(value: unknown): [string, string][] {
  const text = (path: string, v: unknown): [string, string] | undefined => {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'string') return [path, v];
    if (typeof v === 'number' && Number.isFinite(v)) return [path, String(v)];
    if (typeof v === 'boolean') return [path, v ? 'Y' : 'N'];
    return refuse('write.hl7_value', 'an HL7 field\'s value is text, a number or a yes or no', { path });
  };
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (item === null || typeof item !== 'object' || typeof (item as { path?: unknown }).path !== 'string') {
        return refuse('write.hl7_body', 'the body gives an object of HL7 path to value, or a list of {path, value}');
      }
      const pair = text((item as { path: string }).path, (item as { value?: unknown }).value);
      return pair === undefined ? [] : [pair];
    });
  }
  if (value === null || typeof value !== 'object') return refuse('write.hl7_body', 'the body gives an object of HL7 path to value, or a list of {path, value}');
  return Object.entries(value as Record<string, unknown>).flatMap(([path, v]) => {
    const pair = text(path, v);
    return pair === undefined ? [] : [pair];
  });
}

/** The message's segments after MSH in their declared order: the k-th of an id at its k-th declared place, or after its last. */
function ordered(message: Message, declared: readonly string[]): void {
  const [header, ...rest] = message.segments;
  const places = new Map<string, number[]>();
  declared.forEach((id, i) => places.set(id, [...(places.get(id) ?? []), i]));
  const seen = new Map<string, number>();
  const ranked = rest.map((segment, i) => {
    const k = (seen.get(segment.id) ?? 0) + 1;
    seen.set(segment.id, k);
    const at = places.get(segment.id)!;
    return { segment, rank: at[Math.min(k, at.length) - 1]!, i };
  });
  ranked.sort((a, b) => a.rank - b.rank || a.i - b.i);
  message.segments = [header!, ...ranked.map((r) => r.segment)];
}

/** The messages the agent sends and the grant covers, computed at the plan's moment. */
export async function hl7Statements(ctx: ReadContext, connection: Pick<Connection, 'id'>, object: ManifestObject, operations: readonly Operation[],
  options: { at: Date; sandbox: boolean }): Promise<AgentMllpStatement[]> {
  if (ctx.manifest.protocol.kind !== 'hl7v2') throw new AppError('integrity', 'an HL7 write is on an HL7 connection', { code: 'manifest.protocol_mismatch' });
  const version = ctx.manifest.protocol.version;
  const statements: AgentMllpStatement[] = [];
  for (const op of operations) {
    const declared = messageOf(object, op.customAction);
    const spec = declared.hl7;
    const value = await compileExpression('write.body', 'jsonata', declared.body!.jsonata)
      .evaluate({ input: op.values, identifier: op.identifier ?? null, params: ctx.params }, options.at);
    const controlId = controlIdFor(connection.id, op.key);
    const message = newMessage({
      sendingApplication: spec.sendingApplication, sendingFacility: spec.sendingFacility, receivingApplication: spec.receivingApplication,
      receivingFacility: spec.receivingFacility, messageType: spec.messageType, controlId, processingId: options.sandbox ? 'T' : 'P', version, at: options.at,
    });
    if (spec.acknowledgement === 'enhanced') {
      set(message, 'MSH-15', 'AL');
      set(message, 'MSH-16', 'NE');
    }
    const declaredIds = new Set(spec.segments);
    for (const [path, text] of pairsOf(value)) {
      let segment: string;
      try {
        segment = parsePath(path).segment;
      } catch (error) {
        if (error instanceof Hl7Error) return refuse('write.hl7_path', `${path.slice(0, 40)} is not an HL7 field path such as PID-5.1`, { path: path.slice(0, 100) });
        throw error;
      }
      if (!declaredIds.has(segment)) {
        return refuse('write.hl7_segment', `the message declares no ${segment} segment`, { path: path.slice(0, 100), segment });
      }
      set(message, path, text);
    }
    ordered(message, spec.segments);
    // HL7's default character set is ASCII: say so where the message carries more.
    if (/[^\x00-\x7f]/.test(serialise(message))) set(message, 'MSH-18', 'UNICODE UTF-8');
    const text = serialise(message);
    if (Buffer.byteLength(text, 'utf8') > MAX_MESSAGE_BYTES) refuse('write.hl7_too_large', 'the message is larger than an HL7 receiver is sent');
    statements.push({ key: op.key, controlId, message: text });
  }
  return statements;
}

const OUTCOME_ERRORS = {
  rejected: { meaning: 'conflict', code: 'hl7.rejected' },
  unknown: { meaning: 'upstream', code: 'hl7.no_acknowledgement' },
  refused: { meaning: 'validation', code: 'hl7.refused_by_agent' },
} as const;

const ACK_CODES = new Set(['AA', 'AE', 'AR', 'CA', 'CE', 'CR']);

/** Each operation's result from the agent's rows: applied on AA or CA; the receiver's rejection, or no answer, failed. */
export function hl7Outcomes(operations: readonly { key: string; identifier?: string | undefined }[], rows: readonly AgentMllpResult[]): WriteResult[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return operations.map((op) => {
    const row = byKey.get(op.key);
    const identifier = op.identifier ?? null;
    const [code, errorCode] = (row?.reason ?? '').split(':') as [string, string | undefined];
    const acknowledgement = ACK_CODES.has(code)
      ? { acknowledgement: { code: code as 'AA', ...(errorCode === undefined || errorCode === '' ? {} : { errorCode: errorCode.slice(0, 20) }) } } : {};
    if (row === undefined || row.outcome === 'not_attempted') return { key: op.key, outcome: 'not_attempted', identifier, error: null };
    if (row.outcome === 'applied') return { key: op.key, outcome: 'applied', identifier, error: null, ...acknowledgement };
    return { key: op.key, outcome: 'failed', identifier, error: { ...OUTCOME_ERRORS[row.outcome] }, ...acknowledgement };
  });
}

/** Messages (D308): sent through the agent to the receiver, on the grant, each acknowledged in turn. */
export async function hl7Send(ctx: ReadContext, connection: Connection, operations: readonly Operation[], statements: AgentMllpStatement[],
  grant: SignedExecutionGrant | undefined): Promise<WriteResult[]> {
  if (ctx.agent.mllpSend === undefined || connection.agentPoolId === null) {
    throw new AppError('source_unreachable', 'HL7 messages are sent through the connection\'s Silo Agent', { code: 'agent.unavailable' });
  }
  const rows = await ctx.agent.mllpSend({
    organisationId: connection.organisationId, connectionId: connection.id, agentPoolId: connection.agentPoolId, endpoint: receiverOf(ctx),
    statements, grant, timeoutMs: Math.max(1_000, Math.min(120_000, ctx.deadline - performance.now())), signal: ctx.signal,
  });
  return hl7Outcomes(operations, rows);
}
