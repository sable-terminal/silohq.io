'use client';

// Home (spec 33.7, laid out by D302, made to fit one screen by D329, its lower half reworked by
// D330 and D331): a faint drawing behind the top (backdrop.view.tsx), the greeting, a search across
// the connected systems and the organisation at a glance (estate.view.tsx), then two halves under
// headings on one line, sharing the height left so the page never scrolls: on the left a status
// card for each thing that may need this person (approvals waiting, Crons that fired, findings,
// favourited clones, then notifications, connections, tickets and invitations); on the right
// Quick access (quick.view.tsx): Tools, Apps and Dashboard, one at a time. The briefing's five
// sections keep their order: the four on the left, starred apps and the dashboard as tabs on the
// right. Reading the briefing moves "since last visit" on; within this tab the briefing keeps
// the marker it opened with, so reloading the page does not empty it.

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { approvalHref, cronHref, findingHref, objectHref } from '../../navigation/links.navigation.ts';
import { ConnectionsCard, InvitationsCard, NotificationsCard, TicketsCard } from './attention.view.tsx';
import { HomeBackdrop } from './backdrop.view.tsx';
import { Block } from './card.view.tsx';
import { Estate, HomeSearch } from './estate.view.tsx';
import { Quick } from './quick.view.tsx';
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
                  <div className={styles.board}>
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
                    <h2 id="home-quick" className={styles.sectionTitle}>Quick access</h2>
                  </div>
                  <Quick apps={b.apps} dashboard={b.dashboard} />
                </section>
              </div>
            )}
          </QueryView>
        </div>
      </Page>
    </div>
  );
}
