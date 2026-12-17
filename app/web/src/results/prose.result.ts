// The answer in sentences (spec 31.2): assembled from the result object and nothing else, so the
// sentence and the table cannot disagree. Figures carry where they came from: the systems read and
// when, the period resolved, and what was left out and why.

import { formatDate, formatDateTime, formatNumber, humanise, plural } from '../utils/format.util.ts';
import { columnValue, formatValue, heldText, type DataType } from '../utils/value.util.ts';
import { addable, measureAmount, measureMixed, measureText, type Group } from './money.result.ts';
import type { Measure, Result, Shape } from './structure.result.ts';

export interface Names {
  /** A property's name by its identity, as the reader's vocabulary says it. */
  property: (identityId: string) => string | undefined;
  /** An object type's name, plural or not. */
  type: (objectTypeId: string, plural?: boolean) => string | undefined;
  /** A connection's name. */
  connection: (connectionId: string) => string | undefined;
  /** An object type's title property, by identity: what names its objects, so a list's sentence names rows only by it. */
  title?: ((objectTypeId: string) => string | undefined) | undefined;
  /** A link's name as the reader's vocabulary says it ("has batches"). */
  link?: ((linkTypeId: string) => string | undefined) | undefined;
}

const FN: Readonly<Record<Measure['fn'], string>> = { count: 'Number of', sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest', count_distinct: 'Distinct', share: 'Share' };

/**
 * A measure's name: "Total amount", "Average days late", "Number of labels". A count names what it
 * counts, the answer's own type (the UI walkthrough: "Objects is 14" for the labels in Gmail).
 */
export function measureName(m: Measure, names: Names, subjectTypeId?: string): string {
  if (m.fn === 'count') return `Number of ${(subjectTypeId === undefined ? undefined : names.type(subjectTypeId, true))?.toLowerCase() ?? 'objects'}`;
  // D415: a share is named by its plan, in per cent.
  if (m.fn === 'share') return m.name ?? `${humanise(m.as)} (%)`;
  // The result names its own measures (a value read from text included); the vocabulary is for older answers.
  const property = m.name ?? (m.property !== undefined ? names.property(m.property) : undefined) ?? humanise(m.as);
  return m.fn === 'count_distinct' ? `Distinct ${property.toLowerCase()}` : `${FN[m.fn]} ${property.toLowerCase()}`;
}

const keyText = (result: Result, key: Record<string, unknown>) => Object.entries(key).map(([api, v]) => {
  const column = result.columns.find((c) => c.apiName === api);
  return v === null || v === undefined ? 'none' : columnValue(column, v);
}).join(', ');

const list = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** Rows a list's sentence names; the rest are counted, and the table holds them all. */
const NAMED_ROWS = 5;

/**
 * One figure as a sentence: "There are 14 labels.", "The total amount is 1,234.50.". The noun is
 * the answer's type, singular for one.
 */
export function figureSentence(result: Result, m: Measure, value: number | null, names: Names, group?: Group): string {
  // D401: amounts in several currencies are never added together.
  const mixed = measureMixed(group, m.as);
  if (mixed.length > 1) {
    return `The ${measureName(m, names, result.subjectTypeId).toLowerCase()} is not added: the amounts are in ${list(mixed)}. Ask for one currency, or by currency.`;
  }
  if (value === null) return `${measureName(m, names, result.subjectTypeId)}: no value, as nothing was counted.`;
  if (m.fn === 'count') {
    const noun = (result.subjectTypeId === undefined ? undefined : names.type(result.subjectTypeId, value !== 1))?.toLowerCase() ?? (value === 1 ? 'object' : 'objects');
    return `There ${value === 1 ? 'is' : 'are'} ${formatNumber(value)} ${noun}.`;
  }
  return `The ${measureName(m, names, result.subjectTypeId).toLowerCase()} is ${group === undefined ? formatNumber(value, 2) : measureText(group, m.as)}.`;
}

/** The answer's sentences, the figures first and what shaped them after. */
export function proseOf(result: Result, shape: Shape, names: Names): string[] {
  const out: string[] = [];
  if (result.kind === 'objects') {
    const typeId = result.subjectTypeId ?? result.page.objects[0]?.objectTypeId;
    const noun = (typeId !== undefined ? names.type(typeId, result.total !== 1) : undefined)?.toLowerCase() ?? (result.total === 1 ? 'object' : 'objects');
    // The rows by name, as a person would answer (the UI walkthrough: "4 suppliers match." and nothing else): the first few, in
    // the order asked, with the figure they were ranked by; a disputed name as each system holds it.
    // Named only by the type's title, where the answer holds it (a set read for its regions is not named "north, north…").
    const titleId = typeId === undefined ? undefined : names.title?.(typeId);
    const title = titleId === undefined ? undefined : result.columns.find((c) => c.property === titleId);
    const ranked = shape.number !== undefined && result.orderedBy?.[0]?.apiName === shape.number.apiName ? shape.number : undefined;
    const named = title === undefined ? [] : result.page.objects.slice(0, NAMED_ROWS).map((o) => {
      const label = o.disputed.includes(title.apiName) ? (heldText(title.dataType as DataType, o.held?.[title.apiName]) ?? 'a name the systems disagree on')
        : formatValue(title.dataType as DataType, o.values[title.apiName]);
      return ranked === undefined ? label : `${label} (${formatValue(ranked.dataType as DataType, o.values[ranked.apiName])})`;
    });
    if (result.total === 0) out.push(`No ${noun} match.`);
    else if (named.length === 0) out.push(`${formatNumber(result.total)} ${noun} ${result.total === 1 ? 'matches' : 'match'}.`);
    else {
      const more = result.total > named.length ? `, and ${formatNumber(result.total - named.length)} more` : '';
      const by = ranked === undefined ? '' : `, by ${ranked.displayName.toLowerCase()} ${result.orderedBy![0]!.direction === 'desc' ? 'highest' : 'lowest'} first`;
      out.push(`${formatNumber(result.total)} ${noun}${by}: ${more === '' ? list(named) : named.join(', ')}${more}.`);
    }
    const n = shape.number;
    if (n !== undefined && shape.whole && ranked === undefined) {
      const values = result.page.objects.filter((o) => !o.disputed.includes(n.apiName)).map((o) => o.values[n.apiName]).filter((v): v is number => typeof v === 'number');
      if (values.length > 1) {
        out.push(`${n.displayName} runs from ${formatValue(n.dataType as DataType, Math.min(...values))} to ${formatValue(n.dataType as DataType, Math.max(...values))}.`);
      }
    }
  } else {
    const m = result.measures[0];
    const groups = result.page.groups;
    const named = (x: Measure) => measureName(x, names, result.subjectTypeId);
    if (m !== undefined && groups.length === 1 && Object.keys(groups[0]!.key).length === 0) {
      out.push(`${figureSentence(result, m, groups[0]!.measures[m.as] ?? null, names, groups[0])}${result.measures.length > 1
        ? ` Also: ${list(result.measures.slice(1).map((x) => `${named(x).toLowerCase()} ${measureText(groups[0], x.as)}`))}.` : ''}`);
    } else if (m !== undefined && groups.length > 0) {
      const by = result.columns.filter((c) => c.apiName in groups[0]!.key).map((c) => c.displayName.toLowerCase());
      const label = `${named(m)} by ${list(by)}`;
      const valued = groups.filter((g) => g.measures[m.as] !== null && g.measures[m.as] !== undefined);
      if (shape.fits.includes('series') && shape.structure.orderedByTime && valued.length >= 2) {
        const first = valued[0]!;
        const last = valued.at(-1)!;
        const top = valued.reduce((a, b) => (b.measures[m.as]! > a.measures[m.as]! ? b : a));
        out.push(`${label}: ${measureText(first, m.as)} in ${keyText(result, first.key)}, to ${measureText(last, m.as)} in ${keyText(result, last.key)}; highest ${measureText(top, m.as)} in ${keyText(result, top.key)}.`);
      } else if (valued.length > 0) {
        const ranked = [...valued].sort((a, b) => b.measures[m.as]! - a.measures[m.as]!);
        const lead = ranked.slice(0, 3).map((g) => `${keyText(result, g.key)} (${measureText(g, m.as)})`);
        out.push(`${label}: highest ${list(lead)}${shape.whole ? `; ${plural(result.total, 'group')} in all` : `; the first ${formatNumber(groups.length)} of ${formatNumber(result.total)} groups are read here`}.`);
        if (shape.structure.sumsToWhole && addable(valued, m.as)) {
          const total = valued.reduce((sum, g) => sum + g.measures[m.as]!, 0);
          if (total > 0) out.push(`${keyText(result, ranked[0]!.key)} is ${formatNumber((100 * ranked[0]!.measures[m.as]!) / total, 1)}% of the ${measureAmount(valued, m.as, total)} in all.`);
        }
      }
    }
    const left = Object.entries(groups.reduce<Record<string, number>>((acc, g) => {
      for (const [k, v] of Object.entries(g.excluded)) acc[k] = (acc[k] ?? 0) + v;
      return acc;
    }, {})).filter(([, v]) => v > 0);
    for (const [as, n] of left) {
      const measure = result.measures.find((x) => x.as === as);
      out.push(`${plural(n, 'value')} left out of ${measure !== undefined ? named(measure).toLowerCase() : humanise(as)}, disputed or empty.`);
    }
  }
  return [...out, ...contextOf(result, names)];
}

/** The systems an answer read and when: "Read from crm and erp, 1 Dec 2026, 10:40." Shown with every answer, never folded away. */
export function readFrom(result: Result, names: Names): string | undefined {
  const sources = new Map<string, string>();
  for (const l of result.lineage) for (const s of l.sources) if ((sources.get(s.connectionId) ?? '') < s.readAt) sources.set(s.connectionId, s.readAt);
  if (sources.size === 0) return undefined;
  const latest = [...sources.values()].sort().at(-1)!;
  return `Read from ${list([...sources.keys()].map((id) => names.connection(id) ?? 'a connection'))}, ${formatDateTime(latest)}.`;
}

/** What shaped the answer: the period, the systems and when, what was not counted, what was not visible. */
export function contextOf(result: Result, names: Names): string[] {
  const out: string[] = [];
  for (const p of result.periods) {
    const fmt = p.basis === 'date' ? formatDate : formatDateTime;
    out.push(`${p.asWritten}: from ${fmt(p.from)} to before ${fmt(p.to)}, by ${names.property(p.property) ?? humanise(p.propertyApiName)}${p.defaultTimeField ? ' (the type\'s usual time field)' : ''}.`);
  }
  const read = readFrom(result, names);
  if (read !== undefined) out.push(read);
  // D381: what Silo's AI read from the text, and what it could not; a value it was not given is unknown, never zero.
  for (const x of result.extracted ?? []) {
    const noun = (result.subjectTypeId === undefined ? undefined : names.type(result.subjectTypeId, true))?.toLowerCase() ?? 'records';
    const said = `${x.displayName} was read from the text by Silo's AI: ${formatNumber(x.found)} of ${formatNumber(x.read)} ${noun} read stated it`;
    const unread = x.unread === 0 ? '' : x.reason === 'ai_text_off'
      ? `; ${formatNumber(x.unread)} were not read, as a super admin has switched off Silo's AI reading this system's text (its Access tab)`
      : x.reason === 'failed' ? `; ${formatNumber(x.unread)} could not be read just now, so their values are unknown, not zero`
      : x.reason === 'too_many' ? `; ${formatNumber(x.unread)} were not read, as Silo's AI reads at most 100 for one answer, so their values are unknown; narrow the question to read them`
      : `; ${formatNumber(x.unread)} had no text to read`;
    out.push(`${said}${unread}.`);
  }
  // One thing recorded more than once, counted once: what named it, and how many records repeated one.
  if (result.distinct !== undefined) {
    const noun = (result.subjectTypeId === undefined ? undefined : names.type(result.subjectTypeId, true))?.toLowerCase() ?? 'records';
    out.push(`Each ${list(result.distinct.properties.map((p) => p.toLowerCase()))} counted once${result.distinct.repeated === 0 ? ': none repeated'
      : `: ${formatNumber(result.distinct.repeated)} ${result.distinct.repeated === 1 ? noun.replace(/s$/, '') : noun} repeated one already counted, and ${result.distinct.repeated === 1 ? 'was' : 'were'} left out`}.`);
  }
  const served = result.lineage.find((l) => l.servedBy !== undefined)?.servedBy;
  if (served !== undefined) out.push(`Answered from the ${served.kind === 'index' ? 'Object Index' : 'Warehouse'} as of ${formatDateTime(served.asOf)}: ${served.reason}.`);
  const disputed = Object.entries(result.coverage.disputed).filter(([, n]) => n > 0);
  if (disputed.length > 0) out.push(`Systems disagree on ${list(disputed.map(([api, n]) => `${plural(n, 'value')} of ${result.columns.find((c) => c.apiName === api)?.displayName.toLowerCase() ?? humanise(api)}`))}; both are shown on each object, never averaged.`);
  if (result.coverage.excludedByDispute > 0) out.push(`${plural(result.coverage.excludedByDispute, 'object')} left out because a filter fell on a value the systems disagree on.`);
  if (result.coverage.unmatched > 0) out.push(`${plural(result.coverage.unmatched, 'record')} could not be matched to an object.`);
  const unchecked = Object.entries(result.coverage.unchecked).filter(([, n]) => n > 0);
  if (unchecked.length > 0) out.push(`${list(unchecked.map(([api, n]) => `${plural(n, 'value')} of ${humanise(api).toLowerCase()}`))} could not be asked of any system: unknown, not empty.`);
  if (result.reduced) out.push('Some values are not visible to you, so they are masked or left out.');
  if (result.branch !== undefined) out.push(`Computed against a ${result.branch.kind} branch of the organisation model, not main.`);
  return out;
}
