// Silo's "nothing here yet" image (ENG-855, ENG-856; Tommy, 31 Dec 2026: a greyed farm silo, "include a barn", "make it
// better and then use it as our nothing here yet image"). A small farm in greys, still: a barn with its cupola and
// weathervane, boards, hayloft and sliding doors; its silo beside it with a ladder; a tree, a fence, hills behind, grass
// and a pair of birds. Theme colours throughout, so the one drawing serves light and dark. Decoration only: the words
// beside it say what is empty.

import { useId } from 'react';
import styles from './nothingYet.component.module.css';

const BOARDS = [68, 74, 80, 108, 114, 120];
const SILO_BANDS = [60, 74, 88];
const RUNGS = Array.from({ length: 10 }, (_, i) => 56 + i * 5);

export function NothingYet({ className }: { className?: string | undefined }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const round = `url(#${id}-round)`;
  return (
    <svg className={[styles.art, className].filter(Boolean).join(' ')} viewBox="0 0 200 124" aria-hidden="true" focusable="false">
      <defs>
        {/* Shading across the silo, so it reads as round. */}
        <linearGradient id={`${id}-round`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" className={styles.shadeDark} />
          <stop offset="0.38" className={styles.shadeLight} />
          <stop offset="1" className={styles.shadeDark} />
        </linearGradient>
      </defs>

      {/* Behind: the hills and two birds. */}
      <path className={styles.hill} d="M0 96C24 84 46 82 70 90C92 97 108 80 134 78C158 76 176 86 200 88V104H0Z" />
      <path className={styles.trim} d="M38 30q3 -3 6 0q3 -3 6 0M55 39q2.2 -2.2 4.4 0q2.2 -2.2 4.4 0" />

      {/* The ground, and the shadows on it. */}
      <ellipse className={styles.shadow} cx="96" cy="104.5" rx="40" ry="2.6" />
      <ellipse className={styles.shadow} cx="152" cy="104.5" rx="17" ry="2.2" />
      <path className={styles.ground} d="M4 104H196" />

      {/* The tree. */}
      <path className={styles.trunk} d="M31 104V86" />
      <path className={[styles.line, styles.tree].join(' ')} d="M19 88C12 86 12 76 19 74C19 66 28 62 33 67C39 63 47 69 44 76C50 79 48 89 41 88Z" />

      {/* The silo: body and bands, low cap with its vent, and its ladder. */}
      <path className={styles.line} fill={round} d="M138 46V102.5Q150 106 162 102.5V46Z" />
      {SILO_BANDS.map((y) => <path key={y} className={styles.band} d={`M138 ${y}Q150 ${y + 2.8} 162 ${y}`} />)}
      <path className={styles.line} fill={round} d="M136 47Q136 33 150 32Q164 33 164 47Q150 50 136 47Z" />
      <path className={styles.trim} d="M150 32.3Q146.5 40 147.2 48.6M150 32.3Q153.5 40 152.8 48.6" />
      <path className={styles.line} fill={round} d="M147 32.6V29H153V32.6" />
      <path className={styles.ladder} d="M165 52V104M168 52V104" />
      {RUNGS.map((y) => <path key={y} className={styles.rung} d={`M165 ${y}H168`} />)}

      {/* The barn: walls and boards, roof with its break, cupola and vane. */}
      <path className={[styles.line, styles.wall].join(' ')} d="M62 64V104H126V64" />
      {BOARDS.map((x) => <path key={x} className={styles.board} d={`M${x} 66V103.4`} />)}
      <path className={[styles.line, styles.roof].join(' ')} d="M56 66L67 46L94 34L121 46L132 66Z" />
      <path className={styles.trim} d="M67 46H121M61.6 56.4H126.4" />
      <path className={[styles.line, styles.wall].join(' ')} d="M89 35V27.5H99V35" />
      <path className={styles.trim} d="M91.5 30H96.5M91.5 32.5H96.5" />
      <path className={[styles.line, styles.roof].join(' ')} d="M87 28L94 22.5L101 28Z" />
      <path className={styles.trim} d="M94 22.5V15.5M90 17H98M96.4 15.4L98 17L96.4 18.6" />

      {/* The hayloft, the windows and the sliding doors on their track. */}
      <path className={[styles.line, styles.door].join(' ')} d="M88 44H100V56H88Z" />
      <path className={styles.trim} d="M88 44L100 56M100 44L88 56" />
      <path className={[styles.line, styles.door].join(' ')} d="M66 78H74V86H66ZM114 78H122V86H114Z" />
      <path className={styles.trim} d="M70 78V86M66 82H74M118 78V86M114 82H122" />
      <path className={styles.trim} d="M77 73.5H111" />
      <path className={[styles.line, styles.door].join(' ')} d="M80 104V76H108V104" />
      <path className={styles.trim} d="M94 76V104M80 76L94 104M94 76L80 104M94 76L108 104M108 76L94 104" />

      {/* The fence, and grass along the ground. */}
      <path className={styles.line} d="M175 92V104M185 91V104M195 92V104" fill="none" />
      <path className={styles.trim} d="M172 95.5H197M172 100H197" />
      <path className={styles.trim} d="M45 104l1.5 -4l1.5 4M51 104l1.2 -3l1.2 3M131 104l1.4 -3.6l1.4 3.6M56 104l1.2 -3l1.2 3" />
    </svg>
  );
}
