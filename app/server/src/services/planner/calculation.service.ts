// Each person's own model, stage 2 (docs/siloPersonalModel.doc.md): a person's own calculated property, carried in the plan
// that uses it (plan.contract.ts planCalculation), made into a computed property of its type as the reader may see it. The
// executor then works it out after merge for every object, as it works out the organisation's computed properties (21.11).
//
// - It reads only the object's own mapped properties, each of which the reader must see in full: a calculation never
//   reads what its reader may not, and is refused to a reader who may not see one of its inputs (spec 21.11's rule for a
//   function over what the caller cannot see).
// - The expression is written here from the recipe, never taken from the plan, so a plan carries no code of its own.
// - Days are whole days of the UTC calendar between dates; between two times, or a time and now, they are fractional.

import type { CalculationRecipe, PlanCalculation, Refusal } from '../../contracts/planner/plan.contract.ts';
import { recipeInputs } from '../../contracts/planner/plan.contract.ts';
import { uuidv5 } from '../../utils/siloObjectId.util.ts';
import type { PropertyAccess, TypeAccess } from './access.service.ts';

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
  }
}

/** The type a recipe's values have, given its inputs' types. */
function resultType(recipe: CalculationRecipe, typeOf: (id: string) => string): 'integer' | 'decimal' | 'boolean' {
  switch (recipe.kind) {
    case 'days_between': return typeOf(recipe.from) === 'date' && typeOf(recipe.to) === 'date' ? 'integer' : 'decimal';
    case 'days_since': return typeOf(recipe.from) === 'date' ? 'integer' : 'decimal';
    case 'days_until': return typeOf(recipe.to) === 'date' ? 'integer' : 'decimal';
    case 'arithmetic': return 'decimal';
    case 'compare': return 'boolean';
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
  }
}

/**
 * The calculation as a property of its type for this reader, or why it cannot be: an input missing from what they may
 * see, shown to them only in part (masked or redacted), itself worked out (a calculation reads recorded values), or of a
 * kind the recipe does not fit.
 */
export function calculationAccess(type: TypeAccess, c: PlanCalculation): PropertyAccess | Refusal {
  const ids = recipeInputs(c.recipe);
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
  const typeOf = (id: string) => type.properties.get(id)!.property.dataType;
  const wrong = misfit(c.recipe, typeOf);
  if (wrong !== undefined) return refuse('plan.calculation_input', `${c.displayName} cannot be worked out: ${wrong}`, { element: { kind: 'plan' } });
  const expression = expressionOf(c.recipe, (id) => type.properties.get(id)!);
  // Named apart from the organisation's own property of that name, so the answer's columns never meet.
  const taken = [...type.properties.values()].some((p) => p.property.apiName === c.apiName && p.property.identityId !== c.id);
  const apiName = taken ? `${c.apiName.slice(0, 58)}_mine` : c.apiName;
  return {
    property: {
      identityId: c.id, apiName, displayName: c.displayName,
      description: `Your own calculation: ${describeRecipe(c.recipe, (id) => type.properties.get(id)!.property.displayName)}`.slice(0, 2_000),
      dataType: resultType(c.recipe, typeOf), typeParams: {}, nullable: true, isMatchKey: false, sharedPropertyId: null, computedFunctionVersionId: null,
      status: 'active', mappings: [],
    },
    effect: 'allow',
    // Its id changes with its expression, so a changed recipe is never run from an expression compiled for the old one.
    computed: { functionVersionId: uuidv5(c.id, expression), expression, inputs: ids, costLimit: CALCULATION_COST },
  };
}

/** The type with each of the plan's calculations over it added as a property, or the first that cannot be. */
export function withCalculations(type: TypeAccess, calculations: readonly PlanCalculation[] | undefined): TypeAccess | Refusal {
  const mine = (calculations ?? []).filter((c) => c.objectTypeId === type.type.id);
  if (mine.length === 0) return type;
  const properties = new Map(type.properties);
  for (const c of mine) {
    const p = calculationAccess(type, c);
    if ('code' in p) return p;
    properties.set(c.id, p);
  }
  return { ...type, properties };
}
