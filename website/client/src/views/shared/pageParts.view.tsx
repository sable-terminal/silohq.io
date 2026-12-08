// The pieces every inner page is made of: its head, and a ticked list.

import type { ReactNode } from 'react';
import p from './page.view.module.css';

export function PageHead({ eyebrow, title, lead, children }: { eyebrow: string; title: ReactNode; lead: ReactNode; children?: ReactNode }) {
  return (
    <header className={p.head}>
      <div className={p.container}>
        <div className={p.headInner}>
          <p className={p.badge}><span className={p.badgeDot} aria-hidden="true" />{eyebrow}</p>
          <h1 className={p.h1}>{title}</h1>
          <p className={p.lead}>{lead}</p>
          {children}
        </div>
      </div>
    </header>
  );
}

export function Tick() {
  return <svg viewBox="0 0 16 16" className={p.tick} aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function Ticks({ items }: { items: readonly ReactNode[] }) {
  return <ul className={p.ticks}>{items.map((item, i) => <li key={i}><Tick /><span>{item}</span></li>)}</ul>;
}
