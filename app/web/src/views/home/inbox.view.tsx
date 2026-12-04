'use client';

// What needs your attention, as an inbox (D333; Tommy chose "Inbox feed"): one list of everything
// waiting on the person, newest first, each a line saying what it is, where, how long ago, and a
// button to act on it. Filter chips along the top count each kind there is; a calm line when
// there is nothing, naming what was looked at. The list scrolls inside its panel, never the page.
//
// What it gathers, each from a read Silo already makes and only where the person may make it:
// approvals waiting, Crons that fired, findings on what they follow (the briefing, since their
// last visit), the organisation's metrics off their target (D423, checked with the scan), unread
// notifications (less those that repeat an approval or a finding listed already), open support
// tickets, connections halted or not yet live. A source that could not be
// read is named at the foot; the rest still show. (Invitations not yet accepted are not here: no
// read gives them to the web yet.)

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { usePermit, useQuery } from '../../data/query.data.ts';
import { approvalHref, connectionHref, cronHref, findingHref } from '../../navigation/links.navigation.ts';
import { scanSentence, scanStake } from './scan.view.ts';
import { metricValue, targetWords } from '../ontology/metricWords.view.ts';
import { describe } from '../../shell/notifications.shell.tsx';
import { formatTime } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './inbox.view.module.css';

type Briefing = Output<'readBriefing'>;
type Kind = 'approval' | 'cron' | 'finding' | 'metric' | 'notification' | 'ticket' | 'connection';

interface Entry {
  key: string;
  kind: Kind;
  /** When it happened, for the order and the age. */
  at: string | null;
  text: string;
  meta: string;
  href: string;
  action: string;
  /** It waits on the person, or something is wrong. */
  urgent: boolean;
}

const KIND: Record<Kind, { tag: string; plural: string }> = {
  approval: { tag: 'Approval', plural: 'Approvals' },
  cron: { tag: 'Cron', plural: 'Crons' },
  finding: { tag: 'Finding', plural: 'Findings' },
  metric: { tag: 'Metric', plural: 'Metrics' },
  notification: { tag: 'Notice', plural: 'Notifications' },
  ticket: { tag: 'Ticket', plural: 'Tickets' },
  connection: { tag: 'Connection', plural: 'Connections' },
};
const ORDER: readonly Kind[] = ['approval', 'cron', 'finding', 'metric', 'notification', 'ticket', 'connection'];

const RISK: Record<string, string> = { data: 'Data change', bulk: 'Bulk change', external: 'Change to an outside system', physical: 'Physical action' };
const SUBJECT: Record<string, string> = {
  mutation: 'Action', purge: 'Wipe of stored data', discovery_scan: 'Discovery scan', declassification: 'Declassification', receipt_purge: 'Wipe of receipts',
};
const OUTCOME: Record<string, string> = { met: 'condition met', not_met: 'condition not met', indeterminate: 'condition undecided' };
const ACTED: Record<string, string> = {
  proposed: 'proposed an Action', executed: 'ran an Action', delivered: 'delivered a report', succeeded: 'notified', failed: 'an action failed', skipped: 'skipped',
};
const TICKET: Record<string, string> = { waiting_on_silo: 'waiting on Silo', waiting_on_customer: 'waiting on you', resolved: 'resolved', closed: 'closed' };
const SETTING_UP: Record<string, string> = { draft: 'not yet tested', probing: 'being tested', verified: 'tested, not yet live' };
/** Notifications another line already says. */
const REPEATS = new Set(['approval_waiting', 'finding_new']);

function fromBriefing(b: Briefing): { entries: Entry[]; unread: string[] } {
  const entries: Entry[] = [];
  const unread: string[] = [];
  if (b.approvals.status === 'ok') {
    for (const a of b.approvals.items) {
      entries.push({
        key: `a${a.chainId}`, kind: 'approval', at: a.createdAt, href: approvalHref(a.chainId), action: 'Review', urgent: true,
        text: a.riskClass === null ? SUBJECT[a.subjectKind] ?? 'Approval' : RISK[a.riskClass] ?? 'Approval',
        meta: `${a.approvalsReceived} of ${a.approvalsRequired} approvals · expires ${formatTime(a.expiresAt)}`,
      });
    }
  } else unread.push('approvals');
  if (b.crons.status === 'ok') {
    for (const c of b.crons.items) {
      entries.push({
        key: `c${c.runId}`, kind: 'cron', at: c.startedAt, href: cronHref(c.cronId), action: 'Open', urgent: c.status === 'failed',
        text: c.cronName,
        meta: [c.conditionOutcome === null ? undefined : OUTCOME[c.conditionOutcome], ...c.actions.map((x) => ACTED[x.outcome]),
          c.status === 'failed' ? 'the run failed' : undefined, c.owned ? undefined : 'followed'].filter(Boolean).join(' · '),
      });
    }
  } else unread.push('Crons');
  if (b.findings.status === 'ok') {
    for (const f of b.findings.items) {
      entries.push({
        key: `f${f.findingId}`, kind: 'finding', at: f.raisedAt, href: findingHref(f.findingId), action: 'Open', urgent: false,
        text: `${f.detectorLabel} on ${f.objectCount} ${f.objectCount === 1 ? f.objectTypeName : f.objectTypePlural}`,
        meta: f.sets.map((s) => s.name).join(' · '),
      });
    }
  } else unread.push('findings');
  return { entries, unread };
}

/** Everything waiting on the person, newest first; and which sources could not be read. */
function useInbox(b: Briefing): { entries: Entry[]; unread: string[]; reading: boolean } {
  const canConnections = usePermit('listConnections').allowed;
  const notifications = useQuery('listNotifications', { query: { unread: 'true', limit: 20 } }, { refreshMs: 120_000, staleMs: 60_000 });
  const tickets = useQuery('listSupportTickets', { query: { state: 'open', limit: 20 } }, { refreshMs: 120_000, staleMs: 60_000 });
  const connections = useQuery('listConnections', canConnections === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  // D414: what the scan found, whatever the person follows: Silo comes to them.
  const canScan = usePermit('listScanFindings').allowed;
  const scanned = useQuery('listScanFindings', canScan === true ? { query: { limit: 10 } } : null, { refreshMs: 300_000, staleMs: 120_000 });
  const { entries, unread } = fromBriefing(b);
  if (scanned.data !== undefined) {
    for (const f of scanned.data.findings) {
      if (entries.some((e) => e.key === `f${f.findingId}`)) continue;
      const stake = scanStake(f);
      entries.push({
        key: `f${f.findingId}`, kind: 'finding', at: f.raisedAt, href: findingHref(f.findingId), action: 'Open', urgent: false,
        text: scanSentence(f), meta: `${f.detectorName}${stake === undefined ? '' : ` · ${stake}`} · found by Silo's scan`,
      });
    }
  } else if (scanned.status === 'error') unread.push('the scan');
  // D423: each of the organisation's metrics off its target, worked out as the person may see it.
  const canMeasure = usePermit('measureOntologyMetrics').allowed;
  const metrics = useQuery('measureOntologyMetrics', canMeasure === true ? { body: {} } : null, { refreshMs: 300_000, staleMs: 120_000 });
  if (metrics.data !== undefined) {
    for (const m of metrics.data.measured) {
      if (m.meets !== false) continue;
      entries.push({
        key: `m${m.metricId}`, kind: 'metric', at: metrics.data.computedAt, href: hrefWith('/ontology/metrics/', { metric: m.metricId }), action: 'Open', urgent: false,
        text: `${m.displayName} is ${metricValue(m.value, m.unit)}`, meta: `${targetWords(m, false) ?? 'Off target'} · ${m.yours === true ? 'your own metric, ' : ''}checked by Silo's scan`,
      });
    }
  } else if (metrics.status === 'error') unread.push('metrics');

  if (notifications.data !== undefined) {
    for (const n of notifications.data.notifications) {
      if (REPEATS.has(n.kind)) continue;
      const { text, href } = describe(n);
      entries.push({ key: `n${n.id}`, kind: 'notification', at: n.createdAt, text, meta: '', href, action: 'Open', urgent: n.kind === 'cron_escalate' || n.kind === 'operator_access_emergency' });
    }
  } else if (notifications.status === 'error') unread.push('notifications');

  if (tickets.data !== undefined) {
    for (const t of tickets.data.tickets) {
      const mine = t.status === 'waiting_on_customer';
      entries.push({
        key: `t${t.id}`, kind: 'ticket', at: t.lastMessageAt, text: t.subject, meta: `${t.reference} · ${TICKET[t.status] ?? t.status}`,
        href: hrefWith('/support/', { ticket: t.id }), action: mine ? 'Reply' : 'Open', urgent: mine,
      });
    }
  } else if (tickets.status === 'error') unread.push('tickets');

  if (connections.data !== undefined) {
    for (const c of connections.data.connections) {
      if (c.status === 'active' || c.status === 'revoked') continue;
      const halted = c.status === 'halted';
      entries.push({
        key: `k${c.id}`, kind: 'connection', at: c.haltedAt ?? c.createdAt, text: c.name,
        meta: halted ? `halted${c.haltedReason === null ? '' : `: ${c.haltedReason}`}` : SETTING_UP[c.status] ?? c.status,
        href: connectionHref(c.id), action: 'Open', urgent: halted,
      });
    }
  } else if (connections.status === 'error') unread.push('connections');

  entries.sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''));
  const reading = notifications.data === undefined && notifications.status !== 'error';
  return { entries, unread, reading };
}

export function Inbox({ briefing }: { briefing: Briefing }) {
  const { entries, unread, reading } = useInbox(briefing);
  const [only, setOnly] = useState<Kind | 'all'>('all');
  const counts = new Map<Kind, number>();
  for (const e of entries) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const kinds = ORDER.filter((k) => (counts.get(k) ?? 0) > 0);
  const filter = only !== 'all' && !kinds.includes(only) ? 'all' : only;
  const shown = filter === 'all' ? entries : entries.filter((e) => e.kind === filter);
  const since = briefing.since === null ? 'in the last seven days' : <>since <Time value={briefing.since} /></>;

  let body: ReactNode;
  if (entries.length === 0) {
    body = (
      <div className={styles.clear}>
        <span className={styles.clearIcon} aria-hidden="true"><Icon name="check" size={22} /></span>
        <p className={styles.clearTitle}>{reading ? 'Looking for what needs you…' : 'You are all caught up'}</p>
        <p className={styles.clearCopy}>
          Approvals, Crons, findings, metrics, notifications, support tickets and connections: nothing waits on you {since}.
        </p>
      </div>
    );
  } else {
    body = (
      <ul className={styles.list} aria-label="Waiting on you">
        {shown.map((e) => (
          <li key={e.key} className={styles.row} data-urgent={e.urgent ? '' : undefined}>
            <span className={styles.tag}>{KIND[e.kind].tag}</span>
            <span className={styles.what}>
              <Link href={e.href as never} className={styles.text}>{e.text}</Link>
              {e.meta !== '' ? <span className={styles.meta}>{e.meta}</span> : null}
            </span>
            <span className={styles.age}>{e.at === null ? '' : <Time value={e.at} />}</span>
            <LinkButton href={e.href} size="sm" variant={e.urgent ? 'primary' : 'secondary'}>{e.action}</LinkButton>
          </li>
        ))}
        <li className={styles.end}>{filter === 'all' ? 'Nothing else waits on you' : `No other ${KIND[filter].plural.toLowerCase()}`}</li>
      </ul>
    );
  }

  return (
    <div className={styles.inbox}>
      {entries.length > 0 ? (
        <div className={styles.chips} role="group" aria-label="Show">
          <button type="button" className={styles.chip} aria-pressed={filter === 'all'} onClick={() => setOnly('all')}>
            All <span className={styles.chipCount}>{entries.length}</span>
          </button>
          {kinds.map((k) => (
            <button key={k} type="button" className={styles.chip} aria-pressed={filter === k} onClick={() => setOnly(k)}>
              {KIND[k].plural} <span className={styles.chipCount}>{counts.get(k)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className={styles.body}>{body}</div>
      <div className={styles.foot}>
        {unread.length > 0 ? <span className={styles.unread}>Could not read {unread.join(', ')}</span> : null}
        <nav className={styles.links} aria-label="Where these come from">
          <Link href="/governance/approvals/">All approvals</Link>
          <Link href="/explorer/findings/">All findings</Link>
          <Link href="/governance/crons/">Crons</Link>
          <Link href="/notifications/">Notifications</Link>
        </nav>
      </div>
    </div>
  );
}
