'use client';

// The split screen (D346): any page opened beside the one in view, each running on its own (the
// second is the same Silo in a frame, so its address, filters and state are its own), the line
// between them dragged to share the width. Opened from the header (this page again, a shortcut,
// or any area) or from a shortcut's "Open beside". The pane's head names the page it shows, and
// opens it here, swaps the two, or closes the pane. How the width is shared is kept in this
// browser. Silo's pages may be framed by Silo's own pages only (frame-ancestors 'self').

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { IconButton } from '../components/button.component.tsx';
import { Icon } from '../components/icon.component.tsx';
import { Popover } from '../components/popover.component.tsx';
import { useQuery } from '../data/query.data.ts';
import { AREAS } from '../navigation/areas.navigation.ts';
import { areaOf } from '../navigation/places.navigation.ts';
import { useListedPlace } from './listed.shell.ts';
import styles from './split.shell.module.css';

/** The page open beside, shared by every part of the frame that opens or shows it. */
let besideHref: string | undefined;
const listeners = new Set<() => void>();
export function openBeside(href: string | undefined): void {
  besideHref = href;
  listeners.forEach((l) => l());
}
export function useBeside(): string | undefined {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => besideHref, () => undefined);
}

/** A page in a frame: the split screen's second page shows the page alone, without the frame around it. */
export const inPane = (): boolean => typeof window !== 'undefined' && window.self !== window.top;

const RATIO_KEY = 'silo.split.ratio';

/** The address of the page in view, as it would be opened beside. */
function useHere(): string {
  const pathname = usePathname();
  const params = useSearchParams();
  const query = params.toString();
  return `${pathname}${query === '' ? '' : `?${query}`}`;
}

/** The header's control: open a page beside this one. */
export function SplitButton() {
  const here = useHere();
  const beside = useBeside();
  const shortcuts = useQuery('listShortcuts', {}, { staleMs: 5 * 60_000 });
  const listed = useListedPlace();
  if (beside !== undefined) {
    return <IconButton label="Split screen is on: close the page beside" icon="panelRight" aria-pressed className={styles.on} onClick={() => openBeside(undefined)} />;
  }
  return (
    <Popover label="Open a page beside this one" side="bottom" align="end" renderTrigger={(props) => (
      <IconButton {...props} label="Split screen: open a page beside this one" icon="panelRight" />
    )}>
      {(close) => {
        const pick = (href: string) => { openBeside(href); close(); };
        return (
          <div className={styles.picker}>
            <p className={styles.pickerTitle}>Open beside this page</p>
            <button type="button" className={styles.pick} onClick={() => pick(here)}><Icon name="copy" size={15} />This page, again</button>
            {(shortcuts.data?.shortcuts.length ?? 0) > 0 ? (
              <>
                <p className={styles.pickerLabel}>Your shortcuts</p>
                {shortcuts.data!.shortcuts.map((s) => (
                  <button key={s.id} type="button" className={styles.pick} onClick={() => pick(s.href)}>
                    <Icon name={areaOf(s.href.split('?')[0]!)?.icon ?? 'link'} size={15} />{s.label}
                  </button>
                ))}
              </>
            ) : null}
            <p className={styles.pickerLabel}>Areas</p>
            <div className={styles.areas}>
              {AREAS.filter(listed).map((a) => (
                <button key={a.id} type="button" className={styles.pick} onClick={() => pick(a.href)}><Icon name={a.icon} size={15} />{a.label}</button>
              ))}
            </div>
          </div>
        );
      }}
    </Popover>
  );
}

/** The page beside, and the line that shares the width; placed by the frame after the page. */
export function SplitPane({ row }: { row: React.RefObject<HTMLElement | null> }) {
  const router = useRouter();
  const here = useHere();
  const href = useBeside();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [shown, setShown] = useState<{ href: string; title: string }>({ href: href ?? '', title: '' });

  // The share of the width, kept in this browser; set on the row as a property its styles read.
  const setRatio = (ratio: number) => {
    const clamped = Math.min(0.75, Math.max(0.25, ratio));
    row.current?.style.setProperty('--split-pane', `${(clamped * 100).toFixed(1)}%`);
    return clamped;
  };
  useEffect(() => {
    if (href === undefined) return;
    let ratio = 0.5;
    try {
      ratio = Number(window.localStorage.getItem(RATIO_KEY) ?? '0.5') || 0.5;
    } catch {
      ratio = 0.5;
    }
    setRatio(ratio);
  }, [href]);

  // What the pane shows now: its own address and title, as the person moves about in it.
  useEffect(() => {
    if (href === undefined) return undefined;
    setShown({ href, title: '' });
    const read = () => {
      try {
        const win = frame.current?.contentWindow;
        if (win === null || win === undefined) return;
        const at = `${win.location.pathname}${win.location.search}`;
        const title = win.document.title.replace(/ · Silo$/, '');
        setShown((was) => (was.href === at && was.title === title ? was : { href: at, title }));
      } catch {
        // Not readable until it has loaded.
      }
    };
    const timer = setInterval(read, 700);
    return () => clearInterval(timer);
  }, [href]);

  if (href === undefined) return null;
  const onDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = row.current?.getBoundingClientRect();
    if (box === undefined) return;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    document.body.dataset['splitting'] = '';
    let ratio = 0.5;
    const move = (e: PointerEvent) => { ratio = setRatio((box.right - e.clientX) / box.width); };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      delete document.body.dataset['splitting'];
      try {
        window.localStorage.setItem(RATIO_KEY, String(ratio));
      } catch {
        // A convenience only.
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
  };
  return (
    <>
      <div className={styles.divider} role="separator" aria-orientation="vertical" aria-label="Share the width between the two pages" onPointerDown={onDrag}
        onDoubleClick={() => { setRatio(0.5); try { window.localStorage.setItem(RATIO_KEY, '0.5'); } catch { /* A convenience only. */ } }}>
        <span className={styles.grip} aria-hidden="true" />
      </div>
      <section className={styles.pane} aria-label={`Beside: ${shown.title || 'a page'}`}>
        <div className={styles.paneHead}>
          <Icon name={areaOf(shown.href.split('?')[0] ?? '')?.icon ?? 'link'} size={15} />
          <span className={styles.paneTitle}>{shown.title || 'Opening…'}</span>
          <span className={styles.paneTools}>
            <IconButton label="Open it here" icon="arrowLeft" size="sm" onClick={() => { router.push(shown.href as never); openBeside(undefined); }} />
            <IconButton label="Swap the two pages" icon="swap" size="sm" onClick={() => { const there = shown.href; openBeside(here); router.push(there as never); }} />
            <IconButton label="Close the page beside" icon="close" size="sm" onClick={() => openBeside(undefined)} />
          </span>
        </div>
        <iframe ref={frame} key={href} src={href} title={`Beside: ${shown.title || 'a page'}`} className={styles.frame} />
      </section>
    </>
  );
}
