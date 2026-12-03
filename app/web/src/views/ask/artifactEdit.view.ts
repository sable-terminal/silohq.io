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
        ? { id: b.id, kind: 'answer' as const, sequence: b.sequence, manifestId: b.manifestId, archetype: b.archetype, representation: b.representation }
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
