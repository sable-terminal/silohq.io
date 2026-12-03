// D419, what Ask made changed by asking: the operations an edit names applied in order, said in Silo's words, checked
// for blocks it does not have and for figures in the AI's words, and how a new answer is first shown. Pure: no services.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ArtifactOutline } from '../../src/contracts/ask/artifact.contract.ts';
import { applyOps, describeOps, replaced } from '../../src/services/ask/artifacts.service.ts';
import { editProblem, figuresIn, presentationOf, type OpenThing } from '../../src/services/compile/modelPlan.service.ts';

const MANIFEST = '0190c0de-0000-7000-8000-000000000001';
const outline: ArtifactOutline = {
  schemaVersion: '1',
  blocks: [
    { id: 'answer-3', kind: 'answer', sequence: 3, manifestId: MANIFEST, archetype: null, representation: null, columns: null, sort: null },
    { id: 'paragraph-1', kind: 'text', style: 'paragraph' },
  ],
};
const texts = { title: 'Open invoices', blocks: { 'paragraph-1': 'Oldest first.' } };
const open: OpenThing = { blocks: [{ id: 'answer-3', kind: 'answer', plan: 'invoice where status = open' }, { id: 'paragraph-1', kind: 'paragraph' }] };

describe('changing what Ask made by asking (D419)', () => {
  test('operations applied in order: shown as asked, words added where asked and in the order given, renamed, moved, removed', () => {
    const out = applyOps(outline, texts, [
      { op: 'show', block: 'answer-3', as: 'series' },
      { op: 'add', style: 'heading', text: 'For the board' },
      { op: 'add', style: 'paragraph', text: 'What is still open: {{answer-3}}', after: 'answer-3' },
      { op: 'add', style: 'paragraph', text: 'Why it matters.', after: 'answer-3' },
      { op: 'move', block: 'heading-1', before: 'answer-3' },
      { op: 'rename', title: 'Open invoices for the board' },
      { op: 'remove', block: 'paragraph-1' },
    ]);
    assert.deepEqual(out.outline.blocks.map((b) => b.id), ['heading-1', 'answer-3', 'paragraph-2', 'paragraph-3']);
    assert.deepEqual(out.outline.blocks[1], { ...outline.blocks[0], archetype: 'series', representation: 'view' });
    assert.deepEqual(out.texts, {
      title: 'Open invoices for the board',
      blocks: { 'heading-1': 'For the board', 'paragraph-2': 'What is still open: {{answer-3}}', 'paragraph-3': 'Why it matters.' },
    });
    // Never emptied: the last block stays.
    const one = applyOps({ ...outline, blocks: [outline.blocks[0]!] }, { title: 't', blocks: {} }, [{ op: 'remove', block: 'answer-3' }]);
    assert.equal(one.outline.blocks.length, 1);
    // A summary and a table are representations; a chart leaves the shape to choose.
    assert.equal((applyOps(outline, texts, [{ op: 'show', block: 'answer-3', as: 'table' }]).outline.blocks[0] as { representation: string }).representation, 'data');
    assert.equal((applyOps(outline, texts, [{ op: 'show', block: 'answer-3', as: 'summary' }]).outline.blocks[0] as { representation: string }).representation, 'prose');
  });

  test('said in Silo\'s words: the kinds of change, never the words written', () => {
    assert.equal(describeOps([{ op: 'show', block: 'answer-3', as: 'chart' }, { op: 'add', style: 'heading', text: 'Secret name' }, { op: 'add', style: 'paragraph', text: 'a' }, { op: 'add', style: 'paragraph', text: 'b' }]),
      'Shown as a chart; a heading added; 2 paragraphs added.');
    assert.equal(describeOps([{ op: 'rename', title: 'Acme overdue' }]), 'Renamed.');
  });

  test('an answer asked differently replaces its block, shown as before but for a picture the new shape chooses', () => {
    const shown = { ...outline, blocks: [{ ...outline.blocks[0]!, archetype: 'ranking' as const, representation: 'view' as const }, outline.blocks[1]!] } as ArtifactOutline;
    const next = replaced(shown, 'answer-3', 5, '0190c0de-0000-7000-8000-000000000002');
    assert.deepEqual(next.blocks[0], { id: 'answer-3', kind: 'answer', sequence: 5, manifestId: '0190c0de-0000-7000-8000-000000000002', archetype: null, representation: 'view', columns: null, sort: null });
    assert.deepEqual(next.blocks[1], outline.blocks[1]);
  });

  test('an edit is refused for a block it does not have, an answer reworded, or a figure in its words; years and references pass', () => {
    assert.equal(editProblem([{ op: 'add', style: 'paragraph', text: 'Since 2025, {{answer-3}} and rising.' }], open), undefined);
    assert.match(editProblem([{ op: 'remove', block: 'answer-9' }], open)!, /names answer-9, which the open thing does not have/);
    assert.match(editProblem([{ op: 'reword', block: 'answer-3', text: 'x' }], open)!, /an answer: its sentences are worked out from the data/);
    assert.match(editProblem([{ op: 'add', style: 'paragraph', text: 'There are 12 open invoices.' }], open)!, /writes a figure/);
    assert.match(editProblem([{ op: 'add', style: 'paragraph', text: 'See {{paragraph-1}}.' }], open)!, /not an answer of the open thing/);
    assert.match(editProblem([{ op: 'show', block: 'paragraph-1', as: 'chart' }], open)!, /only an answer is shown that way/);
    assert.equal(figuresIn('Up 4% on 2025'), true);
    assert.equal(figuresIn('From 2019 to 2026, see {{answer-12}}'), false);
  });

  test('a new answer is first shown as asked, as a picture over time, and otherwise on its table', () => {
    const plain = { aggregate: { groupBy: [{}] } };
    const monthly = { aggregate: { groupBy: [{ bucket: 'month' }] } };
    assert.equal(presentationOf('How many complaints did we get?', plain), undefined);
    assert.equal(presentationOf('How many complaints each month?', monthly), 'chart');
    assert.equal(presentationOf('Chart the complaints by category', plain), 'chart');
    assert.equal(presentationOf('Show the complaints each month as a table', monthly), 'table', 'what the person asks for leads over the shape');
    assert.equal(presentationOf('Give me a summary of complaints by category', plain), 'summary');
    assert.equal(presentationOf('List them all in a table', plain), 'table');
    assert.equal(presentationOf('Which invoice line items are over budget?', plain), undefined, 'a line item is not a line chart');
  });
});
