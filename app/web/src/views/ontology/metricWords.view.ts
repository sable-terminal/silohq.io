// D423: a metric in words, the same wherever it is shown: what it measures, its value in its unit, and where it stands
// against its target. Pure.

import type { Manifest } from './words.view.ts';

export type Metric = NonNullable<Manifest['metrics']>[number];
type Names = { type: (id: string, plural?: boolean) => string; property: (id: string) => string };

const OPS: Readonly<Record<Metric['where'][number]['op'], string>> = {
  eq: 'is', ne: 'is not', lt: 'is under', lte: 'is at most', gt: 'is over', gte: 'is at least', in: 'is one of', is_null: 'is empty', is_not_null: 'is filled in',
};

/** A condition as people say it: "Status is failed". */
export function conditionWords(c: Metric['where'][number], names: Names): string {
  const value = c.value === undefined ? '' : ` ${Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}`;
  return `${names.property(c.propertyIdentityId)} ${OPS[c.op]}${value}`;
}

/** What it measures, in one sentence: "The share of inspections where Result is failed, of those where Site is HMT." */
export function metricSentence(m: Metric, names: Names): string {
  const things = names.type(m.objectTypeId, true).toLowerCase();
  const among = m.where.length === 0 ? '' : `, of those where ${m.where.map((c) => conditionWords(c, names)).join(' and ')}`;
  if (m.measure === 'share') return `The share of ${things} where ${m.share.map((c) => conditionWords(c, names)).join(' and ')}${among}.`;
  if (m.measure === 'count') return `How many ${things}${m.where.length === 0 ? ' there are' : ` there are where ${m.where.map((c) => conditionWords(c, names)).join(' and ')}`}.`;
  const what = { sum: 'The total', avg: 'The average', min: 'The lowest', max: 'The highest' }[m.measure];
  return `${what} ${names.property(m.propertyIdentityId ?? '').toLowerCase()} of ${things}${among}.`;
}

/** A value in its unit: "18.4%", "1,250", "3.2 days". */
export function metricValue(value: number | null, unit: Metric['unit']): string {
  if (value === null) return 'None yet';
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  const n = rounded.toLocaleString('en-GB');
  return unit === 'percent' ? `${n}%` : unit === 'days' ? `${n} ${rounded === 1 ? 'day' : 'days'}` : n;
}

/** Where it stands against its target, said with the direction that is better. */
export function targetWords(m: Pick<Metric, 'target' | 'better' | 'unit'>, meets: boolean | null): string | undefined {
  if (m.target === null) return undefined;
  const target = metricValue(m.target, m.unit);
  return meets === null ? `Target ${m.better === 'higher' ? 'at least' : 'at most'} ${target}`
    : meets ? `On target (${m.better === 'higher' ? 'at least' : 'at most'} ${target})` : `Off target (${m.better === 'higher' ? 'at least' : 'at most'} ${target})`;
}
