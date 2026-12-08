// The platform's seven controls as cards, and an eighth that leads to the security page: eight, so the grid is always
// full (four by two, two by four, or one column). Shown on the home page and every industry page.

import Link from 'next/link';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { SECURITY_POINTS } from '../../content/principles.content.ts';
import c from './controls.view.module.css';

/** Each control's icon, by its title. */
const ICONS: Record<string, IconName> = {
  'Permission-aware intelligence': 'lock',
  'Source evidence and lineage': 'search',
  'Policy-controlled execution': 'shield',
  'Human approval workflows': 'users',
  'Read-in-place architecture': 'layers',
  'Action verification': 'check',
  'Accountability and auditability': 'file',
};

export function Controls() {
  return (
    <ul className={c.controls}>
      {SECURITY_POINTS.map(([title, text]) => (
        <li key={title} className={c.control}>
          <span className={c.icon}><Icon name={ICONS[title] ?? 'tick'} size={18} /></span>
          <h3 className={c.title}>{title}</h3>
          <p className={c.text}>{text}</p>
        </li>
      ))}
      <li className={[c.control, c.more].join(' ')}>
        <span className={c.icon}><Icon name="arrow" size={18} /></span>
        <h3 className={c.title}><Link href="/security" className={c.link}>How Silo keeps control</Link></h3>
        <p className={c.text}>Architecture, governance, data handling and access controls, in full.</p>
      </li>
    </ul>
  );
}
