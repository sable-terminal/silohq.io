// The task benchmark's layer 2 questions (ENG-654), read without running anything: one for each task, in words, naming
// every record it asks about and what to give back, and none naming the link it should follow.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deploymentCompany } from './benchmark/deploymentCompany.benchmark.ts';
import { questionsFor } from './benchmark/tasks.benchmark.ts';

test('each task is asked in words, naming its records and what to give, never its link', () => {
  const d = deploymentCompany(100);
  const qs = questionsFor(d);
  assert.equal(qs.length, 196, 'one a task: the 185 joins, five two-hop tasks and six traps');
  for (const { task, question } of qs) {
    assert.match(question, /^For the .+: (which|at which) .+\? Give the .+ for each\.$/, question);
    assert.doesNotMatch(question, /undefined|null/, question);
    assert.doesNotMatch(question, /link|relationship|join/i, `${task}: a person asks about records, not Silo's links`);
  }
});
