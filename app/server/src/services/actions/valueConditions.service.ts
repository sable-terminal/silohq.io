// Approval policies' value conditions (D303), evaluated where the values are: while a mutation
// is previewed, over its parameters, each record's values before and after by property, its row
// count and its risk class (VALUE_CONDITION_INPUTS). The live policies with a condition, and the
// Action type's own policy where it has one, are each evaluated; what is kept on the mutation is
// only which were evaluated and which held, never a value, and the approvals service applies a
// policy whose condition held or which it finds was not evaluated (resolution.service.ts).
//
// A condition that cannot be evaluated (a missing property, a type it does not expect, a bound
// it reaches) counts as held: a policy that might apply applies, so an error never weakens the
// approval a write needs.

import { VALUE_CONDITION_INPUTS } from '../../contracts/approvals/approval.contract.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import type { ApprovalPolicy } from '../../models/action/approvalPolicy.model.ts';
import { approvalPolicyRepo } from '../../repos/action/index.repo.ts';
import { compileCel, type CelBounds } from '../expression-evaluator/cel.service.ts';

export interface ValueFacts {
  params: Record<string, unknown>;
  /** One a record written: its values by property API name before and after (null where there is none or it is unknown). */
  targets: { before: Record<string, unknown> | null; after: Record<string, unknown> | null }[];
  rows: number;
  risk: 'data' | 'bulk' | 'external' | 'physical';
}

export interface ValuePolicies {
  evaluated: string[];
  met: string[];
}

/** Whether one condition holds over the facts; an error holds (see the header). Pure. */
export function conditionHolds(condition: string, facts: ValueFacts, bounds: CelBounds): boolean {
  try {
    return compileCel(condition, VALUE_CONDITION_INPUTS).evaluate({ ...facts, rows: facts.rows }, bounds) !== false;
  } catch {
    return true;
  }
}

/** Every live policy with a value condition, and the Action type's in force, evaluated over the facts. */
export async function evaluateValuePolicies(db: Queryable, input: { actionTypePolicyId: string | null; facts: ValueFacts; bounds: CelBounds }): Promise<ValuePolicies> {
  const policies = (await approvalPolicyRepo.listLive(db)).filter((p) => p.valueCondition !== null);
  let typePolicy: ApprovalPolicy | undefined;
  if (input.actionTypePolicyId !== null) {
    typePolicy = await approvalPolicyRepo.findById(db, input.actionTypePolicyId);
    for (let n = 0; typePolicy?.supersededById != null && n < 100; n++) typePolicy = await approvalPolicyRepo.findById(db, typePolicy.supersededById);
  }
  const all = [...policies, ...(typePolicy?.valueCondition != null && !policies.some((p) => p.id === typePolicy!.id) ? [typePolicy] : [])];
  const evaluated: string[] = [];
  const met: string[] = [];
  for (const p of all) {
    evaluated.push(p.id);
    if (conditionHolds(p.valueCondition!, input.facts, input.bounds)) met.push(p.id);
  }
  return { evaluated: evaluated.sort(), met: met.sort() };
}
