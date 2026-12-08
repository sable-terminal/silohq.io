// A link drawn as a button: the site's calls to action. Addresses on this site go through Next's Link, so moving
// between pages keeps the page loaded.

import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './button.component.module.css';

export function LinkButton({ href, children, variant = 'primary', size = 'md', arrow = false, track, placement }: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'light' | 'ghostLight';
  size?: 'md' | 'sm';
  arrow?: boolean;
  /** An event a click on it records (shell/signals.shell.tsx), and where on the page it sits. */
  track?: 'consultation_cta_clicked' | undefined;
  placement?: string | undefined;
}) {
  const className = [styles.button, styles[variant] ?? '', styles[size] ?? ''].join(' ');
  const body = <>{children}{arrow ? <span className={styles.arrow} aria-hidden="true">→</span> : null}</>;
  const marks = track === undefined ? {} : { 'data-track': track, 'data-placement': placement };
  return href.startsWith('/') ? <Link href={href} className={className} {...marks}>{body}</Link> : <a href={href} className={className} {...marks}>{body}</a>;
}
