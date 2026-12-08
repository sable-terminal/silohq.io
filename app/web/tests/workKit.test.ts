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
