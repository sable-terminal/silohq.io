// A person's dashboard exported as a document (D358): each tile's view, in the dashboard's order
// (by row, then column), run now as the exporter: a view over an object set read as a report reads
// one (its type's first properties, the first 200 objects, what they may not see left blank), a
// question answered as a notebook answers it (its first 200 rows). An analysis is named and left to
// its own page. The document is written in the format asked for (render/documents.service.ts) and
// filed in Files with the markings of everything it read, sourced to the exporter's own dashboard.

import { createExport, previewExportMarkings, type FileView } from '../../contracts/files/file.contract.ts';
import { getCompiledPlan, runCompiledPlan } from '../../contracts/compile/compile.contract.ts';
import { readResultPage, type ResultObject } from '../../contracts/executor/result.contract.ts';
import type { NodeRef, Relation } from '../../contracts/lineage/lineage.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { ReportBlock } from '../render/pdf.service.ts';
import { DOCUMENT_FILES, renderDocument, type DocumentFormat } from '../render/documents.service.ts';
import { member, recordEvent, type Context, type WorkspaceDeps } from './deps.service.ts';
import { answerTable } from './notebooks.service.ts';
import { dashboard } from './views.service.ts';
import { readRange, typesOf } from './workbooks.service.ts';

const ROWS = 200;
const COLUMNS = 8;
const text = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v));

export async function exportDashboard(deps: WorkspaceDeps, ctx: Context & Pick<HandlerContext, 'idempotencyKey'>, input: { format: DocumentFormat; folderId?: string | undefined }): Promise<{ file: FileView }> {
  const me = member(ctx);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const tiles = [...await dashboard(deps, ctx)].sort((a, b) => a.grid[1] - b.grid[1] || a.grid[0] - b.grid[0]);
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  const types = await typesOf(deps, ctx, tiles.flatMap((t) => (t.view.objectSetId === null ? [] : [t.view.objectSetId])));
  const lineage = new Map<string, { node: NodeRef; relation: Relation }>();
  const blocks: ReportBlock[] = [];
  for (const tile of tiles) {
    const v = tile.view;
    blocks.push({ kind: 'heading', text: v.name, level: 2 });
    lineage.set(`v${v.id}`, { node: { kind: 'view', refId: v.id, version: v.updatedAt }, relation: 'exported_from' });
    if (v.objectSetId !== null) {
      const typeId = types.get(v.objectSetId) ?? null;
      const type = manifest.objectTypes.find((t) => t.id === typeId);
      const propertyIds = (type?.properties ?? []).slice(0, COLUMNS).map((p) => p.identityId);
      if (propertyIds.length === 0) { blocks.push({ kind: 'text', text: 'Not shown to you: its type is not one you may see.' }); continue; }
      const read = await readRange(deps, ctx, { id: v.id, objectSetId: v.objectSetId, propertyIds, limit: ROWS }, typeId);
      for (const l of read.lineage) lineage.set(`${l.node.kind}${l.node.refId}${l.node.version}`, l);
      if (read.refused !== null) { blocks.push({ kind: 'text', text: `Not shown to you: ${read.refused}.` }); continue; }
      const note = [read.truncated ? `The first ${read.rows.length} of ${read.total} objects.` : '', read.withheld > 0 ? `${read.withheld} columns withheld from you.` : ''].filter(Boolean).join(' ');
      blocks.push({ kind: 'table', caption: undefined, header: read.header, rows: read.rows.map((r) => r.map(text)), note: note === '' ? undefined : note });
      continue;
    }
    if (v.kind === 'analysis' || v.manifestId === null) {
      blocks.push({ kind: 'text', text: 'An analysis is exported from its own page.' });
      continue;
    }
    const ran = await deps.services.call(runCompiledPlan, { params: { planId: v.manifestId }, body: { trigger: 'saved_view_run', bindingId: v.id } }, options)
      .catch((error: unknown) => ({ outcome: 'refusal' as const, refusal: { reason: error instanceof Error ? error.message : 'it could not be run' } }));
    if (ran.outcome === 'refusal') { blocks.push({ kind: 'text', text: `Not shown to you: ${ran.refusal.reason}.` }); continue; }
    const objects: ResultObject[] = [...ran.result.page.objects];
    for (let page = 1; page < ran.result.page.count && objects.length < ROWS; page++) {
      objects.push(...(await deps.services.call(readResultPage, { params: { queryId: ran.result.queryId, page } }, options)).objects);
    }
    const { table, withheld } = answerTable(ran.result, objects.slice(0, ROWS));
    const plan = await deps.services.call(getCompiledPlan, { params: { planId: v.manifestId } }, options).catch(() => undefined);
    for (const column of ran.result.lineage) {
      const typeId = plan?.plan.nodes[column.node]?.objectTypeId;
      if (typeId !== undefined) lineage.set(`t${column.objectTypeVersionId}`, { node: { kind: 'object_type_version', refId: typeId, version: column.objectTypeVersionId }, relation: 'exported_from' });
      for (const s of column.sources) lineage.set(`c${s.connectionId}${s.connectorVersion}`, { node: { kind: 'connection', refId: s.connectionId, version: s.connectorVersion }, relation: 'exported_from' });
    }
    const note = [ran.result.total > table.rows.length ? `The first ${table.rows.length} of ${ran.result.total} rows.` : '', withheld > 0 ? `${withheld} columns withheld from you.` : ''].filter(Boolean).join(' ');
    blocks.push({ kind: 'table', caption: undefined, header: table.columns, rows: table.rows.map((r) => r.map(text)), note: note === '' ? undefined : note });
  }
  if (tiles.length === 0) blocks.push({ kind: 'text', text: 'The dashboard has no tiles.' });
  const inputs = [...lineage.values()];
  const { markings } = await deps.services.call(previewExportMarkings, { body: { inputs } }, options);
  const name = 'Dashboard';
  const bytes = renderDocument(input.format, { name, markings: markings.map((m) => m.name), computedAt: new Date().toISOString(), blocks });
  const file = await deps.services.call(createExport, {
    body: {
      name: `${name}.${DOCUMENT_FILES[input.format].extension}`, contentType: DOCUMENT_FILES[input.format].contentType as 'application/pdf', content: bytes.toString('base64'),
      source: { kind: 'dashboard', membershipId: me.membershipId }, ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      inputs, printedMarkingIds: markings.map((m) => m.id), fieldPolicies: [], connectionIds: [],
    },
  }, { ...options, idempotencyKey: `dashboard.${ctx.idempotencyKey ?? me.membershipId}` });
  await inTransaction(deps.databases.pool('control'), me.request, (db) => recordEvent(db, me, ctx.correlationId, {
    event: 'dashboard_exported', resource: { type: 'file', id: file.id }, detail: { tiles: tiles.length, markings: markings.length, format: input.format },
  }));
  return { file };
}
