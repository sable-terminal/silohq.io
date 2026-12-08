// Shared workspaces (8 Dec 2026, WS5; amends 36.8). A thread's owner shares it with named colleagues of the organisation;
// a share is revoked, never deleted. A colleague it is shared with sees its questions (opened for them: the owner chose
// to share their words) and runs each answer again as themselves, through the compiled plan and the values the owner's
// question bound: the result is theirs, under their own access now. The owner's results and Silo's replies are never
// copied to them.

import type { ThreadShareView } from '../../contracts/ask/share.contract.ts';
import { runCompiledPlan } from '../../contracts/compile/compile.contract.ts';
import { listDirectory } from '../../contracts/policy/admin.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { AskThreadShare } from '../../models/workspace/askThreadShare.model.ts';
import { askThreadRepo, askThreadShareRepo, askTurnRepo } from '../../repos/workspace/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { member, ownThread, recordEvent, type AskDeps, type Context } from './ask.service.ts';

const viewOf = (s: AskThreadShare): ThreadShareView => ({ id: s.id, threadId: s.threadId, granteeMembershipId: s.granteeMembershipId, createdBy: s.createdBy, createdAt: s.createdAt });
const notShared = () => new AppError('not_found', 'no such thread shared with you', { code: 'ask.thread_not_shared' });

export async function shareThread(deps: AskDeps, ctx: Context, threadId: string, membershipId: string): Promise<ThreadShareView> {
  const me = member(ctx);
  if (membershipId === me.membershipId) throw new AppError('validation', 'it is yours already', { code: 'ask.share_self' });
  // A colleague in the organisation's directory, as the person sharing sees it.
  const people = await deps.services.call(listDirectory, {}, { request: ctx.request, correlationId: ctx.correlationId });
  if (!people.members.some((p) => p.membershipId === membershipId && p.status === 'active')) throw new AppError('not_found', 'no such colleague', { code: 'ask.share_unknown_person' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    const live = await askThreadShareRepo.findLive(db, thread.id, membershipId);
    if (live !== undefined) return viewOf(live);
    const row = await askThreadShareRepo.insert(db, { id: uuidv7(), organisationId: me.organisationId, threadId: thread.id, granteeMembershipId: membershipId, createdBy: me.membershipId });
    await recordEvent(db, me, ctx.correlationId, 'ask_thread_shared', { type: 'ask_thread', id: thread.id });
    return viewOf(row);
  });
}

export async function listShares(deps: AskDeps, ctx: Context, threadId: string): Promise<ThreadShareView[]> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    return (await askThreadShareRepo.listForThread(db, thread.id)).map(viewOf);
  }, { readOnly: true });
}

export async function revokeShare(deps: AskDeps, ctx: Context, shareId: string): Promise<ThreadShareView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const share = await askThreadShareRepo.findById(db, shareId);
    if (share === undefined) throw new AppError('not_found', 'no such share', { code: 'ask.share_not_found' });
    await ownThread(db, me, share.threadId, true);
    if (share.revokedAt !== null) return viewOf(share);
    const row = (await askThreadShareRepo.update(db, share.id, { revokedAt: new Date().toISOString() }))!;
    await recordEvent(db, me, ctx.correlationId, 'ask_thread_share_revoked', { type: 'ask_thread', id: share.threadId });
    return viewOf(row);
  });
}

export async function listSharedWithMe(deps: AskDeps, ctx: Context) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const out = [];
    for (const s of await askThreadShareRepo.listForGrantee(db, me.membershipId, 200)) {
      const t = await askThreadRepo.findById(db, s.threadId);
      if (t === undefined || t.archivedAt !== null) continue;
      out.push({ id: t.id, title: t.title, ownerMembershipId: t.ownerMembershipId, sharedAt: s.createdAt, lastActivityAt: t.lastActivityAt });
    }
    return out;
  }, { readOnly: true });
}

/** The thread as shared with the person: its questions, opened for them, and which turns hold an answer to run. */
export async function readShared(deps: AskDeps, ctx: Context, threadId: string) {
  const me = member(ctx);
  const { thread, share, turns } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const share = await askThreadShareRepo.findLive(db, threadId, me.membershipId);
    const thread = share === undefined ? undefined : await askThreadRepo.findById(db, threadId);
    if (share === undefined || thread === undefined || thread.archivedAt !== null) throw notShared();
    return { thread, share, turns: await askTurnRepo.listForThread(db, threadId) };
  }, { readOnly: true });
  const opened = await deps.vault.open(me.organisationId, turns.map((t) => ({ turnId: t.id, column: 'question' as const, sealed: t.question })));
  return {
    thread: { id: thread.id, title: thread.title, ownerMembershipId: thread.ownerMembershipId, sharedAt: share.createdAt, lastActivityAt: thread.lastActivityAt },
    turns: turns.map((t, i) => ({ sequence: t.sequence, question: opened[i] ?? null, outcome: t.outcome, answer: t.outcome === 'answer' && t.manifestId !== null, createdAt: t.createdAt })),
  };
}

/** One answer run again as the person reading it: the plan and the values the question bound, under their access now. */
export async function runShared(deps: AskDeps, ctx: Context, threadId: string, sequence: number) {
  const me = member(ctx);
  const turn = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const share = await askThreadShareRepo.findLive(db, threadId, me.membershipId);
    if (share === undefined) throw notShared();
    return askTurnRepo.findBySequence(db, threadId, sequence);
  }, { readOnly: true });
  if (turn === undefined || turn.outcome !== 'answer' || turn.manifestId === null) throw new AppError('not_found', 'that turn holds no answer to run', { code: 'ask.turn_not_found' });
  const ran = await deps.services.call(runCompiledPlan, { params: { planId: turn.manifestId }, body: { bindingId: turn.id, trigger: 'saved_view_run' } },
    { request: ctx.request, correlationId: ctx.correlationId });
  return ran.outcome === 'refusal' ? { outcome: 'refusal' as const, refusal: ran.refusal } : { outcome: 'answer' as const, queryId: ran.result.queryId, total: ran.result.total };
}
