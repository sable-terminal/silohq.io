// ENG-663: prompt caching where a later call repeats what is sent, and cached tokens metered at their own price.
//
// - Where a caller says its next rounds resend its first pages, the user text is cut just after them: the part before the
//   cut is the same text in every round, whatever notes follow, so the route can read it from its cache.
// - A call sent once marks nothing (a cache write costs more than reading the same text uncached).
// - Nothing the model reads changes: the parts joined are the text.
// - Input read from or written to the cache is priced at the route's cache prices where it names them.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ModelRoute } from '../../src/config/model.config.ts';
import { cacheParts } from '../../src/infra/modelProvider.infra.ts';
import { wholeWithin } from '../../src/services/connector-builder/model.service.ts';
import { costOf } from '../../src/services/model-gateway/ledger.service.ts';
import { assemblePrompt } from '../../src/services/model-gateway/prompt.service.ts';

const page = (n: number, size = 50) => ({ title: `Page ${n}`, text: `${'x'.repeat(size)} ${n}` });
const output = { name: 'Manifest', schema: { type: 'object' } };
const prompt = (documentation: { title: string; text: string }[], cache?: 'none' | { documentationPages: number }) => assemblePrompt({
  role: 'connector_generation', instructions: 'Write the manifest.', vocabulary: { documentation }, question: 'Write it.', output, cache,
});

describe('where the text is cut for the cache (ENG-663)', () => {
  test('just after the pages every round resends: the same text before the cut, whatever notes follow it', () => {
    const docs = [page(1), page(2), page(3)];
    const first = prompt(docs, { documentationPages: 3 });
    const correction = prompt([...docs, { title: 'The manifest you wrote', text: '{"objects":[]}' }], { documentationPages: 3 });
    const [a] = first.cacheAt!;
    const [b] = correction.cacheAt!;
    assert.ok(a !== undefined && b !== undefined);
    assert.equal(first.user.slice(0, a), correction.user.slice(0, b), 'the cached part is the same in both rounds');
    assert.ok(first.user.slice(0, a).endsWith('3"}'), 'it ends with the third page');
    assert.ok(correction.user.slice(b).startsWith(',{"text":"{\\"objects'), 'the notes follow the cut');
    // Fewer pages than the round resends: the first of them.
    const [c] = prompt([...docs, page(4)], { documentationPages: 2 }).cacheAt!;
    assert.ok(prompt([...docs, page(4)], { documentationPages: 2 }).user.slice(0, c).endsWith('2"}'));
  });

  test('nothing for a call sent once, or where the pages are not all there; the hash is the text\'s alone', () => {
    assert.deepEqual(prompt([page(1)], 'none').cacheAt, []);
    assert.deepEqual(prompt([page(1)], { documentationPages: 2 }).cacheAt, []);
    assert.equal(prompt([page(1)]).cacheAt, undefined, 'no word from the caller: the route\'s own, before the question');
    assert.deepEqual(prompt([page(1)], 'none').hash, prompt([page(1)]).hash, 'the same text, the same prompt');
  });

  test('the parts the provider sends are the text unchanged, each but the last marked', () => {
    const user = 'Vocabulary: abc\n\nQuestion:\nWhy?';
    const parts = cacheParts(user, [5, 0, 5, user.length, 99]);
    assert.equal(parts.map((p) => p.text).join(''), user);
    assert.deepEqual(parts.map((p) => p.cache_control !== undefined), [true, false]);
    assert.deepEqual(cacheParts(user, []), [{ type: 'text', text: user }]);
  });

  test('the pages every round resends are those that fit whole, whatever a correction takes of the rest', () => {
    const pages = [page(1, 100), page(2, 100), page(3, 100)];
    const size = (p: { title: string; text: string }) => Buffer.byteLength(p.title) + Buffer.byteLength(p.text);
    assert.equal(wholeWithin(pages, size(pages[0]!) + size(pages[1]!)), 2);
    assert.equal(wholeWithin(pages, size(pages[0]!) + size(pages[1]!) - 1), 1, 'a page cut short is not resent the same');
    assert.equal(wholeWithin(pages, 0), 0);
  });
});

describe('cached input priced at its own price (ENG-663)', () => {
  const tokens = { inputTokens: 1_000_000, outputTokens: 100_000, thinkingTokens: 0, cacheReadTokens: 600_000, cacheWriteTokens: 100_000 };
  test('read and written at the route\'s cache prices; the rest at its input price', () => {
    const pricing = { inputPerMillion: '3.2', outputPerMillion: '16', cacheReadPerMillion: '0.16', cacheWritePerMillion: '4' } as ModelRoute['pricing'];
    // 300,000 plain at 3.2 (0.96) + 600,000 read at 0.16 (0.096) + 100,000 written at 4 (0.4) + 100,000 out at 16 (1.6).
    assert.equal(costOf(pricing, tokens), '3.05600000');
  });
  test('a route naming no cache prices prices every input token as before', () => {
    assert.equal(costOf({ inputPerMillion: '3.2', outputPerMillion: '16' } as ModelRoute['pricing'], tokens), '4.80000000');
    assert.equal(costOf({ inputPerMillion: '3.2', outputPerMillion: '16' } as ModelRoute['pricing'], { inputTokens: 1_000_000, outputTokens: 100_000, thinkingTokens: 0 }), '4.80000000');
  });
});
