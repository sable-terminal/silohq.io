// C.H.A.O.S stage 10 (D442; CH-80 to 87): what a pipeline's joins compare, and a join changed to follow a link the
// relationship map has proven. Pure:
//   - the columns each step leaves, and which input's property each one is;
//   - the properties a join's two sides compare, the source fields those are, and the map's links between them;
//   - a document with one join changed to a link's fields, whose result keeps the columns, in the order, it had.
//
// A join's right-hand key columns are not kept (pipelineEngine: the joined input's other columns are, prefixed with its
// name). Joining on other fields would therefore drop a column the old version kept and keep one it dropped. The changed
// version gives back the column it no longer keeps, from the key it now joins on (equal on every row an inner join
// keeps), and selects the columns as they were. A left join keeps records with no match, whose dropped key cannot be
// given back, so such a change is said to be inexact and is never released without a person.

import type { PipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { pipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import type { ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import type { PatternView } from '../../contracts/ontology/relationshipMap.contract.ts';

type Step = PipelineDocument['steps'][number];
type Join = Extract<Step, { op: 'join' }>;

/** Where a column came from: an input's property, as read or renamed by a select; null where a step made it. */
export interface Origin { input: string; propertyId: string }
export interface Columns { names: string[]; origin: Map<string, Origin | null> }

/** A source field: a connection's object's field. */
export interface Field { connectionId: string; object: string; field: string }

/** What a document needs of the ontology: each input's type, and a type's properties. */
export interface Model {
  typeOf: (inputId: string) => string | undefined;
  type: (typeId: string) => ObjectTypeView | undefined;
}

const apiNameOf = (m: Model, typeId: string | undefined, propertyId: string): string =>
  (typeId === undefined ? undefined : m.type(typeId)?.properties.find((p) => p.identityId === propertyId)?.apiName) ?? propertyId;

/** An input's columns as readInputs names them: its properties' API names, then its object column where it asks for one. */
export function inputColumns(doc: PipelineDocument, inputId: string, m: Model): Columns | undefined {
  const input = doc.inputs.find((i) => i.id === inputId);
  if (input === undefined) return undefined;
  const typeId = m.typeOf(inputId);
  const names: string[] = [];
  const origin = new Map<string, Origin | null>();
  for (const p of input.propertyIds) {
    const name = apiNameOf(m, typeId, p);
    names.push(name);
    origin.set(name, { input: inputId, propertyId: p });
  }
  if (input.idColumn !== undefined && !origin.has(input.idColumn)) {
    names.push(input.idColumn);
    origin.set(input.idColumn, null);
  }
  return { names, origin };
}

/** A join's table once joined: the table so far, then the joined input's columns but its keys, prefixed with its name. */
function joined(t: Columns, other: Columns, input: string, rightKeys: readonly string[]): Columns {
  const names = [...t.names];
  const origin = new Map(t.origin);
  for (const c of other.names) {
    if (rightKeys.includes(c)) continue;
    const name = `${input}_${c}`;
    names.push(name);
    origin.set(name, other.origin.get(c) ?? null);
  }
  return { names, origin };
}

/**
 * The columns the table has as step `at` is reached (before it runs), followed through the steps that keep columns by
 * name; undefined where a step before it changes the columns in a way not followed here (an aggregate, a window, code,
 * a block, an AI step, an as-of join, a traversal, an optimisation), so a join after one is not matched to a link.
 */
export function columnsBefore(doc: PipelineDocument, at: number, m: Model): Columns | undefined {
  let t = inputColumns(doc, doc.inputs[0]!.id, m);
  for (let s = 0; s < at && t !== undefined; s += 1) {
    const step = doc.steps[s]!;
    switch (step.op) {
      case 'filter': case 'sort': case 'limit': case 'dedupe': case 'union':
        break;
      case 'compute': {
        const names = t.names.includes(step.as) ? t.names : [...t.names, step.as];
        t = { names, origin: new Map(t.origin).set(step.as, null) };
        break;
      }
      case 'select': {
        const from = t;
        if (step.columns.some((c) => !from.origin.has(c.from))) return undefined;
        const names = step.columns.map((c) => c.as ?? c.from);
        t = { names, origin: new Map(step.columns.map((c) => [c.as ?? c.from, from.origin.get(c.from) ?? null])) };
        break;
      }
      case 'join': {
        const other = inputColumns(doc, step.input, m);
        if (other === undefined) return undefined;
        t = joined(t, other, step.input, step.on.map(([, r]) => r));
        break;
      }
      default:
        return undefined;
    }
  }
  return t;
}

/** A join step's two sides: each pair's left column's property and right column's property, one input each side. */
export interface JoinSides {
  step: number;
  kind: Join['kind'];
  left: { input: string; propertyIds: string[] };
  right: { input: string; propertyIds: string[] };
}

/** The properties a join compares, where both sides are followed to one input's properties each; undefined otherwise. */
export function joinSides(doc: PipelineDocument, at: number, m: Model): JoinSides | undefined {
  const step = doc.steps[at];
  if (step?.op !== 'join') return undefined;
  const t = columnsBefore(doc, at, m);
  const other = inputColumns(doc, step.input, m);
  if (t === undefined || other === undefined) return undefined;
  const left = step.on.map(([l]) => t.origin.get(l) ?? null);
  const right = step.on.map(([, r]) => other.origin.get(r) ?? null);
  if (left.some((o) => o === null) || right.some((o) => o === null)) return undefined;
  const leftInput = left[0]!.input;
  if (left.some((o) => o!.input !== leftInput)) return undefined;
  return {
    step: at, kind: step.kind,
    left: { input: leftInput, propertyIds: left.map((o) => o!.propertyId) },
    right: { input: step.input, propertyIds: right.map((o) => o!.propertyId) },
  };
}

/** Every join step's sides, by step; a join whose sides are not followed is left out. */
export function joinsOf(doc: PipelineDocument, m: Model): JoinSides[] {
  return doc.steps.flatMap((s, at) => (s.op === 'join' ? [joinSides(doc, at, m)].filter((j): j is JoinSides => j !== undefined) : []));
}

/** A property's source fields: one per object it is read from. */
export function fieldsOf(m: Model, typeId: string | undefined, propertyId: string): Field[] {
  const p = typeId === undefined ? undefined : m.type(typeId)?.properties.find((x) => x.identityId === propertyId);
  return (p?.mappings ?? []).map((x) => ({ connectionId: x.connectionId, object: x.sourceObject, field: x.fieldPath }));
}

const sameField = (a: Field, b: Field) => a.connectionId === b.connectionId && a.object === b.object && a.field === b.field;

/** A link's key, pair by pair: the holder's field and the target's field, its first and then any further (ENG-641). */
export function keyPairs(p: Pick<PatternView, 'holder' | 'target' | 'extraKeyFields'>): { holder: Field; target: Field }[] {
  return [
    { holder: p.holder, target: p.target },
    ...(p.extraKeyFields ?? []).map((x) => ({
      holder: { connectionId: p.holder.connectionId, object: p.holder.object, field: x.foreignKeyField },
      target: { connectionId: p.target.connectionId, object: p.target.object, field: x.referencedField },
    })),
  ];
}

/** Which way round a link lies on a join: its holder on the join's left side, or on its right. */
export type Orientation = 'holder_left' | 'holder_right';

/** Does a type read one of a link's ends: one of its objects is that end's object. */
const holdsEnd = (t: ObjectTypeView | undefined, end: Field) =>
  t?.contributingObjects.some((c) => c.connectionId === end.connectionId && c.sourceObject === end.object) === true;

/** The ways a link joins a join's two inputs' types (both, for a link from a type to itself). */
export function orientations(j: JoinSides, p: PatternView, m: Model): Orientation[] {
  const left = m.type(m.typeOf(j.left.input) ?? '');
  const right = m.type(m.typeOf(j.right.input) ?? '');
  const out: Orientation[] = [];
  if (holdsEnd(left, p.holder) && holdsEnd(right, p.target)) out.push('holder_left');
  if (holdsEnd(left, p.target) && holdsEnd(right, p.holder)) out.push('holder_right');
  return out;
}

/** Does the join compare exactly the link's key, field for field, either way round. */
export function standsOn(j: JoinSides, p: PatternView, m: Model): boolean {
  const pairs = keyPairs(p);
  if (pairs.length !== j.left.propertyIds.length) return false;
  const leftType = m.typeOf(j.left.input);
  const rightType = m.typeOf(j.right.input);
  const sides = j.left.propertyIds.map((l, i) => ({ left: fieldsOf(m, leftType, l), right: fieldsOf(m, rightType, j.right.propertyIds[i]!) }));
  const matches = (o: Orientation) => pairs.every((k) => sides.some((s) => {
    const [l, r] = o === 'holder_left' ? [k.holder, k.target] : [k.target, k.holder];
    return s.left.some((f) => sameField(f, l)) && s.right.some((f) => sameField(f, r));
  }));
  return matches('holder_left') || matches('holder_right');
}

/** What a link cannot be followed as by a pipeline's join, which compares values as written, whole, over every row. */
export function inexpressible(p: PatternView): string | undefined {
  if (p.keyTransform !== null) return 'its key is written differently on the two sides, which a pipeline join does not convert';
  if (p.keyConditions !== null) return 'some of its records hold the key in another field, which a pipeline join does not follow';
  if (p.asOf !== null) return 'it is followed at each record\'s own date, which a pipeline join does not do';
  return undefined;
}

export type Followed =
  | {
    document: PipelineDocument;
    /** Properties the new version reads that the old did not, by API name: a person decides on reading more. */
    readsMore: string[];
    /** The result keeps its columns exactly: false for a left join whose dropped key had to be given back. */
    exact: boolean;
  }
  | { cannot: string };

/**
 * The document with join `at` changed to compare the link's key, read the way round `o` says, its result keeping the
 * columns it had: the column it no longer keeps given back from the key it now joins on, and a select restoring the
 * columns in their order. Where a key field is not a property of the type, or does not reach the join, it cannot be.
 */
export function followLink(doc: PipelineDocument, at: number, p: PatternView, o: Orientation, m: Model): Followed {
  const step = doc.steps[at];
  const j = joinSides(doc, at, m);
  if (step?.op !== 'join' || j === undefined) return { cannot: 'the join\'s columns could not be followed to the properties they read' };
  const leftType = m.typeOf(j.left.input);
  const rightType = m.typeOf(j.right.input);
  const propertyFor = (typeId: string | undefined, f: Field) =>
    typeId === undefined ? undefined : m.type(typeId)?.properties.find((x) => x.status === 'active' && x.mappings.some((y) =>
      y.connectionId === f.connectionId && y.sourceObject === f.object && y.fieldPath === f.field));
  const pairs = keyPairs(p).map((k) => (o === 'holder_left' ? { left: k.holder, right: k.target } : { left: k.target, right: k.holder }));
  const props = pairs.map((k) => ({ left: propertyFor(leftType, k.left), right: propertyFor(rightType, k.right), fields: k }));
  const missing = props.find((x) => x.left === undefined || x.right === undefined);
  if (missing !== undefined) {
    const f = missing.left === undefined ? missing.fields.left : missing.fields.right;
    return { cannot: `${f.object}.${f.field} is not a property of the type the join reads` };
  }
  // The new version reads the key's properties: added to their inputs where they were not read.
  const next = structuredClone(doc) as PipelineDocument;
  const readsMore: string[] = [];
  const read = (inputId: string, propertyId: string, apiName: string) => {
    const input = next.inputs.find((i) => i.id === inputId)!;
    if (input.propertyIds.includes(propertyId)) return true;
    if (input.propertyIds.length >= 50) return false;
    input.propertyIds.push(propertyId);
    readsMore.push(apiName);
    return true;
  };
  for (const x of props) {
    if (!read(j.left.input, x.left!.identityId, x.left!.apiName) || !read(j.right.input, x.right!.identityId, x.right!.apiName)) {
      return { cannot: 'an input already reads the most properties a pipeline input may' };
    }
  }
  const before = columnsBefore(next, at, m);
  const other = inputColumns(next, j.right.input, m);
  if (before === undefined || other === undefined) return { cannot: 'the join\'s columns could not be followed to the properties they read' };
  const on: [string, string][] = [];
  for (const x of props) {
    const left = [...before.origin].find(([, og]) => og?.input === j.left.input && og.propertyId === x.left!.identityId)?.[0];
    if (left === undefined) return { cannot: `${x.left!.apiName} does not reach the join (a step before it leaves it out)` };
    on.push([left, x.right!.apiName]);
  }
  // The columns the old join left, and the new one: what the new no longer keeps is given back from its equal key.
  const oldBefore = columnsBefore(doc, at, m)!;
  const oldOther = inputColumns(doc, j.right.input, m)!;
  const oldAfter = joined(oldBefore, oldOther, j.right.input, step.on.map(([, r]) => r)).names;
  const newAfter = joined(before, other, j.right.input, on.map(([, r]) => r)).names;
  const restore: Step[] = [];
  let exact = true;
  if (oldAfter.length !== newAfter.length || oldAfter.some((c, i) => newAfter[i] !== c)) {
    for (const c of oldAfter.filter((x) => !newAfter.includes(x))) {
      const pair = on.find(([, r]) => `${j.right.input}_${r}` === c);
      if (pair === undefined) return { cannot: `the result would lose the column ${c}` };
      // Equal to the key it joined on for every row an inner join keeps; a left join's rows without a match had none.
      restore.push({ op: 'compute', as: c, cel: pair[0] });
      if (step.kind === 'left') exact = false;
    }
    restore.push({ op: 'select', columns: oldAfter.map((c) => ({ from: c })) });
  }
  const changed: Join = { op: 'join', input: step.input, on, kind: step.kind };
  next.steps = [...next.steps.slice(0, at), changed, ...restore, ...next.steps.slice(at + 1)];
  if (next.steps.length > 50) return { cannot: 'the pipeline would have more steps than a pipeline may' };
  const parsed = pipelineDocument.safeParse(next);
  if (!parsed.success) return { cannot: 'the changed pipeline would not be a valid pipeline' };
  return { document: parsed.data, readsMore, exact };
}
