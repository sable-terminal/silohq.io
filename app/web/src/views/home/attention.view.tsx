'use client';

// What else may need the person on Home (D302), after the briefing's own sections: unread
// notifications, connections that are halted or not yet live, open support tickets, and
// invitations not yet accepted. Each comes from a read Silo already makes, shares its cache with
// the rest of Home, and is shown only where the person may make that read. Each is Home's card:
// up to five items, one line when there are none, or that its source could not be read.

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { usePermit, useQuery, type QueryResult } from '../../data/query.data.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { describe } from '../../shell/notifications.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { Card } from './card.view.tsx';
import styles from './briefing.view.module.css';

const SHOWN = 5;

/** The count beside a card's title: how many, with + when there are more than shown. */
function countOf(items: readonly unknown[] | undefined, more = false, tone: 'info' | 'warn' = 'info'): ReactNode {
  if (items === undefined || items.length === 0) return undefined;
  return <Badge tone={tone}>{Math.min(items.length, SHOWN)}{more || items.length > SHOWN ? '+' : ''}</Badge>;
}

/** A card's body: its items, a line when there are none, or that the read failed. */
function Body<T>({ read, items, empty, children }: {
  read: QueryResult<unknown>;
  items: readonly T[] | undefined;
  empty: string;
  children: (item: T) => ReactNode;
}) {
  if (items === undefined) {
    return read.status === 'error' ? <p className={styles.problem}>could not be read</p> : <p className={styles.empty}>Loading…</p>;
  }
  if (items.length === 0) return <p className={styles.empty} title={empty}>{empty}</p>;
  return <ul className={styles.items}>{items.slice(0, SHOWN).map(children)}</ul>;
}

export function NotificationsCard() {
  const read = useQuery('listNotifications', { query: { unread: 'true', limit: SHOWN } }, { refreshMs: 120_000, staleMs: 60_000 });
  const items = read.data?.notifications;
  return (
    <Card id="home-notifications" title="Unread notifications" icon="bell" count={countOf(items, read.data?.nextCursor !== null)}
      all={{ href: '/notifications/', label: 'All notifications' }}>
      <Body read={read} items={items} empty="you are up to date">
        {(n) => {
          const { text, href } = describe(n);
          return (
            <li key={n.id} className={styles.item}>
              <Link href={href as never} className={styles.link}>{text}</Link>
              <span className={styles.meta}><Time value={n.createdAt} /></span>
            </li>
          );
        }}
      </Body>
    </Card>
  );
}

type Connection = Output<'listConnections'>['connections'][number];

const SETTING_UP: Partial<Record<Connection['status'], string>> = {
  draft: 'not yet tested', probing: 'being tested', verified: 'tested, not yet live',
};

export function ConnectionsCard() {
  const allowed = usePermit('listConnections').allowed;
  const read = useQuery('listConnections', allowed === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  if (allowed !== true) return null;
  const all = read.data?.connections.filter((c) => c.status !== 'revoked');
  const items = all?.filter((c) => c.status !== 'active').sort((a, b) => Number(b.status === 'halted') - Number(a.status === 'halted'));
  const halted = items?.filter((c) => c.status === 'halted') ?? [];
  return (
    <Card id="home-connections" title="Connections that need attention" icon="plug" count={countOf(items, false, halted.length > 0 ? 'warn' : 'info')}
      all={{ href: '/connect/connections/', label: 'All connections' }}>
      <Body read={read} items={items} empty={all !== undefined && all.length === 0 ? 'no connections yet' : 'every connection is live'}>
        {(c) => (
          <li key={c.id} className={styles.item}>
            <Link href={connectionHref(c.id) as never} className={styles.link}>{c.name}</Link>
            <span className={c.status === 'halted' ? styles.warn : styles.meta}>
              {c.status === 'halted' ? `halted${c.haltedReason === null ? '' : `: ${c.haltedReason}`}` : SETTING_UP[c.status] ?? c.status}
            </span>
          </li>
        )}
      </Body>
    </Card>
  );
}

const TICKET_STATUS: Record<string, string> = {
  waiting_on_silo: 'waiting on Silo', waiting_on_customer: 'waiting on you', resolved: 'resolved', closed: 'closed',
};

export function TicketsCard() {
  const read = useQuery('listSupportTickets', { query: { state: 'open', limit: SHOWN } }, { refreshMs: 120_000, staleMs: 60_000 });
  const items = read.data?.tickets;
  return (
    <Card id="home-tickets" title="Open support tickets" icon="ticket"
      count={countOf(items, read.data?.nextCursor !== null, (read.data?.waitingOnYou ?? 0) > 0 ? 'warn' : 'info')}
      all={{ href: '/support/', label: 'All tickets' }}>
      <Body read={read} items={items} empty="no open tickets">
        {(t) => (
          <li key={t.id} className={styles.item}>
            <Link href={hrefWith('/support/', { ticket: t.id }) as never} className={styles.link}>{t.subject}</Link>
            <span className={t.status === 'waiting_on_customer' ? styles.warn : styles.meta}>
              <span className={styles.mono}>{t.reference}</span> · {TICKET_STATUS[t.status]} · <Time value={t.lastMessageAt} />
            </span>
          </li>
        )}
      </Body>
    </Card>
  );
}

export function InvitationsCard() {
  const allowed = usePermit('listMembers').allowed;
  const read = useQuery('listMembers', allowed === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  if (allowed !== true) return null;
  const items = read.data?.members.filter((m) => m.status === 'invited');
  return (
    <Card id="home-invitations" title="Invitations not yet accepted" icon="people" count={countOf(items)}
      all={{ href: '/settings/people/', label: 'Members and invitations' }}>
      <Body read={read} items={items} empty="no invitations waiting">
        {(m) => (
          <li key={m.membershipId} className={styles.item}>
            <Link href="/settings/people/" className={styles.link}>{m.displayName || m.email}</Link>
            <span className={styles.meta}>{m.displayName ? m.email : 'invited'}</span>
          </li>
        )}
      </Body>
    </Card>
  );
}
