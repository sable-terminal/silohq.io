'use client';

// Home's Systems card before anything is connected (ENG-855: "a cool looking nothing here yet"; Tommy, 31 Dec 2026, "the
// graphic could be so much better"). Silo's own mark is the hub, glowing, with a ripple going out from it. Round it, on a
// tilted orbit, the kinds of thing Silo connects to drift slowly: a database, an API, files, a spreadsheet, a cloud service.
// They are drawn generic, never a product's logo, as Silo connects to any of them, and dashed, as none is connected yet.
// Each tile is larger and brighter as it comes to the front. Faint beams join them to the hub, and now and then a pulse
// of light runs in along one. A dot grid fades out behind. The motion is drawn frame by frame (positions on the orbit,
// depth), resting while the tab is hidden or the card is off screen, and held still for people who ask for less motion.

import { useEffect, useId, useRef } from 'react';
import { S } from '../../components/brand.component.tsx';
import styles from './nothingConnected.view.module.css';

const W = 320;
const H = 196;
const CX = 160;
const CY = 96;
/** The orbit the tiles drift on: a circle seen at a tilt. */
const ORBIT = { rx: 128, ry: 46 };
/** The inner ring, through which the hub's light runs. */
const RING = { rx: 72, ry: 26 };
const HUB = 52;
/** Seconds for a tile to go once round. */
const ROUND = 64;
/** Seconds between one tile's pulses, and how much of that the pulse is running. */
const PULSE = { every: 6.5, runs: 1.6 };
/** Where the still drawing (less motion) stands: every tile clear of the others and of the hub. */
const STILL_AT = 9;

/** The kinds of system, as glyphs in a 14 × 14 box about the tile's centre. */
const GLYPHS: readonly { name: string; d: string }[] = [
  { name: 'database', d: 'M-5 -4.2a5 1.9 0 1 0 10 0a5 1.9 0 1 0 -10 0v8.4a5 1.9 0 0 0 10 0v-8.4M-5 0a5 1.9 0 0 0 10 0' },
  { name: 'api', d: 'M-2.4 -6q-2.4 0 -2.4 2.4v1.4q0 2.2 -1.9 2.2q1.9 0 1.9 2.2v1.4q0 2.4 2.4 2.4M2.4 -6q2.4 0 2.4 2.4v1.4q0 2.2 1.9 2.2q-1.9 0 -1.9 2.2v1.4q0 2.4 -2.4 2.4' },
  { name: 'file', d: 'M-4.6 -6.4h5.8l3.4 3.4v9.4h-9.2zM1.2 -6.4v3.4h3.4M-2.4 0.6h4.8M-2.4 3.2h4.8' },
  { name: 'sheet', d: 'M-5.6 -5h11.2v10h-11.2zM-5.6 -1.6h11.2M-5.6 1.8h11.2M-1.8 -5v10' },
  { name: 'cloud', d: 'M-3.6 4.6h7.6a3.2 3.2 0 0 0 0.4 -6.4a4.4 4.4 0 0 0 -8.4 -0.8a3.6 3.6 0 0 0 0.4 7.2z' },
];

interface Placed { x: number; y: number; depth: number }

/** A tile's place on the orbit at a moment: its angle, its position, and how near the front it is (0 back, 1 front). */
function placed(i: number, seconds: number): Placed {
  const angle = -Math.PI / 2 + (i * 2 * Math.PI) / GLYPHS.length + (seconds / ROUND) * 2 * Math.PI;
  return { x: CX + ORBIT.rx * Math.cos(angle), y: CY + ORBIT.ry * Math.sin(angle), depth: (Math.sin(angle) + 1) / 2 };
}

const tileTransform = (p: Placed) => `translate(${p.x.toFixed(2)} ${p.y.toFixed(2)}) scale(${(0.74 + 0.36 * p.depth).toFixed(3)})`;
const tileOpacity = (p: Placed) => (0.42 + 0.58 * p.depth).toFixed(3);
/** Where a beam meets the hub: on the hub's edge, toward the tile. */
function hubEdge(p: Placed): { x: number; y: number } {
  const [dx, dy] = [p.x - CX, p.y - CY];
  const t = (HUB / 2 + 4) / Math.max(Math.abs(dx), Math.abs(dy), 1);
  return { x: CX + dx * Math.min(1, t), y: CY + dy * Math.min(1, t) };
}

/** The light on the inner ring at a moment; faded where it would pass behind the hub. */
function spark(seconds: number): { x: number; y: number; opacity: number } {
  const angle = (seconds / 5.5) * 2 * Math.PI;
  const [x, y] = [CX + RING.rx * Math.cos(angle), CY + RING.ry * Math.sin(angle)];
  const behind = Math.sin(angle) < 0 && Math.abs(x - CX) < HUB / 2 + 8;
  return { x, y, opacity: behind ? 0 : 0.55 + 0.45 * ((Math.sin(angle) + 1) / 2) };
}

export function NothingConnected() {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const art = useRef<SVGSVGElement>(null);
  const tiles = useRef<(SVGGElement | null)[]>([]);
  const beams = useRef<(SVGLineElement | null)[]>([]);
  const pulses = useRef<(SVGCircleElement | null)[]>([]);
  const light = useRef<SVGCircleElement>(null);

  useEffect(() => {
    const svg = art.current;
    if (svg === null) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const draw = (seconds: number) => {
      GLYPHS.forEach((_, i) => {
        const p = placed(i, seconds);
        const edge = hubEdge(p);
        tiles.current[i]?.setAttribute('transform', tileTransform(p));
        tiles.current[i]?.setAttribute('opacity', tileOpacity(p));
        const beam = beams.current[i];
        beam?.setAttribute('x1', p.x.toFixed(2));
        beam?.setAttribute('y1', p.y.toFixed(2));
        beam?.setAttribute('x2', edge.x.toFixed(2));
        beam?.setAttribute('y2', edge.y.toFixed(2));
        beam?.setAttribute('opacity', (0.35 + 0.65 * p.depth).toFixed(3));
        // Each tile's pulse runs from it to the hub, the tiles taking turns.
        const pulse = pulses.current[i];
        if (pulse !== undefined && pulse !== null) {
          const into = (seconds + (i * PULSE.every) / GLYPHS.length) % PULSE.every;
          const f = into / PULSE.runs;
          const on = !calm.matches && f < 1;
          pulse.setAttribute('cx', (p.x + (edge.x - p.x) * Math.min(f, 1)).toFixed(2));
          pulse.setAttribute('cy', (p.y + (edge.y - p.y) * Math.min(f, 1)).toFixed(2));
          pulse.setAttribute('opacity', on ? (Math.sin(Math.PI * f) * (0.5 + 0.5 * p.depth)).toFixed(3) : '0');
        }
      });
      const s = spark(seconds);
      light.current?.setAttribute('cx', s.x.toFixed(2));
      light.current?.setAttribute('cy', s.y.toFixed(2));
      light.current?.setAttribute('opacity', calm.matches ? '0' : s.opacity.toFixed(3));
    };

    let frame = 0;
    let seen = true;
    let clock = 0;
    let last = 0;
    const tick = (now: number) => {
      clock += last === 0 ? 0 : Math.min(0.05, (now - last) / 1000);
      last = now;
      draw(clock);
      frame = requestAnimationFrame(tick);
    };
    const run = () => {
      const moving = seen && document.visibilityState === 'visible' && !calm.matches;
      if (moving && frame === 0) {
        last = 0;
        frame = requestAnimationFrame(tick);
      } else if (!moving && frame !== 0) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      if (calm.matches) draw(STILL_AT);
    };
    const watch = new IntersectionObserver(([entry]) => {
      seen = entry?.isIntersecting ?? true;
      run();
    });
    watch.observe(svg);
    document.addEventListener('visibilitychange', run);
    calm.addEventListener('change', run);
    run();
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      document.removeEventListener('visibilitychange', run);
      calm.removeEventListener('change', run);
    };
  }, []);

  const start = GLYPHS.map((_, i) => placed(i, STILL_AT));
  const iconScale = HUB / 512;
  return (
    <div className={styles.nothing}>
      <svg ref={art} className={styles.art} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
        <defs>
          <pattern id={`${id}-dots`} width="12" height="12" patternUnits="userSpaceOnUse">
            <circle cx="6" cy="6" r="0.9" className={styles.dot} />
          </pattern>
          <radialGradient id={`${id}-fade`} cx="50%" cy="50%" r="55%">
            <stop offset="0" stopColor="#fff" stopOpacity="1" />
            <stop offset="0.55" stopColor="#fff" stopOpacity="0.5" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <mask id={`${id}-mask`}>
            <rect width={W} height={H} fill={`url(#${id}-fade)`} />
          </mask>
          <radialGradient id={`${id}-glow`}>
            <stop offset="0" className={styles.glowInner} />
            <stop offset="1" className={styles.glowOuter} />
          </radialGradient>
          <linearGradient id={`${id}-sheen`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.16" />
            <stop offset="0.5" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <filter id={`${id}-lift`} x="-50%" y="-50%" width="200%" height="200%">
            <feDropShadow dx="0" dy="6" stdDeviation="7" className={styles.liftShadow} />
          </filter>
          <filter id={`${id}-shadow`} x="-50%" y="-50%" width="200%" height="200%">
            <feDropShadow dx="0" dy="1.5" stdDeviation="1.6" className={styles.tileShadow} />
          </filter>
          <filter id={`${id}-bloom`} x="-200%" y="-200%" width="500%" height="500%">
            <feGaussianBlur stdDeviation="1.6" />
          </filter>
        </defs>

        <rect width={W} height={H} fill={`url(#${id}-dots)`} mask={`url(#${id}-mask)`} />
        <ellipse cx={CX} cy={CY} rx="150" ry="74" fill={`url(#${id}-glow)`} />

        <ellipse className={styles.orbit} cx={CX} cy={CY} rx={ORBIT.rx} ry={ORBIT.ry} />
        {/* The inner ring's far half, behind the hub. */}
        <path className={styles.ring} d={`M${CX - RING.rx} ${CY}A${RING.rx} ${RING.ry} 0 0 1 ${CX + RING.rx} ${CY}`} />

        {start.map((p, i) => {
          const edge = hubEdge(p);
          return (
            <line key={`beam-${GLYPHS[i]!.name}`} ref={(el) => { beams.current[i] = el; }} className={styles.beam}
              x1={p.x} y1={p.y} x2={edge.x} y2={edge.y} opacity={0.35 + 0.65 * p.depth} />
          );
        })}

        {/* The hub: Silo's own mark, lifted on its glow, a ripple going out from it. */}
        <g className={styles.ripple}>
          <rect x={CX - HUB / 2} y={CY - HUB / 2} width={HUB} height={HUB} rx={HUB * 0.22} />
        </g>
        <g filter={`url(#${id}-lift)`}>
          <rect className={styles.hub} x={CX - HUB / 2} y={CY - HUB / 2} width={HUB} height={HUB} rx={HUB * 0.22} />
          <rect x={CX - HUB / 2} y={CY - HUB / 2} width={HUB} height={HUB} rx={HUB * 0.22} fill={`url(#${id}-sheen)`} />
          <g transform={`translate(${CX - HUB / 2} ${CY - HUB / 2}) scale(${iconScale}) translate(96.6 381.57) scale(2.1618)`}>
            <path className={styles.letter} d={S} />
            <circle className={styles.mark} cx="125.26" cy="-11.13" r="14.8" />
          </g>
        </g>

        {/* The inner ring's near half, over the hub's foot, and the light running round it. */}
        <path className={styles.ring} d={`M${CX + RING.rx} ${CY}A${RING.rx} ${RING.ry} 0 0 1 ${CX - RING.rx} ${CY}`} />
        <circle ref={light} className={styles.light} r="2.2" cx={CX - RING.rx} cy={CY} opacity="0" filter={`url(#${id}-bloom)`} />

        {start.map((p, i) => (
          <circle key={`pulse-${GLYPHS[i]!.name}`} ref={(el) => { pulses.current[i] = el; }} className={styles.pulse} r="2"
            cx={p.x} cy={p.y} opacity="0" filter={`url(#${id}-bloom)`} />
        ))}

        {start.map((p, i) => (
          <g key={GLYPHS[i]!.name} ref={(el) => { tiles.current[i] = el; }} transform={tileTransform(p)} opacity={tileOpacity(p)}>
            <rect className={styles.tile} x="-14" y="-14" width="28" height="28" rx="7" filter={`url(#${id}-shadow)`} />
            <path className={styles.glyph} d={GLYPHS[i]!.d} />
          </g>
        ))}
      </svg>
      <p className={styles.title}>Nothing connected yet</p>
      <p className={styles.text}>Silo connects to any system: an app with an API, a database, or files. Each one appears here with how it stands.</p>
    </div>
  );
}
