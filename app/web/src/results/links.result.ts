// The links an answer followed, and how Silo knows each (C.H.A.O.S, D441), for "Where it came from" (pure).

import { formatDateTime } from '../utils/format.util.ts';
import type { Names } from './prose.result.ts';
import type { Result } from './structure.result.ts';

/**
 * C.H.A.O.S (D441, CH-60, CH-110): each link the answer followed, once, and how Silo knows it: declared by the system or
 * a person, checked against the data (and when), or confirmed by a person. A link found from the values is never used
 * before one of those, so nothing here is a guess (pure).
 */
export function linksFollowed(result: Pick<Result, 'lineage'>, names: Pick<Names, 'link'>): { routeId: string; words: string; aiRead?: { patternId: string; role: string } }[] {
  const out = new Map<string, string>();
  // ENG-788, ENG-790: a link used on what Silo read without a person (its AI, its records), which a person may say is wrong from here.
  const aiRead = new Map<string, { patternId: string; role: string }>();
  for (const l of result.lineage) {
    for (const hop of l.route) {
      if (out.has(hop.routeId)) continue;
      const name = names.link?.(hop.linkTypeId) ?? 'A link';
      const how = hop.validation !== undefined ? `found from the values and checked against the data on ${formatDateTime(hop.validation.at)}`
        : hop.confirmed === true ? 'found from the values and confirmed by a person' : 'declared by the system or a person';
      // Stage 6 (ENG-642): what it means, and the time it was followed at (unknown history said, never guessed).
      const meaning = hop.meaning === undefined ? '' : hop.meaning.words !== null ? `. In a person's words, ${hop.meaning.words}`
        : hop.meaning.authority === 'names' ? `. It is the ${hop.meaning.role}, as the field's name says; if that is wrong, say so and answers stop using it`
          // ENG-788: never fixed fact: whoever may confirm the model can say it is wrong, and answers stop using it.
          : hop.meaning.authority === 'ai' ? `. Silo's AI read it as the ${hop.meaning.role}; if that is wrong, say so and answers stop using it`
            // ENG-790: settled by how its records behave, put right the same way.
            : hop.meaning.authority === 'behaviour' ? `. Its records show it names the ${hop.meaning.role}; if that is wrong, say so and answers stop using it`
              // ENG-800: learned from a person's answer about fields of the same name.
              : hop.meaning.authority === 'learned' ? `. Learned from a person's answer about fields of this name: the ${hop.meaning.role}; if that is wrong here, say so and answers stop using it` : '';
      // ENG-796: a name is a reading too: put right from here as the others are.
      if (hop.meaning !== undefined && ['ai', 'behaviour', 'names', 'learned'].includes(hop.meaning.authority) && hop.patternId !== undefined) aiRead.set(hop.routeId, { patternId: hop.patternId, role: hop.meaning.role });
      const at = hop.asOf === undefined ? '' : `. Followed at each record's ${hop.asOf.field}, to the record in effect then`
        + (hop.asOf.unknown === 0 ? '' : `; for ${hop.asOf.unknown} ${hop.asOf.unknown === 1 ? 'record' : 'records'} none was in effect then, so that is unknown and nothing is shown`);
      const now = hop.changedSince === undefined || hop.changedSince.changed === 0 ? ''
        : `. ${hop.changedSince.changed} of the ${hop.changedSince.of} records reached changed after the record naming them (by ${hop.changedSince.field}), and their system keeps no history: they are shown as they are now`;
      out.set(hop.routeId, `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${how}${meaning}${at}${now}`);
    }
  }
  return [...out].map(([routeId, words]) => ({ routeId, words, ...(aiRead.has(routeId) ? { aiRead: aiRead.get(routeId)! } : {}) }));
}

/** The validations an answer's links stood on, once each (pure). */
export function evidenceIdsOf(result: Pick<Result, 'lineage'>): string[] {
  return [...new Set(result.lineage.flatMap((l) => l.route.flatMap((hop) => (hop.validation === undefined ? [] : [hop.validation.id]))))];
}

/** One piece of evidence in a sentence (pure). */
export function proofWords(item: { holder: { object: string; field: string }; target: { object: string; field: string }; statement: string; method: string; createdAt: string; scope: Record<string, unknown> }): string {
  const read = item.scope['method'] === 'population' ? 'every distinct value read' : item.scope['method'] === 'ends' ? 'both ends of the values read' : null;
  return `${item.holder.object}.${item.holder.field} → ${item.target.object}.${item.target.field}: ${item.statement}. Test ${item.method}`
    + `${read === null ? '' : `, ${read}`}, on ${formatDateTime(item.createdAt)}.`;
}
