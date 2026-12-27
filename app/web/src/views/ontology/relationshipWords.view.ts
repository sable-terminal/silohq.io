// How a found link stands, in words (C.H.A.O.S, D441), for the map and the link's panel (pure).

import type { Output } from '../../api/client.api.ts';
import type { Tone } from '../../components/badge.component.tsx';
import { formatDate } from '../../utils/format.util.ts';

export type Pattern = Output<'listOntologyRelationships'>['patterns'][number];

/** Where a found link stands, in a few words and a tone (pure). Declared links need no check: the system says so. */
export function checkedOf(pattern: Pattern | undefined): { label: string; tone: Tone; detail: string } {
  if (pattern === undefined) return { label: 'Not yet checked', tone: 'warn', detail: 'Silo checks it against the data before any answer uses it.' };
  if (pattern.origin === 'declared_key' || pattern.origin === 'person_declared') {
    return { label: 'Declared', tone: 'ok', detail: pattern.origin === 'declared_key' ? 'The system declares this key.' : 'A person declared this link.' };
  }
  if (pattern.stale && pattern.state !== 'rejected') {
    return { label: 'Being checked again', tone: 'warn', detail: pattern.staleCause ?? 'Something changed since it was checked; it is checked again before it is used.' };
  }
  // Stage 6 (ENG-642): its values hold, but nothing establishes what it means: a person decides.
  if (pattern.state === 'validated' && pattern.meaning !== undefined && !pattern.meaning.established) {
    return { label: 'Needs a person\'s word', tone: 'warn', detail: meaningWords(pattern) };
  }
  switch (pattern.state) {
    case 'confirmed': return { label: 'Confirmed by a person', tone: 'ok', detail: pattern.confirmedAt ? `Confirmed on ${formatDate(pattern.confirmedAt)}.` : 'Confirmed by a person.' };
    case 'validated': return { label: 'Checked against the data', tone: 'ok', detail: pattern.validatedAt ? `Checked on ${formatDate(pattern.validatedAt)}.` : 'Checked against the data.' };
    case 'rejected': return { label: 'Did not hold', tone: 'danger', detail: 'Answers do not use it.' };
    default: return { label: 'Not yet checked', tone: 'warn', detail: 'Silo checks it against the data before any answer uses it.' };
  }
}

/**
 * Stage 9 (ENG-645): links on the map not shown to this person, in words (pure); null where none are. They are counted,
 * never named.
 */
export function withheldWords(withheld: number | undefined, what: 'links' | 'routes' = 'links'): string | null {
  if (withheld === undefined || withheld === 0) return null;
  const n = `${withheld} ${what === 'links' ? (withheld === 1 ? 'link' : 'links') : (withheld === 1 ? 'route' : 'routes')}`;
  return `${n} on the map ${withheld === 1 ? 'is' : 'are'} not shown to you: ${withheld === 1 ? 'it names' : 'they name'} systems, fields or types you may not see.`;
}

/** Stage 9: why what Silo's checks found is not shown on a link the person may see. */
export const EVIDENCE_WITHHELD_WORDS = 'What Silo\'s checks found is not shown to you: they read fields you may not see plainly, or that carry markings you do not hold. Whether answers may use the link is the same for everyone.';

export const KIND_WORDS: Record<string, string> = { discovery: 'Found', validation: 'Checked', person: 'Decided', ai: 'Read by Silo\'s AI', behaviour: 'How its records behave' };
export const OUTCOME_WORDS: Record<string, string> = {
  supports: 'suggested it', pass: 'it holds', fail: 'it did not hold', insufficient: 'not enough to tell', confirmed: 'confirmed', rejected: 'rejected',
};

/**
 * How the key is written on each side, where it differs (C.H.A.O.S, CH-78), in plain words; null where it is written the
 * same way (pure). Silo converts it; the person only needs to know it does.
 */
export function keyWrittenAs(pattern: Pick<Pattern, 'keyTransform' | 'holder' | 'target'>): string | null {
  const t = pattern.keyTransform;
  if (t === null || t === undefined) return null;
  if (t.kind === 'case') {
    return `The key is in ${t.holder} case in ${pattern.holder.object} and ${t.target} case in ${pattern.target.object}. Silo converts it.`;
  }
  type Format = Extract<NonNullable<Pattern['keyTransform']>, { kind: 'numbered' }>['holder'];
  const side = (f: Format) => {
    const number = f.width > 0 ? `${f.width} digits` : 'a plain number';
    return (f.prefix === '' ? number : `"${f.prefix}" followed by ${number}`)
      + (f.suffix === '' ? '' : ` then "${f.suffix}"`) + (f.check === null ? '' : ' and a check digit');
  };
  return `The key is written differently: ${side(t.holder)} in ${pattern.holder.object}, ${side(t.target)} in ${pattern.target.object}. Silo converts it.`;
}

/** Each side's key as written: one field, or several together (a site and its local number; ENG-641) (pure). */
export function keyFieldsOf(pattern: Pick<Pattern, 'holder' | 'target' | 'extraKeyFields'>): { holder: string; target: string } {
  const extra = pattern.extraKeyFields ?? [];
  return {
    holder: `${pattern.holder.object}.${[pattern.holder.field, ...extra.map((k) => k.foreignKeyField)].join(' + ')}`,
    target: `${pattern.target.object}.${[pattern.target.field, ...extra.map((k) => k.referencedField)].join(' + ')}`,
  };
}

/**
 * Groups of records that hold the key in another field (ENG-641), in plain words, one sentence each; empty where there
 * are none (pure). Silo learned them from the data and follows them; the person sees what it follows.
 */
export function keyedElsewhere(pattern: Pick<Pattern, 'keyConditions' | 'holder'>): string[] {
  return (pattern.keyConditions ?? []).map((c) => {
    const which = c.values.length === 1 ? `is ${c.values[0]}` : `is one of ${c.values.join(', ')}`;
    return `Records of ${pattern.holder.object} whose ${c.whenField} ${which} hold the key in ${c.field}${c.keyTransform === undefined ? '' : ', written differently'}. Silo follows that field for them.`;
  });
}

export type Chain = Output<'listOntologyRelationshipChains'>['chains'][number];

/**
 * A route proven end to end (CH-79), in words (pure): the kinds of record it joins, in order, by the names the reader
 * knows them by; what each start gives; and whether every link in it still stands.
 */
export function chainWords(chain: Chain, nameOf: (typeId: string) => string): { route: string; gives: string; standing: { label: string; tone: Tone } } {
  return {
    route: [chain.hops[0]!.fromTypeId, ...chain.hops.map((h) => h.toTypeId)].map(nameOf).join(' → '),
    gives: chain.multiplies ? 'Several for each' : 'One for each',
    standing: chain.stands ? { label: 'Proven', tone: 'ok' } : { label: 'A link changed: checked again before use', tone: 'warn' },
  };
}

/** Records of the same kind within each other (ENG-641), in plain words; null where the link is not one (pure). */
export function hierarchyWords(pattern: Pick<Pattern, 'hierarchy' | 'target'> & Partial<Pick<Pattern, 'meaning'>>): string | null {
  const h = pattern.hierarchy;
  if (h === null || h === undefined) return null;
  // Stage 6: one record replacing another is a succession in time, not records within each other.
  if (pattern.meaning?.says === 'replacement') {
    const run = h.deeper ? `more than ${h.levels}` : `up to ${h.levels}`;
    return `One ${pattern.target.object} record replacing another: ${run} in a row${h.cycles === 0 ? '' : `, with ${h.cycles} loop${h.cycles === 1 ? '' : 's'}`}.`;
  }
  const deep = h.deeper ? `more than ${h.levels} levels` : `up to ${h.levels} level${h.levels === 1 ? '' : 's'}`;
  const loops = h.cycles === 0 ? 'no loops' : `${h.cycles} loop${h.cycles === 1 ? '' : 's'} (a record found within itself)`;
  return `${pattern.target.object} within ${pattern.target.object}: ${deep} deep, ${loops}${h.whole ? '' : ', in the records read'}.`;
}

const thing = (object: string) => object.replace(/_/g, ' ').replace(/ies$/, 'y').replace(/(ch|sh|x|ss)es$/, '$1').replace(/(?<!s)s$/, '');

/**
 * What a link means (stage 6, ENG-642), in plain words, and on whose word (pure): the field's name, a person's words, or
 * the system's own key; or, where its name says something else, that nothing says what it is.
 */
export function meaningWords(pattern: Pick<Pattern, 'meaning' | 'holder' | 'target'>): string {
  const m = pattern.meaning;
  const holder = thing(pattern.holder.object);
  const target = thing(pattern.target.object);
  if (m.words !== null) return `In a person's words: ${m.words}.`;
  if (m.authority === 'declared') return 'The system declares what it is.';
  // Stage 7: documentation says what it is (a data dictionary, or a vendor's documentation in a signed pack).
  if (m.authority === 'documented') return `Documented: ${m.documented ?? ''}`.trim().replace(/([^.])$/, '$1.');
  // ENG-788: Silo's AI read it; a person may say it is wrong, and their word then stands.
  if (m.authority === 'ai') return `Silo's AI reads ${pattern.holder.field} as each ${holder}'s ${m.role}, a ${target}: ${(m.reasons ?? '').replace(/\.$/, '')}. Say if it is wrong.`;
  // ENG-800: learned from a person's answer about fields of the same name: Silo's reading of that answer, put right as any.
  if (m.authority === 'learned') return `Each ${holder}'s ${pattern.holder.field} names its ${m.role}, a ${target}: ${(m.reasons ?? 'learned from a person\'s answer').replace(/\.$/, '')}. Say if it is wrong here.`;
  // ENG-790: its records behave as references: each names a record that existed on its date, or another path agrees.
  if (m.authority === 'behaviour') return `Each ${holder}'s ${pattern.holder.field} names a ${target}, as its records show: ${(m.reasons ?? '').replace(/\.$/, '')}. Say if it is wrong.`;
  if (m.says === 'replacement') {
    return m.replacement === 'replaced_by' ? `Each ${holder} names the ${target} that replaced it, as the field's name says.` : `Each ${holder} names the ${target} it replaced, as the field's name says.`;
  }
  if (m.says === 'target') return `Each ${holder} names its ${m.role} in ${pattern.holder.field}, as the field's name says.`;
  return `Every value checked is a ${target}'s key, but ${pattern.holder.field} is named "${m.role}", and nothing says what it names is a ${target}. `
    + 'Answers do not use it until someone who may confirm the model says what it is.';
}

/** A key held once per period (stage 6), in plain words; null where it is held once (pure). */
export function asOfWords(pattern: Pick<Pattern, 'asOf' | 'holder' | 'target'>): string | null {
  const a = pattern.asOf;
  if (a === null || a === undefined) return null;
  return `${pattern.target.object} holds each key once per period, from ${a.from}${a.to === undefined ? '' : ` to ${a.to}`}. `
    + `Silo joins each ${thing(pattern.holder.object)} to the one in effect on its ${a.holderTime}, never the latest by default.`;
}

/** How a found link came onto the map (stage 7), in a few words (pure). */
export const FOUND_WORDS: Record<string, string> = {
  value_overlap: 'Found in the values', naming: 'Matched by name', earlier_inference: 'Found before checks began',
  written: 'Written down', vendor_pack: 'Vendor documentation', declared_key: 'Declared by the system', person_declared: 'Declared by a person',
};

/** The scorer's estimate, in words that say what it is for (pure); null where there is none. */
export function scoreWords(pattern: Pick<Pattern, 'score' | 'state'>): string | null {
  if (pattern.score === null || pattern.score === undefined) return null;
  return `Silo's estimate before checking: ${Math.round(pattern.score * 100)}% likely a true link. It decides what Silo checks first, never what answers use.`;
}

/**
 * Rows of joins written in a table (stage 7), as a person pastes them from a spreadsheet (pure): each line the table and
 * field holding the key, then the table and field it refers to, and for a dictionary a description; commas or tabs.
 * A first line naming the columns is skipped. Lines that do not read are counted.
 */
export function rowsOfJoins(text: string): { rows: { from: { object: string; field: string }; to?: { object: string; field: string }; description?: string }[]; unread: number } {
  const rows: { from: { object: string; field: string }; to?: { object: string; field: string }; description?: string }[] = [];
  let unread = 0;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '') continue;
    const cells = line.split(line.includes('\t') ? '\t' : ',').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (i === 0 && /table|object/i.test(cells[0] ?? '') && /field|column/i.test(cells[1] ?? '')) continue;
    const [a, b, c, d, ...rest] = cells;
    if (a === undefined || b === undefined || a === '' || b === '') { unread += 1; continue; }
    const to = c !== undefined && c !== '' && d !== undefined && d !== '' ? { object: c, field: d } : undefined;
    const description = rest.join(', ').trim();
    if (to === undefined && description === '') { unread += 1; continue; }
    rows.push({ from: { object: a, field: b }, ...(to === undefined ? {} : { to }), ...(description === '' ? {} : { description }) });
  }
  return { rows, unread };
}
