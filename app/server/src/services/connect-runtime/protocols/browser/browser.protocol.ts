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

import type { BrowserSource, BrowserStep } from '../../../../contracts/connect/browserSteps.contract.ts';
import type { Manifest, ManifestField, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit } from '../../../../contracts/connect/step.contract.ts';
import { displayValue } from '../../../../utils/displayValue.util.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import type { AgentBrowserStep } from '../../agent.service.ts';
import { coerce, rowsBound, type ProtocolEngine, type ReadContext, type Row } from '../../engine.service.ts';

/** What a step's placeholders are filled from. */
export interface StepScope {
  params: Record<string, string>;
  identifier?: string | undefined;
  values?: Record<string, unknown> | undefined;
}

const PLACEHOLDER = /\{(params|values|identifier)(?:\.([A-Za-z_][A-Za-z0-9_]{0,62}))?\}/g;

function placeholderValue(scope: StepScope, kind: string, name: string | undefined): string {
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
  return text.replace(PLACEHOLDER, (_, kind: string, name: string | undefined) => {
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
  if (native.filters.length === 0) return undefined;
  const id = object.identifier.length === 1 ? object.identifier[0] : undefined;
  const only = native.filters[0]!;
  if (source.record === undefined || native.filters.length !== 1 || only.field !== id || only.op !== 'eq' || only.value === null || typeof only.value === 'object') {
    throw new AppError('integrity', 'a browser read is filtered at the source only by its identifier, on its record\'s page', { code: 'browser.pushdown_unsupported' });
  }
  return String(only.value);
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
    const out = await run({
      organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, agentPoolId: ctx.connection.agentPoolId,
      origins: originsOf(manifest),
      signIn: filledSteps(manifest.protocol.signIn, { params: ctx.params }, manifest.transport.baseUrl),
      steps: filledSteps(identifier === undefined ? source.steps : source.record!, { params: ctx.params, identifier }, manifest.transport.baseUrl),
      maxRows: ctx.maxRows + 1, timeoutMs: timeLeft(ctx), signal: ctx.signal, sealLogin: manifest.auth.strategy !== 'none',
    });
    if (out.truncated || out.rows.length > ctx.maxRows) throw rowsBound(ctx);
    ctx.stats.pages += 1;
    return out.rows.map((record) => {
      ctx.stats.sourceRows += 1;
      const row: Row = {};
      for (const field of fields) row[field.name] = coerce(displayValue(record[field.path ?? field.name], field.type, field.format), field.type, ctx.stats);
      return row;
    });
  },
};
