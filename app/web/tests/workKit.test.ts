// Work (8 Dec 2026): an Ask conversation kept as a skill, in the person's own words; and work started again and again
// in Ask noticed from the names of their conversations.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describedFromAsk, repeatedWork } from '../src/views/work/kit.view.ts';

describe('work kept and noticed', () => {
  test('an Ask conversation becomes the start of a skill\'s description: its questions, in order, as asked', () => {
    const text = describedFromAsk('Late deliveries', ['Which orders are late?', '  ', 'Which suppliers are they from?']);
    assert.match(text, /^This is work I did in Ask \("Late deliveries"\)/);
    assert.match(text, /\n1\. Which orders are late\?\n2\. Which suppliers are they from\?\n/);
  });

  test('three or more conversations named alike in 90 days, figures, dates and punctuation aside; older ones not counted', () => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    const at = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const threads = [
      { title: 'Goods received, week 48', lastActivityAt: at(1) },
      { title: 'Goods received — week 47', lastActivityAt: at(8) },
      { title: 'Goods received 3 Nov', lastActivityAt: at(35) },
      { title: 'Goods received week 20', lastActivityAt: at(200) },
      { title: 'Supplier ratings', lastActivityAt: at(2) },
      { title: 'Supplier ratings', lastActivityAt: at(3) },
      { title: 'Hello', lastActivityAt: at(1) }, { title: 'Hello', lastActivityAt: at(1) }, { title: 'Hello', lastActivityAt: at(1) },
    ];
    assert.deepEqual(repeatedWork(threads, now), [{ title: 'Goods received, week 48', count: 3 }]);
  });
});

describe('an Ask thread as a workspace (WS1)', () => {
  test('named by its kind and the count that makes it that kind', async () => {
    const { workspaceWords } = await import('../src/views/ask/workspace.view.ts');
    const base = { answers: 3, findings: 0, scenarios: 0, proposals: 0, documents: 0, kept: 0, work: 0 };
    assert.equal(workspaceWords({ ...base, kind: 'investigation', findings: 4 }), 'Investigation · 4 findings');
    assert.equal(workspaceWords({ ...base, kind: 'action', proposals: 1 }), 'Action · 1 change proposed');
    assert.equal(workspaceWords({ ...base, kind: 'report', documents: 1, kept: 1 }), 'Report · 2 documents');
    assert.equal(workspaceWords({ ...base, kind: 'conversation', answers: 0 }), 'Conversation');
  });
});

describe('a conversation composed into a board (WS2)', () => {
  test('what was asked, in order, within what the app builder takes', async () => {
    const { composeFromAsk } = await import('../src/views/ask/workspace.view.ts');
    const text = composeFromAsk('Late deliveries', ['Which orders are late?', 'Which suppliers?']);
    assert.match(text, /^A workspace for "Late deliveries"/);
    assert.match(text, /\n1\. Which orders are late\?\n2\. Which suppliers\?\nCompose what helps someone act on this/);
    assert.ok(composeFromAsk('Long', Array.from({ length: 100 }, (_, i) => `Question number ${i} about something long enough to fill the space quickly`)).length <= 2_000);
  });
});
