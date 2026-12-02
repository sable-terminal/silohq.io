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
    const own = columns.filter((c) => c.node === 0 && !withheld.has(c.apiName)).map((c) => `${c.displayName}: ${shown(c, o.values[c.apiName], o.values)}`).join('; ');
    // A list asked across a link: each linked record's fields, as the asker reads them.
    const linked = Object.values(o.links ?? {}).flat().map((l) => columns.filter((c) => c.node > 0 && c.apiName in l.values && !l.masked.includes(c.apiName) && !l.redacted.includes(c.apiName))
      .map((c) => `${c.displayName}: ${shown(c, l.values[c.apiName], l.values)}`).join(', ')).filter((t) => t !== '');
    lines.push(linked.length === 0 ? own : `${own}; linked records: ${linked.map((t) => `[${t}]`).join(' ')}`);
  }
  return { text: lines.join('\n'), rows: objects.length, whole: whole && objects.length === result.total };
}

/**
 * Facts Silo computes from every record shown, so the AI never counts or adds up itself (a model counting six customers
 * as seven): per column, how many records hold each value (where few), or the total, lowest, highest and average of a
 * number, or the earliest and latest of a date; per measure, its total over the groups, the largest and the smallest.
 */
function factsOf(result: QueryResult): string[] {
  const columns = result.columns.filter((c) => c.effect === 'allow');
  const label = (c: QueryResult['columns'][number], value: unknown) => {
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const title = c.references?.titles[text];
    return title !== undefined && title !== text ? `${text} (${title})` : text;
  };
  const round = (n: number) => Math.round(n * 100) / 100;
  const facts: string[] = [];
  if (result.kind === 'objects') {
    const rows = result.page.objects.slice(0, MAX_ROWS);
    facts.push(`Records: ${rows.length}.`);
    const seen = new Set<string>();
    for (const c of columns) {
      if (seen.has(c.apiName)) continue;
      seen.add(c.apiName);
      const values = rows.filter((o) => !o.masked.includes(c.apiName) && !o.redacted.includes(c.apiName)).map((o) => o.values[c.apiName]).filter((v) => v !== null && v !== undefined && v !== '');
      if (values.length === 0) continue;
      if (values.every((v) => typeof v === 'number')) {
        const ns = values as number[];
        const sum = ns.reduce((a, b) => a + b, 0);
        facts.push(`${c.displayName}: total ${round(sum)}, lowest ${Math.min(...ns)}, highest ${Math.max(...ns)}, average ${round(sum / ns.length)} over ${ns.length} records.`);
      } else if (c.dataType === 'date' || c.dataType === 'timestamp') {
        const ds = values.map(String).sort();
        facts.push(`${c.displayName}: earliest ${ds[0]}, latest ${ds[ds.length - 1]}.`);
      } else {
        const counts = new Map<string, number>();
        for (const v of values) counts.set(label(c, v), (counts.get(label(c, v)) ?? 0) + 1);
        if (counts.size <= 15 && counts.size < rows.length) {
          facts.push(`${c.displayName}: ${counts.size} different, ${[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v} ${n}`).join(', ')}.`);
        } else if (counts.size === rows.length) {
          facts.push(`${c.displayName}: a different one for each record.`);
        } else {
          facts.push(`${c.displayName}: ${counts.size} different.`);
        }
      }
    }
    return facts;
  }
  const groups = result.page.groups.slice(0, MAX_ROWS);
  facts.push(`Groups: ${groups.length}, over ${result.population} records.`);
  for (const m of result.measures) {
    const named = groups.map((g) => ({ g, v: g.measures[m.as] })).filter((x): x is { g: typeof x.g; v: number } => typeof x.v === 'number');
    if (named.length === 0) continue;
    const keyText = (g: (typeof groups)[number]) => columns.filter((c) => c.apiName in g.key).map((c) => label(c, g.key[c.apiName])).join(', ') || 'all';
    const sorted = [...named].sort((a, b) => b.v - a.v);
    const total = named.reduce((a, b) => a + b.v, 0);
    const name = m.name ?? words(m.as);
    const additive = m.fn === 'count' || m.fn === 'sum';
    facts.push(`${name}: ${additive ? `total over the groups ${round(total)}, ` : ''}largest ${keyText(sorted[0]!.g)} ${round(sorted[0]!.v)}${additive && total > 0 ? ` (${Math.round((sorted[0]!.v / total) * 100)}% of the total)` : ''}, smallest ${keyText(sorted[sorted.length - 1]!.g)} ${round(sorted[sorted.length - 1]!.v)}.`);
  }
  return facts;
}

/** One answer written out for Silo's AI: what bounded it, Silo's facts, then its records. */
function written(result: QueryResult): { text: string; rows: number; whole: boolean } {
  const body = textOf(result);
  const context = [
    ...result.periods.map((p) => `It covers ${p.asWritten}: from ${p.from} up to ${p.to}.`),
    ...(result.orderedBy ?? []).map((o) => `It is ordered by ${words(o.apiName)}, ${o.direction === 'desc' ? 'highest' : 'lowest'} first.`),
    ...(result.reduced ? ['Some values are hidden from the person who asked, and are left out.'] : []),
  ];
  return { text: [...context, 'Facts Silo computed from these records:', ...factsOf(result), '', 'The records:', body.text].join('\n'), rows: body.rows, whole: body.whole };
}

export async function narrateResult(deps: ExecutorDeps, call: PlanCall, queryId: string, input: {
  question?: string | undefined; mode?: 'describe' | 'reason' | undefined; related?: readonly { queryId: string; question: string }[] | undefined;
}) {
  const result = await readResult(deps, call, queryId);
  const mode = input.mode ?? 'describe';
  // Related answers are read as their asker reads them: one that is not theirs, or has expired, is refused here.
  const related = mode === 'reason' ? await Promise.all((input.related ?? []).map(async (r) => ({ question: r.question, result: await readResult(deps, call, r.queryId) }))) : [];
  const all = [result, ...related.map((r) => r.result)];
  const connectionIds = [...new Set(all.flatMap((r) => r.lineage.flatMap((l) => l.sources.map((s) => s.connectionId))))].slice(0, 20);
  if (connectionIds.length === 0) {
    throw new AppError('validation', 'this answer was read from no system, so there is nothing for Silo\'s AI to put into words', { code: 'query.narrative_nothing' });
  }
  const main = written(result);
  const answer = mode === 'describe' ? main.text : [
    `Answer 1, to the question asked: ${input.question ?? 'the question as asked'}`, main.text,
    ...related.flatMap((r, i) => ['', `Answer ${i + 2}, to a related question Silo asked: ${r.question}`, written(r.result).text]),
  ].join('\n');
  const out = await deps.services.call(narrate, {
    body: { connectionIds, answer: answer.slice(0, MAX_CHARS), mode, ...(input.question === undefined ? {} : { question: input.question }) },
  }, { ...callOptions(call), timeoutMs: 170_000 });
  return { model: out.model, narrative: out.narrative, rowsRead: main.rows, whole: main.whole };
}
