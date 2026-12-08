'use client';

// Their own model, stage 4 (docs/siloPersonalModel.doc.md): what Silo learns from how the person works, and the order it
// gives things for them. A use is counted by reference only (a type, a property, a set, a metric or a page; never a value,
// never a filter's value) and sent a few at a time; nothing is sent once the server says learning is off. What is
// learned changes only what comes first: every list stays whole, and each thing put first says why.

import { useEffect, useMemo } from 'react';
import type { Input, Output } from '../api/client.api.ts';
import { useData, useQuery, type DataLayer } from '../data/query.data.ts';

export type Learning = Output<'readMyLearning'>;
export type LearnedUse = Learning['uses'][number];
export type Use = Input<'recordMyUses'>['body']['uses'][number];

/** How long uses wait to be sent together, and how long the same use is counted once (a page drawn twice is one visit). */
const SEND_AFTER_MS = 1_500;
const ONCE_WITHIN_MS = 10_000;
const BATCH = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE = /^\/[a-z0-9/_-]{0,199}$/;

const waiting: Use[] = [];
const lastCounted = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
let off = false;

function send(layer: DataLayer): void {
  timer = undefined;
  const uses = waiting.splice(0, BATCH);
  if (uses.length === 0) return;
  // A use is never worth an error on the screen: one not counted is simply not learned from.
  void layer.api.call('recordMyUses', { body: { uses } }).then((r) => {
    if (!r.learning) off = true;
  }, () => undefined);
  if (waiting.length > 0) timer = setTimeout(() => send(layer), SEND_AFTER_MS);
}

/** Counts a use: once within a short while, and not at all while learning is off. */
export function countUse(layer: DataLayer, use: Use): void {
  if (off || typeof window === 'undefined') return;
  // Only what the server takes: one ill-formed use would cost the rest of its batch.
  if (!(use.elementKind === 'page' ? PAGE : UUID).test(use.elementId) || (use.objectTypeId !== undefined && !UUID.test(use.objectTypeId))) return;
  const key = `${use.elementKind}|${use.elementId}|${use.how}`;
  const now = Date.now();
  if ((lastCounted.get(key) ?? 0) > now - ONCE_WITHIN_MS) return;
  lastCounted.set(key, now);
  waiting.push(use);
  timer ??= setTimeout(() => send(layer), SEND_AFTER_MS);
}

/** Learning was switched on again: uses are counted from now. */
export function learningSwitched(on: boolean): void {
  off = !on;
}

/** A function counting uses through this page's data layer. */
export function useCountUse(): (use: Use) => void {
  const layer = useData();
  return useMemo(() => (use: Use) => countUse(layer, use), [layer]);
}

/** Counts a use when it is first drawn, and again whenever what it names changes. */
export function useCounted(use: Use | undefined): void {
  const count = useCountUse();
  const key = use === undefined ? '' : `${use.elementKind}|${use.elementId}|${use.objectTypeId ?? ''}|${use.how}`;
  useEffect(() => {
    if (use !== undefined) count(use);
  }, [key]);
}

/** What has been learned of the signed-in person; settled once read or refused (where it cannot be read, nothing moves). */
export function useLearning(): { learning: Learning | undefined; settled: boolean } {
  const read = useQuery('readMyLearning', {}, { staleMs: 5 * 60_000 });
  useEffect(() => {
    if (read.data !== undefined) learningSwitched(read.data.on);
  }, [read.data?.on]);
  return { learning: read.data, settled: read.data !== undefined || read.status === 'error' };
}

/** What is learned enough to come first, of one kind (and of one type, for properties), most used first. */
export function learnedOf(learning: Learning | undefined, kind: LearnedUse['elementKind'], objectTypeId?: string): LearnedUse[] {
  if (learning === undefined || !learning.on) return [];
  return learning.uses.filter((u) => u.learned && u.elementKind === kind && (objectTypeId === undefined || u.objectTypeId === objectTypeId));
}

/** The items with those used most first, by score; the rest keep the order they came in. */
export function firstByUse<T>(items: readonly T[], idOf: (item: T) => string, learned: readonly LearnedUse[]): T[] {
  const rank = new Map(learned.map((u, i) => [u.elementId, i]));
  const first = items.filter((item) => rank.has(idOf(item))).sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!);
  return [...first, ...items.filter((item) => !rank.has(idOf(item)))];
}

/** The items whose group (a finding's type) is used most first, by score; within a group and after, the order they came in. */
export function firstByGroup<T>(items: readonly T[], groupOf: (item: T) => string | null | undefined, learned: readonly LearnedUse[]): T[] {
  const rank = new Map(learned.map((u, i) => [u.elementId, i]));
  const at = (item: T) => rank.get(groupOf(item) ?? '') ?? learned.length;
  return items.map((item, i) => ({ item, i })).sort((a, b) => at(a.item) - at(b.item) || a.i - b.i).map((x) => x.item);
}

const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** Why a thing comes first for them, in a sentence: the way they used it most in the last 30 days. */
export function whyFirst(use: LearnedUse, name: string): string {
  const r = use.recent;
  const days = 'in the last 30 days';
  if (use.elementKind === 'property') {
    const [how, n] = r.sorted >= r.filtered && r.sorted >= r.shown ? ['sort by', r.sorted] : r.filtered >= r.shown ? ['filter by', r.filtered] : ['show', r.shown];
    return n > 0 ? `You ${how} ${name} often (${times(n)} ${days})` : `You often use ${name}`;
  }
  if (r.asked > r.opened) return `You ask about ${name} often (${times(r.asked)} ${days})`;
  return r.opened > 0 ? `You open ${name} often (${times(r.opened)} ${days})` : `You often use ${name}`;
}

/** The same, short enough for a card's second line: "Opened 16 times in 30 days". */
export function whyShort(use: LearnedUse): string {
  const r = use.recent;
  if (r.asked > r.opened) return `Asked about ${times(r.asked)} in 30 days`;
  return r.opened > 0 ? `Opened ${times(r.opened)} in 30 days` : 'Used often';
}
