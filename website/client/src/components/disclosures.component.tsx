'use client';

// The points that open in place (the copy's "(DD)" items; ENG-704, ENG-707). One opens at a time: opening one closes
// the one open before. The list keeps room for its tallest point open, measured at its width now, so opening,
// switching or closing never moves anything below it. Each point is a button that says whether it is open and which
// words it opens; closed words are out of reach of the keyboard and screen readers.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import styles from './disclosures.component.module.css';

export interface Disclosure { title: string; body: string }

// Measured before the browser paints, so the room is there from the first frame; on the server there is nothing to
// measure.
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function Disclosures({ items }: { items: readonly Disclosure[] }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [open, setOpen] = useState<number | null>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);

  useBeforePaint(() => {
    const element = list.current;
    const ruler = measure.current;
    if (element === null || ruler === null) return;
    const fit = () => {
      // Every point closed (its button and its rule), and the tallest point's words beneath one of them.
      const heads = Array.from(element.querySelectorAll<HTMLElement>('[data-head]'));
      const closed = heads.reduce((sum, head) => sum + head.offsetHeight + 1, 1);
      const tallest = Math.max(0, ...Array.from(ruler.children).map((child) => (child as HTMLElement).offsetHeight));
      setRoom(closed + tallest);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [items]);

  return (
    <div className={styles.frame} style={room === undefined ? undefined : { minHeight: room }}>
      <div ref={list} className={styles.list}>
        {items.map((item, i) => {
          const isOpen = open === i;
          return (
            <div key={item.title} className={[styles.item, isOpen ? styles.open : ''].join(' ')}>
              <button type="button" data-head="" id={`${id}-head-${i}`} className={styles.summary} aria-expanded={isOpen}
                aria-controls={`${id}-body-${i}`} onClick={() => setOpen(isOpen ? null : i)}>
                <span>{item.title}</span>
                <span className={styles.mark} aria-hidden="true" />
              </button>
              <div id={`${id}-body-${i}`} role="region" aria-labelledby={`${id}-head-${i}`} className={styles.panel} inert={!isOpen}>
                <div className={styles.clip}><p className={styles.body}>{item.body}</p></div>
              </div>
            </div>
          );
        })}
      </div>
      {/* Every point's words, unseen, at the list's width: the tallest sets the room kept. */}
      <div ref={measure} className={styles.ruler} aria-hidden="true">
        {items.map((item) => <p key={item.title} className={styles.body}>{item.body}</p>)}
      </div>
    </div>
  );
}
