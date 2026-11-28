// The OPC UA protocol engine (spec 20.3), the cell's half of the agent's plugin: the agent
// browses the object's root node on the customer's network, reads each instance's values at the
// fields' browse paths, and returns one row an instance; the cell reads the fields from it.
//
// - The server is the connection's active industrial endpoint (20.7), reached only by its agent
//   pool: under security policy None (the owner's recorded exception for a segregated network)
//   or a signed policy, as the endpoint's application, its certificate trusted on the server and
//   verified (an endpoint is active only once verified), the server's own certificate pinned.
// - More instances than the step may read, or than the source declares, are refused, never
//   truncated.
// - History (D311): an opc_ua_history object's records are the raw values the server keeps for
//   the nodes a read names, over its range, read by the agent with HistoryRead.

import { opcUaNode, type ManifestField, type ManifestObject, type OpcUaHistorySource, type OpcUaSource } from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit } from '../../../../contracts/connect/step.contract.ts';
import { instantOf } from '../../../../utils/timeSeries.util.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { pemToDerBase64 } from '../../../../utils/pem.util.ts';
import { coerce, rowsBound, type ProtocolEngine, type ReadContext, type Row } from '../../engine.service.ts';

/** The connection's active server as the agent reaches it, signed where its policy is. */
function serverOf(ctx: ReadContext) {
  if (ctx.industrial === undefined || ctx.industrial.plugin !== 'opcua') {
    throw new AppError('conflict', 'the connection has no active server: create its industrial endpoint and, for a signed policy, verify it', {
      code: 'industrial.endpoint_missing',
    });
  }
  const { appCertificatePem, serverCertificateThumbprint } = ctx.industrial;
  const signed = ctx.industrial.securityPolicy === 'None' ? undefined : appCertificatePem === null || serverCertificateThumbprint === null
    ? (() => { throw new AppError('integrity', 'a signed endpoint has no application certificate or pinned server', { code: 'industrial.endpoint_incomplete' }); })()
    : { endpointId: ctx.industrial.id, certificate: pemToDerBase64(appCertificatePem), serverThumbprint: serverCertificateThumbprint };
  if (ctx.connection.agentPoolId === null || ctx.agent.opcua === undefined) {
    throw new AppError('source_unreachable', 'OPC UA is read through the connection\'s Silo Agent', { code: 'agent.unavailable' });
  }
  return {
    organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, agentPoolId: ctx.connection.agentPoolId,
    endpointUrl: ctx.industrial.endpointUrl, securityPolicy: ctx.industrial.securityPolicy, signed,
    timeoutMs: Math.max(1_000, Math.min(60_000, ctx.deadline - performance.now())), signal: ctx.signal, sealLogin: ctx.manifest.auth.strategy !== 'none',
  };
}

const DAY = 86_400_000;

/**
 * D311: a history read. Its nodes and range come from the step's native filters (the manifest
 * declares them); the agent reads raw values from start (included) to end (excluded), and the
 * range's own operators (gt, lte) are kept exactly here.
 */
async function readHistory(ctx: ReadContext, object: ManifestObject, native: PushdownSplit['native'], fields: readonly ManifestField[]): Promise<Row[]> {
  const source = object.source as OpcUaHistorySource;
  const at = (path: string) => object.fields.find((f) => (f.path ?? f.name) === path)!;
  const nodeField = at('$node');
  const timeField = at('$time');
  const valueField = at('$value');
  const nodeFilters = native.filters.filter((f) => f.field === nodeField.name);
  if (nodeFilters.length !== 1) {
    throw new AppError('validation', 'a history read names its nodes: the node equal to one, or in a list', { code: 'opcua.history_needs_node' });
  }
  const named = nodeFilters[0]!.op === 'in' ? nodeFilters[0]!.value as unknown[] : [nodeFilters[0]!.value];
  const nodes = [...new Set(named.map(String))];
  if (nodes.length > 100 || nodes.some((n) => !opcUaNode.safeParse(n).success)) {
    throw new AppError('validation', 'a history read names at most 100 nodes, each by namespace URI and identifier', { code: 'opcua.history_nodes' });
  }
  const times = native.filters.filter((f) => f.field === timeField.name);
  const instant = (v: unknown) => {
    const t = instantOf(v);
    if (t === undefined) throw new AppError('validation', 'a history range is bounded by instants', { code: 'opcua.history_range' });
    return t;
  };
  let end = Date.now();
  let start: number | undefined;
  for (const f of times) {
    const t = instant(f.value);
    if (f.op === 'lt') end = Math.min(end, t);
    if (f.op === 'lte') end = Math.min(end, t + 1);
    if (f.op === 'gte' || f.op === 'gt') start = Math.max(start ?? Number.NEGATIVE_INFINITY, t);
  }
  start ??= end - DAY;
  if (!(end > start)) return [];
  const read = ctx.agent.opcuaHistory;
  if (read === undefined) throw new AppError('source_unreachable', 'OPC UA history is read through the connection\'s Silo Agent', { code: 'agent.unavailable' });
  const maxValues = Math.min(source.maxValues, ctx.maxRows + 1);
  const out = await read({ ...serverOf(ctx), nodes, start: new Date(start).toISOString(), end: new Date(end).toISOString(), maxValues });
  if (out.truncated || out.rows.length > ctx.maxRows) {
    if (out.rows.length >= ctx.maxRows) throw rowsBound(ctx);
    throw new AppError('bounds', `more than ${source.maxValues} values in the range; narrow it, or raise maxValues`, {
      code: 'opcua.too_many_values', details: { bound: 'max_values', limit: source.maxValues },
    });
  }
  ctx.stats.pages += 1;
  const rows: Row[] = [];
  for (const record of out.rows) {
    ctx.stats.sourceRows += 1;
    // The operators the agent's range does not say exactly: after a start, and not after an end it included.
    const t = instantOf(record.t);
    if (t === undefined || times.some((f) => (f.op === 'gt' && !(t > instant(f.value))) || (f.op === 'lte' && t > instant(f.value)))) continue;
    const row: Row = {};
    for (const field of fields) {
      // Times in one form, to the millisecond, whatever precision the server keeps.
      row[field.name] = field.name === nodeField.name ? record.node
        : field.name === timeField.name ? new Date(t).toISOString()
          : field.name === valueField.name ? coerce(record.v, valueField.type, ctx.stats) : null;
    }
    rows.push(row);
  }
  return rows;
}

export const opcUaEngine: ProtocolEngine = {
  async read(ctx: ReadContext, object: ManifestObject, native, fields: readonly ManifestField[]): Promise<Row[]> {
    if (object.source.kind === 'opc_ua_history') return readHistory(ctx, object, native, fields);
    const source = object.source as OpcUaSource;
    const server = serverOf(ctx);
    const paths = [...new Set(fields.map((f) => f.path ?? f.name))];
    const maxInstances = Math.min(source.maxInstances, ctx.maxRows + 1);
    const out = await ctx.agent.opcua!({
      ...server, root: source.root, ...(source.typeDefinition === undefined ? {} : { typeDefinition: source.typeDefinition }), paths, maxInstances,
    });
    if (out.truncated) {
      if (out.rows.length > ctx.maxRows) throw rowsBound(ctx);
      throw new AppError('bounds', `more than ${source.maxInstances} instances under the root; raise maxInstances or narrow the root`, {
        code: 'opcua.too_many_instances', details: { bound: 'max_instances', limit: source.maxInstances },
      });
    }
    if (out.rows.length > ctx.maxRows) throw rowsBound(ctx);
    ctx.stats.pages += 1;
    return out.rows.map((record) => {
      ctx.stats.sourceRows += 1;
      const row: Row = {};
      for (const field of fields) row[field.name] = coerce(record[field.path ?? field.name], field.type, ctx.stats);
      return row;
    });
  },
};
