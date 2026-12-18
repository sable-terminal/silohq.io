// Proof that can be re-run (C.H.A.O.S stage 8, ENG-644; v1.2 item 9, CH-110). An answer's lineage names, for each link it
// crossed, the validation it stood on. Here that evidence is laid out as an auditor reads it: the test, its method and
// version, each test's result, what it covered (the connector versions it read through, how it read the values, when) and
// what it found, in counts and words, never a value. And each link can be tested again now, against its sources as they
// are, beside what was found then, with the differences said.
//
// A replay of the sources as they were is not offered: Silo keeps no copy of a source's state as it was read (values are
// read at the source, judged and dropped), so what can be repeated is the test, now. Each re-test is evidence like any
// other: it moves the map as a test at question time would.

import type { z } from 'zod';
import type { ProofItem, proveRelationships as proveContract, retestRelationships as retestContract } from '../../contracts/ontology/relationshipMap.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { RelationshipEvidence } from '../../models/ontology/relationshipEvidence.model.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import { relationshipEvidenceRepo, relationshipPatternRepo } from '../../repos/ontology/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { demand, type Context, type OntologyDeps } from './deps.service.ts';
import { testPatternNow } from './relationshipMap.service.ts';
import { mapReader } from './relationshipAccess.service.ts';

const REPLAY = 'Silo keeps no copy of a source\'s state as it was read, so the sources cannot be replayed as they were; each link can be tested again now instead.';

/** One piece of evidence as an auditor reads it (pure). */
export function proofOf(e: RelationshipEvidence, p: RelationshipPattern): ProofItem {
  const scope = Object.fromEntries(Object.entries((e.scope ?? {}) as Record<string, unknown>)
    .filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))) as ProofItem['scope'];
  return {
    evidenceId: e.id, patternId: p.id,
    holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField },
    target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField },
    kind: e.kind, outcome: e.outcome, method: e.method, tests: (e.tests ?? []) as ProofItem['tests'], scope,
    tested: e.tested, matched: e.matched, complete: e.complete, statement: e.statement, createdAt: e.createdAt,
  };
}

const share = (i: ProofItem) => (i.tested === 0 ? '' : ` (${i.matched} of ${i.tested} values found${i.complete ? ', every value read' : ''})`);

/** What changed between a link's evidence then and its test now, in words (pure); empty where it found the same. */
export function differencesOf(then: ProofItem, now: ProofItem | null): string[] {
  if (now === null) return ['it could not be tested now: its objects are no longer read into the model'];
  const out: string[] = [];
  if (then.outcome !== now.outcome) out.push(`then ${then.outcome}${share(then)}; now ${now.outcome}${share(now)}`);
  else if (then.tested > 0 && now.tested > 0 && then.matched / then.tested !== now.matched / now.tested) {
    out.push(`the same outcome; then ${then.matched} of ${then.tested} values found, now ${now.matched} of ${now.tested}`);
  }
  for (const [key, words] of [['holder_connector_version', 'the holding system\'s connector'], ['target_connector_version', 'the referenced system\'s connector']] as const) {
    if (then.scope[key] !== undefined && now.scope[key] !== undefined && then.scope[key] !== now.scope[key]) {
      out.push(`${words} changed from version ${String(then.scope[key])} to ${String(now.scope[key])}`);
    }
  }
  for (const [key, words] of [['holder_read_as', 'the holding system'], ['target_read_as', 'the referenced system']] as const) {
    if (then.scope[key] !== undefined && now.scope[key] !== undefined && then.scope[key] !== now.scope[key]) out.push(`what Silo may read in ${words} changed`);
  }
  if (then.scope['method'] !== undefined && now.scope['method'] !== undefined && then.scope['method'] !== now.scope['method']) {
    out.push(`the values were read ${then.scope['method'] === 'population' ? 'whole' : 'by their ends'} then and ${now.scope['method'] === 'population' ? 'whole' : 'by their ends'} now`);
  }
  if (then.method !== now.method && then.kind === now.kind) out.push(`the test changed from ${then.method} to ${now.method}`);
  return out;
}

const noSuchEvidence = () => new AppError('not_found', 'no such evidence on the map', { code: 'ontology.relationship_evidence_not_found' });

/**
 * The evidence asked for, with its patterns. Stage 9 (ENG-645): evidence the reader may not see (its tests read fields
 * they may not see plainly, or markings they do not hold) is no such evidence, as one that does not exist is.
 */
async function evidenceOf(deps: OntologyDeps, ctx: Context, ids: readonly string[]): Promise<{ e: RelationshipEvidence; p: RelationshipPattern }[]> {
  const out = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const found: { e: RelationshipEvidence; p: RelationshipPattern }[] = [];
    for (const id of [...new Set(ids)]) {
      const e = await relationshipEvidenceRepo.findById(db, id);
      const p = e === undefined ? undefined : await relationshipPatternRepo.findById(db, e.patternId);
      if (e === undefined || p === undefined) throw noSuchEvidence();
      found.push({ e, p });
    }
    return found;
  }, { readOnly: true });
  const reader = await mapReader(deps, ctx, out.map(({ p }) => p));
  if (out.some(({ e, p }) => !reader.seesEvidence({ ...p, markingIds: [...new Set([...p.markingIds, ...e.markingIds])] }))) throw noSuchEvidence();
  return out;
}

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function proveRelationships(deps: OntologyDeps, ctx: Context, body: z.output<typeof proveContract.body>): Promise<z.output<typeof proveContract.response>> {
  await demand(deps, ctx, 'ontology.view');
  return { items: (await evidenceOf(deps, ctx, body.evidenceIds)).map(({ e, p }) => proofOf(e, p)), replay: { available: false, reason: REPLAY } };
}

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function retestRelationships(deps: OntologyDeps, ctx: Context, body: z.output<typeof retestContract.body>): Promise<z.output<typeof retestContract.response>> {
  await demand(deps, ctx, 'ontology.view');
  const links: z.output<typeof retestContract.response>['links'] = [];
  for (const { e, p } of await evidenceOf(deps, ctx, body.evidenceIds)) {
    const then = proofOf(e, p);
    const tested = await testPatternNow(deps, ctx, p.id);
    const now = tested === undefined ? null : proofOf(tested, p);
    links.push({ patternId: p.id, holder: then.holder, target: then.target, then, now, differences: differencesOf(then, now) });
  }
  return { links };
}
