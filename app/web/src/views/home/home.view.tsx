'use client';

// Home (rebuilt 8 Dec 2026: "polish it all, make it stunning, I want a completely new home page"). One screen that says
// where the organisation stands and what waits on the person, in this order:
// - the greeting, with one sentence that sums up what waits on them, and how the systems stand;
// - a box to ask Silo a question, with questions to try drawn from what Silo's scan found (or the organisation's model);
// - Pick up where you left off (resume.view.tsx), above the cards (ENG-854: Tommy, 31 Dec 2026);
// - Needs you (attention.view.tsx), beside the organisation's measures and its systems (operation.view.tsx); until the
//   organisation is set up, the steps that set it up take the measures' place, or the list's where nothing waits.
// On a wide, tall enough window it is the window's height and the lists scroll inside their cards; smaller, it flows.
// Reading the briefing moves "since last visit" on; within this tab the briefing keeps the marker it opened with, so
// reloading the page does not empty it.

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Icon } from '../../components/icon.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatTime } from '../../utils/format.util.ts';
import { NeedsYou, useAttention, type Attention } from './attention.view.tsx';
import { Live, Measures, Setup, Systems, useEstate, type Estate } from './operation.view.tsx';
import { Resume } from './resume.view.tsx';
import { scanQuestion } from './scan.view.ts';
import styles from './home.view.module.css';

type Briefing = Output<'readBriefing'>;

const SINCE_KEY = 'silo.briefing.since';

function greeting(now = new Date()): string {
  const hour = now.getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

const n = (count: number, one: string, many: string) => `${count.toLocaleString('en-GB')} ${count === 1 ? one : many}`;

/** "A, B and C". */
function list(parts: ReactNode[]): ReactNode {
  return parts.map((p, i) => <span key={i}>{i === 0 ? null : i === parts.length - 1 ? ' and ' : ', '}{p}</span>);
}

/** What waits on the person, in one sentence, its figures marked; or that nothing does, and how the systems stand. */
function Summary({ attention, estate }: { attention: Attention; estate: Estate }) {
  const { counts, entries, reading } = attention;
  const approvals = counts.approvals;
  const work = entries.filter((e) => e.group === 'work').length;
  const found = counts.findings;
  const halted = estate.halted;
  const parts: ReactNode[] = [];
  if (approvals > 0) parts.push(<><strong data-tone="accent">{n(approvals, 'change', 'changes')}</strong> {approvals === 1 ? 'waits' : 'wait'} for your approval</>);
  if (work > 0) parts.push(<><strong data-tone="warn">{n(work, 'piece of work', 'pieces of work')}</strong> {work === 1 ? 'needs' : 'need'} your review</>);
  if (found > 0) parts.push(<>Silo found <strong data-tone="warn">{n(found, 'thing', 'things')}</strong> worth a look</>);
  if (halted > 0) parts.push(<><strong data-tone="danger">{n(halted, 'system has', 'systems have')}</strong> halted</>);
  if (parts.length > 0) return <p className={styles.summary}>{list(parts)}.</p>;
  if (reading) return <p className={styles.summary}>Looking at what waits on you…</p>;
  if (!estate.setUp && estate.steps.some((s) => s.done === true)) {
    const done = estate.steps.filter((s) => s.done === true).length;
    const left = estate.steps.length - done;
    return <p className={styles.summary}>Nothing waits on you. Silo is set up but for <strong data-tone="accent">{left === 1 ? 'one step' : `${left} steps`}</strong>: {done} of {estate.steps.length} done.</p>;
  }
  if (!estate.setUp && estate.steps.some((s) => s.id === 'ask')) return <p className={styles.summary}>Welcome to Silo. Ask about your organisation's records, and this page fills with what needs you.</p>;
  if (!estate.setUp) return <p className={styles.summary}>Welcome to Silo. Connect the systems your organisation runs on, and this page fills with what needs you.</p>;
  return <p className={styles.summary}>Nothing waits on you. {estate.held !== undefined && estate.held.length > 0 ? 'Silo is watching your systems and will say here when something needs you.' : ''}</p>;
}

/**
 * Asks Silo, from Home: the question starts a thread in Ask and is answered there. One box with one job; searching for a
 * record, a file or a page is the header's search (/ or Cmd K), never a second box here. Questions to try: what the scan
 * found, as a person would ask about it; else the organisation's suggested questions.
 */
function HomeAsk() {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState('');
  const canScan = usePermit('listScanFindings').allowed;
  const canSuggest = usePermit('readQuestionSuggestions').allowed;
  const scanned = useQuery('listScanFindings', canScan === true ? { query: { limit: 10 } } : null, { staleMs: 120_000 });
  const suggested = useQuery('readQuestionSuggestions', canSuggest === true ? {} : null, { staleMs: 10 * 60_000 });
  const fromScan = (scanned.data?.findings ?? []).map(scanQuestion);
  const tries = [...new Set(fromScan.length > 0 ? fromScan : (suggested.data?.questions ?? []).map((q) => q.text))].slice(0, 3);
  const ask = (q: string) => router.push((q === '' ? '/ask/threads/' : `/ask/threads/?new=1&q=${encodeURIComponent(q)}`) as never);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask(text.trim());
  };
  return (
    <div className={styles.askBlock}>
      <form className={styles.ask} onSubmit={submit} aria-labelledby={`${id}-label`}>
        <label id={`${id}-label`} htmlFor={id} className="visually-hidden">Ask Silo a question</label>
        <span className={styles.askMark} aria-hidden="true"><Icon name="sparkle" size={18} /></span>
        <input ref={input} id={id} type="text" className={styles.askInput} value={text} onChange={(e) => setText(e.target.value)}
          placeholder="Ask anything about your operation: which suppliers are late, what is at risk, what did we spend…" autoComplete="off" />
        <kbd className={styles.askKey} aria-hidden="true">↵</kbd>
        <button type="submit" className={styles.askButton}><Icon name="send" size={14} />Ask</button>
      </form>
      {tries.length > 0 ? (
        <div className={styles.tries}>
          <span className={styles.triesLabel}>Try</span>
          {tries.map((q) => (
            <button key={q} type="button" className={styles.try} onClick={() => ask(q)} title={q}>
              <span>{q}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Home() {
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
  useEffect(() => {
    document.title = 'Home · Silo';
  }, []);
  usePageContext({
    scope: { kind: 'page', page: 'home' },
    scopeLabel: 'Home',
    status: briefing.data === undefined ? undefined : `Briefing as of ${formatTime(briefing.data.generatedAt)}`,
  });

  const b: Briefing | undefined = briefing.data;
  const attention = useAttention(b);
  const estate = useEstate();
  const organisation = workspace.memberships.find((m) => m.current)?.organisationName;
  const today = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const sinceWords = b === undefined ? null : b.since === null ? 'from the last seven days' : <>since you last looked, <Time value={b.since} /></>;
  // Until the organisation is set up, its steps are the page's main part where nothing waits, else beside the list. Which
  // is decided once both are read, so the page never swaps one layout for the other in front of the person.
  const known = !attention.reading && estate.steps.every((s) => s.settled);
  const setupFirst = !estate.setUp && attention.entries.length === 0;
  return (
    <div className={styles.home}>
      <header className={styles.hero}>
        <div className={styles.heroText}>
          <p className={styles.overline}><span>{today}</span>{organisation !== undefined ? <><span aria-hidden="true">·</span><span>{organisation}</span></> : null}</p>
          <h1 className={styles.greeting}>{greeting()}, {workspace.person.firstName}</h1>
          <Summary attention={attention} estate={estate} />
        </div>
        <Live estate={estate} />
      </header>
      <HomeAsk />
      <Resume briefing={b} />
      {!known ? (
        <div className={styles.main} aria-busy="true" aria-label="Reading what needs you">
          <div className={[styles.card, styles.placeholder].join(' ')} />
          <div className={styles.side}>
            <div className={[styles.card, styles.placeholder].join(' ')} />
            <div className={[styles.card, styles.placeholder].join(' ')} />
          </div>
        </div>
      ) : (
        <div className={styles.main}>
          {setupFirst ? <Setup estate={estate} large /> : <NeedsYou attention={attention} since={sinceWords} />}
          <div className={styles.side}>
            {!estate.setUp && !setupFirst ? <Setup estate={estate} large={false} /> : <Measures estate={estate} />}
            <Systems estate={estate} />
          </div>
        </div>
      )}
    </div>
  );
}
