// Home's Systems card before anything is connected (ENG-855). Tommy, 31 Dec 2026: "a grayed graphic of a farm silo",
// then "include a barn": one quiet drawing in greys, still. A barn with its gambrel roof, hayloft window and braced door,
// and beside it a broad silo with a low domed cap and bands round it, on the ground. Theme colours throughout, so it
// serves light and dark.

import { useId } from 'react';
import styles from './nothingConnected.view.module.css';

/** The silo's bands, drawn as seen from a little above, so they bow downward. */
const BANDS = [58, 72, 86];

export function NothingConnected() {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const round = `url(#${id}-round)`;
  return (
    <div className={styles.nothing}>
      <svg className={styles.art} viewBox="0 0 168 116" aria-hidden="true" focusable="false">
        <defs>
          {/* Shading across the silo, so it reads as round. */}
          <linearGradient id={`${id}-round`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" className={styles.shadeDark} />
            <stop offset="0.38" className={styles.shadeLight} />
            <stop offset="1" className={styles.shadeDark} />
          </linearGradient>
        </defs>

        <ellipse className={styles.shadow} cx="84" cy="106" rx="70" ry="3" />
        <path className={styles.ground} d="M8 106H160" />

        {/* The silo, beside the barn: broad, with a low cap. */}
        <path className={styles.line} fill={round} d="M108 44V104.5Q123 108 138 104.5V44Z" />
        {BANDS.map((y) => <path key={y} className={styles.band} d={`M108 ${y}Q123 ${y + 3.4} 138 ${y}`} />)}
        <path className={styles.line} fill={round} d="M106 45Q106 30 123 29Q140 30 140 45Q123 48.5 106 45Z" />
        <path className={styles.line} fill={round} d="M119.5 29.6V26H126.5V29.6" />

        {/* The barn: its walls, its gambrel roof, the hayloft window and the braced door. */}
        <path className={[styles.line, styles.wall].join(' ')} d="M24 62V106H100V62" />
        <path className={[styles.line, styles.roof].join(' ')} d="M18 64L30 43L62 30L94 43L106 64Z" />
        <path className={styles.trim} d="M30 43H94" />
        <path className={[styles.line, styles.window].join(' ')} d="M55 41H69V53H55Z" />
        <path className={styles.trim} d="M62 41V53M55 47H69" />
        <path className={[styles.line, styles.door].join(' ')} d="M45 106V78H79V106" />
        <path className={styles.trim} d="M62 78V106M45 78L62 106M62 78L45 106M62 78L79 106M79 78L62 106" />
      </svg>
      <p className={styles.title}>Nothing connected yet</p>
      <p className={styles.text}>Silo connects to any system: an app with an API, a database, or files. Each one appears here with how it stands.</p>
    </div>
  );
}
