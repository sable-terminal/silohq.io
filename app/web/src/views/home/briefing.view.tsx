'use client';

// Home (spec 33.7, laid out by D302, made to fit one screen by D329): a faint drawing behind the top
// (backdrop.view.tsx), the greeting, a search across the connected systems and the organisation at
// a glance (estate.view.tsx), then two panels under headings on one line, sharing the height left
// so the page never scrolls (a panel's own list scrolls if it holds more): on the left what needs this
// person's attention since they last looked (approvals waiting, Crons that fired, findings,
// favourited clones); on the right their apps and tools (favourited apps as tiles, the apps
// published to the organisation, the dashboard's tiles, Silo's tools). So the five sections keep
// their fixed order, reading left then right. Every card is the same: white, outlined, a header
// row of icon, title, count and link, then its items, or one line saying there are none, or why
// its source could not be read. Reading the briefing moves "since last visit" on; within this tab
// the briefing keeps the marker it opened with, so reloading the page does not empty it.

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Icon } from '../../components/icon.component.tsx';
import { Tooltip } from '../../components/tooltip.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { AREAS } from '../../navigation/areas.navigation.ts';
import { approvalHref, appHref, cronHref, findingHref, objectHref } from '../../navigation/links.navigation.ts';
import { ConnectionsCard, InvitationsCard, NotificationsCard, TicketsCard } from './attention.view.tsx';
import { HomeBackdrop } from './backdrop.view.tsx';
import { Block, Card } from './card.view.tsx';
import { Estate, HomeSearch, usePublishedApps } from './estate.view.tsx';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatTime } from '../../utils/format.util.ts';
import styles from './briefing.view.module.css';

type Briefing = Output<'readBriefing'>;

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

/** Every area but Home and Siloes: nine, three rows of three where the panel is wide enough. */
const TOOLS = ['explorer', 'clones', 'studio', 'ask', 'scenarios', 'governance', 'connect', 'ontology', 'files'];

/**
 * Silo's own tools as tiles, each with what it does. One the person may not use is shown
 * disabled with what it needs, as the sidebar shows it, never hidden; so the box is always full.
 */
function Tools() {
  const workspace = useWorkspace();
  const rail = new Map(workspace.rail.map((r) => [r.item as string, r]));
  const shown = AREAS.filter((a) => TOOLS.includes(a.id));
  return (
    <Card id="home-tools" title="Tools" icon="cube" grow>
      <ul className={styles.toolGrid}>
        {shown.map((a) => {
          const item = rail.get(a.id);
          const needs = item !== undefined && !item.available && item.needs !== null
            ? `Needs the ${item.needs.class} permission class (${item.needs.permissions.join(', ')})` : undefined;
          const body = (
            <>
              <span className={styles.tileIcon} aria-hidden="true"><Icon name={a.icon} size={16} /></span>
              <span className={styles.tileName}>{a.label}</span>
              <span className={styles.tileTip}>{needs ?? a.tip}</span>
            </>
          );
          return (
            <li key={a.id}>
              {needs !== undefined ? (
                <Tooltip content={needs}>
                  <span className={styles.tile} aria-disabled="true" tabIndex={0}>{body}</span>
                </Tooltip>
              ) : <Link href={a.href as never} className={styles.tile}>{body}</Link>}
            </li>
          );
        })}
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
              <span className={styles.tileIcon} aria-hidden="true"><Icon name="studio" size={16} /></span>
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
      <Page title={`${greeting()}, ${workspace.person.firstName}`} description={[organisation, today].filter(Boolean).join(' · ')} width="full" hero fill>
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
                  <div className={[styles.panel, styles.even].join(' ')}>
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
                  <NotificationsCard />
                  <ConnectionsCard />
                  <TicketsCard />
                  <InvitationsCard />
                  </div>
                </section>
                <section className={styles.column} aria-labelledby="home-quick">
                  <div className={styles.sectionHead}>
                    <h2 id="home-quick" className={styles.sectionTitle}>Apps and tools</h2>
                  </div>
                  <div className={styles.panel}>
                  <Block id="briefing-apps" title="Favourited apps" icon="star" section={b.apps} empty="none yet" tiles
                    all={{ href: '/studio/apps/', label: 'All apps' }}>
                    {(a) => (
                      <li key={a.favouriteId}>
                        <Link href={appHref(a.appId) as never} className={styles.tile}>
                          <span className={styles.tileIcon} aria-hidden="true"><Icon name="studio" size={16} /></span>
                          <span className={styles.tileName}>{a.name}</span>
                        </Link>
                      </li>
                    )}
                  </Block>
                  <PublishedApps favourited={new Set(b.apps.status === 'ok' ? b.apps.items.map((a) => a.appId) : [])} />
                  <Block id="briefing-dashboard" title="Your dashboard" icon="chart" section={b.dashboard} empty="favourite a saved view to add it"
                    all={{ href: '/ask/dashboard/', label: 'Open the dashboard' }}>
                    {(t) => (
                      <li key={t.tileId} className={styles.item}>
                        <Link href="/ask/dashboard/" className={styles.link}>{t.name}</Link>
                        <span className={styles.meta}>{t.lastRunAt === null ? 'not run yet' : <>last run <Time value={t.lastRunAt} /></>}</span>
                      </li>
                    )}
                  </Block>
                  <Tools />
                  </div>
                </section>
              </div>
            )}
          </QueryView>
        </div>
      </Page>
    </div>
  );
}
