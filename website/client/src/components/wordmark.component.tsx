// "Silo." in the brand's lettering, as the app draws it (app/web/src/components/brand.component.tsx): the letters take
// the colour of the text around them, the dots are the brand's violet (--brand-dot), glowing in that same violet as the
// "Let's talk" button's shadow does (ENG-705). The glow is measured against each dot's own size, so the i's dot (drawn scaled) and the full stop
// glow alike.

import { useId } from 'react';
import styles from './wordmark.component.module.css';

const S = 'M52.58 1.8Q32.27 1.8 20.2 -7.58Q8.12 -16.95 7.42 -34.22H27.97Q28.67 -25 35.62 -20.51Q42.58 -16.02 52.42 -16.02Q62.73 -16.02 69.26 -20.66Q75.78 -25.31 75.78 -32.81Q75.78 -39.61 70 -43.09Q64.22 -46.56 54.77 -48.98L41.56 -52.42Q26.95 -56.17 18.79 -63.75Q10.62 -71.33 10.62 -83.67Q10.62 -93.98 16.17 -101.68Q21.72 -109.38 31.33 -113.67Q40.94 -117.97 53.12 -117.97Q65.55 -117.97 74.88 -113.67Q84.22 -109.38 89.53 -101.8Q94.84 -94.22 95.08 -84.53H74.84Q74.06 -91.95 68.16 -96.09Q62.27 -100.23 52.81 -100.23Q42.97 -100.23 37.34 -95.9Q31.72 -91.56 31.72 -84.92Q31.72 -80 34.73 -76.91Q37.73 -73.83 42.3 -71.95Q46.88 -70.08 51.56 -68.91L62.42 -66.09Q71.02 -63.98 78.87 -60.04Q86.72 -56.09 91.68 -49.45Q96.64 -42.81 96.64 -32.66Q96.64 -22.42 91.41 -14.65Q86.17 -6.88 76.33 -2.54Q66.48 1.8 52.58 1.8Z';
const STEM = 'M17.629,26.584l2.391,0.127v3.353h-9.977v-3.187l1.384-0.125c0.754-0.086,1.215-0.336,1.215-1.342V13.756 c0-0.926-0.252-1.219-1.049-1.219l-1.466-0.082V8.976h7.502V26.584z';
const DOT = 'M14.696,0c1.845,0,3.187,1.387,3.187,3.146 c0,1.763-1.342,3.062-3.229,3.062c-1.927,0-3.187-1.301-3.187-3.062C11.467,1.386,12.727,0,14.696,0z';
const LO = 'M193.42 -116.41V0H173.11V-116.41Z M252.88 1.8Q240.14 1.8 230.77 -3.87Q221.39 -9.53 216.28 -19.650Q211.16 -29.77 211.16 -43.2Q211.16 -56.8 216.28 -66.99Q221.39 -77.19 230.77 -82.81Q240.14 -88.44 252.88 -88.44Q265.61 -88.44 274.99 -82.81Q284.36 -77.19 289.52 -66.99Q294.67 -56.8 294.67 -43.2Q294.67 -29.77 289.52 -19.65Q284.36 -9.53 274.99 -3.87Q265.61 1.8 252.88 1.8ZM252.88 -14.69Q259.99 -14.69 264.67 -18.52Q269.36 -22.34 271.71 -28.83Q274.05 -35.31 274.05 -43.28Q274.05 -51.33 271.71 -57.81Q269.36 -64.3 264.67 -68.12Q259.99 -71.95 252.88 -71.95Q245.85 -71.95 241.16 -68.12Q236.47 -64.3 234.17 -57.81Q231.86 -51.33 231.86 -43.28Q231.86 -35.31 234.17 -28.83Q236.47 -22.34 241.16 -18.52Q245.85 -14.69 252.88 -14.69Z';

export function Wordmark({ className, label }: { className?: string | undefined; /** Omitted where it is decoration beside Silo's name. */ label?: string | undefined }) {
  const named = label === undefined ? { 'aria-hidden': true as const, focusable: false as const } : { role: 'img', 'aria-label': label };
  // One glow per drawing of the wordmark (the header's and the footer's), each with an id of its own.
  const glow = `silo-glow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg viewBox="-2.18 -131.55 351.45 142.95" className={[styles.wordmark, className ?? ''].join(' ')} {...named}>
      <defs>
        {/* The button's own violet, #6d28d9, softened as its shadow is: no lighter violet, so the dots and the button
            read as the same colour. */}
        <filter id={glow} x="-1" y="-1" width="3" height="3" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceAlpha" stdDeviation="0.28" result="blur" />
          <feFlood floodColor="#6d28d9" floodOpacity="0.7" />
          <feComposite in2="blur" operator="in" result="glow" />
          <feMerge>
            <feMergeNode in="glow" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {/* The dots first and the letters over them, so the glow lies behind the letters, never on them. */}
      <circle className={styles.dot} cx="327.14" cy="-11.13" r="12.54" filter={`url(#${glow})`} />
      <path className={styles.letters} d={S} />
      <g transform="translate(73.902 -121.953) scale(4.05645)">
        <path className={styles.dot} d={DOT} filter={`url(#${glow})`} />
        <path className={styles.letters} d={STEM} />
      </g>
      <path className={styles.letters} d={LO} />
    </svg>
  );
}
