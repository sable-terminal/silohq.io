// The manifest as the builder's model writes it (D364): a REST manifest, every key, list and
// choice typed, so the model's service holds it to the shape while it writes and nothing is
// escaped twice. Maps become lists of name and value (no open-ended object), anything optional is
// null, and a request body is JSON text. toManifestDocument turns it into the manifest Silo checks
// and keeps; toWritten turns a manifest back, for a later round's "the manifest you wrote".
//
// D430: auth is a list, every way the documentation gives to sign in, each named and said in a
// sentence; where there are several, the manifest offers them all (authOptions) and the person
// chooses one for each connection.

import { z } from 'zod';
import { AUTH_STRATEGIES, FIELD_TYPES, FILTER_OPS, type Manifest } from '../../contracts/connect/manifest.contract.ts';
import { usedParameters } from '../connect-registry/parameters.service.ts';

const text = (max: number) => z.string().max(max);
const pairs = z.array(z.strictObject({ name: text(200), value: text(4_096) })).max(50);
const request = z.strictObject({
  method: z.enum(['GET', 'POST']),
  path: text(2_048),
  query: pairs,
  headers: pairs,
  /** A POST's JSON body, as JSON text; null for none. */
  body: text(20_000).nullable(),
});
const paging = z.strictObject({ next: text(4_000), maxPages: z.int().min(1).max(10_000) });

/** D433: how Silo makes what a way of signing in needs at the provider with the provider's own command-line tool. */
export const writtenProvision = z.strictObject({
  tool: z.strictObject({ package: text(214), version: text(64), bin: text(64) }),
  signIn: z.array(z.strictObject({ name: text(63), label: text(200), env: text(64), hint: text(500).nullable() })).max(4),
  hosts: z.array(text(253)).max(10),
  steps: z.array(z.strictObject({
    kind: z.enum(['run', 'file']), argv: z.array(text(1_000)).max(40), cwd: text(200).nullable(), path: text(200).nullable(), text: text(64_000).nullable(),
  })).max(12),
  results: z.array(z.strictObject({ into: z.enum(['field', 'client_id', 'client_secret']), field: text(63).nullable(), step: z.int().min(0).max(11), path: text(200) })).max(6),
  ask: z.array(z.strictObject({ into: z.enum(['field', 'client_id', 'client_secret']), field: text(63).nullable(), where: text(500) })).max(4),
});
export type WrittenProvision = z.infer<typeof writtenProvision>;

/**
 * D439: how an object's records are written many at a time through the system's own bulk interface (manifest
 * writes.bulk), as the bulk writer writes it: every key present, null where it does not apply, expressions as text.
 */
const bulkRequest = z.strictObject({ method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), path: text(2_048), query: pairs, headers: pairs });
export const writtenBulk = z.strictObject({
  object: text(63),
  operations: z.array(z.enum(['create', 'upsert', 'update'])).max(3),
  size: z.int().min(2).max(150_000),
  batch: z.strictObject({ request: bulkRequest, body: text(8_000), result: text(8_000) }).nullable(),
  job: z.strictObject({
    create: z.strictObject({ request: bulkRequest, body: text(8_000).nullable(), id: text(2_000) }),
    upload: z.strictObject({
      request: bulkRequest, format: z.enum(['csv', 'ndjson']), ref: text(63),
      /** A field's column as the system names it, where not the field's own name. */
      names: z.array(z.strictObject({ field: text(63), column: text(200) })).max(500),
    }),
    close: z.strictObject({ request: bulkRequest, body: text(8_000).nullable() }).nullable(),
    wait: z.strictObject({ request: bulkRequest, done: text(2_000), failed: text(2_000).nullable(), intervalSeconds: z.int().min(1).max(300) }),
    results: z.array(z.strictObject({ request: bulkRequest, format: z.enum(['csv', 'json']), records: text(8_000) })).max(4),
  }).nullable(),
});
export type WrittenBulk = z.infer<typeof writtenBulk>;

/** D439: a bulk write as the manifest holds it, from what the bulk writer wrote. */
export function bulkOf(b: WrittenBulk): Record<string, unknown> {
  const req = (r: z.infer<typeof bulkRequest>) => ({ method: r.method, path: r.path, query: map(r.query), headers: map(r.headers) });
  const body = (t: string | null) => (t === null || t.trim() === '' ? {} : { body: jsonata(t) });
  return {
    operations: b.operations, size: b.size,
    ...(b.batch !== null ? { batch: { request: req(b.batch.request), body: jsonata(b.batch.body), result: jsonata(b.batch.result) } } : {}),
    ...(b.job !== null ? {
      job: {
        create: { request: req(b.job.create.request), ...body(b.job.create.body), id: jsonata(b.job.create.id) },
        upload: {
          request: req(b.job.upload.request), format: b.job.upload.format, ref: b.job.upload.ref,
          ...(b.job.upload.names.length === 0 ? {} : { names: Object.fromEntries(b.job.upload.names.map((n) => [n.field, n.column])) }),
        },
        ...(b.job.close === null ? {} : { close: { request: req(b.job.close.request), ...body(b.job.close.body) } }),
        wait: { request: req(b.job.wait.request), done: { cel: b.job.wait.done }, ...(b.job.wait.failed === null || b.job.wait.failed.trim() === '' ? {} : { failed: { cel: b.job.wait.failed } }),
          intervalSeconds: b.job.wait.intervalSeconds },
        results: b.job.results.map((r) => ({ request: req(r.request), format: r.format, records: jsonata(r.records) })),
      },
    } : {}),
  };
}

/**
 * D440: how an object's records are created, changed and removed one at a time (manifest writes.create, update,
 * updateFull, delete), as the writes writer writes them from the system's pages: every key present, null where the pages
 * show none, expressions as text.
 */
const writeRequest = z.strictObject({ method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']), path: text(2_048), query: pairs, headers: pairs });
export const writtenWrites = z.strictObject({
  object: text(63),
  /** The request creating one record; body: JSONata over its values giving the request's JSON body; result: JSONata over the response giving its identifier. */
  create: z.strictObject({ request: writeRequest, body: text(8_000).nullable(), result: text(2_000).nullable() }).nullable(),
  /** The request changing one record ({identifier} in its path); full where the system replaces the whole record with what is sent. */
  update: z.strictObject({ request: writeRequest, body: text(8_000).nullable(), full: z.boolean() }).nullable(),
  /** The request removing one record ({identifier} in its path). */
  delete: z.strictObject({ request: writeRequest }).nullable(),
});
export type WrittenWrites = z.infer<typeof writtenWrites>;

/** D440: an object's writes as the manifest holds them, from what the writes writer wrote (only those it wrote). */
export function objectWritesOf(w: WrittenWrites): Record<string, unknown> {
  const req = (r: z.infer<typeof writeRequest>) => ({ method: r.method, path: r.path, query: map(r.query), headers: map(r.headers) });
  const body = (t: string | null) => (t === null || t.trim() === '' ? {} : { body: jsonata(t) });
  return {
    ...(w.create === null ? {} : { create: { request: req(w.create.request), ...body(w.create.body), ...(w.create.result === null || w.create.result.trim() === '' ? {} : { result: jsonata(w.create.result) }) } }),
    ...(w.update === null ? {} : { [w.update.full ? 'updateFull' : 'update']: { request: req(w.update.request), ...body(w.update.body) } }),
    ...(w.delete === null ? {} : { delete: { request: req(w.delete.request) } }),
  };
}

export const writtenManifest = z.strictObject({
  baseUrl: text(500),
  params: z.array(z.strictObject({ name: text(63), label: text(200), required: z.boolean() })).max(20),
  auth: z.array(z.strictObject({
    /** D430: the way's name, lower snake case ("oauth_app", "access_token"), its label and what it takes. */
    name: text(63),
    label: text(200),
    about: text(300),
    strategy: z.enum(AUTH_STRATEGIES),
    fields: z.array(z.strictObject({
      name: text(63), kind: z.enum(['secret', 'public']), label: text(200),
      role: z.enum(['username', 'password', 'token', 'api_key', 'client_id', 'client_secret', 'private_key', 'passphrase', 'otp_secret', 'other']),
      location: z.enum(['header', 'query', 'none']), key: text(100).nullable(), prefix: text(40).nullable(),
    })).max(20),
    authorise: text(2_000).nullable(),
    token: text(2_000).nullable(),
    revoke: text(2_000).nullable(),
    scopes: z.array(text(200)).max(100),
    clientAuthentication: z.enum(['client_secret_basic', 'client_secret_post']),
    refreshTokens: z.boolean(),
    /** strategy expression: CEL giving { headers, query }. */
    sign: text(4_000).nullable(),
    /** strategy jwt_bearer: grant or assertion, and CEL giving the claims. */
    jwt: z.strictObject({ use: z.enum(['assertion', 'grant']), claims: text(4_000) }).nullable(),
    /** D433: how Silo makes what this way needs at the provider with its own command-line tool, or null. */
    provision: writtenProvision.nullable(),
  })).min(1).max(6),
  objects: z.array(z.strictObject({
    name: text(63),
    label: text(200).nullable(),
    identifier: z.array(text(63)).min(1).max(8),
    fields: z.array(z.strictObject({
      name: text(63), type: z.enum(FIELD_TYPES), path: text(500).nullable(),
      /** JSONata over the record, where the value is computed rather than found at a path. */
      value: text(8_000).nullable(),
    })).max(300),
    request,
    /** JSONata over the response body giving the records. */
    records: text(8_000),
    paging: paging.nullable(),
    setup: z.array(z.strictObject({
      name: text(63), request, patch: text(4_000).nullable(), value: text(8_000),
      until: z.strictObject({ ready: text(4_000), intervalSeconds: z.int().min(1).max(300), maxAttempts: z.int().min(1).max(1_000) }).nullable(),
    })).max(10),
    /** CEL over params and vars changing the first request. */
    patch: text(4_000).nullable(),
    each: z.array(z.strictObject({
      request, patch: text(4_000).nullable(), paging: paging.nullable(), merge: text(8_000), onMissing: z.enum(['drop', 'fail']),
    })).max(5),
    code: z.strictObject({ language: z.enum(['typescript', 'python']), source: text(100_000) }).nullable(),
    filters: z.array(z.strictObject({ field: text(63), ops: z.array(z.enum(FILTER_OPS)).min(1).max(8), patch: text(4_000).nullable() })).max(50),
    sort: z.array(z.strictObject({ field: text(63), patch: text(4_000).nullable() })).max(20),
    limit: text(4_000).nullable(),
    relationships: z.array(z.strictObject({
      field: text(63), targetObject: text(63), targetField: text(63), kind: z.enum(['foreign_key', 'reference', 'parent']),
    })).max(50),
  })).min(1).max(50),
  errors: z.array(z.strictObject({
    when: text(4_000),
    meaning: z.enum(['auth', 'rate_limit', 'not_found', 'upstream', 'bounds', 'conflict', 'validation']),
    retryAfter: text(4_000).nullable(),
  })).max(20),
  requestsPerSecond: z.number().positive().max(10_000).nullable(),
  maxConcurrent: z.int().min(1).max(64).nullable(),
});
export type WrittenManifest = z.infer<typeof writtenManifest>;

const map = (list: readonly { name: string; value: string }[]): Record<string, string> => Object.fromEntries(list.map((p) => [p.name, p.value]));
const cel = (source: string | null) => (source === null || source.trim() === '' ? undefined : { cel: source });
const jsonata = (source: string) => ({ jsonata: source });

function toRequest(r: z.infer<typeof request>): Record<string, unknown> | { invalidBody: true } {
  let body: unknown;
  if (r.body !== null && r.body.trim() !== '') {
    try {
      body = JSON.parse(r.body);
    } catch {
      return { invalidBody: true };
    }
  }
  return { method: r.method, path: r.path, query: map(r.query), headers: map(r.headers), ...(body === undefined ? {} : { body }) };
}

type WrittenAuth = WrittenManifest['auth'][number];

/** One way of signing in as the manifest holds it. */
function authOf(a: WrittenAuth): Record<string, unknown> {
  const endpoints = Object.fromEntries(([['authorise', a.authorise], ['token', a.token], ['revoke', a.revoke]] as const).filter(([, v]) => v !== null && v !== ''));
  return {
    strategy: a.strategy,
    fields: a.fields.map((f) => ({ name: f.name, kind: f.kind, label: f.label, role: f.role, location: f.location, ...(f.key === null ? {} : { key: f.key }), ...(f.prefix === null ? {} : { prefix: f.prefix }) })),
    ...(Object.keys(endpoints).length === 0 ? {} : { endpoints }),
    scopes: a.scopes,
    clientAuthentication: a.clientAuthentication,
    ...(a.refreshTokens ? { refresh: { mode: 'refresh_token' } } : {}),
    ...(a.sign === null ? {} : { sign: { cel: a.sign } }),
    ...(a.jwt === null ? {} : { jwt: { use: a.jwt.use, claims: { cel: a.jwt.claims } } }),
    ...(a.provision === null ? {} : { provision: provisionOf(a.provision) }),
  };
}

/** D433: the setup steps as the manifest holds them. */
export function provisionOf(p: WrittenProvision): Record<string, unknown> {
  return {
    tool: p.tool,
    signIn: p.signIn.map((f) => ({ name: f.name, label: f.label, env: f.env, ...(f.hint === null ? {} : { hint: f.hint }) })),
    hosts: p.hosts,
    steps: p.steps.map((x) => (x.kind === 'file' ? { kind: 'file', path: x.path ?? '', text: x.text ?? '' } : { kind: 'run', argv: x.argv, ...(x.cwd === null ? {} : { cwd: x.cwd }) })),
    results: p.results.map((r) => ({ into: r.into, ...(r.field === null ? {} : { field: r.field }), from: { step: r.step, path: r.path } })),
    ask: p.ask.map((r) => ({ into: r.into, ...(r.field === null ? {} : { field: r.field }), where: r.where })),
  };
}

/** The manifest Silo checks, from what the model wrote; a body that is not JSON is named for the next round. */
export function toManifestDocument(w: WrittenManifest, identity: { name: string; provider: string; version: string }): { document: Record<string, unknown>; issues: string[] } {
  const issues: string[] = [];
  const req = (r: z.infer<typeof request>, at: string) => {
    const out = toRequest(r);
    if ('invalidBody' in out) {
      issues.push(`${at}.body: not JSON`);
      return { method: r.method, path: r.path, query: map(r.query), headers: map(r.headers) };
    }
    return out;
  };
  const ways = w.auth.map((a) => ({ name: a.name, label: a.label, about: a.about, auth: authOf(a) }));
  const document: Record<string, unknown> = {
    schemaVersion: '1',
    identity,
    transport: { viaAgent: false, baseUrl: w.baseUrl },
    protocol: { kind: 'rest' },
    params: w.params,
    auth: ways[0]!.auth,
    // D430: several ways, all offered; the first is auth itself, so a reader knowing no choice reads a whole manifest.
    ...(ways.length > 1 ? { authOptions: ways } : {}),
    objects: w.objects.map((o, i) => ({
      name: o.name,
      ...(o.label === null ? {} : { label: o.label }),
      identifier: o.identifier,
      fields: o.fields.map((f) => ({
        name: f.name, type: f.type, ...(f.value !== null && f.value.trim() !== '' ? { value: jsonata(f.value) } : f.path !== null && f.path !== '' ? { path: f.path } : {}),
      })),
      source: {
        kind: 'rest',
        request: req(o.request, `objects.${i}.request`),
        records: jsonata(o.records),
        ...(o.paging === null ? {} : { paging: { next: { cel: o.paging.next }, maxPages: o.paging.maxPages } }),
        setup: o.setup.map((s, j) => ({
          name: s.name, request: req(s.request, `objects.${i}.setup.${j}.request`), value: jsonata(s.value),
          ...(cel(s.patch) === undefined ? {} : { patch: cel(s.patch) }),
          ...(s.until === null ? {} : { until: { ready: { cel: s.until.ready }, intervalSeconds: s.until.intervalSeconds, maxAttempts: s.until.maxAttempts } }),
        })),
        ...(cel(o.patch) === undefined ? {} : { patch: cel(o.patch) }),
        each: o.each.map((e, j) => ({
          request: req(e.request, `objects.${i}.each.${j}.request`), merge: jsonata(e.merge), onMissing: e.onMissing,
          ...(cel(e.patch) === undefined ? {} : { patch: cel(e.patch) }),
          ...(e.paging === null ? {} : { paging: { next: { cel: e.paging.next }, maxPages: e.paging.maxPages } }),
        })),
        ...(o.code === null ? {} : { code: { language: o.code.language, source: o.code.source } }),
      },
      pushdown: {
        filters: o.filters.map((f) => ({ field: f.field, ops: f.ops, ...(cel(f.patch) === undefined ? {} : { patch: cel(f.patch) }) })),
        sort: o.sort.map((s) => ({ field: s.field, ...(cel(s.patch) === undefined ? {} : { patch: cel(s.patch) }) })),
        ...(o.limit === null ? {} : { limit: { patch: { cel: o.limit } } }),
      },
      relationships: o.relationships,
    })),
    errors: { classify: w.errors.map((e) => ({ when: { cel: e.when }, meaning: e.meaning, ...(cel(e.retryAfter) === undefined ? {} : { retryAfter: cel(e.retryAfter) }) })) },
    limits: { maxAttempts: 3, ...(w.requestsPerSecond === null ? {} : { requestsPerSecond: w.requestsPerSecond }), ...(w.maxConcurrent === null ? {} : { maxConcurrent: w.maxConcurrent }) },
  };
  // A setting the model declared that nothing reads (the address it was given already in baseUrl) is not asked for.
  const used = usedParameters(document as never);
  document['params'] = w.params.filter((p) => used.has(p.name));
  return { document, issues };
}

const pairsOf = (record: Readonly<Record<string, string | number | boolean>>) => Object.entries(record).map(([name, value]) => ({ name, value: String(value) }));
const requestOf = (r: { method: string; path: string; query: Readonly<Record<string, string | number | boolean>>; headers: Readonly<Record<string, string>>; body?: unknown }) => ({
  method: (r.method === 'POST' ? 'POST' : 'GET') as 'GET' | 'POST', path: r.path, query: pairsOf(r.query), headers: pairsOf(r.headers),
  body: r.body === undefined ? null : JSON.stringify(r.body),
});

/** A manifest as the model writes one: what a later round is told it wrote. REST objects only. */
export function toWritten(m: Manifest): WrittenManifest {
  return {
    baseUrl: m.transport.baseUrl ?? '',
    params: m.params.map((p) => ({ name: p.name, label: p.label, required: p.required })),
    auth: (m.authOptions ?? [{ name: 'sign_in', label: 'Sign in', about: '', auth: m.auth }]).map((o) => ({
      name: o.name, label: o.label, about: o.about,
      strategy: o.auth.strategy,
      fields: o.auth.fields.map((f) => ({ name: f.name, kind: f.kind, label: f.label, role: f.role, location: f.location, key: f.key ?? null, prefix: f.prefix ?? null })),
      authorise: o.auth.endpoints?.authorise ?? null, token: o.auth.endpoints?.token ?? null, revoke: o.auth.endpoints?.revoke ?? null,
      scopes: o.auth.scopes, clientAuthentication: o.auth.clientAuthentication, refreshTokens: o.auth.refresh?.mode === 'refresh_token',
      sign: o.auth.sign?.cel ?? null, jwt: o.auth.jwt === undefined ? null : { use: o.auth.jwt.use, claims: o.auth.jwt.claims.cel },
      provision: o.auth.provision === undefined ? null : {
        tool: o.auth.provision.tool,
        signIn: o.auth.provision.signIn.map((f) => ({ name: f.name, label: f.label, env: f.env, hint: f.hint ?? null })),
        hosts: o.auth.provision.hosts,
        steps: o.auth.provision.steps.map((x) => (x.kind === 'file' ? { kind: 'file' as const, argv: [], cwd: null, path: x.path, text: x.text }
          : { kind: 'run' as const, argv: x.argv, cwd: x.cwd ?? null, path: null, text: null })),
        results: o.auth.provision.results.map((r) => ({ into: r.into, field: r.field ?? null, step: r.from.step, path: r.from.path })),
        ask: o.auth.provision.ask.map((r) => ({ into: r.into, field: r.field ?? null, where: r.where })),
      },
    })),
    objects: m.objects.flatMap((o) => {
      if (o.source.kind !== 'rest') return [];
      const s = o.source;
      return [{
        name: o.name, label: o.label ?? null, identifier: o.identifier,
        fields: o.fields.map((f) => ({ name: f.name, type: f.type, path: f.path ?? null, value: f.value?.jsonata ?? null })),
        request: requestOf(s.request), records: s.records.jsonata,
        paging: s.paging === undefined ? null : { next: s.paging.next.cel, maxPages: s.paging.maxPages },
        setup: s.setup.map((x) => ({
          name: x.name, request: requestOf(x.request), patch: x.patch?.cel ?? null, value: x.value.jsonata,
          until: x.until === undefined ? null : { ready: x.until.ready.cel, intervalSeconds: x.until.intervalSeconds, maxAttempts: x.until.maxAttempts },
        })),
        patch: s.patch?.cel ?? null,
        each: s.each.map((e) => ({
          request: requestOf(e.request), patch: e.patch?.cel ?? null, paging: e.paging === undefined ? null : { next: e.paging.next.cel, maxPages: e.paging.maxPages },
          merge: e.merge.jsonata, onMissing: e.onMissing,
        })),
        code: s.code === undefined ? null : { language: s.code.language, source: s.code.source },
        filters: o.pushdown.filters.map((f) => ({ field: f.field, ops: f.ops, patch: f.patch?.cel ?? null })),
        sort: o.pushdown.sort.map((x) => ({ field: x.field, patch: x.patch?.cel ?? null })),
        limit: o.pushdown.limit?.patch?.cel ?? null,
        relationships: o.relationships.map((r) => ({ field: r.field, targetObject: r.targetObject, targetField: r.targetField, kind: r.kind })),
      }];
    }),
    errors: m.errors.classify.map((e) => ({ when: e.when.cel, meaning: e.meaning, retryAfter: e.retryAfter?.cel ?? null })),
    requestsPerSecond: m.limits.requestsPerSecond ?? null,
    maxConcurrent: m.limits.maxConcurrent ?? null,
  };
}
