// Ask (spec 36) end to end: real credential, policy, auth, workspace and ask processes on
// a harness database and Redis, with a fake query engine standing in for compile and the
// executor. Every turn is a finished outcome (an answer, a refusal or a clarification),
// keeps references only, and a retried question never compiles or charges twice.

import { listAskThreadShares, listSharedAskThreads, readSharedAskThread, revokeAskThreadShare, shareAskThread } from '../../src/contracts/ask/share.contract.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mutationView } from '../../src/contracts/actions/mutation.contract.ts';
import { keepAskTurnChange } from '../../src/contracts/ask/thread.contract.ts';
import { after, before, describe, test } from 'node:test';
import {
  archiveThread, askQuestion, createThread, getThread, listThreads, readAskProgress, renameThread, rerunTurn, widenThreadScope,
} from '../../src/contracts/ask/thread.contract.ts';
import { openView, saveView } from '../../src/contracts/workspace/view.contract.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import type { ToolSubject } from '../../src/contracts/ask/thread.contract.ts';
import { applyMarking, createMarking } from '../../src/contracts/policy/governance.contract.ts';
import { writeLineage } from '../../src/services/lineage/writer.service.ts';
import { documents, startWorkspaceCell, web, type Signed, type WorkspaceCell } from './workspace.helper.ts';
import { readAskWebPolicy, setAskWebPolicy } from '../../src/contracts/ask/thread.contract.ts';
import { webQueryOf } from '../../src/services/ask/webQuery.service.ts';
import { withinDomains } from '../../src/services/ask/webPolicy.service.ts';
import { discardPendingAskTurn, retryPendingAskTurn, setAskWebScopePolicy, startAskTurn } from '../../src/contracts/ask/thread.contract.ts';
import { readBackgroundJob } from '../../src/contracts/workspace/backgroundJob.contract.ts';
import { AppError } from '../../src/utils/errors.util.ts';
import {
  archiveAiAgent, copyAiAgent, createAiAgent, getAiAgent, revokeAiAgentShare, shareAiAgent,
} from '../../src/contracts/workspace/aiAgent.contract.ts';

let cell: WorkspaceCell;
let alice: Signed;
let bob: Signed;

const keyed = () => ({ idempotencyKey: uuidv7() });
type ThreadBody = Parameters<typeof cell.call<typeof createThread>>[1]['body'];
const newThread = (who: Signed, body: ThreadBody = {}) => cell.call(createThread, { body }, who, keyed());
const ask = (who: Signed, threadId: string,
  body: { question: string; clarification?: { sequence: number; optionId: string }; rephrases?: { sequence: number }; advanced?: boolean; effort?: 'low' | 'medium' | 'high' },
  key = keyed()) => cell.call(askQuestion, { params: { threadId }, body }, who, key);

/** WS3: the changes the stand-in actions service knows, by id, each with its proposer's membership. */
const changes = new Map<string, string>();
const actions = createServer((req, res) => {
  const id = /^\/v1\/mutations\/([0-9a-f-]{36})$/.exec(req.url ?? '')?.[1];
  const proposer = id === undefined ? undefined : changes.get(id);
  if (proposer === undefined) {
    res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { category: 'not_found', code: 'actions.mutation_not_found', message: 'no such change', retryable: false } }));
    return;
  }
  const now = new Date().toISOString();
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(mutationView.parse({
    id, status: 'awaiting_approval', origin: 'action', actionTypeVersionId: uuidv7(), genericEdit: false, dryRun: false, dryRunReceiptId: null,
    objectTypeId: uuidv7(), riskClass: 'data', rowCount: 1, resolutionPolicy: 'strict', proposerMembershipId: proposer, executionSeparated: false,
    refusedStage: null, refusalReason: null, diffHash: null, createdAt: now, previewedAt: now, completedAt: null, expiresAt: null,
    undo: { status: 'possible', confirmRequired: false, confirmed: false }, preview: null, chain: null, executions: [],
    verification: { verified: 0, diverged: 0, failed: 0 }, canaryEvidence: null, receiptId: null, revertId: null, promotion: null,
  })));
});

before(async () => {
  await new Promise<void>((resolve) => { actions.listen(0, '127.0.0.1', () => resolve()); });
  cell = await startWorkspaceCell({ actionsUrl: `http://127.0.0.1:${(actions.address() as AddressInfo).port}` });
  alice = await cell.join('alice@acme.example', 'Member');
  bob = await cell.join('bob@acme.example', 'Member');
});

after(async () => {
  await cell?.close();
  actions.close();
});

describe('threads (spec 36.8)', () => {
  test('a thread is private, titled by its owner, scoped by reference', async () => {
    const thread = await newThread(alice, { scope: { kind: 'page', page: 'explorer' } });
    assert.equal(thread.title, 'New thread', 'never derived from a question');
    assert.deepEqual(thread.scope, { kind: 'page', page: 'explorer' });
    await assert.rejects(cell.call(getThread, { params: { threadId: thread.id } }, bob), { code: 'ask.thread_not_found' });
    await assert.rejects(newThread(alice, { scope: { kind: 'object_set', objectSetId: uuidv7() } }), { code: 'ask.scope_not_found' });

    const renamed = await cell.call(renameThread, { params: { threadId: thread.id }, body: { title: 'Pipeline questions' } }, alice);
    assert.equal(renamed.title, 'Pipeline questions');
    const found = await cell.call(listThreads, { query: { search: 'pipeline' } }, alice);
    assert.deepEqual(found.threads.map((t) => t.id), [thread.id]);
    assert.equal((await cell.call(listThreads, { query: {} }, bob)).threads.length, 0);

    const widened = await cell.call(widenThreadScope, { params: { threadId: thread.id }, body: { scope: null } }, alice);
    assert.equal(widened.scope, null);
    assert.ok((await cell.events('ask_scope_widened')).some((e) => e.resource?.id === thread.id && e.detail['from'] === 'page'));
  });

  test('an archived thread takes no new question', async () => {
    const thread = await newThread(alice);
    await cell.call(archiveThread, { params: { threadId: thread.id } }, alice);
    await assert.rejects(ask(alice, thread.id, { question: 'How many open deals?' }), { code: 'ask.thread_archived' });
    assert.ok((await cell.call(listThreads, { query: { archived: 'true' } }, alice)).threads.some((t) => t.id === thread.id));
    assert.ok((await cell.events('ask_thread_archived')).some((e) => e.resource?.id === thread.id));
  });
});

describe('turns (spec 36.2, 36.3, 36.10)', () => {
  test('an answer: compiled under the asker, run under the asker, references kept, the question kept only sealed', async () => {
    const thread = await newThread(alice, { scope: { kind: 'page', page: 'home' } });
    const first = await ask(alice, thread.id, { question: 'How many open deals by region?' });
    assert.equal(first.turn.outcome, 'answer');
    assert.equal(first.turn.sequence, 1);
    assert.equal(first.turn.tokensCharged, 1);
    assert.ok(first.turn.manifestId);
    assert.ok(first.turn.resultRef);
    assert.equal(first.turn.questionRetained, true, 'kept, sealed under the organisation\'s data key');
    assert.equal(first.thread.turnCount, 1);
    const compiled = cell.engine.compiles.at(-1)!;
    assert.equal(compiled.caller.request.membershipId, alice.membershipId);
    assert.deepEqual(compiled.request.scope, { kind: 'page', page: 'home' });
    assert.deepEqual(compiled.request.priorManifestIds, []);
    assert.equal(cell.engine.runs.at(-1)!.membershipId, alice.membershipId);

    const { rows } = await cell.migrate.query('select question, question_purged_at from workspace.ask_turns where id = $1', [first.turn.id]);
    assert.ok(Buffer.isBuffer(rows[0].question) && rows[0].question.length > 0);
    assert.ok(!rows[0].question.toString('latin1').includes('open deals'), 'never in the clear');
    assert.equal(rows[0].question_purged_at, null);

    const second = await ask(alice, thread.id, { question: 'And last quarter?' });
    assert.equal(second.turn.sequence, 2);
    const followUp = cell.engine.compiles.at(-1)!.request;
    assert.deepEqual(followUp.priorManifestIds, [first.turn.manifestId], 'a follow-up refines the earlier plan by reference');
    assert.equal(followUp.previousTurnId, first.turn.id, 'the previous turn, for the rephrase window');

    const event = (await cell.events('ask_question_compiled')).find((e) => e.detail['manifest_id'] === first.turn.manifestId);
    assert.equal(event?.detail['tokens_charged'], 1);
    assert.ok(!JSON.stringify((await cell.events()).filter((e) => e.event !== 'ask_web_context_added')).includes('open deals'),
      'no question in any audit event but the web call\'s, which records the query sent (decision 2026-11-14)');
  });

  test('how far a question has got (D344): its stages in order, for its asker alone, never the question', async () => {
    const thread = await newThread(alice);
    const progressId = uuidv7();
    const answered = await cell.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'How many open deals by region?', progressId } }, alice, keyed());
    assert.equal(answered.turn.outcome, 'answer');
    const mine = await cell.call(readAskProgress, { params: { progressId } }, alice);
    assert.deepEqual(mine.stages.slice(0, 3).map((x) => x.stage), ['context', 'planning', 'reading'], 'read, planned, then the systems read');
    assert.equal(mine.stages.at(-1)!.stage, 'recording');
    assert.ok(mine.stages.every((x, i) => i === 0 || x.at >= mine.stages[i - 1]!.at), 'in the order reached');
    assert.ok(!JSON.stringify(mine).includes('open deals'), 'never the question');
    // D399: the plan, once compiled, so the page shows it in words while it is read.
    assert.equal(mine.planId, answered.turn.manifestId);
    assert.deepEqual((await cell.call(readAskProgress, { params: { progressId } }, bob)).stages, [], 'another person reads nothing of it');
    assert.deepEqual((await cell.call(readAskProgress, { params: { progressId: uuidv7() } }, alice)).stages, [], 'an id never asked with has none');
  });

  test('when compile has run the plan already, Ask does not run it again', async () => {
    const thread = await newThread(alice);
    cell.engine.runsAtCompile = true;
    const runs = cell.engine.runs.length;
    const answered = await ask(alice, thread.id, { question: 'Open invoices' });
    cell.engine.runsAtCompile = false;
    assert.equal(cell.engine.runs.length, runs);
    assert.match(answered.turn.resultRef!, /^ran-at-compile-/);
  });

  test('a retried question replays its turn: no second compile, no second charge', async () => {
    const thread = await newThread(alice);
    const key = keyed();
    const first = await ask(alice, thread.id, { question: 'Top ten customers by revenue' }, key);
    const compiles = cell.engine.compiles.length;
    const again = await ask(alice, thread.id, { question: 'Top ten customers by revenue' }, key);
    assert.equal(again.turn.id, first.turn.id);
    assert.equal(cell.engine.compiles.length, compiles);
    assert.equal((await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.length, 1);
    assert.match(cell.engine.compiles.at(-1)!.request.chargeKey, /^ask\.[0-9a-f]{48}$/, 'the charge is keyed by the question\'s retry key');
  });

  test('a clarification is free and offers candidates; choosing one compiles once', async () => {
    const thread = await newThread(alice);
    const options = [
      { id: 'a', kind: 'object_type' as const, elementId: uuidv7(), label: 'Deal', source: 'crm' },
      { id: 'b', kind: 'object_type' as const, elementId: uuidv7(), label: 'Opportunity', source: 'erp' },
    ];
    cell.engine.next = () => ({ outcome: 'clarification', options });
    const offered = await ask(alice, thread.id, { question: 'How many deals?' });
    assert.equal(offered.turn.outcome, 'clarification');
    assert.equal(offered.turn.tool, 'clarify');
    assert.equal(offered.turn.tokensCharged, 0);
    assert.deepEqual(offered.turn.clarificationOptions, options);
    cell.engine.next = () => 'plan';

    await assert.rejects(ask(alice, thread.id, { question: 'How many deals?', clarification: { sequence: 1, optionId: 'z' } }),
      { code: 'ask.clarification_unknown' });
    const chosen = await ask(alice, thread.id, { question: 'How many deals?', clarification: { sequence: 1, optionId: 'b' } });
    assert.equal(chosen.turn.outcome, 'answer');
    assert.equal(chosen.turn.tokensCharged, 1);
    assert.deepEqual(cell.engine.compiles.at(-1)!.request.chosen, options[1]);
    assert.deepEqual(cell.engine.compiles.at(-1)!.request.rejected, [options[0]], 'the candidate passed over goes to compile too');
    assert.ok((await cell.events('ask_clarification_offered')).some((e) => e.resource?.id === thread.id));
    assert.ok((await cell.events('ask_clarification_chosen')).some((e) => e.detail['element_id'] === options[1]!.elementId));
  });

  test('a rephrase the person marks names the earlier turn\'s plan, so the window can apply; the turn keeps its values under its id', async () => {
    const thread = await newThread(alice);
    const first = await ask(alice, thread.id, { question: 'How many open deals?' });
    const again = await ask(alice, thread.id, { question: 'How many deals are open?', rephrases: { sequence: first.turn.sequence } });
    const sent = cell.engine.compiles.at(-1)!.request;
    assert.equal(sent.rephraseOf, first.turn.manifestId);
    assert.equal(cell.engine.runs.at(-1)!.target && 'bindingId' in cell.engine.runs.at(-1)!.target ? (cell.engine.runs.at(-1)!.target as { bindingId?: string }).bindingId : undefined, again.turn.id);
    await assert.rejects(ask(alice, thread.id, { question: 'x', rephrases: { sequence: 99 } }), { code: 'ask.rephrase_unknown' });
  });

  test('refusals are free, finished replies: at compile, and when the engine refuses at execution', async () => {
    const thread = await newThread(alice);
    cell.engine.next = () => ({ outcome: 'refusal', reason: 'daily_limit', narrowing: null });
    const runs = cell.engine.runs.length;
    const limited = await ask(alice, thread.id, { question: 'Revenue by product' });
    assert.equal(limited.turn.outcome, 'refusal');
    assert.equal(limited.turn.refusalReason, 'daily_limit');
    assert.equal(limited.turn.tokensCharged, 0);
    assert.equal(cell.engine.runs.length, runs, 'a refusal runs nothing');

    cell.engine.next = () => ({ outcome: 'refusal', reason: 'unsupported', narrowing: 'ask about one object type at a time' });
    const unsupported = await ask(alice, thread.id, { question: 'Join deals to invoices by name' });
    assert.equal(unsupported.turn.narrowing, 'ask about one object type at a time');

    cell.engine.next = () => 'plan';
    cell.engine.runOutcome = () => ({ outcome: 'refused', reason: 'bound_exceeded', invalidSinceVersionId: null });
    const bounded = await ask(alice, thread.id, { question: 'Every line item ever' });
    assert.equal(bounded.turn.outcome, 'refusal');
    assert.equal(bounded.turn.refusalReason, 'bound_exceeded');
    assert.ok(bounded.turn.manifestId, 'the plan is kept for reference');
    // D400: a system it reads could not be read: said so, never an answer without a result.
    cell.engine.runOutcome = () => ({ outcome: 'refused', reason: 'unavailable', invalidSinceVersionId: null });
    const unreachable = await ask(alice, thread.id, { question: 'Every deal now' });
    assert.deepEqual([unreachable.turn.outcome, unreachable.turn.refusalReason, unreachable.turn.resultRef], ['refusal', 'source_unavailable', null]);
    cell.engine.runOutcome = () => undefined;
    const refused = (await cell.events('ask_refused')).filter((e) => e.resource?.id === thread.id).map((e) => e.detail['reason']);
    assert.deepEqual(refused, ['daily_limit', 'unsupported', 'bound_exceeded', 'unavailable']);
  });

  test('an answered turn re-runs unmetered; a refusal does not re-run', async () => {
    const thread = await newThread(alice);
    const answered = await ask(alice, thread.id, { question: 'Open tickets' });
    const compiles = cell.engine.compiles.length;
    const rerun = await cell.call(rerunTurn, { params: { threadId: thread.id, sequence: 1 } }, alice);
    assert.ok(rerun.resultRef);
    assert.notEqual(rerun.resultRef, answered.turn.resultRef);
    assert.equal(cell.engine.compiles.length, compiles, 're-running compiles nothing');
    cell.engine.next = () => ({ outcome: 'refusal', reason: 'no_plan', narrowing: null });
    await ask(alice, thread.id, { question: 'Something unanswerable' });
    cell.engine.next = () => 'plan';
    await assert.rejects(cell.call(rerunTurn, { params: { threadId: thread.id, sequence: 2 } }, alice), { code: 'ask.turn_not_answer' });
    await assert.rejects(cell.call(rerunTurn, { params: { threadId: thread.id, sequence: 1 } }, bob), { code: 'ask.thread_not_found' });
  });

  test('effort goes to compile; high answers in steps only where the asker holds query.advanced, and refuses nobody', async () => {
    const thread = await newThread(alice);
    await ask(alice, thread.id, { question: 'Chain three analyses', effort: 'high' });
    assert.deepEqual([cell.engine.compiles.at(-1)!.request.effort, cell.engine.compiles.at(-1)!.request.advanced], ['high', false], 'without query.advanced: the strongest, in one plan');
    await ask(alice, thread.id, { question: 'How many open deals?', effort: 'low' });
    assert.deepEqual([cell.engine.compiles.at(-1)!.request.effort, cell.engine.compiles.at(-1)!.request.advanced], ['low', false]);
    await ask(alice, thread.id, { question: 'And closed ones?' });
    assert.equal(cell.engine.compiles.at(-1)!.request.effort, 'medium', 'medium when not said');
    const rootThread = await newThread(cell.root);
    cell.engine.next = () => 'advanced';
    const done = await ask(cell.root, rootThread.id, { question: 'Chain three analyses', effort: 'high' });
    assert.equal(done.turn.tokensCharged, 3);
    assert.deepEqual([cell.engine.compiles.at(-1)!.request.effort, cell.engine.compiles.at(-1)!.request.advanced], ['high', true]);
    // A caller from before effort: advanced asks as high does.
    await ask(cell.root, rootThread.id, { question: 'Chain three more', advanced: true });
    assert.deepEqual([cell.engine.compiles.at(-1)!.request.effort, cell.engine.compiles.at(-1)!.request.advanced], ['high', true]);
    cell.engine.next = () => 'plan';
  });
});

describe('answered in the background (background work, 4 Dec 2026)', () => {
  const start = (who: Signed, threadId: string, question: string, key = keyed()) =>
    cell.call(startAskTurn, { params: { threadId }, body: { question } }, who, key);
  const read = (threadId: string, who: Signed = alice) => cell.call(getThread, { params: { threadId } }, who);
  async function until<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await probe();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  const answered = (threadId: string, turns: number) => until('the answer', async () => {
    const t = await read(threadId);
    return t.pending === null && t.turns.length === turns ? t : undefined;
  });

  test('a question asked without waiting is recorded as waiting, answered by Ask\'s worker as its asker under the id it waited with; a retried start replays it', async () => {
    const thread = await newThread(alice);
    const key = keyed();
    const started = await start(alice, thread.id, 'How many open deals by region?', key);
    assert.equal(started.pending.question, 'How many open deals by region?', 'opened for its asker');
    assert.equal(started.thread.answering, true);
    assert.ok(['queued', 'running', 'succeeded'].includes(started.pending.job.status));
    const again = await start(alice, thread.id, 'How many open deals by region?', key);
    assert.equal(again.pending.id, started.pending.id, 'a retried start replays the question it recorded');
    const done = await answered(thread.id, 1);
    const turn = done.turns[0]!;
    assert.equal(turn.id, started.pending.id, 'the turn takes the id it waited with');
    assert.equal(turn.outcome, 'answer');
    assert.equal(turn.question, 'How many open deals by region?');
    assert.equal(turn.tokensCharged, 1);
    assert.equal(cell.engine.compiles.at(-1)!.caller.request.membershipId, alice.membershipId, 'compiled as its asker');
    const job = await cell.call(readBackgroundJob, { params: { jobId: started.pending.job.id } }, alice);
    assert.equal(job.status, 'succeeded');
    assert.deepEqual(job.result, { threadId: thread.id, turnId: turn.id, sequence: 1, answered: true, refusal: null }, 'ENG-767: with whether it was answered');
    const { rows } = await cell.migrate.query('select count(*)::int as n from workspace.ask_pending_turns where thread_id = $1', [thread.id]);
    assert.equal(rows[0].n, 0, 'the waiting row went when the turn was written');
    await assert.rejects(cell.call(readBackgroundJob, { params: { jobId: job.id } }, bob), { code: 'jobs.not_found' });
  });

  test('what an answer says once is kept while its result is: a refusal answered in the background still says what to do when the thread is read', async () => {
    cell.engine.next = () => ({ outcome: 'refusal', reason: 'no_plan', narrowing: 'Name the period you mean, such as last month' });
    try {
      const thread = await newThread(alice);
      await start(alice, thread.id, 'How did we do?');
      const done = await answered(thread.id, 1);
      assert.equal(done.turns[0]!.outcome, 'refusal');
      assert.equal(done.turns[0]!.narrowing, 'Name the period you mean, such as last month', 'kept for the asker to read when they come back');
      const other = await read(thread.id);
      assert.equal(other.turns[0]!.narrowing, 'Name the period you mean, such as last month', 'and again on the next read');
    } finally {
      cell.engine.next = () => 'plan';
    }
  });

  test('one question waits in a thread at a time; another thread is free; the thread list says which are being answered', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let first = true;
    cell.engine.next = async () => {
      if (first) {
        first = false;
        await held;
      }
      return 'plan' as const;
    };
    try {
      const thread = await newThread(alice);
      const other = await newThread(alice);
      const waiting = await start(alice, thread.id, 'Which suppliers are late?');
      await until('it to start', async () => ((await read(thread.id)).pending?.job.status === 'running' ? true : undefined));
      await assert.rejects(start(alice, thread.id, 'And by region?'), { code: 'ask.turn_waiting' });
      const listed = await cell.call(listThreads, { query: {} }, alice);
      assert.equal(listed.threads.find((t) => t.id === thread.id)?.answering, true);
      await start(alice, other.id, 'How many open deals?');
      await answered(other.id, 1);
      release();
      const done = await answered(thread.id, 1);
      assert.equal(done.turns[0]!.id, waiting.pending.id);
    } finally {
      cell.engine.next = () => 'plan';
    }
  });

  test('a question whose job failed shows why and waits: asked again it is answered and charged once; removed, it is gone', async () => {
    cell.engine.next = () => { throw new AppError('unavailable', 'Silo\'s AI is unavailable just now', { code: 'compile.model_unavailable' }); };
    try {
      const thread = await newThread(alice);
      const started = await start(alice, thread.id, 'What changed this week?');
      const failed = await until('the failure', async () => {
        const t = await read(thread.id);
        return t.pending?.job.status === 'failed' ? t : undefined;
      });
      assert.equal(failed.pending!.question, 'What changed this week?', 'still waiting, with its words');
      assert.equal(failed.pending!.job.failureMessage, 'Silo\'s AI is unavailable just now');
      assert.equal(failed.thread.answering, undefined);
      cell.engine.next = () => 'plan';
      const retried = await cell.call(retryPendingAskTurn, { params: { threadId: thread.id } }, alice);
      assert.equal(retried.pending.id, started.pending.id);
      assert.notEqual(retried.pending.job.id, started.pending.job.id, 'a job of its own');
      const done = await answered(thread.id, 1);
      assert.equal(done.turns[0]!.id, started.pending.id);
      assert.equal(done.turns[0]!.tokensCharged, 1);

      cell.engine.next = () => { throw new AppError('unavailable', 'Silo\'s AI is unavailable just now', { code: 'compile.model_unavailable' }); };
      await start(alice, thread.id, 'And last week?');
      await until('the failure', async () => ((await read(thread.id)).pending?.job.status === 'failed' ? true : undefined));
      const discarded = await cell.call(discardPendingAskTurn, { params: { threadId: thread.id } }, alice);
      assert.equal(discarded.thread.id, thread.id);
      const after = await read(thread.id);
      assert.equal(after.pending, null);
      assert.equal(after.turns.length, 1);
    } finally {
      cell.engine.next = () => 'plan';
    }
  });
});

describe('a conversation (D386)', () => {
  test('a message that is not a question over the data is answered in words; the conversation goes with the next; the thread shows what was said, to its owner', async () => {
    const thread = await newThread(alice);
    cell.engine.next = (request) => (request.question === 'hi'
      ? { outcome: 'reply', text: 'Hi! Ask me about your deals:\n\nhow many are open, by region.', tokensCharged: 1, rephraseUncharged: false } : 'plan');
    try {
      const hi = await ask(alice, thread.id, { question: 'hi' });
      assert.deepEqual([hi.turn.outcome, hi.turn.question, hi.turn.reply, hi.turn.tokensCharged, hi.turn.manifestId],
        ['reply', 'hi', 'Hi! Ask me about your deals:\n\nhow many are open, by region.', 1, null]);
      assert.deepEqual(cell.engine.compiles.at(-1)!.request.conversation, [], 'nothing said before it');
      // No answer named it: its owner's list shows its first question, opened for them; it is kept sealed all the same.
      const listed = (await cell.call(listThreads, { query: {} }, alice)).threads.find((t) => t.id === thread.id)!;
      assert.deepEqual([listed.title, listed.opening], ['New thread', 'hi']);
      const next = await ask(alice, thread.id, { question: 'How many open deals?' });
      assert.equal(next.turn.outcome, 'answer');
      // WS1: listed as a workspace by what it holds, counts only.
      const asWorkspace = (await cell.call(listThreads, { query: {} }, alice)).threads.find((t) => t.id === thread.id)!.workspace;
      assert.deepEqual([asWorkspace?.kind, asWorkspace?.answers], ['analysis', 1]);
      assert.deepEqual(cell.engine.compiles.at(-1)!.request.conversation, [
        { by: 'person', text: 'hi' }, { by: 'silo', text: 'Hi! Ask me about your deals:\n\nhow many are open, by region.' },
      ]);
      // Read again later: the person's own words and the reply, opened for them.
      const read = await cell.call(getThread, { params: { threadId: thread.id } }, alice);
      assert.deepEqual(read.turns.map((t) => [t.outcome, t.question, t.reply]), [
        ['reply', 'hi', 'Hi! Ask me about your deals:\n\nhow many are open, by region.'], ['answer', 'How many open deals?', null],
      ]);
      // Kept sealed, never in the clear.
      const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('select reply from workspace.ask_turns where id = $1', [hi.turn.id]));
      assert.ok(!(rows[0].reply as Buffer).toString('latin1').includes('deals'), 'sealed');
      assert.equal((await cell.events('ask_replied')).length > 0, true);
      await assert.rejects(cell.call(getThread, { params: { threadId: thread.id } }, bob), 'never another member\'s');
    } finally {
      cell.engine.next = () => 'plan';
    }
  });
});

describe('proposing an Action (spec 36.4, 42.9)', () => {
  const intent = (over: Record<string, unknown> = {}) => ({
    objectTypeId: uuidv7(), operation: 'create' as const, set: { status: 'paid' }, clear: [], targetsPlanId: null,
    candidates: [{ actionTypeId: uuidv7(), actionTypeVersionId: uuidv7(), apiName: 'settle', displayName: 'Settle', parameters: { new_status: 'paid' } }],
    genericEdit: false, ...over,
  });
  const propose = (threadId: string, question: string) => cell.call(askQuestion, { params: { threadId }, body: { question, tool: 'propose_action' } }, alice, keyed());

  test('a change asked for is a draft, never executed: how it would be made kept as references, the values only in the reply', async () => {
    const thread = await newThread(alice);
    const asked = intent();
    cell.engine.next = () => ({ outcome: 'intent', intent: asked, compileClass: 'standard', tokensCharged: 1, rephraseUncharged: false });
    const runs = cell.engine.runs.length;
    const out = await propose(thread.id, 'Record a paid invoice');
    cell.engine.next = () => 'plan';
    assert.equal(cell.engine.compiles.at(-1)!.request.tool, 'propose_action');
    assert.deepEqual([out.turn.outcome, out.turn.tool, out.turn.tokensCharged], ['proposal', 'propose_action', 1]);
    assert.equal(cell.engine.runs.length, runs, 'nothing runs, nothing is written: a person submits the draft');
    assert.deepEqual(out.turn.proposal, {
      objectTypeId: asked.objectTypeId, operation: 'create', properties: ['status'], genericEdit: false,
      candidates: [{ actionTypeId: asked.candidates[0]!.actionTypeId, actionTypeVersionId: asked.candidates[0]!.actionTypeVersionId, displayName: 'Settle' }],
    });
    assert.deepEqual(out.turn.draft, { candidates: [{ actionTypeId: asked.candidates[0]!.actionTypeId, parameters: { new_status: 'paid' } }], edit: null });

    const kept = (await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.at(-1)!;
    assert.deepEqual(kept.proposal, out.turn.proposal);
    assert.equal(kept.draft, undefined, 'the values are carried once, in the reply');
    const { rows } = await cell.migrate.query('select proposal from workspace.ask_turns where id = $1', [out.turn.id]);
    assert.ok(!JSON.stringify(rows[0].proposal).includes('paid'), 'references, never a value');
    const event = (await cell.events('ask_action_proposed')).at(-1)!;
    assert.deepEqual([event.detail['candidates'], event.detail['generic_edit'], event.detail['operation']], [1, false, 'create']);
    assert.ok(!JSON.stringify(event).includes('paid'));
  });

  test('a change proposed from the thread is kept with the turn: listed with it after leaving, only the proposer\'s own (WS3)', async () => {
    const thread = await newThread(alice);
    cell.engine.next = () => ({ outcome: 'intent', intent: intent(), compileClass: 'standard', tokensCharged: 1, rephraseUncharged: false });
    const out = await propose(thread.id, 'Mark these paid');
    cell.engine.next = () => 'plan';
    const mine = uuidv7();
    const theirs = uuidv7();
    changes.set(mine, alice.membershipId);
    changes.set(theirs, bob.membershipId);
    const kept = await cell.call(keepAskTurnChange, { params: { threadId: thread.id, sequence: out.turn.sequence }, body: { mutationId: mine } }, alice);
    assert.equal(kept.mutationId, mine);
    const again = await cell.call(keepAskTurnChange, { params: { threadId: thread.id, sequence: out.turn.sequence }, body: { mutationId: mine } }, alice);
    assert.equal(again.proposedAt, kept.proposedAt, 'kept once');
    const read = (await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.find((t) => t.sequence === out.turn.sequence)!;
    assert.deepEqual(read.changes, [{ mutationId: mine, proposedAt: kept.proposedAt }]);
    await assert.rejects(cell.call(keepAskTurnChange, { params: { threadId: thread.id, sequence: out.turn.sequence }, body: { mutationId: theirs } }, alice),
      { code: 'ask.change_not_yours' });
    await assert.rejects(cell.call(keepAskTurnChange, { params: { threadId: thread.id, sequence: out.turn.sequence }, body: { mutationId: uuidv7() } }, alice),
      { code: 'actions.mutation_not_found' });
    // Only the thread's owner keeps one, with their own thread.
    changes.set(uuidv7(), bob.membershipId);
    await assert.rejects(cell.call(keepAskTurnChange, { params: { threadId: thread.id, sequence: out.turn.sequence }, body: { mutationId: theirs } }, bob),
      { code: 'ask.thread_not_found' });
  });

  test('where no Action type fits, the draft is the generic governed edit', async () => {
    const thread = await newThread(alice);
    const asked = intent({ candidates: [], genericEdit: true, set: { status: 'disputed' } });
    cell.engine.next = () => ({ outcome: 'intent', intent: asked, compileClass: 'standard', tokensCharged: 1, rephraseUncharged: false });
    const out = await propose(thread.id, 'Add a disputed invoice');
    cell.engine.next = () => 'plan';
    assert.equal(out.turn.proposal!.genericEdit, true);
    assert.deepEqual(out.turn.draft, { candidates: [], edit: { objectTypeId: asked.objectTypeId, operation: 'create', set: { status: 'disputed' }, clear: [] } });
  });
});

describe('explaining and opening (spec 36.4)', () => {
  type ToolBody = { question: string; tool: 'explain_lineage' | 'explain_finding' | 'open_clone' | 'answer'; subject?: ToolSubject };
  const tool = (threadId: string, body: ToolBody) => cell.call(askQuestion, { params: { threadId }, body }, alice, keyed());

  test('explain lineage: a property\'s sources under the asker, no model call, never charged; the subject kept, the graph only in the reply', async () => {
    const thread = await newThread(alice);
    const [property, field, connection] = [uuidv7(), uuidv7(), uuidv7()];
    await inTx(cell.app, { orgId: cell.org }, () => writeLineage(cell.app, { organisationId: cell.org, createdBy: { membershipId: cell.root.membershipId } }, {
      artefact: { kind: 'property', refId: property, version: 'v1' },
      inputs: [{ node: { kind: 'source_field', refId: field, version: 'm1' }, relation: 'maps_to' }, { node: { kind: 'connection', refId: connection, version: 'm1' }, relation: 'read_via' }],
    }));
    const compiles = cell.engine.compiles.length;
    const out = await tool(thread.id, { question: 'Where does this come from?', tool: 'explain_lineage', subject: { kind: 'property', propertyIdentityId: property } });
    assert.equal(cell.engine.compiles.length, compiles, 'no compile, no model call');
    assert.deepEqual([out.turn.outcome, out.turn.tool, out.turn.tokensCharged], ['answer', 'explain_lineage', 0]);
    assert.deepEqual(out.turn.subject, { kind: 'property', propertyIdentityId: property });
    assert.equal(out.turn.explanation?.kind, 'lineage');
    if (out.turn.explanation?.kind === 'lineage') {
      assert.deepEqual(out.turn.explanation.graph.nodes.map((n) => n.kind).sort(), ['connection', 'property', 'source_field']);
    }
    const kept = (await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.at(-1)!;
    assert.deepEqual([kept.subject, kept.explanation], [out.turn.subject, undefined], 'the subject is kept; the explanation is read again when asked');
    await assert.rejects(tool(thread.id, { question: 'And that one?', tool: 'explain_lineage', subject: { kind: 'turn', sequence: 99 } }), { code: 'ask.subject_not_found' });
  });

  test('open a clone: navigation only, where the asker may see the type; a subject goes with its tool, and only with it', async () => {
    const thread = await newThread(alice);
    const [objectTypeId, hidden, objectId] = [uuidv7(), uuidv7(), uuidv7()];
    for (const [id, name] of [[objectTypeId, 'site'], [hidden, 'vault']] as const) {
      await cell.migrate.query('insert into ontology.object_types (id, organisation_id, api_name, created_by_membership_id) values ($1, $2, $3, $4)',
        [id, cell.org, name, cell.root.membershipId]);
    }
    const out = await tool(thread.id, { question: 'Show me it', tool: 'open_clone', subject: { kind: 'object', objectTypeId, objectId } });
    assert.deepEqual(out.turn.explanation, { kind: 'navigation', target: { kind: 'object_view', objectTypeId, objectId } });
    const canvas = await tool(thread.id, { question: 'The whole site', tool: 'open_clone', subject: { kind: 'clone_canvas', objectTypeId } });
    assert.deepEqual(canvas.turn.explanation, { kind: 'navigation', target: { kind: 'clone_canvas', objectTypeId } });

    const marking = await cell.call(createMarking, { body: { name: 'Vault', kind: 'compartment' } }, cell.root);
    await cell.call(applyMarking, { body: { markingId: marking.id, resource: { type: 'object_type', id: hidden } } }, cell.root);
    await assert.rejects(tool(thread.id, { question: 'Open the vault', tool: 'open_clone', subject: { kind: 'clone_canvas', objectTypeId: hidden } }),
      { code: 'ask.subject_not_found' }, 'not visible and not there are one answer');
    await assert.rejects(tool(thread.id, { question: 'Hello', tool: 'answer', subject: { kind: 'clone_canvas', objectTypeId } }), { category: 'validation' });
    await assert.rejects(tool(thread.id, { question: 'Why?', tool: 'explain_finding', subject: { kind: 'clone_canvas', objectTypeId } }), { category: 'validation' });
  });
});

describe('proposing a Cron (spec 36.4, 40)', () => {
  test('the Cron editor pre-filled on the thread\'s latest answer, its schedule as compile wrote it; never saved here', async () => {
    const thread = await newThread(alice);
    const cron = (question: string) => cell.call(askQuestion, { params: { threadId: thread.id }, body: { question, tool: 'propose_cron' } }, alice, keyed());
    await assert.rejects(cron('Every Monday at 9'), { code: 'ask.cron_needs_question' }, 'a Cron re-runs a question');
    const first = await ask(alice, thread.id, { question: 'Which invoices are overdue?' });
    const asWritten = 'every Monday at 9 if any';
    cell.engine.next = () => ({
      outcome: 'schedule', schedule: { schedule: '0 9 * * 1', condition: { kind: 'result', operator: 'returned_rows' }, action: 'notify', asWritten },
      compileClass: 'standard', tokensCharged: 1, rephraseUncharged: false,
    });
    const out = await cron('Check that every Monday at 9 and tell me if any');
    cell.engine.next = () => 'plan';
    assert.deepEqual([out.turn.outcome, out.turn.tool, out.turn.proposal, out.turn.tokensCharged], ['proposal', 'propose_cron', null, 1]);
    assert.deepEqual(out.turn.cron, {
      subject: { fromTurn: first.turn.sequence }, trigger: { schedule: '0 9 * * 1' }, condition: { kind: 'result', operator: 'returned_rows' },
      actions: [{ kind: 'notify', recipients: [] }], asWritten,
    });
    assert.equal(out.turn.manifestId, first.turn.manifestId, 'the plan the Cron would re-run');
    const kept = (await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.at(-1)!;
    assert.deepEqual(kept.cron, out.turn.cron);
    const event = (await cell.events('ask_cron_proposed')).at(-1)!;
    assert.deepEqual([event.detail['schedule'], event.detail['condition'], event.detail['subject']], ['0 9 * * 1', 'returned_rows', 'turn']);
  });
});

describe('running one of the asker\'s pipelines (D393)', () => {
  test('offered to run, never run here: the turn names the pipeline; the asker runs it', async () => {
    const thread = await newThread(alice);
    const pipelineId = uuidv7();
    cell.engine.next = () => ({ outcome: 'pipeline_run', pipeline: { id: pipelineId, name: 'Purchases' }, tokensCharged: 1, rephraseUncharged: false });
    const out = await ask(alice, thread.id, { question: 'Refresh my purchases' });
    cell.engine.next = () => 'plan';
    assert.deepEqual([out.turn.outcome, out.turn.tool, out.turn.proposal, out.turn.pipelineRun, out.turn.tokensCharged],
      ['proposal', 'run_pipeline', null, { pipelineId, name: 'Purchases' }, 1]);
    const kept = (await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.at(-1)!;
    assert.deepEqual(kept.pipelineRun, out.turn.pipelineRun);
    const event = (await cell.events('ask_pipeline_run_proposed')).at(-1)!;
    assert.equal(event.detail['pipeline_id'], pipelineId);
    assert.deepEqual(cell.engine.compiles.at(-1)!.request.pipelines, [], 'the asker\'s pipelines go to compile (none in this cell)');
  });
});

describe('starting a scenario (spec 36.4, 39.4)', () => {
  // The scenario saved end to end, with a real ontology and compile, is in query.test.ts.
  test('a question stating no failure is a finished refusal; saving a scenario is simulation.run', async () => {
    const thread = await newThread(alice);
    const subject = { kind: 'object' as const, objectTypeId: uuidv7(), objectId: uuidv7() };
    const start = (question: string) => cell.call(askQuestion, { params: { threadId: thread.id }, body: { question, tool: 'start_scenario', subject } }, alice, keyed());
    cell.engine.nextFailure = () => ({ outcome: 'refusal', reason: 'no_plan', narrowing: 'say how the objects fail, and for how long' });
    const refused = await start('What about this depot?');
    assert.deepEqual([refused.turn.outcome, refused.turn.tool, refused.turn.scenarioId, refused.turn.narrowing],
      ['refusal', 'start_scenario', null, 'say how the objects fail, and for how long']);
    assert.deepEqual(refused.turn.subject, subject);
    cell.engine.nextFailure = () => ({ outcome: 'failure', failure: { form: 'unavailable', asWritten: 'unavailable' }, tokensCharged: 1 });
    await assert.rejects(start('What if it fails?'), { category: 'forbidden' });
    assert.equal(cell.engine.failures.at(-1)!.objectTypeId, subject.objectTypeId);
  });
});

describe('saving an answer as a view (spec 36.11)', () => {
  test('the asker saves the answer\'s plan; nobody else can by its id', async () => {
    const thread = await newThread(alice);
    const answered = await ask(alice, thread.id, { question: 'Deals closing this month' });
    const view = await cell.call(saveView, { body: { kind: 'result', name: 'Closing this month', manifestId: answered.turn.manifestId! } }, alice, keyed());
    assert.equal(view.manifestId, answered.turn.manifestId);
    assert.equal((await cell.call(openView, { params: { viewId: view.id } }, alice)).view.access, 'owner');
    await assert.rejects(cell.call(saveView, { body: { kind: 'result', name: 'Not mine', manifestId: answered.turn.manifestId! } }, bob, keyed()),
      { code: 'workspace.plan_not_found' });
  });
});

describe('document context (D313)', () => {
  test('the asker\'s own files beside an answer, cited by page, searched as the asker; the turn keeps references, never a passage', async () => {
    const thread = await newThread(alice);
    const answered = await ask(alice, thread.id, { question: 'What is the renewal term of the supply contract?' });
    assert.equal(answered.turn.outcome, 'answer');
    assert.equal(documents.asked.at(-1)!.membershipId, alice.membershipId, 'searched under the asker\'s own access');
    const docs = answered.turn.documentContext!;
    assert.deepEqual([docs.status, docs.results.map((r) => [r.name, r.where])], ['ok', [['supply.docx', ['Document']]]]);
    assert.match(docs.results[0]!.passages[0]!.text, /renewal term is three years/);
    const again = (await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.at(-1)!;
    assert.deepEqual(again.documentContext?.results.map((r) => [r.fileId, r.where, r.passages]), [[documents.fileId, ['Document'], []]], 'read again: the file and page, no passage');
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('select document_context from workspace.ask_turns where id = $1', [answered.turn.id]));
    assert.ok(!JSON.stringify(rows[0].document_context).includes('three years'), 'no passage is stored');
    const event = (await cell.events('ask_document_context_added')).at(-1)!;
    assert.deepEqual(Object.keys(event.detail).sort(), ['results', 'sequence', 'status'], 'counts only');
  });

  test('where no figure answers, the documents still do; nothing found shows nothing; a Files not reached says so', async () => {
    const thread = await newThread(alice);
    cell.engine.next = () => ({ outcome: 'refusal', reason: 'unsupported', narrowing: null });
    const refused = await ask(alice, thread.id, { question: 'Summarise the renewal clause' });
    assert.deepEqual([refused.turn.outcome, refused.turn.documentContext?.results.length], ['refusal', 1]);
    cell.engine.next = () => 'plan';
    assert.equal((await ask(alice, thread.id, { question: 'Revenue by product' })).turn.documentContext, null);
    documents.fail = true;
    try {
      const down = await ask(alice, thread.id, { question: 'Renewal dates by supplier' });
      assert.deepEqual([down.turn.outcome, down.turn.documentContext], ['answer', { status: 'unavailable', results: [] }], 'the answer stands');
    } finally {
      documents.fail = false;
    }
  });
});

describe('outside context (spec 36.7; decision 2026-11-14)', () => {
  test('the web query is the question\'s wording without its literals', () => {
    assert.equal(webQueryOf('Why are orders for ada@acme.example over 5000 late at "Pier 7" since 2026-10-01?'), 'Why are orders for over late at since');
    assert.equal(webQueryOf('ORD-1234 status'), null, 'one word left is no query');
  });

  test('after an answer only: cited results in their own block, the query shown as sent; nothing in the audit but counts', async () => {
    const thread = await newThread(alice);
    const before = web.queries.length;
    const answered = await ask(alice, thread.id, { question: 'Which suppliers ship through Felixstowe for order 88812?' });
    assert.equal(answered.turn.outcome, 'answer');
    assert.equal(answered.turn.outsideContext?.status, 'ok');
    assert.equal(answered.turn.outsideContext?.query, 'Which suppliers ship through Felixstowe for order');
    assert.deepEqual(answered.turn.outsideContext?.results.map((r) => r.url), ['https://news.example/strike']);
    assert.ok(!web.queries.slice(before).some((q) => /\d/.test(q)), 'no literal ever leaves');
    const event = (await cell.events('ask_web_context_added')).at(-1)!;
    assert.deepEqual([event.detail['status'], event.detail['results'], event.detail['query'], event.detail['scope_id']],
      ['ok', 1, 'Which suppliers ship through Felixstowe for order', 'organisation'], 'every web call audited with its scope and query');
    const sent = (await cell.events('web_search_sent')).at(-1)!;
    assert.deepEqual([sent.detail['status'], sent.detail['results'], 'query' in sent.detail], ['ok', 1, false], 'the search leaving the cell, by count');
  });

  test('a failed search says outside context was unavailable; the organisation may turn it off', async () => {
    const thread = await newThread(alice);
    web.fail = true;
    try {
      const failed = await ask(alice, thread.id, { question: 'Which suppliers ship through Felixstowe?' });
      assert.deepEqual([failed.turn.outcome, failed.turn.outsideContext?.status, failed.turn.outsideContext?.results], ['answer', 'unavailable', []]);
    } finally {
      web.fail = false;
    }
    await assert.rejects(cell.call(setAskWebPolicy, { body: { enabled: false } }, alice), { category: 'forbidden' });
    assert.deepEqual(await cell.call(setAskWebPolicy, { body: { enabled: false } }, cell.root), { enabled: false, available: true });
    const before = web.queries.length;
    const off = await ask(alice, thread.id, { question: 'Which suppliers ship through Felixstowe now?' });
    assert.equal(off.turn.outsideContext, null);
    assert.equal(web.queries.length, before, 'no query is sent');
    await cell.call(setAskWebPolicy, { body: { enabled: true } }, cell.root);
  });
});

describe('web context per scope (decision 2026-11-14)', () => {
  test('domain lists: an allowlist keeps only its domains; a blocklist drops its own and their subdomains', () => {
    const results = [{ title: 'a', url: 'https://news.example/x', snippet: '' }, { title: 'b', url: 'https://ads.spam.example/y', snippet: '' },
      { title: 'c', url: 'https://gov.uk/z', snippet: '' }];
    assert.deepEqual(withinDomains(results, { allowedDomains: [], blockedDomains: ['spam.example'] }).map((r) => r.title), ['a', 'c']);
    assert.deepEqual(withinDomains(results, { allowedDomains: ['gov.uk'], blockedDomains: [] }).map((r) => r.title), ['c']);
  });

  test('an admin turns it off for a scope: no query is sent for its members; on again with a blocklist, results are filtered', async () => {
    const scope = await cell.scope('Operations');
    const dana = await cell.join('dana@acme.example', 'Member', scope);
    await assert.rejects(cell.call(setAskWebScopePolicy, { params: { scopeId: scope }, body: { enabled: false } }, alice), { category: 'forbidden' });
    await cell.call(setAskWebScopePolicy, { params: { scopeId: scope }, body: { enabled: false } }, cell.root);
    const thread = await newThread(dana);
    const before = web.queries.length;
    assert.equal((await ask(dana, thread.id, { question: 'Which suppliers ship through Felixstowe today?' })).turn.outsideContext, null);
    assert.equal(web.queries.length, before, 'off in the scope: nothing sent');
    const elsewhere = await ask(alice, (await newThread(alice)).id, { question: 'Which suppliers ship through Felixstowe today?' });
    assert.equal(elsewhere.turn.outsideContext?.status, 'ok', 'a member outside the scope is unaffected');
    await cell.call(setAskWebScopePolicy, { params: { scopeId: scope }, body: { enabled: true, blockedDomains: ['news.example'] } }, cell.root);
    const filtered = await ask(dana, thread.id, { question: 'Which suppliers ship through Felixstowe this week?' });
    assert.deepEqual([filtered.turn.outsideContext?.status, filtered.turn.outsideContext?.results.length], ['ok', 0], 'the one result was on a blocked domain');
    const event = (await cell.events('ask_web_context_added')).at(-1)!;
    assert.equal(event.detail['scope_id'], scope, 'audited with the scope');
    const read = await cell.call(readAskWebPolicy, {}, cell.root);
    assert.deepEqual([read.enabled, read.available], [true, true]);
    const here = read.scopes.find((s) => s.scopeId === scope)!;
    assert.deepEqual([here.enabled, here.allowedDomains, here.blockedDomains, here.markedData, here.coveredMarkings, here.updatedBy],
      [true, [], ['news.example'], false, 0, cell.root.membershipId]);
    assert.deepEqual(await cell.call(readAskWebPolicy, {}, dana), { enabled: true, available: true, scopes: [] }, 'a member reads the switch, not the scopes');
  });
});

describe('AI agents (D236)', () => {
  test('a thread made with an AI agent compiles each question with its brief, uses only its tools, and stops when it is no longer the asker\'s', async () => {
    const agent = await cell.call(createAiAgent, {
      body: { name: 'Pipeline coach', description: 'Questions about the sales pipeline', brief: 'A deal is open until it is won or lost.', tools: ['answer', 'find_objects'] },
    }, alice, keyed());
    assert.deepEqual([agent.access, agent.tools, agent.objectTypeIds], ['owner', ['answer', 'find_objects'], []]);
    await assert.rejects(cell.call(createAiAgent, { body: { name: 'Leaky', brief: 'Escalate to sam@acme.example', tools: ['answer'] } }, alice, keyed()),
      { code: 'workspace.ai_agent_value_pattern' });

    const thread = await newThread(alice, { aiAgentId: agent.id });
    assert.deepEqual([thread.aiAgentId, thread.title], [agent.id, 'Pipeline coach'], 'titled by the agent unless the person names it');
    await assert.rejects(newThread(bob, { aiAgentId: agent.id }), { code: 'ask.ai_agent_not_found' }, 'not shared: not there');

    const first = await ask(alice, thread.id, { question: 'How many open deals?' });
    assert.equal(first.turn.outcome, 'answer');
    const sent = cell.engine.compiles.at(-1)!.request;
    assert.deepEqual(sent.aiAgent, { id: agent.id, name: 'Pipeline coach', brief: 'A deal is open until it is won or lost.', objectTypeIds: [], tools: ['answer', 'find_objects'], actionTypeIds: [] });
    const compiled = (await cell.events('ask_question_compiled')).at(-1)!;
    assert.deepEqual([compiled.detail['ai_agent_id'], compiled.detail['ai_agent_version']], [agent.id, 1], 'which agent, at which version, shaped the plan');
    const compiles = cell.engine.compiles.length;
    await assert.rejects(cell.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Tell me every Monday', tool: 'propose_cron' } }, alice, keyed()),
      { code: 'ask.ai_agent_tool' });
    assert.equal(cell.engine.compiles.length, compiles, 'refused before compile');

    // Shared to ask: bob makes his own thread with it, asked under his own access.
    const share = await cell.call(shareAiAgent, { params: { aiAgentId: agent.id }, body: { grantee: { kind: 'membership', membershipId: bob.membershipId }, access: 'view' } }, alice);
    const his = await newThread(bob, { aiAgentId: agent.id });
    await ask(bob, his.id, { question: 'How many open deals?' });
    assert.equal(cell.engine.compiles.at(-1)!.caller.request.membershipId, bob.membershipId);
    assert.equal((await cell.call(getAiAgent, { params: { aiAgentId: agent.id } }, bob)).brief, agent.brief, 'what shapes an answer is never hidden from the asker');
    await assert.rejects(cell.call(copyAiAgent, { params: { aiAgentId: agent.id }, body: { name: 'Mine' } }, bob, keyed()), { code: 'workspace.ai_agent_copy_not_shared' });
    await cell.call(revokeAiAgentShare, { params: { aiAgentId: agent.id, shareId: share.id } }, alice);
    await assert.rejects(ask(bob, his.id, { question: 'How many open deals?' }), { code: 'ask.ai_agent_unavailable' });

    await cell.call(archiveAiAgent, { params: { aiAgentId: agent.id } }, alice);
    await assert.rejects(ask(alice, thread.id, { question: 'How many open deals?' }), { code: 'ask.ai_agent_archived' });
    assert.equal((await cell.call(getThread, { params: { threadId: thread.id } }, alice)).turns.length, 1, 'its turns are kept');
    assert.ok((await cell.events('ai_agent_shared')).some((e) => e.resource?.id === agent.id && e.subjectMembershipId === bob.membershipId));
  });
});

describe('a thread shared with a named colleague (WS5)', () => {
  test('its owner shares it; the colleague sees its questions, never the owner\'s results; revoked, it is gone for them', async () => {
    const thread = await newThread(alice);
    const answered = await ask(alice, thread.id, { question: 'How many open deals?' });
    assert.equal(answered.turn.outcome, 'answer');
    // Only its owner shares it, and only with someone in the organisation.
    await assert.rejects(cell.call(shareAskThread, { params: { threadId: thread.id }, body: { membershipId: alice.membershipId } }, bob), { code: 'ask.thread_not_found' });
    await assert.rejects(cell.call(shareAskThread, { params: { threadId: thread.id }, body: { membershipId: uuidv7() } }, alice), { code: 'ask.share_unknown_person' });
    const share = await cell.call(shareAskThread, { params: { threadId: thread.id }, body: { membershipId: bob.membershipId } }, alice);
    assert.deepEqual((await cell.call(listAskThreadShares, { params: { threadId: thread.id } }, alice)).shares.map((x) => x.granteeMembershipId), [bob.membershipId]);
    // Still private to its owner's own reads: the colleague reads it as shared.
    await assert.rejects(cell.call(getThread, { params: { threadId: thread.id } }, bob), { code: 'ask.thread_not_found' });
    assert.ok((await cell.call(listSharedAskThreads, {}, bob)).threads.some((t) => t.id === thread.id && t.ownerMembershipId === alice.membershipId));
    const read = await cell.call(readSharedAskThread, { params: { threadId: thread.id } }, bob);
    assert.deepEqual(read.turns.map((t) => [t.question, t.outcome, t.answer]), [['How many open deals?', 'answer', true]]);
    assert.ok(!('resultRef' in (read.turns[0] as object)) && !('reply' in (read.turns[0] as object)), 'no result or reply of the owner\'s');
    // Someone it is not shared with sees nothing.
    const carol = await cell.join('carol@acme.example', 'Member');
    await assert.rejects(cell.call(readSharedAskThread, { params: { threadId: thread.id } }, carol), { code: 'ask.thread_not_shared' });
    await cell.call(revokeAskThreadShare, { params: { shareId: share.id } }, alice);
    await assert.rejects(cell.call(readSharedAskThread, { params: { threadId: thread.id } }, bob), { code: 'ask.thread_not_shared' });
    assert.equal((await cell.call(listSharedAskThreads, {}, bob)).threads.some((t) => t.id === thread.id), false);
    assert.ok((await cell.events('ask_thread_shared')).some((e) => e.resource?.id === thread.id));
  });
});

