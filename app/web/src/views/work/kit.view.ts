// What the Work pages share (8 Dec 2026): a file read for sending, the words for a field's source and a value's origin, and
// the files a person attached to a new skill kept in this tab so its first try can use them without asking again.

import type { Output } from '../../api/client.api.ts';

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
