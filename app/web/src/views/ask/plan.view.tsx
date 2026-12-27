'use client';

// How Silo answered a question, in words (spec 36.3): the types it read, the filters and the
// period as the asker wrote them, the links it walked, how it grouped and counted, and in what
// order. Read from the compiled plan, which holds references and parameters, never values: a
// filter's value is a parameter. ENG-776: the asker's own values are read beside it (their turn's, for them alone) and
// said as they gave them ("is less than 10"), so a value read wrongly can be seen; anyone else reads "a value you gave".

import type { Output } from '../../api/client.api.ts';
import { useQuery } from '../../data/query.data.ts';
import { useVocabulary, type Lookup } from '../../hooks/vocabulary.hook.ts';
import styles from './ask.view.module.css';

type Plan = Output<'readCompiledPlan'>['plan'];

const OPS: Record<string, string> = {
  eq: 'is', ne: 'is not', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', in: 'is one of', contains: 'contains',
  starts_with: 'starts with', is_null: 'is empty', is_not_null: 'is not empty', search: 'mentions',
};
const FNS: Record<string, string> = { count: 'counted', sum: 'the sum of', min: 'the lowest', max: 'the highest', avg: 'the average of', count_distinct: 'the number of different' };

type Values = Readonly<Record<string, unknown>> | undefined;

/** A value as the asker gave it: a list joined, a long one shortened. */
function said(value: unknown): string {
  if (Array.isArray(value)) return value.map(said).join(', ');
  if (typeof value === 'string') return `“${value.length > 60 ? `${value.slice(0, 57)}…` : value}”`;
  return String(value);
}

export function planWords(plan: Plan, lookup: Lookup | undefined, values?: Values): string[] {
  const valueOf = (ref: { param: string } | undefined) => {
    if (ref === undefined) return '';
    const v = values?.[ref.param];
    return v === undefined ? ' a value you gave' : ` ${said(v)}`;
  };
  const nodeName = (i: number) => {
    const node = plan.nodes[i];
    if (node === undefined) return 'objects';
    return node.objectTypeId !== undefined ? lookup?.typeName(node.objectTypeId, true) ?? 'objects' : lookup?.interfaces.get(node.interfaceId ?? '')?.displayName ?? 'objects';
  };
  // D381: a value read from the text is named as the plan names it.
  const extracted = new Map([...(plan.extract ?? []).map((x) => [x.id, x.displayName] as const),
    // ENG-776: a value Silo worked out for this question (days late), named as the plan names it.
    ...(plan.calculate ?? []).map((c) => [c.id, c.displayName] as const)]);
  const prop = (id: string | undefined) => (id === undefined ? 'objects' : extracted.get(id) ?? lookup?.propertyName(id) ?? 'a property');
  const lines: string[] = [];
  lines.push(`Read ${nodeName(0)}.`);
  for (const x of plan.extract ?? []) {
    lines.push(`Had Silo's AI read ${x.displayName} from each one's ${x.from.map((id) => prop(id)).join(' and ')}: “${x.find}”.`);
  }
  for (const c of plan.calculate ?? []) {
    const r = c.recipe;
    const how = r.kind === 'days_between' ? `the days from ${prop(r.from)} to ${prop(r.to)}`
      : r.kind === 'days_since' ? `the days since ${prop(r.from)}` : r.kind === 'days_until' ? `the days until ${prop(r.to)}`
        : r.kind === 'arithmetic' ? `${prop(r.a)} ${({ add: 'plus', subtract: 'minus', multiply: 'times', divide: 'divided by', percent: 'as a percentage of' } as Record<string, string>)[r.op] ?? r.op} ${r.b !== undefined ? prop(r.b) : String(r.number)}`
          : r.kind === 'compare' ? `whether ${prop(r.a)} ${OPS[r.op] ?? r.op} ${r.b !== undefined ? prop(r.b) : String(r.number)}` : 'a saved set';
    lines.push(`Worked out ${c.displayName} for each: ${how}.`);
  }
  plan.hops.forEach((hop) => {
    const link = lookup?.links.get(hop.linkTypeId);
    // The link said the way it was followed (7 Dec 2026: a work order to its spare part read "has work orders").
    const from = plan.nodes[hop.from]?.objectTypeId;
    // ENG-783: a link from a type to itself says its way itself (along), its ends being the same type.
    const name = link === undefined ? undefined
      : link.fromTypeId === link.toTypeId ? (hop.along === 'forward' ? link.forwardName : link.reverseName)
        : from === undefined || link.fromTypeId === from ? link.forwardName : link.reverseName;
    lines.push(`Followed ${name === undefined ? 'a link' : `“${name}”`} to ${nodeName(hop.to)}.`);
    // ENG-783: a node excluded keeps only the records linked to none of it.
    if (plan.nodes[hop.to]?.excluded === true) lines.push(`Kept only ${nodeName(hop.from)} with no ${nodeName(hop.to).toLowerCase()} (as limited here).`);
  });
  plan.nodes.forEach((node, i) => {
    for (const f of node.filters) {
      lines.push(f.op === 'search' ? `Kept the ${nodeName(i).toLowerCase()} with every word you gave (in ${prop(f.property)}).`
        : `Kept ${nodeName(i)} where ${prop(f.property)} ${OPS[f.op] ?? f.op}${valueOf(f.value)}.`);
    }
    if (node.period !== undefined) lines.push(`Limited ${nodeName(i)} by ${prop(node.period.property)} to “${node.period.asWritten}”.`);
  });
  if ((plan.distinct ?? []).length > 0) lines.push(`Counted each ${(plan.distinct ?? []).map((id) => prop(id)).join(' and ')} once: ${nodeName(0).toLowerCase()} naming the same one counted as one.`);
  if (plan.aggregate !== undefined) {
    const groups = plan.aggregate.groupBy.map((g) => prop(g.property));
    const measures = plan.aggregate.measures.map((m) => (m.fn === 'count' ? `counted ${nodeName(m.node)}` : `${FNS[m.fn] ?? m.fn} ${prop(m.property)}`));
    lines.push(`${measures.join(' and ').replace(/^./, (c) => c.toUpperCase())}${groups.length > 0 ? `, for each ${groups.join(' and ')}` : ''}.`);
    // ENG-783: only the groups meeting a condition on their measure.
    for (const h of plan.aggregate.having ?? []) {
      lines.push(`Kept only those where ${h.measure.replaceAll('_', ' ')} ${OPS[h.op] ?? h.op}${h.key !== undefined ? ` ${prop(h.key)}` : valueOf(h.value)}.`);
    }
  } else if (plan.select.length > 0) {
    lines.push(`Showed ${plan.select.map((s) => prop(s.property)).join(', ')}.`);
  }
  if (plan.sort.length > 0) lines.push(`In order of ${plan.sort.map((s) => `${s.measure ?? prop(s.property)} (${s.direction === 'asc' ? 'lowest first' : 'highest first'})`).join(', then ')}.`);
  if (plan.limit !== undefined) lines.push(`At most ${plan.limit}.`);
  if (plan.asOf !== undefined) lines.push(`As it stood at “${plan.asOf.asWritten}”.`);
  if (plan.history !== undefined) lines.push(`How it changed over “${plan.history.asWritten}”.`);
  return lines;
}

export function PlanWords({ plan, values }: { plan: Plan; values?: Values }) {
  const { lookup } = useVocabulary();
  return <ol className={styles.planWords}>{planWords(plan, lookup, values).map((line, i) => <li key={i}>{line}</li>)}</ol>;
}

/** ENG-776: the plan in words with the asker's own values, read beside it from their turn. */
export function TurnPlanWords({ plan, threadId, sequence }: { plan: Plan; threadId: string; sequence: number }) {
  const values = useQuery('readAskTurnValues', { params: { threadId, sequence } }, { staleMs: 30 * 60_000 });
  return <PlanWords plan={plan} values={values.data?.values} />;
}
