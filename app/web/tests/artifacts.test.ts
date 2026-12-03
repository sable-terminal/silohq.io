// What Ask made, edited by hand (D418): each edit is the artifact as shown with one change, made from the version
// shown; its words travel apart from its blocks; it is named by what it shows.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { added, kindOf, moved, removable, removed, renamed, representedAs, shownAs, splitReferences, worded, type Artifact } from '../src/views/ask/artifactEdit.view.ts';

const MANIFEST = '0190c0de-0000-7000-8000-000000000001';
const base: Artifact = {
  id: '0190c0de-0000-7000-8000-0000000000a1', threadId: '0190c0de-0000-7000-8000-0000000000b1', madeAtSequence: 3, title: 'Invoices by issued on',
  version: 2, lastVersion: 2, answers: 1, texts: 1, keptReportId: null, updatedAt: '2026-12-03T10:00:00Z', lockVersion: 3,
  blocks: [
    { id: 'heading-1', kind: 'text', style: 'heading', text: 'Still open' },
    { id: 'answer-3', kind: 'answer', sequence: 3, manifestId: MANIFEST, archetype: null, representation: null, resultRef: 'r1' },
  ],
  versions: [], undo: 1, redo: null,
} as Artifact;

describe('editing what Ask made (D418)', () => {
  test('an edit is made from the version shown; its blocks are references and its words apart', () => {
    const e = renamed(base, '  Open invoices for the board  ');
    assert.equal(e.from, 2);
    assert.equal(e.change, 'renamed');
    assert.deepEqual(e.texts, { title: 'Open invoices for the board', blocks: { 'heading-1': 'Still open' } });
    assert.deepEqual(e.outline.blocks, [
      { id: 'heading-1', kind: 'text', style: 'heading' },
      { id: 'answer-3', kind: 'answer', sequence: 3, manifestId: MANIFEST, archetype: null, representation: null },
    ]);
    assert.ok(!JSON.stringify(e.outline).includes('Still open'), 'no words in the outline');
  });

  test('shown another way, or as its summary, visual or table', () => {
    assert.equal(shownAs(base, 'answer-3', 'ranking').outline.blocks[1]!.kind === 'answer' && (shownAs(base, 'answer-3', 'ranking').outline.blocks[1] as { archetype: string }).archetype, 'ranking');
    const r = representedAs(base, 'answer-3', 'data');
    assert.equal(r.change, 'representation');
    assert.equal((r.outline.blocks[1] as { representation: string }).representation, 'data');
  });

  test('words added, edited, moved and removed; never the last block', () => {
    const { edit, id } = added(base, 'paragraph', 'Oldest first.', 'heading-1');
    assert.equal(id, 'paragraph-1');
    assert.deepEqual(edit.outline.blocks.map((b) => b.id), ['heading-1', 'paragraph-1', 'answer-3']);
    assert.equal(edit.texts.blocks['paragraph-1'], 'Oldest first.');
    assert.equal(worded(base, 'heading-1', 'Open').texts.blocks['heading-1'], 'Open');
    assert.deepEqual(moved(base, 'answer-3', -1)!.outline.blocks.map((b) => b.id), ['answer-3', 'heading-1']);
    assert.equal(moved(base, 'answer-3', 1), undefined, 'the last block cannot move down');
    assert.deepEqual(removed(base, 'heading-1').outline.blocks.map((b) => b.id), ['answer-3']);
    assert.deepEqual(removed(base, 'heading-1').texts.blocks, {}, 'a removed block\'s words go with it');
    assert.equal(removable({ ...base, blocks: [base.blocks[1]!] }), false);
  });

  test('named by what it shows', () => {
    const one = (archetype: string | null, representation: string | null) => ({ blocks: [{ ...base.blocks[1]!, archetype, representation }] }) as Pick<Artifact, 'blocks'>;
    assert.equal(kindOf(one(null, 'data')), 'table');
    assert.equal(kindOf(one('series', null)), 'chart');
    assert.equal(kindOf(one(null, 'prose')), 'summary');
    assert.equal(kindOf(one(null, null)), 'answer');
    assert.equal(kindOf(base), 'document');
  });

  test('words referring to an answer are split so each reference is drawn as the answer\'s own sentence (D419)', () => {
    assert.deepEqual(splitReferences('Still open: {{answer-3}}, against {{answer-5}}.'), ['Still open: ', { ref: 'answer-3' }, ', against ', { ref: 'answer-5' }, '.']);
    assert.deepEqual(splitReferences('{{answer-3}}'), [{ ref: 'answer-3' }]);
    assert.deepEqual(splitReferences('No figures here; {{Not A Ref}} stays as written.'), ['No figures here; {{Not A Ref}} stays as written.']);
  });
});
