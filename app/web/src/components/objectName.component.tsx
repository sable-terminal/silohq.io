'use client';

// An object named by its title, read as the person reading (the object page's own read), linked to its page. Where the
// title cannot be shown (still reading, not theirs to see, or a list's titles read together not found), its type and the
// start of its id stand in. Walkthrough, 6 Dec 2026: a scenario's results listed "Part 07a80309" for every object.

import Link from 'next/link';
import { useQuery } from '../data/query.data.ts';
import { objectHref } from '../navigation/links.navigation.ts';

/**
 * known: the title already read with others of its list (ENG-816, useObjectTitles), so it is not read again; named false:
 * not read on its own (a long list whose titles are read together, or not at all).
 */
export function ObjectName({ objectTypeId, objectId, typeName, named = true, known }: {
  objectTypeId: string; objectId: string; typeName: string; named?: boolean; known?: string | undefined;
}) {
  const read = useQuery('readObjectView', named && known === undefined ? { body: { objectTypeId, object: { objectId } } } : null, { staleMs: 5 * 60_000 });
  const view = read.data?.outcome === 'object' ? read.data.view : undefined;
  const title = known ?? (view === undefined || view.title === null || view.title === '' ? undefined : String(view.title));
  return (
    <Link href={objectHref({ objectTypeId, objectId }) as never} title={title === undefined ? undefined : `${typeName} ${title}`}>
      {title ?? `${typeName} ${objectId.slice(0, 8)}`}
    </Link>
  );
}
