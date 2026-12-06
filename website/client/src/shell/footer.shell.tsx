// The site's footer: the wordmark and tagline, the page's sections, and how to reach Silo.

import { Wordmark } from '../components/wordmark.component.tsx';
import { contactHref, SITE } from '../utils/site.util.ts';
import styles from './footer.shell.module.css';

const COLUMNS = [
  { title: 'Platform', links: [['Ask', '/#platform'], ['Understand', '/#platform'], ['Simulate', '/#platform'], ['Act', '/#platform']] },
  { title: 'Industries', links: [['Manufacturing', '/#industries'], ['Engineering', '/#industries'], ['Logistics', '/#industries'], ['Defence', '/#industries']] },
  { title: 'Silo', links: [['Governance', '/#governance'], ['Start with a pilot', '/#pilot'], ['Questions', '/#questions'], ['Contact us', contactHref('Getting in touch')]] },
] as const;

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.brand}>
          <Wordmark className={styles.wordmark} label="Silo" />
          <p className={styles.tagline}>{SITE.tagline}</p>
        </div>
        {COLUMNS.map((column) => (
          <nav key={column.title} aria-label={column.title} className={styles.column}>
            <p className={styles.heading}>{column.title}</p>
            <ul>
              {column.links.map(([label, href]) => <li key={label}><a href={href} className={styles.link}>{label}</a></li>)}
            </ul>
          </nav>
        ))}
      </div>
      <div className={styles.base}>
        <p>© {new Date().getFullYear()} {SITE.company}</p>
        <p className={styles.mono}>Your business operates as one organisation. Your technology should too.</p>
      </div>
    </footer>
  );
}
