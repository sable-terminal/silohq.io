// Clause comparison (D314): a contract split into clauses as people number them, each aligned to
// its standard clause and compared word by word; missing, changed and added clauses told apart.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compareClauses, likeness, splitClauses, wordDiff, type StandardClause } from '../../src/utils/clauses.util.ts';

const page = (text: string, n = 1) => ({ n, label: `Page ${n}`, text });

const LIBRARY: StandardClause[] = [
  { key: 'term', title: 'Term', text: 'This agreement starts on the effective date and lasts for three years.', required: true },
  { key: 'payment', title: 'Payment', text: 'The customer pays each invoice within 30 days of receiving it.', required: true },
  { key: 'liability', title: 'Limitation of liability', text: 'Neither party is liable for indirect or consequential loss.', required: true },
  { key: 'notices', title: 'Notices', text: 'Notices are given in writing to the addresses above.', required: false },
];

describe('splitting', () => {
  test('numbered clauses, their sub-clauses inside them, the preamble before the first', () => {
    const clauses = splitClauses([page('SUPPLY AGREEMENT\nBetween Acme and Globex.\n1. Term\nThis agreement starts on the effective date.\n1.1 It may be renewed.\n2. Payment\nWithin 30 days.')]);
    assert.deepEqual(clauses.map((c) => [c.number, c.heading, c.preamble]), [[null, '', true], ['1', 'Term', false], ['2', 'Payment', false]]);
    assert.match(clauses[1]!.text, /It may be renewed/, 'the sub-clause is part of its clause');
  });

  test('"Clause 4", "Section 4.2", "Article IV", across pages; a sentence starting with a figure is not a heading', () => {
    const clauses = splitClauses([page('Article I Definitions\nWords have meanings.\n30 days is a month here.'), page('Article II Term\nThree years.', 2)]);
    assert.deepEqual(clauses.filter((c) => !c.preamble).map((c) => [c.number, c.heading, c.page]), [['I', 'Definitions', 1], ['II', 'Term', 2]]);
    assert.match(clauses[0]!.text, /30 days is a month here/);
    const sections = splitClauses([page('Section 4.1 Scope\nAll goods.\nSection 4.2 Delivery\nTo the site.')]);
    assert.deepEqual(sections.filter((c) => !c.preamble).map((c) => c.number), ['4.1', '4.2']);
  });

  test('a document numbered nowhere: headings in capitals', () => {
    const clauses = splitClauses([page('TERM\nThree years.\nPAYMENT TERMS\nThirty days.')]);
    assert.deepEqual(clauses.map((c) => c.heading), ['TERM', 'PAYMENT TERMS']);
  });
});

describe('word diff', () => {
  test('the shortest edit: punctuation, capitals and line breaks never count; a number always does', () => {
    assert.deepEqual(wordDiff('Pays within 30 days.', 'pays WITHIN\n30 days'), [{ op: 'same', text: 'pays WITHIN 30 days' }]);
    const diff = wordDiff('The customer pays each invoice within 30 days of receiving it.', 'The customer pays each invoice within 60 days of receiving it.')!;
    assert.deepEqual(diff.filter((d) => d.op !== 'same'), [{ op: 'removed', text: '30' }, { op: 'added', text: '60' }]);
    assert.ok(likeness(diff) > 0.9 && likeness(diff) < 1);
    assert.deepEqual(wordDiff('', ''), []);
    assert.deepEqual(wordDiff('a b', ''), [{ op: 'removed', text: 'a b' }]);
  });

  test('bounded: a clause too long to diff is undefined, never a slow answer', () => {
    assert.equal(wordDiff('word '.repeat(20_001), 'word'), undefined);
  });
});

describe('comparing to a library', () => {
  const contract = splitClauses([page([
    'MASTER SUPPLY AGREEMENT', 'Between Acme Ltd and Globex plc.',
    '1. Term', 'This agreement starts on the effective date and lasts for three years.',
    '2. Payment', 'The customer pays each invoice within 60 days of receiving it.',
    '3. Exclusivity', 'The customer buys these goods from no one else.',
  ].join('\n'))]);
  const results = compareClauses(contract, LIBRARY);

  test('each standard clause matched, changed or missing; each clause the library lacks, added; in the contract\'s order', () => {
    assert.deepEqual(results.map((r) => [r.kind, r.standard?.key ?? null, r.clause?.number ?? null]), [
      ['matched', 'term', '1'], ['changed', 'payment', '2'], ['added', null, '3'], ['missing', 'liability', null],
    ]);
  });

  test('a change says which words: the standard\'s removed, the contract\'s added', () => {
    const changed = results.find((r) => r.kind === 'changed')!;
    assert.deepEqual(changed.diff!.filter((d) => d.op !== 'same'), [{ op: 'removed', text: '30' }, { op: 'added', text: '60' }]);
    assert.ok(changed.similarity! > 0.9);
  });

  test('an optional clause missing is not raised; a tolerance lets small changes match; the preamble only where the library has one', () => {
    assert.equal(results.some((r) => r.standard?.key === 'notices'), false);
    const lenient = compareClauses(contract, LIBRARY, { changedBelow: 0.9 });
    assert.equal(lenient.find((r) => r.standard?.key === 'payment')!.kind, 'matched');
    assert.equal(results.some((r) => r.clause?.preamble === true), false);
  });

  test('aligned by what a clause says, whatever its number or heading', () => {
    const renumbered = splitClauses([page('7. Charges\nThe customer pays each invoice within 30 days of receiving it.\n9. Duration\nThis agreement starts on the effective date and lasts for three years.')]);
    const out = compareClauses(renumbered, LIBRARY.slice(0, 2));
    assert.deepEqual(out.map((r) => [r.kind, r.standard?.key, r.clause?.number]), [['matched', 'payment', '7'], ['matched', 'term', '9']]);
  });
});
