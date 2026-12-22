'use client';

// The header (ENG-704, ENG-707): the wordmark, the two pages and "Let's talk", over the page. It darkens once the page
// has moved. On a narrow screen the links fold behind a plus, which turns into a cross as the whole screen goes black
// and the pages come in one after another; the page beneath holds still until it closes (a link, the cross or Escape).

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type CSSProperties } from 'react';
import { Wordmark } from '../components/wordmark.component.tsx';
import { NAV, TALK_HREF } from '../utils/site.util.ts';
import styles from './header.shell.module.css';

const MENU = [{ href: '/', label: 'Home' }, ...NAV, { href: TALK_HREF, label: 'Let\u2019s talk' }];

export function Header() {
  const pathname = usePathname();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => {
      root.style.overflow = before;
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <header className={[styles.header, scrolled && !open ? styles.scrolled : '', open ? styles.isOpen : ''].join(' ')}>
      <a href="#main" className={styles.skip}>Skip to content</a>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand} aria-label="Silo, home" onClick={() => setOpen(false)}>
          <Wordmark className={styles.wordmark} />
        </Link>
        <nav aria-label="Main" className={styles.nav}>
          {NAV.map((link) => (
            <Link key={link.href} href={link.href} className={styles.link} aria-current={pathname === link.href ? 'page' : undefined}>{link.label}</Link>
          ))}
          <a href={TALK_HREF} className={styles.talk}>Let&apos;s talk<span aria-hidden="true"> →</span></a>
        </nav>
        <button type="button" className={styles.menuButton} aria-expanded={open} aria-controls="menu" onClick={() => setOpen((o) => !o)}>
          <span className="visually-hidden">{open ? 'Close menu' : 'Open menu'}</span>
          <span className={styles.plus} aria-hidden="true" />
        </button>
      </div>
      <nav id="menu" aria-label="Menu" className={styles.menu} inert={!open}>
        <ul className={styles.menuList}>
          {MENU.map((link, i) => (
            <li key={link.href} style={{ '--i': i } as CSSProperties}>
              {link.href.startsWith('/')
                ? <Link href={link.href} className={styles.menuLink} aria-current={pathname === link.href ? 'page' : undefined} onClick={() => setOpen(false)}>{link.label}</Link>
                : <a href={link.href} className={styles.menuLink} onClick={() => setOpen(false)}>{link.label}<span aria-hidden="true"> →</span></a>}
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
