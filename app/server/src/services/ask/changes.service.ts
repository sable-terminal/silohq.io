// Changes proposed from an Ask thread (WS3, kept 8 Dec 2026). A person proposes a change for the records an answer found,
// from the thread; the change is kept with that turn by reference, so the thread shows it, and how it stands, after they
// leave. Only the thread's owner keeps one, and only a change they proposed: it is read from the actions service as them.

import { getMutation } from '../../contracts/actions/mutation.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { AskTurnChange } from '../../models/workspace/askTurnChange.model.ts';
import { askTurnChangeRepo, askTurnRepo } from '../../repos/workspace/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { member, ownThread, type AskDeps, type Context } from './ask.service.ts';

const viewOf = (c: AskTurnChange) => ({ mutationId: c.mutationId, proposedAt: c.createdAt });

export async function keepTurnChange(deps: AskDeps, ctx: Context, threadId: string, sequence: number, mutationId: string) {
  const me = member(ctx);
  // The change as the person may read it: one they proposed, or none at all.
  const change = await deps.services.call(getMutation, { params: { mutationId } }, { request: ctx.request, correlationId: ctx.correlationId });
  if (change.proposerMembershipId !== me.membershipId) {
    throw new AppError('forbidden', 'only a change you proposed is kept with your thread', { code: 'ask.change_not_yours' });
  }
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    const turn = await askTurnRepo.findBySequence(db, thread.id, sequence);
    // The turn that asked for the change (a proposal), or the answer whose records it changes.
    if (turn === undefined || (turn.outcome !== 'proposal' && turn.outcome !== 'answer')) throw new AppError('not_found', 'no such answer in the thread', { code: 'ask.turn_not_found' });
    const kept = await askTurnChangeRepo.findByThreadIdAndTurnSequenceAndMutationId(db, { organisationId: me.organisationId, threadId: thread.id, turnSequence: sequence, mutationId });
    if (kept !== undefined) return viewOf(kept);
    return viewOf(await askTurnChangeRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, threadId: thread.id, turnSequence: sequence, mutationId, proposedBy: me.membershipId,
    }));
  });
}

/** The changes kept with each turn of a thread, by sequence, oldest first. */
export async function changesAt(db: Queryable, threadId: string): Promise<Map<number, { mutationId: string; proposedAt: string }[]>> {
  const out = new Map<number, { mutationId: string; proposedAt: string }[]>();
  for (const c of await askTurnChangeRepo.listForThread(db, threadId)) out.set(c.turnSequence, [...(out.get(c.turnSequence) ?? []), viewOf(c)]);
  return out;
}
