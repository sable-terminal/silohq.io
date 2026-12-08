// An industry's connected environment: the kinds of system it runs on, Silo across them, and what that makes possible.
// The kinds of system are illustrative, never named products: Silo connects through standard protocols, and each
// connection is described as data rather than custom code.

import Link from 'next/link';
import { Icon } from '../components/icon.component.tsx';
import type { Industry } from '../content/industries.content.ts';
import d from './environment.diagram.module.css';

const LAYER = [
  ['Connect', 'Reads your systems where they are'],
  ['Understand', 'Links their records into one model'],
  ['Simulate', 'Follows what a change would reach'],
  ['Execute', 'Acts only through approved actions'],
] as const;

function Arrow() {
  return (
    <div className={d.arrow} aria-hidden="true">
      <svg viewBox="0 0 48 16"><path d="M2 8h40" /><path d="m36 3 6 5-6 5" /></svg>
    </div>
  );
}

export function EnvironmentDiagram({ industry }: { industry: Industry }) {
  return (
    <figure className={d.figure} data-hue={industry.hue}>
      <div className={d.grid}>
        <section className={d.column} aria-label="Your systems">
          <p className={d.label}>Your systems</p>
          <ul className={d.systems}>
            {industry.systems.map((system) => <li key={system}><span className={d.dot} aria-hidden="true" />{system}</li>)}
          </ul>
        </section>
        <Arrow />
        <section className={d.layer} aria-label="Silo">
          <p className={d.layerName}>Silo</p>
          <ul className={d.steps}>
            {LAYER.map(([name, text]) => <li key={name}><strong>{name}</strong><span>{text}</span></li>)}
          </ul>
        </section>
        <Arrow />
        <section className={d.column} aria-label="Outcomes">
          <p className={d.label}>Outcomes</p>
          <ul className={d.outcomes}>
            {industry.outcomes.map((outcome) => <li key={outcome}><Icon name="tick" size={14} />{outcome}</li>)}
          </ul>
        </section>
      </div>
      <figcaption className={d.caption}>
        The kinds of system are illustrative, not named products. Silo connects through standard protocols, and each
        connection is described as data rather than custom code. <Link href="/platform#connectivity" className={d.more}>How Silo connects</Link>
      </figcaption>
    </figure>
  );
}
