// D426, one history per object across systems (contracts/compile/objectHistory.contract.ts): its systems' dates read live
// now, a Capture Silo's observed changes, Silo's governed changes, and the findings naming it, as the reader may see each,
// merged newest first. Each part is read on its own: one that fails or is refused is said to be missing, never the whole.

import type { z } from 'zod';
import { listObjectCommits } from '../../contracts/actions/mutation.contract.ts';
import type { HistoryEntry, readObjectHistory } from '../../contracts/compile/objectHistory.contract.ts';
import { readObjectView } from '../../contracts/executor/objectView.contract.ts';
import { RUN_TIMEOUT_MS } from '../../contracts/executor/result.contract.ts';
import { listObjectFindings } from '../../contracts/recognition/finding.contract.ts';
import { readObjectChanges } from '../../contracts/siloes/siloes.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { CompileDeps } from './compile.service.ts';

type Output = z.output<typeof readObjectHistory.response>;

/** When an entry happened, for ordering: a date at the start of its day. */
const timeOf = (at: string): number => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00:00Z` : at);

export async function readObjectHistoryNow(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof readObjectHistory.body>): Promise<Output> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const { objectTypeId, objectId } = input;
  const read = await deps.services.call(readObjectView, { body: { objectTypeId, object: { objectId }, aiValues: false } }, { ...options, timeoutMs: RUN_TIMEOUT_MS })
    .catch(() => undefined);
  if (read?.outcome === 'not_found') return { outcome: 'not_found' };
  const now = Date.now();
  const entries: HistoryEntry[] = [];
  // What each system dates it, as read now: one entry per system's own reading of each date the reader sees in full.
  if (read?.outcome === 'object') {
    for (const p of read.view.properties) {
      if ((p.dataType !== 'date' && p.dataType !== 'timestamp') || p.effect !== 'allow') continue;
      for (const r of p.readings) {
        if (typeof r.value !== 'string' || Number.isNaN(timeOf(r.value))) continue;
        entries.push({
          kind: 'dated', at: r.value, propertyIdentityId: p.identityId, property: p.displayName, connectionId: r.connectionId, sourceObject: r.sourceObject,
          ahead: timeOf(r.value) > now,
        });
      }
    }
  }
  const [changes, commits, findings] = await Promise.all([
    deps.services.call(readObjectChanges, { body: { objectTypeId, objectId, limit: 200 } }, options).catch(() => undefined),
    deps.services.call(listObjectCommits, { params: { objectId }, query: { limit: 200 } }, options).catch(() => undefined),
    deps.services.call(listObjectFindings, { params: { objectTypeId, objectId }, query: {} }, options).catch(() => undefined),
  ]);
  const name = (apiName: string) => (read?.outcome === 'object' ? read.view.properties.find((p) => p.apiName === apiName)?.displayName : undefined) ?? apiName;
  for (const c of changes?.state === 'silo' ? changes.changes : []) {
    entries.push({ kind: 'changed', at: c.observedAt, property: name(c.property), previousValue: c.previousValue, newValue: c.newValue, withheld: c.withheld, connectionId: c.connectionId });
  }
  for (const c of commits?.commits ?? []) {
    entries.push({
      kind: 'action', at: c.committedAt, commitId: c.id, mutationId: c.mutationId, receiptId: c.receiptId, authorMembershipId: c.authorMembershipId,
      fieldsChanged: c.fieldsChanged, outcome: c.outcome, undo: c.revertsCommitId !== null,
    });
  }
  for (const f of findings?.findings ?? []) entries.push({ kind: 'finding', at: f.raisedAt, findingId: f.id, detector: f.detector });
  // Dates ahead first, soonest first; then everything else, newest first.
  const ahead = (e: HistoryEntry) => e.kind === 'dated' && e.ahead;
  entries.sort((a, b) => (ahead(a) !== ahead(b) ? (ahead(a) ? -1 : 1) : ahead(a) ? timeOf(a.at) - timeOf(b.at) : timeOf(b.at) - timeOf(a.at)));
  return {
    outcome: 'history', entries: entries.slice(0, input.limit), more: entries.length > input.limit,
    sources: {
      dated: read?.outcome === 'object', captured: changes?.state ?? 'unavailable', capturedFrom: changes?.capturedFrom ?? null,
      actions: commits !== undefined, findings: findings !== undefined, findingsWithheld: findings?.withheld ?? 0,
      systems: read?.outcome === 'object' ? [...new Set(read.view.references.map((r) => r.connectionId))] : [],
    },
  };
}
