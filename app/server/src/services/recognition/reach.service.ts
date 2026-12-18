// The scan's reach (D414): an open problem (a non-conformance still open and critical) traced through the batch or lot
// it names (wherever the lot is kept: its goods-in, a register of batches) to everything that lot reached, so a bad lot is found before the next customer finds it. General, never for
// one industry: the problem is any record with a status meaning open and a severity meaning critical; the lot is the
// key it holds of a batch-like record; what it reached is found through the links Silo understood (D408):
//
//   1. the records holding the same lot (the traced parts that used it), where a lot recurs among them: a type holding
//      each lot once (its goods-in inspection, a report on it) describes the lot rather than using it, and is not followed;
//   2. what those belong to, where it is activity with a date (the builds; never master data such as the part itself,
//      which would reach everything);
//   3. activity with a date hanging off those (the field returns of those builds).
// And, on what it reached, how many different parties it touched (customers named on the builds).
//
// Values are read through the executor and held for the run only; a finding names the problem record by its Silo id and
// carries counts by type and property identity, never a record value.

import type { ObjectTypeView, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { toTarget, type KeyTransform } from '../../utils/keyFormat.util.ts';
import type { PopulationObject, RawFinding } from './detectors.service.ts';

type LinkType = OntologyManifest['linkTypes'][number];
type Route = LinkType['routes'][number];

/** One hop as Silo may follow it: from a type's field to another type's field, by the link's route. */
export interface Step {
  from: ObjectTypeView; fromField: string; to: ObjectTypeView; toField: string;
  /** CH-78: the side holding a key written differently converts it to the other side's form before comparing. */
  convert?: { end: 'from' | 'to'; transform: KeyTransform } | undefined;
}

const PARTY = /\b(customer|cust|client|buyer|consignee|account)\b/;
const fieldOf = (t: ObjectTypeView, connectionId: string, sourceObject: string, fieldPath: string) =>
  t.properties.find((p) => p.status === 'active' && p.mappings.some((m) => m.connectionId === connectionId && m.sourceObject === sourceObject && m.fieldPath === fieldPath))?.apiName;

/** Every hop a route allows, both ways, between types fed by its connection(s). */
export function stepsOf(manifest: OntologyManifest): Step[] {
  const types = manifest.objectTypes.filter((t) => t.status === 'active');
  const out: Step[] = [];
  for (const l of manifest.linkTypes.filter((x) => x.status === 'active')) {
    const ends = [types.find((t) => t.id === l.fromTypeId), types.find((t) => t.id === l.toTypeId)];
    if (ends[0] === undefined || ends[1] === undefined) continue;
    for (const r of l.routes as Route[]) {
      // The reach compares one value each side: a key of several fields is not one of its steps (ENG-641), nor a key held
      // once per period (stage 6), which names a record only at a date.
      if (r.junctionObject !== null || r.extraKeyFields !== undefined || r.asOf !== undefined) continue;
      const holder = ends.find((t) => t!.contributingObjects.some((c) => c.connectionId === r.connectionId && c.sourceObject === r.sourceObject))!;
      if (holder === undefined) continue;
      const other = ends.find((t) => t !== holder) ?? holder;
      const refConnection = r.referencedConnectionId ?? r.connectionId;
      const refObject = r.referencedObject ?? other.contributingObjects.find((c) => c.connectionId === refConnection)?.sourceObject;
      if (refObject === undefined) continue;
      const holderField = fieldOf(holder, r.connectionId, r.sourceObject, r.foreignKeyField);
      const otherField = fieldOf(other, refConnection, refObject, r.referencedField);
      if (holderField === undefined || otherField === undefined) continue;
      const t = r.keyTransform;
      out.push(
        { from: holder, fromField: holderField, to: other, toField: otherField, ...(t === undefined ? {} : { convert: { end: 'from' as const, transform: t } }) },
        { from: other, fromField: otherField, to: holder, toField: holderField, ...(t === undefined ? {} : { convert: { end: 'to' as const, transform: t } }) },
      );
    }
  }
  return out;
}

/** Activity has a date; master data (a part, a supplier) does not. */
export const isActivity = (t: ObjectTypeView) => t.properties.some((p) => p.status === 'active' && (p.dataType === 'date' || p.dataType === 'timestamp'));
export const partiesOf = (t: ObjectTypeView) => t.properties.filter((p) => p.status === 'active' && (p.dataType === 'string' || p.dataType === 'enum')
  && PARTY.test(`${p.apiName.replace(/_/g, ' ')} ${p.displayName}`.toLowerCase()));

export interface ReachPlan {
  /** The lot's home and the field the problem's key names there: the first of its homes. */
  lot: { type: ObjectTypeView; field: string };
  /** Every home the lot has: a lot may be kept in more than one place (its goods-in, and a register of batches). */
  lots: { type: ObjectTypeView; field: string }[];
  /** 1: the records holding the same lot, through any of its homes. */
  holders: Step[];
}

/** A field naming a batch, as the scan's set-up reads one: a lot, a batch, a heat, a charge, a consignment. */
const BATCH_WORDS = /\b(lot|batch|heat|charge|consignment)\b/;

/** Every other type's fields naming a batch (pure): a lot is its value, and whoever records that value records the lot. */
export function lotFieldsOf(manifest: OntologyManifest, problem: ObjectTypeView): { type: ObjectTypeView; field: string }[] {
  return manifest.objectTypes.filter((t) => t.status === 'active' && t.id !== problem.id).flatMap((t) => t.properties
    .filter((p) => p.status === 'active' && (p.dataType === 'string' || p.dataType === 'enum') && BATCH_WORDS.test(`${p.apiName.replace(/_/g, ' ')} ${p.displayName}`.toLowerCase()))
    .map((p) => ({ type: t, field: p.apiName })));
}

/**
 * Where a problem's key leads (pure): the lot's homes (the types its key links to), and every other type holding the
 * same lot: through a link into one of its homes, or (byValue) a field naming a batch that holds the same value; a
 * notice of any item's lot links to goods-in, while the meters name their lots in a register of batches.
 */
export function reachPlan(steps: readonly Step[], problem: ObjectTypeView, key: string, byValue: readonly { type: ObjectTypeView; field: string }[] = []): ReachPlan | undefined {
  const lots: ReachPlan['lots'] = [];
  for (const s of steps.filter((x) => x.from.id === problem.id && x.fromField === key)) {
    if (!lots.some((l) => l.type.id === s.to.id && l.field === s.toField)) lots.push({ type: s.to, field: s.toField });
  }
  if (lots.length === 0 && byValue.length === 0) return undefined;
  const homes = new Set(lots.map((l) => l.type.id));
  // The other holders of the same lot: types stepping into one of its homes on that field, the problem's own kind and the homes aside.
  const holders: Step[] = [];
  const add = (s: Step) => {
    if (s.from.id === problem.id || homes.has(s.from.id) || holders.some((h) => h.from.id === s.from.id && h.fromField === s.fromField)) return;
    holders.push(s);
  };
  for (const s of steps.filter((x) => lots.some((l) => x.to.id === l.type.id && x.toField === l.field))) add(s);
  for (const v of byValue) add({ from: v.type, fromField: v.field, to: problem, toField: key });
  return { lot: lots[0] ?? { type: problem, field: key }, lots, holders };
}

const keyOf = (v: unknown): string | undefined => (v === null || v === undefined || v === '' ? undefined : JSON.stringify(v));

/** A step's end's value as a key: converted where that end holds a key written differently (CH-78). */
const keyAt = (s: Step, end: 'from' | 'to', v: unknown): string | undefined => {
  if (s.convert === undefined || s.convert.end !== end || v === null || v === undefined || v === '') return keyOf(v);
  const converted = toTarget(s.convert.transform, String(v));
  return converted === null ? undefined : keyOf(converted);
};

/**
 * What the problems' lots reached (pure), given each type's population as read: the records holding a lot; what they
 * belong to (activity); activity hanging off those; and the parties named on the second level.
 */
export function reach(steps: readonly Step[], plan: ReachPlan, lots: ReadonlySet<string>, populations: ReadonlyMap<string, readonly PopulationObject[]>)
  : { reached: { type: ObjectTypeView; ids: string[] }[]; parties: { property: string; type: ObjectTypeView; count: number }[] } {
  const reached: { type: ObjectTypeView; ids: string[] }[] = [];
  const parties: { property: string; type: ObjectTypeView; count: number }[] = [];
  const seen = new Set<string>(plan.lots.map((l) => l.type.id));
  for (const h of plan.holders) {
    if (seen.has(h.from.id)) continue;
    const all = populations.get(h.from.id) ?? [];
    // A type holding each lot once (its inspection, a report on it) describes the lot, not a use of it: not followed.
    const held = all.map((o) => keyAt(h, 'from', o.values[h.fromField])).filter((k): k is string => k !== undefined);
    if (held.length > 0 && new Set(held).size === held.length) continue;
    const first = all.filter((o) => lots.has(keyAt(h, 'from', o.values[h.fromField]) ?? ''));
    if (first.length === 0) continue;
    seen.add(h.from.id);
    reached.push({ type: h.from, ids: first.map((o) => o.id) });
    // 2: what they belong to, where it is activity; never back through the lot itself (its register describes it).
    for (const up of steps.filter((s) => s.from.id === h.from.id && s.fromField !== h.fromField && !seen.has(s.to.id) && isActivity(s.to))) {
      const keys = new Set(first.map((o) => keyAt(up, 'from', o.values[up.fromField])).filter((k): k is string => k !== undefined));
      const second = (populations.get(up.to.id) ?? []).filter((o) => keys.has(keyAt(up, 'to', o.values[up.toField]) ?? ''));
      if (second.length === 0) continue;
      seen.add(up.to.id);
      reached.push({ type: up.to, ids: second.map((o) => o.id) });
      for (const p of partiesOf(up.to)) {
        const count = new Set(second.map((o) => keyOf(o.values[p.apiName])).filter((k) => k !== undefined)).size;
        if (count > 0) parties.push({ property: p.identityId, type: up.to, count });
      }
      // 3: activity hanging off those.
      for (const down of steps.filter((s) => s.to.id === up.to.id && !seen.has(s.from.id) && isActivity(s.from))) {
        const parents = new Set(second.map((o) => keyAt(down, 'to', o.values[down.toField])).filter((k): k is string => k !== undefined));
        const third = (populations.get(down.from.id) ?? []).filter((o) => parents.has(keyAt(down, 'from', o.values[down.fromField]) ?? ''));
        if (third.length === 0) continue;
        seen.add(down.from.id);
        reached.push({ type: down.from, ids: third.map((o) => o.id) });
      }
    }
  }
  return { reached, parties };
}

/** The properties each type's population is read with, for a reach: the keys its steps use, and its parties. */
export function readsFor(steps: readonly Step[], plan: ReachPlan): Map<string, Set<string>> {
  const reads = new Map<string, Set<string>>();
  const add = (t: ObjectTypeView, apiName: string) => {
    const id = t.properties.find((p) => p.apiName === apiName)?.identityId;
    if (id !== undefined) reads.set(t.id, (reads.get(t.id) ?? new Set()).add(id));
  };
  for (const h of plan.holders) {
    add(h.from, h.fromField);
    for (const up of steps.filter((s) => s.from.id === h.from.id && s.fromField !== h.fromField && isActivity(s.to))) {
      add(h.from, up.fromField);
      add(up.to, up.toField);
      for (const p of partiesOf(up.to)) add(up.to, p.apiName);
      for (const down of steps.filter((s) => s.to.id === up.to.id && isActivity(s.from))) {
        add(up.to, down.toField);
        add(down.from, down.fromField);
      }
    }
  }
  return reads;
}

/** The finding for the problems, where their lots reached anything. */
export function reachFinding(problems: readonly PopulationObject[], lotField: string, properties: string[],
  result: ReturnType<typeof reach>): RawFinding | undefined {
  if (result.reached.length === 0) return undefined;
  const second = result.reached[1] ?? result.reached[0]!;
  const figures: Record<string, number> = {};
  for (const r of result.reached) figures[`reached_${r.type.id}`] = r.ids.length;
  for (const p of result.parties) figures[`distinct_${p.property}`] = p.count;
  return {
    objectIds: problems.map((o) => o.id), properties, statistic: 'records_reached', value: second.ids.length, threshold: 1, thresholdProperty: null,
    sampleSize: problems.length, score: result.reached.reduce((a, r) => a + r.ids.length, 0),
    extra: { scan: { pattern: 'problem_reach', groupBy: lotField, example: problems[0]!.id, figures } },
  };
}
