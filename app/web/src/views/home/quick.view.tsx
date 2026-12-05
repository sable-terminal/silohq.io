'use client';

// Continue where you left off, on Home (D331; a launcher since D333; the production UI, 3 Dec: the areas are the
// sidebar's alone, so this holds the person's own work): a small switch beside the heading between Recent, Apps and
// Dashboard, and under it a launcher filling its panel (D334): three to a row in cells divided by hairlines, an icon over
// each name and, with room, a line on what it is for.
// - Recent: the questions the person asked lately, newest first, each opening its thread.
// - Apps: the apps the person starred (marked with a star), then the organisation's other
//   published apps, newest first; the last place opens all of them where there are more.
// - Dashboard: the saved views the person favourited onto their dashboard.
// - Most used (their own model, stage 4): the types, sets, metrics and pages they use most lately, each saying why; first
//   when Silo has learned something and they have not chosen another.
// The choice is remembered in this browser (a convenience only).

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { usePermit, useQuery } from '../../data/query.data.ts';
import { appHref, threadHref, typeHref } from '../../navigation/links.navigation.ts';
import { placeOf, trailOf } from '../../navigation/places.navigation.ts';
import { useLearning, whyFirst, type Learning } from '../../hooks/learning.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { formatTime } from '../../utils/format.util.ts';
import { usePublishedApps } from './estate.view.tsx';
import styles from './quick.view.module.css';

type Briefing = Output<'readBriefing'>;
type Kind = 'used' | 'recent' | 'apps' | 'dashboard';
const KINDS: readonly { id: Kind; label: string }[] = [
  { id: 'used', label: 'Most used' }, { id: 'recent', label: 'Recent' }, { id: 'apps', label: 'Apps' }, { id: 'dashboard', label: 'Dashboard' },
];
const KEY = 'silo.home.quick';
/** Places a tab shows at most; the last opens the rest where there are more. */
const MOST = 15;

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

/** The questions the person asked lately, each opening its thread where it was left. */
function Recent() {
  const threads = useQuery('listAskThreads', { query: { archived: 'false', limit: MOST } }, { staleMs: 60_000 });
  if (threads.data === undefined) return <p className={styles.empty}>{threads.status === 'error' ? 'Your recent questions could not be read.' : 'Reading your recent questions…'}</p>;
  if (threads.data.threads.length === 0) {
    return (
      <div className={styles.empty}>
        <p>The questions you ask are kept here, to pick up where you left off.</p>
        <LinkButton size="sm" variant="primary" icon="ask" href="/ask/threads/">Ask a question</LinkButton>
      </div>
    );
  }
  return (
    <ul className={styles.recent}>
      {threads.data.threads.slice(0, MOST).map((t) => (
        <li key={t.id}>
          <Link href={threadHref(t.id) as never} className={styles.recentRow} title={t.opening ?? t.title}>
            <Icon name={t.aiAgentId !== null ? 'agent' : 'ask'} size={15} />
            <span className={styles.recentText}>{t.opening ?? t.title}</span>
            <span className={styles.recentWhen}>{formatTime(t.lastActivityAt)}</span>
          </Link>
        </li>
      ))}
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

/** What they use most lately (their own model, stage 4): each opening where it was used, saying why it is here. */
function MostUsed({ learning }: { learning: Learning | undefined }) {
  const { lookup } = useVocabulary();
  if (learning === undefined) return <p className={styles.empty}>Reading what you use most…</p>;
  if (!learning.on) {
    return (
      <Nothing title="Silo is not learning from how you work" action={<LinkButton href="/account/model/" icon="settings">Your model</LinkButton>}>
        You switched it off. Switch it on in Your model and what you use most is put first, here and across Silo.
      </Nothing>
    );
  }
  const places = learning.uses.filter((u) => u.learned).flatMap((u) => {
    switch (u.elementKind) {
      case 'object_type': {
        const name = lookup?.typeName(u.elementId, true) ?? u.name;
        return name === null || lookup?.types.get(u.elementId) === undefined ? [] : [{ u, href: typeHref(u.elementId), icon: 'object' as IconName, name }];
      }
      case 'object_set': return u.name === null ? [] : [{ u, href: hrefWith('/explorer/types/', { set: u.elementId }), icon: 'star' as IconName, name: u.name }];
      case 'metric': return u.name === null ? [] : [{ u, href: hrefWith('/ontology/metrics/', { metric: u.elementId }), icon: 'chart' as IconName, name: u.name }];
      case 'page': {
        const where = placeOf(u.elementId);
        return where === undefined || where.place.href === '/' ? [] : [{ u, href: where.place.href, icon: 'more' as IconName, name: trailOf(where).join(' › ') }];
      }
      default: return [];
    }
  }).slice(0, MOST);
  if (places.length === 0) {
    return (
      <Nothing title="Nothing learned yet" action={<LinkButton href="/account/model/" icon="settings">What Silo learns</LinkButton>}>
        As you work, what you open and ask about most is put here, and first across Silo. Only what you used is counted, never what it held.
      </Nothing>
    );
  }
  return (
    <ul className={styles.grid}>
      {places.map((p) => <Place key={`${p.u.elementKind}${p.u.elementId}`} href={p.href} icon={p.icon} name={p.name} line={whyFirst(p.u, p.name)} title={whyFirst(p.u, p.name)} />)}
      <Fill count={places.length} />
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
  const [tab, setTab] = useState<Kind>('recent');
  const switcher = useRef<HTMLDivElement | null>(null);
  const { learning } = useLearning();
  // What they chose before, in this browser; else Most used once Silo has learned something, else Recent.
  const [kept, setKept] = useState<Kind | null | undefined>(undefined);
  useEffect(() => {
    try {
      const was = window.localStorage.getItem(KEY);
      setKept(KINDS.some((k) => k.id === was) ? was as Kind : null);
    } catch {
      setKept(null);
    }
  }, []);
  const learned = learning?.on === true && learning.uses.some((u) => u.learned && u.elementKind !== 'property');
  useEffect(() => {
    if (kept === undefined) return;
    setTab(kept ?? (learned ? 'used' : 'recent'));
  }, [kept, learned]);
  const choose = (next: Kind) => {
    setTab(next);
    setKept(next);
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
        <h2 id="home-quick" className={styles.title}>Continue where you left off</h2>
        <div ref={switcher} role="tablist" aria-label="Continue where you left off" className={styles.switch} onKeyDown={onKeyDown}>
          {KINDS.map((k) => (
            <button key={k.id} type="button" role="tab" id={`quick-tab-${k.id}`} data-kind={k.id} aria-selected={tab === k.id}
              aria-controls="quick-panel" tabIndex={tab === k.id ? 0 : -1} className={styles.switchButton} onClick={() => choose(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
      </div>
      <div id="quick-panel" role="tabpanel" aria-labelledby={`quick-tab-${tab}`} className={styles.panel}>
        {tab === 'used' ? <MostUsed learning={learning} /> : tab === 'recent' ? <Recent /> : tab === 'apps' ? <Apps starred={apps} /> : <Dashboard section={dashboard} />}
      </div>
    </>
  );
}
