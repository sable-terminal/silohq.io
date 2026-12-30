'use client';

// ENG-816: the titles of many objects at once, one read per type (nameOntologyObjects: an explicit set of their ids, read
// as the person), so a long list is named as a short one is. A scenario that reached 273 objects listed "Asset 0b66b8ad"
// and "Work order 00edb33a", as each title was read with a request of its own and lists past 60 were left unread. Where
// one title is held by different objects in the list (three presses called "press 1"), each is told apart by its record's
// own reference. What the reader may not see is not named.

import { useEffect, useMemo, useState } from 'react';
import type { Output } from '../api/client.api.ts';
import { useData } from '../data/query.data.ts';
import { titleOf, useVocabulary } from './vocabulary.hook.ts';

type Answer = Extract<Output<'nameOntologyObjects'>, { outcome: 'answer' }>;
type ResultObject = Answer['result']['page']['objects'][number];

/** The most ids named by one read. */
const IDS_PER_READ = 1_000;
/** The most pages of one read followed. */
const PAGES_AT_MOST = 20;

export interface Named { title: string; reference: string | undefined }

function nameOf(o: ResultObject, apiName: string): string | undefined {
  if (o.masked.includes(apiName) || o.redacted.includes(apiName)) return undefined;
  if (o.disputed.includes(apiName)) {
    const held = [...new Set((o.held?.[apiName] ?? []).map((h) => h.value).filter((v): v is string => typeof v === 'string' && v.trim() !== ''))];
    return held.length === 0 ? undefined : held.join(' / ');
  }
  const value = o.values[apiName];
  return value === null || value === undefined || String(value).trim() === '' ? undefined : String(value);
}

/**
 * The titles of these objects by id, read once per type as the person; undefined while reading. A title shared by two
 * of them carries each one's record reference after it ("press 1 (AST-0012)").
 */
export function useObjectTitles(objects: readonly { objectTypeId: string | null; objectId: string | null }[]): ReadonlyMap<string, string> | undefined {
  const { api } = useData();
  const { data: vocabulary } = useVocabulary();
  const byType = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const o of objects) {
      if (o.objectTypeId === null || o.objectId === null) continue;
      const ids = out.get(o.objectTypeId) ?? [];
      if (!ids.includes(o.objectId)) ids.push(o.objectId);
      out.set(o.objectTypeId, ids);
    }
    return out;
  }, [objects]);
  const key = JSON.stringify([...byType.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([t, ids]) => [t, [...ids].sort()]));
  const [named, setNamed] = useState<Map<string, Named> | undefined>(undefined);
  useEffect(() => {
    if (vocabulary === undefined) return;
    let live = true;
    setNamed(undefined);
    void (async () => {
      const found = new Map<string, Named>();
      for (const [typeId, ids] of byType) {
        const type = vocabulary.objectTypes.find((t) => t.id === typeId);
        const title = type === undefined ? undefined : titleOf(type);
        if (title === undefined) continue;
        for (let i = 0; i < ids.length; i += IDS_PER_READ) {
          try {
            const out = await api.call('nameOntologyObjects', { body: { objectTypeId: typeId, ids: ids.slice(i, i + IDS_PER_READ), select: [title.identityId] } });
            if (!live) return;
            if (out.outcome !== 'answer') continue;
            const read = [...out.result.page.objects];
            for (let page = 1; page < Math.min(out.result.page.count, PAGES_AT_MOST); page += 1) {
              const next = await api.call('readResultPage', { params: { queryId: out.result.queryId, page } });
              if (!live) return;
              read.push(...next.objects);
            }
            for (const o of read) {
              const name = nameOf(o, title.apiName);
              if (name !== undefined) found.set(o.id, { title: name, reference: o.records?.[0]?.reference });
            }
          } catch {
            // A type that cannot be read just now stays unnamed; the rest of the list is named.
          }
        }
      }
      if (live) setNamed(found);
    })();
    return () => {
      live = false;
    };
    // The key carries every id asked for.
  }, [key, api, vocabulary]);
  return useMemo(() => (named === undefined ? undefined : tellApart(named)), [named]);
}

/** A title held by different objects, each told apart by its record's reference; one held once stands as it is. */
export function tellApart(named: ReadonlyMap<string, Named>): Map<string, string> {
  const holders = new Map<string, number>();
  for (const n of named.values()) holders.set(n.title, (holders.get(n.title) ?? 0) + 1);
  return new Map([...named].map(([id, n]) => [id, (holders.get(n.title) ?? 0) > 1 && n.reference !== undefined && n.reference !== n.title
    ? `${n.title} (${n.reference})` : n.title]));
}
