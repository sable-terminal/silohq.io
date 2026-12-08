// Markdown drawn as a document (UI polish, 8 Dec 2026): the parser's blocks, as a skill's procedure is written.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parse } from '../src/utils/markdown.util.ts';

describe('markdown', () => {
  test('headings, paragraphs joined across lines, and rules', () => {
    assert.deepEqual(parse('# Title\n\nOne line\nand the next.\n\n---\n## Part'), [
      { kind: 'heading', level: 1, text: 'Title' },
      { kind: 'paragraph', text: 'One line and the next.' },
      { kind: 'rule' },
      { kind: 'heading', level: 2, text: 'Part' },
    ]);
  });

  test('lists nest by indent, numbered or not, an item\'s text going on under it', () => {
    const [list] = parse('1. Take each row\n2. Find the batch:\n   - the lot\n   - the date code\n3. Check it\n   against the list');
    assert.deepEqual(list, {
      kind: 'list', ordered: true, items: [
        { text: 'Take each row', children: [] },
        { text: 'Find the batch:', children: [{ kind: 'list', ordered: false, items: [{ text: 'the lot', children: [] }, { text: 'the date code', children: [] }] }] },
        { text: 'Check it against the list', children: [] },
      ],
    });
  });

  test('tables, quotes and fenced code', () => {
    assert.deepEqual(parse('| Field | From |\n|---|---|\n| Lot | ERP |\n\n> Note this\n\n```\nraw *text*\n```'), [
      { kind: 'table', head: ['Field', 'From'], rows: [['Lot', 'ERP']] },
      { kind: 'quote', text: 'Note this' },
      { kind: 'code', text: 'raw *text*' },
    ]);
  });
});
