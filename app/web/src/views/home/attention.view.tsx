'use client';

// What needs the person, on Home (rebuilt 8 Dec 2026): one list of everything waiting on them, the most pressing first,
// each a line saying what it is in the organisation's own words, how long it has waited, and the one thing to do. Filter
// chips along the top count each kind. Gathered from reads Silo already makes, each only where the person may make it:
// approvals waiting on them (what each writes, from the preview approvers are shown), work handed to them for review,
// findings on what they follow and what the scan found, the organisation's metrics off target, Crons that fired, unread
// notifications (the same notice repeated is one line with its count), open support tickets, connections halted or
// not yet live. A source that could not be read is named at the foot; the rest still show.

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { usePermit, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { approvalHref, connectionHref, cronHref, findingHref } from '../../navigation/links.navigation.ts';
import { useDescribe } from '../../shell/notifications.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { plural } from '../../utils/format.util.ts';
import { useChainSummary } from '../governance/approvals.view.tsx';
import { metricValue, targetWords } from '../ontology/metricWords.view.ts';
import { runHref } from '../work/runs.view.tsx';
import { runLabel } from '../work/kit.view.ts';
import { useFindingFixes, useFixReader } from '../../hooks/findingFixes.hook.ts';
import { nextStepOf } from './fix.view.ts';
import { scanSentence, scanStake } from './scan.view.ts';
import { backShort } from './decision.view.ts';
import styles from './home.view.module.css';

type Briefing = Output<'readBriefing'>;
type Chain = Output<'listApprovalInbox'>['chains'][number];
type Run = Output<'listWorkRuns'>['runs'][number];

/** The four kinds the chips filter by. */
export type Group = 'approvals' | 'work' | 'findings' | 'updates';
export type Tone = 'accent' | 'warn' | 'danger' | 'ok' | 'neutral';

export interface Entry {
  key: string;
  group: Group;
  icon: IconName;
  tone: Tone;
  /** When it happened, for the age; the order is by weight first. */
  at: string | null;
  /** Higher first: what waits on the person before what is only worth knowing. */
  weight: number;
  title: ReactNode;
  meta: ReactNode;
  href: string;
  action: string;
  /** The approval chain it reads its words from, drawn by its own row. */
  chain?: Chain;
}

const GROUPS: readonly { id: Group; label: string }[] = [
  { id: 'approvals', label: 'Approvals' }, { id: 'work', label: 'Work' }, { id: 'findings', label: 'Findings' }, { id: 'updates', label: 'Updates' },
];

const OUTCOME: Record<string, string> = { met: 'condition met', not_met: 'condition not met', indeterminate: 'condition undecided' };
const ACTED: Record<string, string> = {
  proposed: 'proposed an Action', executed: 'ran an Action', delivered: 'delivered a report', succeeded: 'notified', failed: 'an action failed', skipped: 'skipped',
};
const TICKET: Record<string, string> = { waiting_on_silo: 'waiting on Silo', waiting_on_customer: 'waiting on you', resolved: 'resolved', closed: 'closed' };
const SETTING_UP: Record<string, string> = { draft: 'not yet tested', probing: 'being tested', verified: 'tested, not yet live' };
/** Notifications another line already says. */
const REPEATS = new Set(['approval_waiting', 'finding_new', 'work_run_review']);

export interface Attention {
  entries: Entry[];
  /** Sources that could not be read, named. */
  unread: string[];
  /** Still reading the first sources. */
  reading: boolean;
  counts: Record<Group, number>;
}

/** Everything waiting on the person, the most pressing first; and which sources could not be read. */
export function useAttention(b: Briefing | undefined): Attention {
  const can = {
    approvals: usePermit('listApprovalInbox').allowed,
    work: usePermit('listWorkRuns').allowed,
    connections: usePermit('listConnections').allowed,
    scan: usePermit('listScanFindings').allowed,
    measure: usePermit('measureOntologyMetrics').allowed,
  };
  const approvals = useQuery('listApprovalInbox', can.approvals === true ? { query: { limit: 50, forMe: 'true' as const } } : null, { refreshMs: 60_000, staleMs: 30_000 });
  const runs = useQuery('listWorkRuns', can.work === true ? { query: { limit: 50 } } : null, { refreshMs: 60_000, staleMs: 30_000 });
  const notifications = useQuery('listNotifications', { query: { unread: 'true', limit: 30 } }, { refreshMs: 120_000, staleMs: 60_000 });
  const tickets = useQuery('listSupportTickets', { query: { state: 'open', limit: 20 } }, { refreshMs: 120_000, staleMs: 60_000 });
  const connections = useQuery('listConnections', can.connections === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const scanned = useQuery('listScanFindings', can.scan === true ? { query: { limit: 10 } } : null, { refreshMs: 300_000, staleMs: 120_000 });
  // ENG-561: each scan finding's next step is its one thing to do: an answer or a decision the fix waits on comes first.
  const { reader, canRead } = useFixReader(scanned.data !== undefined && scanned.data.findings.length > 0);
  const fixes = useFindingFixes(scanned.data?.findings, canRead);
  const metrics = useQuery('measureOntologyMetrics', can.measure === true ? { body: {} } : null, { refreshMs: 300_000, staleMs: 120_000 });
  const said = useDescribe();

  const entries: Entry[] = [];
  const unread: string[] = [];

  if (approvals.data !== undefined) {
    for (const c of approvals.data.chains) {
      if (c.status !== 'pending') continue;
      entries.push({ key: `a${c.id}`, group: 'approvals', icon: 'check', tone: 'accent', at: c.createdAt, weight: 50, title: null, meta: null, href: approvalHref(c.id), action: 'Review', chain: c });
    }
  } else if (approvals.status === 'error') unread.push('approvals');

  if (runs.data !== undefined) {
    for (const r of runs.data.runs) {
      if (r.purpose !== 'work' || (r.state !== 'review' && r.state !== 'failed')) continue;
      entries.push(workEntry(r));
    }
  } else if (runs.status === 'error') unread.push('work');

  if (b !== undefined) {
    if (b.crons.status === 'ok') {
      for (const c of b.crons.items) {
        const failed = c.status === 'failed';
        entries.push({
          key: `c${c.runId}`, group: 'updates', icon: 'cron', tone: failed ? 'danger' : 'neutral', at: c.startedAt, weight: failed ? 35 : 10,
          title: c.cronName, href: cronHref(c.cronId), action: 'Open',
          meta: [c.conditionOutcome === null ? undefined : OUTCOME[c.conditionOutcome], ...c.actions.map((x) => ACTED[x.outcome]),
            failed ? 'the run failed' : undefined, c.owned ? undefined : 'followed'].filter(Boolean).join(' · ') || 'Ran',
        });
      }
    } else unread.push('Crons');
    if (b.findings.status === 'ok') {
      for (const f of b.findings.items) {
        entries.push({
          key: `f${f.findingId}`, group: 'findings', icon: 'sparkle', tone: 'warn', at: f.raisedAt, weight: 30, href: findingHref(f.findingId), action: 'Open',
          title: `${f.detectorLabel} on ${plural(f.objectCount, f.objectTypeName, f.objectTypePlural)}`,
          meta: f.sets.length > 0 ? `In ${f.sets.map((s) => s.name).join(', ')}` : 'On what you follow',
        });
      }
    } else unread.push('findings');
  }

  if (scanned.data !== undefined) {
    for (const f of scanned.data.findings) {
      if (entries.some((e) => e.key === `f${f.findingId}`)) continue;
      const stake = scanStake(f);
      const step = nextStepOf(fixes.get(f.findingId), reader);
      const waitsOnThem = step.yours && (step.kind === 'answer' || step.kind === 'check' || step.kind === 'decide' || step.kind === 'build');
      entries.push({
        key: `f${f.findingId}`, group: 'findings', icon: 'sparkle', tone: step.kind === 'fixed' ? 'ok' : 'warn', at: f.raisedAt,
        weight: waitsOnThem ? 45 : step.kind === 'fixed' ? 10 : 30, href: findingHref(f.findingId), action: step.yours && step.kind !== 'ask' ? step.label : 'Open',
        title: scanSentence(f), meta: <>{f.detectorName}{stake !== undefined ? <> · <span className={styles.mono}>{stake}</span></> : null} · {step.yours ? 'found by Silo\'s scan' : step.label}{backShort(f.returned) !== undefined ? ` · ${backShort(f.returned)}` : ''}</>,
      });
    }
  } else if (scanned.status === 'error') unread.push('the scan');

  if (metrics.data !== undefined) {
    for (const m of metrics.data.measured) {
      if (m.meets !== false) continue;
      entries.push({
        key: `m${m.metricId}`, group: 'findings', icon: 'chart', tone: 'warn', at: metrics.data.computedAt, weight: 25,
        href: hrefWith('/ontology/metrics/', { metric: m.metricId }), action: 'Open',
        title: `${m.displayName} is ${metricValue(m.value, m.unit)}`,
        meta: `${targetWords(m, false) ?? 'Off target'} · ${m.yours === true ? 'your own metric, ' : ''}checked by Silo's scan`,
      });
    }
  } else if (metrics.status === 'error') unread.push('metrics');

  if (notifications.data !== undefined) {
    // The same notice repeated (six pieces of work finished) is one line with its count, its newest first.
    const same = new Map<string, { text: string; href: string; at: string; count: number; urgent: boolean; id: string }>();
    for (const n of notifications.data.notifications) {
      if (REPEATS.has(n.kind)) continue;
      const { text, href } = said(n);
      const was = same.get(text);
      if (was !== undefined) was.count += 1;
      else same.set(text, { text, href, at: n.createdAt, count: 1, id: n.id, urgent: n.kind === 'cron_escalate' || n.kind === 'operator_access_emergency' });
    }
    for (const n of same.values()) {
      entries.push({
        key: `n${n.id}`, group: 'updates', icon: 'bell', tone: n.urgent ? 'danger' : 'neutral', at: n.at, weight: n.urgent ? 40 : 5,
        title: n.text, meta: n.count > 1 ? `${n.count} times` : 'A notification', href: n.href, action: 'Open',
      });
    }
  } else if (notifications.status === 'error') unread.push('notifications');

  if (tickets.data !== undefined) {
    for (const t of tickets.data.tickets) {
      const mine = t.status === 'waiting_on_customer';
      entries.push({
        key: `t${t.id}`, group: 'updates', icon: 'ticket', tone: mine ? 'warn' : 'neutral', at: t.lastMessageAt, weight: mine ? 35 : 8,
        title: t.subject, meta: <><span className={styles.mono}>{t.reference}</span> · {TICKET[t.status] ?? t.status}</>,
        href: hrefWith('/support/', { ticket: t.id }), action: mine ? 'Reply' : 'Open',
      });
    }
  } else if (tickets.status === 'error') unread.push('tickets');

  if (connections.data !== undefined) {
    for (const c of connections.data.connections) {
      if (c.status === 'active' || c.status === 'revoked') continue;
      const halted = c.status === 'halted';
      entries.push({
        key: `k${c.id}`, group: 'updates', icon: 'plug', tone: halted ? 'danger' : 'neutral', at: c.haltedAt ?? c.createdAt, weight: halted ? 45 : 12,
        title: halted ? `${c.name} has halted` : `${c.name} is not live yet`,
        meta: halted ? (c.haltedReason ?? 'Silo stopped reading it') : SETTING_UP[c.status] ?? c.status,
        href: connectionHref(c.id), action: 'Open',
      });
    }
  } else if (connections.status === 'error') unread.push('connections');

  entries.sort((x, y) => y.weight - x.weight || (y.at ?? '').localeCompare(x.at ?? ''));
  const counts: Record<Group, number> = { approvals: 0, work: 0, findings: 0, updates: 0 };
  for (const e of entries) counts[e.group] += 1;
  const reading = (approvals.data === undefined && can.approvals === true && approvals.status !== 'error')
    || (notifications.data === undefined && notifications.status !== 'error');
  return { entries, unread, reading, counts };
}

function workEntry(r: Run): Entry {
  const failed = r.state === 'failed';
  const c = r.counts;
  const label = runLabel(r);
  return {
    key: `w${r.id}`, group: 'work', icon: 'work', tone: failed ? 'danger' : 'warn', at: r.finishedAt ?? r.createdAt, weight: failed ? 42 : 48,
    title: r.skillName,
    meta: failed ? <>Could not be worked out: {r.failureMessage ?? 'the run failed'}</> : (
      <>
        Ready for your review · {c !== null ? <span className={styles.mono}>{c.flagged} flagged{c.open > 0 ? `, ${c.open} open` : ''}</span> : 'flags to settle'}
        {label !== undefined ? <> · {label}</> : null}
      </>
    ),
    href: runHref(r.id), action: failed ? 'Open' : 'Review',
  };
}

/** One approval: the Action and what it writes, as the queue says it. */
function ApprovalItem({ entry, chain }: { entry: Entry; chain: Chain }) {
  const people = useDirectory();
  const { title, change } = useChainSummary(chain);
  const left = Date.parse(chain.expiresAt) - Date.now();
  return (
    <Item entry={entry} title={title} meta={(
      <>
        {change !== undefined ? <span className={styles.change}>{change}</span> : null}
        {change !== undefined ? ' · ' : null}
        {people.nameOf(chain.requesterMembershipId)} asked
        {left < 4 * 3_600_000 ? <span className={styles.soon}> · expires soon</span> : null}
      </>
    )} />
  );
}

function Item({ entry: e, title, meta }: { entry: Entry; title: ReactNode; meta: ReactNode }) {
  return (
    <li className={styles.item}>
      <span className={styles.glyph} data-tone={e.tone} aria-hidden="true"><Icon name={e.icon} size={15} /></span>
      <span className={styles.itemText}>
        <Link href={e.href as never} className={styles.itemTitle}>{title}</Link>
        <span className={styles.itemMeta}>{meta}</span>
      </span>
      <span className={styles.itemAge}>{e.at === null ? null : <Time value={e.at} />}</span>
      <LinkButton href={e.href} size="sm" variant={e.weight >= 40 ? 'primary' : 'secondary'}>{e.action}</LinkButton>
    </li>
  );
}

/** The card: chips, the list (scrolling inside the card, never the page), and where each kind is kept. */
export function NeedsYou({ attention, since }: { attention: Attention; since: ReactNode }) {
  const { entries, unread, reading, counts } = attention;
  const [only, setOnly] = useState<Group | 'all'>('all');
  const groups = GROUPS.filter((g) => counts[g.id] > 0);
  const filter = only !== 'all' && counts[only] === 0 ? 'all' : only;
  const shown = filter === 'all' ? entries : entries.filter((e) => e.group === filter);
  return (
    <section className={[styles.card, styles.needs].join(' ')} aria-labelledby="home-needs">
      <div className={styles.cardHead}>
        <h2 id="home-needs" className={styles.cardTitle}>Needs you{entries.length > 0 ? <span className={styles.count}>{entries.length}</span> : null}</h2>
        <span className={styles.cardNote}>{since}</span>
      </div>
      {entries.length > 0 ? (
        <div className={styles.chips} role="group" aria-label="Show">
          <button type="button" className={styles.chip} aria-pressed={filter === 'all'} onClick={() => setOnly('all')}>All <span>{entries.length}</span></button>
          {groups.map((g) => (
            <button key={g.id} type="button" className={styles.chip} aria-pressed={filter === g.id} onClick={() => setOnly(g.id)}>
              {g.label} <span>{counts[g.id]}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className={styles.cardBody}>
        {entries.length === 0 ? (
          <div className={styles.clear}>
            <span className={styles.clearMark} aria-hidden="true"><Icon name="check" size={20} /></span>
            <p className={styles.clearTitle}>{reading ? 'Looking for what needs you…' : 'You are all caught up'}</p>
            <p className={styles.clearCopy}>Approvals, work to review, findings, metrics, Crons, notifications, tickets and connections: nothing waits on you {since}.</p>
          </div>
        ) : (
          <ul className={styles.items} aria-label="Waiting on you">
            {shown.map((e) => (e.chain !== undefined
              ? <ApprovalItem key={e.key} entry={e} chain={e.chain} />
              : <Item key={e.key} entry={e} title={e.title} meta={e.meta} />))}
            <li className={styles.itemsEnd}><Icon name="check" size={14} />{filter === 'all' ? 'Nothing else waits on you' : `Nothing else in ${GROUPS.find((g) => g.id === filter)?.label.toLowerCase()}`}</li>
          </ul>
        )}
      </div>
      <div className={styles.cardFoot}>
        {unread.length > 0 ? <span className={styles.unread}>Could not read {unread.join(', ')}</span> : <span />}
        <nav className={styles.footLinks} aria-label="Where these are kept">
          <Link href="/governance/approvals/">Approvals</Link>
          <Link href="/work/">Work</Link>
          <Link href="/explorer/findings/">Findings</Link>
          <Link href="/notifications/">Notifications</Link>
        </nav>
      </div>
    </section>
  );
}
