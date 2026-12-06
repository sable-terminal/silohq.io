// A link drawn as a button: the site's calls to action.

import type { ReactNode } from 'react';
import styles from './button.component.module.css';

export function LinkButton({ href, children, variant = 'primary', size = 'md', arrow = false }: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'light' | 'ghostLight';
  size?: 'md' | 'sm';
  arrow?: boolean;
}) {
  return (
    <a href={href} className={[styles.button, styles[variant] ?? '', styles[size] ?? ''].join(' ')}>
      {children}
      {arrow ? <span className={styles.arrow} aria-hidden="true">→</span> : null}
    </a>
  );
}
