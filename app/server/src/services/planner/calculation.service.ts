// Each person's own model, stage 2 (docs/siloPersonalModel.doc.md): a person's own calculated property, carried in the plan
// that uses it (plan.contract.ts planCalculation), made into a computed property of its type as the reader may see it. The
// executor then works it out after merge for every object, as it works out the organisation's computed properties (21.11).
//
// - It reads only the object's own mapped properties, each of which the reader must see in full: a calculation never
//   reads what its reader may not, and is refused to a reader who may not see one of its inputs (spec 21.11's rule for a
//   function over what the caller cannot see).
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
import { recipeInputs } from '../../contracts/planner/plan.contract.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { uuidv5 } from '../../utils/siloObjectId.util.ts';
import type { PropertyAccess, TypeAccess } from './access.service.ts';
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
const OPERATOR: Readonly<Record<string, string>> = { gt: '>', gte: '>=', lt: '<', lte: '<=', eq: '==', ne: '!=' };

const refuse = (code: string, reason: string, extra: Partial<Refusal> = {}): Refusal => ({ code, reason, ...extra });

/** A number given in a recipe, as CEL writes a double. */
const literal = (n: number): string => `(${n.toFixed(6)})`;

/**
 * What the recipe does, in words, with the reader's names for its inputs: "the days from Due date to Received date". For
 * the model, numbers: false says "a number they set" in place of a number given (as a metric's conditions are told by
 * name, never value).
 */
export function describeRecipe(recipe: CalculationRecipe, nameOf: (identityId: string) => string, options: { numbers?: boolean } = {}): string {
  const second = (r: { b?: string | undefined; number?: number | undefined }) => (r.b !== undefined ? nameOf(r.b) : options.numbers === false ? 'a number they set' : String(r.number));
  switch (recipe.kind) {
    case 'days_between': return `the days from ${nameOf(recipe.from)} to ${nameOf(recipe.to)}`;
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
function resultType(recipe: CalculationRecipe, typeOf: (id: string) => string): 'integer' | 'decimal' | 'boolean' {
  switch (recipe.kind) {
    case 'days_between': return typeOf(recipe.from) === 'date' && typeOf(recipe.to) === 'date' ? 'integer' : 'decimal';
    case 'days_since': return typeOf(recipe.from) === 'date' ? 'integer' : 'decimal';
    case 'days_until': return typeOf(recipe.to) === 'date' ? 'integer' : 'decimal';
    case 'arithmetic': return 'decimal';
    case 'compare': case 'in_set': return 'boolean';
  }
}

/** The expression for a recipe over `object` (its inputs by API name) and `now`. */
function expressionOf(recipe: CalculationRecipe, input: (id: string) => PropertyAccess): string {
  const ref = (id: string) => `object.${input(id).property.apiName}`;
  const seconds = (id: string) => (input(id).property.dataType === 'date' ? `epoch_seconds(timestamp(${ref(id)} + "T00:00:00Z"))` : `epoch_seconds(timestamp(${ref(id)}))`);
  const isDate = (id: string) => input(id).property.dataType === 'date';
  // Today, as the start of its UTC day: the days since or until a date are counted in whole days.
  const today = '((epoch_seconds(now) / 86400) * 86400)';
  const days = (to: string, from: string, whole: boolean) => (whole ? `(${to} - ${from}) / 86400` : `double(${to} - ${from}) / 86400.0`);
  const number = (id: string) => `double(${ref(id)})`;
  switch (recipe.kind) {
    case 'days_between': return days(seconds(recipe.to), seconds(recipe.from), isDate(recipe.from) && isDate(recipe.to));
    case 'days_since': return isDate(recipe.from) ? days(today, seconds(recipe.from), true) : days('epoch_seconds(now)', seconds(recipe.from), false);
    case 'days_until': return isDate(recipe.to) ? days(seconds(recipe.to), today, true) : days(seconds(recipe.to), 'epoch_seconds(now)', false);
    case 'arithmetic': {
      const a = number(recipe.a);
      const b = recipe.b !== undefined ? number(recipe.b) : literal(recipe.number!);
      if (recipe.op === 'add') return `${a} + ${b}`;
      if (recipe.op === 'subtract') return `${a} - ${b}`;
      if (recipe.op === 'multiply') return `${a} * ${b}`;
      // Nothing divides by zero: no value, as an empty input gives none.
      return `${b} == 0.0 ? stop() : ${a} / ${b}${recipe.op === 'percent' ? ' * 100.0' : ''}`;
    }
    case 'compare': {
      const dates = DATES.includes(input(recipe.a).property.dataType);
      const a = dates ? seconds(recipe.a) : number(recipe.a);
      const b = recipe.b !== undefined ? (dates ? seconds(recipe.b) : number(recipe.b)) : literal(recipe.number!);
      return `${a} ${OPERATOR[recipe.op]} ${b}`;
    }
    case 'in_set': return '';
  }
}

/** Why a recipe's inputs do not fit it, or undefined where they do. */
function misfit(recipe: CalculationRecipe, typeOf: (id: string) => string): string | undefined {
  const all = (ids: string[], kinds: string[]) => ids.every((id) => kinds.includes(typeOf(id)));
  switch (recipe.kind) {
    case 'days_between': return all([recipe.from, recipe.to], DATES) ? undefined : 'days are counted between dates or times';
    case 'days_since': return all([recipe.from], DATES) ? undefined : 'days are counted since a date or time';
    case 'days_until': return all([recipe.to], DATES) ? undefined : 'days are counted until a date or time';
    case 'arithmetic': return all(recipeInputs(recipe), NUMBERS) ? undefined : 'sums are worked out from numbers and amounts';
    case 'compare': {
      const ids = recipeInputs(recipe);
      if (all(ids, NUMBERS)) return undefined;
      if (all(ids, DATES) && recipe.b !== undefined) return undefined;
      return 'a comparison is between two numbers, or two dates or times';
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

/** Checks that each input is one the reader sees in full and recorded; the first that is not, refused. */
function checkInputs(type: TypeAccess, c: PlanCalculation, ids: readonly string[]): Refusal | undefined {
  for (const id of ids) {
    const p = type.properties.get(id);
    if (p === undefined) {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from a property of ${type.type.displayName} that is not available to you`, {
        element: { kind: 'property', id },
      });
    }
    if (p.effect !== 'allow') {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from ${p.property.displayName}, which you may not see in full`, {
        element: { kind: 'property', id, name: p.property.apiName },
      });
    }
    if (p.computed !== undefined) {
      return refuse('plan.calculation_input', `${c.displayName} is worked out from ${p.property.displayName}, which is itself worked out: a calculation reads recorded values`, {
        element: { kind: 'property', id, name: p.property.apiName },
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
 * see, shown to them only in part (masked or redacted), itself worked out (a calculation reads recorded values), or of a
 * kind the recipe does not fit.
 */
export function calculationAccess(type: TypeAccess, c: PlanCalculation, sets?: SetDefinitions): PropertyAccess | Refusal {
  // Named apart from the organisation's own property of that name, so the answer's columns never meet.
  const clash = [...type.properties.values()].some((p) => p.property.apiName === c.apiName && p.property.identityId !== c.id);
  const suffix = c.origin === 'question' ? '_worked_out' : '_mine';
  if (c.recipe.kind === 'in_set') return setAccess(type, c as PlanCalculation & { recipe: { kind: 'in_set' } }, clash ? `${c.apiName.slice(0, 58)}_mine` : c.apiName, sets);
  const ids = recipeInputs(c.recipe);
  const wrongInput = checkInputs(type, c, ids);
  if (wrongInput !== undefined) return wrongInput;
  const typeOf = (id: string) => type.properties.get(id)!.property.dataType;
  const wrong = misfit(c.recipe, typeOf);
  if (wrong !== undefined) return refuse('plan.calculation_input', `${c.displayName} cannot be worked out: ${wrong}`, { element: { kind: 'plan' } });
  const expression = expressionOf(c.recipe, (id) => type.properties.get(id)!);
  const apiName = clash ? `${c.apiName.slice(0, 63 - suffix.length)}${suffix}` : c.apiName;
  return {
    property: {
      identityId: c.id, apiName, displayName: c.displayName,
      description: `${c.origin === 'question' ? 'Worked out for this question' : 'Your own calculation'}: ${describeRecipe(c.recipe, (id) => type.properties.get(id)!.property.displayName)}`.slice(0, 2_000),
      dataType: resultType(c.recipe, typeOf), typeParams: {}, nullable: true, isMatchKey: false, sharedPropertyId: null, computedFunctionVersionId: null,
      status: 'active', mappings: [],
    },
    effect: 'allow',
    // Its id changes with its expression, so a changed recipe is never run from an expression compiled for the old one.
    computed: { functionVersionId: uuidv5(c.id, expression), expression, inputs: ids, costLimit: CALCULATION_COST },
  };
}

/** The type with each of the plan's calculations over it added as a property, or the first that cannot be. */
export function withCalculations(type: TypeAccess, calculations: readonly PlanCalculation[] | undefined, sets?: SetDefinitions): TypeAccess | Refusal {
  const mine = (calculations ?? []).filter((c) => c.objectTypeId === type.type.id);
  if (mine.length === 0) return type;
  const properties = new Map(type.properties);
  for (const c of mine) {
    const p = calculationAccess(type, c, sets);
    if ('code' in p) return p;
    properties.set(c.id, p);
  }
  return { ...type, properties };
}
