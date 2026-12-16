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
    ({ id: 'c0000000-0000-4000-8000-000000000001', status, requestedBy: me, questions: [], pieces: [], requirements: [], gate: null, failure: null, ...extra }) as FindingFix;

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
    // ENG-626: what the fix must do, confirmed by who asked for it before it is built; a fix held back by the release check says so.
    const requirement = { id: 'd0000000-0000-4000-8000-000000000001', status: 'proposed' } as unknown as FindingFix['requirements'][number];
    const toConfirm = nextStepOf(fix('asking', { requirements: [requirement] }), reader());
    assert.deepEqual([toConfirm.kind, toConfirm.label, toConfirm.yours], ['answer', 'Confirm what it must do (1)', true]);
    assert.deepEqual(nextStepOf(fix('asking', { requestedBy: them, requirements: [requirement] }), reader()).label, 'Waiting for Ben');
    assert.deepEqual([nextStepOf(fix('blocked'), reader()).kind, nextStepOf(fix('blocked'), reader()).label], ['build', 'Held back: see why']);
    assert.equal(nextStepOf(fix('blocked', { requestedBy: them }), reader()).yours, false);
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

describe('decisions on a finding, in words (ENG-609)', () => {
  test('how one put off comes back, what a decision means from now on, and why one is back', async () => {
    const { backSentence, backShort, comeBackAt, holdsWords, putOffWords } = await import('../src/views/home/decision.view.ts');
    assert.equal(putOffWords({ deferUntil: '2027-01-14T00:00:00Z', orWorse: true }), 'until 14 Jan 2027, or sooner if it gets worse');
    assert.equal(putOffWords({ deferUntil: '2027-01-14T00:00:00Z', orWorse: false }), 'until 14 Jan 2027');
    assert.equal(putOffWords({ deferUntil: null, orWorse: true }), 'until it gets worse');
    assert.equal(holdsWords('dismissed', null), 'back only if it gets worse');
    assert.equal(holdsWords('deferred', { deferUntil: null, orWorse: true }), 'put off until it gets worse');
    assert.equal(holdsWords('confirmed', null), undefined);
    const names = (id: string) => (id === 'm1' ? 'Root Admin' : 'someone');
    const worse = { forYou: false, disposition: 'dismissed' as const, decidedBy: 'm1', decidedAt: '2026-12-03T10:00:00Z', why: 'worse' as const, scoreThen: 12_000, scoreNow: 20_000, deferUntil: null };
    assert.equal(backSentence(worse, names, { atStake: true, currency: 'GBP' }),
      'Root Admin, for the organisation, dismissed it on 3 Dec 2026. Since then what is at stake has grown from £12,000 to £20,000: more than a quarter, so it is back.');
    assert.equal(backSentence({ ...worse, forYou: true, disposition: 'deferred', why: 'due', deferUntil: '2026-12-10T00:00:00Z' }, names, { atStake: true, currency: null }),
      'You put it off until 10 Dec 2026, and that day has come.');
    assert.equal(backSentence({ ...worse, forYou: true, disposition: 'deferred', deferUntil: '2026-12-20T00:00:00Z' }, names, { atStake: false, currency: null }),
      'You put it off on 3 Dec 2026 until 20 Dec 2026, or sooner if it got worse. Since then it has grown from 12,000 to 20,000, by Silo\'s measure of its size: more than a quarter, so it is back.');
    assert.match(backSentence(worse, names, { atStake: true, currency: null }), /what is at stake has grown from 12,000(\.00)? to 20,000(\.00)?:/, 'an amount with no currency named');
    assert.equal(backShort([worse]), 'Back: it got worse');
    assert.equal(backShort([{ ...worse, why: 'due' }]), 'Back: its date came');
    assert.equal(backShort([]), undefined);
    const now = Date.parse('2026-12-15T12:00:00Z');
    assert.equal(comeBackAt('week', '', now), '2026-12-22T12:00:00.000Z');
    assert.equal(comeBackAt('quarter', '', now), '2027-03-15T12:00:00.000Z');
    assert.equal(comeBackAt('worse', '', now), undefined);
    assert.equal(comeBackAt('date', '', now), undefined, 'no date chosen yet');
    assert.equal(Date.parse(comeBackAt('date', '2027-01-14', now)!), new Date('2027-01-14T00:00:00').getTime(), 'the start of the day chosen, in the person\'s own time');
  });
});
