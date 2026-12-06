// A link drawn as a button: the site's calls to action. Addresses on this site go through Next's Link, so moving
// between pages keeps the page loaded.

import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './button.component.module.css';

export function LinkButton({ href, children, variant = 'primary', size = 'md', arrow = false }: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'light' | 'ghostLight';
  size?: 'md' | 'sm';
  arrow?: boolean;
}) {
  const className = [styles.button, styles[variant] ?? '', styles[size] ?? ''].join(' ');
  const body = <>{children}{arrow ? <span className={styles.arrow} aria-hidden="true">→</span> : null}</>;
  return href.startsWith('/') ? <Link href={href} className={className}>{body}</Link> : <a href={href} className={className}>{body}</a>;
}
