'use client';

// The staff console's reads and writes (ENG-745), shaped as the web client's so its components show them: a read is a
// QueryResult (loading, its data, its failure, read again), a write runs once per click with its own pending and failure.
// The member of staff signed in, and what they may do, comes from the portal's session read, shared by the shell; a
// control whose route needs a capability they lack is disabled, saying which.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { QueryResult } from '../../../src/data/query.data.ts';
import { staffCall } from './client.ts';
import { STAFF_ROUTE_NEEDS, type StaffIn, type StaffOut, type StaffRouteName } from './routes.ts';

type Given<N extends StaffRouteName> = Parameters<typeof staffCall<N>>[1];

/** Every read listens here, so a write can ask the pages to read again. */
const readers = new Set<() => void>();
export const readAgain = (): void => readers.forEach((r) => r());

/** A read. Pass null to wait for an input not known yet. */
export function useStaffQuery<N extends StaffRouteName>(name: N, given: Given<N> | null): QueryResult<StaffOut<N>> {
  const key = given === null ? null : JSON.stringify(given);
  const [state, setState] = useState<{ status: QueryResult<unknown>['status']; data: StaffOut<N> | undefined; error: unknown; fetching: boolean; updatedAt: number }>(
    { status: key === null ? 'idle' : 'loading', data: undefined, error: undefined, fetching: false, updatedAt: 0 });
  const [round, setRound] = useState(0);
  const refetch = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    readers.add(refetch);
    return () => { readers.delete(refetch); };
  }, [refetch]);
  useEffect(() => {
    if (key === null) return undefined;
    const abort = new AbortController();
    setState((s) => ({ ...s, status: s.data === undefined ? 'loading' : s.status, fetching: true }));
    staffCall(name, JSON.parse(key) as Given<N>, abort.signal).then(
      (data) => setState({ status: 'success', data, error: undefined, fetching: false, updatedAt: Date.now() }),
      (error: unknown) => { if (!abort.signal.aborted) setState((s) => ({ ...s, status: 'error', error, fetching: false })); },
    );
    return () => abort.abort();
  }, [name, key, round]);
  return { ...state, previous: false, refetch };
}

export interface StaffMutation<N extends StaffRouteName> {
  run(given: Given<N>): Promise<{ ok: true; data: StaffOut<N> } | { ok: false; error: unknown }>;
  pending: boolean;
  error: unknown;
  /** Why the signed-in member of staff may not, or undefined. */
  blocked: string | undefined;
  reset(): void;
}

/** A write: one at a time; the pages read again once it is done. */
export function useStaffMutation<N extends StaffRouteName>(name: N): StaffMutation<N> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const running = useRef(false);
  const blocked = useBlocked(name);
  const run = useCallback(async (given: Given<N>) => {
    if (running.current) return { ok: false as const, error: new Error('already running') };
    running.current = true;
    setPending(true);
    setError(undefined);
    try {
      const data = await staffCall(name, given);
      readAgain();
      return { ok: true as const, data };
    } catch (e) {
      setError(e);
      return { ok: false as const, error: e };
    } finally {
      running.current = false;
      setPending(false);
    }
  }, [name]);
  return { run, pending, error, blocked, reset: () => setError(undefined) };
}

export type StaffSelf = StaffOut<'readStaffSelf'>;

export const StaffSelfContext = createContext<StaffSelf | undefined>(undefined);

export const useStaffSelf = (): StaffSelf | undefined => useContext(StaffSelfContext);

/** Why the member of staff signed in may not call the route: the capabilities it needs, any one of them. */
export function useBlocked(name: StaffRouteName): string | undefined {
  const self = useStaffSelf();
  const needs = STAFF_ROUTE_NEEDS[name];
  if (needs === undefined || self === undefined) return undefined;
  if (needs.some((c) => (self.capabilities as readonly string[]).includes(c))) return undefined;
  return `Needs the staff capability ${needs.join(' or ')}, given through your staff identity provider's groups.`;
}

export type { StaffIn, StaffOut };
