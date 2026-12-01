'use client';

// What Ask cannot answer about yet, and how to change that (D374): Ask answers over object
// types, so a system that is connected but read by no type, or still being connected, is out of
// its reach. Each is named with the one thing to do: turn it into object types, or finish
// connecting it. With no type at all, it says so, and where to start.

import Link from 'next/link';
import { Banner } from '../../components/banner.component.tsx';
import { usePermit, useQuery } from '../../data/query.data.ts';
import { useUnseenTypes, useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import styles from './ask.view.module.css';

const SETTING_UP = new Set(['draft', 'probing', 'verified']);

export function AskReadiness() {
  const { data: vocabulary } = useVocabulary();
  const unseen = useUnseenTypes();
  const permit = usePermit('listConnections');
  const connections = useQuery('listConnections', permit.allowed === true ? { query: { limit: 500 } } : null);
  if (vocabulary === undefined) return null;
  const all = connections.data?.connections ?? [];
  if (vocabulary.objectTypes.length === 0 && unseen) {
    return (
      <Banner tone="info" title="Nothing you may ask about yet">
        Your organisation has object types, but each is read from connected systems, and you have access to none of them yet. Ask the owner of a connection to give you access on its Access tab (<Link href="/connect/connections/">Connections</Link>).
      </Banner>
    );
  }
  if (vocabulary.objectTypes.length === 0) {
    return (
      <Banner tone="info" title="Nothing to ask about yet">
        Ask answers about object types (customers, orders, messages), and there are none yet. <Link href="/connect/connections/?new=1">Connect a system</Link>
        {all.some((c) => c.status === 'active') ? <>, or <Link href="/ontology/derive/">turn a connected one into object types</Link></> : ', then turn it into object types'}.
      </Banner>
    );
  }
  const read = new Set(vocabulary.objectTypes.flatMap((t) => t.connections));
  const unread = all.filter((c) => c.status === 'active' && !read.has(c.id));
  const settingUp = all.filter((c) => SETTING_UP.has(c.status));
  if (unread.length === 0 && settingUp.length === 0) return null;
  return (
    <Banner tone="info" title="What Ask cannot answer about yet">
      <ul className={styles.readiness}>
        {unread.map((c) => (
          <li key={c.id}>{c.name} is connected, but nothing reads it yet. <Link href={`/ontology/derive/?connection=${c.id}`}>Turn it into object types</Link> and Ask can answer about it.</li>
        ))}
        {settingUp.map((c) => (
          <li key={c.id}>{c.name} is still being connected. <Link href={connectionHref(c.id)}>Finish connecting it</Link>.</li>
        ))}
      </ul>
    </Banner>
  );
}
