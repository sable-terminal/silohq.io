// D425: the ontology for AI agents over the Model Context Protocol (MCP), at the public origin's /api/mcp. Streamable HTTP,
// stateless: each POST carries one JSON-RPC message and is answered with one JSON reply (no event stream, no session id).
// Spoken by an API client with its bearer access session (spec 60.4, 60.5), so an agent acts as the client's service
// principal: only what its roles give, never as a person, and never approving anything (60.6).
//
// Every tool is a public route called as the REST API would call it (the edge controller does: the route's input
// schemas, its permission decided by the policy service, the forward with the principal's context, the reply checked).
// So permissions, markings, approvals, metering and undo are the same however the agent reaches Silo. Tools name things
// as the model does (types, properties, links, Actions and metrics by API name); ids appear only for objects, mutations
// and the records an Action changes. No tool reads more than one page: a larger answer says how many there are.

import { z } from 'zod';
import { FILTER_OPS } from '../../contracts/connect/manifest.contract.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';

/** The protocol versions spoken, newest first (MCP's own revisions). */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

/** How a tool reaches a public route: by its name, with its params, query and body, as the REST API would. */
export type RouteCall = (name: string, input: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }) => Promise<unknown>;

interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodType;
  /** Reads only; or changes what is in Silo or the organisation's systems (always as a proposal people approve). */
  readOnly: boolean;
  run(args: never, call: RouteCall): Promise<unknown>;
}

// ----------------------------------------------------------------------------- the model's names

interface Vocabulary {
  objectTypes: { id: string; apiName: string; displayName: string; pluralName: string; description: string | null;
    properties: { identityId: string; apiName: string; displayName: string; dataType: string; description: string | null; effect: string }[] }[];
  linkTypes: { id: string; apiName: string; forwardName: string; reverseName: string; fromTypeId: string; toTypeId: string; routes: { id: string; position: number }[];
    properties?: { apiName: string; displayName: string; dataType: string }[] | undefined }[];
}

async function vocabularyOf(call: RouteCall): Promise<Vocabulary> {
  return await call('readVocabulary', { query: {} }) as Vocabulary;
}

function typeNamed(v: Vocabulary, name: string): Vocabulary['objectTypes'][number] {
  const t = v.objectTypes.find((x) => x.apiName === name);
  if (t === undefined) throw new AppError('validation', `there is no object type called ${name.slice(0, 100)} available to you: describe_model lists them`, { code: 'mcp.object_type_unknown' });
  return t;
}

// ----------------------------------------------------------------------------- tools

const literal = z.union([z.string().max(2_000), z.number(), z.boolean()]);
const filter = z.strictObject({
  property: z.string().max(200).describe('A property name, as describe_model lists it'),
  op: z.enum(FILTER_OPS),
  value: z.union([literal, z.array(literal).max(200)]).optional().describe('Absent for is_null and is_not_null; a list for in'),
});

/** The plan language Ask's own model writes (compile/modelPlan.service.ts), in the model's names; checked there. */
const plan = z.strictObject({
  nodes: z.array(z.strictObject({ objectType: z.string().max(200), filters: z.array(filter).max(20).optional() })).min(1).max(8)
    .describe('nodes[0] is what the question is about; each further node is reached by a hop'),
  hops: z.array(z.strictObject({
    from: z.int().min(0).max(7), to: z.int().min(1).max(7), link: z.string().max(200).describe('A link name, as describe_model lists it'),
    route: z.string().max(200).optional(),
    where: z.array(filter).max(5).optional().describe('Conditions on the link\'s own properties (D424)'),
  })).max(7).optional(),
  select: z.array(z.strictObject({ node: z.int().min(0).max(7), property: z.string().max(200) })).max(100).optional(),
  aggregate: z.strictObject({
    groupBy: z.array(z.strictObject({ node: z.int().min(0).max(7), property: z.string().max(200) })).max(5).optional(),
    measures: z.array(z.strictObject({
      fn: z.enum(['count', 'count_distinct', 'sum', 'avg', 'min', 'max']), node: z.int().min(0).max(7), property: z.string().max(200).optional(),
      as: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    })).max(20).optional(),
    metrics: z.array(z.strictObject({ metric: z.string().max(200), node: z.int().min(0).max(7) })).max(5).optional()
      .describe('The organisation\'s metrics by name, each on the node of its type'),
  }).optional(),
  sort: z.array(z.strictObject({ property: z.string().max(200).optional(), measure: z.string().max(63).optional(), direction: z.enum(['asc', 'desc']) })).max(5).optional(),
  limit: z.int().min(1).max(100_000).optional(),
});

/** A page of an answer as an agent reads it: values by property name, each object's id and the records it is read from. */
function answerOf(result: { kind: string; total: number; reduced?: unknown; page: { objects: { id: string; values: Record<string, unknown>; disputed: string[];
  records?: { connectionId: string; reference: string }[] }[]; groups: { key: Record<string, unknown>; measures: Record<string, unknown> }[] } }) {
  return result.kind === 'groups'
    ? { kind: 'groups', groups: result.page.groups.map((g) => ({ ...g.key, ...g.measures })), total: result.total }
    : {
      kind: 'objects', total: result.total, shown: result.page.objects.length,
      objects: result.page.objects.map((o) => ({
        id: o.id, values: o.values, ...(o.disputed.length > 0 ? { disputed: o.disputed } : {}),
        // Where an Action on it is proposed: the records it is read from.
        ...(o.records === undefined ? {} : { records: o.records.map((r) => ({ connectionId: r.connectionId, reference: r.reference })) }),
      })),
    };
}

const TOOLS: Tool[] = [
  {
    name: 'describe_model', title: 'Describe the model', readOnly: true,
    description: 'The organisation\'s model as you may see it: object types and their properties, links (with their own properties), the Actions you may propose, and its metrics with their targets. Read this first: every other tool names things as it lists them.',
    input: z.strictObject({}),
    async run(_args: Record<string, never>, call) {
      const v = await vocabularyOf(call);
      const typeName = (id: string) => v.objectTypes.find((t) => t.id === id)?.apiName ?? null;
      const actions = await call('listActionTypes', { query: { status: 'confirmed', limit: 500 } }).catch(() => undefined) as
        { actionTypes: { apiName: string; displayName: string; current: { objectTypeId: string; description: string | null; riskClass: string;
          parameters: { name: string; type: string; required: boolean; enumValues?: string[] | undefined }[] } | null }[] } | undefined;
      const metrics = await call('measureOntologyMetrics', { body: {} }).catch(() => undefined) as
        { measured: { apiName: string; displayName: string; unit: string; better: string; target: number | null; value: number | null; meets: boolean | null; refused: string | null }[] } | undefined;
      return {
        objectTypes: v.objectTypes.map((t) => ({
          name: t.apiName, label: t.displayName, plural: t.pluralName, ...(t.description === null ? {} : { description: t.description }),
          properties: t.properties.map((p) => ({ name: p.apiName, label: p.displayName, type: p.dataType, ...(p.description === null ? {} : { description: p.description }),
            ...(p.effect === 'allow' ? {} : { shown: p.effect === 'mask' ? 'masked' : 'redacted' }) })),
        })),
        links: v.linkTypes.map((l) => ({
          name: l.apiName, from: typeName(l.fromTypeId), to: typeName(l.toTypeId), forward: l.forwardName, reverse: l.reverseName,
          ...(l.routes.length > 1 ? { routes: l.routes.map((r) => `route_${r.position + 1}`) } : {}),
          ...((l.properties ?? []).length === 0 ? {} : { properties: l.properties!.map((p) => ({ name: p.apiName, label: p.displayName, type: p.dataType })) }),
        })),
        actions: (actions?.actionTypes ?? []).filter((a) => a.current !== null).map((a) => ({
          name: a.apiName, label: a.displayName, objectType: typeName(a.current!.objectTypeId), risk: a.current!.riskClass,
          ...(a.current!.description === null ? {} : { description: a.current!.description }),
          parameters: a.current!.parameters.map((p) => ({ name: p.name, type: p.type, required: p.required, ...(p.enumValues === undefined ? {} : { values: p.enumValues }) })),
        })),
        metrics: (metrics?.measured ?? []).map((m) => ({
          name: m.apiName, label: m.displayName, unit: m.unit, better: m.better, target: m.target,
          ...(m.refused === null ? { value: m.value, meetsTarget: m.meets } : { notShown: m.refused }),
        })),
      };
    },
  },
  {
    name: 'query', title: 'Query objects', readOnly: true,
    description: 'Answer a question exactly, from a plan in the model\'s names: which objects (filters, links followed, the properties to show) or figures (counts, sums, averages by group, and the organisation\'s metrics). Worked out live from the systems, as you may see them; no AI is asked. Returns the first page and how many there are in all.',
    input: z.strictObject({ plan }),
    async run(args: { plan: unknown }, call) {
      const out = await call('runNamedPlan', { body: { plan: args.plan } }) as { outcome: string; result?: never; refusal?: unknown; clarification?: unknown; planId?: string };
      if (out.outcome === 'answer') return { planId: out.planId, ...answerOf(out.result!) };
      return out;
    },
  },
  {
    name: 'ask', title: 'Ask a question', readOnly: true,
    description: 'Ask in words, as a person asks Silo\'s Ask: Silo\'s own AI turns it into a plan, runs it and says what it found. Charged as a question. Prefer query when you can write the plan.',
    input: z.strictObject({ question: z.string().trim().min(1).max(2_000) }),
    async run(args: { question: string }, call) {
      const out = await call('compileQuestion', { body: { question: args.question } }) as { outcome: string; result?: never; subject?: string; planId?: string; refusal?: unknown; clarification?: unknown };
      if (out.outcome === 'answer') return { planId: out.planId, ...(out.subject === undefined ? {} : { subject: out.subject }), ...answerOf(out.result!) };
      return { outcome: out.outcome, ...(out.refusal === undefined ? {} : { refusal: out.refusal }), ...(out.clarification === undefined ? {} : { clarification: out.clarification }) };
    },
  },
  {
    name: 'get_object', title: 'Open an object', readOnly: true,
    description: 'One object, live from every system holding it: its properties (where systems disagree, each system\'s reading), its links with the first objects each reaches (and the link\'s own values), and the Actions available on it.',
    input: z.strictObject({ objectType: z.string().max(200), id: z.uuid().describe('The object\'s id, as query returns it') }),
    async run(args: { objectType: string; id: string }, call) {
      const v = await vocabularyOf(call);
      const t = typeNamed(v, args.objectType);
      const out = await call('readObjectView', { body: { objectTypeId: t.id, object: { objectId: args.id } } }) as { outcome: string; view?: Record<string, unknown> } & Record<string, unknown>;
      if (out.outcome !== 'object') return out;
      const view = out.view as { properties: { apiName: string; value: unknown; state: string; readings: { connectionId: string; value: unknown }[] }[];
        links: { name: string; count: number | null; objects: { id: string; title: unknown; linkValues?: unknown }[]; refusal: unknown }[];
        actions: { apiName: string; displayName: string; availability?: string }[] | null; withheld: { apiName: string }[] };
      return {
        id: args.id, objectType: t.apiName,
        properties: Object.fromEntries(view.properties.map((p) => [p.apiName, p.state === 'disputed' ? { disputed: p.readings.map((r) => r.value) } : p.value])),
        ...(view.withheld.length > 0 ? { withheld: view.withheld.map((w) => w.apiName) } : {}),
        links: view.links.map((l) => ({ name: l.name, count: l.count, objects: l.objects.map((o) => ({ id: o.id, title: o.title, ...(o.linkValues === undefined ? {} : { linkValues: o.linkValues }) })),
          ...(l.refusal === null ? {} : { notFollowed: l.refusal }) })),
        actions: (view.actions ?? []).map((a) => a.apiName),
      };
    },
  },
  {
    name: 'object_history', title: 'An object\'s history', readOnly: true,
    description: 'One object\'s history across every system holding it, newest first: the dates each system holds for it (dates still to come first), the changes Silo observed where it keeps them, the Actions that changed it, and the findings naming it. Says which parts could not be read.',
    input: z.strictObject({ objectType: z.string().max(200), id: z.uuid().describe('The object\'s id, as query returns it'), limit: z.int().min(1).max(200).optional() }),
    async run(args: { objectType: string; id: string; limit?: number }, call) {
      const v = await vocabularyOf(call);
      const t = typeNamed(v, args.objectType);
      return call('readObjectHistory', { body: { objectTypeId: t.id, objectId: args.id, limit: args.limit ?? 100 } });
    },
  },
  {
    name: 'search', title: 'Search', readOnly: true,
    description: 'Find objects by words (a name, a code, a reference), across every type you may see or one type. Returns ids to open with get_object.',
    input: z.strictObject({ text: z.string().trim().min(1).max(200), objectType: z.string().max(200).optional() }),
    async run(args: { text: string; objectType?: string }, call) {
      const v = args.objectType === undefined ? undefined : await vocabularyOf(call);
      return await call('searchObjects', { body: { text: args.text, ...(v === undefined ? {} : { objectTypeIds: [typeNamed(v, args.objectType!).id] }) } });
    },
  },
  {
    name: 'measure_metrics', title: 'Measure metrics', readOnly: true,
    description: 'The organisation\'s metrics, each worked out now as defined, as you may see it, against its target. Name some, or none for all.',
    input: z.strictObject({ metrics: z.array(z.string().max(200)).max(50).optional() }),
    async run(args: { metrics?: string[] }, call) {
      const out = await call('measureOntologyMetrics', { body: {} }) as { measured: { apiName: string; displayName: string; unit: string; better: string; target: number | null;
        value: number | null; meets: boolean | null; refused: string | null }[]; computedAt: string };
      const wanted = args.metrics === undefined ? out.measured : out.measured.filter((m) => args.metrics!.includes(m.apiName));
      return {
        computedAt: out.computedAt,
        metrics: wanted.map((m) => ({ name: m.apiName, label: m.displayName, unit: m.unit, better: m.better, target: m.target,
          ...(m.refused === null ? { value: m.value, meetsTarget: m.meets } : { notShown: m.refused }) })),
      };
    },
  },
  {
    name: 'propose_action', title: 'Propose an Action', readOnly: false,
    description: 'Propose one of the organisation\'s Actions on objects (their records, as query returns them), with its parameters. It is checked and previewed, then waits for the people its approval policy names: you never approve it. Returns the proposal to follow with action_status.',
    input: z.strictObject({
      action: z.string().max(120).describe('An Action name, as describe_model lists it'),
      records: z.array(z.strictObject({ connectionId: z.uuid(), reference: z.string().min(1).max(500) })).max(10_000).default([]),
      parameters: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.json()).default({}),
      why: z.string().trim().min(1).max(4_000).optional().describe('Why it is proposed, in words, kept with it'),
    }),
    async run(args: { action: string; records: { connectionId: string; reference: string }[]; parameters: Record<string, unknown>; why?: string }, call) {
      const actions = await call('listActionTypes', { query: { status: 'confirmed', limit: 500 } }) as { actionTypes: { id: string; apiName: string }[] };
      const a = actions.actionTypes.find((x) => x.apiName === args.action);
      if (a === undefined) throw new AppError('validation', `there is no Action called ${args.action.slice(0, 100)} you may propose: describe_model lists them`, { code: 'mcp.action_unknown' });
      const m = await call('proposeMutation', { body: { actionTypeId: a.id, parameters: args.parameters, objects: args.records, ...(args.why === undefined ? {} : { intent: args.why }) } });
      return statusOf(m);
    },
  },
  {
    name: 'action_status', title: 'Follow an Action', readOnly: true,
    description: 'Where a proposed Action stands: checked, waiting for approval, approved, carried out (with its receipt), refused or undone.',
    input: z.strictObject({ mutationId: z.uuid() }),
    async run(args: { mutationId: string }, call) {
      return statusOf(await call('getMutation', { params: { mutationId: args.mutationId } }));
    },
  },
  {
    name: 'undo_action', title: 'Undo an Action', readOnly: false,
    description: 'Ask for an Action that was carried out to be undone: its changes reverted as its receipt records them, the revert itself proposed and approved as the Action was.',
    input: z.strictObject({ mutationId: z.uuid() }),
    async run(args: { mutationId: string }, call) {
      const m = await call('getMutation', { params: { mutationId: args.mutationId } }) as { receiptId: string | null };
      if (m.receiptId === null) throw new AppError('conflict', 'it has not been carried out, so there is nothing to undo', { code: 'mcp.not_carried_out' });
      const revert = await call('requestRevert', { body: { receiptId: m.receiptId } }) as { id: string; status: string };
      return { revertId: revert.id, status: revert.status };
    },
  },
];

/** A mutation as an agent follows it: its id, state, what it waits on and what was done; never the values it read. */
function statusOf(m: unknown): unknown {
  const v = m as { id: string; status: string; riskClass: string; rowCount: number; refusedStage: string | null; refusalReason: string | null;
    chain: { status: string; approvalsRequired: number; approvalsReceived: number; expiresAt: string } | null;
    executions: { status: string; recordsApplied: number; error: string | null }[]; receiptId: string | null; undo: { status: string } };
  return {
    mutationId: v.id, status: v.status, risk: v.riskClass, records: v.rowCount,
    ...(v.refusalReason === null ? {} : { refused: { stage: v.refusedStage, reason: v.refusalReason } }),
    ...(v.chain === null ? {} : { approval: { status: v.chain.status, received: v.chain.approvalsReceived, required: v.chain.approvalsRequired, expiresAt: v.chain.expiresAt } }),
    ...(v.executions.length === 0 ? {} : { applied: v.executions.reduce((n, e) => n + e.recordsApplied, 0) }),
    ...(v.receiptId === null ? {} : { receiptId: v.receiptId }), undo: v.undo.status,
  };
}

// ----------------------------------------------------------------------------- the protocol

const rpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(200), z.number()]).optional(),
  method: z.string().max(200),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type RpcReply = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } } | undefined;

const SERVER_INSTRUCTIONS = [
  'Silo is this organisation\'s model of its business: objects (suppliers, orders, assets...), the links between them and the Actions that change them, read live from its systems.',
  'Call describe_model first. Use query to answer exactly from a plan in the model\'s names; ask to put a question in words to Silo\'s own AI; get_object to open one object.',
  'Actions are proposals: people approve them under the organisation\'s policies, and every one can be followed and undone. You act with this API client\'s roles only.',
].join(' ');

const toolList = () => TOOLS.map((t) => ({
  name: t.name, title: t.title, description: t.description,
  inputSchema: z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }),
  annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: false, idempotentHint: t.readOnly, openWorldHint: !t.readOnly },
}));

/** The tool's own arguments, checked against its schema: an agent's mistake is told back to it, never thrown. */
function argumentsOf(tool: Tool, raw: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const parsed = tool.input.safeParse(raw ?? {});
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, message: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ') };
}

/** A tool's outcome, as MCP carries it: JSON text for any client, and the same as structured content. */
const toolResult = (value: unknown, isError = false) => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  ...(value !== null && typeof value === 'object' && !Array.isArray(value) ? { structuredContent: value } : {}),
  isError,
});

/**
 * One JSON-RPC message, answered (undefined for a notification: the HTTP reply is 202 with no body). A tool that fails
 * (refused, not permitted, not found) is a tool result with isError, which the agent reads and acts on; a malformed
 * message is a JSON-RPC error.
 */
export async function handleMessage(raw: unknown, call: RouteCall, info: { version: string }): Promise<RpcReply> {
  if (Array.isArray(raw)) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'one message per request: batches are not accepted' } };
  const parsed = rpcRequest.safeParse(raw);
  if (!parsed.success) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'not a JSON-RPC 2.0 request' } };
  const { id, method, params } = parsed.data;
  if (id === undefined) return undefined; // a notification (initialized, cancelled): nothing to answer
  const reply = (result: unknown): RpcReply => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize': {
      const asked = typeof params?.['protocolVersion'] === 'string' ? params['protocolVersion'] : undefined;
      const protocolVersion = (MCP_VERSIONS as readonly string[]).includes(asked ?? '') ? asked! : MCP_VERSIONS[0];
      return reply({
        protocolVersion, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'silo', title: 'Silo', version: info.version }, instructions: SERVER_INSTRUCTIONS,
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: toolList() });
    case 'tools/call': {
      const name = params?.['name'];
      const tool = TOOLS.find((t) => t.name === name);
      if (tool === undefined) return { jsonrpc: '2.0', id, error: { code: -32602, message: `no tool called ${String(name).slice(0, 100)}` } };
      const args = argumentsOf(tool, params?.['arguments']);
      if (!args.ok) return reply(toolResult({ error: 'arguments', message: args.message }, true));
      try {
        return reply(toolResult(await tool.run(args.value as never, call)));
      } catch (error) {
        if (!isAppError(error)) throw error;
        return reply(toolResult({ error: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) }, true));
      }
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method.slice(0, 100)}` } };
  }
}

export const mcpToolNames = (): string[] => TOOLS.map((t) => t.name);
