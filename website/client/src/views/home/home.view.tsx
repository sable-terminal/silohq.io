// The home page (ENG-704, ENG-705; Tommy's copy, 22 December 2026), laid out as Adarga's: the line on ink, the problem
// on white paper, the solution on ink, then "Let's talk" on the violet band. The orb behind it starts neat, tangles
// through the problem (drawn in ink on the white) and settles through the solution.

import Link from 'next/link';
import { Orb, type OrbStop } from '../../components/orb.component.tsx';
import { Talk } from '../../components/talk.component.tsx';
import p from '../shared/page.view.module.css';
import styles from './home.view.module.css';

const STOPS: readonly OrbStop[] = [{ id: 'intro', stage: 0 }, { id: 'problem', stage: 1 }, { id: 'solution', stage: 2 }];

export function Home() {
  return (
    <main id="main">
      <div className={styles.stage}><Orb stops={STOPS} /></div>

      <section id="intro" className={p.hero}>
        <div className={p.container}>
          <div className={p.heroInner}>
            <p className={p.eyebrow}>Adaptive intelligence platform</p>
            <h1 className={p.display}>Intelligence without boundaries<span className={p.dot}>.</span></h1>
            <p className={p.heroLead}>Silo delivers an adaptive intelligence platform that connects systems, empowers people and transforms operations.</p>
          </div>
        </div>
        <div className={styles.cueRow}>
          <div className={p.container}><a href="#problem" className={styles.cue}><span aria-hidden="true">↓</span>Scroll</a></div>
        </div>
      </section>

      <section id="problem" className={['light', p.chapter, p.chapterTall].join(' ')} data-orb-light="" aria-labelledby="problem-title">
        <div className={p.container}>
          <p className={p.chapterHead}><b>01</b><span>The problem</span></p>
          <div className={p.half}>
            <h2 id="problem-title" className={p.title}>Organisations are becoming more connected. Their systems are not.</h2>
            <div className={p.body}>
              <p>Organisations have access to more data than ever before, yet turning that data into meaningful intelligence remains a significant challenge.</p>
              <p>Decades of technology adoption have left organisations operating across disconnected systems, fragmented data and processes that rely heavily on human intervention.</p>
              <p>As artificial intelligence accelerates, the ability to understand and act on information is becoming a defining competitive advantage. Yet the foundations required to realise that advantage are often missing.</p>
            </div>
          </div>
        </div>
      </section>

      <section id="solution" className={[p.chapter, p.chapterTall].join(' ')} aria-labelledby="solution-title">
        <div className={p.container}>
          <p className={p.chapterHead}><b>02</b><span>The solution</span></p>
          <div className={p.half}>
            <h2 id="solution-title" className={p.title}>Intelligence that evolves with your organisation.</h2>
            <div className={p.body}>
              <p>Silo creates an ever-evolving map of an organisation&apos;s data, systems and relationships, establishing a unified understanding of how it operates.</p>
              <p>This foundation enables organisations to reduce operational inefficiencies, make better-informed decisions and safely harness artificial intelligence. For their people, Silo provides a dynamic workspace that adapts to their tasks, giving them the ability to investigate, build, simulate and act without the constraints of disconnected systems.</p>
              <p>Every interaction is governed by organisational permissions, policies and approval processes, ensuring that people and AI can operate without compromising control.</p>
              <p><strong>Rather than requiring organisations and their people to adapt to technology, Silo makes technology adapt to them.</strong></p>
            </div>
            <Link href="/solution" className={p.more}><span aria-hidden="true">→</span>Learn more</Link>
          </div>
        </div>
      </section>

      <Talk />
    </main>
  );
}
