'use client';

// Pick up where you left off, on Home (rebuilt 8 Dec 2026): one row of cards under a small switch.
// - Most used (their own model, stage 4): the types, sets, metrics and pages they use most lately, each saying why; first
//   when Silo has learned something and they have not chosen another.
// - Recent: the questions they asked and the work they did lately, newest first, each opening where it was left.
// - Apps: the apps they starred, then the organisation's other published apps, newest first.
// - Dashboard: the saved views they favourited onto their dashboard.
// The choice is remembered in this browser (a convenience only).

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { usePermit, useQuery } from '../../data/query.data.ts';
import { useLearning, whyFirst, whyShort, type Learning } from '../../hooks/learning.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { appHref, threadHref, typeHref } from '../../navigation/links.navigation.ts';
import { placeOf, trailOf } from '../../navigation/places.navigation.ts';
import { formatTime } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { runLabel } from '../work/kit.view.ts';
import { runHref } from '../work/runs.view.tsx';
import styles from './home.view.module.css';

type Briefing = Output<'readBriefing'>;
type Kind = 'used' | 'recent' | 'apps' | 'dashboard';
const KINDS: readonly { id: Kind; label: string }[] = [
  { id: 'used', label: 'Most used' }, { id: 'recent', label: 'Recent' }, { id: 'apps', label: 'Apps' }, { id: 'dashboard', label: 'Dashboard' },
];
const KEY = 'silo.home.quick';
/** Cards a tab offers at most (as many as fit are shown). */
const MOST = 12;

interface Card { key: string; href: string; icon: IconName; name: string; line: string; title?: string | undefined; starred?: boolean }

/** Cards at least this wide, this far apart: as many as fit in one row are shown, the last opening the rest. */
const CARD_MIN = 216;
const CARD_GAP = 12;

/** How many cards fit across the element, measured as it is laid out. */
function useFit(): [(el: HTMLUListElement | null) => void, number] {
  const [fit, setFit] = useState(4);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLUListElement | null) => {
    observer.current?.disconnect();
    if (el === null) return;
    const measure = () => setFit(Math.max(1, Math.floor((el.clientWidth + CARD_GAP) / (CARD_MIN + CARD_GAP))));
    measure();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
  }, []);
  return [ref, fit];
}

/** The cards, as many as fit; where there are more, the last place opens where they all are. */
function Cards({ cards, more, always = false }: { cards: Card[]; more: { href: string; label: string }; always?: boolean }) {
  const [ref, fit] = useFit();
  // More than fit: the last place shown opens the rest, so nothing is cut off at the edge.
  const overflow = cards.length > fit || always;
  const shown = overflow ? cards.slice(0, Math.max(0, fit - 1)) : cards;
  const rest = overflow ? more : undefined;
  return (
    <ul className={styles.cards} ref={ref}>
      {shown.map((c) => (
        <li key={c.key}>
          <Link href={c.href as never} className={styles.resumeCard} title={c.title ?? c.name}>
            <span className={styles.resumeIcon} aria-hidden="true">
              <Icon name={c.icon} size={16} />
              {c.starred === true ? <span className={styles.star}><Icon name="star" size={9} /></span> : null}
            </span>
            <span className={styles.resumeText}>
              <span className={styles.resumeName}>{c.name}</span>
              <span className={styles.resumeLine}>{c.line}</span>
            </span>
          </Link>
        </li>
      ))}
      {rest !== undefined ? (
        <li>
          <Link href={rest.href as never} className={[styles.resumeCard, styles.resumeMore].join(' ')}>
            <span className={styles.resumeText}><span className={styles.resumeName}>{rest.label}</span></span>
            <Icon name="arrowRight" size={14} />
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

function Nothing({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className={styles.resumeNothing}><p>{children}</p>{action}</div>;
}

/** The questions asked and the work done lately, newest first. */
function Recent() {
  const canWork = usePermit('listWorkRuns').allowed;
  const threads = useQuery('listAskThreads', { query: { archived: 'false', limit: MOST } }, { staleMs: 60_000 });
  const runs = useQuery('listWorkRuns', canWork === true ? { query: { limit: MOST } } : null, { staleMs: 60_000 });
  if (threads.data === undefined) return <p className={styles.quiet}>{threads.status === 'error' ? 'Your recent questions could not be read.' : 'Reading what you did lately…'}</p>;
  const cards: (Card & { at: string })[] = [
    ...threads.data.threads.map((t) => ({
      key: `t${t.id}`, href: threadHref(t.id), icon: (t.aiAgentId !== null ? 'agent' : 'ask') as IconName, name: t.opening ?? t.title,
      line: `Question · ${formatTime(t.lastActivityAt)}`, at: t.lastActivityAt,
    })),
    ...(runs.data?.runs ?? []).filter((r) => r.purpose === 'work').map((r) => {
      const label = runLabel(r);
      return {
        key: `r${r.id}`, href: runHref(r.id), icon: 'work' as IconName, name: r.skillName,
        line: `${label ?? 'Work'} · ${formatTime(r.finishedAt ?? r.createdAt)}`, at: r.finishedAt ?? r.createdAt,
      };
    }),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MOST);
  if (cards.length === 0) {
    return (
      <Nothing action={<LinkButton size="sm" variant="primary" icon="ask" href="/ask/threads/">Ask a question</LinkButton>}>
        The questions you ask and the work you do are kept here, to pick up where you left off.
      </Nothing>
    );
  }
  return <Cards cards={cards} more={{ href: '/ask/threads/', label: 'All your questions' }} />;
}

function Apps({ starred }: { starred: Briefing['apps'] }) {
  const canList = usePermit('listApps').allowed;
  const canMake = usePermit('createApp').allowed === true;
  const published = useQuery('listApps', canList === false ? null : { query: { filter: 'published', limit: 200 } }, { staleMs: 60_000 });
  const mine = starred.status === 'ok' ? starred.items : [];
  const ids = new Set(mine.map((a) => a.appId));
  const others = (published.data?.apps ?? []).filter((a) => a.kind === 'app' && !ids.has(a.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const all: Card[] = [
    ...mine.map((a) => ({ key: a.appId, href: appHref(a.appId), icon: 'studio' as IconName, name: a.name, line: 'Starred', starred: true })),
    ...others.map((a) => ({ key: a.id, href: appHref(a.id), icon: 'studio' as IconName, name: a.name, line: a.description ?? 'Published app', title: a.description ?? undefined })),
  ];
  if (all.length === 0) {
    return (
      <Nothing action={canMake ? <LinkButton size="sm" href="/studio/apps/?new=1" variant="primary" icon="plus">Create an app</LinkButton> : undefined}>
        No apps yet. Apps published to your organisation appear here, the ones you star first.
      </Nothing>
    );
  }
  return <Cards cards={all.slice(0, MOST)} more={{ href: '/studio/apps/', label: `All ${all.length} apps` }} always={all.length > MOST} />;
}

/** What they use most lately (their own model, stage 4): each opening where it was used, saying why it is here. */
function MostUsed({ learning }: { learning: Learning | undefined }) {
  const { lookup } = useVocabulary();
  if (learning === undefined) return <p className={styles.quiet}>Reading what you use most…</p>;
  if (!learning.on) {
    return (
      <Nothing action={<LinkButton size="sm" href="/account/model/" icon="settings">Your model</LinkButton>}>
        Silo is not learning from how you work: you switched it off. Switch it on and what you use most is put first, here and across Silo.
      </Nothing>
    );
  }
  const cards = learning.uses.filter((u) => u.learned).flatMap((u): Card[] => {
    const why = (name: string) => whyFirst(u, name);
    const line = whyShort(u);
    switch (u.elementKind) {
      case 'object_type': {
        const name = lookup?.typeName(u.elementId, true) ?? u.name;
        return name === null || lookup?.types.get(u.elementId) === undefined ? [] : [{ key: `t${u.elementId}`, href: typeHref(u.elementId), icon: 'object', name, line, title: why(name) }];
      }
      case 'object_set': return u.name === null ? [] : [{ key: `s${u.elementId}`, href: hrefWith('/explorer/types/', { set: u.elementId }), icon: 'star', name: u.name, line, title: why(u.name) }];
      case 'metric': return u.name === null ? [] : [{ key: `m${u.elementId}`, href: hrefWith('/ontology/metrics/', { metric: u.elementId }), icon: 'chart', name: u.name, line, title: why(u.name) }];
      case 'page': {
        const where = placeOf(u.elementId);
        if (where === undefined || where.place.href === '/') return [];
        const name = trailOf(where).join(' › ');
        const icon: IconName = where.place.icon ?? (where.kind === 'section' ? where.area.icon : where.kind === 'settings' ? 'settings' : 'user');
        return [{ key: `p${u.elementId}`, href: where.place.href, icon, name, line, title: why(name) }];
      }
      default: return [];
    }
  }).slice(0, MOST);
  if (cards.length === 0) {
    return (
      <Nothing action={<LinkButton size="sm" href="/account/model/" icon="settings">What Silo learns</LinkButton>}>
        Nothing learned yet. As you work, what you open and ask about most is put here, and first across Silo. Only what you used is counted, never what it held.
      </Nothing>
    );
  }
  return <Cards cards={cards} more={{ href: '/account/model/', label: 'All Silo has learned' }} />;
}

function Dashboard({ section }: { section: Briefing['dashboard'] }) {
  if (section.status === 'unavailable') return <Nothing>Your dashboard could not be read: {section.reason}</Nothing>;
  if (section.items.length === 0) {
    return (
      <Nothing action={<LinkButton size="sm" href="/ask/views/" icon="star">Your saved answers</LinkButton>}>
        Nothing on your dashboard. Favourite a saved answer in Explore or Ask and it appears here, run again each time you open it.
      </Nothing>
    );
  }
  const cards: Card[] = section.items.slice(0, MOST).map((t) => ({
    key: t.tileId, href: '/ask/dashboard/', icon: 'chart', name: t.name, line: t.lastRunAt === null ? 'Not run yet' : `Last run ${formatTime(t.lastRunAt)}`,
  }));
  return <Cards cards={cards} more={{ href: '/ask/dashboard/', label: 'The whole dashboard' }} always={section.more || section.items.length > MOST} />;
}

export function Resume({ briefing }: { briefing: Briefing | undefined }) {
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
    <section className={styles.resume} aria-labelledby="home-resume">
      <div className={styles.resumeHead}>
        <h2 id="home-resume" className={styles.sectionLabel}>Pick up where you left off</h2>
        <div ref={switcher} role="tablist" aria-label="Continue where you left off" className={styles.switch} onKeyDown={onKeyDown}>
          {KINDS.map((k) => (
            <button key={k.id} type="button" role="tab" id={`quick-tab-${k.id}`} data-kind={k.id} aria-selected={tab === k.id}
              aria-controls="quick-panel" tabIndex={tab === k.id ? 0 : -1} className={styles.switchButton} onClick={() => choose(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
      </div>
      <div id="quick-panel" role="tabpanel" aria-labelledby={`quick-tab-${tab}`} className={styles.resumeBody}>
        {tab === 'used' ? <MostUsed learning={learning} />
          : tab === 'recent' ? <Recent />
            : briefing === undefined ? <p className={styles.quiet}>Reading…</p>
              : tab === 'apps' ? <Apps starred={briefing.apps} /> : <Dashboard section={briefing.dashboard} />}
      </div>
    </section>
  );
}
