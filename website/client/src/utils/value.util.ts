// What Silo could be worth to a customer (8 Dec 2026): illustrative annual value from the customer's own estimates,
// beside their contract. Hypothetical: no figure here is a demonstrated return. The one assumption of its own is the
// working year, stated where the figures are shown.

export const WORKING_WEEKS = 46;

export interface ValueInputs {
  /** The customer's annual Silo contract, in pounds. */
  contract: number;
  hoursSavedPerWeek: number;
  hourlyCost: number;
  incidentsAvoided: number;
  costPerIncident: number;
  otherSavings: number;
}

export interface ValueOutcome {
  productivity: number; avoided: number; other: number; total: number;
  /** Total value over the contract, to one decimal place; null without a contract. */
  ratio: number | null;
  aboveContract: number;
}

const amount = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export function valueOf(input: ValueInputs): ValueOutcome {
  const productivity = amount(input.hoursSavedPerWeek) * amount(input.hourlyCost) * WORKING_WEEKS;
  const avoided = amount(input.incidentsAvoided) * amount(input.costPerIncident);
  const other = amount(input.otherSavings);
  const total = productivity + avoided + other;
  const contract = amount(input.contract);
  return { productivity, avoided, other, total, ratio: contract === 0 ? null : Math.round((total / contract) * 10) / 10, aboveContract: total - contract };
}

export const pounds = (n: number): string => `${n < 0 ? '−' : ''}£${Math.round(Math.abs(n)).toLocaleString('en-GB')}`;
