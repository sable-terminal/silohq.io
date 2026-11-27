'use client';

// Home (spec 33.7, laid out by D302): a faint drawing behind the top (backdrop.view.tsx), the
// greeting, a search across the connected systems and the organisation at a glance
// (estate.view.tsx), then two columns under headings on one line: on the left what needs this
// person's attention since they last looked (approvals waiting, Crons that fired, findings,
// favourited clones); on the right their apps and tools (favourited apps as tiles, the apps
// published to the organisation, the dashboard's tiles, Silo's tools). So the five sections keep
// their fixed order, reading left then right. Every card is the same: white, outlined, a header
// row of icon, title, count and link, then its items, or one line saying there are none, or why
// its source could not be read. Reading the briefing moves "since last visit" on; within this tab
// the briefing keeps the marker it opened with, so reloading the page does not empty it.

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { AREAS } from '../../navigation/areas.navigation.ts';
import { approvalHref, appHref, cronHref, findingHref, objectHref } from '../../navigation/links.navigation.ts';
import { HomeBackdrop } from './backdrop.view.tsx';
import { Estate, HomeSearch, usePublishedApps } from './estate.view.tsx';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatTime } from '../../utils/format.util.ts';
import styles from './briefing.view.module.css';

type Briefing = Output<'readBriefing'>;
type Section<T> = { status: 'ok'; items: T[]; more: boolean } | { status: 'unavailable'; reason: string };

const SINCE_KEY = 'silo.briefing.since';

const RISK: Record<string, string> = { data: 'Data change', bulk: 'Bulk change', external: 'Change to an outside system', physical: 'Physical action' };
const SUBJECT: Record<string, string> = { mutation: 'Action', purge: 'Wipe of stored data', discovery_scan: 'Discovery scan', declassification: 'Declassification' };
const OUTCOME: Record<string, string> = { met: 'condition met', not_met: 'condition not met', indeterminate: 'condition could not be decided' };
const ACTION: Record<string, string> = {
  proposed: 'proposed an Action', executed: 'ran an Action', delivered: 'delivered a report', succeeded: 'notified', failed: 'an action failed', skipped: 'skipped',
};

function greeting(now = new Date()): string {
  const hour = now.getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

/** A card on Home: a header row of icon, title, count and link, then what it holds. */
function Card({ id, title, icon, count, all, briefing = false, children }: {
  id: string;
  title: string;
  icon: IconName;
  count?: ReactNode;
  all?: { href: string; label: string } | undefined;
  /** One of the briefing's five sections. */
  briefing?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={styles.card} aria-labelledby={id} data-briefing={briefing ? '' : undefined}>
      <div className={styles.head}>
        <h3 id={id} className={styles.title}><Icon name={icon} size={16} />{title}</h3>
        {count}
        {all !== undefined ? <Link href={all.href as never} className={styles.all}>{all.label}</Link> : null}
      </div>
      {children}
    </section>
  );
}

/** One of the five sections: its items, one line when there are none, or why its source could not be read. */
function Block<T>({ id, title, icon, section, empty, all, tiles = false, children }: {
  id: string;
  title: string;
  icon: IconName;
  section: Section<T>;
  empty: string;
  all?: { href: string; label: string };
  /** Items as tiles rather than rows. */
  tiles?: boolean;
  children: (item: T) => ReactNode;
}) {
  const count = section.status === 'ok' && section.items.length > 0
    ? <Badge tone="info">{section.items.length}{section.more ? '+' : ''}</Badge> : undefined;
  return (
    <Card id={id} title={title} icon={icon} count={count} all={all} briefing>
      {section.status === 'unavailable' ? <p className={styles.problem}>could not be read: {section.reason}</p>
        : section.items.length === 0 ? <p className={styles.empty}>{empty}</p>
        : <ul className={tiles ? styles.tiles : styles.items}>{section.items.map(children)}</ul>}
    </Card>
  );
}

const TOOLS = ['explorer', 'clones', 'studio', 'ask', 'scenarios', 'governance'];

/** Silo's own tools as tiles, each with what it does; those the person may not use are left out. */
function Tools() {
  const workspace = useWorkspace();
  const rail = new Map(workspace.rail.map((r) => [r.item as string, r]));
  const shown = AREAS.filter((a) => TOOLS.includes(a.id) && rail.get(a.id)?.available !== false);
  if (shown.length === 0) return null;
  return (
    <Card id="home-tools" title="Tools" icon="cube">
      <ul className={styles.tiles}>
        {shown.map((a) => (
          <li key={a.id}>
            <Link href={a.href as never} className={styles.tile}>
              <span className={styles.tileIcon} aria-hidden="true"><Icon name={a.icon} size={18} /></span>
              <span className={styles.tileName}>{a.label}</span>
              <span className={styles.tileTip}>{a.tip}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The organisation's published apps, newest first, beside the ones the person favourited. */
function PublishedApps({ favourited }: { favourited: ReadonlySet<string> }) {
  const apps = usePublishedApps(true);
  const shown = (apps.data?.apps ?? []).filter((a) => a.kind === 'app' && !favourited.has(a.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  if (shown.length === 0) return null;
  return (
    <Card id="home-published" title="Apps in your organisation" icon="globe" all={{ href: '/studio/apps/', label: 'All apps' }}>
      <ul className={styles.tiles}>
        {shown.map((a) => (
          <li key={a.id}>
            <Link href={appHref(a.id) as never} className={styles.tile} title={a.description ?? undefined}>
              <span className={styles.tileIcon} aria-hidden="true"><Icon name="studio" size={18} /></span>
              <span className={styles.tileName}>{a.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Briefing() {
  const workspace = useWorkspace();
  const [since, setSince] = useState<string | null | undefined>(undefined);
  // This tab keeps the marker it opened with; a new tab starts from the person's last visit.
  useEffect(() => {
    try {
      setSince(window.sessionStorage.getItem(SINCE_KEY));
    } catch {
      setSince(null);
    }
  }, []);
  const briefing = useQuery('readBriefing', since === undefined ? null : { query: since === null ? {} : { since } }, { refreshMs: 120_000 });
  const seen = useMutation('markHomeSeen', { refresh: false });
  const marked = useRef(false);
  useEffect(() => {
    if (briefing.data === undefined || marked.current) return;
    marked.current = true;
    const read = briefing.data;
    void seen.run({}).then((outcome) => {
      if (!outcome.ok || since !== null) return;
      try {
        window.sessionStorage.setItem(SINCE_KEY, outcome.data.previous ?? read.since ?? outcome.data.seenAt);
      } catch {
        // A convenience only.
      }
    });
  }, [briefing.data, seen, since]);

  usePageContext({
    scope: { kind: 'page', page: 'home' },
    scopeLabel: 'Home',
    status: briefing.data === undefined ? undefined : `Briefing as of ${formatTime(briefing.data.generatedAt)}`,
  });

  const data = briefing.data;
  const organisation = workspace.memberships.find((m) => m.current)?.organisationName;
  const today = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  return (
    <div className={styles.frame}>
      <HomeBackdrop />
      <Page title={`${greeting()}, ${workspace.person.firstName}`} description={[organisation, today].filter(Boolean).join(' · ')} width="full" hero>
        <div className={styles.home}>
          <HomeSearch />
          <Estate />
          <QueryView query={briefing} what="Your briefing" skeleton>
            {(b: Briefing) => (
              <div className={styles.columns}>
                <section className={styles.column} aria-labelledby="home-attention">
                  <div className={styles.sectionHead}>
                    <h2 id="home-attention" className={styles.sectionTitle}>What needs your attention</h2>
                    <span className={styles.since}>
                      {data?.since === null || data === undefined ? 'from the last seven days' : <>since you last looked, <Time value={data.since} /></>}
                    </span>
                  </div>
                  <Block id="briefing-approvals" title="Approvals waiting" icon="check" section={b.approvals} empty="nothing waits for you"
                    all={{ href: '/governance/approvals/', label: 'All approvals' }}>
                    {(a) => (
                      <li key={a.chainId} className={styles.item}>
                        <Link href={approvalHref(a.chainId) as never} className={styles.link}>{a.riskClass === null ? SUBJECT[a.subjectKind] : RISK[a.riskClass]}</Link>
                        <span className={styles.meta}>
                          {a.approvalsReceived} of {a.approvalsRequired} approvals · requested <Time value={a.createdAt} /> · expires <Time value={a.expiresAt} />
                        </span>
                      </li>
                    )}
                  </Block>
                  <Block id="briefing-crons" title="Crons that fired" icon="cron" section={b.crons} empty="none of your Crons ran"
                    all={{ href: '/governance/crons/', label: 'All Crons' }}>
                    {(c) => (
                      <li key={c.runId} className={styles.item}>
                        <Link href={cronHref(c.cronId) as never} className={styles.link}>{c.cronName}</Link>
                        <span className={styles.meta}>
                          {[c.conditionOutcome === null ? undefined : OUTCOME[c.conditionOutcome], ...c.actions.map((x) => ACTION[x.outcome]),
                            c.status === 'failed' ? 'the run failed' : undefined, c.owned ? undefined : 'followed'].filter(Boolean).join(' · ')}
                          {' · '}<Time value={c.startedAt} />
                        </span>
                      </li>
                    )}
                  </Block>
                  <Block id="briefing-findings" title="Findings" icon="sparkle" section={b.findings} empty="no new findings on what you follow"
                    all={{ href: '/explorer/findings/', label: 'All findings' }}>
                    {(f) => (
                      <li key={f.findingId} className={styles.item}>
                        <Link href={findingHref(f.findingId) as never} className={styles.link}>
                          {f.detectorLabel} on {f.objectCount} {f.objectCount === 1 ? f.objectTypeName : f.objectTypePlural}
                        </Link>
                        <span className={styles.meta}>{f.sets.map((s) => s.name).join(' · ')}{f.sets.length > 0 ? ' · ' : ''}<Time value={f.raisedAt} /></span>
                      </li>
                    )}
                  </Block>
                  <Block id="briefing-clones" title="Favourited clones" icon="clones" section={b.clones} empty="you have favourited no objects">
                    {(o) => (
                      <li key={o.favouriteId} className={styles.item}>
                        <Link href={objectHref({ objectTypeId: o.objectTypeId, objectId: o.objectRef }) as never} className={styles.link}>{o.objectTypeName}</Link>
                        <span className={styles.meta}>{o.objectRef}</span>
                      </li>
                    )}
                  </Block>
                </section>
                <section className={styles.column} aria-labelledby="home-quick">
                  <div className={styles.sectionHead}>
                    <h2 id="home-quick" className={styles.sectionTitle}>Apps and tools</h2>
                  </div>
                  <Block id="briefing-apps" title="Favourited apps" icon="star" section={b.apps} empty="you have favourited no apps" tiles
                    all={{ href: '/studio/apps/', label: 'All apps' }}>
                    {(a) => (
                      <li key={a.favouriteId}>
                        <Link href={appHref(a.appId) as never} className={styles.tile}>
                          <span className={styles.tileIcon} aria-hidden="true"><Icon name="studio" size={18} /></span>
                          <span className={styles.tileName}>{a.name}</span>
                        </Link>
                      </li>
                    )}
                  </Block>
                  <PublishedApps favourited={new Set(b.apps.status === 'ok' ? b.apps.items.map((a) => a.appId) : [])} />
                  <Block id="briefing-dashboard" title="Your dashboard" icon="chart" section={b.dashboard} empty="favourite a saved view to add it here"
                    all={{ href: '/ask/dashboard/', label: 'Open the dashboard' }}>
                    {(t) => (
                      <li key={t.tileId} className={styles.item}>
                        <Link href="/ask/dashboard/" className={styles.link}>{t.name}</Link>
                        <span className={styles.meta}>{t.lastRunAt === null ? 'not run yet' : <>last run <Time value={t.lastRunAt} /></>}</span>
                      </li>
                    )}
                  </Block>
                  <Tools />
                </section>
              </div>
            )}
          </QueryView>
        </div>
      </Page>
    </div>
  );
}
