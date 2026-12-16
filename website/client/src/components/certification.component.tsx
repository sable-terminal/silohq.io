// The company's Cyber Essentials certificate (ENG-631, ENG-632): the certificate registry's live badge, inside a link of
// our own to the registry's page for the certificate. The badge's own hover box only fits a frame of 160px or more, so
// the frame takes no pointer and the link carries the click and the hint. The card says what it is, in words, beside
// the badge: on the home page's trust section and the security page. The claim is the company's certificate, no more.

import { SITE } from '../utils/site.util.ts';
import styles from './certification.component.module.css';

const HINT = 'Cyber Essentials certified. Issued to Silo Technologies Ltd by The IASME Consortium Ltd. Click to check the certificate.';

export function CyberEssentialsBadge({ size = 96, className }: { size?: number; className?: string | undefined }) {
  const certificate = SITE.cyberEssentials;
  if (certificate === undefined) return null;
  return (
    <a href={certificate.certificate} target="_blank" rel="noopener nofollow" className={[styles.badge, className].filter(Boolean).join(' ')}
      style={{ width: size, height: size }} aria-label="Cyber Essentials certified: check our certificate (opens in a new tab)" title={HINT}>
      <iframe src={certificate.badge} title="Cyber Essentials certificate mark" loading="lazy" tabIndex={-1} aria-hidden="true" className={styles.frame} />
    </a>
  );
}

export function CyberEssentialsCard({ className }: { className?: string | undefined }) {
  const certificate = SITE.cyberEssentials;
  if (certificate === undefined) return null;
  return (
    <div className={[styles.card, className].filter(Boolean).join(' ')}>
      <CyberEssentialsBadge size={88} />
      <div>
        <p className={styles.title}>Cyber Essentials certified</p>
        <p className={styles.body}>Silo Technologies Ltd holds Cyber Essentials certification, the UK government-backed scheme, issued by The IASME Consortium Ltd.</p>
        <a href={certificate.certificate} target="_blank" rel="noopener nofollow" className={styles.link}>
          Check our certificate<span className={styles.away} aria-hidden="true"> ↗</span><span className={styles.hidden}> (opens in a new tab)</span>
        </a>
      </div>
    </div>
  );
}
