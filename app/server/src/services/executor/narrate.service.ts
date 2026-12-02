// An answer put into words for its own asker (Tommy, 2026-12-02: "allow the AI to put it into words so that I can discuss it
// further"): the result as its asker reads it (header and first page), written out as labelled lines (only columns they may
// see in full, a key shown with the title it points at, money with its currency, the period and order it was read for) and
// sent to Silo's AI under the result_narrative carve-out, from the connections it was read from. The gateway refuses where
// a connection's super admin switched Silo's AI reading its records off.

import { narrateResult as narrate } from '../../contracts/model-gateway/extraction.contract.ts';
import type { QueryResult } from '../../contracts/executor/result.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { callOptions } from '../planner/deps.service.ts';
import type { PlanCall } from '../planner/deps.service.ts';
import { readResult, type ExecutorDeps } from './execute.service.ts';

/** Rows written out at most, and the text's length: an answer's first page is far under both. */
const MAX_ROWS = 300;
const MAX_CHARS = 150_000;

const words = (alias: string) => alias.replace(/_/g, ' ');

function textOf(result: QueryResult): { text: string; rows: number; whole: boolean } {
  const columns = result.columns.filter((c) => c.effect === 'allow');
  const shown = (c: QueryResult['columns'][number], value: unknown, row?: Record<string, unknown>): string => {
    if (value === null || value === undefined || value === '') return 'none';
    const title = c.references?.titles[String(value)];
    const code = c.currency?.code ?? (c.currency?.from !== undefined ? row?.[c.currency.from] : undefined);
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return `${text}${title !== undefined && title !== text ? ` (${title})` : ''}${typeof code === 'string' && typeof value === 'number' ? ` ${code}` : ''}`;
  };
  const lines: string[] = [];
  const whole = result.page.count <= 1;
  if (result.kind === 'groups') {
    const groups = result.page.groups.slice(0, MAX_ROWS);
    lines.push(`The answer has ${result.total} group${result.total === 1 ? '' : 's'}${whole && groups.length === result.total ? '' : `; the first ${groups.length} are here`}, over ${result.population} records in all.`);
    for (const g of groups) {
      const keys = columns.filter((c) => c.apiName in g.key).map((c) => `${c.displayName}: ${shown(c, g.key[c.apiName], g.key)}`);
      const measures = result.measures.map((m) => {
        const value = g.measures[m.as];
        const currency = g.currencies?.[m.as];
        const amount = value === null || value === undefined
          ? (currency !== undefined && currency.mixed.length > 1 ? `not added (amounts in ${currency.mixed.join(' and ')})` : 'none')
          : `${value}${currency?.code ? ` ${currency.code}` : ''}`;
        return `${m.name ?? words(m.as)}: ${amount}`;
      });
      lines.push([...keys, ...measures, `records: ${g.objects}`].join('; '));
    }
    return { text: lines.join('\n'), rows: groups.length, whole: whole && groups.length === result.total };
  }
  const objects = result.page.objects.slice(0, MAX_ROWS);
  lines.push(`The answer has ${result.total} record${result.total === 1 ? '' : 's'}${whole && objects.length === result.total ? '' : `; the first ${objects.length} are here`}.`);
  for (const o of objects) {
    const withheld = new Set([...o.masked, ...o.redacted]);
    lines.push(columns.filter((c) => !withheld.has(c.apiName)).map((c) => `${c.displayName}: ${shown(c, o.values[c.apiName], o.values)}`).join('; '));
  }
  return { text: lines.join('\n'), rows: objects.length, whole: whole && objects.length === result.total };
}

export async function narrateResult(deps: ExecutorDeps, call: PlanCall, queryId: string, question: string | undefined) {
  const result = await readResult(deps, call, queryId);
  const connectionIds = [...new Set(result.lineage.flatMap((l) => l.sources.map((s) => s.connectionId)))].slice(0, 20);
  if (connectionIds.length === 0) {
    throw new AppError('validation', 'this answer was read from no system, so there is nothing for Silo\'s AI to put into words', { code: 'query.narrative_nothing' });
  }
  const body = textOf(result);
  const context = [
    ...result.periods.map((p) => `It covers ${p.asWritten}: from ${p.from} up to ${p.to}.`),
    ...(result.orderedBy ?? []).map((o) => `It is ordered by ${words(o.apiName)}, ${o.direction === 'desc' ? 'highest' : 'lowest'} first.`),
    ...(result.reduced ? ['Some values are hidden from the person who asked, and are left out.'] : []),
  ];
  const answer = [...context, body.text].join('\n').slice(0, MAX_CHARS);
  const out = await deps.services.call(narrate, {
    body: { connectionIds, answer, ...(question === undefined ? {} : { question }) },
  }, { ...callOptions(call), timeoutMs: 170_000 });
  return { model: out.model, narrative: out.narrative, rowsRead: body.rows, whole: body.whole };
}
