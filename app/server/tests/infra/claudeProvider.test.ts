// Claude routes (D387): the model gateway's Claude provider through Anthropic's official SDK, against a stand-in for
// Anthropic's API that streams as it does. The task as the system prompt, the vocabulary and question as the message;
// the caller's schema as structured output where Claude takes it (constraints it does not take removed, every object
// closed), else in the instructions; the route's effort; server-side refusal fallbacks; the key read from its file,
// never anywhere else; failures as the gateway's own, by the SDK's typed errors. And the routes config: a Claude route
// never embeds or transcribes, Anthropic's API needs a key file, and a route that keeps data is for local testing only.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loadModelConfig, type ModelRoute } from '../../src/config/model.config.ts';
import { claudeSchema, createModelProvider } from '../../src/infra/modelProvider.infra.ts';
import { isAppError } from '../../src/utils/errors.util.ts';

let server: Server;
let url: string;
let dir: string;
const received: { path: string; headers: IncomingHttpHeaders; body: Record<string, any> }[] = [];
let reply: { status: number; text: string; stop: string; refuseFormat?: boolean } = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };

/** The stream Anthropic's API sends for one message: a thinking block, then the text, then the stop and usage. */
function events(text: string, stop: string): string {
  const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    event('message_start', { type: 'message_start', message: {
      id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1, cache_read_input_tokens: 30, cache_creation_input_tokens: 0 },
    } }),
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    ...[text.slice(0, 5), text.slice(5)].map((part) => event('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: part } })),
    event('content_block_stop', { type: 'content_block_stop', index: 1 }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 40 } }),
    event('message_stop', { type: 'message_stop' }),
  ].join('');
}

let stallNext = 0;
const stalled: { end(): void; destroyed: boolean }[] = [];

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'silo-claude-'));
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      received.push({ path: req.url ?? '', headers: req.headers, body });
      if (reply.refuseFormat === true && body.output_config?.format !== undefined) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Schemas contains too many optional parameters' } }));
        return;
      }
      if (reply.status !== 200) {
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
        return;
      }
      // D399: a request that stalls, sending nothing back, as a provider's occasionally does.
      if (stallNext > 0) {
        stallNext -= 1;
        stalled.push(res);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events(reply.text, reply.stop));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => {
  server?.close();
});

function routes(list: unknown[]): { routes: ModelRoute[] | undefined; problems: string[] } {
  const file = path.join(dir, `routes-${Math.random()}.json`);
  writeFileSync(file, JSON.stringify(list));
  const problems: string[] = [];
  return { routes: loadModelConfig({ MODEL_ROUTES_FILE: file }, problems)?.routes, problems };
}

function claudeRoute(extra: Record<string, unknown> = {}): ModelRoute {
  const key = path.join(dir, 'anthropic-api-key');
  writeFileSync(key, 'sk-ant-api03-test-key\n');
  const out = routes([{
    role: 'compile', provider: 'anthropic', endpoint: url, model: 'claude-opus-5-5', region: 'global', zeroRetention: false, localTesting: true,
    auth: { kind: 'api_key_file', file: key }, effort: 'medium', timeoutMs: 20_000, maxOutputTokens: 16_000, ...extra,
  }]);
  assert.deepEqual(out.problems, []);
  return out.routes![0]!;
}

const request = (schema: Record<string, unknown>) => ({
  system: 'Translate the question into a plan.', user: 'Vocabulary and question', output: { name: 'Plan', schema },
  maxOutputTokens: 16_000, signal: AbortSignal.timeout(20_000),
});

describe('Claude routes (D387)', () => {
  test('the task, the question, the schema as structured output, the effort, fallbacks on refusal, the key from its file', async () => {
    reply = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    const out = await provider.generate(request({
      $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object',
      properties: { answer: { type: 'string', maxLength: 10, minLength: 1 }, n: { type: 'integer', minimum: 0 } }, required: ['answer'],
    }));
    assert.deepEqual(out, { text: '{"answer":"yes"}', model: 'claude-opus-5-5', usage: { inputTokens: 150, outputTokens: 40, thinkingTokens: 0, cacheReadTokens: 30, cacheWriteTokens: 0 }, finish: 'stop' });
    const sent = received.at(-1)!;
    assert.equal(sent.path, '/v1/messages');
    assert.ok(sent.headers['x-api-key'] === 'sk-ant-api03-test-key' || sent.headers['authorization'] === 'Bearer sk-ant-api03-test-key', 'the key from its file');
    assert.match(String(sent.headers['anthropic-beta']), /server-side-fallback-2026-07-01/);
    assert.equal(sent.body.fallbacks, 'default');
    assert.equal(sent.body.model, 'claude-opus-5-5');
    assert.equal(sent.body.stream, true);
    assert.equal(sent.body.system, 'Translate the question into a plan.');
    assert.deepEqual(sent.body.messages, [{ role: 'user', content: [{ type: 'text', text: 'Vocabulary and question' }] }]);
    assert.equal(sent.body.output_config.effort, 'medium');
    assert.deepEqual(sent.body.output_config.format, {
      type: 'json_schema',
      schema: { type: 'object', properties: { answer: { type: 'string' }, n: { type: 'integer' } }, required: ['answer'], additionalProperties: false },
    });
    assert.equal(sent.body.thinking, undefined, 'the model\'s own thinking');
    assert.equal(sent.body.temperature, undefined);
  });

  test('the asker\'s effort (Ask\'s, as the person set it) before the route\'s own', async () => {
    reply = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
    await provider.generate({ ...request(schema), effort: 'high' });
    assert.equal(received.at(-1)!.body.output_config.effort, 'high');
    await provider.generate({ ...request(schema), effort: 'low' });
    assert.equal(received.at(-1)!.body.output_config.effort, 'low');
    await provider.generate(request(schema));
    assert.equal(received.at(-1)!.body.output_config.effort, 'medium', 'none given: the route\'s');
  });

  test('D399: a request that sends nothing back is sent again beside it; the first to answer is taken, the other let go', async () => {
    reply = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };
    stallNext = 1;
    const provider = createModelProvider(claudeRoute({ hedgeAfterMs: 200 }), { metadataHost: '127.0.0.1:1' });
    const before = received.length;
    const started = Date.now();
    const out = await provider.generate(request({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }));
    assert.equal(out.text, '{"answer":"yes"}');
    assert.equal(received.length - before, 2, 'the stalled request, then the same again');
    assert.ok(Date.now() - started < 5_000, 'never waiting out the stall');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(stalled.at(-1)!.destroyed, 'the stalled one let go');
  });

  test('D399: what precedes the question is cached, so the next question is not read from the start', async () => {
    reply = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    await provider.generate({ ...request({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }), user: 'Vocabulary: names\n\nCalendar:\n{}\n\nQuestion:\nHow many?' });
    assert.deepEqual(received.at(-1)!.body.messages[0].content, [
      { type: 'text', text: 'Vocabulary: names\n\nCalendar:\n{}', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Question:\nHow many?' },
    ]);
  });

  test('ENG-663: cut where the caller says, the text unchanged; nothing marked for a call sent once; cached tokens told apart', async () => {
    reply = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    const user = 'Vocabulary: pages\n\nQuestion:\nHow many?';
    const answered = await provider.generate({ ...request({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }), user, cacheAt: [17] });
    assert.deepEqual(received.at(-1)!.body.messages[0].content, [
      { type: 'text', text: 'Vocabulary: pages', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: '\n\nQuestion:\nHow many?' },
    ]);
    // The stream reports 120 uncached, 30 read from the cache, none written.
    assert.deepEqual(answered.usage, { inputTokens: 150, outputTokens: 40, thinkingTokens: 0, cacheReadTokens: 30, cacheWriteTokens: 0 });
    await provider.generate({ ...request({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }), user, cacheAt: [] });
    assert.deepEqual(received.at(-1)!.body.messages[0].content, [{ type: 'text', text: user }]);
  });

  test('a schema Claude does not take (a map of any keys) goes in the instructions, and the JSON is read from the text', async () => {
    reply = { status: 200, text: 'Here it is:\n```json\n{"headers":{"x":"1"}}\n```', stop: 'end_turn' };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    const schema = { type: 'object', properties: { headers: { type: 'object', additionalProperties: { type: 'string' } } } };
    assert.equal(claudeSchema(schema), undefined);
    const out = await provider.generate(request(schema));
    assert.equal(out.text, '{"headers":{"x":"1"}}');
    const sent = received.at(-1)!;
    assert.equal(sent.body.output_config.format, undefined);
    assert.match(sent.body.system, /Answer with one JSON value matching this JSON Schema/);
  });

  test('a schema Anthropic will not compile (too many optional fields) is sent again in the instructions, and so from then on; oneOf as anyOf', async () => {
    reply = { status: 200, text: '{"outcome":"reply","text":"Hi"}', stop: 'end_turn', refuseFormat: true };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    const schema = { oneOf: [{ type: 'object', properties: { outcome: { const: 'reply' }, text: { type: 'string' } } }, { type: 'object', properties: { outcome: { const: 'plan' } } }] };
    assert.deepEqual(Object.keys(claudeSchema(schema)!), ['anyOf'], 'a discriminated union as anyOf');
    const before = received.length;
    assert.equal((await provider.generate(request(schema))).text, '{"outcome":"reply","text":"Hi"}');
    assert.equal(received.length, before + 2, 'refused, then sent again');
    assert.equal(received.at(-1)!.body.output_config.format, undefined);
    assert.match(received.at(-1)!.body.system, /matching this JSON Schema/);
    await provider.generate(request(schema));
    assert.equal(received.length, before + 3, 'remembered: in the instructions at once');
  });

  test('a recursive schema is not structured output; a refusal is filtered; refused credentials are the gateway\'s own error', async () => {
    assert.equal(claudeSchema({ $ref: '#/$defs/v', $defs: { v: { anyOf: [{ type: 'string' }, { type: 'array', items: { $ref: '#/$defs/v' } }] } } }), undefined);
    reply = { status: 200, text: '{}', stop: 'refusal' };
    const provider = createModelProvider(claudeRoute(), { metadataHost: '127.0.0.1:1' });
    assert.equal((await provider.generate(request({ type: 'object', properties: {} }))).finish, 'filtered');
    reply = { status: 401, text: '', stop: 'end_turn' };
    await assert.rejects(provider.generate(request({ type: 'object', properties: {} })), (e: unknown) => isAppError(e) && e.code === 'model.provider_auth');
    await assert.rejects(provider.embed({ texts: ['x'], task: 'query', signal: AbortSignal.timeout(1000) }), (e: unknown) => isAppError(e) && e.code === 'config.model.role');
  });

  test('ENG-868: Claude through Google Cloud is sent the Google token, never a key, for the project and workspace the route names', async () => {
    const metadata = createServer((req, res) => {
      if (req.url !== '/computeMetadata/v1/instance/service-accounts/default/token') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'google-token-1', expires_in: 3600, token_type: 'Bearer' }));
    });
    await new Promise<void>((resolve) => metadata.listen(0, '127.0.0.1', resolve));
    // The derived address is Google's; the client's own setting points it here.
    process.env['ANTHROPIC_GOOGLE_CLOUD_BASE_URL'] = url;
    try {
      reply = { status: 200, text: '{"answer":"yes"}', stop: 'end_turn' };
      const out = routes([{
        role: 'compile', provider: 'google_cloud_claude', endpoint: 'https://claude.googleapis.com', model: 'claude-opus-5-5', region: 'global',
        project: 'silo-507520', workspaceId: 'wrkspc_01Test', zeroRetention: false, localTesting: true, auth: { kind: 'workload_identity' },
        effort: 'low', timeoutMs: 20_000, maxOutputTokens: 16_000,
      }]);
      assert.deepEqual(out.problems, []);
      const before = received.length;
      const provider = createModelProvider(out.routes![0]!, { metadataHost: `127.0.0.1:${(metadata.address() as { port: number }).port}` });
      const answer = await provider.generate(request({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }));
      assert.equal(answer.text, '{"answer":"yes"}');
      const sent = received[before]!;
      assert.match(sent.path, /\/v1\/messages$/);
      assert.equal(sent.headers['authorization'], 'Bearer google-token-1');
      assert.equal(sent.headers['x-api-key'], undefined, 'never an API key');
      assert.equal(sent.headers['anthropic-workspace-id'], undefined, 'the workspace is in the address, never a header');
      assert.equal(sent.body.model, 'claude-opus-5-5');
      assert.equal(sent.body.output_config.effort, 'low');
      assert.equal(sent.body.fallbacks, undefined);
    } finally {
      delete process.env['ANTHROPIC_GOOGLE_CLOUD_BASE_URL'];
      metadata.close();
    }
  });

  test('routes: never embedding or transcription, a key file for Anthropic\'s API, a project for Claude on Vertex AI', () => {
    const base = { provider: 'anthropic', endpoint: url, model: 'claude-opus-5-5', region: 'global', zeroRetention: false, localTesting: true, auth: { kind: 'api_key_file', file: '/k' } };
    assert.ok(routes([{ ...base, role: 'embedding' }]).problems.some((p) => /Claude generates/.test(p)));
    assert.ok(routes([{ ...base, role: 'compile', auth: { kind: 'none' } }]).problems.some((p) => /API key read from a file/.test(p)));
    assert.ok(routes([{ ...base, role: 'compile', provider: 'vertex_claude', auth: { kind: 'workload_identity' } }]).problems.some((p) => /names its project/.test(p)));
    assert.ok(routes([{ ...base, role: 'compile', provider: 'vertex_ai', effort: 'high' }]).problems.some((p) => /effort is for Claude routes/.test(p)));
    // ENG-868: Claude through Google Cloud names its project and workspace, and is reached with the Google credentials.
    const google = { ...base, role: 'compile', provider: 'google_cloud_claude', project: 'silo-507520', auth: { kind: 'workload_identity' } };
    assert.ok(routes([google]).problems.some((p) => /names its project and Claude workspace/.test(p)));
    assert.ok(routes([{ ...google, workspaceId: 'wrkspc_01Test', auth: base.auth }]).problems.some((p) => /Google credentials/.test(p)));
    assert.ok(routes([{ ...base, role: 'compile', workspaceId: 'wrkspc_01Test' }]).problems.some((p) => /Claude workspace is for routes/.test(p)));
    assert.deepEqual(routes([{ ...google, workspaceId: 'wrkspc_01Test' }]).problems, []);
  });
});
