// Terms and passages of document text (D313): what search compares, and the windows it shows.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { foldTerm, passagesOf, queryTerms, questionTerms, termsOf } from '../../src/utils/documentTerms.util.ts';

describe('terms', () => {
  test('letters and digits, case and accents folded, two to 64 characters, each once in the order first seen', () => {
    assert.deepEqual(termsOf('Café CAFE café, naïve 4 x 42 — Straße', 100).terms, ['cafe', 'naive', '42', 'straße']);
    assert.equal(foldTerm('Ångström'), 'angstrom');
    assert.deepEqual(termsOf('a'.repeat(65), 10).terms, [], 'longer than a word');
  });

  test('Chinese, Japanese and Korean as overlapping pairs, so a query meets a document without spaces', () => {
    assert.deepEqual(termsOf('合同期限', 10).terms, ['合同', '同期', '期限']);
    const doc = termsOf('本合同期限为三年', 100).terms;
    assert.ok(queryTerms('合同期限').every((t) => doc.includes(t)));
  });

  test('bounded: at most max distinct terms, and says so', () => {
    const out = termsOf(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '), 5);
    assert.deepEqual(out, { terms: ['w0', 'w1', 'w2', 'w3', 'w4'], truncated: true });
  });

  test('a question loses its common words', () => {
    assert.deepEqual(questionTerms('What is the renewal term of the supply contract?'), ['renewal', 'term', 'supply', 'contract']);
  });
});

describe('passages', () => {
  const pages = [
    { n: 1, label: 'Page 1', text: 'Introduction. This agreement is made between the parties.' },
    { n: 2, label: 'Page 2', text: `${'Filler words here. '.repeat(30)}The renewal term is three years.\nEither party may end the renewal by notice. ${'More filler. '.repeat(30)}` },
  ];

  test('the window holding the most of the terms, cut at words, lines joined, each term marked where it sits', () => {
    const [best] = passagesOf(pages, ['renewal', 'term'], { perFile: 2 });
    assert.equal(best!.label, 'Page 2');
    assert.ok(best!.text.length <= 400, `${best!.text.length}`);
    assert.ok(!best!.text.includes('\n'));
    assert.match(best!.text, /The renewal term is three years\. Either party/);
    assert.ok(/^\w/.test(best!.text) && /\w[.]?$/.test(best!.text.trim()), 'cut at word boundaries');
    const marked = best!.marks.map(([a, b]) => best!.text.slice(a, b).toLowerCase());
    assert.deepEqual([...new Set(marked)].sort(), ['renewal', 'term']);
  });

  test('accents and case folded when marking; no hits, no passages; at most perFile', () => {
    const [p] = passagesOf([{ n: 1, label: 'Document', text: 'Le CAFÉ est fermé.' }], ['cafe'], { perFile: 1 });
    assert.deepEqual(p!.marks.map(([a, b]) => p!.text.slice(a, b)), ['CAFÉ']);
    assert.deepEqual(passagesOf(pages, ['absent'], { perFile: 3 }), []);
    assert.equal(passagesOf(pages, ['the'], { perFile: 1 }).length, 1);
  });

  test('CJK pairs marked in place', () => {
    const [p] = passagesOf([{ n: 1, label: 'Document', text: '本合同期限为三年。' }], ['合同', '期限'], { perFile: 1 });
    assert.deepEqual(p!.marks.map(([a, b]) => p!.text.slice(a, b)), ['合同', '期限']);
  });
});
