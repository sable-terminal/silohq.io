'use client';

// Connections by name, where the reader may list them: so a page names "Sales CRM", never a
// connection's id. A reader who may not list connections is told "a connected system".

import { useMemo } from 'react';
import { useBlocked, useQuery } from '../data/query.data.ts';

export function useConnectionNames(): (connectionId: string) => string {
  const blocked = useBlocked('listConnections');
  const list = useQuery('listConnections', blocked === undefined ? { query: { limit: 500 } } : null, { staleMs: 5 * 60_000 });
  return useMemo(() => {
    const names = new Map((list.data?.connections ?? []).map((c) => [c.id, c.name]));
    return (connectionId: string) => names.get(connectionId) ?? 'a connected system';
  }, [list.data]);
}
