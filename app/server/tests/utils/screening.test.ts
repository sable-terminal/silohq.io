// Screening (D307): a population against a list, as probabilities that say why. Fields graded
// (dates of birth, countries, identifiers), the Fellegi-Sunter model fitted to the run's pairs
// and to analysts' decisions, candidates found by blocking. A synthetic population with known
// answers: the true matches are raised, people sharing only a name with an entry are not.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { countryCode, countryCodes } from '../../src/utils/countries.util.ts';
import { parseName } from '../../src/utils/nameMatch.util.ts';
import { compareCountries, compareDates, compareIdentifiers, datesOf, fitModel, PRIOR, scorePair, screen, type Levels, type Party } from '../../src/utils/screening.util.ts';

const party = (id: string, names: string[], extra: Omit<Party, 'id' | 'names'> = {}): Party => ({ id, names: names.map((n) => parseName(n)), ...extra });

const LIST: Party[] = [
  party('L1', ['PETROV, Ivan Sergeevich', 'Ivan Petroff'], { dob: '1970-02-01', countries: 'Russia' }),
  party('L2', ['Mohammed Al-Tikriti'], { dob: '01/07/1965', countries: 'Iraq', identifiers: 'Passport A1234567' }),
  party('L3', ['Bank Melli Iran'], { countries: 'Iran' }),
  party('L4', ['Viktor Bout'], { dob: '1967-01-13', countries: 'Russian Federation' }),
  party('L5', ['Kim Jong Un'], { dob: '1984-01-08', countries: 'DPRK' }),
];
// Fillers: a list of realistic size, so blocking and the model see a population.
for (let i = 0; i < 300; i++) LIST.push(party(`F${i}`, [`${['Anton', 'Boris', 'Celia', 'Dara', 'Emil', 'Faisal', 'Greta', 'Hugo'][i % 8]} ${['Zorin', 'Yablokov', 'Xenakis', 'Wexler', 'Varga', 'Ulmer'][i % 6]}${i}`], { dob: `19${50 + (i % 40)}-0${1 + (i % 9)}-1${i % 9}` }));

const SUBJECTS: Party[] = [
  party('S1', ['Ivan Petrov'], { dob: '01/02/1970', countries: 'RU' }),
  party('S2', ['Muhammad Altikriti'], { dob: '1965-07-01', countries: 'IQ', identifiers: 'A-1234567' }),
  party('S3', ['BANK MELLI'], { countries: 'Islamic Republic of Iran' }),
  party('S4', ['Victor But'], { dob: '1967', countries: 'Russia' }),
  party('S5', ['김정은'], { dob: '1984-01-08' }),
  // Sharing a name only: another Ivan Petrov, born decades later, British.
  party('N1', ['Ivan Petrov'], { dob: '1995-11-20', countries: 'United Kingdom' }),
  // Alike only in part of the name.
  party('N2', ['Ivan Ivanov'], { dob: '1970-02-01', countries: 'Russia' }),
  party('N3', ['Mohammed Hussein'], { dob: '1980-03-03', countries: 'Jordan' }),
];
for (let i = 0; i < 400; i++) SUBJECTS.push(party(`C${i}`, [`${['Alice', 'Ben', 'Chloe', 'David', 'Ella', 'Fred'][i % 6]} ${['Smith', 'Jones', 'Taylor', 'Brown', 'Wilson', 'Evans', 'Thomas'][i % 7]}`], { dob: `19${60 + (i % 35)}-1${i % 3}-2${i % 8}`, countries: 'GB' }));

describe('screening fields (D307)', () => {
  test('dates of birth: formats, several dates, and the grade between them', () => {
    assert.deepEqual(datesOf('1970-02-01'), [{ y: 1970, m: 2, d: 1 }]);
    assert.deepEqual(datesOf('01/02/1970'), [{ y: 1970, m: 2, d: 1 }], 'day first');
    assert.deepEqual(datesOf('circa 1967; 1968'), [{ y: 1967 }, { y: 1968 }]);
    assert.equal(compareDates('1970-02-01', '01.02.1970'), 'exact');
    assert.equal(compareDates('1970-02-01', '1970-01-02'), 'transposed');
    assert.equal(compareDates('1970-02', '1970-02-01'), 'year_month');
    assert.equal(compareDates('1967', '1967-01-13'), 'year');
    assert.equal(compareDates('1970-02-01', '1971-02-01'), 'near');
    assert.equal(compareDates('1970-02-01', '1995-11-20'), 'disagree');
    assert.equal(compareDates(null, '1970'), 'missing');
    assert.equal(compareDates(['1969', '1970-02-01'], '1970-02-01'), 'exact', 'the closest of several');
  });

  test('countries by code, name, alternative and nationality; identifiers by their letters and digits', () => {
    assert.deepEqual(['Russia', 'Russian Federation', 'RU', 'rus', 'Russian'].map(countryCode), ['RU', 'RU', 'RU', 'RU', 'RU']);
    assert.deepEqual(['DPRK', 'North Korea', "Democratic People's Republic of Korea"].map(countryCode), ['KP', 'KP', 'KP']);
    assert.deepEqual(countryCodes('Iran; Syria'), ['IR', 'SY']);
    assert.equal(countryCode('Bosnia and Herzegovina'), 'BA');
    assert.equal(compareCountries('Iraq', 'IQ'), 'agree');
    assert.equal(compareCountries('Iraq', 'Jordan'), 'disagree');
    assert.equal(compareIdentifiers('Passport A1234567', 'A-1234567'), 'agree', 'the number in a list\'s words');
    assert.equal(compareIdentifiers('AB 12 34 56 C', 'ab123456c'), 'agree', 'a number written in groups');
    assert.equal(compareIdentifiers('A1234567', 'B7654321'), 'disagree');
    assert.equal(compareIdentifiers('no number', 'A1234567'), 'missing', 'words without a digit are no identifier');
  });
});

describe('the screening model (D307)', () => {
  test('a field\'s grade moves the probability its way; missing moves nothing', () => {
    const base: Levels = { name: 'strong', dob: 'missing', country: 'missing', identifier: 'missing' };
    const nameOnly = scorePair(PRIOR, base).probability;
    assert.ok(scorePair(PRIOR, { ...base, dob: 'exact' }).probability > nameOnly);
    assert.ok(scorePair(PRIOR, { ...base, dob: 'disagree' }).probability < nameOnly);
    assert.equal(scorePair(PRIOR, base).contributions.dob, null);
    assert.ok(scorePair(PRIOR, { ...base, identifier: 'agree' }).probability > 0.9, 'a shared passport number is all but conclusive');
  });

  test('analysts\' decisions move the weights: dismissed weak matches with a shared country make that pattern count for less', () => {
    const pattern: Levels = { name: 'weak', dob: 'missing', country: 'agree', identifier: 'missing' };
    const before = scorePair(fitModel([]), pattern).probability;
    const after = scorePair(fitModel([], Array.from({ length: 20 }, () => ({ levels: pattern, match: false }))), pattern).probability;
    assert.ok(after < before, `${after} < ${before}`);
  });
});

describe('screening a population (D307)', () => {
  const run = screen(SUBJECTS, LIST);
  const best = (id: string) => run.pairs.find((p) => p.subjectId === id);

  test('every true match is raised at 0.5 or more, with its fields\' grades', () => {
    for (const [subject, entry] of [['S1', 'L1'], ['S2', 'L2'], ['S3', 'L3'], ['S4', 'L4'], ['S5', 'L5']] as const) {
      const pair = run.pairs.find((p) => p.subjectId === subject && p.listId === entry);
      assert.ok(pair !== undefined && pair.probability >= 0.5, `${subject} / ${entry}: ${pair?.probability} ${JSON.stringify(pair?.levels)}`);
    }
    assert.deepEqual(best('S1')!.levels, { name: 'strong', dob: 'exact', country: 'agree', identifier: 'missing' });
  });

  test('a namesake born decades later in another country, and a name alike only in part, are not raised', () => {
    for (const subject of ['N1', 'N2', 'N3']) {
      const pair = best(subject);
      assert.ok(pair === undefined || pair.probability < 0.5, `${subject}: ${pair?.probability} ${JSON.stringify(pair?.levels)}`);
    }
  });

  test('blocking compares a subject with few entries, never the whole list', () => {
    assert.ok(run.candidates < SUBJECTS.length * 20, `${run.candidates} candidates for ${SUBJECTS.length} subjects`);
    assert.ok(!run.pairs.some((p) => p.subjectId.startsWith('C') && p.probability >= 0.5), 'no ordinary customer raised');
  });
});
