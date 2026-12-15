// What a scan finding says and asks for (D414, D416): its sentence from Silo's figures, and the use case a finding's
// "Fix it" hands the AI FDE, which names the pattern and the types it is about, never a record's values.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { nextStepOf, type FindingFix, type Reader } from '../src/views/home/fix.view.ts';
import { scanFixDescription, scanSentence, type ScanFinding } from '../src/views/home/scan.view.ts';

const late = {
  detector: 'late_against_plan', detectorName: 'Late against plan', objectTypePlural: 'Deliveries', groupedBy: 'Supplier',
  about: { title: 'Northbridge Castings', typeName: 'Supplier' }, figures: { lately: 9.24, earlier: 2.1, everyone: 2.5 }, value: 9.24, records: 40,
  reached: [], parties: [], currency: null,
} as unknown as ScanFinding;

describe('a scan finding (D414, D416)', () => {
  test('said in a sentence from its figures', () => {
    assert.equal(scanSentence(late), 'Northbridge Castings: deliveries 9.2 days late on average lately, against 2.1 before and 2.5 for everyone.');
  });

  test('fixed for every record it can happen to: the pattern and the types, never the record it was found on', () => {
    const asked = scanFixDescription(late);
    assert.match(asked, /^Silo's scan found a supplier whose deliveries have lately been arriving later than planned, and later than before \(Late against plan\)\./);
    assert.match(asked, /for all suppliers this can happen to, not only this one: an app that tracks it/);
    assert.match(asked, /such as putting the supplier on hold, or raising it with them\./);
    assert.match(asked, /Ask what you cannot know/);
    assert.ok(!asked.includes('Northbridge') && !asked.includes('9.2'), 'no record value goes to the AI FDE');
    assert.ok(asked.length >= 10 && asked.length <= 4000, 'within what a use case takes');
  });
});

describe('a finding\'s next step (ENG-561)', () => {
  const me = 'a0000000-0000-4000-8000-000000000001';
  const them = 'a0000000-0000-4000-8000-000000000002';
  const names: Record<string, string> = { [me]: 'Ana', [them]: 'Ben' };
  const reader = (canFix = true): Reader => ({ membershipId: me, canFix, nameOf: (id) => names[id ?? ''] ?? 'someone' });
  const question = (phase: 'before_build' | 'figure', askedOf: string, status: 'open' | 'answered' = 'open') =>
    ({ id: `${phase}${askedOf}${status}`, phase, askedOf, status }) as unknown as FindingFix['questions'][number];
  const piece = (proposalStatus: string | null, status: 'verified' | 'failed' = 'verified') =>
    ({ name: `p${proposalStatus}`, kind: 'action', status, proposalId: proposalStatus === null ? null : 'b0000000-0000-4000-8000-000000000001', proposalStatus }) as unknown as FindingFix['pieces'][number];
  const fix = (status: FindingFix['status'], extra: Partial<FindingFix> = {}): FindingFix =>
    ({ id: 'c0000000-0000-4000-8000-000000000001', status, requestedBy: me, questions: [], pieces: [], failure: null, ...extra }) as FindingFix;

  test('none yet: have it fixed, if the reader may ask the AI FDE; else ask about it', () => {
    assert.deepEqual([nextStepOf(undefined, reader()).kind, nextStepOf(undefined, reader()).label], ['fix', 'Have it fixed']);
    assert.equal(nextStepOf(undefined, reader(false)).kind, 'ask');
    assert.equal(nextStepOf(fix('abandoned'), reader()).kind, 'fix', 'an abandoned fix is no fix');
  });

  test('its questions: the reader\'s to answer, or someone else\'s, named', () => {
    const asked = nextStepOf(fix('asking', { questions: [question('before_build', me), question('before_build', me), question('before_build', them, 'answered')] }), reader());
    assert.deepEqual([asked.kind, asked.label, asked.yours], ['answer', 'Answer 2 questions', true]);
    const theirs = nextStepOf(fix('asking', { requestedBy: them, questions: [question('before_build', them)] }), reader());
    assert.deepEqual([theirs.kind, theirs.label, theirs.yours], ['wait', 'Waiting for Ben', false]);
    const requester = nextStepOf(fix('asking', { questions: [question('before_build', them)] }), reader());
    assert.equal(requester.kind, 'answer', 'the person who asked for the fix may answer any of its questions');
  });

  test('built by who asked for it; figures checked; Silo\'s own work said as waiting', () => {
    assert.equal(nextStepOf(fix('ready'), reader()).label, 'Build the fix');
    assert.deepEqual([nextStepOf(fix('ready', { requestedBy: them }), reader()).kind, nextStepOf(fix('ready', { requestedBy: them }), reader()).label], ['wait', 'Ready for Ben to build']);
    assert.equal(nextStepOf(fix('confirming', { questions: [question('figure', me)] }), reader()).label, 'Check 1 figure');
    assert.deepEqual(['compiling', 'building', 'presenting'].map((s) => nextStepOf(fix(s as FindingFix['status']), reader()).yours), [false, false, false]);
  });

  test('proposed: decide what is left; fixed once something is accepted; all rejected, fix it again; stopped says why', () => {
    const left = nextStepOf(fix('presented', { pieces: [piece('pending'), piece('deferred'), piece('accepted')] }), reader());
    assert.deepEqual([left.kind, left.label], ['decide', 'Decide the fix (2)']);
    assert.equal(nextStepOf(fix('presented', { pieces: [piece('accepted'), piece('rejected'), piece(null, 'failed')] }), reader()).kind, 'fixed');
    const again = nextStepOf(fix('presented', { pieces: [piece('rejected')] }), reader());
    assert.deepEqual([again.kind, again.label], ['fix', 'Have it fixed again']);
    const stopped = nextStepOf(fix('failed', { failure: 'the engagement ran out of budget' }), reader());
    assert.deepEqual([stopped.kind, stopped.detail.startsWith('the engagement ran out of budget.')], ['stopped', true]);
  });
});
