// What Ask made, edited by hand (D418): each edit is the artifact as shown with one change, made from the version
// shown; its words travel apart from its blocks; it is named by what it shows.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { added, columnsChosen, kindOf, moved, removable, removed, renamed, representedAs, shownAs, sortedBy, sortRows, splitReferences, worded, appUseCase, type Artifact } from '../src/views/ask/artifactEdit.view.ts';

const MANIFEST = '0190c0de-0000-7000-8000-000000000001';
const base: Artifact = {
  id: '0190c0de-0000-7000-8000-0000000000a1', threadId: '0190c0de-0000-7000-8000-0000000000b1', madeAtSequence: 3, title: 'Invoices by issued on',
  version: 2, lastVersion: 2, answers: 1, texts: 1, keptReportId: null, keptWorkbookId: null, keptNotebookId: null, updatedAt: '2026-12-03T10:00:00Z', lockVersion: 3,
  blocks: [
    { id: 'heading-1', kind: 'text', style: 'heading', text: 'Still open' },
    { id: 'answer-3', kind: 'answer', sequence: 3, manifestId: MANIFEST, archetype: null, representation: null, columns: null, sort: null, resultRef: 'r1' },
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
      { id: 'answer-3', kind: 'answer', sequence: 3, manifestId: MANIFEST, archetype: null, representation: null, columns: null, sort: null },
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

  test('a table\'s columns and sort kept as a version, by name only; a page sorted numbers as numbers, empty last (D420)', () => {
    const c = columnsChosen(base, 'answer-3', ['total', 'supplier']);
    assert.equal(c.change, 'columns');
    assert.deepEqual((c.outline.blocks[1] as { columns: string[] }).columns, ['total', 'supplier']);
    const s = sortedBy(base, 'answer-3', { column: 'total', direction: 'desc' });
    assert.deepEqual([s.change, (s.outline.blocks[1] as { sort: unknown }).sort], ['sorted', { column: 'total', direction: 'desc' }]);
    const rows = [{ v: 9 }, { v: null }, { v: 10 }, { v: 2 }];
    assert.deepEqual(sortRows(rows, (r) => r.v, 'desc').map((r) => r.v), [10, 9, 2, null]);
    assert.deepEqual(sortRows([{ v: 'Item 10' }, { v: 'item 9' }, { v: '' }], (r) => r.v, 'asc').map((r) => r.v), ['item 9', 'Item 10', '']);
  });

  test('an app asked of the AI FDE is described by the vocabulary\'s names, never a value (D421)', () => {
    const names = { type: (id: string) => ({ t1: 'Invoices', t2: 'Suppliers' } as Record<string, string>)[id] ?? '?', property: (id: string) => ({ p1: 'Total', p2: 'Supplier' } as Record<string, string>)[id] ?? '?' };
    const said = appUseCase([
      { nodes: [{ objectTypeId: 't1' }], aggregate: { groupBy: [{ property: 'p2' }], measures: [{ fn: 'sum', property: 'p1' }] } },
      { nodes: [{ objectTypeId: 't2' }] },
    ], names);
    assert.match(said, /^An app to keep an eye on the total total of invoices by supplier; suppliers: /);
    assert.match(said, /Ask what you cannot know\.$/);
  });
});
