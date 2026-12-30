// connector-builder, several systems at once (D428; Tommy, 10 Dec 2026). A person types a list of systems; Silo works
// through it in the background and tells them once, when it has done all it can.
//
// For each name:
// 1. find: the catalogue's connectors that match it, and (where the cell searches the web) a search for its API
//    documentation, given to the model, which says each system the name could mean (finder.service.ts);
// 2. a name that means more than one system waits for the person to choose ("just ask the user"); one that means none,
//    and whose site does not answer, tells them to raise a ticket ("if it literally has no context and cant ping the site
//    tell the user to raise a ticket");
// 3. a system in the catalogue becomes a connection of that connector, or is said to be connected already; any other is
//    written from its documentation, as the builder writes any (D364, D368), its documentation on its maker's own site;
// 4. it waits for what only the person can give: its settings, its keys, a sign-in app, a sign-in. One that needs none is
//    tested at once;
// 5. tested as its keys arrive: a connector Silo wrote is probed, reconciled, tested and proposed as the builder does it;
//    a catalogue connector runs its tests. Where the list says so (finish), it is then confirmed (every proposed object
//    accepted, as the person who typed the list) and activated. Whoever may not confirm or activate leaves it for review.
//
// The work is background jobs run as the person who typed the list: the first pass over the whole list, one system found
// and written again (after a choice, documentation given, or a retry), and one system tested. Each tells them only when it
// is the last of the list's work to end, so a list is one notice, not one for each system. Names, addresses and states
// only: never a record, never a secret. Cost is no reason to hold back (Tommy: "we are high ticket"): the first pass works
// on several systems at once.

import { createHash } from 'node:crypto';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import { browseCatalogue, type CatalogueEntry } from '../../contracts/catalogue/catalogue.contract.ts';
import { fetchDocument } from '../../contracts/credential/documentFetch.contract.ts';
import { changeConnectionStatus, createConnection, getConnection, listConnections, type ConnectionView } from '../../contracts/connect-registry/connection.contract.ts';
import { getManifestVersion } from '../../contracts/connect-registry/connector.contract.ts';
import { getConformanceRun, startConformanceRun, type ConformanceRunView } from '../../contracts/conformance/conformance.contract.ts';
import { manifestForConnection, manifestSchema, needsAuthOption } from '../../contracts/connect/manifest.contract.ts';
import { batchOption, type BatchItemView, type BatchOption, type BatchView } from '../../contracts/connector-builder/batch.contract.ts';
import { deriveAndApply } from '../../contracts/ontology/proposal.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { WebResult, WebSearch } from '../../infra/webSearch.infra.ts';
import type { BackgroundJob } from '../../models/platform/backgroundJob.model.ts';
import type { ConnectorBatch } from '../../models/connect/connectorBatch.model.ts';
import type { ConnectorBatchItem, ConnectorBatchItemChanges } from '../../models/connect/connectorBatchItem.model.ts';
import { connectorBatchItemRepo, connectorBatchRepo } from '../../repos/connect/index.repo.ts';
import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';
import { planGates, requireBuilder } from '../billing/planGates.service.ts';
import { recordConnectEvent } from '../connect-registry/connectEvents.service.ts';
import { usedParameters } from '../connect-registry/parameters.service.ts';
import { enqueueJob, type JobHandler, type JobReferences, type JobRun } from '../jobs/jobs.service.ts';
import { derivedKey, type Call } from '../visual-builder/versions.service.ts';
import { BUILDER_JOBS, type ConnectorBuilder } from './builder.service.ts';
import { findSystems } from './finder.service.ts';
import { recognise } from './documentation.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId' | 'idempotencyKey'>;

export interface BatchDeps {
  databases: Databases;
  services: ServiceClient;
  logger: Logger;
  builder: ConnectorBuilder;
  /** Where the cell searches the web (never in the sovereign build): absent, the model and the catalogue alone. */
  webSearch?: WebSearch | undefined;
  /** Looks for the builder's jobs now, after one is recorded. */
  wake?: (() => void) | undefined;
  /** Systems a list's first pass works on at once. */
  width?: number;
  /** How long a catalogue connector's tests are waited for. */
  testWaitMs?: number;
}

/** A list's own work: while any is still to finish, the list is working, and the last to end tells the person. */
const BATCH_JOBS = [BUILDER_JOBS.batch, BUILDER_JOBS.batchItem, BUILDER_JOBS.batchTest];
/** States that wait on the person: a choice, documentation, keys, a confirmation, or a step that failed. */
const ON_YOU = new Set<ConnectorBatchItem['status']>(['choosing', 'documentation', 'waiting', 'review', 'failed']);
/** States Silo is working in. */
const BUSY = new Set<ConnectorBatchItem['status']>(['finding', 'writing', 'testing']);
const WIDTH = 6;
/** Failures whose message is the person's to read (as background work says them: jobs.service failureOf). */
const PLAIN = new Set(['validation', 'forbidden', 'not_found', 'conflict', 'source_unreachable', 'rate_limited', 'unavailable', 'timeout']);

/** A system stopped because Silo's own model could not do its part (ENG-760). */
const MODEL_STOPPED = 'Silo\'s AI model could not be reached just now, so nothing was done for this system. Nothing is wrong with what you gave: try again in a few minutes, or give its API description (OpenAPI, WSDL, OData or GraphQL), which Silo writes into a connector without its AI. If it keeps happening, contact Silo support.';

const notFound = (): AppError => new AppError('not_found', 'no such list of systems', { code: 'batch.not_found' });
const itemNotFound = (): AppError => new AppError('not_found', 'that system is not on the list', { code: 'batch.item_not_found' });

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const slugOf = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'system';

/** A list's names, each once (case aside), in the order typed. */
export function namesOf(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = name.toLowerCase();
    if (name === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function optionsOf(value: unknown): BatchOption[] {
  const parsed = batchOption.array().safeParse(value);
  return parsed.success ? parsed.data : [];
}

function itemView(i: ConnectorBatchItem): BatchItemView {
  return {
    id: i.id, position: i.position, asked: i.asked, status: i.status, systemName: i.systemName, maker: i.maker, website: i.website,
    documentationUrl: i.documentationUrl, options: optionsOf(i.options), reachable: i.reachable, progress: i.progress,
    connectorId: i.connectorId, connectionId: i.connectionId, ticketId: i.ticketId,
    failure: i.failureCode === null ? null : { code: i.failureCode, message: i.failureMessage ?? 'It stopped.' }, updatedAt: i.updatedAt,
  };
}

/** Why a test stopped, in words, from the build's failed stage and its code. */
function testFailure(stage: string, code: string): string {
  if (/auth|unauthori|forbidden|credential|token|sign_in|signin/.test(code)) {
    return 'The system refused the keys or sign-in it was given. Check them on its page, then test it again.';
  }
  switch (stage) {
    case 'probe': return 'Silo could not read anything from it with what it was given. Open it to see why, then test it again.';
    case 'reconcile': return 'Nothing it read could be used. Open it to see what it read.';
    case 'conform': return 'Its tests did not pass. Open it to see which, and what to do.';
    default: return 'Its test stopped before it finished. Open it to see why, then test it again.';
  }
}

/** Runs work on each, a few at once. */
async function eachAtMost<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    for (let i = next++; i < items.length; i = next++) await work(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
}

export function createConnectorBatches(deps: BatchDeps) {
  const control = deps.databases.pool('control');
  const width = deps.width ?? WIDTH;
  const testWaitMs = deps.testWaitMs ?? 10 * 60_000;
  const call = (ctx: Context | Call): Call => ({ request: ctx.request, correlationId: ctx.correlationId });

  const member = (ctx: Context): string => {
    if (ctx.request.membershipId === undefined) throw new AppError('forbidden', 'a list of systems is typed by a member', { code: 'batch.member_required' });
    return ctx.request.membershipId;
  };

  /** The member's own list and its systems; anyone else's is not found. */
  async function mine(ctx: Context, batchId: string): Promise<{ batch: ConnectorBatch; items: ConnectorBatchItem[]; working: boolean }> {
    const membershipId = member(ctx);
    const found = await inTransaction(control, ctx.request, async (db) => {
      const batch = await connectorBatchRepo.findById(db, batchId);
      if (batch === undefined || batch.requestedBy !== membershipId) return undefined;
      return { batch, items: await connectorBatchItemRepo.listForBatch(db, batchId), working: await backgroundJobRepo.activeFor(db, BATCH_JOBS, 'batchId', batchId) };
    }, { readOnly: true });
    if (found === undefined) throw notFound();
    return found;
  }

  /**
   * Changes a system's row unless it was taken off the list meanwhile; a state other than failed clears its failure.
   * Returns the row as it is now, or undefined where it was taken off.
   */
  async function set(ctx: Context | Call, itemId: string, changes: ConnectorBatchItemChanges): Promise<ConnectorBatchItem | undefined> {
    const cleared = changes.status !== undefined && changes.status !== 'failed' ? { failureCode: null, failureMessage: null } : {};
    return inTransaction(control, ctx.request, async (db) => {
      const item = await connectorBatchItemRepo.findById(db, itemId);
      if (item === undefined || item.status === 'removed') return undefined;
      return connectorBatchItemRepo.update(db, itemId, { ...changes, ...cleared });
    });
  }

  const say = (ctx: Context | Call, itemId: string) => async (text: string): Promise<void> => {
    await set(ctx, itemId, { progress: text.replace(/\s+/g, ' ').trim().slice(0, 600) });
  };

  /** A system stopped: why, in words, from its error. */
  async function failed(ctx: Context | Call, itemId: string, error: unknown, fallback: string): Promise<void> {
    if (!isAppError(error)) deps.logger.failure('a system on a list stopped', error, { event: 'batch.item_failed', resourceId: itemId });
    const code = isAppError(error) && /^[a-z][a-z0-9_.]{2,80}$/.test(error.code) ? error.code : 'batch.failed';
    // What the person can act on, in their words; anything from deeper down (a bound, an upstream's own text) is the fallback.
    // Silo's own model failing (its provider refusing or unreachable, a time-out) is nothing the person gave (ENG-760): said so,
    // so they are not sent to change what they typed.
    const plain = code.startsWith('model.') ? MODEL_STOPPED
      : isAppError(error) && PLAIN.has(error.category) && !error.code.startsWith('bound.') ? error.message : fallback;
    await set(ctx, itemId, { status: 'failed', failureCode: code, failureMessage: plain.slice(0, 1_000) });
  }

  /** Records one of the list's jobs, as whoever asked, and wakes the worker. */
  async function queue(ctx: Context | Call, kind: string, subject: JobReferences): Promise<void> {
    await inTransaction(control, ctx.request, (db) => enqueueJob(db, ctx.request, { kind, service: 'connector-builder', subject }));
    deps.wake?.();
  }

  /** Whether a job for this system is still to finish. */
  const busyWith = (ctx: Context, itemId: string) =>
    inTransaction(control, ctx.request, (db) => backgroundJobRepo.activeFor(db, [BUILDER_JOBS.batchItem, BUILDER_JOBS.batchTest], 'itemId', itemId), { readOnly: true });

  // ------------------------------------------------------------------------------------------- finding and writing

  /** The catalogue's connectors usable now whose names hold the name typed. */
  async function catalogueFor(ctx: Context, asked: string): Promise<CatalogueEntry[]> {
    const q = asked.trim().slice(0, 100);
    if (q.length < 2) return [];
    const out = await deps.services.call(browseCatalogue, { query: { q, limit: 20 } }, call(ctx));
    return out.connectors.filter((e) => e.current !== null && e.status === 'active').slice(0, 12);
  }

  /** What a search for the system's API documentation found; nothing where the cell does not search, or the search failed. */
  async function searchFor(ctx: Context, itemId: string, asked: string): Promise<WebResult[]> {
    if (deps.webSearch === undefined) return [];
    await say(ctx, itemId)('Searching the web for its API documentation');
    try {
      return await deps.webSearch.search(`${asked} API documentation`);
    } catch (error) {
      deps.logger.warn('the web search for a system\'s documentation failed; Silo works from what it knows', {
        event: 'batch.search_failed', resourceId: itemId, errorCode: isAppError(error) ? error.code : 'unknown',
      });
      return [];
    }
  }

  /** Whether an address answers: read (a document Silo reads), answered (the site is there), or silent (no answer at all). */
  async function reach(ctx: Context, url: string): Promise<{ outcome: 'read' | 'answered' | 'silent'; status?: number }> {
    try {
      const got = await deps.services.call(fetchDocument, { body: { url, prefer: 'page' } }, call(ctx));
      return got.outcome === 'fetched' ? { outcome: 'read' } : { outcome: 'answered', status: got.status };
    } catch (error) {
      // The site answered and would not give a page (403, 500): it is there.
      if (isAppError(error) && error.code === 'document.unreadable') {
        const status = Number(error.details['status']);
        return { outcome: 'answered', ...(Number.isInteger(status) ? { status } : {}) };
      }
      return { outcome: 'silent' };
    }
  }

  /**
   * 10 Dec 2026 ("flag them and build them last, and ask for users input on whats needed"): what Silo needs from the person
   * to connect a system it found no documentation it can read for, said for why: a site that refuses automated readers,
   * an address with nothing there, or none known at all.
   */
  function documentationAsk(name: string, tried: { url: string; status?: number | undefined } | undefined): string {
    const what = 'its API description file (OpenAPI or Swagger, from its developer portal or its developers), or the address of API documentation Silo can read';
    if (tried === undefined) return `Silo found ${name} but no address for its API documentation. To connect it, Silo needs ${what}.`;
    if (tried.status === 401 || tried.status === 403 || tried.status === 429) {
      return `${name}'s developer site (${hostOf(tried.url)}) does not let Silo read it. To connect it, Silo needs ${what}.`;
    }
    if (tried.status === 404 || tried.status === 410) return `Nothing is at the address Silo found for ${name}'s API documentation (${hostOf(tried.url)}). To connect it, Silo needs ${what}.`;
    return `Silo could not read ${name}'s API documentation at ${hostOf(tried.url)}. To connect it, Silo needs ${what}.`;
  }

  /** Step 1: what the name means; one system goes on at once, several wait for the person, none asks for documentation. */
  async function find(ctx: Context, batch: ConnectorBatch, item: ConnectorBatchItem): Promise<void> {
    const at = await set(ctx, item.id, { status: 'finding', progress: 'Looking for it in the catalogue', options: [], reachable: null });
    if (at === undefined) return;
    const catalogue = await catalogueFor(ctx, item.asked);
    const results = await searchFor(ctx, item.id, item.asked);
    await say(ctx, item.id)('Working out which system it is');
    const options = await findSystems(deps.services, call(ctx), { asked: item.asked, catalogue, results });
    if (options.length === 0) {
      await set(ctx, item.id, {
        status: 'documentation', reachable: false, options: [],
        progress: 'Silo could not find a system by this name, or a site for it that answers.',
      });
      return;
    }
    if (options.length > 1) {
      await set(ctx, item.id, { status: 'choosing', options: options as never, progress: `“${item.asked}” could mean ${options.length} systems: choose one.` });
      return;
    }
    const kept = await set(ctx, item.id, { options: options as never });
    if (kept !== undefined) await settle(ctx, batch, kept, options[0]!);
  }

  /** Step 3: the system chosen or found: a catalogue connector, or documentation to write one from. */
  async function settle(ctx: Context, batch: ConnectorBatch, item: ConnectorBatchItem, option: BatchOption): Promise<void> {
    const at = await set(ctx, item.id, {
      systemName: option.system, maker: option.maker, website: option.website, documentationUrl: option.documentation,
      progress: `Found ${option.system}${option.maker !== null && option.maker !== option.system ? `, by ${option.maker}` : ''}`,
    });
    if (at === undefined) return;
    if (option.connectorId !== null) {
      await fromCatalogue(ctx, batch, at, option.connectorId);
      return;
    }
    let tried: { url: string; status?: number | undefined } | undefined;
    if (option.documentation !== null) {
      await say(ctx, item.id)(`Checking its documentation answers: ${option.documentation}`);
      const reached = await reach(ctx, option.documentation);
      if (reached.outcome === 'read') {
        await write(ctx, batch, at, option.documentation);
        return;
      }
      if (reached.outcome === 'answered') tried = { url: option.documentation, status: reached.status };
    }
    // Documentation off the maker's own site: offered to the person to read if it is theirs; never read by Silo alone.
    if (option.suggested != null) {
      await set(ctx, item.id, {
        status: 'documentation', reachable: true, documentationUrl: null,
        progress: `Silo found documentation at ${hostOf(option.suggested)}, which is not on ${option.maker ?? option.system}'s own site${option.website !== null ? ` (${hostOf(option.website)})` : ''}. If it is theirs, read it.`,
      });
      return;
    }
    await noDocumentation(ctx, at, tried);
  }

  /** No documentation Silo can read: flagged, with what it needs from the person; whether its site answers says whether to raise a ticket. */
  async function noDocumentation(ctx: Context, item: ConnectorBatchItem, tried?: { url: string; status?: number | undefined }): Promise<void> {
    const reachable = tried !== undefined || (item.website !== null && (await reach(ctx, item.website)).outcome !== 'silent');
    const name = item.systemName ?? item.asked;
    await set(ctx, item.id, {
      status: 'documentation', reachable, documentationUrl: null,
      progress: reachable ? documentationAsk(name, tried) : `Silo found nothing it can read about ${name}, and its site does not answer.`,
    });
  }

  /** A catalogue connector: a connection of it, or the one the organisation has already. */
  async function fromCatalogue(ctx: Context, batch: ConnectorBatch, item: ConnectorBatchItem, connectorId: string): Promise<void> {
    const name = item.systemName ?? item.asked;
    const existing = (await deps.services.call(listConnections, { query: { limit: 500 } }, call(ctx))).connections
      .find((c) => c.connectorId === connectorId && c.status !== 'revoked');
    if (existing !== undefined) {
      await set(ctx, item.id, {
        status: existing.status === 'active' ? 'connected' : 'waiting', connectorId, connectionId: existing.id,
        progress: existing.status === 'active' ? `Already connected, as ${existing.name}.` : `Already being connected, as ${existing.name}.`,
      });
      return;
    }
    await say(ctx, item.id)(`From the catalogue: creating the connection`);
    const created = await deps.services.call(createConnection, { body: { connectorId, name, owningScopeId: batch.owningScopeId } },
      { ...call(ctx), idempotencyKey: derivedKey(item.id, `connection.${connectorId}`) });
    const at = await set(ctx, item.id, { status: 'waiting', connectorId, connectionId: created.id, progress: 'From the catalogue: waiting for what only you can give.' });
    if (at !== undefined) await testIfReady(ctx, at, created);
  }

  /** Step 3, from documentation: the builder writes its connector and sandbox connection, saying each step. */
  async function write(ctx: Context, batch: ConnectorBatch, item: ConnectorBatchItem, url: string): Promise<void> {
    const name = item.systemName ?? item.asked;
    const at = await set(ctx, item.id, { status: 'writing', documentationUrl: url, progress: `Reading ${url}` });
    if (at === undefined) return;
    // Keyed on the system and the documentation, so a lost run writing it again makes the same connector once.
    const key = derivedKey(item.id, `write.${createHash('sha256').update(url).digest('hex').slice(0, 24)}`);
    const built = await deps.builder.draftNow({ ...ctx, idempotencyKey: key }, {
      name, slug: `${slugOf(name)}-${item.id.slice(-6)}`, ...(item.maker === null ? {} : { provider: item.maker }),
      documentation: { kind: 'url', url }, sandbox: { name, owningScopeId: batch.owningScopeId },
    }, say(ctx, item.id));
    const written = await set(ctx, item.id, {
      status: 'waiting', connectorId: built.connectorId, connectionId: built.connectionId, progress: 'Written: waiting for what only you can give.',
    });
    if (written !== undefined) await testIfReady(ctx, written, await deps.services.call(getConnection, { params: { connectionId: built.connectionId } }, call(ctx)));
  }

  /** Step 4: a system that needs nothing from the person (no sign-in, no setting missing) is tested at once. */
  async function testIfReady(ctx: Context, item: ConnectorBatchItem, connection: ConnectionView): Promise<void> {
    const version = await deps.services.call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, call(ctx));
    const written = manifestSchema.parse(version.document);
    // D430: a system offering several ways to sign in waits for the person to choose one.
    if (needsAuthOption(written, connection.authOption)) return;
    const manifest = manifestForConnection(written, connection);
    const used = usedParameters(manifest as never);
    const missing = manifest.params.filter((p) => p.required && used.has(p.name) && (connection.parameters[p.name] ?? '').trim() === '');
    if (manifest.auth.strategy !== 'none' || missing.length > 0 || manifest.transport.viaAgent) return;
    await set(ctx, item.id, { status: 'testing', progress: 'It needs nothing from you: testing it now' });
    await queue(ctx, BUILDER_JOBS.batchTest, { batchId: item.batchId, itemId: item.id, connectionId: connection.id });
  }

  /** Steps 1 to 4 for one system, its failure kept on it: one system never stops the rest. */
  async function advance(ctx: Context, batch: ConnectorBatch, item: ConnectorBatchItem, from: { option?: number; documentation?: boolean }): Promise<void> {
    try {
      if (from.option !== undefined) {
        const option = optionsOf(item.options)[from.option];
        if (option === undefined) throw new AppError('validation', 'that choice is no longer offered', { code: 'batch.option_unknown' });
        await settle(ctx, batch, item, option);
      } else if (from.documentation === true && item.documentationUrl !== null) {
        await write(ctx, batch, item, item.documentationUrl);
      } else {
        await find(ctx, batch, item);
      }
    } catch (error) {
      await failed(ctx, item.id, error, 'Silo could not connect it. Try again, or give the address of its API documentation.');
    }
  }

  // ------------------------------------------------------------------------------------------- testing and finishing

  async function waitForRun(ctx: Context, runId: string, signal: AbortSignal): Promise<ConformanceRunView> {
    const until = Date.now() + testWaitMs;
    for (;;) {
      const run = await deps.services.call(getConformanceRun, { params: { runId } }, call(ctx));
      if (run.status !== 'running') return run;
      if (Date.now() > until || signal.aborted) throw new AppError('timeout', 'its tests did not finish in time', { code: 'batch.test_timeout' });
      await sleep(1_000, signal).catch(() => undefined);
    }
  }

  /** Step 5: tested; where the list says so, confirmed and activated. */
  async function test(ctx: Context, batch: ConnectorBatch, item: ConnectorBatchItem, signal: AbortSignal): Promise<void> {
    const connectionId = item.connectionId!;
    if (await set(ctx, item.id, { status: 'testing', progress: 'Reading a little of each object, and testing it' }) === undefined) return;
    try {
      if (await deps.builder.written(ctx, connectionId)) {
        const built = await deps.builder.testNow(ctx, connectionId, signal);
        const stopped = built.stages.at(-1);
        if (built.status === 'failed' || built.stage !== 'propose_mapping') {
          const code = String((stopped?.errors as { code?: unknown } | null)?.code ?? 'build.test_failed');
          await set(ctx, item.id, { status: 'failed', failureCode: /^[a-z][a-z0-9_.]{2,80}$/.test(code) ? code : 'build.test_failed', failureMessage: testFailure(built.stage, code) });
          return;
        }
        if (!batch.finish) {
          await set(ctx, item.id, { status: 'review', progress: 'Tested: check what it read, and confirm it.' });
          return;
        }
        await say(ctx, item.id)('Tested: confirming what it read');
        const confirmed = await deps.builder.confirm(ctx, connectionId, built.proposals.map((p) => ({ object: p.object, accept: true })));
        if (confirmed.connectionStatus !== 'verified') {
          await set(ctx, item.id, { status: 'review', progress: 'Tested. Someone who may verify connectors confirms it.' });
          return;
        }
      } else {
        let connection = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
        if (connection.status === 'draft') {
          connection = await deps.services.call(changeConnectionStatus, { params: { connectionId }, body: { move: 'probe', version: connection.version } }, call(ctx));
        }
        const started = await deps.services.call(startConformanceRun, { body: { connectionId, trigger: 'build' } },
          { ...call(ctx), idempotencyKey: derivedKey(ctx.idempotencyKey!, 'conform') });
        const run = await waitForRun(ctx, started.id, signal);
        if (!run.gate.verified) {
          await set(ctx, item.id, { status: 'failed', failureCode: 'batch.tests_failed', failureMessage: testFailure('conform', run.gate.failedClasses.join(',')) });
          return;
        }
        if (!batch.finish) {
          await set(ctx, item.id, { status: 'review', progress: 'Its tests passed: confirm it.' });
          return;
        }
        connection = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
        try {
          connection = await deps.services.call(changeConnectionStatus, { params: { connectionId }, body: { move: 'confirm', version: connection.version } }, call(ctx));
        } catch (error) {
          if (!isAppError(error)) throw error;
          await set(ctx, item.id, { status: 'review', progress: 'Its tests passed. Someone who may verify connectors confirms it.' });
          return;
        }
        // What it reads becomes object types, as a confirmed build's does (D379); a failure is said, never fatal.
        await deps.services.call(deriveAndApply, { body: { connectionId } }, call(ctx)).catch((error: unknown) => {
          deps.logger.warn('object types were not made automatically', { event: 'batch.types_failed', resourceId: connectionId, errorCode: isAppError(error) ? error.code : 'unknown' });
        });
      }
      const connection = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
      if (connection.status === 'verified') {
        try {
          await deps.services.call(changeConnectionStatus, { params: { connectionId }, body: { move: 'activate', version: connection.version } }, call(ctx));
        } catch (error) {
          if (!isAppError(error)) throw error;
          await set(ctx, item.id, { status: 'review', progress: 'Confirmed. Someone who may activate connections activates it.' });
          return;
        }
      }
      await set(ctx, item.id, { status: 'connected', progress: 'Connected: people can query it, and Ask can answer from it.' });
    } catch (error) {
      if (signal.aborted) throw error;
      await failed(ctx, item.id, error, 'Its test stopped before it finished. Open it to see why, then test it again.');
    }
  }

  /** A view of the list, each connection made active elsewhere (on its own page) said as connected. */
  async function read(ctx: Context, batchId: string): Promise<BatchView> {
    const found = await mine(ctx, batchId);
    const items = await Promise.all(found.items.map(async (i) => {
      if (i.connectionId === null || !['waiting', 'review', 'failed'].includes(i.status)) return i;
      try {
        const connection = await deps.services.call(getConnection, { params: { connectionId: i.connectionId } }, call(ctx));
        if (connection.status !== 'active') return i;
        return (await set(ctx, i.id, { status: 'connected', progress: 'Connected: people can query it, and Ask can answer from it.' })) ?? i;
      } catch {
        return i;
      }
    }));
    return {
      id: found.batch.id, owningScopeId: found.batch.owningScopeId, finish: found.batch.finish, createdAt: found.batch.createdAt,
      working: found.working || items.some((i) => BUSY.has(i.status)), items: items.map(itemView),
    };
  }

  /** The job's subject, as its kind names it. */
  const subjectOf = (job: BackgroundJob) => job.subject as Record<string, unknown>;

  /** Each of the list's jobs tells the person only when it is the last of the list's work to end (one notice a list). */
  async function lastToEnd(job: BackgroundJob): Promise<boolean> {
    const batchId = String(subjectOf(job)['batchId']);
    return !await inTransaction(control, { organisationId: job.organisationId }, (db) => backgroundJobRepo.activeFor(db, BATCH_JOBS, 'batchId', batchId), { readOnly: true });
  }

  /** ENG-767: how the list stands as a job ends: connected, and waiting on the person (each says what it needs). */
  async function standing(ctx: Call, batchId: string): Promise<{ connected: number; needs_you: number }> {
    const items = await inTransaction(control, ctx.request, (db) => connectorBatchItemRepo.listForBatch(db, batchId), { readOnly: true });
    return { connected: items.filter((i) => i.status === 'connected').length, needs_you: items.filter((i) => ON_YOU.has(i.status)).length };
  }

  /** A job that stopped without finishing leaves its systems saying so, never working for ever. */
  async function stoppedFor(ctx: Call, itemIds: readonly string[] | 'busy', batchId: string, end: string): Promise<void> {
    const items = await inTransaction(control, ctx.request, (db) => connectorBatchItemRepo.listForBatch(db, batchId), { readOnly: true });
    for (const i of items) {
      if (!BUSY.has(i.status) || (itemIds !== 'busy' && !itemIds.includes(i.id))) continue;
      await set(ctx, i.id, {
        status: 'failed', failureCode: end === 'cancelled' ? 'batch.cancelled' : 'batch.stopped',
        failureMessage: end === 'cancelled' ? 'Cancelled before it finished. Try it again.' : 'Silo stopped before it finished this one. Try it again.',
      });
    }
  }

  const asContext = (run: JobRun): Context => ({ request: run.ctx.request, correlationId: run.ctx.correlationId, idempotencyKey: run.job.id });

  async function batchOf(ctx: Context, batchId: string): Promise<ConnectorBatch> {
    const batch = await inTransaction(control, ctx.request, (db) => connectorBatchRepo.findById(db, batchId), { readOnly: true });
    if (batch === undefined) throw notFound();
    return batch;
  }

  async function itemOf(ctx: Context, itemId: string): Promise<ConnectorBatchItem | undefined> {
    return inTransaction(control, ctx.request, (db) => connectorBatchItemRepo.findById(db, itemId), { readOnly: true });
  }

  return {
    async start(ctx: Context, body: { names: string[]; owningScopeId: string; finish: boolean }): Promise<BatchView> {
      const membershipId = member(ctx);
      // Enterprise only (D76), as any connector Silo's AI writes: refused before anything is asked of a model.
      requireBuilder(await inTransaction(control, ctx.request, (db) => planGates(db, ctx.request.organisationId!), { readOnly: true }), 'ai');
      const decision = await deps.services.call(authorise, {
        body: { permission: 'connection.create', scopeId: body.owningScopeId },
      }, call(ctx));
      if (decision.decision !== 'allow') {
        throw new AppError('forbidden', 'you may not connect systems for that team', { code: 'batch.not_permitted', details: { permission: 'connection.create' } });
      }
      const names = namesOf(body.names);
      if (names.length === 0) throw new AppError('validation', 'type at least one system', { code: 'batch.empty' });
      const batchId = uuidv7();
      await inTransaction(control, ctx.request, async (db) => {
        await connectorBatchRepo.insert(db, { id: batchId, organisationId: ctx.request.organisationId!, owningScopeId: body.owningScopeId, finish: body.finish, requestedBy: membershipId });
        for (const [position, asked] of names.entries()) {
          await connectorBatchItemRepo.insert(db, {
            id: uuidv7(), organisationId: ctx.request.organisationId!, batchId, position, asked, status: 'finding', progress: 'Waiting to start',
          });
        }
        await enqueueJob(db, ctx.request, { kind: BUILDER_JOBS.batch, service: 'connector-builder', subject: { batchId } });
        await recordConnectEvent(db, {
          organisationId: ctx.request.organisationId!, correlationId: ctx.correlationId, event: 'connector_batch_started', membershipId,
          resourceType: 'connector_batch', resourceId: batchId, detail: { systems: names.length, web_search: deps.webSearch !== undefined, finish: body.finish },
        });
      });
      deps.wake?.();
      return read(ctx, batchId);
    },

    read,

    async list(ctx: Context, limit: number) {
      const membershipId = member(ctx);
      return inTransaction(control, ctx.request, async (db) => {
        const batches = await connectorBatchRepo.listForMember(db, membershipId, limit);
        return {
          batches: await Promise.all(batches.map(async (b) => {
            const items = (await connectorBatchItemRepo.listForBatch(db, b.id)).filter((i) => i.status !== 'removed');
            return {
              id: b.id, createdAt: b.createdAt,
              working: items.some((i) => BUSY.has(i.status)) || await backgroundJobRepo.activeFor(db, BATCH_JOBS, 'batchId', b.id),
              total: items.length, connected: items.filter((i) => i.status === 'connected').length,
              waitingOnYou: items.filter((i) => ON_YOU.has(i.status)).length,
            };
          })),
        };
      }, { readOnly: true });
    },

    async change(ctx: Context, batchId: string, itemId: string, change:
      | { change: 'choose'; option: number } | { change: 'documentation'; url: string } | { change: 'description'; text: string } | { change: 'test' } | { change: 'retry' }
      | { change: 'ticket'; ticketId: string } | { change: 'remove' }): Promise<BatchView> {
      const { batch, items } = await mine(ctx, batchId);
      const item = items.find((i) => i.id === itemId);
      if (item === undefined || item.status === 'removed') throw itemNotFound();
      const refuse = (message: string, code: string) => new AppError('conflict', message, { code, details: { status: item.status } });
      const notBusy = async () => {
        if (BUSY.has(item.status) && await busyWith(ctx, itemId)) throw refuse('Silo is still working on it', 'batch.item_busy');
      };
      switch (change.change) {
        case 'choose': {
          if (item.status !== 'choosing') throw refuse('it is not waiting for a choice', 'batch.not_choosing');
          const option = optionsOf(item.options)[change.option];
          if (option === undefined) throw new AppError('validation', 'that choice is not offered', { code: 'batch.option_unknown' });
          await set(ctx, itemId, { status: 'finding', progress: `You chose ${option.system}` });
          await queue(ctx, BUILDER_JOBS.batchItem, { batchId, itemId, option: change.option });
          break;
        }
        case 'documentation': {
          if (item.connectionId !== null) throw refuse('its connector is written already: change it on its page', 'batch.already_written');
          await notBusy();
          await set(ctx, itemId, { status: 'writing', documentationUrl: change.url, progress: 'Reading the documentation you gave' });
          await queue(ctx, BUILDER_JOBS.batchItem, { batchId, itemId, documentation: true });
          break;
        }
        case 'description': {
          if (item.connectionId !== null) throw refuse('its connector is written already: change it on its page', 'batch.already_written');
          await notBusy();
          const { documentation } = recognise(change.text, '', 'https://description.invalid/');
          if (documentation.kind !== 'openapi' && documentation.kind !== 'wsdl') {
            throw new AppError('validation', 'that is not an API description Silo can read: give an OpenAPI or Swagger file (JSON or YAML), or a WSDL', {
              code: 'batch.description_kind', details: { field: 'text' },
            });
          }
          // Compiled without a model, in a moment: written now, as the person waits.
          const name = item.systemName ?? item.asked;
          await set(ctx, itemId, { status: 'writing', documentationUrl: null, progress: 'Reading the API description you gave' });
          try {
            const built = await deps.builder.draftNow({ ...ctx, idempotencyKey: derivedKey(itemId, `description.${createHash('sha256').update(change.text).digest('hex').slice(0, 24)}`) }, {
              name, slug: `${slugOf(name)}-${itemId.slice(-6)}`, ...(item.maker === null ? {} : { provider: item.maker }), documentation,
              sandbox: { name, owningScopeId: batch.owningScopeId },
            }, say(ctx, itemId));
            const written = await set(ctx, itemId, {
              status: 'waiting', connectorId: built.connectorId, connectionId: built.connectionId,
              progress: 'Written from the API description you gave: waiting for what only you can give.',
            });
            if (written !== undefined) await testIfReady(ctx, written, await deps.services.call(getConnection, { params: { connectionId: built.connectionId } }, call(ctx)));
          } catch (error) {
            await failed(ctx, itemId, error, 'Silo could not write a connector from that file. Check it is the system\'s API description, then give it again.');
          }
          break;
        }
        case 'test': {
          if (item.connectionId === null) throw refuse('it has no connection to test yet', 'batch.no_connection');
          if (!['waiting', 'failed', 'review'].includes(item.status)) throw refuse('it is not waiting to be tested', 'batch.not_waiting');
          await set(ctx, itemId, { status: 'testing', progress: 'Waiting to be tested' });
          await queue(ctx, BUILDER_JOBS.batchTest, { batchId, itemId, connectionId: item.connectionId });
          break;
        }
        case 'retry': {
          if (item.status !== 'failed') throw refuse('only a step that failed is tried again', 'batch.not_failed');
          await notBusy();
          if (item.connectionId !== null) {
            await set(ctx, itemId, { status: 'testing', progress: 'Waiting to be tested again' });
            await queue(ctx, BUILDER_JOBS.batchTest, { batchId, itemId, connectionId: item.connectionId });
          } else {
            await set(ctx, itemId, { status: item.documentationUrl === null ? 'finding' : 'writing', progress: 'Trying again' });
            await queue(ctx, BUILDER_JOBS.batchItem, { batchId, itemId, documentation: item.documentationUrl !== null });
          }
          break;
        }
        case 'ticket':
          await set(ctx, itemId, { ticketId: change.ticketId });
          break;
        case 'remove':
          await inTransaction(control, ctx.request, (db) => connectorBatchItemRepo.update(db, itemId, { status: 'removed', progress: 'Taken off the list', failureCode: null, failureMessage: null }));
          break;
      }
      return read(ctx, batchId);
    },

    /** Tests the named systems that are waiting with a connection; the rest are left as they are. */
    async testMany(ctx: Context, batchId: string, itemIds: readonly string[]): Promise<BatchView> {
      const { items } = await mine(ctx, batchId);
      for (const item of items) {
        if (!itemIds.includes(item.id) || item.connectionId === null || item.status !== 'waiting') continue;
        await set(ctx, item.id, { status: 'testing', progress: 'Waiting to be tested' });
        await queue(ctx, BUILDER_JOBS.batchTest, { batchId, itemId: item.id, connectionId: item.connectionId });
      }
      return read(ctx, batchId);
    },

    /** The list's jobs, run by connector-builder's worker as the person who typed it. */
    jobs(): JobHandler[] {
      return [
        {
          kind: BUILDER_JOBS.batch,
          notify: lastToEnd,
          async run(run) {
            const ctx = asContext(run);
            const batchId = String(subjectOf(run.job)['batchId']);
            const batch = await batchOf(ctx, batchId);
            const items = await inTransaction(control, ctx.request, (db) => connectorBatchItemRepo.listForBatch(db, batchId), { readOnly: true });
            await run.stage('finding');
            // Those not yet found, and those a lost run left being written (written again under the same keys).
            await eachAtMost(items.filter((i) => i.status === 'finding' || i.status === 'writing'), width, async (item) => {
              if (run.signal.aborted) return;
              await advance(ctx, batch, item, item.status === 'writing' && item.documentationUrl !== null ? { documentation: true } : {});
            });
            return { batchId, ...await standing(ctx, batchId) };
          },
          async ended(job, end, ctx) {
            await stoppedFor(ctx, 'busy', String(subjectOf(job)['batchId']), end);
          },
        },
        {
          kind: BUILDER_JOBS.batchItem,
          notify: lastToEnd,
          async run(run) {
            const ctx = asContext(run);
            const subject = subjectOf(run.job);
            const batch = await batchOf(ctx, String(subject['batchId']));
            const item = await itemOf(ctx, String(subject['itemId']));
            if (item === undefined || item.status === 'removed') return { batchId: batch.id, ...await standing(ctx, batch.id) };
            await run.stage('finding');
            await advance(ctx, batch, item, {
              ...(typeof subject['option'] === 'number' ? { option: subject['option'] } : {}), documentation: subject['documentation'] === true,
            });
            return { batchId: batch.id, itemId: item.id, ...await standing(ctx, batch.id) };
          },
          async ended(job, end, ctx) {
            const subject = subjectOf(job);
            await stoppedFor(ctx, [String(subject['itemId'])], String(subject['batchId']), end);
          },
        },
        {
          kind: BUILDER_JOBS.batchTest,
          notify: lastToEnd,
          async run(run) {
            const ctx = asContext(run);
            const subject = subjectOf(run.job);
            const batch = await batchOf(ctx, String(subject['batchId']));
            const item = await itemOf(ctx, String(subject['itemId']));
            if (item === undefined || item.status === 'removed' || item.connectionId === null) return { batchId: batch.id, ...await standing(ctx, batch.id) };
            await run.stage('testing');
            await test(ctx, batch, item, run.signal);
            return { batchId: batch.id, itemId: item.id, connectionId: item.connectionId, ...await standing(ctx, batch.id) };
          },
          async ended(job, end, ctx) {
            const subject = subjectOf(job);
            await stoppedFor(ctx, [String(subject['itemId'])], String(subject['batchId']), end);
          },
        },
      ];
    },
  };
}

export type ConnectorBatches = ReturnType<typeof createConnectorBatches>;
