// D401: amounts as the result says they are held, in their currency ("£3,787.45", never "3,787.45"), each measure's
// from its group and each column's from the result's columns; a measure over amounts in several currencies was not added,
// and says so rather than showing a total of pounds and euros.

import { formatAmount, formatNumber } from '../utils/format.util.ts';
import type { Result } from './structure.result.ts';

export type Group = Result['page']['groups'][number];

const list = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** The currency of a measure in a group, where it is money in one. */
export function measureCode(group: Group | undefined, as: string): string | undefined {
  return group?.currencies?.[as]?.code ?? undefined;
}

/** The currencies a measure was not added across, where it is money in several. */
export function measureMixed(group: Group | undefined, as: string): string[] {
  return group?.currencies?.[as]?.mixed ?? [];
}

/** A measure in a group as people read it: "£3,787.45", "1,204", or "not added: amounts in EUR and GBP". */
export function measureText(group: Group | undefined, as: string, digits = 2): string {
  const mixed = measureMixed(group, as);
  if (mixed.length > 1) return `not added: amounts in ${list(mixed)}`;
  return formatAmount(group?.measures[as] ?? null, measureCode(group, as), digits);
}

/** A number of a measure (a part, a total of parts) in the currency every group's is in; plain where they differ. */
export function measureAmount(groups: Group[], as: string, value: number | null | undefined, digits = 2): string {
  const codes = new Set(groups.map((g) => measureCode(g, as) ?? ''));
  return codes.size === 1 && !codes.has('') ? formatAmount(value, [...codes][0]!, digits) : formatNumber(value, digits);
}

/** Whether a measure's groups can be added together: never across currencies. */
export function addable(groups: Group[], as: string): boolean {
  if (groups.some((g) => measureMixed(g, as).length > 1)) return false;
  return new Set(groups.map((g) => measureCode(g, as) ?? '')).size <= 1;
}
