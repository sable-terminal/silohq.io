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
  switch (pattern.state) {
    case 'confirmed': return { label: 'Confirmed by a person', tone: 'ok', detail: pattern.confirmedAt ? `Confirmed on ${formatDate(pattern.confirmedAt)}.` : 'Confirmed by a person.' };
    case 'validated': return { label: 'Checked against the data', tone: 'ok', detail: pattern.validatedAt ? `Checked on ${formatDate(pattern.validatedAt)}.` : 'Checked against the data.' };
    case 'rejected': return { label: 'Did not hold', tone: 'danger', detail: 'Answers do not use it.' };
    default: return { label: 'Not yet checked', tone: 'warn', detail: 'Silo checks it against the data before any answer uses it.' };
  }
}

export const KIND_WORDS: Record<string, string> = { discovery: 'Found', validation: 'Checked', person: 'Decided' };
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
