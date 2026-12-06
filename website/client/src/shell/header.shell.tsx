'use client';

// The site's header: the wordmark home, the page's sections, and the one call to action. At phone width the sections
// fold into a menu.

import { useEffect, useState } from 'react';
import { LinkButton } from '../components/button.component.tsx';
import { Wordmark } from '../components/wordmark.component.tsx';
import { contactHref } from '../utils/site.util.ts';
import styles from './header.shell.module.css';

export const SECTIONS = [
  { href: '/#platform', label: 'Platform' },
  { href: '/#industries', label: 'Industries' },
  { href: '/#governance', label: 'Governance' },
  { href: '/#pilot', label: 'Pilot' },
  { href: '/#questions', label: 'Questions' },
] as const;

export function Header() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <header className={[styles.header, scrolled || open ? styles.scrolled : ''].join(' ')}>
      <a href="#main" className={styles.skip}>Skip to the content</a>
      <div className={styles.inner}>
        <a href="/" className={styles.brand} aria-label="Silo, home">
          <Wordmark className={styles.wordmark} />
        </a>
        <nav aria-label="Sections" className={styles.nav}>
          {SECTIONS.map((s) => <a key={s.href} href={s.href} className={styles.link}>{s.label}</a>)}
        </nav>
        <div className={styles.actions}>
          <span className={styles.cta}><LinkButton href={contactHref('A demonstration of Silo')} size="sm">Book a demonstration</LinkButton></span>
          <button type="button" className={styles.menuButton} aria-expanded={open} aria-controls="site-menu" onClick={() => setOpen(!open)}>
            <span className="visually-hidden">{open ? 'Close the menu' : 'Open the menu'}</span>
            <span className={[styles.burger, open ? styles.burgerOpen : ''].join(' ')} aria-hidden="true"><span /><span /></span>
          </button>
        </div>
      </div>
      <div id="site-menu" className={styles.menu} hidden={!open}>
        <nav aria-label="Sections">
          {SECTIONS.map((s) => <a key={s.href} href={s.href} className={styles.menuLink} onClick={() => setOpen(false)}>{s.label}</a>)}
        </nav>
        <LinkButton href={contactHref('A demonstration of Silo')}>Book a demonstration</LinkButton>
      </div>
    </header>
  );
}
