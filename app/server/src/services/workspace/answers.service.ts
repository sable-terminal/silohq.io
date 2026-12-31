// An Ask answer kept in a Studio document (D418, D420): its plan run with the document's own binding of the values it
// was asked with, as whoever opens the document, never stored. A report draws it as any answer is drawn (its result);
// a report's PDF and a workbook's range place its first rows as a table. Read here once for both.

import { getCompiledPlan, runCompiledPlan } from '../../contracts/compile/compile.contract.ts';
import { readResultPage, type ResultObject } from '../../contracts/executor/result.contract.ts';
import type { NodeRef, Relation } from '../../contracts/lineage/lineage.contract.ts';
import { isAppError } from '../../utils/errors.util.ts';
import type { Context, WorkspaceDeps } from './deps.service.ts';
import { answerTable } from './notebooks.service.ts';
import { drawingOf, measureName, type ChartNames, type Drawing } from '../render/chart.service.ts';
import type { Archetype } from '../render/structure.service.ts';

export interface AnswerRead {
  id: string; header: string[]; rows: unknown[][]; total: number | null; truncated: boolean; withheld: number; refused: string | null;
  lineage: { node: NodeRef; relation: Relation }[];
  /** The run's result, for a page to draw as any answer is drawn. */
  resultRef: string | null;
  computedAt: string | null;
  /** ENG-861: the chart it is drawn as, where asked for and it is one (a document's export draws it before its table). */
  drawing?: Drawing | undefined;
  /** ENG-861: the header as people read it ("Total cost", not total_cost), for a document's table. */
  labels?: string[] | undefined;
}

/** Draw the answer as its chart too: as its author chose it (an archetype), else as its shape chooses; counted: a list as its Visual counts it. */
export interface DrawAnswer { archetype: Archetype | null; names: ChartNames; counted: boolean }

/** An answer run as the reader with the values it was asked with: up to `rows` of its rows as a table, its result, and what it read. */
export async function readAnswer(deps: WorkspaceDeps, ctx: Context, b: { id: string; planId: string; bindingId: string }, rows: number, draw?: DrawAnswer): Promise<AnswerRead> {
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
      drawing: draw === undefined ? undefined : drawingOf(ran.result, draw.archetype, draw.names, { counted: draw.counted }),
      labels: table.columns.map((name) => {
        const column = ran.result.columns.find((c) => c.apiName === name);
        if (column !== undefined) return column.displayName;
        const measure = ran.result.measures.find((m) => m.as === name);
        return measure !== undefined ? measureName(measure, draw?.names ?? {}, ran.result.subjectTypeId) : name;
      }),
    };
  } catch (error) {
    if (isAppError(error) && ['not_found', 'forbidden', 'bounds', 'validation', 'conflict'].includes(error.category)) return { id: b.id, ...none, refused: error.message };
    throw error;
  }
}
