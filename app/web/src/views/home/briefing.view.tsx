'use client';

// Home (spec 33.7, laid out by D302, made to fit one screen by D329, its lower half reworked by
// D330 and D331): a faint drawing behind the top (backdrop.view.tsx), the greeting, a search across
// the connected systems and the organisation at a glance (estate.view.tsx), then two halves under
// headings on one line, sharing the height left so the page never scrolls: on the left an
// inbox of everything waiting on this person (inbox.view.tsx: approvals, Crons that fired and
// findings from the briefing, with notifications, tickets, connections and invitations); on the
// right Quick access (quick.view.tsx), a launcher of Tools, Apps or Dashboard. The briefing's
// favourited clones are not on Home (they wait on no one). Reading the briefing moves "since last visit" on; within this tab the briefing keeps
// the marker it opened with, so reloading the page does not empty it.

import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { HomeBackdrop } from './backdrop.view.tsx';
import { Inbox } from './inbox.view.tsx';
import { Estate, HomeSearch } from './estate.view.tsx';
import { Quick } from './quick.view.tsx';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatTime } from '../../utils/format.util.ts';
import styles from './briefing.view.module.css';

type Briefing = Output<'readBriefing'>;

const SINCE_KEY = 'silo.briefing.since';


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
                  <Inbox briefing={b} />
                </section>
                <section className={styles.column} aria-labelledby="home-quick">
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
