// The team page (ENG-704, ENG-707; Tommy's copy, 22 December 2026): why Silo was founded, and its leadership, with the
// founders' photographs (public/team), each framed on the face and shoulders.

import { Orb } from '../../components/orb.component.tsx';
import { Talk } from '../../components/talk.component.tsx';
import p from '../shared/page.view.module.css';
import styles from './team.view.module.css';

interface Leader {
  name: string;
  role: string;
  about: readonly string[];
  linkedIn: string;
  portrait: { src: string; width: number; height: number; /** Where the frame sits on the photograph. */ focus: string };
}

const LEADERS: readonly Leader[] = [
  {
    name: 'Tom Rowe',
    role: 'Co-Founder | CEO & CTO',
    about: [
      'With a background in aerospace engineering, software development and entrepreneurship, Tom brings first-hand experience of the operational and technological challenges faced by complex organisations.',
      'Tom leads Silo’s strategic direction, technology and product development, with a focus on transforming how organisations understand and utilise their data, systems and technology.',
    ],
    linkedIn: 'https://www.linkedin.com/in/tommy-rowe-3a720b338/',
    portrait: { src: '/team/tom-rowe.jpg', width: 1179, height: 1247, focus: '50% 30%' },
  },
  {
    name: 'Chris Thomson',
    role: 'Co-Founder | CCO & COO',
    about: [
      'With a background in defence engineering, commercial management and entrepreneurship, Chris combines technical understanding with commercial expertise and experience within complex enterprise environments.',
      'Chris leads Silo’s commercial strategy, business operations and strategic partnerships, focusing on delivering meaningful customer outcomes and driving sustainable growth.',
    ],
    linkedIn: 'https://www.linkedin.com/in/chris-thomson-75aa29305/',
    portrait: { src: '/team/chris-thomson.jpg', width: 1179, height: 1560, focus: '50% 62%' },
  },
];

export function Team() {
  return (
    <main id="main">
      <section className={[p.hero, p.heroShort].join(' ')} aria-labelledby="team-title">
        <Orb stage={0} size={0.85} />
        <div className={p.container}>
          <div className={p.heroInner}>
            <p className={p.eyebrow}>Our team</p>
            <h1 id="team-title" className={[p.display, p.displayLong].join(' ')}>Building a more intelligent future<span className={p.dot}>.</span></h1>
            <p className={p.heroLead}>Silo was founded on the belief that technology should adapt to organisations and their people, not the other way around.</p>
          </div>
        </div>
      </section>

      <section className={p.chapter} aria-labelledby="who-title">
        <div className={p.container}>
          <p className={p.chapterHead}><b>01</b><span id="who-title">Who we are</span></p>
          <div className={styles.intro}>
            <p>Our founding team combines experience across engineering, technology, entrepreneurship and commercial operations with a shared ambition to transform how organisations operate.</p>
            <p>Supported by a wider team, experienced advisors and a growing network of partner organisations, we bring together diverse expertise to advance our technology, support our customers and realise our long-term vision.</p>
          </div>
        </div>
      </section>

      <section className={['light', p.chapter].join(' ')} aria-labelledby="leadership-title">
        <div className={p.container}>
          <p className={p.chapterHead}><b>02</b><span>Leadership</span></p>
          <h2 id="leadership-title" className="visually-hidden">Leadership</h2>
          <div className={styles.leaders}>
            {LEADERS.map((leader) => (
              <article key={leader.name} className={styles.leader}>
                <div className={styles.portrait}>
                  <img src={leader.portrait.src} width={leader.portrait.width} height={leader.portrait.height} alt={leader.name}
                    loading="lazy" decoding="async" className={styles.photo} style={{ objectPosition: leader.portrait.focus }} />
                </div>
                <div className={styles.text}>
                  <h3 className={styles.name}>{leader.name}</h3>
                  <p className={styles.role}>{leader.role}</p>
                  {leader.about.map((line) => <p key={line} className={styles.about}>{line}</p>)}
                  <a href={leader.linkedIn} target="_blank" rel="noopener" className={styles.linkedIn}>
                    LinkedIn<span aria-hidden="true"> ↗</span><span className="visually-hidden"> (opens in a new tab)</span>
                  </a>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <Talk />
    </main>
  );
}
