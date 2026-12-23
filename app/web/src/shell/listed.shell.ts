'use client';

// Whether a place is listed for this person: a place that names a permission (Developer, ENG-722) only for a holder of
// it, once their permissions are known; every other place always.

import { useMemo } from 'react';
import { useQuery } from '../data/query.data.ts';
import type { Place } from '../navigation/types.navigation.ts';

export function useListedPlace(): (place: Place) => boolean {
  const held = useQuery('readMyPermissions', {}, { staleMs: 5 * 60_000 });
  return useMemo(() => {
    const index = new Map((held.data?.permissions ?? []).map((p) => [p.id, p.held]));
    return (place: Place) => place.permission === undefined || index.get(place.permission) === true;
  }, [held.data]);
}
