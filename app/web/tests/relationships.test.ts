// C.H.A.O.S in the web client (ENG-638): how a found link stands, in words, on the map of what Silo understands; and
// each link an answer followed, with how Silo knows it, under "Where it came from".

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { evidenceIdsOf, linksFollowed, proofWords } from '../src/results/links.result.ts';
import { asOfWords, chainWords, checkedOf, FOUND_WORDS, hierarchyWords, keyedElsewhere, keyFieldsOf, keyWrittenAs, meaningWords, rowsOfJoins, scoreWords, withheldWords, type Chain, type Pattern } from '../src/views/ontology/relationshipWords.view.ts';

const pattern = (over: Partial<Pattern> = {}): Pattern => ({
  id: '01a00000-0000-7000-8000-000000000001', state: 'inferred', stale: false, staleCause: null, confidence: 0.1, tested: 0, matched: 0,
  origin: 'value_overlap', expectedCardinality: 'one_to_many',
  holder: { connectionId: '01a00000-0000-7000-8000-0000000000a1', object: 'batches', field: 'part_ref' },
  target: { connectionId: '01a00000-0000-7000-8000-0000000000a2', object: 'parts', field: 'part_number' },
  linkTypeId: null, routeId: null, keyTransform: null, extraKeyFields: null, keyConditions: null, hierarchy: null, validatedAt: null, confirmedAt: null, statement: null, updatedAt: '2026-12-17T10:00:00Z', evidenceWithheld: false,
  meaning: { role: 'part', says: 'target', authority: 'names', words: null, documented: null, established: true }, asOf: null, score: null, ...over,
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

  test('ENG-788: one used on Silo\'s AI\'s reading says so, and names the link so a person may say from the answer that it is wrong', () => {
    const lineage = [{ route: [{
      linkTypeId: 'l1', routeId: 'r1', validation: { id: 'v1', at: '2026-12-27T10:00:00Z' }, patternId: 'p1',
      meaning: { role: 'approver', authority: 'ai', words: null },
    }, { linkTypeId: 'l2', routeId: 'r2', meaning: { role: 'part', authority: 'names', words: null } }] }];
    const followed = linksFollowed({ lineage } as never, { link: (id: string) => ({ l1: 'approved by', l2: 'part' } as Record<string, string>)[id] });
    assert.match(followed[0]!.words, /Silo's AI read it as the approver; if that is wrong, say so and answers stop using it$/);
    assert.deepEqual(followed[0]!.aiRead, { patternId: 'p1', role: 'approver' });
    assert.equal(followed[1]!.aiRead, undefined, 'a link whose name says it has nothing to put right here');
  });
});

describe('what a link means, and when it holds (stage 6, ENG-642)', () => {
  test('a link named for what it refers to, one named for something else, one in a person\'s words', () => {
    assert.equal(meaningWords(pattern({ meaning: { role: 'installed part', says: 'target', authority: 'names', words: null, documented: null, established: true }, holder: { connectionId: '01a00000-0000-7000-8000-0000000000a1', object: 'batches', field: 'installed_part' } })),
      'Each batch names its installed part in installed_part, as the field\'s name says.');
    const station = pattern({
      state: 'validated', validatedAt: '2026-12-18T10:00:00Z', meaning: { role: 'station', says: 'role', authority: 'none', words: null, documented: null, established: false },
      holder: { connectionId: '01a00000-0000-7000-8000-0000000000a1', object: 'batches', field: 'station' }, target: { connectionId: '01a00000-0000-7000-8000-0000000000a2', object: 'stores', field: 'store_code' },
    });
    assert.equal(checkedOf(station).label, 'Needs a person\'s word', 'its values hold, but it is not used');
    assert.match(meaningWords(station), /^Every value checked is a store's key, but station is named "station", and nothing says what it names is a store\. Answers do not use it until/);
    assert.equal(meaningWords(pattern({ state: 'confirmed', meaning: { role: 'the supplier that made it', says: 'role', authority: 'person', words: 'the supplier that made it', documented: null, established: true } })),
      'In a person\'s words: the supplier that made it.');
  });

  test('a key held once per period, and one record replacing another', () => {
    assert.equal(asOfWords(pattern({ asOf: { holderTime: 'made_on', from: 'effective_from', to: 'effective_to' }, target: { connectionId: '01a00000-0000-7000-8000-0000000000a2', object: 'revisions', field: 'part_number' } })),
      'revisions holds each key once per period, from effective_from to effective_to. Silo joins each batch to the one in effect on its made_on, never the latest by default.');
    assert.equal(asOfWords(pattern()), null);
    assert.equal(hierarchyWords(pattern({ hierarchy: { via: 'self', partnerField: null, levels: 3, deeper: false, cycles: 0, records: 12, whole: true }, meaning: { role: 'superseded by', says: 'replacement', replacement: 'replaced_by', authority: 'names', words: null, documented: null, established: true } })),
      'One parts record replacing another: up to 3 in a row.');
  });

  test('an answer says what each link it followed means, the time it was followed at, and what is shown as it is now', () => {
    const followed = linksFollowed({
      lineage: [{
        route: [{
          linkTypeId: 'l1', routeId: 'r1', validation: { id: 'v1', at: '2026-12-18T09:00:00Z' },
          meaning: { role: 'installed part', authority: 'names', words: null }, asOf: { field: 'made_on', unknown: 1 },
        }, { linkTypeId: 'l2', routeId: 'r2', changedSince: { field: 'updated_at', changed: 2, of: 3 } }],
      }],
    } as never, { link: (id: string) => (id === 'l1' ? 'revision installed' : 'part installed') });
    assert.match(followed[0]!.words, /It is the installed part, as the field's name says; if that is wrong, say so and answers stop using it\. Followed at each record's made_on, to the record in effect then; for 1 record none was in effect then, so that is unknown and nothing is shown$/);
    assert.match(followed[1]!.words, /2 of the 3 records reached changed after the record naming them \(by updated_at\), and their system keeps no history: they are shown as they are now$/);
  });
});

describe('discovered from everything (stage 7, ENG-643)', () => {
  test('a documented meaning, and the scorer\'s estimate said as what it is for', () => {
    assert.equal(meaningWords(pattern({ meaning: { role: 'manufacturer', says: 'role', authority: 'documented', words: null, documented: 'the supplier that made the asset', established: true } })),
      'Documented: the supplier that made the asset.');
    assert.match(scoreWords(pattern({ score: 0.874 }))!, /^Silo's estimate before checking: 87% likely a true link\. It decides what Silo checks first, never what answers use\.$/);
    assert.equal(scoreWords(pattern()), null);
    assert.equal(FOUND_WORDS['written'], 'Written down');
  });

  test('rows of joins pasted from a spreadsheet: a heading skipped, tabs or commas, a line that does not read counted', () => {
    const read = rowsOfJoins('table,field,refers to table,refers to field,description\norders,customer_id,customers,id,the customer who placed it\nassets\tmaker\tsuppliers\tsupplier_code\nbroken\nlines,note,,,a free-text note');
    assert.deepEqual(read.rows, [
      { from: { object: 'orders', field: 'customer_id' }, to: { object: 'customers', field: 'id' }, description: 'the customer who placed it' },
      { from: { object: 'assets', field: 'maker' }, to: { object: 'suppliers', field: 'supplier_code' } },
      { from: { object: 'lines', field: 'note' }, description: 'a free-text note' },
    ]);
    assert.equal(read.unread, 1);
  });
});

describe('proof that can be re-run (stage 8, ENG-644)', () => {
  test('the validations an answer stood on, once each, and one in a sentence', () => {
    const lineage = [
      { route: [{ linkTypeId: 'l1', routeId: 'r1', validation: { id: 'v1', at: '2026-12-18T09:00:00Z' } }] },
      { route: [{ linkTypeId: 'l1', routeId: 'r1', validation: { id: 'v1', at: '2026-12-18T09:00:00Z' } }, { linkTypeId: 'l2', routeId: 'r2' }] },
    ];
    assert.deepEqual(evidenceIdsOf({ lineage } as never), ['v1']);
    assert.match(proofWords({ holder: { object: 'orders', field: 'supplier_code' }, target: { object: 'suppliers', field: 'supplier_code' }, statement: '200 of 203 values are keys', method: 'containment_beta_v1', createdAt: '2026-12-18T09:00:00Z', scope: { method: 'population' } }),
      /^orders\.supplier_code → suppliers\.supplier_code: 200 of 203 values are keys\. Test containment_beta_v1, every distinct value read, on /);
  });
});

describe('what is not shown (stage 9)', () => {
  test('links the person may not see are counted in words, never named; none says nothing', () => {
    assert.equal(withheldWords(0), null);
    assert.equal(withheldWords(undefined), null);
    assert.equal(withheldWords(1), '1 link on the map is not shown to you: it names systems, fields or types you may not see.');
    assert.equal(withheldWords(3, 'routes'), '3 routes on the map are not shown to you: they name systems, fields or types you may not see.');
  });

  test('a link whose evidence is withheld has no counts to show, and the words do not invent them', () => {
    const p = pattern({ evidenceWithheld: true, confidence: null, tested: null, matched: null, state: 'validated', validatedAt: '2026-12-18T10:00:00Z' });
    assert.equal(checkedOf(p).label, 'Checked against the data');
    assert.equal(scoreWords(p), null);
  });
});
