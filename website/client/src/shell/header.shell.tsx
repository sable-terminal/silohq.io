'use client';

// The header (ENG-704): the wordmark, the two pages and "Let's talk", over the page. It darkens once the page has moved,
// and on a narrow screen the links fold into a menu.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Wordmark } from '../components/wordmark.component.tsx';
import { NAV, TALK_HREF } from '../utils/site.util.ts';
import styles from './header.shell.module.css';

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

  return (
    <header className={[styles.header, scrolled || open ? styles.scrolled : ''].join(' ')}>
      <a href="#main" className={styles.skip}>Skip to content</a>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand} aria-label="Silo, home">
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
          <span className={[styles.bars, open ? styles.barsOpen : ''].join(' ')} aria-hidden="true"><span /><span /></span>
        </button>
      </div>
      {open ? (
        <nav id="menu" aria-label="Menu" className={styles.menu}>
          <Link href="/" className={styles.menuLink}>Home</Link>
          {NAV.map((link) => <Link key={link.href} href={link.href} className={styles.menuLink}>{link.label}</Link>)}
          <a href={TALK_HREF} className={styles.menuLink} onClick={() => setOpen(false)}>Let&apos;s talk →</a>
        </nav>
      ) : null}
    </header>
  );
}
