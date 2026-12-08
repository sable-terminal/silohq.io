'use client';

// Ask from anywhere (spec 33.6; D345): a button floating at the bottom right of every page opens
// Ask, as a floating island the person drags where they like, or docked as a panel down the
// right; they switch between the two from its head (kept in this browser, as is where the island
// was left). Ctrl J opens and closes it; its open state is kept per person. A question here
// starts a thread scoped to the page, as references and definitions, never values shown on it,
// and the conversation goes on in Ask's own thread view, compact.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import type { Input } from '../api/client.api.ts';
import { IconButton } from '../components/button.component.tsx';
import { Icon } from '../components/icon.component.tsx';
import { useMutation } from '../data/query.data.ts';
import { threadHref } from '../navigation/links.navigation.ts';
import { areaOf } from '../navigation/places.navigation.ts';
import { Composer, queueQuestion, ThreadView } from '../views/ask/thread.view.tsx';
import { useWorkspace, type AskScope } from './context.shell.tsx';
import styles from './ask.shell.module.css';

const RAIL_PAGES = ['home', 'explorer', 'clones', 'studio', 'ask', 'scenarios', 'governance', 'connect', 'ontology', 'files', 'siloes'] as const;

/** What a question from this page is scoped to: what the page said, else the page's area. */
export function useAskScope(): { scope: AskScope | undefined; label: string } {
  const workspace = useWorkspace();
  const pathname = usePathname();
  if (workspace.page.scope !== undefined) return { scope: workspace.page.scope, label: workspace.page.scopeLabel ?? 'this page' };
  const area = areaOf(pathname);
  const page = (RAIL_PAGES as readonly string[]).includes(area?.id ?? '') ? area!.id as (typeof RAIL_PAGES)[number] : undefined;
  return { scope: page === undefined ? undefined : { kind: 'page', page }, label: area?.label ?? 'this page' };
}

type Mode = 'float' | 'dock';
const MODE_KEY = 'silo.ask.mode';
const SPOT_KEY = 'silo.ask.spot';

/**
 * One Ask, wherever it shows: how it opens (kept in this browser) and the thread open in it, shared
 * by the floating and the docked place, so switching keeps the conversation.
 */
let askState: { mode: Mode; threadId: string | undefined } = { mode: 'float', threadId: undefined };
let modeRead = false;
const askListeners = new Set<() => void>();
function setAskState(patch: Partial<typeof askState>): void {
  askState = { ...askState, ...patch };
  askListeners.forEach((l) => l());
}
function useAskState(): typeof askState {
  const state = useSyncExternalStore((l) => { askListeners.add(l); return () => askListeners.delete(l); }, () => askState, () => askState);
  useEffect(() => {
    if (modeRead) return;
    modeRead = true;
    try {
      if (window.localStorage.getItem(MODE_KEY) === 'dock') setAskState({ mode: 'dock' });
    } catch {
      // A convenience only.
    }
  }, []);
  return state;
}
function setMode(mode: Mode): void {
  setAskState({ mode });
  try {
    window.localStorage.setItem(MODE_KEY, mode);
  } catch {
    // A convenience only.
  }
}

/** Ask's conversation: a question here starts a thread scoped to the page; later ones go on in it. */
function AskBody({ threadId, setThreadId }: { threadId: string | undefined; setThreadId: (id: string | undefined) => void }) {
  const workspace = useWorkspace();
  const { scope, label } = useAskScope();
  const [first, setFirst] = useState<string | undefined>(undefined);
  const create = useMutation('createAskThread');

  // A question sent from search's last entry.
  useEffect(() => {
    if (workspace.pendingQuestion === undefined) return;
    const pending = workspace.takePendingQuestion();
    if (pending !== undefined) {
      setThreadId(undefined);
      setFirst(pending);
    }
  }, [workspace, setThreadId]);

  const start = async (body: Input<'startAskTurn'>['body']) => {
    const thread = await create.run({ body: { ...(scope === undefined ? {} : { scope }) } });
    if (!thread.ok) return false;
    // The thread's view asks it, so its work shows as it happens (D344).
    queueQuestion(thread.data.id, body);
    setThreadId(thread.data.id);
    setFirst(undefined);
    return true;
  };

  if (threadId !== undefined) {
    return (
      <div className={styles.body}>
        <p className={styles.scope}><Link href={threadHref(threadId) as never}>Open this thread in Ask</Link></p>
        <ThreadView threadId={threadId} compact />
      </div>
    );
  }
  return (
    <div className={[styles.body, styles.bodyStart].join(' ')}>
      <span className={styles.hello} aria-hidden="true"><Icon name="sparkle" size={20} /></span>
      <p className={styles.helloTitle}>Ask about {label}</p>
      <p className={styles.note}>Answers say where every figure came from. Only references to this page cross into the question, never the values shown on it.</p>
      <Composer key={first ?? 'blank'} onAsk={start} pending={create.pending} blocked={create.blocked} error={create.error}
        initial={first} placeholder={`Ask about ${label}`} />
    </div>
  );
}

/** The island's head drags it; where it was left is kept, held inside the window. */
function useIsland(open: boolean) {
  const ref = useRef<HTMLElement | null>(null);
  const spot = useRef<{ left: number; top: number } | undefined>(undefined);
  const place = useCallback((left: number, top: number) => {
    const el = ref.current;
    if (el === null) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - w - 8));
    const y = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - h - 8));
    spot.current = { left: x, top: y };
    el.style.setProperty('--island-left', `${x}px`);
    el.style.setProperty('--island-top', `${y}px`);
  }, []);
  useEffect(() => {
    if (!open || ref.current === null) return undefined;
    let kept: { left: number; top: number } | undefined;
    try {
      const raw = window.localStorage.getItem(SPOT_KEY);
      kept = raw === null ? undefined : JSON.parse(raw) as { left: number; top: number };
    } catch {
      kept = undefined;
    }
    const el = ref.current;
    place(kept?.left ?? window.innerWidth - el.offsetWidth - 88, kept?.top ?? window.innerHeight - el.offsetHeight - 56);
    const onResize = () => spot.current !== undefined && place(spot.current.left, spot.current.top);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, place]);
  const onDragStart = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button, a') !== null || spot.current === undefined) return;
    const from = { x: event.clientX, y: event.clientY, ...spot.current };
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => place(from.left + e.clientX - from.x, from.top + e.clientY - from.y);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      try {
        window.localStorage.setItem(SPOT_KEY, JSON.stringify(spot.current));
      } catch {
        // A convenience only.
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
  };
  return { ref, onDragStart };
}

/** The floating button, and Ask open as an island or docked. Rendered once by the frame. */
export function AskLauncher({ docked }: { docked: boolean }) {
  const workspace = useWorkspace();
  const pathname = usePathname();
  // On Ask's own pages Ask is the page: no second one floats over it.
  const onAsk = pathname.startsWith('/ask/');
  const open = workspace.preferences.askPanelOpen && !onAsk;
  const { mode, threadId } = useAskState();
  const setThreadId = useCallback((id: string | undefined) => setAskState({ threadId: id }), []);
  const island = useIsland(open && mode === 'float');
  const close = () => workspace.setPreferences({ askPanelOpen: false });
  const head = (dragging: boolean) => (
    <div className={styles.head} onPointerDown={dragging ? island.onDragStart : undefined} data-drag={dragging ? '' : undefined}>
      <span className={styles.title}><Icon name="sparkle" size={15} />Ask</span>
      <span className={styles.headActions}>
        {threadId !== undefined ? <IconButton label="A new question" icon="plus" size="sm" onClick={() => setThreadId(undefined)} /> : null}
        {mode === 'float'
          ? <IconButton label="Dock to the side" icon="panelRight" size="sm" onClick={() => setMode('dock')} />
          : <IconButton label="Float as an island" icon="external" size="sm" onClick={() => setMode('float')} />}
        <IconButton label="Close Ask" icon="close" size="sm" shortcut="Ctrl J" onClick={close} />
      </span>
    </div>
  );

  // Docked: the frame places this in its row, beside the page.
  if (docked) {
    if (!open || mode !== 'dock') return null;
    return (
      <aside className={styles.dock} aria-label="Ask">
        {head(false)}
        <AskBody threadId={threadId} setThreadId={setThreadId} />
      </aside>
    );
  }
  if (open && mode === 'dock') return null;
  if (onAsk) return null;
  if (!open) {
    // Home has its own box to ask in: no button floats over its last cards (Ctrl J still opens Ask there).
    if (pathname === '/') return null;
    return (
      <button type="button" className={styles.fab} aria-label="Ask (Ctrl J)" title="Ask (Ctrl J)" aria-keyshortcuts="Control+J"
        onClick={() => workspace.setPreferences({ askPanelOpen: true })}>
        <Icon name="sparkle" size={22} />
      </button>
    );
  }
  return (
    <aside ref={island.ref} className={styles.island} aria-label="Ask">
      {head(true)}
      <AskBody threadId={threadId} setThreadId={setThreadId} />
    </aside>
  );
}
