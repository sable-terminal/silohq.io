// The links an answer followed, and how Silo knows each (C.H.A.O.S, D441), for "Where it came from" (pure).

import { formatDateTime } from '../utils/format.util.ts';
import type { Names } from './prose.result.ts';
import type { Result } from './structure.result.ts';

/**
 * C.H.A.O.S (D441, CH-60, CH-110): each link the answer followed, once, and how Silo knows it: declared by the system or
 * a person, checked against the data (and when), or confirmed by a person. A link found from the values is never used
 * before one of those, so nothing here is a guess (pure).
 */
export function linksFollowed(result: Pick<Result, 'lineage'>, names: Pick<Names, 'link'>): { routeId: string; words: string }[] {
  const out = new Map<string, string>();
  for (const l of result.lineage) {
    for (const hop of l.route) {
      if (out.has(hop.routeId)) continue;
      const name = names.link?.(hop.linkTypeId) ?? 'A link';
      const how = hop.validation !== undefined ? `found from the values and checked against the data on ${formatDateTime(hop.validation.at)}`
        : hop.confirmed === true ? 'found from the values and confirmed by a person' : 'declared by the system or a person';
      out.set(hop.routeId, `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${how}`);
    }
  }
  return [...out].map(([routeId, words]) => ({ routeId, words }));
}

