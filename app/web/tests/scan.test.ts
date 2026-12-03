// What a scan finding says and asks for (D414, D416): its sentence from Silo's figures, and the use case a finding's
// "Fix it" hands the AI FDE, which names the pattern and the types it is about, never a record's values.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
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
