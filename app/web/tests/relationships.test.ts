// C.H.A.O.S in the web client (ENG-638): how a found link stands, in words, on the map of what Silo understands; and
// each link an answer followed, with how Silo knows it, under "Where it came from".

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { linksFollowed } from '../src/results/links.result.ts';
import { chainWords, checkedOf, hierarchyWords, keyedElsewhere, keyFieldsOf, keyWrittenAs, type Chain, type Pattern } from '../src/views/ontology/relationshipWords.view.ts';

const pattern = (over: Partial<Pattern> = {}): Pattern => ({
  id: '01a00000-0000-7000-8000-000000000001', state: 'inferred', stale: false, staleCause: null, confidence: 0.1, tested: 0, matched: 0,
  origin: 'value_overlap', expectedCardinality: 'one_to_many',
  holder: { connectionId: '01a00000-0000-7000-8000-0000000000a1', object: 'batches', field: 'part_ref' },
  target: { connectionId: '01a00000-0000-7000-8000-0000000000a2', object: 'parts', field: 'part_number' },
  linkTypeId: null, routeId: null, keyTransform: null, extraKeyFields: null, keyConditions: null, hierarchy: null, validatedAt: null, confirmedAt: null, statement: null, updatedAt: '2026-12-17T10:00:00Z', ...over,
});

describe('how a found link stands', () => {
  test('in plain words: not yet checked, checked, confirmed, being checked again, did not hold, declared', () => {
    assert.equal(checkedOf(undefined).label, 'Not yet checked');
    assert.equal(checkedOf(pattern()).label, 'Not yet checked');
    const checked = checkedOf(pattern({ state: 'validated', validatedAt: '2026-12-17T10:00:00Z' }));
    assert.equal(checked.label, 'Checked against the data');
    assert.equal(checked.tone, 'ok');
    assert.match(checked.detail, /^Checked on /);
    assert.equal(checkedOf(pattern({ state: 'confirmed', confirmedAt: '2026-12-17T10:00:00Z' })).label, 'Confirmed by a person');
    const disputed = checkedOf(pattern({ state: 'validated', stale: true, staleCause: 'disputed by a person: wrong field' }));
    assert.equal(disputed.label, 'Being checked again');
    assert.equal(disputed.detail, 'disputed by a person: wrong field');
    assert.equal(checkedOf(pattern({ state: 'rejected', stale: true })).tone, 'danger', 'a rejected link stays rejected, stale or not');
    assert.equal(checkedOf(pattern({ origin: 'declared_key', state: 'confirmed' })).label, 'Declared');
  });

  test('a key written differently on each side is said in plain words (CH-78)', () => {
    assert.equal(keyWrittenAs(pattern()), null, 'written the same way: nothing to say');
    const numbered = pattern({ keyTransform: { kind: 'numbered', holder: { prefix: '', suffix: '', width: 0, check: null }, target: { prefix: 'PN-', suffix: '', width: 5, check: null } } });
    assert.equal(keyWrittenAs(numbered), 'The key is written differently: a plain number in batches, "PN-" followed by 5 digits in parts. Silo converts it.');
    assert.equal(keyWrittenAs(pattern({ keyTransform: { kind: 'case', holder: 'lower', target: 'upper' } })), 'The key is in lower case in batches and upper case in parts. Silo converts it.');
  });

  test('a key of several fields shows them together (ENG-641)', () => {
    assert.deepEqual(keyFieldsOf(pattern()), { holder: 'batches.part_ref', target: 'parts.part_number' });
    const location = pattern({
      holder: { connectionId: '01a00000-0000-7000-8000-0000000000a1', object: 'batches', field: 'site' },
      target: { connectionId: '01a00000-0000-7000-8000-0000000000a2', object: 'locations', field: 'site' },
      extraKeyFields: [{ foreignKeyField: 'local_no', referencedField: 'bay' }],
    });
    assert.deepEqual(keyFieldsOf(location), { holder: 'batches.site + local_no', target: 'locations.site + bay' });
  });

  test('a hierarchy is said: how deep, and any loops (ENG-641)', () => {
    assert.equal(hierarchyWords(pattern()), null);
    assert.equal(hierarchyWords(pattern({ hierarchy: { via: 'pairs', partnerField: 'parent_part', levels: 5, deeper: false, cycles: 1, records: 40, whole: true } })),
      'parts within parts: up to 5 levels deep, 1 loop (a record found within itself).');
  });

  test('a group of records keyed in another field is said, one sentence each (ENG-641)', () => {
    assert.deepEqual(keyedElsewhere(pattern()), []);
    assert.deepEqual(keyedElsewhere(pattern({ keyConditions: [{ whenField: 'supplier_id', values: ['SUP-010'], field: 'vendor_part' }] })),
      ['Records of batches whose supplier_id is SUP-010 hold the key in vendor_part. Silo follows that field for them.']);
  });
});

describe('routes proven end to end (CH-79)', () => {
  test('named in order, what each start gives, and whether every link still stands', () => {
    const names: Record<string, string> = { b: 'Batches', p: 'Parts', d: 'PADs' };
    const chain: Chain = {
      id: '01a00000-0000-7000-8000-0000000000d1', multiplies: false, uses: 3, lastProvenAt: '2026-12-18T10:00:00Z', stands: true,
      hops: [{ linkTypeId: 'l1', routeId: 'r1', fromTypeId: 'b', toTypeId: 'p' }, { linkTypeId: 'l2', routeId: 'r2', fromTypeId: 'p', toTypeId: 'd' }],
    };
    assert.deepEqual(chainWords(chain, (id) => names[id]!), { route: 'Batches → Parts → PADs', gives: 'One for each', standing: { label: 'Proven', tone: 'ok' } });
    assert.equal(chainWords({ ...chain, stands: false, multiplies: true }, (id) => names[id]!).standing.tone, 'warn');
    assert.equal(chainWords({ ...chain, multiplies: true }, (id) => names[id]!).gives, 'Several for each');
  });
});

describe('the links an answer followed', () => {
  test('each once, with how Silo knows it, named as the reader names the link', () => {
    const lineage = [
      { route: [{ linkTypeId: 'l1', routeId: 'r1', validation: { id: 'v1', at: '2026-12-17T10:00:00Z' } }] },
      { route: [{ linkTypeId: 'l1', routeId: 'r1', validation: { id: 'v1', at: '2026-12-17T10:00:00Z' } }, { linkTypeId: 'l2', routeId: 'r2', confirmed: true as const }] },
      { route: [{ linkTypeId: 'l3', routeId: 'r3' }] },
      { route: [] },
    ];
    const names = { link: (id: string) => ({ l1: 'has batches', l2: 'has inspections' } as Record<string, string>)[id] };
    const followed = linksFollowed({ lineage } as never, names);
    assert.equal(followed.length, 3, 'a link followed by two columns is said once');
    assert.match(followed[0]!.words, /^Has batches: found from the values and checked against the data on /);
    assert.equal(followed[1]!.words, 'Has inspections: found from the values and confirmed by a person');
    assert.equal(followed[2]!.words, 'A link: declared by the system or a person');
  });
});
