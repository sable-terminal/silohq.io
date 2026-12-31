// Home's Systems card before anything is connected (ENG-855). Tommy, 31 Dec 2026: "its too much maybe a grayed graphic of a
// farm silo". One quiet drawing in greys, still: a farm silo, its domed cap and vent, the bands round it, a ladder up its
// side and a door at its foot, standing on the ground. Theme colours throughout, so it serves light and dark.

import { useId } from 'react';
import styles from './nothingConnected.view.module.css';

/** The bands round the body, drawn as seen from a little above, so they bow downward. */
const BANDS = [58, 74, 90];
/** The ladder's rungs. */
const RUNGS = Array.from({ length: 11 }, (_, i) => 48 + i * 6);

export function NothingConnected() {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <div className={styles.nothing}>
      <svg className={styles.art} viewBox="0 0 120 128" aria-hidden="true" focusable="false">
        <defs>
          {/* Shading across the body, so it reads as round. */}
          <linearGradient id={`${id}-round`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" className={styles.shadeDark} />
            <stop offset="0.38" className={styles.shadeLight} />
            <stop offset="1" className={styles.shadeDark} />
          </linearGradient>
        </defs>

        <ellipse className={styles.shadow} cx="60" cy="114" rx="36" ry="3.2" />
        <path className={styles.ground} d="M14 114H106" />

        {/* The body, its foot bowed as the bands are. */}
        <path className={styles.line} fill={`url(#${id}-round)`} d="M38 42V112Q60 117 82 112V42Z" />
        {BANDS.map((y) => <path key={y} className={styles.band} d={`M38 ${y}Q60 ${y + 5} 82 ${y}`} />)}

        {/* The domed cap and its vent. */}
        <path className={styles.line} fill={`url(#${id}-round)`} d="M36 43Q36 22 60 20Q84 22 84 43Q60 48 36 43Z" />
        <path className={styles.line} fill={`url(#${id}-round)`} d="M55 21V15.5H65V21" />
        <path className={styles.line} fill={`url(#${id}-round)`} d="M53 16Q60 11 67 16Z" />

        {/* The ladder up its right side. */}
        <path className={styles.ladder} d="M71 46V113.5M77 45V112.8" />
        {RUNGS.map((y) => <path key={y} className={styles.rung} d={`M71 ${y}H77`} />)}

        {/* The door at its foot. */}
        <path className={styles.line} d="M45 113.6V98.5Q45 96 47.5 96H53.5Q56 96 56 98.5V114.6" fill="none" />
      </svg>
      <p className={styles.title}>Nothing connected yet</p>
      <p className={styles.text}>Silo connects to any system: an app with an API, a database, or files. Each one appears here with how it stands.</p>
    </div>
  );
}
