'use client';

// Ask is one place (Tommy, 3 December 2026: "ask shouldn't have subpages"): every Ask page shares this frame, the
// person's threads down a rail on the left and, at its foot, their library: answers they saved, their dashboard and the
// checks they keep. The rail can be hidden to give the conversation the width; it steps aside on its own while something
// Ask made is open beside the conversation.

import { useDirectory } from '../../hooks/directory.hook.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { workspaceWords, type ThreadWorkspace } from './workspace.view.ts';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { SearchInput } from '../../components/search.component.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { useStored } from '../../hooks/storage.hook.ts';
import { threadHref } from '../../navigation/links.navigation.ts';
import { ChecksDialog } from './checks.view.tsx';
import styles from './ask.view.module.css';

export type AskPlace = 'threads' | 'views' | 'dashboard';

type ThreadRow = { id: string; title: string; opening?: string | null | undefined; lastActivityAt: string; turnCount: number; aiAgentId: string | null; answering?: boolean | undefined; workspace?: ThreadWorkspace | undefined };

/** Threads by how recently they were used, newest first: today, the last seven days, older. */
export function groupByAge<T extends ThreadRow>(threads: readonly T[]): { label: string; threads: T[] }[] {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const week = startOfDay.getTime() - 6 * 86_400_000;
  const groups: { label: string; threads: T[] }[] = [{ label: 'Today', threads: [] }, { label: 'The last seven days', threads: [] }, { label: 'Older', threads: [] }];
  for (const t of threads) {
    const at = Date.parse(t.lastActivityAt);
    groups[at >= startOfDay.getTime() ? 0 : at >= week ? 1 : 2]!.threads.push(t);
  }
  return groups.filter((g) => g.threads.length > 0);
}

export function AskFrame({ place, threadId, beside, children }: {
  place: AskPlace; threadId?: string | undefined;
  /**
   * What is open beside the conversation: the workspace (ENG-860, a thread's own), what Ask made (the work pane), or the
   * inspector. The rail steps aside for the pane and the inspector; beside the workspace it is folded until opened.
   */
  beside?: 'workspace' | 'pane' | 'inspector' | undefined;
  children: ReactNode;
}) {
  const [shownAlone, setShownAlone] = useStored<boolean>('silo.ask.rail', true);
  const [shownBesideWork, setShownBesideWork] = useStored<boolean>('silo.ask.rail.workspace', false);
  const shown = beside === 'workspace' ? shownBesideWork : shownAlone;
  const setShown = beside === 'workspace' ? setShownBesideWork : setShownAlone;
  return (
    <div className={styles.layout} data-working={beside === 'pane' || beside === 'inspector'} data-beside={beside} data-rail={shown ? 'shown' : 'hidden'}>
      {shown ? <AskRail place={place} threadId={threadId} onHide={() => setShown(false)} /> : (
        <div className={styles.railStrip}>
          <IconButton icon="sidebarExpand" label="Show your threads" onClick={() => setShown(true)} />
          <Link href="/ask/threads/" className={styles.railStripNew} aria-label="New question" title="New question"><Icon name="plus" size={16} /></Link>
        </div>
      )}
      {children}
    </div>
  );
}

function AskRail({ place, threadId, onHide }: { place: AskPlace; threadId: string | undefined; onHide: () => void }) {
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const [checking, setChecking] = useState(false);
  const [answering, setAnswering] = useState(false);
  // Background work (4 Dec 2026): read again every few seconds while a question in one of them is being answered.
  const threads = useQuery('listAskThreads', { query: { ...(search === '' ? {} : { search }), archived: archived ? 'true' : 'false' } },
    { keepPrevious: true, ...(answering ? { refreshMs: 3_000 } : {}) });
  const anyAnswering = (threads.data?.threads ?? []).some((t) => t.answering === true);
  useEffect(() => setAnswering(anyAnswering), [anyAnswering]);
  const groups = groupByAge(threads.data?.threads ?? []);
  const sharedWithMe = useQuery('listSharedAskThreads', {}, { staleMs: 60_000 });
  const people = useDirectory();
  // The page's heading where the page has none of its own (a thread); beside a page with its own, a label.
  const Title = place === 'threads' ? 'h1' : 'p';
  return (
    <nav className={styles.side} aria-label="Your threads">
      {checking ? <ChecksDialog onClose={() => setChecking(false)} /> : null}
      <div className={styles.sideTop}>
        <div className={styles.sideHead}>
          <Title className={styles.sideTitle}><Icon name="ask" size={18} />Ask</Title>
          <IconButton size="sm" icon="sidebarCollapse" label="Hide your threads" onClick={onHide} />
        </div>
        <LinkButton href="/ask/threads/" icon="plus" variant={place === 'threads' && threadId === undefined ? 'secondary' : 'primary'} className={styles.newThread}>New question</LinkButton>
        <SearchInput label="Find one of your threads by its words" value={search} onChange={setSearch} placeholder="Find a thread" />
      </div>
      <div className={styles.sideList}>
        <QueryView query={threads} what="Your threads" isEmpty={(d) => d.threads.length === 0}
          empty={<p className={styles.sideEmpty}>{search !== '' ? 'No thread has those words.' : archived ? 'No archived threads.' : 'Your questions and their answers are kept here.'}</p>}>
          {() => (
            <>
              {groups.map((g) => (
                <div key={g.label} className={styles.group}>
                  <h2 className={styles.groupLabel}>{g.label}</h2>
                  <ul className={styles.threadList}>
                    {g.threads.map((t) => (
                      <li key={t.id}>
                        <Link href={threadHref(t.id) as never} className={styles.threadLink} aria-current={t.id === threadId ? 'page' : undefined}
                          title={`${t.opening ?? t.title} · ${t.workspace === undefined ? (t.turnCount === 1 ? '1 turn' : `${t.turnCount} turns`) : workspaceWords(t.workspace)}${t.aiAgentId !== null ? ' · AI agent' : ''}`}>
                          <span className={styles.threadText}>
                            <span className={styles.threadTitle}>{t.opening ?? t.title}</span>
                            {t.workspace !== undefined && t.workspace.kind !== 'conversation' ? <span className={styles.threadKind}>{workspaceWords(t.workspace)}</span> : null}
                          </span>
                          {t.answering === true ? <span className={styles.threadAnswering} title="Silo is answering a question here"><Spinner size={12} /><span className="visually-hidden">Being answered</span></span> : null}
                          {t.aiAgentId !== null ? <Icon name="agent" size={13} /> : null}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
        </QueryView>
        {(sharedWithMe.data?.threads ?? []).length > 0 ? (
          <div className={styles.group}>
            <h2 className={styles.groupLabel}>Shared with you</h2>
            <ul className={styles.threadList}>
              {sharedWithMe.data!.threads.map((t) => (
                <li key={t.id}>
                  <Link href={hrefWith('/ask/threads/', { shared: t.id }) as never} className={styles.threadLink} title={`${t.title} · shared by ${people.nameOf(t.ownerMembershipId)}`}>
                    <span className={styles.threadText}><span className={styles.threadTitle}>{t.title}</span><span className={styles.threadKind}>From {people.nameOf(t.ownerMembershipId)}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <button type="button" className={styles.archivedToggle} aria-pressed={archived} onClick={() => setArchived(!archived)}>
          {archived ? 'Back to your open threads' : 'Show archived threads'}
        </button>
      </div>
      <div className={styles.sideFoot} role="group" aria-label="Your library">
        <Link href="/ask/views/" className={styles.sideLink} aria-current={place === 'views' ? 'page' : undefined}><Icon name="star" size={15} />Saved answers</Link>
        <Link href="/ask/dashboard/" className={styles.sideLink} aria-current={place === 'dashboard' ? 'page' : undefined}><Icon name="chart" size={15} />Your dashboard</Link>
        <Button variant="ghost" size="sm" icon="check" className={styles.sideLink} onClick={() => setChecking(true)}>Your checks</Button>
      </div>
    </nav>
  );
}
