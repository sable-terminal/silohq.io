// The deterministic walk (spec 39.4, 39.6) on its own, over a fake link reader.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { walk, type WalkEdge, type WalkInput } from '../../src/services/simulation/propagation.service.ts';

const DAY = 86_400;
const edge = (id: string, from: string, to: string, extra: Partial<WalkEdge> = {}): WalkEdge => ({
  id, from, to, via: `l_${id}`, kind: 'hard', source: 'stated', status: 'confirmed', leadSeconds: DAY, bufferSeconds: 0, ...extra,
});

function input(edges: WalkEdge[], links: Record<string, Record<string, string[]>>, extra: Partial<WalkInput> = {}): WalkInput {
  return {
    origins: [{ objectTypeId: 'A', objectId: 'a1', delaySeconds: null }], bounds: { hops: 4, fanOut: 100 },
    edgesFrom: async (types) => edges.filter((e) => types.includes(e.from)), cleared: () => true,
    links: async (e) => ({ kind: 'links', links: new Map(Object.entries(links[e.id] ?? {})) }),
    ...extra,
  };
}

describe('the walk (spec 39.4)', () => {
  test('hard edges fail what they reach; a soft edge delays it and the walk continues delayed; paths are kept apart', async () => {
    const out = await walk(input(
      [edge('e1', 'A', 'B'), edge('e2', 'B', 'C', { kind: 'soft', leadSeconds: 3 * DAY, bufferSeconds: DAY }), edge('e3', 'C', 'D')],
      { e1: { a1: ['b1'] }, e2: { b1: ['c1'] }, e3: { c1: ['d1'] } }));
    const by = (id: string) => out.reached.find((r) => r.objectId === id)!;
    assert.equal(by('b1').delaySeconds, null);
    assert.equal(by('b1').viaSoftEdge, false);
    assert.equal(by('c1').delaySeconds, 2 * DAY);
    assert.equal(by('c1').viaSoftEdge, true);
    assert.equal(by('d1').delaySeconds, 2 * DAY, 'a hard edge carries a delay on, less its buffer');
    assert.deepEqual(by('d1').path.map((e) => e.id), ['e1', 'e2', 'e3']);
  });

  test('an object reached both ways appears once on each side', async () => {
    const out = await walk(input([edge('h', 'A', 'B'), edge('s', 'A', 'B', { kind: 'soft' })], { h: { a1: ['b1'] }, s: { a1: ['b1'] } }));
    assert.deepEqual(out.reached.map((r) => [r.objectId, r.viaSoftEdge]).sort(), [['b1', false], ['b1', true]]);
  });

  test('a delay ends where a buffer absorbs it', async () => {
    const out = await walk(input([edge('e1', 'A', 'B', { bufferSeconds: 2 * DAY })], { e1: { a1: ['b1'] } }, { origins: [{ objectTypeId: 'A', objectId: 'a1', delaySeconds: DAY }] }));
    assert.deepEqual(out.reached, []);
  });

  test('stops: an unconfirmed edge and an uncleared type are reported, never crossed; resource edges are counted', async () => {
    const out = await walk(input(
      [edge('e1', 'A', 'B', { status: 'proposed' }), edge('e2', 'A', 'C'), edge('e3', 'A', 'D', { kind: 'resource' })],
      { e1: { a1: ['b1'] }, e2: { a1: ['c1'] }, e3: { a1: ['d1'] } }, { cleared: (t) => t !== 'C' }));
    assert.deepEqual(out.reached, []);
    assert.deepEqual(out.stopped, [
      { reason: 'unconfirmed_edge', edgeId: 'e1', objectTypeId: null, hop: null },
      { reason: 'uncleared_object_type', edgeId: null, objectTypeId: 'C', hop: null },
    ]);
    assert.equal(out.resourceEdgesSkipped, 1);
  });

  test('fan-out past the bound takes the hop back out and names it; edges past the last hop are a bound too', async () => {
    const wide = await walk(input([edge('e1', 'A', 'B'), edge('e2', 'B', 'C')], { e1: { a1: ['b1'] }, e2: { b1: ['c1', 'c2', 'c3'] } },
      { bounds: { hops: 4, fanOut: 2 } }));
    assert.deepEqual(wide.reached.map((r) => r.objectId), ['b1']);
    assert.equal(wide.boundedAtHop, 2);
    const deep = await walk(input([edge('e1', 'A', 'B'), edge('e2', 'B', 'C')], { e1: { a1: ['b1'] }, e2: { b1: ['c1'] } }, { bounds: { hops: 1, fanOut: 10 } }));
    assert.deepEqual(deep.reached.map((r) => r.objectId), ['b1']);
    assert.equal(deep.boundedAtHop, 2);
    assert.deepEqual(deep.stopped, [{ reason: 'bounded_hop', edgeId: null, objectTypeId: null, hop: 2 }]);
  });

  test('a source over its bound stops the walk at that hop', async () => {
    const out = await walk(input([edge('e1', 'A', 'B')], {}, { links: async () => ({ kind: 'bounded' }) }));
    assert.equal(out.boundedAtHop, 1);
    assert.deepEqual(out.reached, []);
  });
});

describe('each object\'s own buffer and kind (D321)', () => {
  test('per object: the kind and buffer each upstream object gives, the edge\'s own where it gives none', async () => {
    // Parts p1, p2, p3 fail; the part → assembly edge is soft with 2 days' lead; each part's cover is its own buffer; p1 is single-sourced: hard.
    const feeds = edge('e1', 'P', 'A', { kind: 'soft', leadSeconds: 10 * DAY, bufferSeconds: DAY, bufferProperty: { propertyId: 'cover', secondsPerUnit: DAY }, hardProperty: 'single' });
    const perObject = new Map([['p1', { hard: true }], ['p2', { bufferSeconds: 3 * DAY }], ['p3', { bufferSeconds: 30 * DAY }]]);
    const out = await walk(input([feeds], {}, {
      origins: ['p1', 'p2', 'p3', 'p4'].map((objectId) => ({ objectTypeId: 'P', objectId, delaySeconds: null })),
      links: async () => ({ kind: 'links', links: new Map([['p1', ['a1']], ['p2', ['a2']], ['p3', ['a3']], ['p4', ['a4']]]), perObject }),
    }));
    const by = (id: string) => out.reached.find((r) => r.objectId === id);
    assert.equal(by('a1')?.delaySeconds, null, 'single-sourced: hard, it fails outright');
    assert.equal(by('a2')?.delaySeconds, 7 * DAY, 'its own 3 days of cover off the 10-day lead');
    assert.equal(by('a3')?.delaySeconds, 0, 'its own 30 days of cover outlast the lead time: reached, not late');
    assert.equal(by('a4')?.delaySeconds, 9 * DAY, 'no value of its own: the edge\'s stated buffer of a day');
  });
});

describe('only what is still to happen is walked (ENG-817)', () => {
  test('a finished record is set aside, counted by its status, and carries nothing on; an open one is walked', async () => {
    const out = await walk(input(
      [edge('e1', 'A', 'W'), edge('e2', 'W', 'S')],
      { e1: { a1: ['w1', 'w2', 'w3'] }, e2: { w1: ['s1'], w2: ['s2'], w3: ['s3'] } },
      {
        links: async (e) => ({
          kind: 'links',
          links: new Map(Object.entries(({ e1: { a1: ['w1', 'w2', 'w3'] }, e2: { w1: ['s1'], w2: ['s2'], w3: ['s3'] } } as Record<string, Record<string, string[]>>)[e.id] ?? {})),
          finished: e.id === 'e1' ? new Map([['w2', 'Complete'], ['w3', 'Complete']]) : new Map([['s1', 'Shipped']]),
        }),
      }));
    // w1 is open, so reached; s1, which it leads to, is already shipped; w2 and w3 are done, so s2 and s3 are never reached.
    assert.deepEqual(out.reached.map((r) => r.objectId).sort(), ['w1']);
    assert.deepEqual(out.setAside, [
      { objectTypeId: 'W', count: 2, values: [{ value: 'Complete', count: 2 }] },
      { objectTypeId: 'S', count: 1, values: [{ value: 'Shipped', count: 1 }] },
    ]);
  });

  test('a reader giving no finished records walks everything, as before', async () => {
    const out = await walk(input([edge('e1', 'A', 'B')], { e1: { a1: ['b1', 'b2'] } }));
    assert.equal(out.reached.length, 2);
    assert.deepEqual(out.setAside, []);
  });
});
