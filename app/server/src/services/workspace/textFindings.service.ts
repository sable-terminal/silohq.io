// D400, Silo builds the table itself (contracts/workspace/textFinding.contract.ts): what each of a connection's types'
// text holds that people total or list, found from a sample read by Silo's AI as the caller, and kept as a table.
//
// - Finding: a pipeline over the type that is never saved (previewDocument), reading its text properties (the body
//   first, then the subject, then who it is from), its AI step asking six things of each of forty records: what kind
//   of record it is, who was paid, the amount and currency, the reference and the date. A kind three or more of them
//   are is found. Through the model gateway, so a system whose super admin switched it off is never read.
// - Keeping: a pipeline reading every record's text the same way, keeping the kind, each reference once (a record with
//   none kept, each), made a table (makeTable: a Silo of its own, marked as what it reads, a daily run, an object type).
//   Its owner is whoever keeps it; for one Silo keeps itself, whoever it was found for.
// - Without being asked, only in a commercial cell with Siloes on; elsewhere it waits for a person, saying so.

import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { PipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { TEXT_KINDS, type TextFindingView } from '../../contracts/workspace/textFinding.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { TextFinding } from '../../models/workspace/textFinding.model.ts';
import { textFindingRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { demand, member, recordEvent, type Context, type WorkspaceDeps } from './deps.service.ts';
import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import type { BackgroundJob } from '../../models/platform/backgroundJob.model.ts';
import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import { create, makeTable, previewDocument } from './pipelines.service.ts';

type Kind = (typeof TEXT_KINDS)[number];
type Keyed = Context & Pick<HandlerContext, 'idempotencyKey'>;

/** A kind as its table is called. */
export const KIND_NAMES: Readonly<Record<Kind, string>> = {
  purchase: 'Purchases', invoice: 'Invoices', booking: 'Bookings', payment: 'Payments', refund: 'Refunds', subscription: 'Subscriptions',
};

/** Records whose text a finding reads, and how many of them make a kind found. */
export const SAMPLE = 40;
export const ENOUGH = 3;

/** What is asked of each record: the same for finding and keeping, so what was found is what is kept. */
const FIELDS = [
  {
    as: 'kind', type: 'string' as const,
    find: 'what this text is, as exactly one of: purchase (a shop or seller\'s own receipt or confirmation of something bought), invoice (a bill asking '
      + 'for payment), booking (a reservation, ticket or appointment confirmed), payment (a payment or transfer made or received, or a bank\'s alert '
      + 'of one), refund, subscription (a recurring charge), shipping (a dispatch or delivery notice), other',
  },
  { as: 'paid_to', type: 'string' as const, find: 'the shop, company or person paid, or paying, by its usual name' },
  { as: 'amount', type: 'decimal' as const, find: 'the total amount paid or charged, as a number' },
  { as: 'currency', type: 'string' as const, find: 'the currency of the amount, as its three-letter code (GBP, EUR, USD)' },
  { as: 'reference', type: 'string' as const, find: 'the order, invoice, booking or receipt number, exactly as written' },
];
/** Asked after, as a second step: Silo's AI is asked at most five things at once. */
const WHEN = [{ as: 'paid_on', type: 'date' as const, find: 'the date it was bought, paid or booked' }];
/** What finding needs of the sample: the kind, and whether each names a reference and an amount. */
const FINDING = FIELDS.filter((f) => ['kind', 'amount', 'reference'].includes(f.as));

/** A type's text properties, the body first: at most five, as an AI step reads. */
function textPropertiesOf(type: { properties: { identityId: string; apiName: string; dataType: string; status: string; computedFunctionVersionId: string | null }[] }) {
  const rank = (name: string) => (/(body|text|content|message|description|notes?|snippet|summary)/i.test(name) ? 0
    : /(subject|title)/i.test(name) ? 1 : /(from|sender|merchant|vendor|payee|seller|shop)/i.test(name) ? 2 : 3);
  return type.properties
    .filter((p) => p.dataType === 'string' && p.status !== 'retired' && p.computedFunctionVersionId === null && ![...FIELDS, ...WHEN].some((f) => f.as === p.apiName))
    .sort((a, b) => rank(a.apiName) - rank(b.apiName))
    .slice(0, 5);
}

const viewOf = (f: TextFinding): TextFindingView => ({
  id: f.id, connectionId: f.connectionId, objectTypeId: f.objectTypeId, state: f.state as TextFindingView['state'], sampled: f.sampled,
  kinds: f.kinds as TextFindingView['kinds'], reason: f.reason, keptKind: (f.keptKind ?? null) as TextFindingView['keptKind'],
  pipelineId: f.pipelineId, siloId: f.siloId, createdAt: f.createdAt, decidedAt: f.decidedAt,
});

/** Looks at what each of the connection's types' text holds, as the caller; keeps what it found where it may. */
export async function findTables(deps: WorkspaceDeps, ctx: Keyed, connectionId: string): Promise<{ findings: TextFindingView[] }> {
  const me = member(ctx);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  const types = manifest.objectTypes.filter((t) => t.status !== 'retired' && t.contributingObjects.some((c) => c.connectionId === connectionId));
  const findings: TextFindingView[] = [];
  for (const type of types) {
    const known = await inTransaction(deps.databases.pool('control'), me.request,
      (db) => textFindingRepo.findByObjectTypeId(db, { organisationId: me.organisationId, objectTypeId: type.id }), { readOnly: true });
    // One a type: found, kept or declined stands until a person looks again.
    if (known !== undefined && known.state !== 'failed') { findings.push(viewOf(known)); continue; }
    const text = textPropertiesOf(type);
    let state: 'found' | 'nothing' | 'failed' = 'nothing';
    let reason: string | null = text.length === 0 ? `${type.pluralName} hold no text to read` : null;
    let sampled = 0;
    let kinds: TextFindingView['kinds'] = [];
    if (text.length > 0) {
      const doc: PipelineDocument = {
        schemaVersion: '1',
        inputs: [{ id: 'records', objectTypeId: type.id, propertyIds: text.map((p) => p.identityId), limit: SAMPLE }],
        steps: [{ op: 'extract', from: text.map((p) => p.apiName), fields: FINDING }],
      };
      try {
        const out = await previewDocument(deps, ctx, doc, SAMPLE);
        if (out.failedStep !== null) {
          state = 'failed';
          reason = out.failedStep.message.slice(0, 500);
        } else {
          const at = (name: string) => out.columns.indexOf(name);
          sampled = out.rows.length;
          const counts = new Map<Kind, { count: number; referenced: number; amounts: number }>();
          for (const row of out.rows) {
            const kind = String(row[at('kind')] ?? '').trim().toLowerCase() as Kind;
            if (!TEXT_KINDS.includes(kind)) continue;
            const c = counts.get(kind) ?? { count: 0, referenced: 0, amounts: 0 };
            c.count += 1;
            if (row[at('reference')] !== null && row[at('reference')] !== undefined) c.referenced += 1;
            if (row[at('amount')] !== null && row[at('amount')] !== undefined) c.amounts += 1;
            counts.set(kind, c);
          }
          kinds = [...counts].filter(([, c]) => c.count >= ENOUGH).sort((a, b) => b[1].count - a[1].count)
            .map(([kind, c]) => ({ kind, name: KIND_NAMES[kind], ...c }));
          state = kinds.length > 0 ? 'found' : 'nothing';
          if (kinds.length === 0) reason = `nothing people total or list was in ${ENOUGH} or more of the ${sampled} read`;
        }
      } catch (error) {
        if (!isAppError(error)) throw error;
        state = 'failed';
        // ENG-825: a busy model is said as such, with what to do, never as its bound's code.
        reason = error.category === 'capacity' || error.code === 'model.provider_capacity' || (error.code ?? '').endsWith('_concurrency')
          ? 'Silo\'s AI was busy with other work just now: look again in a minute' : error.message.slice(0, 500);
      }
    }
    let finding = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
      const row = known === undefined
        ? await textFindingRepo.insert(db, {
          id: uuidv7(), organisationId: me.organisationId, connectionId, objectTypeId: type.id, ownerMembershipId: me.membershipId,
          state, sampled, kinds: kinds as never, reason,
        })
        : (await textFindingRepo.update(db, known.id, { ownerMembershipId: me.membershipId, state, sampled, kinds: kinds as never, reason }))!;
      await recordEvent(db, me, ctx.correlationId, {
        event: 'text_tables_found', resource: { type: 'connection', id: connectionId },
        detail: { object_type_id: type.id, state, sampled, kinds: kinds.map((k) => `${k.kind}:${k.count}`).join(',').slice(0, 200) },
      });
      return row;
    });
    // In a commercial cell, what was found is kept without anyone asking (where Siloes are on); else it waits.
    if (finding.state === 'found' && deps.keepsFoundTables === true) {
      for (const k of kinds) {
        try {
          finding = await keepKind(deps, ctx, finding, k.kind, `found.${finding.id}.${k.kind}`);
        } catch (error) {
          if (!isAppError(error)) throw error;
          const why = error.code === 'siloes.disabled' ? 'Siloes are off: keep it once a super admin switches them on' : error.message.slice(0, 500);
          finding = (await inTransaction(deps.databases.pool('control'), me.request, (db) => textFindingRepo.update(db, finding.id, { reason: why })))!;
          break;
        }
      }
    }
    findings.push(viewOf(finding));
  }
  return { findings };
}

/** Keeps one kind found as a table: its pipeline the caller's, written daily, made an object type. */
async function keepKind(deps: WorkspaceDeps, ctx: Keyed, finding: TextFinding, kind: Kind, key: string): Promise<TextFinding> {
  const me = member(ctx);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  const type = manifest.objectTypes.find((t) => t.id === finding.objectTypeId);
  if (type === undefined) throw new AppError('not_found', 'the type it was found in is no longer there', { code: 'workspace.finding_type_gone' });
  const text = textPropertiesOf(type);
  const name = KIND_NAMES[kind];
  const document: PipelineDocument = {
    schemaVersion: '1',
    // D401: each row keeps the record it was read from, so a row opens the email (or note) it came from.
    inputs: [{ id: 'records', objectTypeId: type.id, propertyIds: text.map((p) => p.identityId), limit: 50_000, idColumn: 'read_from' }],
    steps: [
      { op: 'extract', from: text.map((p) => p.apiName), fields: FIELDS },
      { op: 'filter', cel: `kind == "${kind}"` },
      { op: 'extract', from: text.map((p) => p.apiName), fields: WHEN },
      // Each reference once: an order's confirmation and its dispatch email are one purchase; one with none is kept, each.
      { op: 'dedupe', by: ['reference'], keepEmpty: true },
      { op: 'select', columns: ['paid_to', 'amount', 'currency', 'reference', 'paid_on', 'read_from'].map((from) => ({ from })) },
    ],
  };
  const pipeline = await create(deps, ctx, { name: `${name} from ${type.pluralName}`, document });
  const readFrom = { column: 'read_from', objectTypeId: type.id };
  const tableName = (n: string) => n.replace(/[^A-Za-z0-9 _-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 63);
  let made;
  try {
    made = await makeTable(deps, { ...ctx, idempotencyKey: `${key}.table` }, pipeline.id, { name: tableName(name), schedule: '0 6 * * *', retentionDays: 365, readFrom });
  } catch (error) {
    // A Silo of that name already: named for where it came from too.
    if (!isAppError(error) || error.code !== 'siloes.name_taken') throw error;
    made = await makeTable(deps, { ...ctx, idempotencyKey: `${key}.table2` }, pipeline.id, { name: tableName(`${name} from ${type.pluralName}`), schedule: '0 6 * * *', retentionDays: 365, readFrom });
  }
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const kept = (await textFindingRepo.update(db, finding.id, {
      state: 'kept', keptKind: kind, pipelineId: made.pipeline.id, siloId: made.siloId, reason: null, decidedAt: new Date().toISOString(), decidedBy: me.membershipId,
    }))!;
    await recordEvent(db, me, ctx.correlationId, {
      event: 'text_table_kept', resource: { type: 'connection', id: finding.connectionId },
      detail: { finding_id: finding.id, kind, pipeline_id: made.pipeline.id, silo_id: made.siloId, object_type: made.objectType.outcome },
    });
    return kept;
  });
}

export async function listFindings(deps: WorkspaceDeps, ctx: Context, connectionId: string): Promise<{ findings: TextFindingView[] }> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request,
    async (db) => ({ findings: (await textFindingRepo.listForConnection(db, connectionId)).map(viewOf) }), { readOnly: true });
}

async function found(deps: WorkspaceDeps, ctx: Context, findingId: string): Promise<TextFinding> {
  const me = member(ctx);
  const f = await inTransaction(deps.databases.pool('control'), me.request, (db) => textFindingRepo.findById(db, findingId), { readOnly: true });
  if (f === undefined) throw new AppError('not_found', 'no such finding', { code: 'workspace.finding_not_found' });
  return f;
}

/** One finding, as it stands: a retried keep returns it. */
export async function getFinding(deps: WorkspaceDeps, ctx: Context, findingId: string): Promise<TextFindingView> {
  return viewOf(await found(deps, ctx, findingId));
}

export async function keepFinding(deps: WorkspaceDeps, ctx: Keyed, findingId: string, kind: Kind): Promise<TextFindingView> {
  await demand(deps, ctx, { permission: 'pipeline.save' });
  const f = await found(deps, ctx, findingId);
  if (f.state === 'kept') throw new AppError('conflict', 'it is kept already', { code: 'workspace.finding_kept' });
  if (!(f.kinds as TextFindingView['kinds']).some((k) => k.kind === kind)) {
    throw new AppError('validation', `no ${kind} was found in its text`, { code: 'workspace.finding_kind_unknown' });
  }
  return viewOf(await keepKind(deps, ctx, f, kind, `keep.${ctx.idempotencyKey ?? uuidv7()}`));
}

export async function declineFinding(deps: WorkspaceDeps, ctx: Context, findingId: string): Promise<TextFindingView> {
  const me = member(ctx);
  const f = await found(deps, ctx, findingId);
  if (f.state === 'kept') throw new AppError('conflict', 'it is kept: archive its pipeline and wipe its Silo to let it go', { code: 'workspace.finding_kept' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const row = (await textFindingRepo.update(db, f.id, { state: 'declined', decidedAt: new Date().toISOString(), decidedBy: me.membershipId }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'text_table_declined', resource: { type: 'connection', id: f.connectionId }, detail: { finding_id: f.id } });
    return viewOf(row);
  });
}

// ----------------------------------------------------------------------------- background work (4 Dec 2026)
// Finding and keeping are slow (forty texts read by Silo's AI; a pipeline, a table and its first run), so a person asks
// and Silo does them after the request returns, as that person: the page follows the job, and what is found or kept is
// listed as before. One already under way for the same connection or finding is returned, never started twice.

export const TEXT_JOBS = { find: 'text_findings', keep: 'text_finding_keep' } as const;

/** The caller's job of this kind for this record, still to finish, or a new one. */
async function jobFor(deps: WorkspaceDeps, ctx: Context, kind: string, key: string, subject: Record<string, string>): Promise<JobView> {
  const me = member(ctx);
  const job = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    if (await backgroundJobRepo.activeFor(db, [kind], key, subject[key]!)) {
      const { rows } = { rows: await backgroundJobRepo.listForMember(db, me.membershipId, new Date().toISOString(), 50) };
      const active = rows.find((j: BackgroundJob) => j.kind === kind && (j.subject as Record<string, unknown>)[key] === subject[key]);
      if (active !== undefined) return active;
      throw new AppError('conflict', 'someone else is already doing this', { code: 'workspace.job_running' });
    }
    return enqueueJob(db, me.request, { kind, service: 'workspace', subject });
  });
  deps.wake?.();
  return jobView(job);
}

export async function startFinding(deps: WorkspaceDeps, ctx: Context, connectionId: string): Promise<{ job: JobView }> {
  return { job: await jobFor(deps, ctx, TEXT_JOBS.find, 'connectionId', { connectionId }) };
}

export async function startKeeping(deps: WorkspaceDeps, ctx: Context, findingId: string, kind: Kind): Promise<{ job: JobView }> {
  await demand(deps, ctx, { permission: 'pipeline.save' });
  const f = await found(deps, ctx, findingId);
  if (f.state === 'kept') throw new AppError('conflict', 'it is kept already', { code: 'workspace.finding_kept' });
  if (!(f.kinds as TextFindingView['kinds']).some((k) => k.kind === kind)) {
    throw new AppError('validation', `no ${kind} was found in its text`, { code: 'workspace.finding_kind_unknown' });
  }
  return { job: await jobFor(deps, ctx, TEXT_JOBS.keep, 'findingId', { findingId, kind, connectionId: f.connectionId }) };
}

/** Finding and keeping, run by the workspace service's worker as whoever asked. */
export function textFindingJobs(deps: WorkspaceDeps): JobHandler[] {
  const asked = (run: Parameters<JobHandler['run']>[0]): Keyed => ({
    request: run.ctx.request, correlationId: run.ctx.correlationId, idempotencyKey: run.job.id, caller: 'workspace',
  });
  const subject = (run: Parameters<JobHandler['run']>[0]) => run.job.subject as Record<string, string>;
  return [
    {
      kind: TEXT_JOBS.find,
      async run(run) {
        const { connectionId } = subject(run);
        const out = await findTables(deps, asked(run), connectionId!);
        return { connectionId: connectionId!, found: out.findings.filter((f) => f.state === 'found').length };
      },
    },
    {
      kind: TEXT_JOBS.keep,
      async run(run) {
        const { findingId, kind } = subject(run);
        const kept = await keepFinding(deps, asked(run), findingId!, kind as Kind);
        return { findingId: kept.id };
      },
    },
  ];
}
