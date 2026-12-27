// ENG-766, ENG-767 (the new-engineer walk, 27 Dec 2026): what Silo tells a person about work it did for them, in words
// that match what happened. A test run that did not pass, a list with systems waiting on the person, and a question
// Silo could not answer are never told as done; and a connector Silo did not write for the organisation is never one
// the person is told to have Silo correct.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { jobOutcome } from '../src/shell/jobOutcome.shell.ts';
import { sayReason } from '../src/views/connect/testReasons.view.ts';

describe('a finished job is told as it turned out (ENG-767)', () => {
  test('tests that did not pass are a failure, with how many checks failed', () => {
    assert.deepEqual(jobOutcome({ status: 'succeeded', result: { runId: 'r', passed: false, failed: 40 } }), { outcome: 'failed', said: 'Did not pass: 40 checks failed' });
    assert.deepEqual(jobOutcome({ status: 'succeeded', result: { runId: 'r', passed: true, failed: 0 } }), { outcome: 'ok' });
  });

  test('a list with systems waiting on the person needs them, with how many connected', () => {
    assert.deepEqual(jobOutcome({ status: 'succeeded', result: { batchId: 'b', connected: 2, needs_you: 1 } }), { outcome: 'needs_you', said: 'One needs you, 2 connected' });
    assert.deepEqual(jobOutcome({ status: 'succeeded', result: { batchId: 'b', connected: 3, needs_you: 0 } }), { outcome: 'ok' });
  });

  test('a question not answered is not "answered", and says why where it can', () => {
    assert.deepEqual(jobOutcome({ status: 'succeeded', result: { answered: false, refusal: 'model_unavailable' } }),
      { outcome: 'failed', said: 'Not answered: Silo\'s AI model could not be reached' });
  });

  test('a job that failed or was interrupted is a failure; one still working has no outcome yet', () => {
    assert.equal(jobOutcome({ status: 'failed', result: null })?.outcome, 'failed');
    assert.equal(jobOutcome({ status: 'interrupted', result: null })?.outcome, 'failed');
    assert.equal(jobOutcome({ status: 'running', result: null }), undefined);
  });
});

describe('a test\'s advice fits whose connector it is (ENG-766)', () => {
  test('a slow system, said in words, not "a way Silo does not explain yet"', () => {
    assert.equal(sayReason('failed', 'error:service.timeout').says, 'Silo stopped waiting for the system to answer');
  });

  test('the organisation\'s own connector: Silo may correct it; one it did not write: run again, or have Silo write your own', () => {
    assert.match(sayReason('failed', 'error:service.timeout').fix!, /Read it again/);
    const theirs = sayReason('failed', 'error:service.timeout', false).fix!;
    assert.doesNotMatch(theirs, /Read it again|Connector code|connector builder/);
    assert.match(theirs, /Run the tests again/);
    assert.match(theirs, /have Silo write your own/);
  });
});
