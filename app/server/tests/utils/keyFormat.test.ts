// Key transforms (C.H.A.O.S, CH-78, ENG-641): learned from the values, applied both ways, never guessed.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { candidateTransforms, checkDigit, describeTransform, learnFormat, toHolder, toTarget, type KeyTransform } from '../../src/utils/keyFormat.util.ts';

const range = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i + 1));
const best = (holders: string[], keys: string[]): KeyTransform | undefined => {
  const set = new Set(keys);
  return candidateTransforms(holders, keys)
    .map((t) => ({ t, found: holders.filter((h) => { const v = toTarget(t, h); return v !== null && set.has(v); }).length }))
    .sort((a, b) => b.found - a.found)[0]?.t;
};

describe('key transforms', () => {
  test('check digits by GS1 mod 10 and Luhn', () => {
    assert.equal(checkDigit('400638133393', 'gs1'), '1', 'a known GTIN-13: 4006381333931');
    assert.equal(checkDigit('7992739871', 'luhn'), '3', 'the Luhn example: 79927398713');
  });

  test('a prefix and zero padding on one side, a bare number on the other, both ways', () => {
    const keys = range(300, (i) => `PN-${String(i).padStart(5, '0')}`);
    const holders = range(300, (i) => String(i));
    const t = best(holders, keys)!;
    assert.equal(t.kind, 'numbered');
    assert.equal(toTarget(t, '204'), 'PN-00204');
    assert.equal(toHolder(t, 'PN-00204'), '204', 'and back, to read the holders of a key');
    assert.equal(toTarget(t, 'PN-204'), null, 'a value in another format converts to nothing');
    assert.equal(toTarget(t, '0204'), null, 'nor one with a leading zero its side never writes');
    assert.match(describeTransform(t), /prefix "PN-", 5 digits/);
  });

  test('case only', () => {
    const keys = range(40, (i) => `ACME-SITE-${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i % 26]}${'XYZ'[i % 3]}${i}`);
    const holders = keys.map((k) => k.toLowerCase());
    const t = best(holders, keys)!;
    assert.equal(toTarget(t, holders[3]!), keys[3]);
    assert.equal(toHolder(t, keys[3]!), holders[3]);
  });

  test('a check digit the target carries and the holder does not', () => {
    const bodies = range(60, (i) => `5012345${String(i).padStart(5, '0')}`);
    const keys = bodies.map((b) => b + checkDigit(b, 'gs1'));
    const t = best(bodies, keys)!;
    assert.equal(t.kind, 'numbered');
    assert.equal(toTarget(t, bodies[9]!), keys[9]);
    assert.equal(toHolder(t, keys[9]!), bodies[9]);
    const typo = `${keys[9]!.slice(0, -1)}${(Number(keys[9]!.slice(-1)) + 1) % 10}`;
    assert.equal(toHolder(t, typo), null, 'a key whose check digit is wrong names no record');
  });

  test('no format where the values do not share one, and never the identity', () => {
    assert.equal(learnFormat(['A1', 'B2', 'C3'], null), undefined, 'different prefixes');
    assert.equal(learnFormat(['007', '0012'], null), undefined, 'leading zeros at two widths');
    assert.equal(learnFormat(range(5, (i) => `X${i}${checkDigit(String(i), 'luhn')}`), 'luhn'), undefined, 'too few to say they carry a check digit');
    const noisy = [...range(95, (i) => `PN-${String(i).padStart(4, '0')}`), 'N/A', 'TBC', 'pn 12', '?', '-'];
    assert.equal(learnFormat(noisy, null), undefined, 'every value must fit, by default');
    assert.deepEqual(learnFormat(noisy, null, 0.9), { prefix: 'PN-', suffix: '', width: 4, check: null }, 'nine in ten fitting is a format, as D408 counts a link');
    const same = range(20, (i) => `PN-${i}`);
    assert.deepEqual(candidateTransforms(same, same), [], 'identical formats need no transform');
  });

  test('ENG-795: a number inside text is no code: names and addresses are never matched to codes by their numbers', () => {
    const addresses = range(40, (i) => `${i + 1} Example Street`);
    assert.deepEqual(candidateTransforms(range(40, (i) => `SR${String(i + 1).padStart(3, '0')}`), addresses), [], 'a site code against an address');
    assert.deepEqual(candidateTransforms(range(40, (i) => `Site ${i + 1}`), addresses), [], 'a name against an address');
    assert.deepEqual(candidateTransforms(range(40, (i) => `Unit ${i + 1}`), range(40, (i) => String(i + 1))), [], 'a name against bare numbers');
    // Codes still convert: a prefix of a few characters, no space.
    assert.equal(candidateTransforms(range(40, (i) => String(i + 1)), range(40, (i) => `ACME-${String(i + 1).padStart(5, '0')}`))[0]?.kind, 'numbered');
  });
});
