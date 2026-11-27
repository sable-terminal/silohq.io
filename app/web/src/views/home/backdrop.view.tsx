// Home's background (D302): a faint drawing behind the greeting and search, a network of nodes
// and links (the shape of an ontology) over a dot grid and a soft violet light, heaviest at the
// top right and fading out down the page and to the left, so it never sits behind what is read.
// Drawn from a fixed seed, so it is the same on every visit; decoration only, hidden from
// assistive technology.

import { useMemo } from 'react';
import styles from './backdrop.view.module.css';

const WIDTH = 1600;
const HEIGHT = 440;

/** A small seeded generator (mulberry32): the same picture every time. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Node { x: number; y: number; r: number; hub: boolean }

function network(): { nodes: Node[]; links: [Node, Node][] } {
  const random = seeded(20261127);
  const nodes: Node[] = [];
  // Denser to the right: x drawn towards the right edge.
  for (let i = 0; i < 54; i++) {
    const x = WIDTH * (0.42 + 0.58 * Math.sqrt(random()));
    const y = HEIGHT * random() * 0.95;
    nodes.push({ x, y, r: 2 + random() * 2.2, hub: random() < 0.12 });
  }
  const links: [Node, Node][] = [];
  const seen = new Set<string>();
  nodes.forEach((a, i) => {
    const nearest = nodes.map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.y - b.y) }))
      .filter((n) => n.j !== i).sort((p, q) => p.d - q.d).slice(0, 2);
    for (const n of nearest) {
      const key = [i, n.j].sort((p, q) => p - q).join('-');
      if (seen.has(key) || n.d > 260) continue;
      seen.add(key);
      links.push([a, nodes[n.j]!]);
    }
  });
  return { nodes, links };
}

export function HomeBackdrop() {
  const { nodes, links } = useMemo(network, []);
  return (
    <div className={styles.backdrop} aria-hidden="true">
      <svg className={styles.network} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMaxYMin slice" focusable="false">
        {links.map(([a, b], i) => <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={styles.link} />)}
        {nodes.map((n, i) => <circle key={i} cx={n.x} cy={n.y} r={n.hub ? n.r + 2.5 : n.r} className={n.hub ? styles.hub : styles.node} />)}
      </svg>
    </div>
  );
}
