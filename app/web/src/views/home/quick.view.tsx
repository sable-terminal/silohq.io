'use client';

// Quick access on Home (D331; Tommy: "Have Tools, Apps and somthing else as three things you can
// switch between in that section"): one panel, three tabs, each the same grid of tiles so the
// panel keeps its size whichever is open.
// - Tools: Silo's areas, each with a few words on what it is for; one the person may not use is
//   shown disabled with what it needs, as the sidebar shows it.
// - Apps: the apps the person starred, then the organisation's other published apps, newest first.
// - Dashboard: the saved views the person favourited onto their dashboard, with when each last ran.
// The tab last chosen is remembered in this browser (a convenience only).

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { TabPanel, Tabs, type TabDef } from '../../components/tabs.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { Tooltip } from '../../components/tooltip.component.tsx';
import { usePermit } from '../../data/query.data.ts';
import { AREAS } from '../../navigation/areas.navigation.ts';
import { appHref } from '../../navigation/links.navigation.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import { usePublishedApps } from './estate.view.tsx';
import type { Section } from './card.view.tsx';
import styles from './briefing.view.module.css';

type Briefing = Output<'readBriefing'>;
type Kind = 'tools' | 'apps' | 'dashboard';
const KEY = 'silo.home.quick';
/** Tiles a tab shows: three rows of three. */
const SHOWN = 9;

/** Every area but Home and Siloes: nine. */
const TOOLS = ['explorer', 'clones', 'studio', 'ask', 'scenarios', 'governance', 'connect', 'ontology', 'files'];

/** Each tool in a few words, short enough for a tile. */
const TOOL_LINE: Record<string, string> = {
  explorer: 'Find and open objects', clones: 'Your estate, live', studio: 'Apps, workbooks, reports', ask: 'Questions in plain words',
  scenarios: 'What-if, before you act', governance: 'Approvals, changes, audit', connect: 'Systems and agents', ontology: 'Objects, links, Actions',
  files: 'Exports and uploads',
};

/** A tile: an icon square, the name and a line. */
function Tile({ href, icon, name, line, title }: { href: string; icon: IconName; name: string; line: ReactNode; title?: string | undefined }) {
  return (
    <li>
      <Link href={href as never} className={styles.tile} title={title}>
        <span className={styles.tileIcon} aria-hidden="true"><Icon name={icon} size={16} /></span>
        <span className={styles.tileText}>
          <span className={styles.tileName}>{name}</span>
          <span className={styles.tileTip}>{line}</span>
        </span>
      </Link>
    </li>
  );
}

/** A tab with nothing in it: what would be here, and how to put it there. */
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
    <ul className={styles.toolGrid}>
      {AREAS.filter((a) => TOOLS.includes(a.id)).map((a) => {
        const item = rail.get(a.id);
        const needs = item !== undefined && !item.available && item.needs !== null
          ? `Needs the ${item.needs.class} permission class (${item.needs.permissions.join(', ')})` : undefined;
        if (needs === undefined) return <Tile key={a.id} href={a.href} icon={a.icon} name={a.label} line={TOOL_LINE[a.id] ?? a.tip} title={a.tip} />;
        return (
          <li key={a.id}>
            <Tooltip content={needs}>
              <span className={styles.tile} aria-disabled="true" tabIndex={0}>
                <span className={styles.tileIcon} aria-hidden="true"><Icon name={a.icon} size={16} /></span>
                <span className={styles.tileText}><span className={styles.tileName}>{a.label}</span><span className={styles.tileTip}>Not open to you</span></span>
              </span>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

interface AppTile { id: string; name: string; line: ReactNode; title?: string | undefined }

function Apps({ tiles, total, canMake }: { tiles: AppTile[]; total: number; canMake: boolean }) {
  if (tiles.length === 0) {
    return (
      <Nothing title="No apps yet" action={canMake ? <LinkButton href="/studio/apps/?new=1" variant="primary" icon="plus">Create an app</LinkButton> : undefined}>
        Apps published to your organisation appear here, the ones you star first.
      </Nothing>
    );
  }
  const more = total > SHOWN;
  const shown = more ? tiles.slice(0, SHOWN - 1) : tiles;
  return (
    <ul className={styles.toolGrid}>
      {shown.map((a) => <Tile key={a.id} href={appHref(a.id)} icon="studio" name={a.name} line={a.line} title={a.title} />)}
      {more ? <Tile href="/studio/apps/" icon="arrowRight" name="All apps" line={`${(total - shown.length).toLocaleString('en-GB')} more`} /> : null}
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
  const more = section.more || section.items.length > SHOWN;
  const shown = more ? section.items.slice(0, SHOWN - 1) : section.items;
  return (
    <ul className={styles.toolGrid}>
      {shown.map((t) => (
        <Tile key={t.tileId} href="/ask/dashboard/" icon="chart" name={t.name} line={t.lastRunAt === null ? 'not run yet' : <>ran <Time value={t.lastRunAt} /></>} />
      ))}
      {more ? <Tile href="/ask/dashboard/" icon="arrowRight" name="Open the dashboard" line="every tile" /> : null}
    </ul>
  );
}

export function Quick({ apps, dashboard }: { apps: Section<Briefing['apps'] extends Section<infer T> ? T : never>; dashboard: Briefing['dashboard'] }) {
  const [tab, setTab] = useState<Kind>('tools');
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

  const canList = usePermit('listApps').allowed;
  const canMake = usePermit('createApp').allowed === true;
  const published = usePublishedApps(canList);
  const starred = apps.status === 'ok' ? apps.items : [];
  const starredIds = new Set(starred.map((a) => a.appId));
  const others = (published.data?.apps ?? []).filter((a) => a.kind === 'app' && !starredIds.has(a.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const appTiles: AppTile[] = [
    ...starred.map((a) => ({ id: a.appId, name: a.name, line: 'Starred' })),
    ...others.map((a) => ({ id: a.id, name: a.name, line: a.description ?? 'Published', title: a.description ?? undefined })),
  ];
  const dashboardCount = dashboard.status === 'ok' ? dashboard.items.length : undefined;
  const tabs: TabDef<Kind>[] = [
    { id: 'tools', label: 'Tools' },
    { id: 'apps', label: 'Apps', count: appTiles.length > 0 ? appTiles.length : undefined },
    { id: 'dashboard', label: 'Dashboard', count: dashboardCount !== undefined && dashboardCount > 0 ? dashboardCount : undefined },
  ];
  return (
    <div className={styles.quick}>
      <div className={styles.quickTabs}>
        <Tabs label="Quick access" group="quick-" tabs={tabs} current={tab} onChange={choose} />
      </div>
      <TabPanel id={tab} group="quick-">
        {tab === 'tools' ? <Tools />
          : tab === 'apps' ? <Apps tiles={appTiles} total={appTiles.length} canMake={canMake} />
          : <Dashboard section={dashboard} />}
      </TabPanel>
    </div>
  );
}
