// WS1 (8 Dec 2026): an Ask thread listed as a workspace, by what it holds: counts, never values, and its kind from them.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { workspaceOf } from '../../src/services/ask/ask.service.ts';

describe('a thread as a workspace', () => {
  const t = 't1';
  test('its counts, and its kind from the strongest thing it holds', () => {
    const contents = {
      turns: [{ threadId: t, tool: 'answer', outcome: 'answer', n: 3 }, { threadId: t, tool: 'explain_finding', outcome: 'answer', n: 2 }, { threadId: 'other', tool: 'start_scenario', outcome: 'answer', n: 1 }],
      artifacts: [{ threadId: t, outline: { blocks: [{ kind: 'answer' }] }, kept: false }],
      work: [],
    };
    assert.deepEqual(workspaceOf(t, contents), { kind: 'investigation', answers: 5, findings: 2, scenarios: 0, proposals: 0, documents: 0, kept: 0, work: 0 });
    // Words written beside an answer make a document; a change proposed outranks everything.
    assert.equal(workspaceOf(t, { ...contents, artifacts: [{ threadId: t, outline: { blocks: [{ kind: 'answer' }, { kind: 'text' }] }, kept: false }] }).kind, 'report');
    assert.equal(workspaceOf(t, { ...contents, turns: [...contents.turns, { threadId: t, tool: 'propose_action', outcome: 'proposal', n: 1 }] }).kind, 'action');
    assert.equal(workspaceOf(t, { ...contents, work: [{ threadId: t, n: 2 }] }).kind, 'work');
    assert.equal(workspaceOf('empty', contents).kind, 'conversation');
  });
});
