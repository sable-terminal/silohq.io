// An industry in the library: its visual (its icon on its hue, with a few of the kinds of system it runs on), its name,
// one line, and a way in. The whole card is the link, through its heading's, so a screen reader hears only the name.

import Link from 'next/link';
import { Icon } from '../../components/icon.component.tsx';
import { industryHref, type Industry } from '../../content/industries.content.ts';
import c from './industryCard.view.module.css';

/** The three shortest names of the industry's kinds of system: the ones that fit a card at any width. */
const shortest = (systems: readonly string[]): string[] => [...systems].sort((a, b) => a.length - b.length).slice(0, 3);

export function IndustryCard({ industry, headingLevel = 3 }: { industry: Industry; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <article className={c.card} data-hue={industry.hue}>
      <div className={c.visual} aria-hidden="true">
        <span className={c.icon}><Icon name={industry.icon} size={24} /></span>
        <ul className={c.systems}>{shortest(industry.systems).map((system) => <li key={system}>{system}</li>)}</ul>
      </div>
      <Heading className={c.name}><Link href={industryHref(industry.slug)} className={c.link}>{industry.name}</Link></Heading>
      <p className={c.text}>{industry.short}</p>
      <span className={c.more} aria-hidden="true">Explore <Icon name="arrow" size={15} /></span>
    </article>
  );
}
