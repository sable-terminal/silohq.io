// ENG-790: how a found link's records behave, as evidence that it is a reference (pure).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { agreementTest, chernoffAtLeast, couldContradict, datedFields, dateValue, DAY_MS, echoTest, isLife, isStamp, lifeEnd, lifeStart, siblingTest, timeTest, type DatedPair } from '../../src/utils/linkBehaviour.util.ts';

/** mulberry32: the same draws every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const day = (n: number) => n * DAY_MS;
const pad = (n: number) => String(n).padStart(5, '0');

/**
 * People numbered in the order hired over ten years, a fifth leaving in the last three; work over those three years.
 * Hiring dates follow the numbers, as most systems number people.
 */
function staff(r: () => number) {
  return Array.from({ length: 500 }, (_, i) => {
    const from = day(Math.floor((i / 500) * 3_650));
    const to = r() < 0.35 ? day(2_550 + Math.floor(r() * 1_095)) : null;
    return { key: `S${pad(i + 1)}`, from, to: to !== null && to > from ? to : null };
  });
}
const workDays = (r: () => number, n: number) => Array.from({ length: n }, () => day(2_555 + Math.floor(r() * 1_095))).sort((a, b) => a - b);

describe('time: a record names something that existed on its date', () => {
  test('a person named on work done while they were employed is a reference, one record in a hundred in error', () => {
    const r = seeded(1);
    const people = staff(r);
    const pairs: DatedPair[] = workDays(r, 3_000).map((at) => {
      const live = people.filter((p) => p.from <= at && (p.to === null || at <= p.to));
      const p = r() < 0.01 ? people[Math.floor(r() * people.length)]! : live[Math.floor(r() * live.length)]!;
      return { at, ...p };
    });
    const f = timeTest(pairs, true);
    assert.equal(f.verdict, 'supports', JSON.stringify(f));
    assert.ok(f.observed >= 0.98);
  });

  test('badges numbered like staff and given out in date order do not pass: chance among neighbouring numbers is as good', () => {
    const r = seeded(2);
    const people = staff(r);
    const days = workDays(r, 3_000);
    const pairs: DatedPair[] = days.map((at, i) => ({ at, ...people[Math.floor((i / days.length) * (people.length - 1))]! }));
    for (const bounded of [false, true]) assert.notEqual(timeTest(pairs, bounded).verdict, 'supports', `bounded ${bounded}`);
  });

  test('codes of another kind that fall among the older records only (stores bays labelled like the first depots) do not pass', () => {
    const r = seeded(3);
    // 36 depots, the first 30 open throughout, six opened late; a few closed.
    const depots = Array.from({ length: 36 }, (_, i) => ({
      key: `D${String(i + 1).padStart(2, '0')}`, from: i < 30 ? day(i * 50) : day(2_700 + i * 20), to: r() < 0.1 ? day(2_900 + Math.floor(r() * 600)) : null,
    }));
    const pairs: DatedPair[] = workDays(r, 3_800).map((at) => ({ at, ...depots[Math.floor(r() * 24)]! }));
    for (const bounded of [false, true]) assert.notEqual(timeTest(pairs, bounded).verdict, 'supports', `bounded ${bounded}`);
  });

  test('values naming records at random, whose lives chance often misses, contradict it', () => {
    const r = seeded(4);
    const records = Array.from({ length: 200 }, (_, i) => {
      const from = day(Math.floor(r() * 3_000));
      return { key: `P-${pad(Math.floor(r() * 90_000))}${i}`, from, to: from + day(200 + Math.floor(r() * 400)) };
    });
    const pairs: DatedPair[] = workDays(r, 2_000).map((at) => ({ at, ...records[Math.floor(r() * records.length)]! }));
    assert.equal(timeTest(pairs, true).verdict, 'contradicts');
  });

  test('too few records, or too few named, say nothing', () => {
    const people = staff(seeded(5)).slice(0, 5);
    const pairs: DatedPair[] = Array.from({ length: 100 }, (_, i) => ({ at: day(3_000), ...people[i % 5]! }));
    assert.equal(timeTest(pairs, true).verdict, 'insufficient');
    assert.equal(timeTest(pairs.slice(0, 10), true).verdict, 'insufficient');
  });
});

describe('ENG-794: whether the records could have contradicted a link (what lets Silo\'s AI\'s reading settle it)', () => {
  test('a test over lives chance often misses could; one over lives that last throughout, or one that never ran, could not', () => {
    const r = seeded(8);
    const short = Array.from({ length: 200 }, (_, i) => { const from = day(Math.floor(r() * 3_000)); return { key: `P-${pad(i)}`, from, to: from + day(300) }; });
    const atRandom: DatedPair[] = workDays(r, 2_000).map((at) => ({ at, ...short[Math.floor(r() * short.length)]! }));
    assert.equal(couldContradict(timeTest(atRandom, true)), true, 'chance well short of all');
    const lasting = Array.from({ length: 50 }, (_, i) => ({ key: `D${pad(i)}`, from: day(i), to: null }));
    const throughout: DatedPair[] = workDays(r, 2_000).map((at) => ({ at, ...lasting[Math.floor(r() * lasting.length)]! }));
    assert.equal(couldContradict(timeTest(throughout, false)), false, 'every record existed throughout: chance is all of them');
    assert.equal(couldContradict(timeTest(throughout.slice(0, 5), false)), false, 'too few to run');
  });
});

describe('agreement: the same record reached by two paths', () => {
  test('a despatch\'s consignee is its order\'s customer, now and then a related account', () => {
    const r = seeded(6);
    const pairs = Array.from({ length: 2_000 }, () => {
      const via = `A${pad(1 + Math.floor(r() * 900))}`;
      return { via, direct: r() < 0.98 ? via : `A${pad(1 + Math.floor(r() * 900))}` };
    });
    assert.equal(agreementTest(pairs).verdict, 'supports');
  });

  test('two paths that agree no more than chance, or over a handful of values, support nothing and contradict nothing', () => {
    const r = seeded(7);
    const random = Array.from({ length: 2_000 }, () => ({ via: `A${pad(1 + Math.floor(r() * 900))}`, direct: `A${pad(1 + Math.floor(r() * 900))}` }));
    assert.equal(agreementTest(random).verdict, 'insufficient');
    const few = Array.from({ length: 2_000 }, () => ({ via: 'A00001', direct: 'A00001' }));
    assert.equal(agreementTest(few).verdict, 'insufficient', 'one value agreeing with itself shows nothing');
  });
});

describe('the arithmetic', () => {
  test('the Chernoff bound: certain at or below the rate, vanishing far above it over many', () => {
    assert.equal(chernoffAtLeast(50, 100, 0.5), 1);
    assert.ok(chernoffAtLeast(99, 100, 0.5) < 1e-20);
    assert.ok(chernoffAtLeast(990, 1_000, 0.95) < 1e-9);
    assert.ok(chernoffAtLeast(96, 100, 0.95) > 0.1);
  });

  test('a life: its start no later than its end in nearly all records holding both', () => {
    assert.equal(isLife([{ from: 1, to: 2 }, { from: 3, to: null }]), true);
    assert.equal(isLife([{ from: day(10), to: day(2) }, { from: day(20), to: day(5) }]), false);
  });
});

describe('ENG-797: dates as systems write them', () => {
  test('ISO, SAP\'s YYYYMMDD, OData\'s /Date(ms)/ and epoch milliseconds; never epoch seconds or an impossible day', () => {
    const day = Date.UTC(2024, 11, 31);
    assert.equal(dateValue('2024-12-31'), day);
    assert.equal(dateValue('2024-12-31T10:00:00Z'), day + 10 * 3_600_000);
    assert.equal(dateValue('20241231'), day, 'SAP DATS');
    assert.equal(dateValue('/Date(1735603200000)/'), day, 'OData v2');
    assert.equal(dateValue('/Date(1735603200000+0000)/'), day);
    assert.equal(dateValue(1735603200000), day, 'epoch milliseconds, as CRMs return them');
    assert.equal(dateValue('1735603200000'), day);
    assert.equal(dateValue(1735603200), null, 'ten digits are more often an identifier');
    assert.equal(dateValue('20240231'), null, 'the 31st of February is no date');
    assert.equal(dateValue('00000000'), null, 'SAP\'s empty date');
    assert.equal(dateValue('C1000234'), null);
    assert.equal(dateValue('12345678'), null, 'a code of eight digits reads as no date');
  });

  test('a database\'s time with no zone (2009-01-01 00:00:00) is read as UTC, the day it says, in any zone the server runs in', () => {
    assert.equal(dateValue('2009-01-01 00:30:00'), Date.UTC(2009, 0, 1, 0, 30));
    assert.equal(dateValue('2005-05-24 22:53:30.000'), Date.UTC(2005, 4, 24, 22, 53, 30));
    assert.equal(dateValue('2024-07-01T23:30'), Date.UTC(2024, 6, 1, 23, 30));
    assert.equal(dateValue('2024-07-01T23:30:00+01:00'), Date.UTC(2024, 6, 1, 22, 30), 'a zone written is kept');
  });

  test('a date in or after the year 9000 means no end; a life cannot start then', () => {
    assert.equal(lifeEnd('99991231'), null, 'SAP\'s open end');
    assert.equal(lifeEnd('9999-12-31'), null);
    assert.equal(lifeStart('99991231'), null);
    assert.equal(lifeEnd('20261231'), Date.UTC(2026, 11, 31));
  });

  test('a field is dated where nine in ten of a sample of its values are dates, however it is typed', () => {
    const sample = Array.from({ length: 20 }, (_, i) => ({
      erdat: `2024${String((i % 12) + 1).padStart(2, '0')}15`, datbi: i % 3 === 0 ? '99991231' : '20251231', created: `/Date(${1700000000000 + i * 86_400_000})/`,
      kunnr: String(1000000 + i).padStart(10, '0'), name: `Customer ${i}`, aedat: i < 4 ? '00000000' : '20240101', amount: 1000 + i,
    }));
    assert.deepEqual(datedFields(sample, ['erdat', 'datbi', 'created', 'kunnr', 'name', 'aedat', 'amount']), ['erdat', 'datbi', 'created', 'aedat']);
    assert.deepEqual(datedFields(sample.slice(0, 3), ['erdat']), [], 'too few values to say');
  });
});

describe('ENG-801: the details a link\'s records copy from the records they name', () => {
  const r = seeded(801);
  const towns = Array.from({ length: 40 }, (_, i) => `town ${i + 1}`);
  const customers = new Map(Array.from({ length: 300 }, (_, i) => [`A${pad(i + 1)}`, towns[Math.floor(r() * towns.length)]!]));
  const keys = [...customers.keys()];
  const pick = () => keys[Math.floor(r() * keys.length)]!;

  test('invoices carrying their customer\'s town, now and then another: supported, far above chance', () => {
    const rows = Array.from({ length: 800 }, () => { const key = pick(); return { key, value: r() < 0.96 ? customers.get(key)! : towns[Math.floor(r() * towns.length)]! }; });
    const f = echoTest(rows, customers);
    assert.equal(f.verdict, 'supports');
    assert.ok(f.observed > 0.95 && f.chance < 0.1, `observed ${f.observed}, chance ${f.chance}`);
  });

  test('a town of their own, as chance would match it: nothing either way (a disagreement contradicts nothing)', () => {
    const rows = Array.from({ length: 800 }, () => ({ key: pick(), value: towns[Math.floor(r() * towns.length)]! }));
    const f = echoTest(rows, customers);
    assert.equal(f.verdict, 'insufficient');
    assert.ok(f.ran);
  });

  test('codes that only follow their numbering (an area in each code\'s number): their neighbours agree as well, so nothing', () => {
    // Each record's area follows its number, so a code numbered like a customer shares its area with the customers near it.
    const areaOf = (k: string) => `area ${Math.floor(Number(k.slice(1)) / 10)}`;
    const named = new Map(keys.map((k) => [k, areaOf(k)]));
    const rows = Array.from({ length: 800 }, () => { const key = pick(); const near = Math.min(300, Math.max(1, Number(key.slice(1)) + Math.floor(r() * 3) - 1)); return { key, value: areaOf(`A${pad(near)}`) }; });
    const f = echoTest(rows, named);
    assert.notEqual(f.verdict, 'supports', `observed ${f.observed}, chance ${f.chance}`);
  });

  test('a detail with few values (a currency, a yes or no) supports nothing, however well it agrees', () => {
    const named = new Map(keys.map((k) => [k, r() < 0.9 ? 'gbp' : 'eur']));
    const rows = Array.from({ length: 800 }, () => { const key = pick(); return { key, value: named.get(key)! }; });
    assert.equal(echoTest(rows, named).verdict, 'insufficient');
  });
});

describe('ENG-801: two fields of one record both named for the same kind of record', () => {
  const r = seeded(802);
  const stops = Array.from({ length: 900 }, (_, i) => `ST${pad(i + 1)}`);
  const pick = () => stops[Math.floor(r() * stops.length)]!;

  test('a panel\'s stop and another party\'s reference written like stops, naming different stops: they cannot both be the stop', () => {
    const pairs = Array.from({ length: 600 }, () => ({ direct: pick(), via: pick() }));
    const f = siblingTest(pairs);
    assert.equal(f.verdict, 'contradicts');
    assert.ok(f.observed < 0.05);
  });

  test('two fields that agree (a stop and its copy), or too few records to say: nothing', () => {
    const same = Array.from({ length: 600 }, () => { const s = pick(); return { direct: s, via: r() < 0.97 ? s : pick() }; });
    assert.equal(siblingTest(same).verdict, 'insufficient');
    assert.equal(siblingTest(Array.from({ length: 10 }, () => ({ direct: pick(), via: pick() }))).verdict, 'insufficient');
  });
});

describe('ENG-801: dates that say nothing of when a record began', () => {
  test('a stamp: the day a load or migration wrote, shared by half the records or more; a spread of days is no stamp', () => {
    const live = Date.UTC(2006, 1, 14);
    assert.equal(isStamp(Array.from({ length: 600 }, (_, i) => live + (i % 50) * 1_000)), true, 'every customer created the day the system went live');
    assert.equal(isStamp(Array.from({ length: 600 }, (_, i) => live + i * DAY_MS)), false);
    assert.equal(isStamp([live, live, live]), false, 'too few to say');
  });

  test('where chance puts almost nothing within a life (every reference made before every record began), nothing is contradicted, and nothing could be', () => {
    const r = seeded(803);
    // Payments made in 2005 naming customers whose only date is 2006: a true link, a date that is no start.
    const pairs: DatedPair[] = Array.from({ length: 2_000 }, () => {
      const k = Math.floor(r() * 600);
      return { at: Date.UTC(2005, 5, 1) + Math.floor(r() * 200) * DAY_MS, key: `C${pad(k)}`, from: Date.UTC(2006, 1, 14) + k * DAY_MS, to: null };
    });
    const f = timeTest(pairs, false);
    assert.ok(f.chance < 0.05);
    assert.equal(f.verdict, 'insufficient');
    assert.equal(couldContradict(f), false);
  });
});
