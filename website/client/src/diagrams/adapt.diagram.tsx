// Every industry, one Silo: the industries above, joined into the one intelligence layer, which works across each
// organisation's own systems, processes and people below. No editions: the same platform for all of them.

import { Icon } from '../components/icon.component.tsx';
import { INDUSTRIES } from '../content/industries.content.ts';
import d from './adapt.diagram.module.css';

/** Lines from across the width to the middle: converging above the layer, spreading out below it. */
function Join({ spread = false }: { spread?: boolean }) {
  const xs = [30, 115, 200, 285, 370];
  const path = xs.map((x) => (spread ? `M200 0 C200 22 ${x} 18 ${x} 40` : `M${x} 0 C${x} 22 200 18 200 40`)).join(' ');
  return (
    <svg className={d.join} viewBox="0 0 400 40" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function AdaptDiagram() {
  return (
    <figure className={d.figure}>
      <div className={d.tier}>
        <p className={d.label}>Your industry</p>
        <ul className={d.industries}>
          {INDUSTRIES.map((i) => (
            <li key={i.slug} data-hue={i.hue}><Icon name={i.icon} size={14} />{i.name}</li>
          ))}
        </ul>
      </div>
      <Join />
      <div className={d.layer}>
        <p className={d.layerName}>Silo <span>One intelligence layer</span></p>
        <ul className={d.caps}>
          <li>Connect</li>
          <li>Understand</li>
          <li>Simulate</li>
          <li>Execute</li>
        </ul>
        <p className={d.governed}><Icon name="shield" size={13} /> Governed at every step</p>
      </div>
      <Join spread />
      <div className={d.tier}>
        <p className={d.label}>As they are</p>
        <ul className={d.yours}>
          <li>Your systems</li>
          <li>Your processes</li>
          <li>Your people</li>
        </ul>
      </div>
      <figcaption className={d.caption}>The same platform in every industry: no separate editions, and nothing to install per sector.</figcaption>
    </figure>
  );
}
