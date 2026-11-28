// Name matching for screening (D307), measured on a labelled set: pairs that are one name
// (transliterations, variants, order, missing middle names, typos, other scripts, honorifics) and
// pairs that are not (different people sharing a part, names alike in sound but not one name).
// Recall is measured first, since a missed sanctioned name is the costly error; then precision.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { blockingKeys, compareNames, jaroWinkler, osaDistance, parseName, rarityOf, type NameKind } from '../../src/utils/nameMatch.util.ts';
import { scriptOf, skeleton, toLatin } from '../../src/utils/nameText.util.ts';

/** One name: transliteration, variant, order, middle names, spelling, script, title, organisation. */
const SAME: [string, string, NameKind?][] = [
  ['Mohammed Al-Tikriti', 'Muhammad Altikriti'], ['Muhammad Ali', 'Mohamed Aly'], ['Osama bin Laden', 'Usama Bin Ladin'], ['Abd Allah Ahmad', 'Abdullah Ahmed'],
  ['Hussein Kamel', 'Husayn Kamil'], ['Ahmed Shah Massoud', 'Ahmad Shah Masood'], ['Yusuf Al-Qaradawi', 'Youssef Qaradawi'], ['Ali Khamenei', 'Seyed Ali Khamenei'],
  ['Khalid Sheikh Mohammed', 'Khaled Sheikh Mohamed'], ['Abu Bakr al-Baghdadi', 'Abu Bakar Al Baghdadi'], ['Hassan Nasrallah', 'Hasan Nasrallah'],
  ['PETROV, Ivan Sergeevich', 'Ivan Petrov'], ['Ivan Petrov', 'Petrov Ivan'], ['Иван Петров', 'Ivan Petrov'], ['Аркадий Ротенберг', 'Arkadiy Rotenberg'],
  ['Aleksandr Lukashenko', 'Alexander Lukashenka'], ['Sasha Lukashenko', 'Aleksandr Lukashenko'], ['Viktor Bout', 'Victor But'], ['Yevgeny Prigozhin', 'Evgeny Prigozhin'],
  ['Gennady Timchenko', 'Gennadiy Timchenko'], ['Oleg Deripaska', 'Oleg Vladimirovich Deripaska'], ['Roman Abramovich', 'ABRAMOVICH Roman Arkadyevich'],
  ['Володимир Зеленський', 'Volodymyr Zelenskyy'], ['Dmitry Medvedev', 'Dmitrii Medvedev'], ['Igor Sechin', 'Ihor Sechin'],
  ['محمد حسين', 'Mohammed Hussein'], ['حسن نصر الله', 'Hassan Nasrallah'], ['Kim Jong Un', '김정은'], ['Αλέξης Τσίπρας', 'Alexis Tsipras'],
  ['Zhang Wei', 'Chang Wei'], ['Wang Jianlin', 'Wong Jianlin'], ['Li Ka-shing', 'Lee Ka Shing'],
  ['John Smith', 'Jon Smyth'], ['Robert Mugabe', 'Bob Mugabe'], ['William Henry Gates', 'Bill Gates'], ['Jonathan Smith', 'Jonathon Smith'],
  ['Katherine Johnson', 'Catherine Johnson'], ['J. Smith', 'John Smith'], ['Dr. Ayman al-Zawahiri', 'Ayman Zawahiri'], ['Michael Schumacher', 'Michael Schumaher'],
  ['Joaquin Guzman Loera', 'Joaquín Archivaldo Guzmán Loera'], ['Pablo Escobar Gaviria', 'Pablo Emilio Escobar'], ['Søren Kierkegaard', 'Soren Kierkegaard'],
  ['Ayatollah Ruhollah Khomeini', 'Ruhollah Khomeini'], ['Kadyrov Ramzan Akhmatovich', 'Ramzan Kadyrov'],
  ['ACME Holdings Ltd', 'Acme Holding Limited', 'organisation'], ['Rosneft Oil Company PJSC', 'PJSC Rosneft', 'organisation'],
  ['Gazprom Neft', 'GAZPROM NEFT PJSC', 'organisation'], ['Hezbollah', 'Hizballah', 'organisation'], ['Wagner Group', 'Vagner Group', 'organisation'],
  ['Bank Melli Iran', 'Bank Melli', 'organisation'], ['Sovcombank', 'Sovkombank PJSC', 'organisation'],
];

/** Not one name: a shared part only, alike in sound only, different people. */
const DIFFERENT: [string, string, NameKind?][] = [
  ['Ivan Petrov', 'Ivan Ivanov'], ['John Smith', 'Jane Smith'], ['Mohammed Hussein', 'Mohammed Ali'], ['Ahmed Khan', 'Ahmed Rashid'],
  ['Viktor Bout', 'Viktor Yanukovych'], ['Dmitry Medvedev', 'Dmitry Peskov'], ['Kim Jong Un', 'Kim Dae Jung'], ['Zhang Wei', 'Zhang Yimou'],
  ['Michael Jordan', 'Michael Owen'], ['Robert Smith', 'Robert Brown'], ['Hassan Rouhani', 'Hassan Nasrallah'], ['Ali Hassan', 'Hassan Ali Khan Durrani'],
  ['Oleg Deripaska', 'Oleg Tinkov'], ['Roman Abramovich', 'Roman Polanski'], ['Sergei Lavrov', 'Sergei Shoigu'], ['Alisher Usmanov', 'Alexander Usmanov'],
  ['Peter Brown', 'Peter Browne-Wilkinson'], ['Gazprom Neft', 'Gazprombank', 'organisation'], ['Bank Melli Iran', 'Bank Mellat', 'organisation'],
  ['Wagner Group', 'Wagner Consulting', 'organisation'], ['Rosneft', 'Rostec', 'organisation'], ['Maria Ivanova', 'Marina Ivanova'],
  ['Mario Rossi', 'Maria Rossi'], ['Abdul Karim', 'Abdul Rahman'], ['Yusuf Ahmed', 'Yasin Ahmed'], ['Sara Khan', 'Imran Khan'],
  ['Mohammed bin Salman', 'Mohammed bin Rashid'],
];

/**
 * A name scoring this or more is a candidate, weighed with the other identifiers (date of birth,
 * nationality) before anything is raised: recall is measured here. A name alone scoring
 * STRONG or more is as good as raised: precision is measured there.
 */
const REVIEW = 0.7;
const STRONG = 0.85;

describe('names as text (D307)', () => {
  test('scripts are told apart, and transliterated by their schemes', () => {
    assert.deepEqual(['Ivan', 'Иван', 'محمد', 'שלום', 'Αλέξης', '김정은', 'かな', '習近平'].map(scriptOf),
      ['latin', 'cyrillic', 'arabic', 'hebrew', 'greek', 'hangul', 'kana', 'han']);
    assert.equal(toLatin('Søren Kierkegaard'), 'soren kierkegaard');
    assert.equal(toLatin('Иван Петров'), 'ivan petrov');
    assert.equal(toLatin('Юрий Щукин'), 'iurii shchukin');
    assert.equal(toLatin('Олексій Резніков'), 'oleksii reznikov', 'Ukrainian, told by its і');
    assert.equal(toLatin('Георгій'), 'heorhii', 'Ukrainian: г as h');
    assert.equal(toLatin('Володимир'), 'volodimir', 'with no letter only Ukrainian has, read as Russian');
    assert.equal(toLatin('Αλέξης Τσίπρας'), 'alexis tsipras');
    assert.equal(toLatin('محمد'), 'mhmd', 'Arabic writes no short vowels');
    assert.equal(toLatin('김정은'), 'gim jeong eun');
    assert.equal(toLatin('しんぞう'), 'shinzou');
    assert.equal(toLatin('キッチン'), 'kitchin');
  });

  test('a consonant skeleton meets a name written without vowels', () => {
    assert.deepEqual(['mohammed', 'muhammad', 'mhmd'].map(skeleton), ['mhmd', 'mhmd', 'mhmd']);
    assert.equal(skeleton('hussein'), skeleton('hsin'));
    assert.equal(skeleton('abdullah'), skeleton('bdallh'));
  });

  test('strings: Jaro-Winkler and the optimal string alignment distance', () => {
    assert.equal(Number(jaroWinkler('martha', 'marhta').toFixed(4)), 0.9611);
    assert.equal(jaroWinkler('abc', 'abc'), 1);
    assert.equal(jaroWinkler('', 'x'), 0);
    assert.equal(osaDistance('ca', 'ac'), 1, 'a transposition is one edit');
    assert.equal(osaDistance('kitten', 'sitting'), 3);
  });
});

describe('parsing names (D307)', () => {
  const shape = (input: Parameters<typeof parseName>[0], kind?: NameKind) => {
    const p = parseName(input, kind);
    return [p.kind, p.typesSure, p.parts.map((x) => `${x.text}:${x.type}`)];
  };
  test('the family name is taken from what says it: names apart, a comma, capitals; otherwise by order, unsure', () => {
    assert.deepEqual(shape({ given: 'Ivan Sergeevich', family: 'Petrov' }), ['person', true, ['ivan:given', 'sergeevich:middle', 'petrov:family']]);
    assert.deepEqual(shape('PETROV, Ivan'), ['unknown', true, ['ivan:given', 'petrov:family']]);
    assert.deepEqual(shape('PETROV Ivan'), ['unknown', true, ['petrov:family', 'ivan:given']]);
    assert.deepEqual(shape('Ivan Petrov'), ['unknown', false, ['ivan:given', 'petrov:family']]);
  });
  test('titles, particles, suffixes and initials are typed; a legal form makes an organisation', () => {
    assert.deepEqual(shape('Sheikh Khalid bin Mohammed Jr'), ['unknown', false, ['sheikh:honorific', 'khalid:given', 'bin:particle', 'mohammed:family', 'jr:suffix']]);
    assert.deepEqual(shape('J. R. Smith'), ['unknown', false, ['j:initial', 'r:initial', 'smith:family']]);
    assert.deepEqual(shape('Acme Trading Holdings LLC'), ['organisation', false, ['acme:word', 'trading:organisation_word', 'holdings:organisation_word', 'llc:legal_form']]);
  });
});

describe('matching names (D307)', () => {
  const score = ([a, b, kind]: [string, string, NameKind?]) => compareNames(parseName(a, kind), parseName(b, kind)).score;

  test(`recall: every pair that is one name scores ${REVIEW} or more`, () => {
    const missed = SAME.filter((pair) => score(pair) < REVIEW).map((pair) => `${pair[0]} / ${pair[1]}: ${score(pair)}`);
    assert.deepEqual(missed, [], 'none is missed');
  });

  test(`precision: no pair that is not one name scores ${STRONG} or more`, () => {
    const raised = DIFFERENT.filter((pair) => score(pair) >= STRONG).map((pair) => `${pair[0]} / ${pair[1]}: ${score(pair)}`);
    assert.deepEqual(raised, [], 'none is raised');
  });

  test('a match explains itself part by part, and identical names are exact', () => {
    const m = compareNames(parseName('Mohammed Al-Tikriti'), parseName('Muhammad Altikriti'));
    assert.deepEqual(m.matches.map((x) => [x.a, x.b, x.how]), [[[0], [0], 'equivalent'], [[1, 2], [1], 'exact']], 'Al and Tikriti stand together for Altikriti');
    assert.equal(compareNames(parseName('Ivan Petrov'), parseName('Ivan Petrov')).level, 'exact');
    assert.equal(compareNames(parseName('Ivan Petrov'), parseName('Ivan Ivanov')).level, 'none');
  });

  test('a rare shared name counts for more than a common one', () => {
    const population = ['Mohammed Ali', 'Mohammed Hassan', 'Mohammed Omar', 'Mohammed Khan', 'Mohammed Rashid', 'Ivan Zhukov'].map((n) => parseName(n));
    const rarity = rarityOf(population);
    const common = compareNames(parseName('Mohammed Karimov'), parseName('Mohammed Usmanov'), rarity).score;
    const rare = compareNames(parseName('Ivan Zhukov'), parseName('Pavel Zhukov'), rarity).score;
    assert.ok(rare > common, `sharing Zhukov (${rare}) says more than sharing Mohammed (${common})`);
  });

  test('blocking keys: every pair that is one name shares one, so none is missed before it is compared', () => {
    const unblocked = SAME.filter(([a, b, kind]) => {
      const ka = new Set(blockingKeys(parseName(a, kind)));
      return !blockingKeys(parseName(b, kind)).some((k) => ka.has(k));
    });
    assert.deepEqual(unblocked, []);
  });
});
