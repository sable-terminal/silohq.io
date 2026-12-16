// The site's footer, dark as the Gro site's: the wordmark, the brand line, what Silo is and the Cyber Essentials badge;
// every part of the site; the company behind it.

import Link from 'next/link';
import { CyberEssentialsBadge } from '../components/certification.component.tsx';
import { Wordmark } from '../components/wordmark.component.tsx';
import { NAV, SITE } from '../utils/site.util.ts';
import styles from './footer.shell.module.css';

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.brand}>
          <Wordmark className={styles.wordmark} label="Silo" />
          <p className={styles.tagline}>{SITE.tagline}</p>
          <p className={styles.about}>{SITE.description}</p>
          <CyberEssentialsBadge className={styles.badge} />
        </div>
        <div className={styles.columns}>
          {NAV.map((group) => (
            <nav key={group.label} aria-label={group.label} className={styles.column}>
              <p className={styles.heading}>{group.label}</p>
              <ul>
                {group.links.map((link) => <li key={link.href}><Link href={link.href} className={styles.link}>{link.label}</Link></li>)}
              </ul>
            </nav>
          ))}
        </div>
      </div>
      <div className={styles.base}>
        <p>
          © {new Date().getFullYear()} {SITE.company}
          {SITE.registration !== undefined ? <>. Registered in England and Wales, company {SITE.registration.number}. {SITE.registration.office}.</> : null}
        </p>
        <p className={styles.baseLinks}>
          <Link href="/privacy" className={styles.link}>Privacy</Link>
          {SITE.contactEmail !== undefined ? <a href={`mailto:${SITE.contactEmail}`} className={styles.link}>{SITE.contactEmail}</a> : null}
        </p>
      </div>
    </footer>
  );
}
