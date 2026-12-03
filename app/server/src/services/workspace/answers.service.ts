// An Ask answer kept in a Studio document (D418, D420): its plan run with the document's own binding of the values it
// was asked with, as whoever opens the document, never stored. A report draws it as any answer is drawn (its result);
// a report's PDF and a workbook's range place its first rows as a table. Read here once for both.

import { getCompiledPlan, runCompiledPlan } from '../../contracts/compile/compile.contract.ts';
import { readResultPage, type ResultObject } from '../../contracts/executor/result.contract.ts';
import type { NodeRef, Relation } from '../../contracts/lineage/lineage.contract.ts';
import { isAppError } from '../../utils/errors.util.ts';
import type { Context, WorkspaceDeps } from './deps.service.ts';
import { answerTable } from './notebooks.service.ts';

export interface AnswerRead {
  id: string; header: string[]; rows: unknown[][]; total: number | null; truncated: boolean; withheld: number; refused: string | null;
  lineage: { node: NodeRef; relation: Relation }[];
  /** The run's result, for a page to draw as any answer is drawn. */
  resultRef: string | null;
  computedAt: string | null;
}

/** An answer run as the reader with the values it was asked with: up to `rows` of its rows as a table, its result, and what it read. */
export async function readAnswer(deps: WorkspaceDeps, ctx: Context, b: { id: string; planId: string; bindingId: string }, rows: number): Promise<AnswerRead> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const none = { header: [], rows: [], total: null, truncated: false, withheld: 0, lineage: [], resultRef: null, computedAt: null };
  try {
    const ran = await deps.services.call(runCompiledPlan, { params: { planId: b.planId }, body: { trigger: 'saved_view_run', bindingId: b.bindingId } }, options);
    if (ran.outcome === 'refusal') return { id: b.id, ...none, refused: ran.refusal.reason };
    const objects: ResultObject[] = [...ran.result.page.objects];
    for (let page = 1; page < ran.result.page.count && objects.length < rows; page++) {
      objects.push(...(await deps.services.call(readResultPage, { params: { queryId: ran.result.queryId, page } }, options)).objects);
    }
    const { table, withheld } = answerTable(ran.result, objects);
    const plan = await deps.services.call(getCompiledPlan, { params: { planId: b.planId } }, options).catch(() => undefined);
    const lineage = new Map<string, { node: NodeRef; relation: Relation }>();
    for (const column of ran.result.lineage) {
      const typeId = plan?.plan.nodes[column.node]?.objectTypeId;
      if (typeId !== undefined) lineage.set(`t${column.objectTypeVersionId}`, { node: { kind: 'object_type_version', refId: typeId, version: column.objectTypeVersionId }, relation: 'exported_from' });
      for (const s of column.sources) lineage.set(`c${s.connectionId}${s.connectorVersion}`, { node: { kind: 'connection', refId: s.connectionId, version: s.connectorVersion }, relation: 'exported_from' });
    }
    const kept = table.rows.slice(0, rows);
    return {
      id: b.id, header: table.columns, rows: kept, total: ran.result.total, truncated: ran.result.total > kept.length, withheld,
      refused: null, lineage: [...lineage.values()], resultRef: ran.result.queryId, computedAt: ran.result.computedAt,
    };
  } catch (error) {
    if (isAppError(error) && ['not_found', 'forbidden', 'bounds', 'validation', 'conflict'].includes(error.category)) return { id: b.id, ...none, refused: error.message };
    throw error;
  }
}
