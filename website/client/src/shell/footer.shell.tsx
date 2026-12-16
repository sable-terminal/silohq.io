// The site's footer, dark as the Gro site's: the wordmark, the brand line, what Silo is and the Cyber Essentials badge;
// every part of the site; the company behind it.

import Link from 'next/link';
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
          {SITE.cyberEssentials !== undefined ? (
            // The registry's live badge, inside a link of our own to the same certificate page: the badge's own hover
            // tooltip only fits a 300px frame, so the frame takes no pointer and the link carries the click and the hint.
            <a
              href={SITE.cyberEssentials.certificate}
              target="_blank"
              rel="noopener nofollow"
              className={styles.badge}
              aria-label="Cyber Essentials certified: check our certificate (opens in a new tab)"
              title="Cyber Essentials certified. Issued to Silo Technologies Ltd by The IASME Consortium Ltd. Click to check the certificate."
            >
              <iframe src={SITE.cyberEssentials.badge} title="Cyber Essentials certificate mark" loading="lazy" tabIndex={-1} aria-hidden="true" className={styles.badgeFrame} />
            </a>
          ) : null}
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
