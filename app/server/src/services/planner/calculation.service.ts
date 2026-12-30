// Each person's own model, stage 2 (docs/siloPersonalModel.doc.md): a person's own calculated property, carried in the plan
// that uses it (plan.contract.ts planCalculation), made into a computed property of its type as the reader may see it. The
// executor then works it out after merge for every object, as it works out the organisation's computed properties (21.11).
//
// - It reads the object's own mapped properties, each of which the reader must see in full: a calculation never
//   reads what its reader may not, and is refused to a reader who may not see one of its inputs (spec 21.11's rule for a
//   function over what the caller cannot see).
// - ENG-828: a second input may be read through a link, from the one record it reaches (a job's product, an invoice's
//   purchase order), as a property computed over links is (21.11): the planner reads it through a hidden hop and the
//   executor works it out once the linked records are read. An object reaching none, or several, has no value. And a
//   calculation may build on an earlier one of the same plan ("days until the notice date" from "days until valid to"): the
//   earlier one's expression is written into it, so it still reads only recorded values, within a bound.
// - ENG-835: a comparison may be of two texts (a job's drawing revision against its product's current one): in order as a
//   person reads them, case and spacing ignored and numbers inside compared as numbers.
// - The expression is written here from the recipe, never taken from the plan, so a plan carries no code of its own.
// - Days are whole days of the UTC calendar between dates; between two times, or a time and now, they are fractional.
// - A saved set (stage 3, in_set) is read when the plan runs, under the runner's access (a set they may not use is
//   refused): a set of conditions on the type is its condition, an empty or undecided value null to it, as running the set
//   reads it; a list of objects is its members. A set walked over links, combined from other sets, or found by a system's
//   search is worked out into its members when the plan runs, as the runner (refused, never cut short, past
//   WALKED_MEMBERS), and then is a list of them; a set over an interface, whose members are of several types, is opened
//   in Explore rather than asked about.

import { getObjectSet, type SetDefinition } from '../../contracts/ontology/objectSet.contract.ts';
import type { CalculationRecipe, PlanCalculation, Refusal } from '../../contracts/planner/plan.contract.ts';
import { recipeReads } from '../../contracts/planner/plan.contract.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { uuidv5 } from '../../utils/siloObjectId.util.ts';
import type { LinkAccess, PropertyAccess, TypeAccess } from './access.service.ts';
import { callOptions, type PlanCall, type PlannerDeps } from './deps.service.ts';

/**
 * The sets a plan's calculations name, as the runner may use them: a definition (a walked set's members, worked out as a
 * list of them), undefined where they may not, or why one could not be worked out.
 */
export type SetDefinitions = ReadonlyMap<string, SetDefinition | Refusal | undefined>;
/** A walked set Silo works out its members of when a plan runs: at most this many (an explicit set's limit). */
export const WALKED_MEMBERS = 10_000;

/** A set Silo works out by running it: walked over links, combined from other sets, or found by a system's search. */
export const walkedSet = (d: SetDefinition): boolean =>
  d.kind === 'traversal' || d.kind === 'composite' || (d.kind === 'filter' && 'objectTypeId' in d.base && d.search !== undefined);
/** Steps a set's condition may take for one object, as running the set allows it. */
const SET_COST = 10_000;

/** Steps an expression may take for one object: a recipe's is a handful. */
const CALCULATION_COST = 200;
const DATES = ['date', 'timestamp'];
const NUMBERS = ['integer', 'decimal', 'money'];
/** ENG-835: text compared as a person reads it (text_order). */
const TEXTS = ['string', 'enum'];
const OPERATOR: Readonly<Record<string, string>> = { gt: '>', gte: '>=', lt: '<', lte: '<=', eq: '==', ne: '!=' };

const refuse = (code: string, reason: string, extra: Partial<Refusal> = {}): Refusal => ({ code, reason, ...extra });

/** A number given in a recipe, as CEL writes a double. */
const literal = (n: number): string => `(${n.toFixed(6)})`;

/** ENG-828: a link a calculation reads through: its name from the calculation's type, its key in links, and the type it reaches. */
export interface LinkedType { name: string; key: string; otherTypeId: string; other: TypeAccess }
export type LinkedOf = (linkTypeId: string) => LinkedType | undefined;

/** The links a type's calculations may read through, as this reader sees them: never a link from a type to itself. */
export function linkedFrom(access: { links: ReadonlyMap<string, LinkAccess>; types: ReadonlyMap<string, TypeAccess> }, typeId: string): LinkedOf {
  return (linkTypeId) => {
    const l = access.links.get(linkTypeId);
    if (l === undefined || l.link.fromTypeId === l.link.toTypeId) return undefined;
    const forward = l.link.fromTypeId === typeId;
    if (!forward && l.link.toTypeId !== typeId) return undefined;
    const otherTypeId = forward ? l.link.toTypeId : l.link.fromTypeId;
    const other = access.types.get(otherTypeId);
    return other === undefined ? undefined : { name: forward ? l.link.forwardName : l.link.reverseName, key: l.link.apiName, otherTypeId, other };
  };
}

/** Steps a calculation built on others may take: each a recipe's, at most this many in all. */
const MAX_BUILT = 4;
/** Characters an expression built on others may run to. */
const MAX_EXPRESSION = 4_000;

/**
 * What the recipe does, in words, with the reader's names for its inputs: "the days from Due date to Received date". For
 * the model, numbers: false says "a number they set" in place of a number given (as a metric's conditions are told by
 * name, never value). An input read through a link is named with it ("Product's Current revision", ENG-828), where
 * nameOf is given the link.
 */
export function describeRecipe(recipe: CalculationRecipe, nameOf: (identityId: string, via?: string) => string, options: { numbers?: boolean } = {}): string {
  const named = (id: string, via: string | undefined) => (via === undefined ? nameOf(id) : nameOf(id, via));
  const second = (r: { b?: string | undefined; bVia?: string | undefined; number?: number | undefined }) =>
    (r.b !== undefined ? named(r.b, r.bVia) : options.numbers === false ? 'a number they set' : String(r.number));
  switch (recipe.kind) {
    case 'days_between': return `the days from ${named(recipe.from, recipe.fromVia)} to ${named(recipe.to, recipe.toVia)}`;
    case 'days_since': return `the days since ${nameOf(recipe.from)}`;
    case 'days_until': return `the days until ${nameOf(recipe.to)}`;
    case 'arithmetic': {
      const a = nameOf(recipe.a);
      const b = second(recipe);
      return recipe.op === 'add' ? `${a} plus ${b}` : recipe.op === 'subtract' ? `${a} minus ${b}` : recipe.op === 'multiply' ? `${a} times ${b}`
        : recipe.op === 'divide' ? `${a} divided by ${b}` : `${a} as a percentage of ${b}`;
    }
    case 'compare': {
      const said: Readonly<Record<string, string>> = { gt: 'more than', gte: 'at least', lt: 'less than', lte: 'at most', eq: 'equal to', ne: 'not equal to' };
      return `whether ${nameOf(recipe.a)} is ${said[recipe.op]} ${second(recipe)}`;
    }
    case 'in_set': return 'whether it is in the set';
  }
}

/** The type a recipe's values have, given its inputs' types. */
function resultType(recipe: CalculationRecipe, typeOf: (id: string, via?: string) => string): 'integer' | 'decimal' | 'boolean' {
  switch (recipe.kind) {
    case 'days_between': return typeOf(recipe.from, recipe.fromVia) === 'date' && typeOf(recipe.to, recipe.toVia) === 'date' ? 'integer' : 'decimal';
    case 'days_since': return typeOf(recipe.from) === 'date' ? 'integer' : 'decimal';
    case 'days_until': return typeOf(recipe.to) === 'date' ? 'integer' : 'decimal';
    case 'arithmetic': return 'decimal';
    case 'compare': case 'in_set': return 'boolean';
  }
}

/** One input as an expression reads it: the CEL term for its value, and its type. */
interface Term { expr: string; dataType: string }

/** The expression for a recipe over `object` (its own inputs by API name), `links` (ENG-828) and `now`. */
function expressionOf(recipe: CalculationRecipe, term: (id: string, via?: string) => Term): string {
  const seconds = (t: Term) => (t.dataType === 'date' ? `epoch_seconds(timestamp(${t.expr} + "T00:00:00Z"))` : `epoch_seconds(timestamp(${t.expr}))`);
  // Today, as the start of its UTC day: the days since or until a date are counted in whole days.
  const today = '((epoch_seconds(now) / 86400) * 86400)';
  const days = (to: string, from: string, whole: boolean) => (whole ? `(${to} - ${from}) / 86400` : `double(${to} - ${from}) / 86400.0`);
  const number = (t: Term) => `double(${t.expr})`;
  switch (recipe.kind) {
    case 'days_between': {
      const from = term(recipe.from, recipe.fromVia);
      const to = term(recipe.to, recipe.toVia);
      return days(seconds(to), seconds(from), from.dataType === 'date' && to.dataType === 'date');
    }
    case 'days_since': {
      const from = term(recipe.from);
      return from.dataType === 'date' ? days(today, seconds(from), true) : days('epoch_seconds(now)', seconds(from), false);
    }
    case 'days_until': {
      const to = term(recipe.to);
      return to.dataType === 'date' ? days(seconds(to), today, true) : days(seconds(to), 'epoch_seconds(now)', false);
    }
    case 'arithmetic': {
      const a = number(term(recipe.a));
      const b = recipe.b !== undefined ? number(term(recipe.b, recipe.bVia)) : literal(recipe.number!);
      if (recipe.op === 'add') return `${a} + ${b}`;
      if (recipe.op === 'subtract') return `${a} - ${b}`;
      if (recipe.op === 'multiply') return `${a} * ${b}`;
      // Nothing divides by zero: no value, as an empty input gives none.
      return `${b} == 0.0 ? stop() : ${a} / ${b}${recipe.op === 'percent' ? ' * 100.0' : ''}`;
    }
    case 'compare': {
      const first = term(recipe.a);
      // ENG-835: two texts (revisions, codes, statuses) in order as a person reads them.
      if (TEXTS.includes(first.dataType) && recipe.b !== undefined) {
        return `text_order(string(${first.expr}), string(${term(recipe.b, recipe.bVia).expr})) ${OPERATOR[recipe.op]} 0`;
      }
      const dates = DATES.includes(first.dataType);
      const a = dates ? seconds(first) : number(first);
      const b = recipe.b !== undefined ? (dates ? seconds(term(recipe.b, recipe.bVia)) : number(term(recipe.b, recipe.bVia))) : literal(recipe.number!);
      return `${a} ${OPERATOR[recipe.op]} ${b}`;
    }
    case 'in_set': return '';
  }
}

/** Why a recipe's inputs do not fit it, or undefined where they do. */
function misfit(recipe: CalculationRecipe, typeOf: (id: string, via?: string) => string): string | undefined {
  const all = (inputs: { property: string; via?: string | undefined }[], kinds: string[]) => inputs.every((x) => kinds.includes(typeOf(x.property, x.via)));
  const reads = recipeReads(recipe);
  switch (recipe.kind) {
    case 'days_between': return all(reads, DATES) ? undefined : 'days are counted between dates or times';
    case 'days_since': return all(reads, DATES) ? undefined : 'days are counted since a date or time';
    case 'days_until': return all(reads, DATES) ? undefined : 'days are counted until a date or time';
    case 'arithmetic': return all(reads, NUMBERS) ? undefined : 'sums are worked out from numbers and amounts';
    case 'compare': {
      if (all(reads, NUMBERS)) return undefined;
      if (all(reads, DATES) && recipe.b !== undefined) return undefined;
      if (all(reads, TEXTS) && recipe.b !== undefined) return undefined;
      return 'a comparison is between two numbers, two dates or times, or two texts';
    }
    case 'in_set': return undefined;
  }
}

/** Each set the calculations name, read as the runner may use it (theirs, or shared with them, and not removed). */
export async function setsOf(deps: PlannerDeps, call: PlanCall, calculations: readonly PlanCalculation[] | undefined): Promise<SetDefinitions> {
  const out = new Map<string, SetDefinition | Refusal | undefined>();
  for (const c of calculations ?? []) {
    if (c.recipe.kind !== 'in_set' || out.has(c.recipe.objectSetId)) continue;
    let definition: SetDefinition;
    try {
      definition = (await deps.services.call(getObjectSet, { params: { objectSetId: c.recipe.objectSetId } }, callOptions(call))).definition;
    } catch (error) {
      if (!isAppError(error) || (error.category !== 'not_found' && error.category !== 'forbidden')) throw error;
      out.set(c.recipe.objectSetId, undefined);
      continue;
    }
    out.set(c.recipe.objectSetId, walkedSet(definition) ? await membersOf(deps, call, c, definition) : definition);
  }
  return out;
}

/**
 * A walked set's members, worked out now as the runner (the executor's own run of the set, under their access and bounds):
 * a list of them, of the calculation's type; refused where it has more than WALKED_MEMBERS, or members of another type.
 * Where the plan is only being planned, the set as saved: its members are worked out when it runs.
 */
async function membersOf(deps: PlannerDeps, call: PlanCall, c: PlanCalculation, definition: SetDefinition): Promise<SetDefinition | Refusal> {
  if (deps.walkSet === undefined) return definition;
  const setId = (c.recipe as { objectSetId: string }).objectSetId;
  const walked = await deps.walkSet(call, setId);
  if ('code' in walked) return refuse('plan.set_unavailable', `${c.displayName} could not be worked out for you: ${walked.reason}`, { element: { kind: 'plan', id: setId } });
  if (walked.total > WALKED_MEMBERS) {
    return refuse('plan.set_too_large', `${c.displayName} has ${walked.total} members, more than a question may use a set of (${WALKED_MEMBERS}): open it in Explore`, {
      element: { kind: 'plan', id: setId }, bound: { name: 'set_members', limit: WALKED_MEMBERS, observed: walked.total },
    });
  }
  if (walked.types.some((t) => t !== c.objectTypeId)) {
    return refuse('plan.set_unsupported', `${c.displayName} holds things of more than one kind: open it in Explore`, { element: { kind: 'plan', id: setId } });
  }
  return { kind: 'explicit', objectTypeId: c.objectTypeId, ids: walked.ids };
}

/**
 * Each input as the reader sees it, or the first that cannot be read: missing from what they may see, shown to them only in
 * part, itself worked out (a calculation reads recorded values, or an earlier calculation of the same plan, ENG-828), or
 * read through a link they may not follow.
 */
function inputsOf(type: TypeAccess, c: PlanCalculation, reads: readonly { property: string; via?: string | undefined }[], linkedOf: LinkedOf | undefined)
  : Map<string, { access: PropertyAccess; linked?: LinkedType & { id: string } }> | Refusal {
  const out = new Map<string, { access: PropertyAccess; linked?: LinkedType & { id: string } }>();
  for (const { property: id, via } of reads) {
    const linked = via === undefined ? undefined : linkedOf?.(via);
    if (via !== undefined && linked === undefined) {
      return refuse('plan.calculation_input', `${c.displayName} is worked out through a link that is not available to you`, { element: { kind: 'link_type', id: via } });
    }
    const from = linked?.other ?? type;
    const p = from.properties.get(id);
    if (p === undefined) {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from a property of ${from.type.displayName} that is not available to you`, {
        element: { kind: 'property', id },
      });
    }
    if (p.effect !== 'allow') {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from ${p.property.displayName}, which you may not see in full`, {
        element: { kind: 'property', id, name: p.property.apiName },
      });
    }
    // An earlier calculation of the same plan may be built on (its expression written in); anything else worked out may not.
    const buildsOn = p.computed?.calculation === true && linked === undefined && p.computed.members === undefined && p.computed.expression !== '';
    if (p.computed !== undefined && !buildsOn) {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from ${p.property.displayName}, which is itself worked out: a calculation reads recorded values`, {
        element: { kind: 'property', id, name: p.property.apiName },
      });
    }
    out.set(`${via ?? ''}:${id}`, { access: p, ...(linked === undefined ? {} : { linked: { ...linked, id: via! } }) });
  }
  return out;
}

/** Checks that each of a set's condition's inputs is one the reader sees in full and recorded; the first that is not, refused. */
function checkInputs(type: TypeAccess, c: PlanCalculation, ids: readonly string[]): Refusal | undefined {
  const found = inputsOf(type, c, ids.map((property) => ({ property })), undefined);
  if ('code' in found) return found;
  for (const { access } of found.values()) {
    if (access.computed !== undefined) {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from ${access.property.displayName}, which is itself worked out: a calculation reads recorded values`, {
        element: { kind: 'property', id: access.property.identityId, name: access.property.apiName },
      });
    }
  }
  return undefined;
}

/** A saved set as a yes-or-no property of its type: in the set, or not. */
function setAccess(type: TypeAccess, c: PlanCalculation & { recipe: { kind: 'in_set' } }, apiName: string, sets: SetDefinitions | undefined): PropertyAccess | Refusal {
  const definition = sets?.get(c.recipe.objectSetId);
  if (definition === undefined) {
    return refuse('plan.set_unavailable', `${c.displayName} is a set that is no longer there, or not one you may use`, { element: { kind: 'plan' } });
  }
  if ('code' in definition) return definition;
  const property = {
    identityId: c.id, apiName, displayName: c.displayName, description: 'Your own set: whether each is in it', dataType: 'boolean' as const, typeParams: {},
    nullable: false, isMatchKey: false, sharedPropertyId: null, computedFunctionVersionId: null, status: 'active' as const, mappings: [],
  };
  if (definition.kind === 'explicit' && definition.objectTypeId === type.type.id) {
    return { property, effect: 'allow', computed: { functionVersionId: uuidv5(c.id, 'members'), expression: '', inputs: [], costLimit: 0, members: new Set(definition.ids) } };
  }
  if (definition.kind === 'filter' && 'objectTypeId' in definition.base && definition.base.objectTypeId === type.type.id && definition.search === undefined) {
    const wrong = checkInputs(type, c, definition.predicate.properties);
    if (wrong !== undefined) return wrong;
    return {
      property, effect: 'allow',
      computed: { functionVersionId: uuidv5(c.id, definition.predicate.cel), expression: definition.predicate.cel, inputs: [...definition.predicate.properties], costLimit: SET_COST, nulls: true },
    };
  }
  if (walkedSet(definition)) {
    // As a person's model reads it, before a plan runs: a yes-or-no of its type, its members worked out as the plan runs
    // (setsOf), never from what is read here.
    return { property, effect: 'allow', computed: { functionVersionId: uuidv5(c.id, 'walked'), expression: '', inputs: [], costLimit: 0, members: new Set<string>() } };
  }
  return refuse('plan.set_unsupported', `${c.displayName} is a set Silo answers by opening it: open it in Explore`, { element: { kind: 'plan' } });
}

/**
 * The calculation as a property of its type for this reader, or why it cannot be: an input missing from what they may
 * see, shown to them only in part (masked or redacted), itself worked out (a calculation reads recorded values, or an
 * earlier calculation of the same plan), read through a link they may not follow, or of a kind the recipe does not fit.
 */
export function calculationAccess(type: TypeAccess, c: PlanCalculation, sets?: SetDefinitions, linkedOf?: LinkedOf): PropertyAccess | Refusal {
  // Named apart from the organisation's own property of that name, so the answer's columns never meet.
  const clash = [...type.properties.values()].some((p) => p.property.apiName === c.apiName && p.property.identityId !== c.id);
  const suffix = c.origin === 'question' ? '_worked_out' : '_mine';
  if (c.recipe.kind === 'in_set') return setAccess(type, c as PlanCalculation & { recipe: { kind: 'in_set' } }, clash ? `${c.apiName.slice(0, 58)}_mine` : c.apiName, sets);
  const reads = recipeReads(c.recipe);
  const inputs = inputsOf(type, c, reads, linkedOf);
  if ('code' in inputs) return inputs;
  const input = (id: string, via?: string) => inputs.get(`${via ?? ''}:${id}`)!;
  const typeOf = (id: string, via?: string) => input(id, via).access.property.dataType;
  const wrong = misfit(c.recipe, typeOf);
  if (wrong !== undefined) return refuse('plan.calculation_input', `${c.displayName} cannot be worked out: ${wrong}`, { element: { kind: 'plan' } });

  // What it reads in the end: the object's own recorded properties, those of the calculations it builds on, and the links.
  const own = new Set<string>();
  const links = new Map<string, NonNullable<NonNullable<PropertyAccess['computed']>['links']>[number]>();
  const guards: string[] = [];
  let built = 1;
  let cost = CALCULATION_COST;
  const addLink = (l: NonNullable<NonNullable<PropertyAccess['computed']>['links']>[number]) => {
    const held = links.get(l.linkTypeId);
    if (held === undefined) { links.set(l.linkTypeId, { ...l, properties: [...l.properties] }); return; }
    for (const p of l.properties) if (!held.properties.some((x) => x.identityId === p.identityId)) held.properties.push(p);
  };
  const term = (id: string, via?: string): Term => {
    const { access, linked } = input(id, via);
    if (linked !== undefined) {
      addLink({ linkTypeId: linked.id, apiName: linked.key, otherTypeId: linked.otherTypeId, properties: [{ identityId: id, apiName: access.property.apiName }] });
      const guard = `size(links.${linked.key}) == 1`;
      if (!guards.includes(guard)) guards.push(guard);
      return { expr: `links.${linked.key}[0].${access.property.apiName}`, dataType: access.property.dataType };
    }
    if (access.computed?.calculation === true) {
      built += 1;
      cost += access.computed.costLimit;
      for (const x of access.computed.inputs) own.add(x);
      for (const l of access.computed.links ?? []) addLink(l);
      // One that may have no value (a division by nothing, a link reaching none) leaves this one none too.
      if (access.computed.expression.includes('stop()')) guards.push(`(${access.computed.expression}) != null`);
      return { expr: `(${access.computed.expression})`, dataType: access.property.dataType };
    }
    own.add(id);
    return { expr: `object.${access.property.apiName}`, dataType: access.property.dataType };
  };
  const body = expressionOf(c.recipe, term);
  const expression = guards.length === 0 ? body : `${guards.join(' && ')} ? (${body}) : stop()`;
  if (built > MAX_BUILT || expression.length > MAX_EXPRESSION) {
    return refuse('plan.calculation_input', `${c.displayName} builds on more calculations than one may (${MAX_BUILT} steps in all)`, {
      element: { kind: 'plan' }, bound: { name: 'calculation_steps', limit: MAX_BUILT, observed: built },
    });
  }
  const nameOf = (id: string, via?: string) => {
    const { access, linked } = input(id, via);
    return linked === undefined ? access.property.displayName : `${linked.name}'s ${access.property.displayName}`;
  };
  const apiName = clash ? `${c.apiName.slice(0, 63 - suffix.length)}${suffix}` : c.apiName;
  return {
    property: {
      identityId: c.id, apiName, displayName: c.displayName,
      description: `${c.origin === 'question' ? 'Worked out for this question' : 'Your own calculation'}: ${describeRecipe(c.recipe, nameOf)}`.slice(0, 2_000),
      dataType: resultType(c.recipe, typeOf), typeParams: {}, nullable: true, isMatchKey: false, sharedPropertyId: null, computedFunctionVersionId: null,
      status: 'active', mappings: [],
    },
    effect: 'allow',
    // Its id changes with its expression, so a changed recipe is never run from an expression compiled for the old one.
    computed: {
      functionVersionId: uuidv5(c.id, expression), expression, inputs: [...own], costLimit: cost, calculation: true,
      ...(links.size === 0 ? {} : { links: [...links.values()] }),
    },
  };
}

/**
 * The type with each of the plan's calculations over it added as a property, or the first that cannot be. In the plan's
 * order, so a calculation may build on one before it (ENG-828).
 */
export function withCalculations(type: TypeAccess, calculations: readonly PlanCalculation[] | undefined, sets?: SetDefinitions, linkedOf?: LinkedOf): TypeAccess | Refusal {
  const mine = (calculations ?? []).filter((c) => c.objectTypeId === type.type.id);
  if (mine.length === 0) return type;
  let laid = type;
  for (const c of mine) {
    const p = calculationAccess(laid, c, sets, linkedOf);
    if ('code' in p) return p;
    laid = { ...laid, properties: new Map(laid.properties).set(c.id, p) };
  }
  return laid;
}
