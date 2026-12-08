// What the Work pages share (8 Dec 2026): a file read for sending, the words for a field's source and a value's origin, and
// the files a person attached to a new skill kept in this tab so its first try can use them without asking again.

import type { Output } from '../../api/client.api.ts';
import { humanise } from '../../utils/format.util.ts';

export type SkillDef = {
  inputs: ({ kind: 'table'; key: string; label: string; required: boolean; columns: { key: string; header: string; type: string; required: boolean }[] }
    | { kind: 'value'; key: string; label: string; type: string; required: boolean; options?: string[] }
    | { kind: 'document'; key: string; label: string; required: boolean })[];
  items?: { from: string; label: string };
  lookups?: { key: string; label: string; objectType: string; match: { property: string; field: string }[]; choose?: string; orderBy?: string }[];
  fields?: { key: string; label: string; type: string; required: boolean; source: Record<string, unknown> & { kind: string }; rules?: { cel: string; message: string }[] }[];
  checks?: { key: string; label: string; cel: string; message: string; severity: string }[];
  comparison?: { label: string; against: string; on: { field: string; column: string }[]; compare: { field: string; column: string }[] };
  deliverables?: { key: string; name: string; kind: string; template?: string; columns?: string[]; values?: { key: string; from: { kind: string; label?: string; input?: string; fact?: string } }[] }[];
  publish?: { key: string; label: string; actionType: string; per?: 'item' | 'work'; target?: string; parameters?: Record<string, { kind: string }> }[];
};

export type Run = Output<'getWorkRun'>['run'];

/** A file's bytes as base64, for a request body. */
export async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Where a field's value comes from, in words. */
export function sourceWords(source: Record<string, unknown> & { kind: string }, def: SkillDef): string {
  const lookup = (key: unknown) => def.lookups?.find((l) => l.key === key);
  switch (source.kind) {
    case 'column': {
      const table = def.inputs.find((i) => i.key === def.items?.from);
      const column = table?.kind === 'table' ? table.columns.find((c) => c.key === source['column']) : undefined;
      return `The "${column?.header ?? String(source['column'])}" column of ${table?.label ?? 'the sheet'}`;
    }
    case 'value': return `What you enter as ${def.inputs.find((i) => i.key === source['input'])?.label ?? String(source['input'])}`;
    case 'record': {
      const l = lookup(source['lookup']);
      return l === undefined ? 'A record' : `${String(source['property'])} of the ${l.objectType} found by ${l.match.map((m) => `${m.property} = ${m.field}`).join(' and ')}${l.choose === 'latest' ? `, the latest by ${l.orderBy ?? ''}` : ''}`;
    }
    case 'rule': return `Worked out: ${String(source['cel'])}`;
    case 'person': return 'Entered by a person at review';
    case 'constant': return `Always ${String(source['value'])}`;
    case 'read': return `Read by Silo's AI from ${String(source['from'])} (confirmed by a person): ${String(source['instruction'])}`;
    default: return source.kind;
  }
}

/** Where a value in a run came from, in words. */
export function provenanceWords(p: { kind: string; [k: string]: unknown }): string {
  switch (p.kind) {
    case 'column': return `Row ${String(p['row'])} of ${String(p['table'])}, column "${String(p['header'])}"`;
    case 'value': return 'What was entered when the work started';
    case 'record': {
      const records = (p['records'] as { reference: string; sourceObject: string }[] | undefined) ?? [];
      const chosen = p['chosenBy'] !== undefined ? ', the record a person chose' : p['chosenFrom'] !== undefined ? `, the latest of ${String(p['chosenFrom'])}` : '';
      return `${String(p['property'])} of ${String(p['objectType'])}${records.length > 0 ? ` ${records.map((r) => `${r.sourceObject} ${r.reference}`).join(', ')}` : ''}${chosen}`;
    }
    case 'rule': return `Worked out: ${String(p['cel'])}`;
    case 'person': return `Entered by a person${p['note'] ? `: ${String(p['note'])}` : ''}`;
    case 'constant': return 'A constant of the skill';
    case 'read': return 'Read by Silo\'s AI from text';
    default: return 'Not found';
  }
}

/** Files attached to a skill Silo is writing, kept in this tab for its first try (never stored). */
export const attachedSamples = new Map<string, File>();

/**
 * A description handed to the New skill dialog from elsewhere in this tab (an Ask conversation's own questions, to keep
 * as a skill): held in memory once, never stored or put in an address (a question is a record value).
 */
export const handedOver: { description?: string } = {};

/** An Ask conversation's questions, as the start of a skill's description in the person's own words. */
export function describedFromAsk(title: string, questions: readonly string[]): string {
  const asked = questions.map((q) => q.trim()).filter((q) => q !== '');
  return [`This is work I did in Ask ("${title}"). These are the steps as I asked them:`, ...asked.map((q, i) => `${i + 1}. ${q}`), '',
    'Turn it into a skill that does this the same way each time: what it starts from, what it looks up, what it checks and what it hands over.'].join('\n').slice(0, 8_000);
}

/**
 * Work started again and again in Ask: conversations whose names are the same once figures, dates and punctuation are set
 * aside, three or more in the last 90 days, most first. Read from the person's own list of conversations.
 */
export function repeatedWork(threads: readonly { title: string; lastActivityAt: string }[], now = Date.now()): { title: string; count: number }[] {
  const MONTHS = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?|today|yesterday|this|last|next|week|month)\b/g;
  const key = (t: string) => t.toLowerCase().replace(/[0-9]+/g, ' ').replace(MONTHS, ' ').replace(/[^a-z]+/g, ' ').trim().replace(/\s+/g, ' ');
  const groups = new Map<string, { title: string; count: number }>();
  for (const t of threads) {
    if (now - Date.parse(t.lastActivityAt) > 90 * 86_400_000) continue;
    const k = key(t.title);
    if (k.split(' ').length < 2) continue;
    const g = groups.get(k);
    if (g === undefined) groups.set(k, { title: t.title, count: 1 });
    else g.count += 1;
  }
  return [...groups.values()].filter((g) => g.count >= 3).sort((a, b) => b.count - a.count);
}

/**
 * What tells one piece of work from another of the same skill (UI polish, 8 Dec 2026: three runs listed under one title):
 * the first two values it was given ("Unit 7 · Build 2"), else the files it was given, at most two; undefined when it was given
 * neither.
 */
export function runLabel(run: { inputs: Record<string, { value: string | number | boolean | null } | { fileId: string; name: string | null; fromRun?: string | undefined }> }): string | undefined {
  const entries = Object.entries(run.inputs);
  const values = entries.flatMap(([key, v]) => ('value' in v && v.value !== null && v.value !== '' ? [`${humanise(key)} ${String(v.value)}`] : []));
  if (values.length > 0) return values.slice(0, 2).join(' · ');
  const files = entries.flatMap(([, v]) => ('fileId' in v && v.name !== null ? [v.name] : []));
  return files.length > 0 ? files.slice(0, 2).join(' · ') : undefined;
}
