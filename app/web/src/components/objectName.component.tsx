'use client';

// An object named by its title, read as the person reading (the object page's own read), linked to its page. Where the
// title cannot be shown (still reading, not theirs to see, or naming switched off for a long list), its type and the
// start of its id stand in. Walkthrough, 6 Dec 2026: a scenario's results listed "Part 07a80309" for every object.

import Link from 'next/link';
import { useQuery } from '../data/query.data.ts';
import { objectHref } from '../navigation/links.navigation.ts';

/** At most this many objects in one list are each read for their title; a longer list shows ids. */
export const NAMED_AT_MOST = 60;

export function ObjectName({ objectTypeId, objectId, typeName, named = true }: {
  objectTypeId: string; objectId: string; typeName: string; named?: boolean;
}) {
  const read = useQuery('readObjectView', named ? { body: { objectTypeId, object: { objectId } } } : null, { staleMs: 5 * 60_000 });
  const view = read.data?.outcome === 'object' ? read.data.view : undefined;
  const title = view === undefined || view.title === null || view.title === '' ? undefined : String(view.title);
  return (
    <Link href={objectHref({ objectTypeId, objectId }) as never} title={title === undefined ? undefined : `${typeName} ${title}`}>
      {title ?? `${typeName} ${objectId.slice(0, 8)}`}
    </Link>
  );
}
