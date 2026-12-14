// The browser engine (D327, screen scraping), the cell's half of the agent's browser sessions: the
// cell fills the connection's steps in (its parameters, a record's identifier, a write's values;
// never the login, which only the agent opens) and sends them; the agent runs them in the browser
// its host's owner installed and returns each record as the page shows it; the cell reads each
// field as its type (utils/displayValue.util.ts).
//
// - A read runs the connection's sign-in steps, then the object's. One naming a record by its
//   identifier (the manifest declares eq on it) runs the object's record steps, where it has them.
// - Every other filter, sort and limit is applied after the source (engine.service residual).
// - More records than the step may read are refused, never truncated.

import { BROWSER_PLACEHOLDER, type BrowserSource, type BrowserStep } from '../../../../contracts/connect/browserSteps.contract.ts';
import type { Manifest, ManifestField, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit } from '../../../../contracts/connect/step.contract.ts';
import { displayValue, pageText } from '../../../../utils/displayValue.util.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import type { AgentBrowserStep } from '../../agent.service.ts';
import { coerce, getPath, rowsBound, type ProtocolEngine, type ReadContext, type Row } from '../../engine.service.ts';
import { parseDelimited } from '../../../../utils/delimited.util.ts';

/** What a step's placeholders are filled from. */
export interface StepScope {
  params: Record<string, string>;
  identifier?: string | undefined;
  values?: Record<string, unknown> | undefined;
  /** D327, limit 5: the read's native filters as the page writes them ({filter.<field>.<op>}), and its sort ({sort.<field>}). */
  filters?: Record<string, string> | undefined;
  sorts?: Record<string, string> | undefined;
}

function placeholderValue(scope: StepScope, kind: string, name: string | undefined): string {
  // A filter or sort the read does not ask for is left empty: the system's own default.
  if (kind === 'filter') return scope.filters?.[name ?? ''] ?? '';
  if (kind === 'sort') return scope.sorts?.[name ?? ''] ?? '';
  if (kind === 'params') {
    const v = scope.params[name ?? ''];
    if (v === undefined) throw new AppError('validation', `the connection has no parameter ${name ?? ''}`, { code: 'browser.param_missing', details: { param: name ?? '' } });
    return v;
  }
  if (kind === 'identifier') {
    if (scope.identifier === undefined) throw new AppError('integrity', 'a step names the record\'s identifier where there is none', { code: 'browser.identifier_missing' });
    return scope.identifier;
  }
  if (scope.values === undefined) throw new AppError('integrity', 'a step names a value where there are none', { code: 'browser.values_missing' });
  const v = scope.values[name ?? ''];
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function fill(text: string, scope: StepScope, encode: boolean): string {
  return text.replace(BROWSER_PLACEHOLDER, (_, kind: string, name: string | undefined) => {
    const v = placeholderValue(scope, kind, name);
    return encode ? encodeURIComponent(v) : v;
  });
}

/** A goto's URL: a path under the base URL (its own path kept), or a URL of one of the connection's origins. */
function urlOf(url: string, scope: StepScope, baseUrl: string): string {
  const filled = fill(url, scope, true);
  if (!filled.startsWith('/')) return filled;
  const base = new URL(baseUrl);
  return base.origin + base.pathname.replace(/\/$/, '') + filled;
}

/** The steps as the agent runs them: every placeholder filled, nothing the agent does not read. */
export function filledSteps(steps: readonly BrowserStep[], scope: StepScope, baseUrl: string): AgentBrowserStep[] {
  return steps.map((step) => {
    const out: AgentBrowserStep = {};
    for (const [k, v] of Object.entries(step)) {
      if (v === undefined) continue;
      out[k] = v;
    }
    if (step.do === 'goto') out['url'] = urlOf(step.url, scope, baseUrl);
    if ((step.do === 'fill' || step.do === 'select') && step.value !== undefined) out['value'] = fill(step.value, scope, false);
    if (step.do === 'select' && step.label !== undefined) out['label'] = fill(step.label, scope, false);
    if ('text' in step && step.text !== undefined) out['text'] = fill(step.text, scope, false);
    if (step.do === 'upload') {
      out['name'] = fill(step.name, scope, false);
      if (step.content !== undefined) out['content'] = fill(step.content, scope, false);
      if (step.contentBase64 !== undefined) out['contentBase64'] = fill(step.contentBase64, scope, false);
    }
    if (step.do === 'check' && typeof step.checked === 'string') {
      const v = fill(step.checked, scope, false).trim().toLowerCase();
      if (!['true', 'false', '1', '0', 'yes', 'no'].includes(v)) {
        throw new AppError('validation', 'a box is ticked or cleared by true or false', { code: 'browser.checked_value' });
      }
      out['checked'] = v === 'true' || v === '1' || v === 'yes';
    }
    return out;
  });
}

/** The origins a session may reach: the base URL's, and those the manifest names. */
export function originsOf(manifest: Manifest): string[] {
  if (manifest.protocol.kind !== 'browser' || manifest.transport.baseUrl === undefined) return [];
  return [...new Set([new URL(manifest.transport.baseUrl).origin, ...manifest.protocol.origins.map((o) => new URL(o).origin)])];
}

/** A read naming one record by its identifier, where the object has steps for one: that identifier. */
function lookupOf(object: ManifestObject, source: BrowserSource, native: PushdownSplit['native']): string | undefined {
  const id = object.identifier.length === 1 ? object.identifier[0] : undefined;
  const only = native.filters[0];
  if (source.record === undefined || native.filters.length !== 1 || only === undefined || only.field !== id || only.op !== 'eq'
    || only.value === null || typeof only.value === 'object') return undefined;
  return String(only.value);
}

/** D327, limit 5: the read's native filters and sort as the page writes them, for the steps' placeholders. */
function narrowing(object: ManifestObject, native: PushdownSplit['native']): Pick<StepScope, 'filters' | 'sorts'> {
  const filters: Record<string, string> = {};
  for (const f of native.filters) {
    const field = object.fields.find((x) => x.name === f.field);
    if (field === undefined || f.value === null || typeof f.value === 'object') {
      throw new AppError('integrity', 'a browser read is narrowed at the source by a field\'s single value', { code: 'browser.pushdown_unsupported' });
    }
    filters[`${field.path ?? field.name}.${f.op}`] = pageText(f.value, field.type, field.format);
  }
  const sorts: Record<string, string> = {};
  for (const s of native.sort) {
    const field = object.fields.find((x) => x.name === s.field);
    if (field !== undefined) sorts[field.path ?? field.name] = s.direction;
  }
  return { filters, sorts };
}

/** D327, limit 3: a downloaded file, from its chunks in order (a gap or overlap refused), as records. */
function fileRecords(rows: readonly Record<string, unknown>[], step: Extract<BrowserStep, { do: 'download' }>): Record<string, unknown>[] {
  const chunks: Buffer[] = [];
  let at = 0;
  let name = '';
  for (const r of rows) {
    if (typeof r['$file'] !== 'string' || r['$offset'] !== at || typeof r['$data'] !== 'string') {
      throw new AppError('integrity', 'the agent sent the downloaded file out of order', { code: 'agent.answer_broken' });
    }
    name = r['$file'];
    const chunk = Buffer.from(r['$data'], 'base64');
    chunks.push(chunk);
    at += chunk.length;
  }
  if (chunks.length === 0) throw new AppError('integrity', 'the agent sent no downloaded file', { code: 'agent.answer_broken' });
  const bytes = Buffer.concat(chunks);
  if (step.format === 'csv') {
    return parseDelimited(bytes, step.delimiter).rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === '' ? null : v])));
  }
  const records: Record<string, unknown>[] = [];
  bytes.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === '') return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      value = undefined;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new AppError('validation', `line ${i + 1} of ${name.slice(0, 100)} is not a JSON object`, { code: 'browser.download_line', details: { line: i + 1 } });
    }
    records.push(value as Record<string, unknown>);
  });
  return records;
}

/** The session's own bound: the read's time left, at least a second. */
const timeLeft = (ctx: ReadContext) => Math.max(1_000, Math.floor(ctx.deadline - performance.now()));

export const browserEngine: ProtocolEngine = {
  async read(ctx: ReadContext, object: ManifestObject, native, fields: readonly ManifestField[]): Promise<Row[]> {
    const manifest = ctx.manifest;
    if (manifest.protocol.kind !== 'browser' || object.source.kind !== 'browser' || manifest.transport.baseUrl === undefined) {
      throw new AppError('integrity', 'not a browser object', { code: 'browser.not_browser' });
    }
    const source = object.source;
    const identifier = lookupOf(object, source, native);
    const run = ctx.agent.browser;
    if (ctx.connection.agentPoolId === null || run === undefined) {
      throw new AppError('source_unreachable', 'a browser session runs in the connection\'s Silo Agent, and none is set', { code: 'agent.unavailable' });
    }
    // A limit the source honours (its sort, or none, at the source too): the agent stops there, and that is the answer.
    const limit = native.limit !== null && native.limit <= ctx.maxRows ? native.limit : null;
    const out = await run({
      organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, agentPoolId: ctx.connection.agentPoolId,
      origins: originsOf(manifest),
      signIn: filledSteps(manifest.protocol.signIn, { params: ctx.params }, manifest.transport.baseUrl),
      steps: filledSteps(identifier === undefined ? source.steps : source.record!,
        identifier === undefined ? { params: ctx.params, ...narrowing(object, native) } : { params: ctx.params, identifier }, manifest.transport.baseUrl),
      maxRows: limit ?? ctx.maxRows + 1, timeoutMs: timeLeft(ctx), signal: ctx.signal, sealLogin: manifest.auth.strategy !== 'none',
    });
    // A downloaded file: its chunks, in order, then its records as CSV or JSON Lines.
    const steps = identifier === undefined ? source.steps : source.record!;
    const download = steps.find((s) => s.do === 'download');
    const records = download === undefined ? out.rows : fileRecords(out.rows, download);
    if (limit !== null) {
      records.splice(limit);
    } else if (out.truncated || records.length > ctx.maxRows) {
      throw rowsBound(ctx);
    }
    ctx.stats.pages += 1;
    return records.map((record) => {
      ctx.stats.sourceRows += 1;
      const row: Row = {};
      for (const field of fields) row[field.name] = coerce(displayValue(download === undefined ? record[field.path ?? field.name] : getPath(record, field.path ?? field.name), field.type, field.format), field.type, ctx.stats);
      return row;
    });
  },
};
