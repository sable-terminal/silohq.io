// connector-builder (catalogue; spec 16.3): the AI route, stage by stage, each stage a row in
// connect.probe_runs against the sandbox connection (structure and counts only).
//
// draft (parse): OpenAPI compiled without a model, or pasted documentation through the
// model gateway; the build draft compiled to a manifest and checked as the registry will;
// then a private connector, its first draft version, the generation charge when a model
// drafted it (metering, keyed: a retry charges once), and the sandbox connection in draft.
// The parse stage keeps the draft (structure) and, for pasted documentation, the
// documentation itself (written for the schema, never a record), for the model's second
// round.
//
// probe, in the background, each step re-reading nothing it need not:
// 1. probe: every object read whole as a raw capture, through schema-inference;
// 2. reconcile: documented against observed (reconcile.service.ts); objects the source did
//    not know at their path get one more model round when the model drafted them; every
//    object of the reconciled version is read, and one that does not read is left out
//    and named. Partial success is success; nothing that cannot execute is emitted;
// 3. conform: the conformance suite on that version; a failing pushdown is removed, the
//    version saved again and the suite rerun on it;
// 4. propose_mapping: object types, identifiers, properties and links, with confidence.
// confirm: the person's decisions recorded (mapping_confirmed names them), then the
// connection confirmed by the registry if they hold connector.verify (verify stage), private
// tier, writes off. A failed stage stops the build there; the draft opens in the visual
// builder.
//
// Who may: the sandbox's owner, or connection.manage where it is owned.

import { fetchDocument } from '../../contracts/credential/documentFetch.contract.ts';
import { isDescription, readPage, recognise, sectionOf, segmentsOf, WELL_KNOWN, type ReadPage, type Segment } from './documentation.service.ts';
import { asPages, contentsText, mapText, pointedAt, scanDocumentation, type DocumentationMap } from './scan.service.ts';
import { planGates, requireBuilder } from '../billing/planGates.service.ts';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { changeConnectionStatus, getConnection, setConnectionSecrets, type ConnectionView } from '../../contracts/connect-registry/connection.contract.ts';
import { getOAuthReadiness, registerOAuthClient } from '../../contracts/oauth/oauth.contract.ts';
import { openRecordValues, sealRecordValues } from '../../contracts/credential/recordValue.contract.ts';
import { createConnector, getManifestVersion } from '../../contracts/connect-registry/connector.contract.ts';
import { applyTestedConnectionVersion } from '../../contracts/connect-registry/draft.contract.ts';
import { findTextTables } from '../../contracts/workspace/textFinding.contract.ts';
import { deriveAndApply } from '../../contracts/ontology/proposal.contract.ts';
import { getConformanceRun, listConformanceRuns, startConformanceRun, type ConformanceRunView, type ConformanceTest } from '../../contracts/conformance/conformance.contract.ts';
import { chainPlaceholders, chosenAuthOption, connectGuide, manifestForConnection, needsAuthOption, MANIFEST_SCHEMA_VERSION, manifestSchema, scopesToMake, type ConnectGuide, type Manifest, type Provision, type RestSource } from '../../contracts/connect/manifest.contract.ts';
import {
  mappingProposal, type BuildStage, type BuildView, type Documentation, type MappingProposal,
} from '../../contracts/connector-builder/build.contract.ts';
import { charge } from '../../contracts/metering/charge.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import { inferConnection, type InferredObject } from '../../contracts/schema-inference/inference.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { connectorDraftKeys, connectorSetupKeys } from '../../infra/keyspaces.infra.ts';
import type { RedisStore } from '../../infra/redis.infra.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { ProbeRun } from '../../models/connect/probeRun.model.ts';
import { connectorDraftRequestRepo, probeRunRepo } from '../../repos/connect/index.repo.ts';
import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { AppError, ContractViolation, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { NPM_REGISTRY, type SetupEnvironment, type SetupPlan } from '../../infra/setupEnvironment.infra.ts';
import { PERSON_FIX, providerWords, scopesNamed, signInFault, withheldFix } from '../../utils/signInFault.util.ts';
import { sleep } from '../../utils/time.util.ts';
import { recordConnectEvent } from '../connect-registry/connectEvents.service.ts';
import { rawObject } from '../schema-inference/probeManifest.service.ts';
import { fullIssues } from '../visual-builder/draft.service.ts';
import { derivedKey, sandboxOn, saveVersion, toProbing, type Call, type SandboxSpec } from '../visual-builder/versions.service.ts';
import { compileDraft, draftSchema, WRITE_MAX_ROWS, type Draft } from './draft.service.ts';
import { pagesOf, within, writeBulk, writeGuide, writeManifest, writeProvision, writeWrites, MAX_PAGES, type Feedback, type Page, type Written } from './model.service.ts';
import { bulkOf, objectWritesOf, provisionOf, toManifestDocument, toWritten, type WrittenManifest } from './writtenManifest.service.ts';
import { draftFromOpenApi, parseOpenApi } from './openapi.service.ts';
import { importGraphql, importWsdl } from '../visual-builder/import.service.ts';
import { importOdataMetadata } from '../visual-builder/odataImport.service.ts';
import { draftFromNotifications, type EmailDraftCounts } from './emailDraft.service.ts';
import { candidatePages, manifestFrom, objectsFrom, pagesStub, signInFrom } from './pages.service.ts';
import { outlineBrowserPages } from '../../contracts/connect-runtime/browserOutline.contract.ts';
import type { BrowserStep } from '../../contracts/connect/browserSteps.contract.ts';
import type { ManifestObject } from '../../contracts/connect/manifest.contract.ts';
import { proposeMapping, reconcileObject, type ReconcileFindings } from './reconcile.service.ts';

export interface BuilderDeps {
  databases: Databases;
  services: ServiceClient;
  logger: Logger;
  /** D368: drafts written in the background, followed by the person who started them. */
  data?: RedisStore | undefined;
  /** Further model rounds for objects the source did not know (spec 16.3 reconcile). */
  maxRounds?: number;
  /** D432: the throwaway environment a provider's own tool runs in (D433); undefined where the cell has none. */
  setup?: SetupEnvironment | undefined;
  /** D433: how long a provider's tool may run; the cell's setting. */
  setupTimeoutMs?: number;
  /** How long to wait for a conformance run. */
  conformanceWaitMs?: number;
  /** Background work (4 Dec 2026): looks for builder jobs now (this service's worker), after one is recorded. */
  wake?: (() => void) | undefined;
}

/**
 * Background work (4 Dec 2026): what the builder does after its request returns, each a job run by this service's worker
 * as whoever asked: a draft written from documentation the model reads (D368), a probe (probe, reconcile, conform,
 * propose), a connection read again (D378), and a build carried on once its tests have passed.
 */
export const BUILDER_JOBS = {
  draft: 'connector_draft', probe: 'connector_probe', rebuild: 'connector_rebuild', carryOn: 'connector_carry_on',
  // D428, several systems at once (batch.service.ts): a list's first pass, one system found and written again, one tested.
  batch: 'connector_batch', batchItem: 'connector_batch_item', batchTest: 'connector_batch_test',
  // D431: a sign-in the system refused for the connector's fault, corrected from its documentation.
  signInRepair: 'connector_sign_in_repair',
  // D433: what a way of signing in needs, made at the provider with its own tool.
  signInSetup: 'connector_sign_in_setup',
} as const;
/** What is building a connection: a probe, a rebuild, a carry-on, or a list's test of it (D428). */
const BUILD_JOBS = [BUILDER_JOBS.probe, BUILDER_JOBS.rebuild, BUILDER_JOBS.carryOn, BUILDER_JOBS.batchTest];

type Context = Pick<HandlerContext, 'request' | 'correlationId' | 'idempotencyKey'>;

const RELEASE = '0.1.0';
const SAMPLE = 100;
const VERIFY_ROWS = 5;
/** A stage still running this long after it started is taken as abandoned. */
const STALE_MS = 30 * 60_000;

interface ParseFindings {
  source: Exclude<Documentation['kind'], 'url' | 'base_url'>;
  model: boolean;
  charged: boolean;
  objects: number;
  fields: number;
  notes: string[];
  /** A REST draft (OpenAPI); absent for a typed description or a written manifest, which is the record. */
  draft?: Draft | undefined;
  /** Drafted from a typed description (WSDL, GraphQL, OData $metadata) or sample notifications, or written by the model (D364). */
  described?: true;
  /** Email fallback: what the drafted rules extracted from the samples, as counts. */
  email?: EmailDraftCounts;
  /** D364: the documentation the model wrote from, as it was sent (example values set aside), for its later rounds. */
  documentation?: Page[] | undefined;
  /** D364: written by the model: the pages it asked to read, its rounds, what it said cannot be connected, and where credentials will be sent. */
  written?: WrittenFindings | undefined;
  /** Read from an address (16.3): the input it was, where it was found, and whether documentation was cut to the model's limit. */
  fetched?: { input: 'url' | 'base_url'; url: string; truncated: boolean } | undefined;
  /** Walkthrough, 6 Dec 2026: the OpenAPI description itself, so reading it again compiles it with every fix since. */
  description?: string | undefined;
  /** D327, limit 8: a system's own pages: its address, and once they were seen, what was found there. */
  pages?: { address: string; explored: boolean; outlined?: number; tables?: number; signIn?: 'form' | 'none'; otp?: boolean } | undefined;
}

interface WrittenFindings {
  /** D368: the documentation's section, read whole: its address, how many pages, and whether all of them were given to the model; D429: in how many parts it was read, where it was. */
  section?: { address: string; pages: number; whole: boolean; parts?: number } | undefined;
  /** D429: the map of documentation read in parts, which a correction pulls the parts for what failed from. */
  map?: DocumentationMap | undefined;
  read: { url: string; outcome: 'read' | 'absent' | 'refused' }[];
  checkRounds: number;
  cannot: Written['cannot'];
  /** The origins requests and sign-in go to: what the person checks before giving a secret. */
  hosts: string[];
  /** D433: the provider's pages its setup steps were written from, which a correction after a failed run reads again. */
  tool?: { pages: string[] } | undefined;
  /** D440: the pages its writes were written from. */
  writes?: { pages: string[] } | undefined;
  /** D439: the pages its bulk interface was written from. */
  bulk?: { pages: string[] } | undefined;
}

/** D364: rounds of pages the model may ask to read, and of corrections to a manifest failing its checks. */
const READ_ROUNDS = 3;
/** D368: the pages of a documentation section read at most, a few at a time, and the characters given to the model whole. */
/** Read failures that are the system being busy, not the connector being wrong. */
const TRANSIENT_READ_FAILURES = new Set(['source.rate_limit', 'egress.timeout', 'request.timeout', 'connect.wall_time', 'service.timeout', 'egress.unreachable']);
/** The pause before an object the system would not give is asked for again. */
const SLOW_RETRY_PAUSE_MS = 5_000;
const SECTION_PAGES = 250;
// Pages read at once: few enough that a documentation site's rate limit is rarely reached.
const SECTION_WIDTH = 3;
// What the model is given whole: within what one request carries (REQUEST_TEXT_BYTES, D428), less room for a page it asks for.
const WHOLE_CHARS = 150_000;

/** D368: something said to the person following a draft, as it happens. */
export type Say = (text: string) => Promise<void>;
const silent: Say = async () => undefined;

/** D368: pages as the model is given them: each its title, address and text, several to an entry. */
function packed(pages: readonly ReadPage[]): Page[] {
  const out: Page[] = [];
  let first = '';
  let count = 0;
  let text = '';
  const flush = () => {
    if (text !== '') out.push(...pagesOf(count > 1 ? `${first} and ${count - 1} more` : first, text));
    first = '';
    count = 0;
    text = '';
  };
  for (const p of pages) {
    const block = `# ${p.title}\n${p.url}\n\n${p.text}\n\n`;
    if (text !== '' && text.length + block.length > 20_000) flush();
    if (first === '') first = p.title;
    count += 1;
    text += block;
  }
  flush();
  return out;
}

const charsOf = (pages: readonly Page[]): number => pages.reduce((n, p) => n + p.text.length, 0);

/**
 * D371: a page about setting up access, by its address: signing in, apps and clients,
 * credentials and keys, consent, getting started. STRONG ones are surely so. A reference page is
 * not one unless its address says so strongly.
 */
const SETUP_PATH = /(oauth|authori[sz]|authenticat|\/auth(\/|$|-)|credential|consent|api[-_]?keys?|access[-_]?tokens?|client[-_]?id|app[-_]?registration|register|quick[-_]?start|getting[-_]started|get[-_]started|set[-_]?up|enable[-_](the[-_])?apis?)/i;
const STRONG_SETUP = /(oauth|consent|credential|api[-_]?keys?|client[-_]?id|app[-_]?registration)/i;
/**
 * D371: a manifest document without the optional parts its checks name (a pushdown filter, sort
 * or aggregate; an error rule; a relationship), removed in place; how many were removed.
 */
export function withoutFailingOptions(doc: Record<string, unknown>, paths: readonly string[]): number {
  const at = new Map<string, Set<number>>();
  const mark = (list: string, index: number) => at.set(list, (at.get(list) ?? new Set()).add(index));
  for (const path of paths) {
    const option = /^(?:document\.)?objects\.(\d+)\.(pushdown\.(?:filters|sort|aggregates)|relationships)\.(\d+)/.exec(path);
    if (option !== null) mark(`objects.${option[1]}.${option[2]}`, Number(option[3]));
    const rule = /^(?:document\.)?errors\.classify\.(\d+)/.exec(path);
    if (rule !== null) mark('errors.classify', Number(rule[1]));
  }
  let removed = 0;
  for (const [list, indexes] of at) {
    let holder: unknown = doc;
    const keys = list.split('.');
    for (const key of keys.slice(0, -1)) holder = Array.isArray(holder) ? holder[Number(key)] : (holder as Record<string, unknown> | undefined)?.[key];
    const items = (holder as Record<string, unknown> | undefined)?.[keys.at(-1)!];
    if (!Array.isArray(items)) continue;
    for (const i of [...indexes].sort((a, b) => b - a)) {
      if (i < items.length) {
        items.splice(i, 1);
        removed += 1;
      }
    }
  }
  return removed;
}

/** D371: setup pages read at most for a guide, the first found and those they link to; and what of them the model is given, the surest first. */
const GUIDE_PAGES = 14;
// Within what one request carries (D428); writeGuide keeps to it whatever it is given.
const GUIDE_CHARS = 150_000;
const GUIDE_PAGE_CHARS = 40_000;
/**
 * D433: a provider's command-line tool's pages, by their addresses (a CLI, a command line, its commands), and pages on
 * running it unattended (continuous integration, environment variables), where a tool's own variables are named.
 */
const TOOL_PATH = /(^|[/_-])(cli|command[-_]?line|commands)([/_.-]|$)/i;
const UNATTENDED_PATH = /(github[-_]actions|continuous[-_]integration|(^|[/_-])ci([/_-]|$)|environment[-_]variables)/i;
/** D433: tool pages read for the setup steps at most, those pointing to them given too, and pages the writer may ask for, once. */
const TOOL_PAGES = 10;
/** D439: pages about a bulk interface, by their addresses, and the words that say a page holds one. */
const BULK_PATH = /(bulk|batch|import|ingest|async|mass[-_]|multiple|upsert)/i;
const BULK_WORDS = /\b(bulk|batch(es)?|import (job|api)|ingest|create ?multiple|upsert ?multiple|mass (create|insert))\b/i;
const BULK_PAGES = 8;
const BULK_ASKED = 6;
/** D440: pages about writing one record, by their addresses, and the words that say a page shows how. */
const WRITE_PATH = /(create|update|delete|archive|remove|patch|(^|[/_-])(post|put)([/_.-]|$))/i;
const WRITE_WORDS = /\b(POST|PUT|PATCH|DELETE)\s+\/|\b(create|update|delete|archive)s? (an?|the|one)\b/i;
const WRITE_PAGES = 8;
const WRITE_ASKED = 6;

/** D439, D440: the stems of objects' names and labels (contact for contacts), which a page about them names. */
function stemsOf(objects: readonly ManifestObject[]): string[] {
  return [...new Set(objects.flatMap((o) => [o.name, ...(o.label === undefined ? [] : [o.label])])
    .map((n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/ies$/, 'y').replace(/s$/, '')).filter((n) => n.length >= 3))];
}
function pathOf(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return '';
  }
}
/** Highest score first; ties in the order given. */
function byFit<T>(items: readonly T[], score: (x: T) => number): T[] {
  return [...items].map((x, i) => ({ x, i, n: score(x) })).sort((a, b) => b.n - a.n || a.i - b.i).map((e) => e.x);
}
/** D439, D440: every word the pages and their links hold, which a request's path must be made of. */
function wordsOf(pages: readonly ReadPage[]): Set<string> {
  return new Set(pages.flatMap((p) => [p.text, ...p.links].join(' ').toLowerCase().split(/[^a-z0-9_.-]+/)).filter(Boolean));
}
/** The words of a request path the pages must hold (a placeholder, or a version such as v60.0, aside). */
function pathWords(path: string): string[] {
  return path.split('/').filter((x) => x !== '' && !/^\{.*\}$/.test(x) && !/^v?\d+(\.\d+)*$/i.test(x) && !/^v\d/i.test(x))
    .flatMap((x) => x.toLowerCase().split(/[^a-z0-9_.-]+/)).filter(Boolean);
}
/** The connector's objects as a writer is told them: how each is listed, its identifier and its fields, each where it sits. */
function objectsText(objects: readonly ManifestObject[]): string {
  return objects.map((o) => {
    const list = o.source.kind === 'rest' ? `${o.source.request.method} ${o.source.request.path}` : '';
    return `${o.name}${o.label === undefined ? '' : ` (${o.label})`}, listed by ${list}; identified by ${o.identifier.join(', ')}; fields: ${o.fields.map((f) => `${f.name} (${f.type}${f.path !== undefined && f.path !== f.name ? `, at ${f.path}` : ''})`).join('; ')}`;
  }).join('\n');
}
const TOOL_POINTING = 4;
const TOOL_ASKED = 6;
/** D433: corrections of setup steps or their sign-in in one run of "Set it up for me", each run again after. */
const SETUP_CORRECTIONS = 2;
/** D433: what a tool can make for a way of signing in, by the field it fills. */
const MADE_ROLES: ReadonlySet<string> = new Set(['token', 'api_key', 'client_id', 'client_secret', 'private_key']);
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,213}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** D433: why a way has no setup steps where its writer said nothing more. */
const NO_STEPS = 'its pages do not show how its tool makes what this way needs';

/** A way's reason for no "Set it up for me", as the person reads it beside the way: a sentence, within its bound. */
function plainReason(why: string): string {
  const said = why.trim().replace(/\s+/g, ' ');
  const sentence = said.charAt(0).toUpperCase() + said.slice(1);
  const ended = /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
  return ended.length <= 300 ? ended : `${ended.slice(0, 299).replace(/\s+\S*$/, '')}…`;
}

/** D433: the address a tool's own description is given as (never read again: it is made afresh). */
const NPM_PAGE = 'https://www.npmjs.com/package/';

/** D433: pages as the setup steps' writer is given them: each cut to a length, until what one request carries is spent. */
function budgetedPages(given: readonly ReadPage[]): ReadPage[] {
  const out: ReadPage[] = [];
  let budget = GUIDE_CHARS;
  for (const p of given) {
    const room = Math.min(GUIDE_PAGE_CHARS, budget);
    if (room < 500) break;
    out.push({ ...p, text: p.text.slice(0, room) });
    budget -= Math.min(p.text.length, room);
  }
  return out;
}

/** D433: the domain a host belongs to (api.acme.com, acme.com; app.acme.co.uk, acme.co.uk); an address is its own. */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (/^\d+(\.\d+){3}$/.test(h) || h.includes(':')) return h;
  const labels = h.split('.');
  if (labels.length <= 2) return h;
  const [second, top] = labels.slice(-2) as [string, string];
  // A country's second level (co.uk, com.au, co.jp): the name is the label before it.
  return top.length === 2 && second.length <= 3 ? labels.slice(-3).join('.') : `${second}.${top}`;
}

/** D433: the npm packages pages say to install ("npm install -g @acme/cli"), the most named first. */
export function packagesNamedIn(texts: readonly string[]): string[] {
  const count = new Map<string, number>();
  const said = /\b(?:npm (?:install|i|add)|yarn (?:global )?add|pnpm (?:add|install))((?:\s+--?[a-z][a-z-]*)*)\s+(@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?)(?:@[\w.-]+)?/g;
  for (const text of texts) {
    for (const m of text.matchAll(said)) {
      // A sentence's full stop is not the name's ("run npm install -g @acme/cli.").
      const name = m[2]!.replace(/[._-]+$/, '');
      if (NPM_PACKAGE.test(name)) count.set(name, (count.get(name) ?? 0) + 1);
    }
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** D433: the commands pages run with a tool's executable ("acme apps create"), each to its second word, the most run first. */
export function commandsNamedIn(texts: readonly string[], bin: string): string[][] {
  const count = new Map<string, number>();
  const escaped = bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const run = new RegExp(`(?:^|[\\s\`$>(])${escaped}((?: [a-z][a-z0-9-]*){1,2})`, 'g');
  for (const text of texts) {
    for (const m of text.matchAll(run)) {
      const words = m[1]!.trim().split(' ');
      for (let n = 1; n <= words.length; n++) {
        const command = words.slice(0, n).join(' ');
        count.set(command, (count.get(command) ?? 0) + 1);
      }
    }
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([c]) => c.split(' '));
}
const CHECK_ROUNDS = 2;
/** D364: fields described to the model per object it is told about. */
const FIELDS_TOLD = 80;

const DESCRIBED = ['wsdl', 'graphql', 'odata', 'email'] as const;
const isDescribed = (d: Documentation): d is Extract<Documentation, { kind: (typeof DESCRIBED)[number] }> => (DESCRIBED as readonly string[]).includes(d.kind);

/** A described object as observed by reading it: what proposeMapping reads (fill rates as confidence, the description's links). */
function asObserved(o: ManifestObject, sampled: number, filled: Readonly<Record<string, number>>): InferredObject {
  return {
    name: o.name, object: o.name, recordsPath: null, table: null, sampled, identifier: null,
    fields: o.fields.map((f) => ({
      name: f.name, path: f.path ?? f.name, type: f.type, nullable: f.nullable, format: null,
      confidence: sampled === 0 ? 0.5 : Math.round((0.5 + 0.5 * (filled[f.name] ?? 0) / sampled) * 100) / 100,
      evidence: { sampled, present: filled[f.name] ?? 0, nulls: sampled - (filled[f.name] ?? 0), distinct: 0, types: {} },
    })),
    relationships: o.relationships.map((r) => ({ ...r, confidence: 0.9, evidence: { declared: true, checked: 0, matched: 0 } })),
    paging: [], declared: [], typeMismatches: 0,
  };
}

/**
 * A member, or an AI FDE's Integration principal (51.4), which drafts and probes under
 * connector.build; the registry admits only an AI FDE principal, and its owner owns what it builds.
 */
const builder = (ctx: Context | Call): void => {
  if (ctx.request.membershipId === undefined && ctx.request.servicePrincipalId === undefined) {
    throw new AppError('forbidden', 'connectors are built by a member', { code: 'build.member_required' });
  }
};

const member = (ctx: Context | Call): string => {
  if (ctx.request.membershipId === undefined) throw new AppError('forbidden', 'connectors are built by a member', { code: 'build.member_required' });
  return ctx.request.membershipId;
};

/**
 * D429: whether a read or test failed because the system refused the sign-in (the keys, token or sign-in given): the
 * person's to put right, so never sent to the model to correct.
 */
/** D434: a probe's reason for an object it left out because it needs a scope its connection connects without. */
const SCOPE_LEFT_OUT = 'scope_left_out';

function signInRefused(failure: { reason: string; status?: number | undefined }): boolean {
  return failure.status === 401 || failure.status === 403 || /(^|[._])(auth|unauthori[sz]ed|forbidden|credentials?|sign_in|token_(invalid|expired)|401|403)/.test(failure.reason);
}

/** D431: the origins a way of signing in sends the person and their secrets to. */
const authOrigins = (auth: Manifest['auth']): string[] => Object.values(auth.endpoints ?? {}).flatMap((u) => {
  try {
    return u === undefined ? [] : [new URL(u).origin];
  } catch {
    return [];
  }
});

/** D431: what a correction changed in how a way signs in, in words a person reads. */
function signInChanges(before: Manifest['auth'], after: Manifest['auth']): string[] {
  const out: string[] = [];
  const added = after.scopes.filter((x) => !before.scopes.includes(x));
  const removed = before.scopes.filter((x) => !after.scopes.includes(x));
  if (added.length > 0 && removed.length > 0) out.push(`it asks for ${added.join(', ')} in place of ${removed.join(', ')}`);
  else if (added.length > 0) out.push(`it also asks for ${added.join(', ')}`);
  else if (removed.length > 0) out.push(`it no longer asks for ${removed.join(', ')}`);
  if (before.endpoints?.authorise !== after.endpoints?.authorise) out.push('it signs in at a corrected address');
  if (before.endpoints?.token !== after.endpoints?.token) out.push('it fetches its token from a corrected address');
  if (before.clientAuthentication !== after.clientAuthentication) out.push('the app proves itself in the way the system expects');
  if (before.strategy !== after.strategy) out.push(`it signs in by ${after.strategy.replaceAll('_', ' ')}`);
  if (JSON.stringify(before.fields) !== JSON.stringify(after.fields)) out.push('it asks for corrected keys');
  return out.length > 0 ? out : ['how it signs in is corrected'];
}

/** D433: the last JSON value a step printed (a tool printing progress, then its answer). */
function printedJson(stdout: string): unknown {
  const text = stdout.trim();
  try {
    return JSON.parse(text);
  } catch {
    // The last line, or the last block from a line that opens one, that is JSON.
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!/^\s*[[{]/.test(lines[i]!)) continue;
      try {
        return JSON.parse(lines.slice(i).join('\n'));
      } catch {
        continue;
      }
    }
    return undefined;
  }
}

/** D433: the value at a dot path in what a step printed, where it is text or a number. */
function printedAt(printed: unknown, path: string): string | undefined {
  let at: unknown = printed;
  for (const part of path.split('.')) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'string' && at !== '' ? at : typeof at === 'number' ? String(at) : undefined;
}

/** D433: a name for what is made at the provider, from the connection's name. */
const madeName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'silo';

/** D430: how a manifest signs in, whole: its first way, that way's steps, and every way it offers. */
function signInOf(m: Manifest): Pick<Manifest, 'auth'> & Partial<Pick<Manifest, 'connectGuide' | 'authOptions'>> {
  return { auth: m.auth, ...(m.connectGuide === undefined ? {} : { connectGuide: m.connectGuide }), ...(m.authOptions === undefined ? {} : { authOptions: m.authOptions }) };
}

/** D430: a manifest without its sign-in (its ways and their steps), for another's to take their place whole. */
function withoutSignIn<M extends Partial<Pick<Manifest, 'connectGuide' | 'authOptions'>>>(m: M): Omit<M, 'connectGuide' | 'authOptions'> {
  const { connectGuide: _guide, authOptions: _ways, ...rest } = m;
  return rest;
}

/**
 * A correction's steps outside Silo: its own, else those the version before had (an answer need not repeat them); for
 * each way of signing in by name (D430).
 */
function keptGuides(fixed: Manifest, current: Manifest): Partial<Pick<Manifest, 'connectGuide' | 'authOptions'>> {
  const before = new Map((current.authOptions ?? []).map((o) => [o.name, o.connectGuide]));
  const ways = fixed.authOptions?.map((o) => {
    const guide = o.connectGuide ?? before.get(o.name);
    return guide === undefined ? o : { ...o, connectGuide: guide };
  });
  const guide = ways?.[0]?.connectGuide ?? fixed.connectGuide ?? (fixed.authOptions === undefined ? current.connectGuide : undefined);
  return { ...(guide === undefined ? {} : { connectGuide: guide }), ...(ways === undefined ? {} : { authOptions: ways }) };
}

/**
 * A way's setup steps as they were before a correction (they are the tool's, not the sign-in's, and fill in the corrected
 * scopes and address), or why it has none where the correction gave no steps.
 */
function setUpKept(after: Manifest['auth'], before: Manifest['auth']): Manifest['auth'] {
  const { cannotSetUp: _why, ...rest } = after;
  if (before.provision !== undefined) return { ...rest, provision: before.provision };
  if (after.provision !== undefined || before.cannotSetUp === undefined) return after;
  return { ...after, cannotSetUp: before.cannotSetUp };
}

/** A correction's ways with their setup steps, or why they have none, from the version before, by name (D430). */
function keptSetUp(fixed: Manifest, current: Manifest): Manifest {
  const before = new Map((current.authOptions ?? []).map((o) => [o.name, o.auth]));
  if (fixed.authOptions === undefined) return current.authOptions === undefined ? { ...fixed, auth: setUpKept(fixed.auth, current.auth) } : fixed;
  const options = fixed.authOptions.map((o) => {
    const was = before.get(o.name);
    return was === undefined ? o : { ...o, auth: setUpKept(o.auth, was) };
  });
  return { ...fixed, authOptions: options, auth: options[0]!.auth };
}

/** The parse an earlier build stage recorded, or a refusal: the build was never drafted here. */
function parseOf(rows: readonly ProbeRun[]): ParseFindings {
  const parse = [...rows].reverse().find((r) => r.stage === 'parse' && r.status === 'completed');
  const found = parse?.findings as Partial<ParseFindings> | null | undefined;
  if (found?.described === true) return found as ParseFindings;
  const draft = draftSchema.safeParse(found?.draft);
  if (found === null || found === undefined || !draft.success) {
    throw new AppError('conflict', 'this connection was not drafted by the AI builder', { code: 'build.not_drafted' });
  }
  return { ...(found as ParseFindings), draft: draft.data };
}

/** What a draft is written from: the system's names, its documentation, and the sandbox connection to make. */
export type DraftInput = {
  name: string; slug: string; provider?: string | undefined; documentation: Documentation; baseUrl?: string | undefined; sandbox: SandboxSpec;
};

export function createConnectorBuilder(deps: BuilderDeps) {
  const control = deps.databases.pool('control');
  const maxRounds = deps.maxRounds ?? 2;
  const conformanceWaitMs = deps.conformanceWaitMs ?? 5 * 60_000;
  /**
   * D378: live connections being read again. While here, the build reads, infers and tests a candidate version of the
   * connector (live: the version the connection serves meanwhile; candidate: the latest saved), saving a version never
   * moves the connection, and a candidate that passes its tests is applied in one step.
   */
  const rebuilds = new Map<string, { live: string; candidate: string }>();
  /** A rebuild's reads and tests go through its candidate; anything else through the version the connection runs. */
  const sandboxed = (connectionId: string): { manifestId?: string } => {
    const r = rebuilds.get(connectionId);
    return r === undefined ? {} : { manifestId: r.candidate };
  };
  const call = (ctx: Context | Call): Call => ({ request: ctx.request, correlationId: ctx.correlationId });
  /** Whether a builder job is still to finish for this connection: a probe, a rebuild or a carry-on. */
  const building = (ctx: Context | Call, connectionId: string) =>
    inTransaction(control, ctx.request, (db) => backgroundJobRepo.activeFor(db, BUILD_JOBS, 'connectionId', connectionId), { readOnly: true });
  /** Records a builder job, as whoever asked, and wakes the worker. */
  const queue = async (ctx: Context | Call, kind: string, connectionId: string): Promise<void> => {
    await inTransaction(control, ctx.request, (db) => enqueueJob(db, ctx.request, { kind, service: 'connector-builder', subject: { connectionId } }));
    deps.wake?.();
  };

  async function mayBuild(ctx: Context | Call, connection: ConnectionView): Promise<void> {
    if (connection.owningMembershipId !== null && connection.owningMembershipId === ctx.request.membershipId) return;
    // An AI FDE's Integration principal (51.4) builds under connector.build, its tool permission; policy keeps its
    // reach to the connections its engaging administrator owns or was granted.
    const permission = ctx.request.servicePrincipalId !== undefined ? 'connector.build' : 'connection.manage';
    const decision = await deps.services.call(authorise, {
      body: { permission, scopeId: connection.owningScopeId, resource: { type: 'connection', id: connection.id } },
    }, call(ctx));
    if (decision.decision !== 'allow') {
      throw new AppError('forbidden', 'a build is its owner\'s, or needs connection.manage where it is owned', {
        code: 'build.not_permitted', details: { permission: 'connection.manage' },
      });
    }
  }

  async function record(ctx: Context | Call, connectionId: string, manifestId: string, stage: BuildStage, status: 'completed' | 'failed',
    findings: unknown, errors: unknown): Promise<string> {
    const id = uuidv7();
    await inTransaction(control, ctx.request, async (db) => {
      await probeRunRepo.insert(db, {
        id, organisationId: ctx.request.organisationId!, connectionId, manifestId, stage, status, completedAt: new Date().toISOString(),
        findings: (findings ?? null) as never, errors: (errors ?? null) as never,
      });
      if (status === 'failed') {
        await recordConnectEvent(db, {
          organisationId: ctx.request.organisationId!, correlationId: ctx.correlationId, event: 'connector_build_stage_failed',
          membershipId: ctx.request.membershipId ?? null, servicePrincipalId: ctx.request.servicePrincipalId ?? null, resourceType: 'connection', resourceId: connectionId,
          detail: { stage, probe_run_id: id, ...(errors !== null && typeof errors === 'object' && 'code' in errors ? { code: String(errors.code).slice(0, 100) } : {}) },
        });
      }
    });
    return id;
  }

  const rowsOf = (ctx: Context | Call, connectionId: string) =>
    inTransaction(control, ctx.request, (db) => probeRunRepo.listForConnection(db, connectionId, 100), { readOnly: true });

  async function manifestOf(ctx: Context | Call, connection: ConnectionView): Promise<{ id: string; version: string; manifest: Manifest }> {
    const v = await deps.services.call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, call(ctx));
    return { id: v.id, version: v.version, manifest: manifestSchema.parse(v.document) };
  }

  function compile(draft: Draft, manifest: Manifest) {
    return compileDraft(draft, { name: manifest.identity.name, provider: manifest.identity.provider, version: RELEASE }, manifest.transport.baseUrl);
  }

  /** Saves a compiled document as the next draft and moves the sandbox to it. */
  async function saveAndFollow(ctx: Call, connectionId: string, connectorId: string, document: unknown, key: string)
    : Promise<{ id: string; version: string; manifest: Manifest }> {
    const { manifest, issues } = fullIssues(document);
    if (manifest === undefined) {
      throw new ContractViolation('the reconciled draft is not a valid manifest', 'build.draft_invalid',
        issues.slice(0, 50).map((i) => ({ path: i.path, code: i.code, message: i.message })));
    }
    const saved = await saveVersion(deps.services, ctx, connectorId, manifest, key, 'draft');
    // A live connection read again keeps serving its version: the candidate moves, the connection does not (D378).
    const rebuild = rebuilds.get(connectionId);
    if (rebuild !== undefined) rebuild.candidate = saved.id;
    else await sandboxOn(deps.services, ctx, connectorId, saved.id, key, { connectionId });
    return { ...saved, manifest };
  }

  async function waitForRun(ctx: Call, runId: string, signal: AbortSignal): Promise<ConformanceRunView> {
    const until = Date.now() + conformanceWaitMs;
    for (;;) {
      const run = await deps.services.call(getConformanceRun, { params: { runId } }, ctx);
      if (run.status !== 'running') return run;
      if (Date.now() > until || signal.aborted) {
        throw new AppError('timeout', 'the conformance run did not finish in time', { code: 'build.conformance_timeout' });
      }
      await sleep(250, signal).catch(() => undefined);
    }
  }

  /**
   * A build stopped at its tests carries on once a later run of the same version passes (the UI
   * walkthrough: a person ran Gmail's tests again from the Tests tab, they passed, and the build
   * still said they had not). The tests are recorded as passed by that run, and the mapping is
   * proposed from a sample of each object, as for a described system.
   */
  async function carryOn(ctx: Call, connection: ConnectionView, run: ConformanceRunView): Promise<void> {
    let stage: BuildStage = 'conform';
    try {
      await record(ctx, connection.id, connection.manifestId, 'conform', 'completed', {
        runId: run.id, verified: true, passed: run.passedCount, failed: run.failedCount, failedClasses: [], removed: [],
      }, null);
      stage = 'propose_mapping';
      const { manifest } = await manifestOf(ctx, connection);
      const observed: InferredObject[] = [];
      for (const o of manifest.objects) {
        try {
          const out = await deps.services.call(readObject, { body: { connectionId: connection.id, reason: 'probe', step: { object: o.name, limit: SAMPLE } } }, ctx);
          observed.push(asObserved(o, out.rows.length, Object.fromEntries(o.fields.map((f) => [f.name, out.rows.filter((r) => r[f.name] !== null && r[f.name] !== undefined).length]))));
        } catch (error) {
          // It passed its tests: a sample the system will not give now (busy, slow) is proposed from its declared fields.
          if (!isAppError(error)) throw error;
          observed.push(asObserved(o, 0, {}));
        }
      }
      await record(ctx, connection.id, connection.manifestId, 'propose_mapping', 'completed', { proposals: proposeMapping(manifest.objects, observed) }, null);
    } catch (error) {
      const code = isAppError(error) ? error.code : 'build.internal';
      deps.logger.failure('a build stage failed', error, { event: 'build.stage_failed', resourceId: connection.id, outcome: stage });
      await record(ctx, connection.id, connection.manifestId, stage, 'failed', null, { code }).catch(() => undefined);
    }
  }

  /** Starts carryOn when the build stopped at its tests and the newest run of the same version, after it, passed. */
  async function carryOnIfPassed(ctx: Context, connection: ConnectionView): Promise<void> {
    if (await building(ctx, connection.id)) return;
    const last = (await rowsOf(ctx, connection.id)).at(-1);
    if (last === undefined || last.stage !== 'conform' || last.status !== 'failed' || last.manifestId !== connection.manifestId) return;
    const newest = (await deps.services.call(listConformanceRuns, { params: { connectionId: connection.id }, query: { limit: 1 } }, call(ctx))).runs[0];
    if (newest === undefined || newest.status !== 'completed' || !newest.gate.verified || newest.manifestId !== connection.manifestId
      || newest.completedAt === null || Date.parse(newest.completedAt) <= Date.parse(last.completedAt ?? last.startedAt)) return;
    // A job: it carries on after the read returns, and two reads at once queue it once (checked in the same transaction).
    await inTransaction(control, ctx.request, async (db) => {
      if (await backgroundJobRepo.activeFor(db, BUILD_JOBS, 'connectionId', connection.id)) return;
      await enqueueJob(db, ctx.request, { kind: BUILDER_JOBS.carryOn, service: 'connector-builder', subject: { connectionId: connection.id, conformanceRunId: newest.id } });
    });
    deps.wake?.();
  }

  /** The carry-on job: the newest passing run of the connection's version, read again, and the build carried on from it. */
  async function carryOnFromRun(ctx: Call, connectionId: string, runId: string): Promise<void> {
    const connection = await deps.services.call(getConnection, { params: { connectionId } }, ctx);
    const run = await deps.services.call(getConformanceRun, { params: { runId } }, ctx);
    if (run.status !== 'completed' || !run.gate.verified || run.manifestId !== connection.manifestId) return;
    await carryOn(ctx, connection, { ...run, tests: [] });
  }

  /** A version of the connection's own connector, by id. */
  async function versionOf(ctx: Call, connection: ConnectionView, manifestId: string): Promise<{ id: string; version: string; manifest: Manifest }> {
    const v = await deps.services.call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: manifestId } }, ctx);
    return { id: v.id, version: v.version, manifest: manifestSchema.parse(v.document) };
  }

  /**
   * D378: a live connection read again moves to its candidate once the candidate passed its tests on it, from the version it
   * served meanwhile (a compare-and-swap: a connection moved on by anything else is not moved). Recorded as the build's verify.
   */
  async function applyRebuild(ctx: Call, connectionId: string, candidateId: string): Promise<void> {
    const rebuild = rebuilds.get(connectionId);
    if (rebuild === undefined) return;
    const moved = await deps.services.call(applyTestedConnectionVersion, {
      params: { connectionId }, body: { fromManifestId: rebuild.live, toManifestId: candidateId },
    }, ctx);
    // What it reads now that no type read before becomes types (D379).
    const types = await automaticTypes(ctx, connectionId);
    await record(ctx, connectionId, candidateId, 'verify', 'completed', { rebuilt: true, fromManifestId: rebuild.live, toManifestId: moved.manifestId, types }, null);
  }

  /**
   * D379: a connection's objects that no type reads yet made types and applied, as the person building it; or drafted for
   * review, saying why. Never fails the build: a failure is said with it.
   */
  async function automaticTypes(ctx: Call, connectionId: string, choices?: { object: string; accept: boolean; displayName?: string; identifier?: string[] }[]): Promise<Record<string, string | null>> {
    try {
      const out = await deps.services.call(deriveAndApply, { body: { connectionId, ...(choices === undefined ? {} : { choices }) } }, ctx);
      if (out.outcome === 'nothing_new') return { outcome: 'nothing_new', proposalId: null, reason: null };
      return { outcome: out.outcome, proposalId: out.proposal.id, reason: out.outcome === 'awaiting_review' ? out.reason : null };
    } catch (error) {
      if (!isAppError(error)) throw error;
      deps.logger.warn('object types were not made automatically', { event: 'build.types_failed', resourceId: connectionId, errorCode: error.code });
      return { outcome: 'failed', proposalId: null, reason: error.code };
    }
  }

  /**
   * Walkthrough, 6 Dec 2026: a connector compiled from an OpenAPI description, compiled again from it as the compiler is
   * now (its writes, say), keeping how it signs in, where and under what name. Recorded as a new parse with the new draft,
   * which the rebuild then reads, tests and applies; not charged (no model). A description that no longer compiles leaves
   * the rebuild to the first draft.
   */
  async function recompile(ctx: Call, connection: ConnectionView, found: Partial<ParseFindings>, text: string, key: string): Promise<void> {
    const live = await manifestOf(ctx, connection);
    let compiled: ReturnType<typeof compileDraft>;
    let draft: Draft;
    let notes: string[];
    try {
      ({ draft, notes } = draftFromOpenApi(parseOpenApi(text)));
      compiled = compileDraft(draft, live.manifest.identity, live.manifest.transport.baseUrl ?? undefined);
    } catch (error) {
      if (!isAppError(error)) throw error;
      deps.logger.warn('the OpenAPI description no longer compiles; the rebuild reads the first draft', { event: 'build.recompile_failed', resourceId: connection.id, errorCode: error.code });
      return;
    }
    const kept = { ...withoutSignIn(compiled.document as Manifest), identity: live.manifest.identity, transport: live.manifest.transport, ...signInOf(live.manifest) } as Manifest;
    const { manifest, issues } = fullIssues(kept);
    if (manifest === undefined) {
      deps.logger.warn('the recompiled connector did not hold together; the rebuild reads the first draft', { event: 'build.recompile_invalid', resourceId: connection.id, errorCode: issues[0]?.code ?? 'invalid' });
      return;
    }
    const saved = await saveVersion(deps.services, ctx, connection.connectorId, manifest, derivedKey(key, 'recompiled'), 'draft');
    await record(ctx, connection.id, saved.id, 'parse', 'completed', {
      ...found, draft, objects: manifest.objects.length, fields: manifest.objects.reduce((n, o) => n + o.fields.length, 0),
      notes: [...notes, ...compiled.notes.map((n) => `${n.object}:${n.note}`)].slice(0, 100),
    }, null);
  }

  /**
   * D378, a rebuild of a connector the AI wrote: written again from the documentation it was given at first, so what the
   * writer knows now holds (a source's own search, D380). What it reads is rewritten; how it signs in, where and under
   * what name are kept from the version the connection serves, so its sign-in holds. Recorded as a new parse (charged as
   * a generation); the candidate the rebuild reads and tests is this version. Anything else is rebuilt from its first draft.
   */
  async function rewrite(ctx: Call, connection: ConnectionView, first: ProbeRun, key: string): Promise<void> {
    const found = (first.findings ?? {}) as Partial<ParseFindings>;
    if (found.source === 'openapi' && typeof found.description === 'string') {
      await recompile(ctx, connection, found, found.description, key);
      return;
    }
    if (found.model !== true || found.documentation === undefined || found.documentation.length === 0) return;
    const live = await manifestOf(ctx, connection);
    const out = await writeChecked(ctx, { name: live.manifest.identity.name, provider: live.manifest.identity.provider, baseUrl: live.manifest.transport.baseUrl ?? undefined },
      found.documentation);
    if (out.manifest === undefined) return;
    // What it writes is kept for each object still read (a person's writes, a bulk interface): a rebuild rewrites reads.
    const liveWrites = new Map(live.manifest.objects.flatMap((o) => (o.writes === undefined ? [] : [[o.name, o.writes] as const])));
    const rewritten = withoutSignIn(out.manifest);
    const kept = {
      ...rewritten, objects: rewritten.objects.map((o) => (o.writes === undefined && liveWrites.has(o.name) ? { ...o, writes: liveWrites.get(o.name)! } : o)),
      identity: live.manifest.identity, transport: live.manifest.transport, ...signInOf(live.manifest),
    } as Manifest;
    const checked = fullIssues(kept);
    if (checked.manifest === undefined) {
      deps.logger.warn('the rewritten connector did not hold together; the rebuild reads the first one', { event: 'build.rewrite_invalid', resourceId: connection.id, errorCode: checked.issues[0]?.code ?? 'invalid' });
      return;
    }
    // D440, D439: how Silo writes its records, one at a time and in bulk, where its documentation says how (its first page
    // read again for its links). An object whose writes were kept keeps them.
    const home = found.written?.section?.address === undefined ? undefined : await pageAt(call(ctx), found.written.section.address);
    const pages: ReadPage[] = [...(home === undefined ? [] : [home]),
      ...found.documentation.map((p) => ({ url: '', title: p.title, text: p.text, headings: [], links: [], away: [] }))];
    const writable = (await writesFromPages(ctx, live.manifest.identity.name, checked.manifest, pages, silent)).manifest;
    const manifest = (await bulkFromPages(ctx, live.manifest.identity.name, writable, pages, silent)).manifest;
    const saved = await saveVersion(deps.services, ctx, connection.connectorId, manifest, derivedKey(key, 'rewritten'), 'draft');
    const outcome = await deps.services.call(charge, {
      body: { operation: 'connector_generation', correlationId: connection.connectorId, connectorManifestId: saved.id },
    }, { ...ctx, idempotencyKey: derivedKey(key, 'rewrite-charge') });
    const notes = out.written.cannot.map((c) => `cannot:${c.what}`.slice(0, 300));
    await record(ctx, connection.id, saved.id, 'parse', 'completed', {
      ...found, charged: outcome.charged, objects: manifest.objects.length, fields: manifest.objects.reduce((n, o) => n + o.fields.length, 0), notes,
      written: { ...(found.written ?? {}), checkRounds: out.checkRounds, cannot: out.written.cannot, hosts: found.written?.hosts ?? [] }, rewritten: true,
    }, null);
    const rebuild = rebuilds.get(connection.id);
    if (rebuild !== undefined) rebuild.candidate = saved.id;
  }

  /**
   * D327, limit 8: the connector written from the system's own pages. The first page outlined as it
   * comes (its sign-in found there); then, signed in with the login set on the sandbox, the page it
   * lands on and those its menus lead to; each table there an object (pages.service.ts). Saved as a
   * version the sandbox moves to; the build then reads, tests and proposes it as any other.
   */
  async function explorePages(ctx: Call, connectionId: string, connection: ConnectionView, current: { id: string; version: string; manifest: Manifest },
    parse: ParseFindings, key: string): Promise<{ id: string; version: string; manifest: Manifest }> {
    const outline = async (signIn: BrowserStep[], urls: string[]) => (await deps.services.call(outlineBrowserPages, {
      params: { connectionId }, body: { signIn, urls, sampleRows: 10 },
    }, { ...ctx, timeoutMs: 270_000 })).pages;
    const seen = (pages: Awaited<ReturnType<typeof outline>>) => pages.flatMap((p) => (p.outline === null ? [] : [p.outline]));
    const first = await outline([], ['/']);
    if (seen(first).length === 0) {
      throw new AppError('source_unreachable', `the system's address did not load through the agent (${first[0]?.failure?.reason ?? 'no page'})`, {
        code: 'build.pages_unreachable', details: { reason: first[0]?.failure?.reason ?? 'none' },
      });
    }
    const address = parse.pages!.address;
    const signIn = signInFrom(seen(first), address);
    const steps = signIn?.steps ?? [];
    const landing = seen(await outline(steps, ['/']));
    const candidates = candidatePages(landing, address);
    const visited = candidates.length === 0 ? [] : await outline(steps, candidates.map((c) => c.path));
    const pages = [...landing, ...visited.flatMap((p, i) => (p.outline === null ? [] : [{ ...p.outline, linkText: candidates[i]?.text ?? '' }]))];
    const { objects, notes } = objectsFrom(pages, address);
    if (objects.length === 0) {
      throw new AppError('validation', 'no list of records was found on its pages: record a session in its pages instead (Connector code)', {
        code: 'build.pages_no_tables', details: { outlined: pages.length },
      });
    }
    const manifest = manifestFrom(current.manifest.identity, address, signIn, objects);
    const saved = await saveAndFollow(ctx, connectionId, connection.connectorId, manifest, derivedKey(key, 'pages'));
    await record(ctx, connectionId, saved.id, 'parse', 'completed', {
      ...parse, objects: objects.length, fields: objects.reduce((n, o) => n + o.fields.length, 0), notes: notes.slice(0, 100),
      pages: { address: parse.pages!.address, explored: true, outlined: pages.length, tables: objects.length, signIn: signIn === undefined ? 'none' : 'form', otp: signIn?.otp ?? false },
    }, null);
    return saved;
  }

  /** Probe, reconcile, conform and propose (spec 16.3), after the reply. */
  async function pipeline(ctx: Call, connectionId: string, key: string, signal: AbortSignal): Promise<void> {
    let stage: BuildStage = 'probe';
    let connection = await deps.services.call(getConnection, { params: { connectionId } }, ctx);
    // A live connection read again starts from the version its documentation was written as (D378): every object it
    // documented, those left out before read again with what has been fixed since.
    const rebuild = rebuilds.get(connectionId);
    let current = rebuild === undefined ? await manifestOf(ctx, connection) : await versionOf(ctx, connection, rebuild.candidate);
    try {
      let parse = parseOf(await rowsOf(ctx, connectionId));
      // D327, limit 8: a system's pages, seen through its agent once its login is set, written into its connector first.
      if (parse.pages !== undefined && !parse.pages.explored) {
        try {
          current = await explorePages(ctx, connectionId, connection, current, parse, key);
        } catch (error) {
          if (!isAppError(error)) throw error;
          await record(ctx, connectionId, current.id, 'probe', 'failed', { pages: true }, { code: error.code, message: error.message.slice(0, 500) });
          return;
        }
        parse = parseOf(await rowsOf(ctx, connectionId));
      }
      if (parse.described === true && current.manifest.protocol.kind === 'email') {
        await emailPipeline(ctx, connectionId, connection, current, parse.email);
        return;
      }
      if (parse.described === true) {
        await describedPipeline(ctx, connectionId, key, signal, connection, current, parse);
        return;
      }
      const draft = parse.draft!;

      // 1. Probe: each object read whole, through schema-inference.
      const rawProbe = async (forDraft: Draft, only: string[] | undefined, round: number) => {
        const compiled = compile(forDraft, current.manifest);
        const raw = { ...compiled.document, objects: compiled.document.objects.map((o) => rawObject(o.name, {
          method: 'GET', path: o.source.kind === 'rest' ? o.source.request.path : '/', query: o.source.kind === 'rest' ? o.source.request.query ?? {} : {}, headers: {},
        })) };
        current = await saveAndFollow(ctx, connectionId, connection.connectorId, raw, derivedKey(key, `raw${round}`));
        const out = await deps.services.call(inferConnection, {
          body: { connectionId, sampleSize: SAMPLE, ...(only === undefined ? {} : { objects: only }), ...sandboxed(connectionId) },
        }, ctx);
        return { compiled, out };
      };
      const { compiled, out } = await rawProbe(draft, undefined, 1);
      if (out.schema.objects.length === 0) {
        await record(ctx, connectionId, current.id, 'probe', 'failed', { probeRunId: out.probeRunId }, { code: out.failures[0]?.code ?? 'build.probe_empty', failures: out.failures });
        return;
      }
      if (signal.aborted) return;

      // 2. Reconcile: what the specification documented against what the source returned.
      stage = 'reconcile';
      const observed = new Map<string, InferredObject>(out.schema.objects.map((o) => [o.object, o]));
      const failures = out.failures;
      const rounds = 0;
      const findings: ReconcileFindings[] = [];
      const dropped: { object: string; reason: string }[] = failures.map((f) => ({ object: f.object, reason: f.code }));
      const reconciled = draft.objects.flatMap((o, i) => {
        const name = compiled.names[i];
        const seen = name === null || name === undefined ? undefined : observed.get(name);
        if (seen === undefined) return [];
        const result = reconcileObject(o, seen);
        findings.push(result.findings);
        if (result.object === undefined) dropped.push({ object: name!, reason: 'no_identifier' });
        return result.object === undefined ? [] : [result.object];
      });
      let final: Draft = { ...draft, objects: reconciled };
      if (final.objects.length === 0) {
        await record(ctx, connectionId, current.id, 'reconcile', 'failed', { objects: findings, dropped, rounds }, { code: 'build.nothing_reconciled' });
        return;
      }
      current = await saveAndFollow(ctx, connectionId, connection.connectorId, compile(final, current.manifest).document, derivedKey(key, 'reconciled'));
      // Every object of the version must read; one that does not is left out and named.
      const unreadable: string[] = [];
      for (const o of current.manifest.objects) {
        try {
          await deps.services.call(readObject, { body: { connectionId, reason: 'probe', step: { object: o.name, limit: VERIFY_ROWS }, ...sandboxed(connectionId) } }, ctx);
        } catch (error) {
          if (!isAppError(error)) throw error;
          unreadable.push(o.name);
          const said = typeof error.details['said'] === 'string' ? error.details['said'] : '';
          dropped.push({ object: o.name, reason: scopesNamed(said, connection.scopesLeftOut).length > 0 ? SCOPE_LEFT_OUT : error.code });
        }
      }
      if (unreadable.length > 0) {
        const names = compile(final, current.manifest).names;
        final = { ...final, objects: final.objects.filter((_, i) => !unreadable.includes(names[i] ?? '')) };
        if (final.objects.length === 0) {
          await record(ctx, connectionId, current.id, 'reconcile', 'failed', { objects: findings, dropped, rounds }, { code: 'build.nothing_reads' });
          return;
        }
        current = await saveAndFollow(ctx, connectionId, connection.connectorId, compile(final, current.manifest).document, derivedKey(key, 'readable'));
      }
      await record(ctx, connectionId, current.id, 'reconcile', 'completed', { objects: findings, dropped, rounds, draft: final }, null);
      if (signal.aborted) return;

      // 3. Conform: the suite, and again without any pushdown that failed it.
      stage = 'conform';
      // A live connection read again stays live while its candidate is tested (D378).
      if (!rebuilds.has(connectionId)) connection = await toProbing(deps.services, ctx, await deps.services.call(getConnection, { params: { connectionId } }, ctx));
      let run = await waitForRun(ctx, (await deps.services.call(startConformanceRun, { body: { connectionId, trigger: 'build', ...sandboxed(connectionId) } },
        { ...ctx, idempotencyKey: derivedKey(key, 'conform1') })).id, signal);
      const removed = run.gate.failingOperators;
      if (removed.length > 0) {
        const names = compile(final, current.manifest).names;
        final = { ...final, objects: final.objects.map((o, i) => ({
          ...o, filters: o.filters.filter((f) => !removed.some((r) => r.object === names[i] && r.op === 'eq' && r.field === f.field)),
        })) };
        current = await saveAndFollow(ctx, connectionId, connection.connectorId, compile(final, current.manifest).document, derivedKey(key, 'conformed'));
        run = await waitForRun(ctx, (await deps.services.call(startConformanceRun, { body: { connectionId, trigger: 'build', ...sandboxed(connectionId) } },
          { ...ctx, idempotencyKey: derivedKey(key, 'conform2') })).id, signal);
      }
      const conform = {
        runId: run.id, verified: run.gate.verified, passed: run.passedCount, failed: run.failedCount, failedClasses: run.gate.failedClasses, removed,
      };
      if (!run.gate.verified) {
        await record(ctx, connectionId, current.id, 'conform', 'failed', conform, { code: 'build.conformance_failed', classes: run.gate.failedClasses });
        return;
      }
      await record(ctx, connectionId, current.id, 'conform', 'completed', conform, null);
      await applyRebuild(ctx, connectionId, current.id);

      // 4. Propose mapping.
      stage = 'propose_mapping';
      const proposals = proposeMapping(current.manifest.objects, [...observed.values()]);
      await record(ctx, connectionId, current.id, 'propose_mapping', 'completed', { proposals }, null);
    } catch (error) {
      const code = isAppError(error) ? error.code : 'build.internal';
      deps.logger.failure('a build stage failed', error, { event: 'build.stage_failed', resourceId: connectionId, outcome: stage });
      await record(ctx, connectionId, current.id, stage, 'failed', null, { code }).catch(() => undefined);
    }
  }

  /**
   * The pipeline for a typed description (WSDL, GraphQL, OData $metadata): the description is
   * the record of structure, so the probe reads each object as declared (a sample), an object
   * that does not read is left out and named, conformance runs and removes what fails as for
   * REST, and the mapping is proposed from the declared fields and links, weighed by how often
   * each was filled.
   */
  async function describedPipeline(ctx: Call, connectionId: string, key: string, signal: AbortSignal, connection: ConnectionView,
    start: { id: string; version: string; manifest: Manifest }, parse: ParseFindings): Promise<void> {
    let stage: BuildStage = 'probe';
    let current = start;
    try {
      const readAll = async (manifest: Manifest) => {
        const observed: InferredObject[] = [];
        // D434: reason scope_left_out, with the scopes: it needs one the connection connects without, as its person chose.
        const dropped: { object: string; reason: string; status?: number; said?: string; scopes?: string[] }[] = [];
        const probed: { object: string; sampled: number; filled: Record<string, number> }[] = [];
        // Objects the system would not give yet (it said to slow down, or held the request): not
        // the connector's fault, so tried again once, slower, and if still refused kept, not
        // dropped or sent to be corrected (the UI walkthrough: data.police.uk).
        const slow: { object: string; reason: string }[] = [];
        const readOne = async (o: Manifest['objects'][number]) => {
          const out = await deps.services.call(readObject, { body: { connectionId, reason: 'probe', step: { object: o.name, limit: SAMPLE }, ...sandboxed(connectionId) } }, ctx);
          const filled = Object.fromEntries(o.fields.map((f) => [f.name, out.rows.filter((r) => r[f.name] !== null && r[f.name] !== undefined).length]));
          probed.push({ object: o.name, sampled: out.rows.length, filled });
          observed.push(asObserved(o, out.rows.length, filled));
        };
        const later: Manifest['objects'][number][] = [];
        for (const o of manifest.objects) {
          try {
            await readOne(o);
          } catch (error) {
            if (!isAppError(error)) throw error;
            if (TRANSIENT_READ_FAILURES.has(error.code)) {
              later.push(o);
              continue;
            }
            const status = Number(error.details['status']);
            // D431: what the system said when it refused the sign-in, kept short and safe.
            const said = typeof error.details['said'] === 'string' ? error.details['said'] : undefined;
            const needs = said === undefined ? [] : scopesNamed(said, connection.scopesLeftOut);
            dropped.push({
              object: o.name, reason: needs.length > 0 ? SCOPE_LEFT_OUT : error.code, ...(Number.isInteger(status) && status > 0 ? { status } : {}),
              ...(said === undefined ? {} : { said }), ...(needs.length > 0 ? { scopes: needs } : {}),
            });
          }
        }
        for (const o of later) {
          if (signal.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, SLOW_RETRY_PAUSE_MS));
          try {
            await readOne(o);
          } catch (error) {
            if (!isAppError(error)) throw error;
            if (TRANSIENT_READ_FAILURES.has(error.code)) slow.push({ object: o.name, reason: error.code });
            else dropped.push({ object: o.name, reason: error.code });
          }
        }
        return { observed, dropped, probed, slow };
      };
      let { observed, dropped, probed, slow } = await readAll(current.manifest);
      // D364: a manifest the model wrote is corrected from what reading it found, a few rounds at most. D429: never the same
      // failure twice (a round that leaves the same objects failing the same way ends it), and never a refused sign-in,
      // which is the person's to put right, not the connector's.
      let rounds = 0;
      let failedBefore = '';
      for (;;) {
        const empty = probed.filter((p) => p.sampled === 0).map((p) => p.object);
        // An object most of whose fields were empty in every record read is reading from the wrong place (a list of identifiers, say).
        const sparse = probed.flatMap((p) => {
          const unfilled = Object.entries(p.filled).filter(([, n]) => n === 0).map(([f]) => f);
          return p.sampled > 0 && unfilled.length >= 2 && unfilled.length * 2 >= Object.keys(p.filled).length ? [{ object: p.object, sampled: p.sampled, unfilled }] : [];
        });
        // Left out by the person's choice (D434): not the connector's to correct.
        const toCorrect = dropped.filter((d) => d.reason !== SCOPE_LEFT_OUT);
        if (parse.written === undefined || (toCorrect.length === 0 && empty.length === 0 && sparse.length === 0) || rounds >= maxRounds || signal.aborted) break;
        if (probed.length === 0 && toCorrect.length > 0 && toCorrect.every(signInRefused)) break;
        const failing = JSON.stringify([dropped.map((d) => `${d.object}:${d.reason}:${d.status ?? ''}`).sort(), [...empty].sort(), sparse.map((x) => `${x.object}:${x.unfilled.length}`).sort()]);
        if (failing === failedBefore) break;
        failedBefore = failing;
        await record(ctx, connectionId, current.id, 'probe', 'completed', { objects: probed, dropped, empty, sparse, slow, described: true, round: rounds + 1, correcting: true }, null);
        rounds += 1;
        const corrected = await repair(ctx, connectionId, connection, current, parse, { dropped: toCorrect, empty, sparse }, key, rounds);
        if (corrected === undefined) break;
        current = corrected;
        ({ observed, dropped, probed, slow } = await readAll(current.manifest));
      }
      if (probed.length === 0) {
        // D429: every object refused for its sign-in: the keys or sign-in given are wrong, which only the person can change.
        const toCorrect = dropped.filter((d) => d.reason !== SCOPE_LEFT_OUT);
        const refused = toCorrect.length > 0 && toCorrect.every(signInRefused);
        // D431: unless what the system said makes it the connector's (a scope it needed and was not asked for, one it no
        // longer has): then it is corrected, and the person signs in again.
        const chosenWay = manifestForConnection(current.manifest, connection).auth;
        const blamed = refused ? toCorrect.find((d) => d.said !== undefined && signInFault({ said: d.said, status: d.status, asked: chosenWay.scopes }).whose === 'connector') : undefined;
        if (blamed !== undefined && parse.written !== undefined) {
          const out = await correctSignIn(ctx, connection, { said: blamed.said! }, derivedKey(key, 'probe'));
          if (out.corrected) return;
        }
        await record(ctx, connectionId, current.id, 'probe', 'failed', { dropped, slow, described: true, rounds },
          { code: refused ? 'build.sign_in_refused' : toCorrect.length === 0 && dropped.length > 0 ? 'build.all_left_out' : 'build.probe_empty', failures: [...dropped, ...slow] });
        return;
      }
      await record(ctx, connectionId, current.id, 'probe', 'completed', { objects: probed, dropped, slow, described: true, rounds }, null);
      if (signal.aborted) return;

      stage = 'reconcile';
      if (dropped.length > 0) {
        // Kept: what was read, and what the system would not give yet (it is read again when the tests run).
        const keep = new Set([...probed.map((p) => p.object), ...slow.map((x) => x.object)]);
        current = await saveAndFollow(ctx, connectionId, connection.connectorId, {
          ...current.manifest,
          objects: current.manifest.objects.filter((o) => keep.has(o.name)).map((o) => ({ ...o, relationships: o.relationships.filter((r) => keep.has(r.targetObject)) })),
        }, derivedKey(key, 'readable'));
      }
      await record(ctx, connectionId, current.id, 'reconcile', 'completed', { dropped, rounds, described: true }, null);
      if (signal.aborted) return;

      stage = 'conform';
      // A live connection read again stays live while its candidate is tested (D378).
      if (!rebuilds.has(connectionId)) connection = await toProbing(deps.services, ctx, await deps.services.call(getConnection, { params: { connectionId } }, ctx));
      let run = await waitForRun(ctx, (await deps.services.call(startConformanceRun, { body: { connectionId, trigger: 'build', ...sandboxed(connectionId) } },
        { ...ctx, idempotencyKey: derivedKey(key, 'conform1') })).id, signal);
      const removed = run.gate.failingOperators;
      if (removed.length > 0) {
        current = await saveAndFollow(ctx, connectionId, connection.connectorId, {
          ...current.manifest,
          objects: current.manifest.objects.map((o) => ({
            ...o,
            pushdown: {
              ...o.pushdown,
              filters: o.pushdown.filters.map((f) => ({ ...f, ops: f.ops.filter((op) => !removed.some((r) => r.object === o.name && r.field === f.field && r.op === op)) }))
                .filter((f) => f.ops.length > 0),
            },
          })),
        }, derivedKey(key, 'conformed'));
        run = await waitForRun(ctx, (await deps.services.call(startConformanceRun, { body: { connectionId, trigger: 'build', ...sandboxed(connectionId) } },
          { ...ctx, idempotencyKey: derivedKey(key, 'conform2') })).id, signal);
      }
      // D429 (Tommy: "if a test fails it needs to automatically investigate why and make fixes"): the tests that still
      // fail go to the model with what each found and the documentation's parts for those objects; its correction is
      // tested again. A round that fails the same tests the same way, or changes nothing, ends it; so does a refused
      // sign-in, which is the person's to put right. Never the same test run again on the same connector.
      let fixes = 0;
      let testsFailedBefore = '';
      while (!run.gate.verified && parse.written !== undefined && fixes < maxRounds && !signal.aborted) {
        const failing = run.tests.filter((t) => t.outcome === 'failed' && t.class !== 'filter_pushdown' && t.id !== 'suite.completed');
        const signature = failing.map((t) => `${t.id}:${t.reason ?? ''}`).sort().join('|');
        if (failing.length === 0 || signature === testsFailedBefore || failing.every((t) => signInRefused({ reason: t.reason ?? '' }))) break;
        testsFailedBefore = signature;
        fixes += 1;
        await record(ctx, connectionId, current.id, 'conform', 'failed', {
          runId: run.id, verified: false, passed: run.passedCount, failed: run.failedCount, failedClasses: run.gate.failedClasses, removed, correcting: true, round: fixes,
        }, { code: 'build.conformance_failed', classes: run.gate.failedClasses });
        const corrected = await repair(ctx, connectionId, connection, current, parse, { dropped: [], empty: [], sparse: [], tests: failing }, key, 10 + fixes);
        if (corrected === undefined) break;
        current = corrected;
        run = await waitForRun(ctx, (await deps.services.call(startConformanceRun, { body: { connectionId, trigger: 'build', ...sandboxed(connectionId) } },
          { ...ctx, idempotencyKey: derivedKey(key, `conform-fix${fixes}`) })).id, signal);
      }
      const conform = { runId: run.id, verified: run.gate.verified, passed: run.passedCount, failed: run.failedCount, failedClasses: run.gate.failedClasses, removed, fixes };
      if (!run.gate.verified) {
        const refused = run.tests.some((t) => t.outcome === 'failed') && run.tests.filter((t) => t.outcome === 'failed' && t.class !== 'filter_pushdown')
          .every((t) => signInRefused({ reason: t.reason ?? '' }));
        await record(ctx, connectionId, current.id, 'conform', 'failed', conform, { code: refused ? 'build.sign_in_refused' : 'build.conformance_failed', classes: run.gate.failedClasses });
        return;
      }
      await record(ctx, connectionId, current.id, 'conform', 'completed', conform, null);
      await applyRebuild(ctx, connectionId, current.id);

      stage = 'propose_mapping';
      const proposals = proposeMapping(current.manifest.objects, observed.filter((o) => current.manifest.objects.some((x) => x.name === o.object)));
      await record(ctx, connectionId, current.id, 'propose_mapping', 'completed', { proposals }, null);
    } catch (error) {
      const code = isAppError(error) ? error.code : 'build.internal';
      deps.logger.failure('a build stage failed', error, { event: 'build.stage_failed', resourceId: connectionId, outcome: stage });
      await record(ctx, connectionId, current.id, stage, 'failed', null, { code }).catch(() => undefined);
    }
  }

  /**
   * Email fallback's pipeline (spec 14.4): nothing is read, so the probe and conformance do not
   * apply and say so; the rules were tried on the samples at draft (counts in the parse), and
   * the mapping is proposed from the fields, weighed by how often each was extracted.
   */
  async function emailPipeline(ctx: Call, connectionId: string, connection: ConnectionView, current: { id: string; manifest: Manifest },
    counts: EmailDraftCounts | undefined): Promise<void> {
    let stage: BuildStage = 'probe';
    try {
      await record(ctx, connectionId, current.id, 'probe', 'completed', { applicable: false, reason: 'email_reads_nothing', samples: counts?.samples ?? 0, matched: counts?.matched ?? 0 }, null);
      stage = 'reconcile';
      await record(ctx, connectionId, current.id, 'reconcile', 'completed', { dropped: [], rounds: 0, described: true }, null);
      stage = 'conform';
      await toProbing(deps.services, ctx, await deps.services.call(getConnection, { params: { connectionId } }, ctx));
      await record(ctx, connectionId, current.id, 'conform', 'completed', { applicable: false, reason: 'email_reads_nothing' }, null);
      stage = 'propose_mapping';
      const observed = current.manifest.objects.map((o) => asObserved(o, counts?.matched ?? 0,
        Object.fromEntries((counts?.fields ?? []).map((f) => [f.field, f.extracted]))));
      await record(ctx, connectionId, current.id, 'propose_mapping', 'completed', { proposals: proposeMapping(current.manifest.objects, observed) }, null);
    } catch (error) {
      const code = isAppError(error) ? error.code : 'build.internal';
      deps.logger.failure('a build stage failed', error, { event: 'build.stage_failed', resourceId: connectionId, outcome: stage });
      await record(ctx, connectionId, current.id, stage, 'failed', null, { code }).catch(() => undefined);
    }
    void connection;
  }

  async function view(ctx: Context | Call, connection: ConnectionView): Promise<BuildView> {
    const [rows, version] = await Promise.all([
      rowsOf(ctx, connection.id),
      deps.services.call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, call(ctx)),
    ]);
    const last = rows.at(-1);
    const latest = (stage: BuildStage) => [...rows].reverse().find((r) => r.stage === stage && r.status === 'completed');
    const proposals = mappingProposal.array().safeParse((latest('propose_mapping')?.findings as { proposals?: unknown } | null)?.proposals);
    const conform = [...rows].reverse().find((r) => r.stage === 'conform')?.findings as { runId?: string } | null | undefined;
    const fresh = (r: ProbeRun) => r.status === 'running' && Date.now() - Date.parse(r.startedAt) < STALE_MS;
    return {
      connectorId: connection.connectorId, connectionId: connection.id, connectionStatus: connection.status,
      manifest: { id: version.id, version: version.version },
      stage: last?.stage ?? 'parse', status: last?.status ?? 'running',
      running: rows.some(fresh) || await building(ctx, connection.id),
      stages: rows.map((r) => {
        const { documentation: _documentation, ...findings } = (r.findings ?? {}) as Record<string, unknown>;
        return {
          stage: r.stage, status: r.status, startedAt: r.startedAt, completedAt: r.completedAt,
          findings: (r.findings === null ? null : findings) as never, errors: (r.errors ?? null) as never,
        };
      }),
      proposals: proposals.success ? proposals.data : [],
      conformanceRunId: conform?.runId ?? null,
    };
  }

  async function load(ctx: Context, connectionId: string, reader: 'member' | 'member_or_principal' = 'member'): Promise<ConnectionView> {
    // An AI FDE's Integration principal reads, drafts and probes a build (51.4); confirming stays a person's.
    if (reader === 'member' || ctx.request.servicePrincipalId === undefined) member(ctx);
    const connection = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
    await mayBuild(ctx, connection);
    return connection;
  }

  /**
   * D364: the model's manifest as Silo will hold it: the identity the person gave, their base URL
   * where they gave one, and no writes (D440: those are written after, from the pages about them). Checked as the registry
   * checks a save: the schema, every expression compiled for its block, the protocol's rules.
   */
  function prepare(written: WrittenManifest, input: { name: string; provider: string; baseUrl?: string | undefined }, guides: Written['connectGuides'] = [],
    salvage = false)
    : { manifest: Manifest; salvaged?: number } | { issues: string[] } {
    const { document: doc, issues: shapeIssues } = toManifestDocument(written, { name: input.name, provider: input.provider, version: RELEASE });
    if (shapeIssues.length > 0) return { issues: shapeIssues };
    if (input.baseUrl !== undefined) doc['transport'] = { viaAgent: false, baseUrl: input.baseUrl };
    // D367: the connect guide, its own key in the answer; a step's address kept only where it is an https page. D430: each
    // way of signing in its own, by name (a single way's guide whatever it names).
    const guideOf = (way: string, only: boolean) => {
      const guide = guides.find((g) => g.way.trim() === way) ?? (only ? guides[0] : undefined);
      const steps = (guide?.steps ?? []).filter((g) => g.title.trim() !== '' && g.detail.trim() !== '').slice(0, 12)
        .map((g) => ({ title: g.title.trim().slice(0, 200), detail: g.detail.trim().slice(0, 2_000), ...(g.url !== null && /^https:\/\/[^\s]+$/.test(g.url) && URL.canParse(g.url) && g.url.length <= 2_000 ? { url: g.url } : {}) }));
      return steps.length === 0 ? undefined : { steps, ...(guide?.source != null && URL.canParse(guide.source) ? { source: guide.source } : {}) };
    };
    const options = doc['authOptions'] as Record<string, unknown>[] | undefined;
    for (const o of options ?? []) {
      const guide = guideOf(String(o['name']), false);
      if (guide !== undefined) o['connectGuide'] = guide;
    }
    const first = options === undefined ? guideOf(written.auth[0]!.name.trim(), true) : options[0]!['connectGuide'];
    if (first !== undefined) doc['connectGuide'] = first;
    let { manifest, issues } = fullIssues(doc);
    // D371: once its corrections are spent, what still fails in an optional part (a filter or sort
    // the system would do, a rule naming an error, a link between objects) is left out, and the
    // connector kept: Silo filters, sorts and classifies itself where the system does not.
    let salvaged = 0;
    for (let round = 0; salvage && manifest === undefined && round < 3; round++) {
      const removed = withoutFailingOptions(doc, issues.map((i) => i.path));
      if (removed === 0) break;
      salvaged += removed;
      ({ manifest, issues } = fullIssues(doc));
    }
    return manifest !== undefined ? { manifest, ...(salvaged > 0 ? { salvaged } : {}) } : { issues: issues.slice(0, 60).map((i) => `${i.path}: ${i.message}`) };
  }

  /**
   * D364: a manifest from the model, checked; one that fails its checks goes back with them, at
   * most CHECK_ROUNDS times. Undefined manifest: the model wrote none (it asks to read further
   * pages, or says what cannot be connected).
   */
  async function writeChecked(ctx: Context | Call, input: { name: string; provider?: string | undefined; baseUrl?: string | undefined }, documentation: readonly Page[],
    feedback?: Feedback, say: Say = silent)
    : Promise<{ manifest: Manifest | undefined; written: Written; checkRounds: number }> {
    let told = feedback;
    // D429: the last manifest it wrote that failed only its checks: kept, its failing optional parts left out, when the
    // corrections are spent, rather than nothing (an answer refused for its shape is never all there is).
    let last: { written: Written; issues: string[] } | undefined;
    const maker = (w: Written) => input.provider ?? (w.maker?.trim() || input.name);
    const salvage = async (round: number) => {
      if (last === undefined || last.written.manifest === null) return undefined;
      const kept = prepare(last.written.manifest, { ...input, provider: maker(last.written) }, last.written.connectGuides, true);
      if (!('manifest' in kept)) return undefined;
      await say(`Left out ${kept.salvaged === 1 ? 'a part' : `${kept.salvaged ?? 0} parts`} it could not get right (filtering or error rules the system would do); Silo does those itself`);
      return { manifest: kept.manifest, written: last.written, checkRounds: round };
    };
    for (let round = 0; ; round++) {
      let written: Written;
      try {
        ({ written } = await writeManifest(deps.services, call(ctx), { system: input.name, documentation, feedback: told }));
      } catch (error) {
        if (!isAppError(error) || error.code !== 'model.output_invalid') throw error;
        if (round >= CHECK_ROUNDS) {
          const kept = await salvage(round);
          if (kept !== undefined) return kept;
          throw error;
        }
        // D429: never asked again blind: it is told why its answer was refused (where it left the shape, or that it was
        // cut off), with what it was told before.
        const cut = error.details['finish'] === 'length';
        const where = String(error.details['first'] ?? '').slice(0, 200);
        await say(cut ? 'Its answer was cut off before the end; asking for a shorter one' : `Its answer was not in the shape asked for${where !== '' ? ` (at ${where})` : ''}; telling it where, and asking again`);
        told = {
          manifest: last?.written.manifest != null ? JSON.stringify(last.written.manifest) : feedback?.manifest ?? '',
          heading: 'Why your last answer was refused',
          found: [
            cut ? 'It was cut off before the end. Write the connector again, shorter: the most important objects first, fewer fields each, no notes.'
              : `It was not in the shape your answer's schema gives${where !== '' ? `; the first place it left it: ${where}` : ''}. Answer again in exactly that shape.`,
            ...(last?.issues ?? []).map((i) => `The manifest before it also failed this check: ${i}`),
            // What it was asked to correct in the first place stays in front of it.
            ...(feedback === undefined ? [] : [`What you were asked to correct (${feedback.heading.toLowerCase()}):`, ...feedback.found]),
          ],
        };
        continue;
      }
      if (written.manifest === null) return { manifest: undefined, written, checkRounds: round };
      // The maker the person named, else as the documentation names it (D368).
      const prepared = prepare(written.manifest, { ...input, provider: maker(written) }, written.connectGuides);
      if ('manifest' in prepared) return { manifest: prepared.manifest, written, checkRounds: round };
      last = { written, issues: prepared.issues };
      if (round < CHECK_ROUNDS) await say(`It fails ${prepared.issues.length === 1 ? 'a check' : `${prepared.issues.length} checks`}; asking for a correction (${prepared.issues[0]!.slice(0, 160)})`);
      if (round >= CHECK_ROUNDS) {
        // D371: its optional parts that still fail are left out, rather than the connector refused.
        const kept = await salvage(round);
        if (kept !== undefined) return kept;
        // The checks it still fails, by manifest path: what the person, or the next build, needs to see. No value is in them.
        throw new AppError('validation', `the written connector still fails ${prepared.issues.length === 1 ? 'a check' : `${prepared.issues.length} checks`}: ${prepared.issues.slice(0, 3).join('; ').slice(0, 600)}`, {
          code: 'build.written_invalid', details: { stage: 'parse', issues: prepared.issues.length, failed: prepared.issues.slice(0, 10).join('\n').slice(0, 2_000) },
        });
      }
      told = { manifest: JSON.stringify(written.manifest), heading: 'The checks it failed', found: prepared.issues };
    }
  }

  /** D364: the origins a manifest sends requests and sign-in to, for the person to check before giving a secret (D430: by any way it offers). */
  const hostsOf = (manifest: Manifest): string[] => [...new Set([manifest.transport.baseUrl,
    ...[manifest.auth, ...(manifest.authOptions ?? []).map((o) => o.auth)].flatMap((a) => Object.values(a.endpoints ?? {}))]
    .flatMap((u) => { try { return u === undefined ? [] : [new URL(u.replaceAll(/\{params\.[a-z0-9_]+\}/g, 'tenant')).origin]; } catch { return []; } }))];

  /**
   * D368: a documentation section read whole: from the page given, every page it links to under
   * the same section (sectionOf), and theirs, a few at a time through the cell's egress, up to
   * SECTION_PAGES. Each page's main content, headings and links (documentation.service readPage).
   */
  async function readSection(ctx: Context, first: ReadPage, say: Say): Promise<{ address: string; pages: ReadPage[] }> {
    // D429: a page whose own links sit beneath it (a reference at /api linking /api/customers, /api/orders…) is its own
    // section, not its site's (which would read the guides, the blog and the rest before the reference).
    const own = `${first.url.replace(/\/+$/, '')}/`;
    const address = first.links.filter((l) => l.startsWith(own)).length >= 3 ? own : sectionOf(first.url);
    const seen = new Set<string>([first.url]);
    const queue: string[] = [];
    const add = (links: readonly string[]) => {
      for (const link of links) {
        if (link.startsWith(address) && !seen.has(link)) {
          seen.add(link);
          queue.push(link);
        }
      }
    };
    add(first.links);
    const pages = [first];
    await say(`Its section, ${address}, links ${queue.length} more pages: reading every one`);
    let told = 0;
    // Pages the site would not give, tried again once, one at a time, after the rest.
    const refused: string[] = [];
    const fetchPage = async (url: string) => {
      try {
        const r = await deps.services.call(fetchDocument, { body: { url, prefer: 'page' } }, call(ctx));
        return r.outcome === 'fetched' ? readPage(r.text, r.contentType, r.url) : undefined;
      } catch (error) {
        if (!isAppError(error)) throw error;
        return null;
      }
    };
    const keep = (page: ReadPage) => {
      seen.add(page.url);
      pages.push(page);
      add(page.links);
    };
    while (queue.length > 0 && pages.length < SECTION_PAGES) {
      const batch = queue.splice(0, Math.min(SECTION_WIDTH, SECTION_PAGES - pages.length));
      const got = await Promise.all(batch.map(fetchPage));
      got.forEach((page, i) => {
        if (page === null) refused.push(batch[i]!);
        else if (page !== undefined) keep(page);
      });
      if (queue.length === 0 && refused.length > 0 && pages.length < SECTION_PAGES) {
        for (const url of refused.splice(0)) {
          const page = await fetchPage(url);
          if (page === null) refused.push(url);
          else if (page !== undefined) keep(page);
          if (pages.length >= SECTION_PAGES) break;
        }
        break;
      }
      if (pages.length - told >= 25) {
        told = pages.length;
        await say(`Read ${pages.length} pages${queue.length > 0 ? `, ${queue.length} to go` : ''}`);
      }
    }
    await say(`Read ${pages.length} pages of its documentation${queue.length > 0 ? ` (the first ${SECTION_PAGES}; ${queue.length} more not read)` : ''}`
      + `${refused.length > 0 ? `; ${refused.length} ${refused.length === 1 ? 'page' : 'pages'} the site would not give, so the connector may miss what ${refused.length === 1 ? 'it describes' : 'they describe'}` : ''}`);
    return { address, pages };
  }

  /**
   * D371: the steps a person takes at the provider before connecting, written again from the
   * provider's own setup pages: those the documentation read links to whose addresses are about
   * signing in, apps, credentials, keys or consent (outside its section too: a provider keeps
   * them apart from an API's reference), and the like pages they link to. The model writes from
   * those pages only, citing one for each step; a step citing any other address keeps no
   * address. Where none is found, or the model writes none, the guide written with the
   * connector stays, and so does it on any failure here: a guide never stops a draft.
   */
  async function guideFromSetupPages(ctx: Context, system: string, manifest: Manifest, pages: readonly ReadPage[], say: Say): Promise<{ manifest: Manifest; pages: ReadPage[] }> {
    // D430: each way of signing in its own steps, from the same pages.
    const ways = manifest.authOptions ?? [{ name: 'sign_in', label: 'Sign in', about: '', auth: manifest.auth, ...(manifest.connectGuide === undefined ? {} : { connectGuide: manifest.connectGuide }) }];
    if (ways.every((w) => w.auth.strategy === 'none') || manifest.transport.viaAgent) return { manifest, pages: [] };
    const byUrl = new Map(pages.map((p) => [p.url, p]));
    const score = new Map<string, number>();
    const consider = (url: string) => {
      let at: URL;
      try {
        at = new URL(url);
      } catch {
        return;
      }
      const path = at.pathname;
      if (!SETUP_PATH.test(path) || (/\/reference(\/|$)/i.test(path) && !STRONG_SETUP.test(path))) return;
      score.set(url, (score.get(url) ?? 0) + 1 + (STRONG_SETUP.test(path) ? 2 : 0));
    };
    for (const p of pages) {
      consider(p.url);
      for (const link of p.links) consider(link);
    }
    if (score.size === 0) return { manifest, pages: [] };
    const provider = manifest.identity.provider;
    const fetchPage = async (url: string): Promise<ReadPage | undefined> => byUrl.get(url) ?? pageAt(ctx, url);
    const seen = new Set<string>();
    const got: ReadPage[] = [];
    const readAll = async (urls: readonly string[]) => {
      for (let i = 0; i < urls.length && got.length < GUIDE_PAGES; i += SECTION_WIDTH) {
        const batch = urls.slice(i, i + SECTION_WIDTH).filter((u) => !seen.has(u));
        for (const u of batch) seen.add(u);
        for (const page of await Promise.all(batch.map(fetchPage))) if (page !== undefined && got.length < GUIDE_PAGES) got.push(page);
      }
    };
    const first = [...score].sort((a, b) => b[1] - a[1]).map(([u]) => u).slice(0, Math.ceil(GUIDE_PAGES / 2));
    await say(`Reading ${provider}'s setup pages, to write what you do there before connecting`);
    await readAll(first);
    // The setup pages they lead on to (a page on credentials links to the one on the consent screen first, say), the surest first.
    const onward = [...new Set(got.flatMap((p) => p.links))].filter((u) => !seen.has(u) && SETUP_PATH.test(new URL(u).pathname));
    await readAll([...onward.filter((u) => STRONG_SETUP.test(new URL(u).pathname)), ...onward.filter((u) => !STRONG_SETUP.test(new URL(u).pathname))]);
    if (got.length === 0) return { manifest, pages: got };
    // Within the model gateway's request bound: the surest pages first, each cut to a length, until the budget is spent.
    const given: ReadPage[] = [];
    let budget = GUIDE_CHARS;
    for (const p of [...got].sort((a, b) => Number(STRONG_SETUP.test(new URL(b.url).pathname)) - Number(STRONG_SETUP.test(new URL(a.url).pathname)))) {
      // Its links to other sites, by their words: where a step is done (a provider's console page).
      const away = p.away.length === 0 ? '' : `\n\nLinks on this page to where things are done: ${p.away.map((a) => `"${a.text}" ${a.url}`).join('; ')}`;
      const room = Math.min(GUIDE_PAGE_CHARS, budget);
      if (room < 500) break;
      const text = (p.text.slice(0, room) + away).slice(0, room + 4_000);
      given.push({ ...p, text });
      budget -= text.length;
    }
    if (given.length === 0) return { manifest, pages: got };
    // A step links to a page it was given, or to where one of them says the step is done.
    const cited = new Set([...given.map((p) => p.url), ...given.flatMap((p) => p.away.map((a) => a.url))]);
    const several = ways.length > 1;
    const written = await Promise.all(ways.map(async (way): Promise<ConnectGuide | undefined> => {
      if (way.auth.strategy === 'none') return undefined;
      const named = several ? ` (${way.label})` : '';
      try {
        const auth = way.auth;
        const borrowed = scopesToMake(manifest, auth);
        const signsIn = [
          several ? `The way of signing in these steps are for: ${way.label}. ${way.about}` : '',
          `It signs in by ${auth.strategy.replaceAll('_', ' ')}.`,
          auth.scopes.length > 0 ? `The scopes it asks for: ${auth.scopes.join(' ')}; write {silo.scopes} for them.`
            : borrowed.length > 0 ? `It asks no scopes itself: what the person makes at the provider for it is given the scopes the other ways ask for, which Silo fills in for {silo.scopes}: ${borrowed.join(' ')}.` : '',
          auth.endpoints?.authorise !== undefined ? `The person signs in at ${auth.endpoints.authorise}.` : '',
          auth.fields.length > 0 ? `What the person gives Silo: ${auth.fields.map((f) => f.label).join(', ')}.` : '',
        ].filter(Boolean).join('\n');
        const guide = await writeGuide(deps.services, call(ctx), { system, provider, signsIn, documentation: packed(given) });
        const steps = guide.steps.filter((g) => g.title.trim() !== '' && g.detail.trim() !== '').slice(0, 12).map((g) => {
          // As given (a console link keeps the query that names the API), else without its query.
          const exact = g.url?.trim();
          const url = exact !== undefined && cited.has(exact) ? exact : exact?.replace(/[?#].*$/, '');
          return { title: g.title.trim().slice(0, 200), detail: g.detail.trim().slice(0, 2_000), ...(url !== undefined && cited.has(url) && url.startsWith('https://') ? { url } : {}) };
        });
        if (steps.length === 0) {
          await say(`Its setup pages did not say what to do at ${provider}${named}${guide.missing !== null ? ` (${guide.missing.slice(0, 200)})` : ''}; keeping the steps written with the connector`);
          return undefined;
        }
        const source = guide.source?.replace(/[?#].*$/, '');
        const parsed = connectGuide.safeParse({ steps, ...(source !== undefined && cited.has(source) ? { source } : {}) });
        if (!parsed.success) return undefined;
        await say(`Wrote ${steps.length === 1 ? 'the step' : `${steps.length} steps`} you take at ${provider}${named}, each from its setup pages (${got.length} read)`);
        return parsed.data;
      } catch (error) {
        if (!isAppError(error)) throw error;
        deps.logger.failure('the guide from setup pages was not written', error, { event: 'build.guide_failed' });
        await say(`Could not write the steps from ${provider}'s setup pages${named}; keeping the ones written with the connector`);
        return undefined;
      }
    }));
    if (written.every((g) => g === undefined)) return { manifest, pages: got };
    if (manifest.authOptions === undefined) return { manifest: { ...manifest, connectGuide: written[0]! }, pages: got };
    const options = manifest.authOptions.map((o, i) => (written[i] === undefined ? o : { ...o, connectGuide: written[i]! }));
    const firstGuide = options[0]!.connectGuide;
    return { manifest: { ...withoutSignIn(manifest), auth: manifest.auth, authOptions: options, ...(firstGuide === undefined ? {} : { connectGuide: firstGuide }) }, pages: got };
  }

  /** A page by its address, read through the cell's egress; undefined where it is not there or not a page. */
  async function pageAt(c: Call, url: string): Promise<ReadPage | undefined> {
    try {
      const r = await deps.services.call(fetchDocument, { body: { url, prefer: 'page' } }, c);
      return r.outcome === 'fetched' ? readPage(r.text, r.contentType, r.url) : undefined;
    } catch (error) {
      if (!isAppError(error)) throw error;
      return undefined;
    }
  }

  /** D433: a tool's current version at the registry the setup environment installs from, and its executables. */
  async function npmLatest(c: Call, pkg: string): Promise<{ version: string; bins: string[] } | undefined> {
    if (!NPM_PACKAGE.test(pkg)) return undefined;
    const registry = (deps.setup?.registry ?? NPM_REGISTRY).replace(/\/+$/, '');
    try {
      const r = await deps.services.call(fetchDocument, { body: { url: `${registry}/${pkg}/latest` } }, c);
      if (r.outcome !== 'fetched') return undefined;
      const at = JSON.parse(r.text) as { name?: unknown; version?: unknown; bin?: unknown };
      if (at.name !== pkg || typeof at.version !== 'string' || !SEMVER.test(at.version)) return undefined;
      const bins = typeof at.bin === 'string' ? [pkg.split('/').at(-1)!] : at.bin !== null && typeof at.bin === 'object' ? Object.keys(at.bin) : [];
      return { version: at.version, bins };
    } catch (error) {
      if (!isAppError(error) && !(error instanceof SyntaxError)) throw error;
      return undefined;
    }
  }

  /**
   * D433: the tool as it says itself, where pages leave something unsaid (the variables it reads, a flag): installed at
   * its current version in the setup environment with no credential, its help for itself and for the commands its pages
   * run, then its executables and the environment variables its own packages read. As a page, for the writer and for the
   * check; undefined where it cannot be installed or run.
   */
  async function toolSaid(c: Call, pkg: string, pages: readonly ReadPage[], say: Say): Promise<ReadPage | undefined> {
    if (deps.setup === undefined) return undefined;
    const at = await npmLatest(c, pkg);
    if (at === undefined || at.bins.length === 0) return undefined;
    const texts = pages.map((p) => p.text);
    // The executable its pages run most.
    const bin = [...at.bins].sort((a, b) => commandsNamedIn(texts, b).length - commandsNamedIn(texts, a).length)[0]!;
    const commands = commandsNamedIn(texts, bin).slice(0, 12);
    await say(`Installing ${pkg} ${at.version} in a space made for it, to read what it says of itself`);
    let result;
    try {
      result = await deps.setup.run({
        tool: { registry: 'npm', package: pkg, version: at.version, bin },
        steps: [['--help'], ...commands].map((x) => ({ kind: 'run' as const, argv: x[0] === '--help' ? x : [...x, '--help'] })),
        env: {}, hosts: [], timeoutMs: Math.min(deps.setupTimeoutMs ?? 300_000, 600_000), describe: true,
      });
    } catch (error) {
      deps.logger.failure('the tool could not describe itself', error, { event: 'build.tool_described' });
      return undefined;
    }
    if (result.ended !== 'done' || result.described === undefined) return undefined;
    const helps = result.steps.map((step, i) => {
      const argv = i === 0 ? ['--help'] : [...commands[i - 1]!, '--help'];
      return `$ ${bin} ${argv.join(' ')}\n${`${step.stdout}\n${step.stderr}`.trim().slice(0, 6_000)}`;
    });
    const text = [
      `Silo installed ${pkg} ${at.version} from npm and ran it; this is what that version says of itself.`,
      `Its executables: ${result.described.bins.join(', ')}.`,
      `Environment variables its own code reads: ${result.described.variables.join(', ') || 'none found'}.`,
      ...helps,
    ].join('\n\n').slice(0, GUIDE_PAGE_CHARS);
    return { url: `${NPM_PAGE}${pkg}/v/${at.version}`, title: `${pkg} ${at.version}, as it describes itself`, text, headings: [], links: [], away: [] };
  }

  /** D433: the provider's own hosts: those it reads at and signs in at, in any way of signing in. */
  function providerHostsOf(manifest: Manifest): string[] {
    const urls = [manifest.transport.baseUrl, ...[manifest.auth, ...(manifest.authOptions ?? []).map((o) => o.auth)]
      .flatMap((a) => [a.endpoints?.token, a.endpoints?.authorise])];
    return [...new Set(urls.flatMap((u) => {
      try {
        return u === undefined ? [] : [new URL(u).hostname];
      } catch {
        return [];
      }
    }))];
  }

  /**
   * D433: setup steps as Silo keeps them, or why not: the package, every flag and every variable in the words given (the
   * pages and what the tool says of itself); every host the provider's own (the tool may reach nothing else); and the
   * tool at npm with that executable, pinned to its current version there, with the provider's hosts.
   */
  async function checkedSteps(c: Call, manifest: Manifest, p: Provision, words: string): Promise<{ provision: Provision } | { why: string }> {
    const flags = [...new Set(p.steps.flatMap((x) => (x.kind === 'run' ? x.argv.map((a) => /^--[A-Za-z0-9][A-Za-z0-9-]*/.exec(a)?.[0]) : [])))]
      .filter((f): f is string => f !== undefined);
    const absent = [
      ...(words.includes(p.tool.package) ? [] : [`its package ${p.tool.package}`]),
      ...p.signIn.filter((v) => !words.includes(v.env)).map((v) => `the variable ${v.env}`),
      ...flags.filter((f) => !words.includes(f)).map((f) => `the flag ${f}`),
    ];
    if (absent.length > 0) return { why: `${absent.slice(0, 6).join(', ')} ${absent.length === 1 ? 'is' : 'are'} not in its pages` };
    const own = providerHostsOf(manifest);
    const domains = new Set(own.map(registrableDomain));
    const foreign = p.hosts.filter((h) => !domains.has(registrableDomain(h)));
    if (foreign.length > 0) return { why: `it would reach ${foreign.join(', ')}, which ${foreign.length === 1 ? 'is' : 'are'} not ${manifest.identity.provider}'s` };
    const at = await npmLatest(c, p.tool.package);
    if (at === undefined) return { why: `${p.tool.package} was not found at npm` };
    if (!at.bins.includes(p.tool.bin)) return { why: `${p.tool.package} has no executable named ${p.tool.bin}` };
    return { provision: { ...p, tool: { ...p.tool, version: at.version }, hosts: [...new Set([...p.hosts, ...own])].slice(0, 10) } };
  }

  /** D433: what the setup steps' writer is told of a way of signing in. */
  function wayTold(manifest: Manifest, way: { label: string; about: string; auth: Manifest['auth'] }, several: boolean): string {
    const auth = way.auth;
    const borrowed = scopesToMake(manifest, auth);
    return [
      several ? `The way of signing in: ${way.label}. ${way.about}` : '',
      `It signs in by ${auth.strategy.replaceAll('_', ' ')}.`,
      auth.scopes.length > 0 ? `The scopes it asks for: ${auth.scopes.join(' ')}.`
        : borrowed.length > 0 ? `It has no scopes of its own; what it makes is given the scopes the other ways ask for, which Silo fills in for {silo.scopes}: ${borrowed.join(' ')}.` : '',
      auth.endpoints?.authorise !== undefined ? `The person signs in at ${auth.endpoints.authorise}; the app's return address is Silo's.` : '',
      auth.fields.length > 0 ? `What the person gives Silo: ${auth.fields.map((f) => `${f.label} (${f.name})`).join(', ')}.` : '',
      `${manifest.identity.provider}'s own hosts, the only ones the tool may reach besides npm: ${providerHostsOf(manifest).join(', ')} (and others on their domains).`,
    ].filter(Boolean).join('\n');
  }

  /**
   * D433: the setup steps for one way, written from the pages given (the writer may ask for some it was offered, once),
   * and checked; or why there are none. A correction gives the steps written before and what happened when Silo ran
   * them. The pages used are returned, for a later correction to read again.
   */
  async function stepsFor(c: Call, input: {
    system: string; manifest: Manifest; way: { label: string; about: string; auth: Manifest['auth'] }; several: boolean; pages: readonly ReadPage[];
    say: Say; correction?: { steps: Provision; happened: string[] } | undefined;
    /** Steps that set up another of the system's ways with the same tool, for a second look at a way declined. */
    alongside?: { label: string; steps: Provision } | undefined;
  }): Promise<{ provision?: Provision; why?: string; used: string[] }> {
    const provider = input.manifest.identity.provider;
    const named = input.several ? ` "${input.way.label}"` : ' signing in';
    let given = [...input.pages];
    for (let round = 0; ; round++) {
      const offered = new Set([...new Set(given.flatMap((p) => p.links))].filter((u) => !given.some((g) => g.url === u)));
      const answer = await writeProvision(deps.services, c, {
        system: input.system, provider, way: wayTold(input.manifest, input.way, input.several), documentation: packed(budgetedPages(given)), links: [...offered],
        ...(input.correction === undefined ? {} : { correction: { steps: JSON.stringify(input.correction.steps), happened: input.correction.happened } }),
        ...(input.alongside === undefined ? {} : { alongside: { way: input.alongside.label, steps: JSON.stringify(input.alongside.steps) } }),
      });
      const used = given.map((p) => p.url).filter((u) => !u.startsWith(NPM_PAGE));
      if (answer.provision !== null) {
        const out = await checkedSteps(c, input.manifest, provisionOf(answer.provision) as unknown as Provision, given.map((p) => p.text).join('\n'));
        return 'provision' in out ? { provision: out.provision, used } : { why: out.why, used };
      }
      const asked = answer.read.map((u) => u.trim()).filter((u) => offered.has(u)).slice(0, TOOL_ASKED);
      if (round > 0 || asked.length === 0) return { why: answer.missing?.trim().slice(0, 300) || NO_STEPS, used };
      await input.say(`To set up${named} at ${provider}, it asked to read ${asked.length} more ${asked.length === 1 ? 'page' : 'pages'}: ${asked.slice(0, 3).join(', ')}${asked.length > 3 ? '…' : ''}`);
      const more = (await Promise.all(asked.map((u) => pageAt(c, u)))).filter((p): p is ReadPage => p !== undefined);
      given = [...more, ...given];
    }
  }

  /**
   * D433: how Silo makes what each way of signing in needs with the provider's own command-line tool ("Set it up for
   * me"), where the cell runs tools (D432). The documentation and the setup pages lead to the tool's pages (an address
   * naming a CLI, a command line or its commands), and those to pages on running it unattended (continuous integration,
   * environment variables); where they say to install a package, the tool describes itself too (toolSaid). The writer
   * is given them with the addresses they link to, may ask for some once, and writes the steps from them alone; they are
   * kept only as checkedSteps allows, and so are the steps the connector's own writer gave, against its documentation.
   * Nothing here stops a draft: a way is left without steps, and that said, on any failure. The pages used are returned,
   * so a correction after a failed run reads them again.
   */
  async function provisionFromToolPages(ctx: Context, system: string, manifest: Manifest, pages: readonly ReadPage[], documentation: string,
    say: Say): Promise<{ manifest: Manifest; toolPages: string[] }> {
    const c = call(ctx);
    const ways = manifest.authOptions ?? [{ name: 'sign_in', label: 'Sign in', about: '', auth: manifest.auth }];
    const provider = manifest.identity.provider;
    const several = (manifest.authOptions?.length ?? 0) > 1;
    // A way something is made at the provider for: an app (its client ID and secret), or a key or token.
    const makes = (a: Manifest['auth']) => a.strategy === 'oauth2_code' || a.fields.some((f) => f.kind === 'secret' && f.role !== undefined && MADE_ROLES.has(f.role));
    const wanted = (a: Manifest['auth']) => a.provision === undefined && makes(a);
    const writing = deps.setup !== undefined && !manifest.transport.viaAgent && ways.some((w) => wanted(w.auth));
    if (!writing && ways.every((w) => w.auth.provision === undefined)) return { manifest, toolPages: [] };
    const onPath = (re: RegExp) => (u: string) => {
      try {
        return re.test(new URL(u).pathname);
      } catch {
        return false;
      }
    };
    const isTool = onPath(TOOL_PATH);
    const isUnattended = onPath(UNATTENDED_PATH);

    // The pages that point to the tool (setup pages saying to use it), the tool's pages, then those on running it unattended.
    let tool: ReadPage[] = [];
    if (writing) {
      const pointing = pages.filter((p) => p.links.some(isTool)).slice(0, TOOL_POINTING);
      const seeds = [...new Set(pointing.flatMap((p) => p.links.filter(isTool)))];
      if (seeds.length > 0) {
        await say(`Reading ${provider}'s pages on its command-line tool, to see whether Silo can set up signing in there for you`);
        const seen = new Set(pointing.map((p) => p.url));
        const read: ReadPage[] = [];
        const readAll = async (urls: readonly string[]) => {
          for (let i = 0; i < urls.length && read.length < TOOL_PAGES; i += SECTION_WIDTH) {
            const batch = urls.slice(i, i + SECTION_WIDTH).filter((u) => !seen.has(u));
            for (const u of batch) seen.add(u);
            for (const page of await Promise.all(batch.map((u) => pageAt(c, u)))) if (page !== undefined && read.length < TOOL_PAGES) read.push(page);
          }
        };
        // Link by link from the tool's first pages, those on running it unattended first at each step.
        for (let next = seeds.slice(0, TOOL_POINTING); next.length > 0 && read.length < TOOL_PAGES;) {
          const from = read.length;
          await readAll(next);
          const onward = [...new Set(read.slice(from).flatMap((p) => p.links))].filter((u) => !seen.has(u));
          next = [...onward.filter(isUnattended), ...onward.filter((u) => isTool(u) && !isUnattended(u))];
        }
        tool = [...pointing, ...read];
        // What the pages leave unsaid, the tool says itself: the package they say to install, at npm.
        for (const pkg of packagesNamedIn(tool.map((p) => p.text)).slice(0, 2)) {
          const self = await toolSaid(c, pkg, tool, say);
          if (self === undefined) continue;
          tool = [self, ...tool];
          break;
        }
      }
    }

    const used = new Set<string>();
    // Why a way that something is made for has no steps: kept with the way (cannotSetUp), and said once all are known.
    const whyNot = new Map<number, string>();
    const bare = (a: Manifest['auth']): Manifest['auth'] => {
      const { provision: _steps, cannotSetUp: _why, ...rest } = a;
      return rest;
    };
    const auths: Manifest['auth'][] = await Promise.all(ways.map(async (way, i): Promise<Manifest['auth']> => {
      const named = several ? ` "${way.label}"` : ' signing in';
      const without = (why: string) => {
        whyNot.set(i, why);
        return bare(way.auth);
      };
      // The connector's own writer's steps, against the documentation it wrote from.
      if (way.auth.provision !== undefined) {
        const out = await checkedSteps(c, manifest, way.auth.provision, `${documentation}\n${pages.map((p) => p.text).join('\n')}`);
        return 'provision' in out ? { ...bare(way.auth), provision: out.provision } : without(out.why);
      }
      if (!writing || tool.length === 0 || !wanted(way.auth)) return way.auth;
      try {
        const out = await stepsFor(c, { system, manifest, way, several, pages: tool, say });
        for (const u of out.used) used.add(u);
        if (out.provision === undefined) return without(out.why ?? NO_STEPS);
        return { ...bare(way.auth), provision: out.provision };
      } catch (error) {
        if (!isAppError(error)) throw error;
        deps.logger.failure('the setup steps were not written', error, { event: 'build.provision_failed' });
        await say(`Could not write how Silo sets up${named} at ${provider} with its tool`);
        return way.auth;
      }
    }));

    // A way declined while another was set up from the same pages is looked at once more, given the steps that worked:
    // whether a writer finds a way's steps should not depend on the run.
    const example = auths.findIndex((a) => a.provision !== undefined);
    if (writing && tool.length > 0 && example >= 0) {
      for (const i of [...whyNot.keys()]) {
        const way = ways[i]!;
        if (!makes(way.auth)) continue;
        try {
          const out = await stepsFor(c, {
            system, manifest, way: { ...way, auth: bare(way.auth) }, several, pages: tool, say, alongside: { label: ways[example]!.label, steps: auths[example]!.provision! },
          });
          for (const u of out.used) used.add(u);
          if (out.provision === undefined) {
            whyNot.set(i, out.why ?? whyNot.get(i)!);
          } else {
            whyNot.delete(i);
            auths[i] = { ...bare(way.auth), provision: out.provision };
          }
        } catch (error) {
          if (!isAppError(error)) throw error;
          deps.logger.failure('the setup steps were not written on a second look', error, { event: 'build.provision_failed' });
        }
      }
    }

    // Each way's steps kept only where the whole manifest holds with them; a way left without says why.
    let next = manifest;
    const withAuth = (m: Manifest, i: number, auth: Manifest['auth']): Manifest => (m.authOptions === undefined ? { ...m, auth }
      : { ...m, authOptions: m.authOptions.map((o, k) => (k === i ? { ...o, auth } : o)), ...(i === 0 ? { auth } : {}) });
    for (const [i, found] of auths.entries()) {
      const way = ways[i]!;
      const why = whyNot.get(i);
      const auth = why === undefined ? found : { ...found, cannotSetUp: plainReason(why) };
      if (auth === way.auth) continue;
      const named = several ? ` "${way.label}"` : ' signing in';
      const parsed = manifestSchema.safeParse(withAuth(next, i, auth));
      if (!parsed.success) {
        const held = `its steps do not hold (${parsed.error.issues[0]?.path.join('.')}: ${parsed.error.issues[0]?.message})`;
        await say(`Silo cannot set up${named} at ${provider} with its tool: ${held}`);
        const instead = manifestSchema.safeParse(withAuth(next, i, { ...bare(way.auth), cannotSetUp: plainReason(NO_STEPS) }));
        if (instead.success) next = instead.data;
        continue;
      }
      next = parsed.data;
      if (auth.provision !== undefined) {
        await say(`Silo can set up${named} at ${provider} for you, with its own tool ${auth.provision.tool.package} ${auth.provision.tool.version}`);
      } else if (why !== undefined) {
        await say(`Silo cannot set up${named} at ${provider} with its tool: ${why}`);
      }
    }
    return { manifest: next, toolPages: [...used].slice(0, TOOL_PAGES + TOOL_POINTING + TOOL_ASKED) };
  }

  /**
   * D440: how each object's records are created, changed and removed one at a time, and the scopes writing needs beyond
   * reading, from the system's pages: those of its documentation about each kind of record, and those they link to whose
   * addresses name one or say create, update or delete. The writer may ask for a page it was offered, once. An entry is
   * kept only where every word of each path it names is in the pages, a create names no record while a change or removal
   * names one ({identifier}), and the whole manifest holds with it; a scope only where the pages name it. An object a
   * person or a description gave writes keeps them. Nothing here stops a draft, and nothing is written through what is
   * kept until the connection's write test passes and someone enables writes; a connection asks for the write scopes only
   * once it is allowed to write.
   */
  async function writesFromPages(ctx: Context | Call, system: string, manifest: Manifest, known: readonly ReadPage[], say: Say)
    : Promise<{ manifest: Manifest; pages: string[] }> {
    if (manifest.protocol.kind !== 'rest') return { manifest, pages: [] };
    const writable = (o: ManifestObject) => o.source.kind === 'rest' && o.writes?.risk !== 'physical' && o.writes?.create === undefined
      && o.writes?.update === undefined && o.writes?.updateFull === undefined && o.writes?.delete === undefined && o.writes?.upsert === undefined;
    const objects = manifest.objects.filter(writable);
    if (objects.length === 0) return { manifest, pages: [] };
    const c = call(ctx);
    const provider = manifest.identity.provider;
    // The pages that fit best first: about one of the connector's kinds of record, and about writing one (not many: a
    // batch page is the bulk interface's).
    const stems = stemsOf(objects);
    const fit = (url: string, text = '') => {
      const path = pathOf(url);
      const head = text.slice(0, 20_000);
      return (stems.some((stem) => path.includes(stem)) ? 4 : 0) + (WRITE_PATH.test(path) ? 2 : 0) + (BULK_PATH.test(path) ? -3 : 0)
        + (WRITE_WORDS.test(head) ? 1 : 0) + (stems.some((stem) => head.toLowerCase().includes(stem)) ? 1 : 0);
    };
    const seen = new Set(known.map((p) => p.url));
    const onPath = (u: string) => {
      const path = pathOf(u);
      return (stems.some((stem) => path.includes(stem)) || WRITE_PATH.test(path)) && !BULK_PATH.test(path);
    };
    const candidates = byFit([...new Set(known.flatMap((p) => p.links))].filter((u) => !seen.has(u) && onPath(u)), (u) => fit(u)).slice(0, WRITE_PAGES);
    const read = (await Promise.all(candidates.map((u) => pageAt(c, u)))).filter((p): p is ReadPage => p !== undefined);
    const about = byFit([...read, ...known.filter((p) => fit(p.url, p.text) > 0)], (p) => fit(p.url, p.text));
    if (about.length === 0) {
      await say(`${provider}'s documentation shows no way to create, change or remove its records: the connector reads only`);
      return { manifest, pages: [] };
    }
    await say(`Reading ${provider}'s pages on creating, changing and removing its records`);
    const ways = (manifest.authOptions ?? [{ name: 'default', auth: manifest.auth }]).map((w) => `${w.name}: ${w.auth.strategy.replaceAll('_', ' ')}; `
      + `reads with ${w.auth.scopes.length === 0 ? 'no scopes' : `the scopes ${w.auth.scopes.join(' ')}`}`).join('\n');
    let given = [...about];
    let answer: Awaited<ReturnType<typeof writeWrites>> | undefined;
    for (let round = 0; round < 2; round++) {
      const offered = new Set([...new Set(given.flatMap((p) => p.links))].filter((u) => !given.some((g) => g.url === u)));
      try {
        answer = await writeWrites(deps.services, c, { system, provider, objects: objectsText(objects), ways, documentation: packed(budgetedPages(given)), links: [...offered] });
      } catch (error) {
        if (!isAppError(error)) throw error;
        deps.logger.failure('the writes were not written', error, { event: 'build.writes_failed' });
        await say(`Could not write how Silo creates, changes and removes ${provider}'s records: the connector reads only`);
        return { manifest, pages: given.map((p) => p.url) };
      }
      const asked = answer.read.map((u) => u.trim()).filter((u) => offered.has(u)).slice(0, WRITE_ASKED);
      if (answer.writes.length > 0 || asked.length === 0 || round > 0) break;
      await say(`To write how Silo changes ${provider}'s records, it asked to read ${asked.length} more ${asked.length === 1 ? 'page' : 'pages'}`);
      given = byFit([...(await Promise.all(asked.map((u) => pageAt(c, u)))).filter((p): p is ReadPage => p !== undefined), ...given], (p) => fit(p.url, p.text));
    }
    if (answer === undefined || answer.writes.length === 0) {
      await say(`Silo found no way to create, change or remove ${provider}'s records${answer?.missing ? `: ${answer.missing.slice(0, 200)}` : ''}; the connector reads only`);
      return { manifest, pages: given.map((p) => p.url) };
    }
    const words = wordsOf(given);
    let next = manifest;
    const wrote: string[] = [];
    for (const entry of answer.writes) {
      const index = next.objects.findIndex((o) => o.name === entry.object);
      const object = next.objects[index];
      if (object === undefined || !objects.some((o) => o.name === entry.object) || wrote.includes(entry.object)) continue;
      const named = object.label ?? object.name;
      const requests = [entry.create?.request, entry.update?.request, entry.delete?.request].filter((r): r is NonNullable<typeof r> => r !== undefined && r !== null);
      if (requests.length === 0) continue;
      const absent = [...new Set(requests.flatMap((r) => pathWords(r.path)).filter((w) => !words.has(w)))];
      if (absent.length > 0) {
        await say(`Silo did not keep how it writes ${named}: ${absent.slice(0, 4).join(', ')} ${absent.length === 1 ? 'is' : 'are'} not in ${provider}'s pages`);
        continue;
      }
      if ((entry.create !== null && entry.create.request.path.includes('{identifier}'))
        || [entry.update, entry.delete].some((w) => w !== null && !w.request.path.includes('{identifier}'))) {
        await say(`Silo did not keep how it writes ${named}: a create names no record, and a change or removal names the one it changes`);
        continue;
      }
      const writes = { ...(object.writes ?? { custom: [], risk: 'standard', bounds: { maxRows: WRITE_MAX_ROWS } }), ...objectWritesOf(entry) };
      const checked = fullIssues({ ...next, objects: next.objects.map((o, k) => (k === index ? { ...o, writes } : o)) });
      if (checked.manifest === undefined) {
        const issue = checked.issues.find((i) => i.path.includes('writes')) ?? checked.issues[0];
        await say(`Silo did not keep how it writes ${named}: it does not hold (${issue?.path ?? ''}: ${issue?.message ?? 'invalid'})`);
        continue;
      }
      next = checked.manifest;
      wrote.push(entry.object);
      const can = [entry.create === null ? undefined : 'create', entry.update === null ? undefined : 'change', entry.delete === null ? undefined : 'remove']
        .filter((v): v is string => v !== undefined);
      await say(`Silo can ${can.length === 1 ? can[0] : `${can.slice(0, -1).join(', ')} and ${can.at(-1)}`} ${named} in ${provider}, once a write test has tried it and writes are enabled`);
    }
    // The scopes writing needs, each named in the pages, for each way by its name: asked for only by a connection allowed to write.
    if (wrote.length > 0 && answer.scopes.length > 0) {
      const text = [...known, ...given].map((p) => p.text).join('\n');
      const asks = (auth: Manifest['auth'], name: string): Manifest['auth'] => {
        const wanted = answer.scopes.filter((x) => x.way.trim() === name || (manifest.authOptions === undefined && answer.scopes.length === 1)).flatMap((x) => x.scopes)
          .map((x) => x.trim()).filter((x) => x !== '' && !auth.scopes.includes(x));
        const kept = [...new Set([...auth.writeScopes, ...wanted.filter((x) => text.includes(x))])].slice(0, 50);
        return kept.length === auth.writeScopes.length ? auth : { ...auth, writeScopes: kept };
      };
      const options = next.authOptions?.map((o) => ({ ...o, auth: asks(o.auth, o.name) }));
      const scoped = { ...next, auth: options?.[0]?.auth ?? asks(next.auth, 'default'), ...(options === undefined ? {} : { authOptions: options }) };
      const checked = fullIssues(scoped);
      const unnamed = [...new Set(answer.scopes.flatMap((x) => x.scopes).map((x) => x.trim()).filter((x) => x !== '' && !text.includes(x)))];
      if (unnamed.length > 0) await say(`Silo left out ${unnamed.slice(0, 4).join(', ')}: not named in ${provider}'s pages`);
      if (checked.manifest !== undefined) {
        next = checked.manifest;
        const all = [...new Set([next.auth, ...(next.authOptions ?? []).map((o) => o.auth)].flatMap((a) => a.writeScopes))];
        if (all.length > 0) await say(`To write, ${provider} must also allow ${all.join(', ')}: a connection asks for ${all.length === 1 ? 'it' : 'them'} once it is allowed to write`);
      }
    }
    return { manifest: next, pages: given.map((p) => p.url) };
  }

  /**
   * D439: how each object's records are written many at a time through the system's own bulk interface, from its pages
   * (those whose addresses or words say bulk, batch or import, read from the documentation's links, and the
   * documentation itself where it says so). The writer may ask for a page it was offered, once. An entry is kept only
   * where every word of each path it names is in the pages, and the whole manifest holds with it (its expressions
   * compiled): the writer never adds a host, a secret or a path from memory. Nothing here stops a draft. A bulk interface
   * kept is used by a load only once the connection's write test has written, read back and removed a record through it.
   */
  async function bulkFromPages(ctx: Context | Call, system: string, manifest: Manifest, known: readonly ReadPage[], say: Say)
    : Promise<{ manifest: Manifest; pages: string[] }> {
    if (manifest.protocol.kind !== 'rest' || manifest.transport.viaAgent) return { manifest, pages: [] };
    const objects = manifest.objects.filter((o) => o.source.kind === 'rest' && o.writes?.bulk === undefined && o.writes?.risk !== 'physical');
    if (objects.length === 0) return { manifest, pages: [] };
    const c = call(ctx);
    const provider = manifest.identity.provider;
    const onPath = (u: string) => {
      try {
        return BULK_PATH.test(new URL(u).pathname);
      } catch {
        return false;
      }
    };
    // The pages that fit best first: about one of the connector's own kinds of record (contacts, in a path), and about
    // creating many (batch, bulk, import; create, upsert). A large reference links to every kind's batch pages: those of
    // kinds the connector does not read would crowd out its own (a walk of HubSpot's, 12 Dec 2026).
    const stems = stemsOf(objects);
    const fit = (url: string, text = '') => {
      const path = pathOf(url);
      return (stems.some((stem) => path.includes(stem)) ? 4 : 0) + (BULK_PATH.test(path) ? 2 : 0) + (/(create|upsert|insert)/.test(path) ? 1 : 0)
        + (BULK_WORDS.test(text.slice(0, 20_000)) ? 1 : 0) + (stems.some((stem) => text.slice(0, 20_000).toLowerCase().includes(stem)) ? 1 : 0);
    };
    const seen = new Set(known.map((p) => p.url));
    const candidates = byFit([...new Set(known.flatMap((p) => p.links))].filter((u) => !seen.has(u) && onPath(u)), (u) => fit(u)).slice(0, BULK_PAGES);
    const read = (await Promise.all(candidates.map((u) => pageAt(c, u)))).filter((p): p is ReadPage => p !== undefined);
    const about = byFit([...read, ...known.filter((p) => onPath(p.url) || BULK_WORDS.test(p.text))], (p) => fit(p.url, p.text));
    if (about.length === 0) {
      await say(`${provider}'s documentation shows no bulk interface: a load writes its records one at a time`);
      return { manifest, pages: [] };
    }
    await say(`Reading ${provider}'s pages on writing many records at once, to load into it in bulk`);
    let given = [...about];
    let answer: Awaited<ReturnType<typeof writeBulk>> | undefined;
    for (let round = 0; round < 2; round++) {
      const offered = new Set([...new Set(given.flatMap((p) => p.links))].filter((u) => !given.some((g) => g.url === u)));
      try {
        answer = await writeBulk(deps.services, c, { system, provider, objects: objectsText(objects), documentation: packed(budgetedPages(given)), links: [...offered] });
      } catch (error) {
        if (!isAppError(error)) throw error;
        deps.logger.failure('the bulk interface was not written', error, { event: 'build.bulk_failed' });
        await say(`Could not write how Silo loads into ${provider} in bulk; a load writes its records one at a time`);
        return { manifest, pages: given.map((p) => p.url) };
      }
      const asked = answer.read.map((u) => u.trim()).filter((u) => offered.has(u)).slice(0, BULK_ASKED);
      if (answer.bulk.length > 0 || asked.length === 0 || round > 0) break;
      await say(`To write ${provider}'s bulk interface, it asked to read ${asked.length} more ${asked.length === 1 ? 'page' : 'pages'}`);
      given = byFit([...(await Promise.all(asked.map((u) => pageAt(c, u)))).filter((p): p is ReadPage => p !== undefined), ...given], (p) => fit(p.url, p.text));
    }
    if (answer === undefined || answer.bulk.length === 0) {
      await say(`Silo found no bulk interface at ${provider}${answer?.missing ? `: ${answer.missing.slice(0, 200)}` : ''}; a load writes its records one at a time`);
      return { manifest, pages: given.map((p) => p.url) };
    }
    // Every word of a path must be in the pages (a placeholder, or a version such as v60.0, aside).
    const words = wordsOf(given);
    let next = manifest;
    for (const entry of answer.bulk) {
      const index = next.objects.findIndex((o) => o.name === entry.object);
      const object = next.objects[index];
      if (object === undefined || !objects.some((o) => o.name === entry.object)) continue;
      const bulk = bulkOf(entry);
      const requests = [entry.batch?.request, entry.job?.create.request, entry.job?.upload.request, entry.job?.close?.request, entry.job?.wait.request,
        ...(entry.job?.results.map((r) => r.request) ?? [])].filter((r): r is NonNullable<typeof r> => r !== undefined && r !== null);
      const absent = requests.flatMap((r) => pathWords(r.path)).filter((w) => !words.has(w));
      if (absent.length > 0) {
        await say(`Silo did not keep the bulk interface written for ${object.label ?? object.name}: ${[...new Set(absent)].slice(0, 4).join(', ')} ${new Set(absent).size === 1 ? 'is' : 'are'} not in ${provider}'s pages`);
        continue;
      }
      const writes = { ...(object.writes ?? { custom: [], risk: 'standard', bounds: { maxRows: WRITE_MAX_ROWS } }), bulk };
      const candidate = { ...next, objects: next.objects.map((o, k) => (k === index ? { ...o, writes } : o)) };
      const checked = fullIssues(candidate);
      if (checked.manifest === undefined) {
        const issue = checked.issues.find((i) => i.path.includes('bulk')) ?? checked.issues[0];
        await say(`Silo did not keep the bulk interface written for ${object.label ?? object.name}: it does not hold (${issue?.path ?? ''}: ${issue?.message ?? 'invalid'})`);
        continue;
      }
      next = checked.manifest;
      const size = entry.size.toLocaleString('en-GB');
      await say(`Silo can load ${object.label ?? object.name} into ${provider} in bulk: ${entry.batch !== null ? `up to ${size} records to a request` : `import jobs of up to ${size} records`}, once a write test has tried it`);
    }
    return { manifest: next, pages: given.map((p) => p.url) };
  }

  /**
   * D429: documentation read in parts, for the writer: the map of the whole, the parts it asked for (newest first), the
   * parts the map points to (signing in, addresses, paging, errors, then each list, or the objects in focus), and a
   * contents of every part; each within its share of what one request carries.
   */
  function fromParts(map: DocumentationMap, segments: readonly Segment[], asked: readonly Segment[] = [], focus?: readonly { name: string; path: string }[]): Page[] {
    const byAddress = new Map(segments.map((x) => [x.address, x]));
    const pointed = pointedAt(map, focus).flatMap((a) => (asked.some((x) => x.address === a) ? [] : byAddress.get(a) ?? []));
    return [
      ...within(pagesOf('What the documentation holds', mapText(map)), 40_000),
      ...within(asPages([...asked, ...pointed]), 105_000),
      ...within(pagesOf('Contents of the documentation, a part at a time', contentsText(segments)), 30_000),
    ];
  }

  /**
   * D364: the manifest written from documentation. D368: a section read whole is given to the
   * model whole where it fits (WHOLE_CHARS), else its contents and the page given, and the pages
   * the model asks for from the contents; pasted text as it is. D429: where even that is too large
   * (a reference of one long page, or a large section), it is read in parts: every part scanned,
   * and the writer given the map, the parts it points to and the contents of every part, asking
   * for any other part by its address. The model may ask for further pages or parts (at most
   * READ_ROUNDS times); nothing written, and nothing more to read, is refused, saying what cannot
   * be connected.
   */
  async function writeFromDocumentation(ctx: Context, input: { name: string; provider?: string | undefined; baseUrl?: string | undefined },
    source: { pasted: { title: string; text: string } } | { section: { address: string; pages: ReadPage[] } }, say: Say = silent)
    : Promise<{ manifest: Manifest; maker: string; documentation: Page[]; findings: WrittenFindings }> {
    let documentation: Page[];
    let section: WrittenFindings['section'];
    const known = new Map<string, ReadPage>();
    // D429: documentation read in parts: the parts by address, the map of the whole, and the parts the writer asked for.
    let parts: { segments: Segment[]; map: DocumentationMap; asked: Segment[] } | undefined;
    if ('pasted' in source) {
      documentation = pagesOf(source.pasted.title, source.pasted.text);
    } else {
      const { address, pages } = source.section;
      for (const p of pages) known.set(p.url, p);
      const whole = packed(pages);
      const fits = charsOf(whole) <= WHOLE_CHARS;
      if (fits) {
        documentation = whole;
      } else {
        // D429 (it was D368's contents and the pages the model chose from their titles alone): every part scanned, so the
        // writer chooses from what the whole documentation says, not from its headings.
        const segments = pages.flatMap(segmentsOf);
        const { map } = await scanDocumentation(deps.services, call(ctx), { system: input.name, segments, say });
        parts = { segments, map, asked: [] };
        documentation = fromParts(map, segments);
      }
      section = { address, pages: pages.length, whole: fits, ...(parts === undefined ? {} : { parts: parts.segments.length }) };
    }
    const read: WrittenFindings['read'] = [];
    for (let reads = 0; ; reads++) {
      await say(reads === 0 ? 'Writing the connector from the documentation' : 'Writing the connector with the pages it asked for');
      const out = await writeChecked(ctx, input, documentation, undefined, say);
      if (out.manifest !== undefined) {
        // D371: what the person does at the provider first, from its own setup pages.
        const guided = 'section' in source ? await guideFromSetupPages(ctx, input.name, out.manifest, [...known.values()], say) : { manifest: out.manifest, pages: [] };
        // D433: how Silo sets each way up at the provider with its own tool, where its pages say how.
        const provisioned = await provisionFromToolPages(ctx, input.name, guided.manifest, [...known.values(), ...guided.pages], documentation.map((p) => p.text).join('\n'), say);
        // D440: how Silo creates, changes and removes its records, and the scopes that needs, where its pages say how.
        const written = 'section' in source ? await writesFromPages(ctx, input.name, provisioned.manifest, [...known.values(), ...guided.pages], say)
          : { manifest: provisioned.manifest, pages: [] };
        // D439: how Silo loads into it in bulk, where its pages say how.
        const bulked = 'section' in source ? await bulkFromPages(ctx, input.name, written.manifest, [...known.values()], say) : { manifest: written.manifest, pages: [] };
        const m = bulked.manifest;
        await say(`Written: ${m.objects.map((o) => o.name).join(', ')}; it signs in by ${m.auth.strategy.replaceAll('_', ' ')} at ${hostsOf(m).join(', ')}`);
        return {
          manifest: m, maker: m.identity.provider, documentation,
          findings: {
            ...(section === undefined ? {} : { section }), read, checkRounds: out.checkRounds, cannot: out.written.cannot, hosts: hostsOf(m),
            ...(provisioned.toolPages.length === 0 ? {} : { tool: { pages: provisioned.toolPages } }),
            ...(written.pages.length === 0 ? {} : { writes: { pages: written.pages.slice(0, WRITE_PAGES + WRITE_ASKED) } }),
            ...(bulked.pages.length === 0 ? {} : { bulk: { pages: bulked.pages.slice(0, BULK_PAGES + BULK_ASKED) } }),
            ...(parts === undefined ? {} : { map: parts.map }),
          },
        };
      }
      const asked = out.written.read.filter((url) => !read.some((r) => r.url === url));
      // Read in parts, what was given is rebuilt around what it asks for, so asking is never stopped by what it holds already.
      if (asked.length === 0 || reads >= READ_ROUNDS || (parts === undefined && charsOf(documentation) >= WHOLE_CHARS)) {
        const cannot = out.written.cannot.map((c) => `${c.what}: ${c.why}`).join('; ');
        throw new AppError('validation', cannot === '' ? 'no connector could be written from this documentation: give the system\'s API reference'
          : `Silo cannot connect this system yet: ${cannot.slice(0, 600)}`, { code: 'build.cannot_connect', details: { stage: 'parse', cannot: cannot.slice(0, 1_000) } });
      }
      await say(`It asked to read ${asked.length} more ${asked.length === 1 ? 'page' : 'pages'}: ${asked.slice(0, 4).join(', ')}${asked.length > 4 ? '…' : ''}`);
      for (const url of asked) {
        // D429: a part, by its address.
        const part = parts?.segments.find((x) => x.address === url.trim());
        if (part !== undefined && parts !== undefined) {
          parts.asked = [part, ...parts.asked.filter((x) => x.address !== part.address)];
          read.push({ url, outcome: 'read' });
          continue;
        }
        const page = known.get(url.replace(/[?#].*$/, ''));
        if (page !== undefined) {
          if (parts !== undefined) parts.asked = [...segmentsOf(page).slice(0, 6), ...parts.asked];
          else documentation = [...documentation, ...packed([page])];
          read.push({ url, outcome: 'read' });
          continue;
        }
        try {
          const got = await deps.services.call(fetchDocument, { body: { url, prefer: 'page' } }, call(ctx));
          if (got.outcome === 'absent') {
            read.push({ url, outcome: 'absent' });
            continue;
          }
          const fetched = readPage(got.text, got.contentType, got.url);
          if (parts !== undefined) parts.asked = [...segmentsOf(fetched).slice(0, 6), ...parts.asked];
          else documentation = [...documentation, ...packed([fetched])];
          read.push({ url, outcome: 'read' });
        } catch (error) {
          if (!isAppError(error)) throw error;
          read.push({ url, outcome: 'refused' });
        }
      }
      documentation = parts === undefined ? documentation.slice(0, MAX_PAGES) : fromParts(parts.map, parts.segments, parts.asked);
    }
  }

  /**
   * D429: the documentation a correction is written from: where it was read in parts, the parts the map gives for the
   * objects that failed (and for signing in, paging and errors), read again from the site, before what was given at first;
   * otherwise what was given at first, which was the whole of it.
   */
  async function documentationFor(ctx: Call, parse: ParseFindings, objects: readonly { name: string; path: string }[]): Promise<Page[]> {
    const given = parse.documentation ?? [];
    const map = parse.written?.map;
    if (map === undefined) return given;
    const wanted = pointedAt(map, objects);
    const pagesWanted = [...new Set(wanted.map((a) => a.replace(/#.*$/, '')))].slice(0, 4);
    const found: Segment[] = [];
    for (const url of pagesWanted) {
      try {
        const got = await deps.services.call(fetchDocument, { body: { url, prefer: 'page' } }, ctx);
        if (got.outcome === 'fetched') found.push(...segmentsOf(readPage(got.text, got.contentType, got.url)).filter((x) => wanted.includes(x.address)));
      } catch (error) {
        if (!isAppError(error)) throw error;
      }
    }
    // The parts for what failed first: within what one request carries, they are what is kept.
    const focused = found.sort((a, b) => wanted.indexOf(a.address) - wanted.indexOf(b.address));
    return [...within(pagesOf('What the documentation holds', mapText(map)), 40_000), ...within(asPages(focused), 110_000), ...given];
  }

  /**
   * D433: what the chosen way of signing in needs, made at the provider with its own tool in a throwaway environment
   * (D432). Its steps are filled in (Silo's return address, the scopes, a name) and run with the person's values as the
   * tool's environment. What they print is read for what the connector says Silo keeps: a key into the connection's
   * credentials, an app's ID and secret registered as the organisation's app for this connector; none of it is returned or
   * recorded. A step the provider refused for the connector's fault (a scope it no longer has) is corrected from the
   * documentation where Silo wrote the connector (D431), and run again, once; anything else is said to the person. A
   * scope the provider withholds until it allows it, named, is given back (withheld) for the person to choose to set it
   * up without (D434); the scopes the connection connects without already are never asked for.
   */
  async function setUp(ctx: Call, connection: ConnectionView, values: Readonly<Record<string, string>>, key: string, signal: AbortSignal)
    : Promise<{ outcome: 'made' | 'failed'; made: string[]; ask: { into: string; field: string | null; where: string }[]; clientId: string | null; said: string | null; fix: string | null; withheld: string[] }> {
    const failed = (said: string | null, fix: string | null, withheld: string[] = []) => ({ outcome: 'failed' as const, made: [], ask: [], clientId: null, said, fix, withheld });
    for (let round = 0; ; round++) {
      const now = await deps.services.call(getConnection, { params: { connectionId: connection.id } }, ctx);
      const live = await manifestOf(ctx, now);
      const asRun = manifestForConnection(live.manifest, now);
      const way = asRun.auth;
      const p = way.provision;
      if (p === undefined || deps.setup === undefined) return failed(null, 'This connector no longer says how to set it up at the provider.');
      const signsIn = way.strategy === 'oauth2_code' || way.strategy === 'oauth2_code_pkce';
      const redirect = signsIn ? (await deps.services.call(getOAuthReadiness, { params: { connectionId: connection.id } }, ctx)).redirectUri : '';
      const scopes = scopesToMake(asRun, way);
      const fill = (t: string) => t.replaceAll('{silo.redirectUri}', redirect).replaceAll('{silo.scopesJson}', JSON.stringify(scopes))
        .replaceAll('{silo.scopes}', scopes.join(' ')).replaceAll('{silo.name}', madeName(connection.name));
      const plan: SetupPlan = {
        tool: { registry: 'npm', ...p.tool },
        steps: p.steps.map((x) => (x.kind === 'file' ? { kind: 'file' as const, path: x.path, text: fill(x.text) } : { kind: 'run' as const, argv: x.argv.map(fill), cwd: x.cwd })),
        env: Object.fromEntries(p.signIn.map((f) => [f.env, values[f.name] ?? ''])),
        hosts: p.hosts, timeoutMs: deps.setupTimeoutMs ?? 300_000,
      };
      const result = await deps.setup.run(plan, signal);
      if (result.ended === 'timed_out') return failed(null, `${connection.provider}'s tool did not finish in time. Try again; if it stops again, set it up by the steps shown.`);
      if (result.ended === 'cancelled') return failed(null, 'Stopped before it finished.');
      if (result.ended === 'install_failed') {
        return failed(providerWords(result.install?.stderr ?? '') ?? null, `${connection.provider}'s tool (${p.tool.package} ${p.tool.version}) could not be installed. Set it up by the steps shown, and raise a ticket so the connector is corrected.`);
      }
      if (result.ended === 'step_failed') {
        const at = result.steps.length - 1;
        const last = result.steps[at]!;
        // What it said on failing: its errors first (a tool printing JSON as asked still says what failed on stderr), else what it printed.
        const said = providerWords(last.stderr.trim()) ?? providerWords(printedJson(last.stdout) ?? last.stdout) ?? null;
        // A host the tool tried to reach that it may not, or a failure that says nothing of signing in, is its steps'.
        const outside = result.refused;
        const fault = signInFault({ said: said ?? undefined, asked: scopes });
        const theSteps = outside.length > 0 || fault.why === 'unknown';
        // Only a connector Silo wrote is corrected; one it did not write is a ticket's.
        const written = (await rowsOf(ctx, connection.id)).some((r) => r.stage === 'parse' && r.status === 'completed' && (r.findings as Partial<ParseFindings> | null)?.model === true);
        if (round < SETUP_CORRECTIONS && written && (said !== null || outside.length > 0)) {
          if (theSteps) {
            const step = p.steps[at];
            const out = await correctSetup(ctx, connection, {
              said, outside, step: at, argv: step?.kind === 'run' ? step.argv : [], printed: `${last.stdout}\n${last.stderr}`,
            }, derivedKey(key, `setup-steps-${round}`));
            if (out.corrected) continue;
          } else if (fault.whose === 'connector') {
            // Scopes borrowed from another way (scopesToMake) are corrected where they are that way's.
            const owner = way.scopes.length > 0 ? undefined : asRun.authOptions?.find((o) => o.auth.scopes.length > 0)?.name;
            const out = await correctSignIn(ctx, connection, { said: said!, way: owner }, derivedKey(key, `setup-${round}`));
            if (out.corrected) continue;
          }
        }
        if (outside.length > 0) {
          return failed(said, `${connection.provider}'s tool needed to reach ${outside.join(', ')}, which ${outside.length === 1 ? 'is' : 'are'} not ${connection.provider}'s, so Silo did not let it, and could not change the steps to do without. Set it up by the steps shown, and raise a ticket so the connector is corrected.`);
        }
        if (theSteps) {
          return failed(said, `${connection.provider}'s tool stopped at step ${at + 1} of setting it up, and Silo could not correct the steps. Set it up by the steps shown, and raise a ticket with what it said.`);
        }
        // D434: a scope it withholds until it allows it, named: the person's to ask it for, or to set it up without.
        const withheld = fault.why === 'restricted' && said !== null ? scopesNamed(said, scopes) : [];
        if (withheld.length > 0) return failed(said, withheldFix(connection.provider, withheld, 'set it up'), withheld);
        return failed(said, fault.whose === 'person' ? PERSON_FIX[fault.why as keyof typeof PERSON_FIX]
          : `${connection.provider} refused what the connector asked its tool to make, and Silo could not correct it: raise a ticket with what it said.`);
      }
      // Done: what Silo keeps, read from what the steps printed; never returned, never recorded.
      const printed = result.steps.map((x) => printedJson(x.stdout));
      const fields: Record<string, string> = {};
      let clientId: string | undefined;
      let clientSecret: string | undefined;
      for (const r of p.results) {
        const value = printedAt(printed[r.from.step], r.from.path);
        if (value === undefined) continue;
        if (r.into === 'field' && r.field !== undefined) fields[r.field] = value;
        if (r.into === 'client_id') clientId = value;
        if (r.into === 'client_secret') clientSecret = value;
      }
      const made: string[] = [];
      if (Object.keys(fields).length > 0) {
        await deps.services.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: fields } }, ctx);
        made.push(...way.fields.filter((f) => fields[f.name] !== undefined).map((f) => `${f.label}, sealed`));
      }
      if (clientId !== undefined && clientSecret !== undefined) {
        await deps.services.call(registerOAuthClient, { body: { connectorId: connection.connectorId, clientId, clientSecret } },
          { ...ctx, idempotencyKey: derivedKey(key, 'app') });
        made.push(`an app at ${connection.provider}, its client ID and secret given to Silo`);
      } else if (clientId !== undefined) {
        made.push(`an app at ${connection.provider} (client ID ${clientId})`);
      }
      const asked = p.ask.filter((a) => !(a.into === 'client_id' && clientId !== undefined) && !(a.into === 'client_secret' && clientSecret !== undefined)
        && !(a.into === 'field' && a.field !== undefined && fields[a.field] !== undefined));
      return { outcome: 'made', made, ask: asked.map((a) => ({ into: a.into, field: a.field ?? null, where: a.where })), clientId: clientSecret === undefined ? clientId ?? null : null, said: null, fix: null, withheld: [] };
    }
  }

  /**
   * D433 with D431: setup steps a run showed wrong (a host the tool may not reach, or a step that failed saying nothing of
   * signing in), corrected from the pages they were written from, read again, and what the tool says of itself; the
   * writer is given the steps and what happened. Kept only as checkedSteps allows and only where they changed; the
   * connection moves to the corrected version, and its build says so.
   */
  async function correctSetup(ctx: Call, connection: ConnectionView,
    failure: { said: string | null; outside: readonly string[]; step: number; argv: readonly string[]; printed: string }, key: string)
    : Promise<{ corrected: boolean }> {
    const parse = parseOf(await rowsOf(ctx, connection.id));
    const current = await manifestOf(ctx, connection);
    const chosen = chosenAuthOption(current.manifest, connection.authOption);
    const way = chosen ?? { name: 'sign_in', label: 'Sign in', about: '', auth: current.manifest.auth };
    const before = way.auth.provision;
    if (before === undefined) return { corrected: false };
    const urls = parse.written?.tool?.pages ?? [];
    const read = (await Promise.all(urls.map((u) => pageAt(ctx, u)))).filter((p): p is ReadPage => p !== undefined);
    const self = await toolSaid(ctx, before.tool.package, read, async () => undefined);
    const pages = self === undefined ? read : [self, ...read];
    if (pages.length === 0) return { corrected: false };
    const happened = [
      `Step ${failure.step + 1} failed${failure.argv.length > 0 ? `: ${before.tool.bin} ${failure.argv.join(' ')}` : ''}.`,
      ...(failure.outside.length > 0 ? [`The tool tried to reach ${failure.outside.join(', ')}, which it may not: only ${current.manifest.identity.provider}'s own hosts and npm.`] : []),
      ...(failure.said === null ? [] : [`What it said: ${failure.said}`]),
      `What it printed, its end: ${providerWords(failure.printed.slice(-4_000)) ?? ''}`,
    ];
    let out;
    try {
      out = await stepsFor(ctx, {
        system: current.manifest.identity.name, manifest: current.manifest, way, several: (current.manifest.authOptions?.length ?? 0) > 1, pages,
        say: async () => undefined, correction: { steps: before, happened },
      });
    } catch (error) {
      if (!isAppError(error)) throw error;
      deps.logger.failure('the setup steps were not corrected', error, { event: 'build.setup_correction_failed' });
      return { corrected: false };
    }
    if (out.provision === undefined || JSON.stringify(out.provision) === JSON.stringify(before)) return { corrected: false };
    const auth = { ...way.auth, provision: out.provision };
    const next: Manifest = current.manifest.authOptions === undefined ? { ...current.manifest, auth } : (() => {
      const options = current.manifest.authOptions.map((o) => (o.name === way.name ? { ...o, auth } : o));
      return { ...current.manifest, authOptions: options, auth: options[0]!.auth };
    })();
    if (!manifestSchema.safeParse(next).success) return { corrected: false };
    const saved = await saveAndFollow(ctx, connection.id, connection.connectorId, next, derivedKey(key, 'steps'));
    await record(ctx, connection.id, saved.id, 'probe', 'failed', { setup: { said: failure.said, outside: failure.outside, step: failure.step } }, { code: 'build.setup_corrected' });
    return { corrected: true };
  }

  /**
   * D431 (Tommy: "silo needs to be able to recognise what doesnt work anymore and change it dynamically"): a sign-in the
   * system refused for the connector's fault, corrected from its documentation. The writer is given what the system said,
   * the scopes it asked for and the parts of the documentation on signing in, and corrects how it signs in; only the
   * refused way's sign-in is taken from its answer, everything else stays. A correction that changes nothing, or that would
   * send the person or their secrets to a host they were not shown, is not taken. The connection moves to the corrected
   * version, and its build says what changed and that the person signs in again.
   */
  async function correctSignIn(ctx: Call, connection: ConnectionView, input: { said: string; error?: string | undefined; way?: string | undefined }, key: string)
    : Promise<{ corrected: boolean; changes: string[] }> {
    const parse = parseOf(await rowsOf(ctx, connection.id));
    const current = await manifestOf(ctx, connection);
    // D433: a way that borrowed another's scopes (a token made with the provider's tool) has that way corrected.
    const chosen = input.way !== undefined ? current.manifest.authOptions?.find((o) => o.name === input.way) : chosenAuthOption(current.manifest, connection.authOption);
    const before = chosen?.auth ?? current.manifest.auth;
    const provider = current.manifest.identity.provider;
    const documentation = await documentationFor(ctx, parse, []);
    const fixed = await writeChecked(ctx, { name: current.manifest.identity.name, provider }, documentation, {
      manifest: JSON.stringify(toWritten(current.manifest)),
      heading: 'What the system said when signing in',
      found: [
        `${provider} refused the sign-in${chosen !== undefined ? ` by "${chosen.label}" (${chosen.name})` : ''}${input.error !== undefined ? `, with the error ${input.error}` : ''}. It said: "${input.said}"`,
        `The scopes that way asks for: ${before.scopes.length > 0 ? before.scopes.join(' ') : 'none'}.`,
        'Correct how that way signs in, from the documentation: its scopes by the names the documentation gives now, the addresses it signs in at, how the app proves itself. Change nothing else.',
      ],
    });
    if (fixed.manifest === undefined) return { corrected: false, changes: [] };
    const ways = fixed.manifest.authOptions;
    const answered = chosen !== undefined
      ? ways?.find((o) => o.name === chosen.name)?.auth ?? (ways === undefined ? fixed.manifest.auth : undefined)
      : ways?.find((o) => o.auth.strategy === before.strategy)?.auth ?? fixed.manifest.auth;
    // D433: the setup steps are the tool's, not the sign-in's (they fill in the corrected scopes and address): kept as they
    // were; so is why there are none.
    const after = answered === undefined ? undefined : setUpKept(answered, before);
    if (after === undefined || JSON.stringify(after) === JSON.stringify(before)) return { corrected: false, changes: [] };
    // The person was shown where they sign in and where their secrets go: a correction never moves that to another host.
    const shown = new Set([...authOrigins(before), ...hostsOf(current.manifest)]);
    if (authOrigins(after).some((o) => !shown.has(o))) return { corrected: false, changes: [] };
    const changes = signInChanges(before, after);
    const next: Manifest = current.manifest.authOptions === undefined ? { ...current.manifest, auth: after } : (() => {
      const options = current.manifest.authOptions.map((o) => (o.name === (chosen?.name ?? current.manifest.authOptions![0]!.name) ? { ...o, auth: after } : o));
      return { ...current.manifest, authOptions: options, auth: options[0]!.auth };
    })();
    const saved = await saveAndFollow(ctx, connection.id, connection.connectorId, next, derivedKey(key, 'sign-in'));
    await record(ctx, connection.id, saved.id, 'probe', 'failed', { signIn: { said: input.said, changes } }, { code: 'build.sign_in_corrected' });
    return { corrected: true, changes };
  }

  /**
   * D364: a written manifest corrected from what reading it found: each object refused (its code
   * and status) or empty, and, for those whose first request stands alone, where that response's
   * records sit and their fields' names and types (a raw read through schema-inference, counts
   * and names only). The sandbox is left on the corrected version, or put back on the one read.
   */
  async function repair(ctx: Call, connectionId: string, connection: ConnectionView, current: { id: string; version: string; manifest: Manifest },
    parse: ParseFindings, read: {
      dropped: { object: string; reason: string; status?: number; said?: string }[]; empty: string[]; sparse: { object: string; sampled: number; unfilled: string[] }[];
      /** D429: the tests that failed, each its class, object and reason (codes and counts). */
      tests?: readonly ConformanceTest[];
    },
    key: string, round: number)
    : Promise<{ id: string; version: string; manifest: Manifest } | undefined> {
    const tests = read.tests ?? [];
    const told = new Set([...read.dropped.map((d) => d.object), ...read.empty, ...read.sparse.map((s) => s.object), ...tests.flatMap((t) => (t.object === null ? [] : [t.object]))]);
    const found = [
      ...read.dropped.map((d) => `${d.object}: refused, ${d.reason}${d.status === undefined ? '' : ` (HTTP ${d.status})`}`),
      ...read.empty.map((o) => `${o}: read, and gave no records`),
      ...read.sparse.map((s) => `${s.object}: read ${s.sampled} records, and these fields were empty in every one: ${s.unfilled.slice(0, FIELDS_TOLD).join(', ')}`),
      ...tests.map((t) => `${t.object ?? 'the connection'}: its ${t.class.replace('_', ' ')} test ${t.id} failed${t.reason === null ? '' : `: ${t.reason}`}`),
    ];
    // An object whose test failed for all of them (an error test, say) points at every object's documentation.
    const focus = current.manifest.objects.filter((o) => told.has(o.name) || (tests.length > 0 && tests.every((t) => t.object === null)))
      .map((o) => ({ name: o.name, path: o.source.kind === 'rest' ? o.source.request.path : o.name }));
    const alone = current.manifest.objects.filter((o) => told.has(o.name) && o.source.kind === 'rest' && o.source.setup.length === 0
      && chainPlaceholders(o.source.request.path).length === 0);
    try {
      if (alone.length > 0) {
        await saveAndFollow(ctx, connectionId, connection.connectorId, {
          ...current.manifest,
          objects: alone.map((o) => {
            const request = (o.source as RestSource).request;
            return rawObject(o.name, { method: request.method, path: request.path, query: request.query, headers: request.headers, ...(request.body === undefined ? {} : { body: request.body }) });
          }),
        }, derivedKey(key, `raw-r${round}`));
        const out = await deps.services.call(inferConnection, { body: { connectionId, sampleSize: SAMPLE, ...sandboxed(connectionId) } }, ctx);
        for (const o of out.schema.objects) {
          const at = o.recordsPath === null || o.recordsPath === '' || o.recordsPath === '$' ? 'the body itself' : o.recordsPath;
          found.push(`${o.object}: its first request's records sit at ${at}; their fields: ${o.fields.slice(0, FIELDS_TOLD).map((f) => `${f.path} (${f.type})`).join(', ')}`);
        }
        for (const f of out.failures) found.push(`${f.object}: its first request alone is refused, ${f.code}`);
      }
      // D429: the documentation's parts for what failed, pulled in for the correction where it was read in parts.
      const documentation = await documentationFor(ctx, parse, focus);
      const fixed = await writeChecked(ctx, { name: current.manifest.identity.name, provider: current.manifest.identity.provider },
        documentation, { manifest: JSON.stringify(toWritten(current.manifest)), heading: tests.length > 0 ? 'What its tests found' : 'What Silo found when it read it', found });
      // A correction that changes nothing is not tried: the same connector fails the same way.
      if (fixed.manifest !== undefined && JSON.stringify(fixed.manifest.objects) === JSON.stringify(current.manifest.objects)
        && JSON.stringify([fixed.manifest.auth, fixed.manifest.authOptions?.map((o) => o.auth) ?? null]) === JSON.stringify([current.manifest.auth, current.manifest.authOptions?.map((o) => o.auth) ?? null])
        && fixed.manifest.transport.baseUrl === current.manifest.transport.baseUrl) {
        deps.logger.info('a correction changed nothing; not tried again', { event: 'build.repair_unchanged', resourceId: connectionId });
        if (alone.length > 0) await saveAndFollow(ctx, connectionId, connection.connectorId, current.manifest, derivedKey(key, `restored-r${round}`));
        return undefined;
      }
      if (fixed.manifest !== undefined) {
        // A correction may change a base path or a scope, never where a secret goes: the hosts the person was shown stay.
        const moved = hostsOf(fixed.manifest).some((h) => !hostsOf(current.manifest).includes(h));
        // An object the correction kept by name keeps the name people were shown for it, where the correction gave none.
        const labels = new Map(current.manifest.objects.flatMap((o) => (o.label === undefined ? [] : [[o.name, o.label] as const])));
        const labelled = { ...fixed.manifest, objects: fixed.manifest.objects.map((o) => (o.label === undefined && labels.has(o.name) ? { ...o, label: labels.get(o.name)! } : o)) };
        const kept = keptSetUp({ ...labelled, ...keptGuides(fixed.manifest, current.manifest) }, current.manifest);
        const manifest = moved ? { ...withoutSignIn(kept), transport: current.manifest.transport, ...signInOf(current.manifest) } : kept;
        return await saveAndFollow(ctx, connectionId, connection.connectorId, manifest, derivedKey(key, `repaired-r${round}`));
      }
    } catch (error) {
      if (!isAppError(error)) throw error;
      deps.logger.failure('a written connector could not be corrected', error, { event: 'build.repair_failed', resourceId: connectionId });
    }
    if (alone.length > 0) await saveAndFollow(ctx, connectionId, connection.connectorId, current.manifest, derivedKey(key, `restored-r${round}`));
    return undefined;
  }

  /**
   * The document an address stands for (16.3): a URL's, recognised as what it is; or, for a base
   * URL alone, the first service description at one of its well-known addresses. A document
   * given as such is itself.
   */
  async function resolveDocumentation(ctx: Context, given: Documentation, baseUrl: string | undefined, say: Say = silent)
    : Promise<{ documentation: Exclude<Documentation, { kind: 'url' | 'base_url' }>; fetched?: { input: 'url' | 'base_url'; url: string; truncated: boolean }; page?: ReadPage }> {
    if (given.kind !== 'url' && given.kind !== 'base_url') return { documentation: given };
    // D429: an address a person gave is read as a page (a description file is one whatever is asked for); a well-known address as a description.
    const read = (url: string, prefer: 'page' | 'description' = 'page') => deps.services.call(fetchDocument, { body: { url, prefer } }, call(ctx));
    if (given.kind === 'url') {
      await say(`Reading ${given.url}`);
      const got = await read(given.url);
      if (got.outcome === 'absent') {
        throw new AppError('validation', `nothing Silo can read is at that address (HTTP ${got.status})`, { code: 'build.document_absent', details: { stage: 'parse', status: got.status } });
      }
      const recognised = recognise(got.text, got.contentType, got.url);
      // Documentation for people (D368): the page as read, so its section can be read too.
      const page = recognised.documentation.kind === 'text' ? readPage(got.text, got.contentType, got.url) : undefined;
      return { documentation: recognised.documentation, fetched: { input: 'url', url: got.url, truncated: recognised.truncated }, ...(page === undefined ? {} : { page }) };
    }
    if (baseUrl === undefined) throw new AppError('validation', 'a base URL alone needs the base URL', { code: 'build.base_url_required', details: { stage: 'parse' } });
    for (const path of WELL_KNOWN) {
      const url = path.startsWith('?') ? `${baseUrl.replace(/\/$/, '')}${path}` : `${baseUrl.replace(/\/$/, '')}${path}`;
      const got = await read(url, 'description').catch(() => undefined);
      if (got === undefined || got.outcome === 'absent') continue;
      const recognised = recognise(got.text, got.contentType, got.url);
      if (isDescription(recognised.documentation)) return { documentation: recognised.documentation, fetched: { input: 'base_url', url: got.url, truncated: false } };
    }
    throw new AppError('validation', 'the system publishes no description at its usual addresses: give its specification or documentation', {
      code: 'build.parse_no_description', details: { stage: 'parse', tried: WELL_KNOWN.length },
    });
  }

  type DraftState = { membershipId: string; status: 'writing' | 'done' | 'failed'; lines: { at: string; text: string }[]; connectionId: string | null;
    error: { code: string; message: string } | null; jobId?: string | undefined };
  /** A draft's state as its page follows it (D368), as kept, or afresh where it has gone. */
  async function draftState(ctx: Pick<Context, 'request'>, draftId: string, jobId: string, membershipId: string): Promise<DraftState> {
    const held = await deps.data?.read(connectorDraftKeys, connectorDraftKeys.key(ctx.request.organisationId!, { draftId }));
    return held === undefined ? { membershipId, status: 'writing', lines: [], connectionId: null, error: null, jobId } : { ...held, jobId };
  }
  async function saveDraft(ctx: Pick<Context, 'request'>, draftId: string, state: DraftState): Promise<void> {
    await deps.data?.put(connectorDraftKeys, connectorDraftKeys.key(ctx.request.organisationId!, { draftId }), { ...state, lines: state.lines.slice(-300) });
  }

  async function draftOne(ctx: Context, input: DraftInput, say: Say = silent): Promise<BuildView> {
      builder(ctx);
      // Enterprise only (D76): refused before any model call is made or charged.
      requireBuilder(await inTransaction(control, ctx.request, (db) => planGates(db, ctx.request.organisationId!), { readOnly: true }), 'ai');
      const key = ctx.idempotencyKey!;
      // An address (16.3 inputs 1 to 3) becomes the document found there.
      const { documentation, fetched, page } = await resolveDocumentation(ctx, input.documentation, input.baseUrl, say);
      // Parse.
      let draft: Draft | undefined;
      let emailCounts: EmailDraftCounts | undefined;
      let notes: string[] = [];
      let description: string | undefined;
      let document: { objects: unknown[] } & Record<string, unknown>;
      let written: Awaited<ReturnType<typeof writeFromDocumentation>> | undefined;
      const model = documentation.kind === 'text';
      if (documentation.kind === 'pages') {
        // D327, limit 8: a system with only web pages: drafted to be signed in to through its agent, written once its pages are seen.
        if (input.baseUrl === undefined) throw new AppError('validation', 'a system\'s pages are reached at its address: give it', { code: 'build.base_url_required', details: { stage: 'parse' } });
        if (input.sandbox.agentPoolId === undefined) {
          throw new AppError('validation', 'a system\'s pages are reached through a Silo Agent on its network: choose the agent', { code: 'build.agent_required', details: { stage: 'parse' } });
        }
        document = pagesStub({ name: input.name, provider: input.provider ?? input.name, version: RELEASE }, input.baseUrl) as never;
      } else if (documentation.kind === 'text') {
        // D364: documentation for people: the model writes the manifest itself; D368: from the whole section an address is in.
        const source = page === undefined ? { pasted: documentation } : { section: await readSection(ctx, page, say) };
        written = await writeFromDocumentation(ctx, { name: input.name, provider: input.provider, baseUrl: input.baseUrl }, source, say);
        document = written.manifest as never;
        notes = written.findings.cannot.map((c) => `cannot:${c.what}`.slice(0, 300));
      } else if (isDescribed(documentation)) {
        // A typed description: compiled as the visual builder imports it, with no model (spec 14.4's discovery models).
        const identity = { name: input.name, provider: input.provider ?? input.name };
        const d = documentation;
        const imported = d.kind === 'email' ? draftFromNotifications(d.samples, identity)
          : d.kind === 'wsdl' ? importWsdl(d.text, identity)
            : d.kind === 'odata' ? importOdataMetadata(d.text, identity, input.baseUrl) : importGraphql(d.text, identity, input.baseUrl);
        document = { ...imported.document, identity: { ...imported.document.identity, version: RELEASE } } as never;
        notes = imported.notes;
        if ('counts' in imported) emailCounts = imported.counts as EmailDraftCounts;
      } else {
        // An OpenAPI document: compiled without a model.
        ({ draft, notes } = draftFromOpenApi(parseOpenApi(documentation.text)));
        description = documentation.text;
        const compiled = compileDraft(draft, { name: input.name, provider: input.provider ?? input.name, version: RELEASE }, input.baseUrl);
        notes = [...notes, ...compiled.notes.map((n) => `${n.object}:${n.note}`)];
        document = compiled.document as never;
      }
      if (document.objects.length === 0) {
        throw new AppError('validation', 'the documentation gave no object Silo could draft', {
          code: 'build.parse_no_objects', details: { stage: 'parse', notes: notes.join(';').slice(0, 500) },
        });
      }
      const { manifest, issues } = fullIssues(document);
      if (manifest === undefined) {
        throw new ContractViolation('the drafted connector is not a valid manifest', 'build.parse_invalid',
          issues.slice(0, 50).map((i) => ({ path: i.path, code: i.code, message: i.message })));
      }
      await say('Creating the connector and its sandbox connection');
      const connector = await deps.services.call(createConnector, {
        body: { slug: input.slug, name: input.name, provider: input.provider ?? written?.maker ?? input.name, sourceRoute: 'ai' },
      }, { ...call(ctx), idempotencyKey: derivedKey(key, 'connector') });
      const saved = await saveVersion(deps.services, call(ctx), connector.id, manifest, key, 'draft');
      // Spec 16.3: generation is metered; a connector drafted without a model call is not generated.
      let charged = false;
      if (model) {
        const outcome = await deps.services.call(charge, {
          body: { operation: 'connector_generation', correlationId: connector.id, connectorManifestId: saved.id },
        }, { ...call(ctx), idempotencyKey: derivedKey(key, 'charge') });
        charged = outcome.charged;
      }
      const sandbox = await sandboxOn(deps.services, call(ctx), connector.id, saved.id, key, { create: input.sandbox });
      const findings: ParseFindings = {
        source: documentation.kind, model, charged, objects: manifest.objects.length,
        fields: manifest.objects.reduce((n, o) => n + o.fields.length, 0), notes: notes.slice(0, 100),
        ...(draft === undefined ? { described: true as const } : { draft }), ...(emailCounts === undefined ? {} : { email: emailCounts }),
        ...(written === undefined ? {} : { documentation: written.documentation, written: written.findings }),
        ...(fetched === undefined ? {} : { fetched }),
        ...(description === undefined ? {} : { description }),
        ...(documentation.kind === 'pages' ? { described: true as const, pages: { address: input.baseUrl!, explored: false } } : {}),
      };
      await record(ctx, sandbox.id, saved.id, 'parse', 'completed', findings, null);
      await inTransaction(control, ctx.request, (db) => recordConnectEvent(db, {
        organisationId: ctx.request.organisationId!, correlationId: ctx.correlationId, event: 'connector_build_started',
        membershipId: ctx.request.membershipId ?? null, servicePrincipalId: ctx.request.servicePrincipalId ?? null, resourceType: 'connector', resourceId: connector.id,
        detail: { connection_id: sandbox.id, source: documentation.kind, objects: manifest.objects.length, charged },
      }));
      return view(ctx, sandbox);
  }

  return {
    draft: (ctx: Context, input: DraftInput) => draftOne(ctx, input),

    /** D428: a draft written now, in a list's job, each step said as it goes. */
    draftNow: (ctx: Context, input: DraftInput, say: Say) => draftOne(ctx, input, say),

    /** D428: probe, reconcile, conform and propose now, in a list's job, as whoever asked. */
    async testNow(ctx: Context, connectionId: string, signal: AbortSignal): Promise<BuildView> {
      const connection = await load(ctx, connectionId, 'member_or_principal');
      parseOf(await rowsOf(ctx, connectionId));
      await pipeline(call(ctx), connectionId, ctx.idempotencyKey!, signal);
      return view(ctx, await deps.services.call(getConnection, { params: { connectionId: connection.id } }, call(ctx)));
    },

    /** D428: whether Silo wrote this connection's connector from documentation (its build is here), rather than the catalogue. */
    async written(ctx: Context, connectionId: string): Promise<boolean> {
      return (await rowsOf(ctx, connectionId)).some((r) => r.stage === 'parse' && r.status === 'completed');
    },


    /**
     * D368: a draft written in the background: answered at once with its id; each step said in
     * redis-data as it happens, for the person who started it to follow; the sandbox connection
     * at the end, or why it stopped. Refused at once where it would be refused at all.
     */
    async startDraft(ctx: Context, input: DraftInput): Promise<{ draftId: string }> {
      builder(ctx);
      const membershipId = member(ctx);
      if (deps.data === undefined) throw new AppError('configuration', 'drafts in the background need redis-data', { code: 'build.no_store' });
      requireBuilder(await inTransaction(control, ctx.request, (db) => planGates(db, ctx.request.organisationId!), { readOnly: true }), 'ai');
      const doc = input.documentation;
      // Background work (4 Dec 2026): documentation the model reads, kept until the job has written it. Anything else is drafted in the request.
      if (doc.kind !== 'text' && doc.kind !== 'url') {
        throw new AppError('validation', 'only documentation the model reads (an address, or pasted text) is written in the background', { code: 'build.draft_kind' });
      }
      const draftId = uuidv7();
      const jobId = await inTransaction(control, ctx.request, async (db) => {
        const job = await enqueueJob(db, ctx.request, { kind: BUILDER_JOBS.draft, service: 'connector-builder', subject: { draftId } });
        await connectorDraftRequestRepo.insert(db, {
          id: draftId, organisationId: ctx.request.organisationId!, name: input.name, slug: input.slug, provider: input.provider ?? null,
          documentationKind: doc.kind, documentationTitle: doc.kind === 'text' ? doc.title : null, documentation: doc.kind === 'text' ? doc.text : doc.url,
          baseUrl: input.baseUrl ?? null, sandboxName: input.sandbox.name, owningScopeId: input.sandbox.owningScopeId,
          parameters: (input.sandbox.parameters ?? {}) as never, backgroundJobId: job.id, requestedBy: membershipId,
        });
        return job.id;
      });
      await deps.data.put(connectorDraftKeys, connectorDraftKeys.key(ctx.request.organisationId!, { draftId }), {
        membershipId, status: 'writing', lines: [{ at: new Date().toISOString(), text: 'Started' }], connectionId: null, error: null, jobId,
      });
      deps.wake?.();
      return { draftId };
    },

    /** D368: a draft as it goes, for the member who started it; anyone else's is not found. */
    async getDraft(ctx: Context, draftId: string) {
      const membershipId = member(ctx);
      const state = deps.data === undefined ? undefined : await deps.data.read(connectorDraftKeys, connectorDraftKeys.key(ctx.request.organisationId!, { draftId }));
      if (state !== undefined) {
        if (state.membershipId !== membershipId) throw new AppError('not_found', 'no such draft', { code: 'build.draft_not_found' });
        return { draftId, status: state.status, lines: state.lines, connectionId: state.connectionId, error: state.error };
      }
      // Its lines gone with their time: how it ended, from what was asked for and its job.
      const asked = await inTransaction(control, ctx.request, async (db) => {
        const request = await connectorDraftRequestRepo.findById(db, draftId);
        return request === undefined ? undefined : { request, job: await backgroundJobRepo.findById(db, request.backgroundJobId) };
      }, { readOnly: true });
      if (asked === undefined || asked.request.requestedBy !== membershipId || asked.job === undefined) {
        throw new AppError('not_found', 'no such draft', { code: 'build.draft_not_found' });
      }
      const { job } = asked;
      const written = job.status === 'succeeded' ? String((job.result as Record<string, unknown> | null)?.['connectionId'] ?? '') || null : null;
      return {
        draftId, status: job.status === 'succeeded' ? 'done' as const : job.status === 'queued' || job.status === 'running' ? 'writing' as const : 'failed' as const,
        lines: [], connectionId: written,
        error: job.status === 'failed' || job.status === 'interrupted' || job.status === 'cancelled'
          ? { code: job.failureCode ?? 'build.draft_stopped', message: job.failureMessage ?? 'The draft stopped.' } : null,
      };
    },

    async probe(ctx: Context, connectionId: string): Promise<BuildView> {
      const connection = await load(ctx, connectionId, 'member_or_principal');
      const rows = await rowsOf(ctx, connectionId);
      parseOf(rows);
      if (rows.some((r) => r.status === 'running' && Date.now() - Date.parse(r.startedAt) < STALE_MS) || await building(ctx, connectionId)) {
        throw new AppError('conflict', 'this build is already being probed', { code: 'build.running' });
      }
      // A job (4 Dec 2026): probe, reconcile, conform and propose run after the reply, as whoever asked.
      await queue(ctx, BUILDER_JOBS.probe, connectionId);
      return view(ctx, connection);
    },

    /**
     * D378, "Read it again" on a connection in use: its connector is built again from the documentation it was written from,
     * every object it documented (those left out before included), as a candidate version read, inferred and tested while
     * the connection keeps serving the version it runs; once the candidate passes, the connection moves to it in one step.
     * Only a connector Silo wrote from documentation; anything else is repaired from its Health.
     */
    async rebuild(ctx: Context, connectionId: string): Promise<BuildView> {
      const connection = await load(ctx, connectionId, 'member_or_principal');
      if (connection.status !== 'active' && connection.status !== 'verified') {
        throw new AppError('conflict', 'Read it again rebuilds a connection in use; one still being built is read again from its build', {
          code: 'build.not_live', details: { status: connection.status },
        });
      }
      const rows = await rowsOf(ctx, connectionId);
      const written = rows.find((r) => r.stage === 'parse' && r.status === 'completed');
      if (written === undefined) {
        throw new AppError('conflict', 'only a connector Silo wrote from documentation can be read again: repair this one from its Health, or connect the system again', {
          code: 'build.not_written',
        });
      }
      if (rows.some((r) => r.status === 'running' && Date.now() - Date.parse(r.startedAt) < STALE_MS) || await building(ctx, connectionId)) {
        throw new AppError('conflict', 'this connection is already being read', { code: 'build.running' });
      }
      // A job (4 Dec 2026): written again, read, tested and applied after the reply, as whoever asked.
      await queue(ctx, BUILDER_JOBS.rebuild, connectionId);
      return view(ctx, connection);
    },

    /** D432: whether this Silo runs providers' own tools for people, and where. */
    setupEnvironment(): { available: boolean; where: 'docker' | 'kubernetes' | null } {
      return { available: deps.setup !== undefined, where: deps.setup?.kind ?? null };
    },

    /**
     * D433, "Set it up for me": what the connection's way of signing in needs, made at the provider with its own tool, as
     * a background job as whoever asked. The person's values for the tool are sealed at once by the credential service and
     * held, sealed, for that job alone (minutes), never in its record; the job takes them once.
     */
    async provision(ctx: Context, connectionId: string, values: Readonly<Record<string, string>>): Promise<{ jobId: string }> {
      if (deps.setup === undefined || deps.data === undefined) {
        throw new AppError('unavailable', 'this Silo does not run providers\' own tools: set it up at the provider by the steps shown', { code: 'setup.unavailable' });
      }
      const connection = await load(ctx, connectionId);
      if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no changes', { code: 'connection.revoked' });
      const live = await manifestOf(ctx, connection);
      if (needsAuthOption(live.manifest, connection.authOption)) {
        throw new AppError('conflict', 'choose how this connection signs in first', { code: 'connection.auth_option_needed' });
      }
      const p = manifestForConnection(live.manifest, connection).auth.provision;
      if (p === undefined) throw new AppError('conflict', 'this way of signing in is set up at the provider by the steps shown', { code: 'setup.not_offered' });
      const unknown = Object.keys(values).filter((k) => !p.signIn.some((f) => f.name === k));
      const missing = p.signIn.filter((f) => (values[f.name] ?? '').trim() === '').map((f) => f.label);
      if (unknown.length > 0 || missing.length > 0) {
        throw new AppError('validation', missing.length > 0 ? `give ${missing.join(', ')}` : 'the tool takes no such value', {
          code: 'setup.values_invalid', details: { missing: missing.join(', ').slice(0, 200), unknown: unknown.join(',').slice(0, 200) },
        });
      }
      const ref = uuidv7();
      const binding = { table: 'connect.connections', id: connectionId, setup: ref };
      const sealed = await deps.services.call(sealRecordValues, {
        body: { items: [{ binding, value: Buffer.from(JSON.stringify(values), 'utf8').toString('base64') }] },
      }, call(ctx));
      const organisationId = ctx.request.organisationId!;
      await deps.data.put(connectorSetupKeys, connectorSetupKeys.key(organisationId, { ref }), { sealed: sealed.items[0]!, membershipId: ctx.request.membershipId ?? '' });
      const job = await inTransaction(control, ctx.request, (db) => enqueueJob(db, ctx.request, {
        kind: BUILDER_JOBS.signInSetup, service: 'connector-builder', subject: { connectionId, ref },
      }));
      deps.wake?.();
      return { jobId: job.id };
    },

    /**
     * D431: a sign-in the system refused, read for whose it is to put right. The connector's, on a connector Silo wrote
     * whose connection is still being set up, is corrected in the background as whoever asked (connector_sign_in_repair);
     * the person's is said to them with what to change. A connector Silo did not write is a ticket's; a connection in use
     * is told so (its sign-in is corrected while it is being set up).
     */
    async repairSignIn(ctx: Context, connectionId: string, input: { said: string; error?: string | undefined; source: 'authorise' | 'token' | 'read' | 'person' })
      : Promise<{ outcome: 'repairing' | 'person' | 'not_ours' | 'in_use'; fix: string | null; withheld: string[] }> {
      const connection = await load(ctx, connectionId, 'member_or_principal');
      const live = await manifestOf(ctx, connection);
      const way = manifestForConnection(live.manifest, connection).auth;
      // What a person pasted is kept as what a system says is: short, and nothing that could be a secret or a value.
      const said = providerWords(input.said) ?? 'It refused the sign-in.';
      // D434: a scope the connection connects without, which it named: what needed it is left out, by the person's choice.
      const leftOut = scopesNamed(said, connection.scopesLeftOut);
      if (leftOut.length > 0) {
        return { outcome: 'person', withheld: [], fix: `That needs ${leftOut.join(', ')}, which this connection connects without, as you chose, so Silo leaves out what needs it. Once ${connection.provider} allows it, ask for it again on the connection's setup.` };
      }
      const fault = signInFault({ error: input.error, said, asked: way.scopes });
      const withheld = fault.why === 'restricted' ? scopesNamed(said, way.scopes) : [];
      if (withheld.length > 0) return { outcome: 'person', fix: withheldFix(connection.provider, withheld, 'sign in'), withheld };
      if (fault.whose === 'person') return { outcome: 'person', fix: PERSON_FIX[fault.why as keyof typeof PERSON_FIX], withheld: [] };
      if (connection.status !== 'draft' && connection.status !== 'probing') {
        return { outcome: 'in_use', withheld: [], fix: `${connection.provider} refused how this connector asks to sign in. It is in use, so Silo has not changed it: raise a ticket with what ${connection.provider} said, and it is corrected for you.` };
      }
      const written = (await rowsOf(ctx, connectionId)).some((r) => r.stage === 'parse' && r.status === 'completed' && (r.findings as Partial<ParseFindings> | null)?.model === true);
      if (!written) {
        return { outcome: 'not_ours', withheld: [], fix: `${connection.provider} refused how this connector asks to sign in, and Silo did not write it: raise a ticket with what ${connection.provider} said.` };
      }
      await inTransaction(control, ctx.request, (db) => enqueueJob(db, ctx.request, {
        kind: BUILDER_JOBS.signInRepair, service: 'connector-builder',
        subject: { connectionId, said, ...(input.error === undefined ? {} : { error: input.error }), source: input.source },
      }));
      deps.wake?.();
      return { outcome: 'repairing', fix: null, withheld: [] };
    },

    async get(ctx: Context, connectionId: string): Promise<BuildView> {
      const connection = await load(ctx, connectionId, 'member_or_principal');
      await carryOnIfPassed(ctx, connection);
      return view(ctx, connection);
    },

    async preview(ctx: Context, connectionId: string, object: string, limit: number) {
      await load(ctx, connectionId);
      const out = await deps.services.call(readObject, { body: { connectionId, reason: 'probe', step: { object, limit } } }, call(ctx));
      return { rows: out.rows };
    },

    async confirm(ctx: Context, connectionId: string, decisions: {
      object: string; accept: boolean; objectType?: string | undefined; identifier?: string[] | undefined;
      properties?: { field: string; property: string }[] | undefined;
    }[]): Promise<BuildView> {
      const membershipId = member(ctx);
      let connection = await load(ctx, connectionId);
      const rows = await rowsOf(ctx, connectionId);
      const proposed = [...rows].reverse().find((r) => r.stage === 'propose_mapping' && r.status === 'completed');
      const proposals = mappingProposal.array().safeParse((proposed?.findings as { proposals?: unknown } | null)?.proposals);
      if (!proposals.success) throw new AppError('conflict', 'nothing is proposed yet: probe the build first', { code: 'build.not_ready' });
      const byObject = new Map<string, MappingProposal>(proposals.data.map((p) => [p.object, p]));
      for (const d of decisions) {
        const p = byObject.get(d.object);
        if (p === undefined) throw new AppError('validation', `${d.object} was not proposed`, { code: 'build.object_unknown' });
        const fields = new Set(p.properties.map((x) => x.field));
        for (const f of [...(d.identifier ?? []), ...(d.properties ?? []).map((x) => x.field)]) {
          if (!fields.has(f)) throw new AppError('validation', `${d.object} has no field ${f}`, { code: 'build.field_unknown' });
        }
      }
      const accepted = decisions.filter((d) => d.accept);
      const confirmed = accepted.map((d) => {
        const p = byObject.get(d.object)!;
        const corrected = d.objectType !== undefined || d.identifier !== undefined || d.properties !== undefined;
        const properties = new Map(p.properties.map((x) => [x.field, x.property]));
        for (const x of d.properties ?? []) properties.set(x.field, x.property);
        return {
          object: d.object, objectType: d.objectType ?? p.objectType, identifier: d.identifier ?? p.identifier, corrected,
          properties: [...properties].map(([field, property]) => ({ field, property })),
        };
      });
      await inTransaction(control, ctx.request, async (db) => {
        await probeRunRepo.insert(db, {
          id: uuidv7(), organisationId: ctx.request.organisationId!, connectionId, manifestId: connection.manifestId, stage: 'confirm',
          status: 'completed', completedAt: new Date().toISOString(),
          findings: { confirmed, rejected: decisions.filter((d) => !d.accept).map((d) => d.object), by: membershipId } as never,
        });
        // Spec 16.6: the event a reviewer reads first, naming who decided an object is a type.
        for (const c of confirmed) {
          await recordConnectEvent(db, {
            organisationId: ctx.request.organisationId!, correlationId: ctx.correlationId, event: 'mapping_confirmed', membershipId,
            resourceType: 'connection', resourceId: connectionId,
            detail: { object: c.object, object_type: c.objectType.slice(0, 200), corrected: c.corrected, properties: c.properties.length },
          });
        }
      });
      // Verify: confirmed by the registry under connector.verify, private tier, writes off.
      if (connection.status === 'probing') {
        try {
          connection = await deps.services.call(changeConnectionStatus, {
            params: { connectionId }, body: { move: 'confirm', version: connection.version },
          }, call(ctx));
          // D379: confirmed, its objects become types at once, as the person who confirmed it decided: named and told
          // apart as they said, and none they left out.
          const types = await automaticTypes(call(ctx), connectionId, [
            ...confirmed.map((c) => ({ object: c.object, accept: true, displayName: c.objectType, identifier: c.identifier })),
            ...decisions.filter((d) => !d.accept).map((d) => ({ object: d.object, accept: false })),
          ]);
          await record(ctx, connectionId, connection.manifestId, 'verify', 'completed', { status: connection.status, tier: connection.trustTier, writes: connection.writesEnabled, types }, null);
          // D400: what its text holds (receipts, invoices) found, and kept as a table where Silo may, after this answers.
          if (types['outcome'] === 'applied') {
            void deps.services.call(findTextTables, { params: { connectionId } }, call(ctx)).catch((error: unknown) => {
              deps.logger.warn('what a connection\'s text holds was not looked for', { event: 'build.text_tables_failed', resourceId: connectionId, errorCode: isAppError(error) ? error.code : 'unknown' });
            });
          }
        } catch (error) {
          if (!isAppError(error)) throw error;
          await record(ctx, connectionId, connection.manifestId, 'verify', 'failed', null, { code: error.code });
        }
      }
      return view(ctx, connection);
    },

    async close(): Promise<void> {
      // The builder's work is jobs now: this service's worker lets them finish within its drain time, and a lost one is claimed again.
    },

    /** Background work (4 Dec 2026): the builder's jobs, run by this service's worker as whoever asked. */
    jobs(): JobHandler[] {
      const asCall = (run: Parameters<JobHandler['run']>[0]): Context => ({ request: run.ctx.request, correlationId: run.ctx.correlationId, idempotencyKey: run.job.id });
      const connectionOf = (run: Parameters<JobHandler['run']>[0]) => String((run.job.subject as Record<string, unknown>)['connectionId']);
      return [
        {
          kind: BUILDER_JOBS.draft,
          async run(run) {
            const draftId = String((run.job.subject as Record<string, unknown>)['draftId']);
            const ctx = asCall(run);
            const request = await inTransaction(control, ctx.request, (db) => connectorDraftRequestRepo.findById(db, draftId), { readOnly: true });
            if (request === undefined) throw new AppError('not_found', 'the draft asked for is no longer there', { code: 'build.draft_not_found' });
            const input: DraftInput = {
              name: request.name, slug: request.slug, ...(request.provider === null ? {} : { provider: request.provider }),
              documentation: request.documentationKind === 'text' ? { kind: 'text', title: request.documentationTitle!, text: request.documentation } : { kind: 'url', url: request.documentation },
              ...(request.baseUrl === null ? {} : { baseUrl: request.baseUrl }),
              sandbox: { name: request.sandboxName, owningScopeId: request.owningScopeId, parameters: request.parameters as Record<string, string> },
            };
            const state = await draftState(ctx, draftId, run.job.id, request.requestedBy);
            const say: Say = async (text) => {
              state.lines.push({ at: new Date().toISOString(), text: text.slice(0, 600) });
              await saveDraft(ctx, draftId, state);
            };
            await run.stage('writing');
            try {
              const built = await draftOne(ctx, input, say);
              state.status = 'done';
              state.connectionId = built.connectionId;
              await say('Done: the build is ready to probe');
              return { draftId, connectionId: built.connectionId };
            } catch (error) {
              state.status = 'failed';
              state.error = isAppError(error) ? { code: error.code, message: error.message.slice(0, 1_000) } : { code: 'build.internal', message: 'the draft stopped' };
              await saveDraft(ctx, draftId, state);
              throw error;
            }
          },
          async ended(job, end, ctx) {
            if (end === 'failed') return;
            const draftId = String((job.subject as Record<string, unknown>)['draftId']);
            const state = await draftState(ctx, draftId, job.id, job.requestedBy!);
            state.status = 'failed';
            state.error = end === 'cancelled' ? { code: 'build.draft_cancelled', message: 'Cancelled before it was written.' }
              : { code: 'jobs.interrupted', message: 'Silo stopped while writing it. Start it again.' };
            await saveDraft(ctx, draftId, state);
          },
        },
        { kind: BUILDER_JOBS.probe, async run(run) { const id = connectionOf(run); await pipeline(call(asCall(run)), id, run.job.id, run.signal); return { connectionId: id }; } },
        {
          kind: BUILDER_JOBS.rebuild,
          async run(run) {
            const ctx = asCall(run);
            const connectionId = connectionOf(run);
            const connection = await load(ctx, connectionId, 'member_or_principal');
            const written = (await rowsOf(ctx, connectionId)).find((r) => r.stage === 'parse' && r.status === 'completed');
            if (written === undefined) throw new AppError('conflict', 'only a connector Silo wrote from documentation can be read again', { code: 'build.not_written' });
            rebuilds.set(connectionId, { live: connection.manifestId, candidate: written.manifestId });
            try {
              // A connector the AI wrote is written again from the documentation it was given, under what the writer knows now (a
              // source's search, D380); then read, tested and applied as any rebuild.
              await rewrite(call(ctx), connection, written, run.job.id);
              await pipeline(call(ctx), connectionId, run.job.id, run.signal);
            } finally {
              rebuilds.delete(connectionId);
            }
            return { connectionId };
          },
        },
        {
          kind: BUILDER_JOBS.signInRepair,
          async run(run) {
            const ctx = asCall(run);
            const subject = run.job.subject as { connectionId: string; said: string; error?: string };
            const connection = await load(ctx, subject.connectionId, 'member_or_principal');
            await run.stage('correcting');
            const out = await correctSignIn(call(ctx), connection, { said: subject.said, ...(subject.error === undefined ? {} : { error: subject.error }) }, run.job.id);
            // Nothing in the documentation to correct it by: said to the person, with what the system said, for a ticket.
            if (!out.corrected) {
              await record(call(ctx), connection.id, connection.manifestId, 'probe', 'failed', { signIn: { said: subject.said } }, { code: 'build.sign_in_uncorrected' });
            }
            return { connectionId: subject.connectionId, corrected: out.corrected, changes: out.changes.join('; ').slice(0, 1_000) };
          },
        },
        {
          kind: BUILDER_JOBS.signInSetup,
          async run(run) {
            const ctx = asCall(run);
            const subject = run.job.subject as { connectionId: string; ref: string };
            const connection = await load(ctx, subject.connectionId, 'member_or_principal');
            // The person's values, taken once: read, removed, opened by the credential service, held only while the tool runs.
            const where = connectorSetupKeys.key(ctx.request.organisationId!, { ref: subject.ref });
            const held = await deps.data?.read(connectorSetupKeys, where);
            await deps.data?.remove(connectorSetupKeys, where);
            if (held === undefined || held.membershipId !== (ctx.request.membershipId ?? '')) {
              throw new AppError('conflict', 'what was given for the tool is no longer held: give it again', { code: 'setup.values_gone' });
            }
            const opened = await deps.services.call(openRecordValues, {
              body: { items: [{ binding: { table: 'connect.connections', id: subject.connectionId, setup: subject.ref }, sealed: held.sealed }] },
            }, call(ctx));
            const values = JSON.parse(Buffer.from(opened.items[0]!, 'base64').toString('utf8')) as Record<string, string>;
            await run.stage('setting_up');
            const out = await setUp(call(ctx), connection, values, run.job.id, run.signal);
            return {
              connectionId: subject.connectionId, outcome: out.outcome, made: out.made.join('; ').slice(0, 1_000),
              ask: JSON.stringify(out.ask).slice(0, 2_000), clientId: out.clientId ?? '', said: out.said ?? '', fix: out.fix ?? '',
              withheld: out.withheld.join(' ').slice(0, 2_000),
            };
          },
        },
        {
          kind: BUILDER_JOBS.carryOn,
          async run(run) {
            const connectionId = connectionOf(run);
            await carryOnFromRun(call(asCall(run)), connectionId, String((run.job.subject as Record<string, unknown>)['conformanceRunId']));
            return { connectionId };
          },
        },
      ];
    },
  };
}

export type ConnectorBuilder = ReturnType<typeof createConnectorBuilder>;
