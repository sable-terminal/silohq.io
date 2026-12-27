// What Ask made (D418), edited by hand: each edit is the artifact as shown with one change, sent as a new version (the
// server keeps the one it was made from, for undo). Pure, so every edit is tested without a page.

import type { Input, Output } from '../../api/client.api.ts';

export type Artifact = Output<'readAskArtifact'>;
export type ArtifactBlock = Artifact['blocks'][number];
export type AnswerBlock = Extract<ArtifactBlock, { kind: 'answer' }>;
export type Edit = Input<'editAskArtifact'>['body'];
export type Change = Edit['change'];
export type Archetype = NonNullable<AnswerBlock['archetype']>;
export type Representation = NonNullable<AnswerBlock['representation']>;

/** The artifact as an edit sends it: its blocks as references, its words apart. */
function parts(a: Artifact): Pick<Edit, 'outline' | 'texts'> {
  return {
    outline: {
      schemaVersion: '1',
      blocks: a.blocks.map((b) => (b.kind === 'answer'
        ? { id: b.id, kind: 'answer' as const, sequence: b.sequence, manifestId: b.manifestId, archetype: b.archetype, representation: b.representation, columns: b.columns, sort: b.sort }
        : { id: b.id, kind: 'text' as const, style: b.style })),
    },
    texts: {
      title: (a.title ?? 'What Ask made').slice(0, 200),
      blocks: Object.fromEntries(a.blocks.flatMap((b) => (b.kind === 'text' ? [[b.id, b.text ?? '']] : []))),
    },
  };
}

/** The edit that makes `blocks` (and the title) the new version, made from the version shown. */
function edit(a: Artifact, change: Change, blocks: ArtifactBlock[], title = a.title): Edit {
  return { from: a.version, change, ...parts({ ...a, blocks, title }) };
}

export function renamed(a: Artifact, title: string): Edit {
  return edit(a, 'renamed', a.blocks, title.trim().slice(0, 200));
}

export function shownAs(a: Artifact, blockId: string, archetype: Archetype): Edit {
  return edit(a, 'shown_as', a.blocks.map((b) => (b.id === blockId && b.kind === 'answer' ? { ...b, archetype } : b)));
}

export function representedAs(a: Artifact, blockId: string, representation: Representation): Edit {
  return edit(a, 'representation', a.blocks.map((b) => (b.id === blockId && b.kind === 'answer' ? { ...b, representation } : b)));
}

export type Sort = NonNullable<AnswerBlock['sort']>;

/** D420: an answer's table shown with these columns, in this order (null: all, as the answer gives them). */
export function columnsChosen(a: Artifact, blockId: string, columns: readonly string[] | null): Edit {
  return edit(a, 'columns', a.blocks.map((b) => (b.id === blockId && b.kind === 'answer' ? { ...b, columns: columns === null ? null : [...columns] } : b)));
}

/** D420: an answer's table sorted by a column (null: as the answer orders it). */
export function sortedBy(a: Artifact, blockId: string, sort: Sort | null): Edit {
  return edit(a, 'sorted', a.blocks.map((b) => (b.id === blockId && b.kind === 'answer' ? { ...b, sort } : b)));
}

/** D420: a page of a table sorted by a column (shared with the table itself). */
export { sortRows } from '../../utils/rows.util.ts';

export function worded(a: Artifact, blockId: string, text: string): Edit {
  return edit(a, 'words', a.blocks.map((b) => (b.id === blockId && b.kind === 'text' ? { ...b, text } : b)));
}

/** A block id not yet used: the style's name and the next free number. */
export function freshId(a: Artifact, prefix: string): string {
  const used = new Set(a.blocks.map((b) => b.id));
  for (let n = 1; ; n++) if (!used.has(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

/** A heading or a paragraph added after a block (at the end when none is named), with its first words. */
export function added(a: Artifact, style: 'heading' | 'paragraph', text: string, after?: string): { edit: Edit; id: string } {
  const id = freshId(a, style);
  const block: ArtifactBlock = { id, kind: 'text', style, text };
  const at = after === undefined ? a.blocks.length : a.blocks.findIndex((b) => b.id === after) + 1;
  const blocks = [...a.blocks.slice(0, at), block, ...a.blocks.slice(at)];
  return { edit: edit(a, 'added', blocks), id };
}

/** Whether a block may be removed: never the last one (an artifact shows something). */
export const removable = (a: Artifact): boolean => a.blocks.length > 1;

export function removed(a: Artifact, blockId: string): Edit {
  return edit(a, 'removed', a.blocks.filter((b) => b.id !== blockId));
}

/** A block moved one place up (-1) or down (1); undefined where it cannot move that way. */
export function moved(a: Artifact, blockId: string, by: -1 | 1): Edit | undefined {
  const at = a.blocks.findIndex((b) => b.id === blockId);
  const to = at + by;
  if (at < 0 || to < 0 || to >= a.blocks.length) return undefined;
  const blocks = [...a.blocks];
  [blocks[at], blocks[to]] = [blocks[to]!, blocks[at]!];
  return edit(a, 'moved', blocks);
}

/**
 * What to call it, as a person would: one answer is the table, chart or summary it shows (null: as its shape chose,
 * which only its result knows); with words or more answers it is a document.
 */
export function kindOf(a: Pick<Artifact, 'blocks'>): 'table' | 'chart' | 'summary' | 'document' | 'answer' {
  if (a.blocks.length !== 1 || a.blocks[0]!.kind !== 'answer') return 'document';
  const b = a.blocks[0]!;
  if (b.representation === 'data' || b.archetype === 'table') return 'table';
  if (b.representation === 'prose') return 'summary';
  if (b.representation === 'view' || b.archetype !== null) return 'chart';
  return 'answer';
}

export const KIND_LABEL: Readonly<Record<ReturnType<typeof kindOf>, string>> = {
  table: 'Table', chart: 'Chart', summary: 'Summary', document: 'Document', answer: 'Answer',
};

/** What a version changed, in words. */
export const CHANGE_LABEL: Readonly<Record<Artifact['versions'][number]['change'], string>> = {
  made: 'Made from the answer', asked: 'Changed by asking', shown_as: 'Shown another way', representation: 'Switched between summary, visual and table',
  words: 'Words edited', added: 'Added', removed: 'Removed', moved: 'Moved', renamed: 'Renamed',
  columns: 'Columns chosen', sorted: 'Sorted',
};

/**
 * D419: words that refer to an answer ({{its block id}}), split so each reference is drawn as that answer's own sentence,
 * worked out from its result for whoever reads it. Pure.
 */
export function splitReferences(text: string): (string | { ref: string })[] {
  const out: (string | { ref: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(/\{\{([a-z0-9-]{1,40})\}\}/g)) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push({ ref: m[1]! });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** A plan's shape, as the AI engineer may be told it: its types and properties by id, never a filter's value. */
export interface PlanShape {
  nodes: readonly { objectTypeId?: string | undefined }[];
  aggregate?: { groupBy: readonly { property: string }[]; measures: readonly { fn: string; property?: string | undefined }[] } | undefined;
}
const MEASURE_WORDS: Readonly<Record<string, string>> = { sum: 'the total', avg: 'the average', min: 'the lowest', max: 'the highest', count_distinct: 'the distinct count of' };

/**
 * D421: what Ask made, described to the AI engineer as a use case for an app that keeps an eye on it: what each answer is
 * about in the vocabulary's names (types, measures, what they are grouped by), never a value it holds or a filter's
 * value, so nothing of the organisation's records goes to the model. Pure.
 */
export function appUseCase(plans: readonly PlanShape[], names: { type: (id: string) => string; property: (id: string) => string }): string {
  const parts = plans.map((p) => {
    const root = p.nodes[0]?.objectTypeId === undefined ? 'records' : names.type(p.nodes[0].objectTypeId).toLowerCase();
    const m = p.aggregate?.measures[0];
    const what = m === undefined ? root
      : m.fn === 'count' ? `the number of ${root}`
        : `${MEASURE_WORDS[m.fn] ?? m.fn} ${m.property === undefined ? 'value' : names.property(m.property).toLowerCase()} of ${root}`;
    const by = (p.aggregate?.groupBy ?? []).map((g) => names.property(g.property).toLowerCase());
    return by.length === 0 ? what : `${what} by ${by.join(' and ')}`;
  });
  const about = [...new Set(parts)].join('; ');
  return `An app to keep an eye on ${about}: each shown as it is now for whoever opens it, what has changed since they last looked, and what needs attention, with the Actions that fit to act on it. Ask what you cannot know.`;
}
