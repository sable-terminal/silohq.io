// The home page (ENG-704, ENG-705; Tommy's copy, 22 December 2026, rewritten 28 December, ENG-803), laid out as Adarga's: the line on ink, the problem
// on white paper, the solution on ink, then "Let's talk" on the violet band. The orb behind it starts neat, tangles
// through the problem (drawn in ink on the white) and settles through the solution.

import Link from 'next/link';
import { Orb, type OrbStop } from '../../components/orb.component.tsx';
import { Talk } from '../../components/talk.component.tsx';
import p from '../shared/page.view.module.css';
import styles from './home.view.module.css';

const STOPS: readonly OrbStop[] = [{ id: 'intro', stage: 0 }, { id: 'problem', stage: 1 }, { id: 'solution', stage: 2 }];

// Tommy's one-pager, downloaded straight from the opening with nothing asked (ENG-706); it stands until the platform is
// complete and tested.
const DOCUMENTS = [
  { href: '/documents/silo-one-pager.pdf', file: 'Silo one-pager.pdf', title: 'One-pager', meta: 'PDF · 1 page' },
] as const;

export function Home() {
  return (
    <main id="main">
      <div className={styles.stage}><Orb stops={STOPS} /></div>

      <section id="intro" className={p.hero}>
        <div className={p.container}>
          <div className={p.heroInner}>
            <p className={p.eyebrow}>Adaptive intelligence platform</p>
            <h1 className={p.display}>Intelligence without boundaries<span className={p.dot}>.</span></h1>
            <p className={[p.heroLead, styles.lead].join(' ')}>Connect the systems you already use. Give your teams one place to do their work, spot costly problems earlier and test decisions before they act.</p>
            <ul className={styles.downloads} aria-label="Document to download">
              {DOCUMENTS.map((doc) => (
                <li key={doc.href}>
                  <a href={doc.href} download={doc.file} className={styles.download}>
                    <span className={styles.arrow} aria-hidden="true">↓</span>{doc.title}<span className={styles.meta}>{doc.meta}</span>
                  </a>
                </li>
              ))}
            </ul>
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
            <h2 id="problem-title" className={p.title}>Your organisation works across systems. Your teams have to join them up.</h2>
            <div className={p.body}>
              <p>When an order slips, a cost rises or a compliance check fails, the evidence often sits across several systems. Someone has to find the records, work out what&apos;s affected and get the right people together before anyone can act.</p>
              <p>That work repeats every time a problem crosses departments. It costs staff time and leaves the business with fewer options by the time it knows what&apos;s wrong.</p>
              <p>The same problem makes AI harder to put to work. AI needs to understand how the records relate, what it can access and which actions it&apos;s allowed to take.</p>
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
              <p>Silo&apos;s C.H.A.O.S. Engine connects the systems you already use and builds a continuously updated map of how your organisation&apos;s data fits together. Give your teams one place to build custom apps and workflows, monitor for inefficiencies and compliance gaps, test the impact of decisions and put AI to work under your permissions and approvals.</p>
              <p>Teams can trace findings to the source records and carry out approved actions in the systems they already use. Start with one workflow. When the next team needs the same data, they can build on the connections and relationships already in place.</p>
              <p><strong>Silo adapts to how your people work, so you can improve the way your organisation operates without replacing the systems it relies on.</strong></p>
            </div>
            <Link href="/solution" className={p.more}><span aria-hidden="true">→</span>Learn more</Link>
          </div>
        </div>
      </section>

      <Talk />
    </main>
  );
}
