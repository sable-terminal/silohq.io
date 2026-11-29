'use client';

// Quick access on Home (D331; a launcher since D333, Tommy chose "Launcher grid"): a small switch
// beside the heading between Tools, Apps and Dashboard, and under it a launcher filling its panel
// (D334): three to a row in cells divided by hairlines, an icon over each name and, with room, a
// line on what it is for, the icons and type growing with the cells.
// - Tools: Silo's areas; one the person may not use is shown disabled with what it needs.
// - Apps: the apps the person starred (marked with a star), then the organisation's other
//   published apps, newest first; the last place opens all of them where there are more.
// - Dashboard: the saved views the person favourited onto their dashboard.
// The choice is remembered in this browser (a convenience only).

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Tooltip } from '../../components/tooltip.component.tsx';
import { usePermit } from '../../data/query.data.ts';
import { AREAS } from '../../navigation/areas.navigation.ts';
import { appHref } from '../../navigation/links.navigation.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import { formatTime } from '../../utils/format.util.ts';
import { usePublishedApps } from './estate.view.tsx';
import styles from './quick.view.module.css';

type Briefing = Output<'readBriefing'>;
type Kind = 'tools' | 'apps' | 'dashboard';
const KINDS: readonly { id: Kind; label: string }[] = [{ id: 'tools', label: 'Tools' }, { id: 'apps', label: 'Apps' }, { id: 'dashboard', label: 'Dashboard' }];
const KEY = 'silo.home.quick';
/** Places a tab shows at most; the last opens the rest where there are more. */
const MOST = 15;

/** Every area but Home and Siloes. */
const TOOLS = ['explorer', 'clones', 'studio', 'ask', 'scenarios', 'governance', 'connect', 'ontology', 'files'];

/** Each tool in a few words. */
const TOOL_LINE: Record<string, string> = {
  explorer: 'Find and open objects', clones: 'Your estate, live', studio: 'Apps, workbooks, reports', ask: 'Questions in plain words',
  scenarios: 'What-if, before you act', governance: 'Approvals, changes, audit', connect: 'Systems and agents', ontology: 'Objects, links, Actions',
  files: 'Exports and uploads',
};

/** A place in the launcher: an icon over its name and, with room, its line. */
function Place({ href, icon, name, line, title, starred = false }: {
  href: string; icon: IconName; name: string; line?: string | undefined; title?: string | undefined; starred?: boolean;
}) {
  return (
    <li>
      <Link href={href as never} className={styles.place} title={title}>
        <span className={styles.icon} aria-hidden="true">
          <Icon name={icon} size={20} />
          {starred ? <span className={styles.star}><Icon name="star" size={10} /></span> : null}
        </span>
        <span className={styles.name}>{name}</span>
        {line !== undefined ? <span className={styles.line}>{line}</span> : null}
      </Link>
    </li>
  );
}

/** Empty cells to the end of the row (and to three rows), so the grid's lines stay whole. */
function Fill({ count }: { count: number }) {
  const cells = Math.max(9, Math.ceil(count / 3) * 3) - count;
  return <>{Array.from({ length: cells }, (_, i) => <li key={`fill${i}`} aria-hidden="true" />)}</>;
}

function Nothing({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.nothing}>
      <p className={styles.nothingTitle}>{title}</p>
      <p className={styles.nothingCopy}>{children}</p>
      {action}
    </div>
  );
}

function Tools() {
  const workspace = useWorkspace();
  const rail = new Map(workspace.rail.map((r) => [r.item as string, r]));
  return (
    <ul className={styles.grid}>
      {AREAS.filter((a) => TOOLS.includes(a.id)).map((a) => {
        const item = rail.get(a.id);
        const needs = item !== undefined && !item.available && item.needs !== null
          ? `Needs the ${item.needs.class} permission class (${item.needs.permissions.join(', ')})` : undefined;
        if (needs === undefined) return <Place key={a.id} href={a.href} icon={a.icon} name={a.label} line={TOOL_LINE[a.id]} title={a.tip} />;
        return (
          <li key={a.id}>
            <Tooltip content={needs}>
              <span className={styles.place} aria-disabled="true" tabIndex={0}>
                <span className={styles.icon} aria-hidden="true"><Icon name={a.icon} size={20} /></span>
                <span className={styles.name}>{a.label}</span>
                <span className={styles.line}>Not open to you</span>
              </span>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

function Apps({ starred }: { starred: Briefing['apps'] }) {
  const canList = usePermit('listApps').allowed;
  const canMake = usePermit('createApp').allowed === true;
  const published = usePublishedApps(canList);
  const mine = starred.status === 'ok' ? starred.items : [];
  const ids = new Set(mine.map((a) => a.appId));
  const others = (published.data?.apps ?? []).filter((a) => a.kind === 'app' && !ids.has(a.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const all = [
    ...mine.map((a) => ({ id: a.appId, name: a.name, line: 'Starred', title: undefined as string | undefined, starred: true })),
    ...others.map((a) => ({ id: a.id, name: a.name, line: a.description ?? 'Published app', title: a.description ?? undefined, starred: false })),
  ];
  if (all.length === 0) {
    return (
      <Nothing title="No apps yet" action={canMake ? <LinkButton href="/studio/apps/?new=1" variant="primary" icon="plus">Create an app</LinkButton> : undefined}>
        Apps published to your organisation appear here, the ones you star first.
      </Nothing>
    );
  }
  const more = all.length > MOST;
  return (
    <ul className={styles.grid}>
      {(more ? all.slice(0, MOST - 1) : all).map((a) => <Place key={a.id} href={appHref(a.id)} icon="studio" name={a.name} line={a.line} title={a.title} starred={a.starred} />)}
      {more ? <Place href="/studio/apps/" icon="more" name={`All ${all.length} apps`} line="Every published app" /> : null}
      <Fill count={more ? MOST : all.length} />
    </ul>
  );
}

function Dashboard({ section }: { section: Briefing['dashboard'] }) {
  if (section.status === 'unavailable') return <Nothing title="Your dashboard could not be read">{section.reason}</Nothing>;
  if (section.items.length === 0) {
    return (
      <Nothing title="Nothing on your dashboard" action={<LinkButton href="/ask/views/" icon="star">Your saved views</LinkButton>}>
        Favourite a saved view in Explorer or Ask and it appears here, run again each time you open it.
      </Nothing>
    );
  }
  const more = section.more || section.items.length > MOST;
  return (
    <ul className={styles.grid}>
      {(more ? section.items.slice(0, MOST - 1) : section.items).map((t) => (
        <Place key={t.tileId} href="/ask/dashboard/" icon="chart" name={t.name} line={t.lastRunAt === null ? 'Not run yet' : `Last run ${formatTime(t.lastRunAt)}`} />
      ))}
      {more ? <Place href="/ask/dashboard/" icon="more" name="The whole dashboard" line="Every tile" /> : null}
      <Fill count={more ? MOST : section.items.length} />
    </ul>
  );
}

export function Quick({ apps, dashboard }: { apps: Briefing['apps']; dashboard: Briefing['dashboard'] }) {
  const [tab, setTab] = useState<Kind>('tools');
  const switcher = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    try {
      const kept = window.localStorage.getItem(KEY);
      if (kept === 'tools' || kept === 'apps' || kept === 'dashboard') setTab(kept);
    } catch {
      // A convenience only.
    }
  }, []);
  const choose = (next: Kind) => {
    setTab(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // A convenience only.
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const at = KINDS.findIndex((k) => k.id === tab);
    const next = event.key === 'ArrowRight' ? KINDS[(at + 1) % KINDS.length] : event.key === 'ArrowLeft' ? KINDS[(at + KINDS.length - 1) % KINDS.length] : undefined;
    if (next === undefined) return;
    event.preventDefault();
    choose(next.id);
    switcher.current?.querySelector<HTMLElement>(`[data-kind="${next.id}"]`)?.focus();
  };
  return (
    <>
      <div className={styles.head}>
        <h2 id="home-quick" className={styles.title}>Quick access</h2>
        <div ref={switcher} role="tablist" aria-label="Quick access" className={styles.switch} onKeyDown={onKeyDown}>
          {KINDS.map((k) => (
            <button key={k.id} type="button" role="tab" id={`quick-tab-${k.id}`} data-kind={k.id} aria-selected={tab === k.id}
              aria-controls="quick-panel" tabIndex={tab === k.id ? 0 : -1} className={styles.switchButton} onClick={() => choose(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
      </div>
      <div id="quick-panel" role="tabpanel" aria-labelledby={`quick-tab-${tab}`} className={styles.panel}>
        {tab === 'tools' ? <Tools /> : tab === 'apps' ? <Apps starred={apps} /> : <Dashboard section={dashboard} />}
      </div>
    </>
  );
}
