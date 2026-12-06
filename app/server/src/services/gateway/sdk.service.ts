// D425: a typed TypeScript SDK for the organisation's model, generated for whoever downloads it from the model as they may
// see it: its object types and their properties, links (and their own properties), Actions and metrics as types, and a
// client whose every method is one of the MCP tools (mcp.service.ts), so code and AI agents reach Silo by one path with
// the same permissions, approvals and undo. One file, no dependencies, erasable TypeScript only (Node runs it as it is).
//
// It holds an API client's id and secret, exchanges them for a short access session (spec 60.4) and exchanges again
// before it ends. `node silo.ts mcp` runs it as a local MCP server over stdio for an AI agent (Claude Desktop, Claude
// Code), relaying each message to Silo's /api/mcp, so the agent needs no token of its own.
//
// Names only: the model's names and types, never a record value (the model's structure is what an API client may read).

import type { RouteCall } from './mcp.service.ts';

const quote = (s: string): string => JSON.stringify(s);
/** A comment's text kept on one line and free of the comment's end. */
const comment = (s: string | null | undefined): string => (s ?? '').replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim().slice(0, 300);

/** A property's TypeScript type: what Silo returns for it (null where there is no value). */
function tsType(dataType: string): string {
  switch (dataType) {
    case 'string': case 'enum': case 'date': case 'timestamp': return 'string';
    case 'integer': case 'decimal': case 'money': case 'duration': return 'number';
    case 'boolean': return 'boolean';
    default: return 'unknown';
  }
}

function parameterType(p: { type: string; enumValues?: string[] | undefined }): string {
  switch (p.type) {
    case 'integer': case 'decimal': return 'number';
    case 'boolean': return 'boolean';
    case 'enumeration': return (p.enumValues ?? []).length > 0 ? p.enumValues!.map(quote).join(' | ') : 'string';
    case 'object_set_reference': return 'string[]';
    default: return 'string';
  }
}

interface Model {
  version: string;
  objectTypes: { id: string; apiName: string; displayName: string; description: string | null; properties: { apiName: string; displayName: string; dataType: string; description: string | null }[] }[];
  linkTypes: { apiName: string; forwardName: string; fromTypeId: string; toTypeId: string; properties?: { apiName: string; dataType: string }[] | undefined }[];
  actions: { apiName: string; displayName: string; objectTypeId: string; parameters: { name: string; type: string; required: boolean; enumValues?: string[] | undefined }[] }[];
  metrics: { apiName: string; displayName: string }[];
}

/** The model as the caller may see it, read through the same routes the MCP tools use. */
export async function readModel(call: RouteCall): Promise<Model> {
  const v = await call('readVocabulary', { query: {} }) as { ontologyVersionId: string; objectTypes: Model['objectTypes']; linkTypes: Model['linkTypes'] };
  const actions = await call('listActionTypes', { query: { status: 'confirmed', limit: 500 } }).catch(() => ({ actionTypes: [] })) as
    { actionTypes: { apiName: string; displayName: string; current: { objectTypeId: string; parameters: Model['actions'][number]['parameters'] } | null }[] };
  const metrics = await call('measureOntologyMetrics', { body: {} }).catch(() => ({ measured: [] })) as { measured: Model['metrics'] };
  return {
    version: v.ontologyVersionId, objectTypes: v.objectTypes, linkTypes: v.linkTypes,
    actions: actions.actionTypes.filter((a) => a.current !== null).map((a) => ({ apiName: a.apiName, displayName: a.displayName, objectTypeId: a.current!.objectTypeId, parameters: a.current!.parameters })),
    metrics: metrics.measured.map((m) => ({ apiName: m.apiName, displayName: m.displayName })),
  };
}

/** The SDK's source for this model, at this Silo's address, for this organisation. */
export function typescriptSdk(model: Model, at: { origin: string; organisationId: string; generatedAt: string }): string {
  const typeName = (id: string) => model.objectTypes.find((t) => t.id === id)?.apiName;
  const union = (names: string[]) => (names.length === 0 ? 'never' : names.map(quote).join(' | '));
  const types = model.objectTypes.map((t) => [
    `  /** ${comment(t.displayName)}${t.description ? `: ${comment(t.description)}` : ''} */`,
    `  ${quote(t.apiName)}: {`,
    ...t.properties.map((p) => `    /** ${comment(p.displayName)}${p.description ? `: ${comment(p.description)}` : ''} */\n    ${quote(p.apiName)}: ${tsType(p.dataType)} | null;`),
    '  };',
  ].join('\n')).join('\n');
  const links = model.linkTypes.filter((l) => typeName(l.fromTypeId) !== undefined && typeName(l.toTypeId) !== undefined).map((l) => (
    `  ${quote(l.apiName)}: { from: ${quote(typeName(l.fromTypeId)!)}; to: ${quote(typeName(l.toTypeId)!)}; properties: {${(l.properties ?? []).map((p) => ` ${quote(p.apiName)}: ${tsType(p.dataType)} | null;`).join('')} } };`
  )).join('\n');
  const actions = model.actions.filter((a) => typeName(a.objectTypeId) !== undefined).map((a) => (
    `  /** ${comment(a.displayName)} */\n  ${quote(a.apiName)}: { objectType: ${quote(typeName(a.objectTypeId)!)}; parameters: {${a.parameters.map((p) => ` ${quote(p.name)}${p.required ? '' : '?'}: ${parameterType(p)};`).join('')} } };`
  )).join('\n');

  return `// Silo SDK, generated ${at.generatedAt} from the model (ontology version ${model.version}) as the person who downloaded it
// may see it. Regenerate it when the model changes: Settings, Automations, Use from code or an AI agent.
//
//   import { Silo } from './silo.ts';
//   const silo = new Silo({ clientId: '...', clientSecret: process.env.SILO_CLIENT_SECRET! });
//   const rated = await silo.objects('supplier', { where: [{ property: 'rating', op: 'gte', value: 4 }] });
//
// Every method is one of Silo's MCP tools, acting as the API client with the roles it holds: what it may not see is
// left out, and an Action is a proposal people approve, which can be followed and undone.
//
// As an MCP server for an AI agent (Claude Desktop, Claude Code): node silo.ts mcp, with SILO_CLIENT_ID and
// SILO_CLIENT_SECRET set (SILO_URL and SILO_ORGANISATION default to where this file came from).

export const SILO_URL = ${quote(at.origin)};
export const SILO_ORGANISATION = ${quote(at.organisationId)};

/** The object types, each with its properties as Silo returns them (null where there is no value). */
export interface ObjectTypes {
${types}
}
export type ObjectTypeName = keyof ObjectTypes;
export type PropertyOf<T extends ObjectTypeName> = keyof ObjectTypes[T] & string;

/** The links between them, with the link's own properties. */
export interface Links {
${links}
}
export type LinkName = keyof Links;

/** The Actions that may be proposed, each on its object type, with its parameters. */
export interface Actions {
${actions}
}
export type ActionName = keyof Actions;

/** The organisation's metrics. */
export type MetricName = ${union(model.metrics.map((m) => m.apiName))};
`
  + RUNTIME;
}

/** The client, the same for every model: what a generated SDK holds after its types. No backticks and no interpolation. */
const RUNTIME = `
export type FilterOp = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'in' | 'contains' | 'starts_with' | 'is_null' | 'is_not_null' | 'search';
export interface Filter<T extends ObjectTypeName> { property: PropertyOf<T>; op: FilterOp; value?: string | number | boolean | (string | number | boolean)[] }

/** A plan in the model's names, as Silo's own Ask writes them: nodes[0] is what it is about; hops follow links. */
export interface Plan {
  nodes: { objectType: ObjectTypeName; filters?: { property: string; op: FilterOp; value?: unknown }[] }[];
  hops?: { from: number; to: number; link: LinkName; route?: string; where?: { property: string; op: FilterOp; value?: unknown }[] }[];
  select?: { node: number; property: string }[];
  aggregate?: {
    groupBy?: { node: number; property: string }[];
    measures?: { fn: 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max'; node: number; property?: string; as: string }[];
    metrics?: { metric: MetricName; node: number }[];
  };
  sort?: { property?: string; measure?: string; direction: 'asc' | 'desc' }[];
  limit?: number;
}

/** A record an object is read from: what an Action on it names. */
export interface RecordRef { connectionId: string; reference: string }
export interface ObjectRow<T extends ObjectTypeName> { id: string; values: Partial<ObjectTypes[T]>; disputed?: string[]; records?: RecordRef[] }
export type Answer =
  | { kind: 'objects'; planId: string; total: number; shown: number; objects: ObjectRow<ObjectTypeName>[] }
  | { kind: 'groups'; planId: string; total: number; groups: Record<string, unknown>[] };

export interface ActionStatus {
  mutationId: string; status: string; risk: string; records: number; refused?: { stage: string | null; reason: string };
  approval?: { status: string; received: number; required: number; expiresAt: string }; applied?: number; receiptId?: string; undo: string;
}

export interface SiloOptions { clientId: string; clientSecret: string; url?: string; organisationId?: string; fetch?: typeof fetch }

/** A tool Silo refused (not permitted, not found, a plan it could not answer): its code and what it said. */
export class SiloError extends Error {
  code: string;
  details: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'SiloError';
    this.code = code;
    this.details = details;
  }
}

const PROTOCOL = '2025-11-25';

export class Silo {
  #options: Required<Omit<SiloOptions, 'fetch'>>;
  #fetch: typeof fetch;
  #token: string | undefined;
  #expires = 0;
  #next = 1;

  constructor(options: SiloOptions) {
    this.#options = { url: options.url ?? SILO_URL, organisationId: options.organisationId ?? SILO_ORGANISATION, clientId: options.clientId, clientSecret: options.clientSecret };
    this.#fetch = options.fetch ?? fetch;
  }

  /** An access session, exchanged again a minute before it ends (they last fifteen minutes at most). */
  async #session(fresh = false): Promise<string> {
    if (!fresh && this.#token !== undefined && Date.now() < this.#expires - 60_000) return this.#token;
    const res = await this.#fetch(this.#options.url + '/api/v1/api-clients/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organisationId: this.#options.organisationId, clientId: this.#options.clientId, clientSecret: this.#options.clientSecret }),
    });
    const body = await res.json() as { accessToken?: string; expiresAt?: string; error?: { code: string; message: string } };
    if (!res.ok || body.accessToken === undefined) throw new SiloError(body.error?.code ?? 'auth.client_invalid', body.error?.message ?? 'the session was refused (' + res.status + ')');
    this.#token = body.accessToken;
    this.#expires = Date.parse(body.expiresAt ?? '') || Date.now() + 5 * 60_000;
    return this.#token;
  }

  /** One MCP message to Silo, as it is: the reply, or undefined for a notification. */
  async mcp(message: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      const res = await this.#fetch(this.#options.url + '/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + (await this.#session(attempt > 0)), 'mcp-protocol-version': PROTOCOL },
        body: JSON.stringify(message),
      });
      if (res.status === 401 && attempt === 0) continue;
      if (res.status === 202) return undefined;
      const body = await res.json() as { error?: { code: string; message: string } };
      if (!res.ok && body.error !== undefined && typeof body.error.code === 'string') throw new SiloError(body.error.code, body.error.message);
      return body;
    }
  }

  /** One tool, by name: its structured result, or a SiloError where Silo refused. */
  async tool<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await this.mcp({ jsonrpc: '2.0', id: this.#next++, method: 'tools/call', params: { name, arguments: args } }) as
      { result?: { structuredContent?: unknown; content?: { text?: string }[]; isError?: boolean }; error?: { message: string } };
    if (reply.error !== undefined) throw new SiloError('mcp.error', reply.error.message);
    const out = (reply.result?.structuredContent ?? JSON.parse(reply.result?.content?.[0]?.text ?? 'null')) as Record<string, unknown>;
    if (reply.result?.isError) throw new SiloError(String(out?.['error'] ?? 'refused'), String(out?.['message'] ?? 'refused'), out?.['details']);
    return out as T;
  }

  /** The model as this client may see it. */
  describe(): Promise<unknown> { return this.tool('describe_model'); }

  /** An exact answer from a plan in the model's names. */
  query(plan: Plan): Promise<Answer> { return this.#answer(plan); }

  async #answer(plan: Plan): Promise<Answer> {
    const out = await this.tool<Record<string, unknown>>('query', { plan });
    if (out['kind'] === undefined) throw new SiloError(String((out['refusal'] as { code?: string } | undefined)?.code ?? out['outcome']), JSON.stringify(out['refusal'] ?? out['clarification']));
    return out as unknown as Answer;
  }

  /** The objects of one type meeting the filters, with the properties named. */
  async objects<T extends ObjectTypeName>(type: T, options: { where?: Filter<T>[]; select?: PropertyOf<T>[]; limit?: number } = {}): Promise<ObjectRow<T>[]> {
    const answer = await this.#answer({
      nodes: [{ objectType: type, ...(options.where === undefined ? {} : { filters: options.where }) }],
      ...(options.select === undefined ? {} : { select: options.select.map((property) => ({ node: 0, property })) }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    });
    return answer.kind === 'objects' ? answer.objects as ObjectRow<T>[] : [];
  }

  /** One object, live, with its links and the Actions available on it. */
  get<T extends ObjectTypeName>(type: T, id: string): Promise<{ id: string; objectType: T; properties: Partial<ObjectTypes[T]>; links: unknown[]; actions: ActionName[] }> {
    return this.tool('get_object', { objectType: type, id });
  }

  /** One object's history across systems, newest first: its systems' dates, observed changes, Actions and findings. */
  history<T extends ObjectTypeName>(type: T, id: string, limit?: number): Promise<{ outcome: string; entries?: unknown[]; sources?: unknown }> {
    return this.tool('object_history', { objectType: type, id, ...(limit === undefined ? {} : { limit }) });
  }

  /** A question in words, put to Silo's own AI (charged as a question). */
  ask(question: string): Promise<unknown> { return this.tool('ask', { question }); }

  search(text: string, type?: ObjectTypeName): Promise<unknown> { return this.tool('search', { text, ...(type === undefined ? {} : { objectType: type }) }); }

  metrics(names?: MetricName[]): Promise<{ computedAt: string; metrics: { name: MetricName; label: string; value?: number | null; target: number | null; meetsTarget?: boolean | null; notShown?: string }[] }> {
    return this.tool('measure_metrics', names === undefined ? {} : { metrics: names });
  }

  /** Propose an Action on records: checked, previewed and left for the people its policy names to approve. */
  propose<A extends ActionName>(action: A, records: RecordRef[], parameters: Actions[A]['parameters'], why?: string): Promise<ActionStatus> {
    return this.tool('propose_action', { action, records, parameters, ...(why === undefined ? {} : { why }) });
  }

  status(mutationId: string): Promise<ActionStatus> { return this.tool('action_status', { mutationId }); }

  undo(mutationId: string): Promise<{ revertId: string; status: string }> { return this.tool('undo_action', { mutationId }); }
}

/** A local MCP server over stdio: each line from the agent relayed to Silo, each reply written back as a line. */
export async function serveMcp(silo: Silo, input: AsyncIterable<string | Uint8Array>, write: (line: string) => void): Promise<void> {
  let buffered = '';
  const decoder = new TextDecoder();
  for await (const chunk of input) {
    buffered += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffered.indexOf('\\n')) >= 0) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      if (line === '') continue;
      let message: { id?: string | number };
      try {
        message = JSON.parse(line);
      } catch {
        write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } }));
        continue;
      }
      try {
        const reply = await silo.mcp(message);
        if (reply !== undefined) write(JSON.stringify(reply));
      } catch (error) {
        if (message.id !== undefined) write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: (error as Error).message } }));
      }
    }
  }
}

const env = (globalThis as { process?: { argv: string[]; env: Record<string, string | undefined>; stdin: AsyncIterable<Uint8Array>; stdout: { write(s: string): void }; exit(code: number): never } }).process;
if (env !== undefined && env.argv[2] === 'mcp' && /silo[^/\\\\]*\\.(ts|js|mjs)$/.test(env.argv[1] ?? '')) {
  const clientId = env.env['SILO_CLIENT_ID'];
  const clientSecret = env.env['SILO_CLIENT_SECRET'];
  if (clientId === undefined || clientSecret === undefined) {
    console.error('Set SILO_CLIENT_ID and SILO_CLIENT_SECRET (Settings, Automations) to run Silo as an MCP server.');
    env.exit(1);
  }
  const silo = new Silo({ clientId: clientId!, clientSecret: clientSecret!, url: env.env['SILO_URL'] ?? SILO_URL, organisationId: env.env['SILO_ORGANISATION'] ?? SILO_ORGANISATION });
  await serveMcp(silo, env.stdin, (line) => env.stdout.write(line + '\\n'));
}
`;
