// The model's part of the builder (spec 16.3; D364): it writes the manifest itself, through the
// model gateway's connector_generation role, from the system's documentation.
//
// What it is given: the documentation, written for the system and never a record, with its
// example values set aside (an address or long number becomes a word naming its kind); on a
// later round the manifest it wrote and what Silo found: the checks it failed, or what each
// object did when read (refused with a code and status, or no records, with where the
// response's records sit and their fields' names and types), never a value. Its answer: the
// manifest as JSON text, pages to read first, or what cannot be connected and why. The answer
// is checked by the gateway and again here, and is refused, never repaired.

import { z } from 'zod';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { withoutValuePatterns } from '../../utils/redaction.util.ts';
import type { Call } from '../visual-builder/versions.service.ts';
import { BULK_INSTRUCTIONS, GUIDE_INSTRUCTIONS, PROVISION_INSTRUCTIONS, WRITE_INSTRUCTIONS, WRITES_INSTRUCTIONS } from './manifestGuide.service.ts';
import { writtenBulk, writtenManifest, writtenProvision, writtenWrites } from './writtenManifest.service.ts';

/** What the model answers. No defaults: an output schema may not carry one (spec 62.3). */
export const writtenSchema = z.strictObject({
  /** The manifest, typed throughout (writtenManifest.service.ts), so nothing in it is escaped twice. */
  manifest: writtenManifest.nullable(),
  // Lists and text Silo trims itself, rather than refusing an answer for one item or word too many
  // (Vertex AI does not hold a model to a list's length: vertexSchema). Trimmed where used.
  /** D368: the company that makes the system, as the documentation names it. */
  maker: z.string().max(2_000).nullable(),
  /**
   * D367: what the person does outside Silo first; its own key, typed, so it never unbalances the manifest's text. D430:
   * one for each way of signing in that needs steps outside Silo, way naming it.
   */
  connectGuides: z.array(z.strictObject({
    way: z.string().max(200),
    steps: z.array(z.strictObject({ title: z.string().max(2_000), detail: z.string().max(20_000), url: z.string().max(4_000).nullable() })),
    source: z.string().max(4_000).nullable(),
  })),
  read: z.array(z.string().max(4_000)),
  cannot: z.array(z.strictObject({ what: z.string().max(2_000), why: z.string().max(8_000) })),
});
export type Written = z.infer<typeof writtenSchema>;

export interface Page { title: string; text: string }

/** What a later round adds: the manifest written last and what Silo found, as lines. */
export interface Feedback {
  manifest: string;
  /** D429: a refused answer (out of shape, or cut off) and what the tests found are said as such, never asked again blind. */
  heading: 'The checks it failed' | 'What Silo found when it read it' | 'What its tests found' | 'Why your last answer was refused'
    // D431: a sign-in the system refused, in its own words.
    | 'What the system said when signing in';
  found: string[];
}

const PAGE_CHARS = 20_000;
/** Documentation the model is sent at most, in pages. */
export const MAX_PAGES = 40;
/**
 * D428: what one request may carry of documentation and of what Silo found, in bytes, so that with the instructions and
 * the answer's schema it stays within the model gateway's request bound (256 KB unless a cell sets more). Documentation
 * beyond it was refused whole by the gateway (a large API's reference, read whole, failed to draft at all).
 */
export const REQUEST_TEXT_BYTES = 180_000;
const FEEDBACK_BYTES = 60_000;

const bytesOf = (p: Page): number => Buffer.byteLength(p.text, 'utf8') + Buffer.byteLength(p.title, 'utf8');

/** Pages in order up to a number of bytes: the last that does not fit cut to what does, the rest left out. */
/**
 * ENG-663: how many of the leading pages fit whole within the budget (pure): those every round of a step sends unchanged,
 * whatever its correction's notes take of the rest (at most FEEDBACK_BYTES), so the route may cache them.
 */
export function wholeWithin(pages: readonly Page[], budget: number): number {
  let left = budget;
  let n = 0;
  for (const p of pages) {
    const size = bytesOf(p);
    if (size > left) break;
    left -= size;
    n += 1;
  }
  return n;
}

/** ENG-663: the cache hint for a step whose rounds resend its first `stable` pages: none where none are whole. */
const repeated = (stable: number) => (stable > 0 ? { cache: { documentationPages: Math.min(stable, 100) } } : {});

export function within(pages: readonly Page[], budget: number): Page[] {
  const out: Page[] = [];
  let left = budget;
  for (const p of pages) {
    const size = bytesOf(p);
    if (size <= left) {
      out.push(p);
      left -= size;
      continue;
    }
    if (left > 2_000) {
      let text = p.text.slice(0, Math.max(0, left - Buffer.byteLength(p.title, 'utf8')));
      while (text !== '' && bytesOf({ title: p.title, text }) > left) text = text.slice(0, Math.floor(text.length * 0.9));
      if (text !== '') out.push({ title: p.title, text });
    }
    break;
  }
  return out;
}

/** Text as pages of at most 20,000 characters, each titled, example values set aside. */
export function pagesOf(title: string, text: string): Page[] {
  const clean = withoutValuePatterns(text).text;
  const named = withoutValuePatterns(title.slice(0, 180)).text || 'Documentation';
  const pages: Page[] = [];
  for (let at = 0; at < clean.length; at += PAGE_CHARS) {
    pages.push({ title: at === 0 ? named : `${named} (continued)`, text: clean.slice(at, at + PAGE_CHARS) });
  }
  return pages.filter((p) => p.text.trim() !== '');
}

export async function writeManifest(services: ServiceClient, call: Call, input: { system: string; documentation: readonly Page[]; feedback?: Feedback | undefined })
  : Promise<{ written: Written; callId: string; tokens: number }> {
  const feedback = input.feedback === undefined ? [] : within([
    ...pagesOf('The manifest you wrote', input.feedback.manifest),
    ...pagesOf(input.feedback.heading, input.feedback.found.join('\n')),
  ], FEEDBACK_BYTES);
  const documentation = within(input.documentation.slice(0, MAX_PAGES), REQUEST_TEXT_BYTES - feedback.reduce((n, p) => n + bytesOf(p), 0));
  // ENG-663: the pages every correction round resends unchanged, ahead of its notes, cached between rounds.
  const stable = wholeWithin(input.documentation.slice(0, MAX_PAGES), REQUEST_TEXT_BYTES - FEEDBACK_BYTES);
  const question = input.feedback === undefined
    ? `Write the manifest for ${input.system.slice(0, 200)}.`
    : `Correct the manifest you wrote for ${input.system.slice(0, 200)}: ${input.feedback.heading.toLowerCase()} is given.`;
  const result = await services.call(callModel, {
    body: {
      role: 'connector_generation',
      instructions: WRITE_INSTRUCTIONS,
      vocabulary: { documentation: [...documentation, ...feedback].slice(0, 100) },
      question,
      // No bound of its own: a manifest is as long as the system needs, up to the route's.
      output: outputSpec('connector_manifest', writtenSchema),
      ...repeated(stable),
    },
  }, { ...call, timeoutMs: 240_000 });
  const parsed = parseOutput(writtenSchema, result.output);
  // Trimmed to what is used: eight pages a round, twenty things it cannot do, the maker as a name.
  const written: Written = {
    ...parsed, maker: parsed.maker === null ? null : parsed.maker.trim().slice(0, 200), read: parsed.read.slice(0, 8),
    cannot: parsed.cannot.slice(0, 20).map((c) => ({ what: c.what.slice(0, 200), why: c.why.slice(0, 400) })),
  };
  return { written, callId: result.callId, tokens: result.usage.inputTokens + result.usage.outputTokens };
}

/** D371: the steps outside Silo, as the model writes them from the provider's setup pages. No defaults (spec 62.3). */
export const guideSchema = z.strictObject({
  steps: z.array(z.strictObject({ title: z.string().max(2_000), detail: z.string().max(20_000), url: z.string().max(4_000).nullable() })),
  source: z.string().max(4_000).nullable(),
  missing: z.string().max(4_000).nullable(),
});
export type WrittenGuide = z.infer<typeof guideSchema>;

/**
 * D371: the steps a person takes at the provider before connecting, written from its own setup
 * pages only, with what the connector needs (how it signs in, its scopes, where it signs in).
 */
export async function writeGuide(services: ServiceClient, call: Call, input: {
  system: string; provider: string; signsIn: string; documentation: readonly Page[];
}): Promise<WrittenGuide> {
  const result = await services.call(callModel, {
    body: {
      role: 'connector_generation',
      instructions: GUIDE_INSTRUCTIONS,
      // ENG-663: asked once; a cache write would cost more than reading it uncached.
      cache: 'none',
      vocabulary: { documentation: within([...pagesOf('What the connector needs', input.signsIn), ...input.documentation.slice(0, MAX_PAGES)], REQUEST_TEXT_BYTES).slice(0, 100) },
      question: `Write the steps outside Silo that a person takes at ${input.provider.slice(0, 200)} so that Silo can connect to ${input.system.slice(0, 200)}, from the setup pages given.`,
      output: outputSpec('connect_guide', guideSchema),
    },
  }, { ...call, timeoutMs: 120_000 });
  const parsed = parseOutput(guideSchema, result.output);
  return { ...parsed, steps: parsed.steps.slice(0, 12) };
}

/** D433: the setup steps for one way of signing in, from the provider's pages about its tool; pages to read first; or what is missing. */
export const provisionAnswerSchema = z.strictObject({
  provision: writtenProvision.nullable(),
  read: z.array(z.string().max(4_000)),
  missing: z.string().max(4_000).nullable(),
});
export type ProvisionAnswer = z.infer<typeof provisionAnswerSchema>;

/**
 * D433: how Silo makes what one way of signing in needs with the provider's own command-line tool, written from the
 * provider's pages about the tool only, given with the way and the addresses of pages they link to (which it may ask for).
 */
export async function writeProvision(services: ServiceClient, call: Call, input: {
  system: string; provider: string; way: string; documentation: readonly Page[]; links: readonly string[];
  /** The steps written before, as JSON, and what happened when Silo ran them. */
  correction?: { steps: string; happened: readonly string[] } | undefined;
  /** Steps, as JSON, that set up another of the system's ways with the same pages: for a second look at one declined. */
  alongside?: { way: string; steps: string } | undefined;
}): Promise<ProvisionAnswer> {
  const listed = input.links.length === 0 ? [] : pagesOf('Other pages they link to', input.links.slice(0, 300).join('\n'));
  const correction = input.correction === undefined ? [] : within([
    ...pagesOf('The steps you wrote', input.correction.steps),
    ...pagesOf('What happened when Silo ran them', input.correction.happened.join('\n')),
  ], FEEDBACK_BYTES);
  const alongside = input.alongside === undefined || input.correction !== undefined ? [] : within(
    pagesOf(`Steps that set up another way of signing in, ${input.alongside.way.slice(0, 200)}, with the same tool`, input.alongside.steps), FEEDBACK_BYTES);
  const fed = [...correction, ...alongside];
  const given = [...pagesOf('The way of signing in', input.way), ...input.documentation.slice(0, MAX_PAGES), ...listed];
  const result = await services.call(callModel, {
    body: {
      role: 'connector_generation',
      instructions: PROVISION_INSTRUCTIONS,
      vocabulary: { documentation: [...within(given, REQUEST_TEXT_BYTES - fed.reduce((n, p) => n + bytesOf(p), 0)), ...fed].slice(0, 100) },
      // ENG-663: the pages a correction resends unchanged, ahead of what happened, cached between rounds.
      ...repeated(wholeWithin(given, REQUEST_TEXT_BYTES - FEEDBACK_BYTES)),
      question: input.correction !== undefined
        ? `Correct how Silo sets up this way of signing in to ${input.system.slice(0, 200)} at ${input.provider.slice(0, 200)} with its own command-line tool: what happened when Silo ran your steps is given.`
        : input.alongside !== undefined
          ? `Write how Silo sets up this way of signing in to ${input.system.slice(0, 200)} at ${input.provider.slice(0, 200)} with its own command-line tool, from the pages given. The same tool sets up another of its ways by the steps given: use what applies to this way, or say in "missing" exactly what the pages lack for this way.`
          : `Write how Silo sets up this way of signing in to ${input.system.slice(0, 200)} at ${input.provider.slice(0, 200)} with its own command-line tool, from the pages given.`,
      output: outputSpec('connector_provision', provisionAnswerSchema),
    },
  }, { ...call, timeoutMs: 180_000 });
  const parsed = parseOutput(provisionAnswerSchema, result.output);
  return { ...parsed, read: parsed.read.slice(0, 6) };
}

/** D439: each object's bulk interface, from the system's pages about it; pages to read first; or what is missing. */
export const bulkAnswerSchema = z.strictObject({
  bulk: z.array(writtenBulk).max(50),
  read: z.array(z.string().max(4_000)),
  missing: z.string().max(4_000).nullable(),
});
export type BulkAnswer = z.infer<typeof bulkAnswerSchema>;

/**
 * D439: how Silo writes each object's records many at a time through the system's own bulk interface, written from the
 * system's pages only, given with the objects (their fields and where each sits) and the addresses the pages link to.
 */
export async function writeBulk(services: ServiceClient, call: Call, input: {
  system: string; provider: string; objects: string; documentation: readonly Page[]; links: readonly string[];
}): Promise<BulkAnswer> {
  const listed = input.links.length === 0 ? [] : pagesOf('Other pages they link to', input.links.slice(0, 300).join('\n'));
  const result = await services.call(callModel, {
    body: {
      role: 'connector_generation',
      instructions: BULK_INSTRUCTIONS,
      vocabulary: { documentation: within([...pagesOf('The connector\'s objects', input.objects), ...input.documentation.slice(0, MAX_PAGES), ...listed], REQUEST_TEXT_BYTES).slice(0, 100) },
      question: `Write how Silo writes many records at a time to ${input.system.slice(0, 200)} at ${input.provider.slice(0, 200)} through its own bulk interface, from the pages given.`,
      output: outputSpec('connector_bulk', bulkAnswerSchema),
    },
  }, { ...call, timeoutMs: 180_000 });
  const parsed = parseOutput(bulkAnswerSchema, result.output);
  return { ...parsed, read: parsed.read.slice(0, 6) };
}

/** D440: each object's writes and the scopes writing needs, from the system's pages; pages to read first; or what is missing. */
export const writesAnswerSchema = z.strictObject({
  writes: z.array(writtenWrites).max(50),
  scopes: z.array(z.strictObject({ way: z.string().max(63), scopes: z.array(z.string().max(200)).max(50) })).max(10),
  read: z.array(z.string().max(4_000)),
  missing: z.string().max(4_000).nullable(),
});
export type WritesAnswer = z.infer<typeof writesAnswerSchema>;

/**
 * D440: how Silo creates, changes and removes each object's records, and the scopes writing needs, written from the
 * system's pages only, given with the objects, the ways it signs in and the addresses the pages link to.
 */
export async function writeWrites(services: ServiceClient, call: Call, input: {
  system: string; provider: string; objects: string; ways: string; documentation: readonly Page[]; links: readonly string[];
}): Promise<WritesAnswer> {
  const listed = input.links.length === 0 ? [] : pagesOf('Other pages they link to', input.links.slice(0, 300).join('\n'));
  const result = await services.call(callModel, {
    body: {
      role: 'connector_generation',
      instructions: WRITES_INSTRUCTIONS,
      vocabulary: { documentation: within([...pagesOf('The connector\'s objects', input.objects), ...pagesOf('How it signs in', input.ways),
        ...input.documentation.slice(0, MAX_PAGES), ...listed], REQUEST_TEXT_BYTES).slice(0, 100) },
      question: `Write how Silo creates, changes and removes records of ${input.system.slice(0, 200)} at ${input.provider.slice(0, 200)}, and the scopes writing needs, from the pages given.`,
      output: outputSpec('connector_writes', writesAnswerSchema),
    },
  }, { ...call, timeoutMs: 180_000 });
  const parsed = parseOutput(writesAnswerSchema, result.output);
  return { ...parsed, read: parsed.read.slice(0, 6) };
}
