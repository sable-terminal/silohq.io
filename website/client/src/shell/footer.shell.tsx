// The footer (ENG-704): the wordmark and line, the pages, the contact address, the Cyber Essentials badge, and the
// company's name, number and registered office, as a UK company's website must show them.

import Link from 'next/link';
import { CyberEssentialsBadge } from '../components/certification.component.tsx';
import { Wordmark } from '../components/wordmark.component.tsx';
import { NAV, SITE } from '../utils/site.util.ts';
import styles from './footer.shell.module.css';

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.top}>
          <div className={styles.brand}>
            <Wordmark className={styles.wordmark} label="Silo" />
            <p className={styles.tagline}>{SITE.tagline}</p>
          </div>
          <nav aria-label="Footer" className={styles.links}>
            <Link href="/">Home</Link>
            {NAV.map((link) => <Link key={link.href} href={link.href}>{link.label}</Link>)}
            <Link href="/privacy">Privacy</Link>
            {SITE.contactEmail !== undefined ? <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a> : null}
          </nav>
          <CyberEssentialsBadge size={72} />
        </div>
        <div className={styles.legal}>
          <p>© {new Date().getFullYear()} {SITE.company}</p>
          {SITE.registration !== undefined ? <p>Registered in England and Wales, company number {SITE.registration.number}. Registered office: {SITE.registration.office}.</p> : null}
        </div>
      </div>
    </footer>
  );
}
