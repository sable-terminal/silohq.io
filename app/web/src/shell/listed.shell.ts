'use client';

// Whether a place or an area is listed for this person: one that names a permission (the Developer area, D-45 a) only
// for a holder of it, once their permissions are known; every other always.

import { useMemo } from 'react';
import { useQuery } from '../data/query.data.ts';

export function useListedPlace(): (item: { permission?: string }) => boolean {
  const held = useQuery('readMyPermissions', {}, { staleMs: 5 * 60_000 });
  return useMemo(() => {
    const index = new Map((held.data?.permissions ?? []).map((p) => [p.id, p.held]));
    return (item: { permission?: string }) => item.permission === undefined || index.get(item.permission) === true;
  }, [held.data]);
}
