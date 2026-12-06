// The home page, in the brief's order: vision, problem, solution, demonstration, everyone, depth, trust, conversion.
// The headlines and their support are the agreed copy. Every screen is real Silo, showing a synthetic company's data;
// the deeper detail (architecture, how each part works) is on the platform and security pages, not here.

import Link from 'next/link';
import type { ReactNode } from 'react';
import { LinkButton } from '../../components/button.component.tsx';
import { ProductShot } from '../../components/productShot.component.tsx';
import { Tabs } from '../../components/tabs.component.tsx';
import { DEMO_HREF, SITE } from '../../utils/site.util.ts';
import { Closing } from '../shared/closing.view.tsx';
import act from '../../../public/product/act.png';
import ask from '../../../public/product/ask.png';
import simulate from '../../../public/product/simulate.png';
import understand from '../../../public/product/understand.png';
import s from './home.view.module.css';

function Tick() {
  return <svg viewBox="0 0 16 16" className={s.tick} aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function Eyebrow({ children, dark = false }: { children: string; dark?: boolean }) {
  return <p className={[s.eyebrow, dark ? s.eyebrowDark : ''].join(' ')}>{children}</p>;
}

// ------------------------------------------------------------------------------------------------ 01 vision

function Hero() {
  return (
    <section className={s.hero} aria-labelledby="hero-title">
      <div className={[s.container, s.heroGrid].join(' ')}>
        <div className={s.heroCopy}>
          <p className={s.badge}><span className={s.badgeDot} aria-hidden="true" />{SITE.positioning.replace(/\.$/, '')}</p>
          <h1 id="hero-title" className={s.heroTitle}>Intelligence <span className={s.accent}>without boundaries.</span></h1>
          <p className={s.heroLead}>Connect your systems. Understand your entire organisation. Make decisions with the full picture.</p>
          <div className={s.ctaRow}>
            <LinkButton href={DEMO_HREF} arrow>Book a demonstration</LinkButton>
            <LinkButton href="/platform" variant="secondary">Explore the platform</LinkButton>
          </div>
          <p className={s.heroLine}>Connect anything. Understand everything. Act with control.</p>
        </div>
        <div className={s.heroVisual}>
          <ProductShot image={ask} priority sizes="(max-width: 1100px) 100vw, 540px"
            alt="Silo answering “Which customer orders are at risk if Northgate Metals can’t deliver?” with six sales orders, their customers, parts, quantities, values and due dates, read from the ERP." />
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ the systems

const SYSTEMS = ['ERP', 'CRM', 'Finance', 'Production', 'Warehouse', 'Maintenance', 'Projects', 'Procurement', 'HR', 'Email', 'Spreadsheets', 'Databases', 'Documents', 'Sensors'];

function Systems() {
  return (
    <section className={s.systems} aria-label="The systems Silo works across">
      <p className={s.systemsLead}>Across the systems your business already runs on</p>
      <div className={s.marquee} aria-hidden="true">
        <div className={s.marqueeTrack}>
          {[...SYSTEMS, ...SYSTEMS].map((name, i) => <span key={i} className={s.marqueeItem}>{name}<span className={s.marqueeDot} /></span>)}
        </div>
      </div>
      <p className="visually-hidden">{SYSTEMS.join(', ')}.</p>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 02 problem

function Problem() {
  return (
    <section className={s.section} aria-labelledby="problem-title">
      <div className={s.container}>
        <div className={s.split}>
          <div>
            <Eyebrow>The problem</Eyebrow>
            <h2 id="problem-title" className={s.title}>Your business operates as one organisation. <span className={s.muted}>Your technology doesn’t.</span></h2>
          </div>
          <p className={[s.lead, s.splitAside].join(' ')}>Information is fragmented. Systems operate independently. Decisions are made without the full picture.</p>
        </div>
        <div className={s.integration}>
          <h3 className={s.integrationTitle}>People have become the integration layer.</h3>
          <p className={s.integrationChores}>
            <span>Chasing colleagues.</span> <span>Searching systems.</span> <span>Reconciling spreadsheets.</span>
          </p>
          <p className={s.integrationText}>Piecing together information just to make a decision.</p>
          <p className={s.integrationBetter}>There is a better way.</p>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 03 solution

const PRINCIPLES = [
  ['Connect', 'Bring your existing systems into a connected intelligence environment.'],
  ['Understand', 'Uncover relationships, dependencies and consequences across your organisation.'],
  ['Act', 'Make informed decisions and translate intelligence into controlled action.'],
] as const;

function Solution() {
  return (
    <section className={s.band} aria-labelledby="silo-title">
      <div className={s.bandGlow} aria-hidden="true" />
      <div className={[s.container, s.bandInner].join(' ')}>
        <Eyebrow dark>Silo</Eyebrow>
        <h2 id="silo-title" className={[s.title, s.bandTitle].join(' ')}>One organisation. <span className={s.accentLight}>Connected intelligence.</span></h2>
        <p className={s.bandLead}>Silo is the intelligence layer across your existing systems, transforming fragmented information into a connected understanding of your business.</p>
        <div className={s.pillars}>
          {PRINCIPLES.map(([title, text], i) => (
            <div key={title} className={s.pillar}>
              <span className={s.pillarNumber}>{String(i + 1).padStart(2, '0')}</span>
              <h3 className={s.pillarTitle}>{title}</h3>
              <p className={s.pillarText}>{text}</p>
            </div>
          ))}
        </div>
        <p className={s.bandClose}>Keep your systems. Unlock their collective intelligence.</p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 04 demonstration

function Stage({ title, text, story, visual }: { title: string; text: string; story: string; visual: ReactNode }) {
  return (
    <div className={s.stage}>
      <div className={s.stageCopy}>
        <h3 className={s.stageTitle}>{title}</h3>
        <p className={s.stageText}>{text}</p>
        <p className={s.stageStory}>{story}</p>
      </div>
      <div className={s.stageVisual}>{visual}</div>
    </div>
  );
}

const shot = (image: typeof ask, alt: string) => <ProductShot image={image} alt={alt} sizes="(max-width: 920px) 100vw, 640px" />;

function QuestionToAction() {
  return (
    <section id="question-to-action" className={[s.section, s.sectionTinted].join(' ')} aria-labelledby="action-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>From question to action</Eyebrow>
          <h2 id="action-title" className={s.title}>Go beyond knowing. <span className={s.accent}>Start understanding.</span></h2>
          <p className={s.lead}>One story in four real screens: a critical supplier becomes unavailable.</p>
        </div>
        <Tabs label="From question to action" variant="steps" tabs={[
          {
            id: 'ask', label: 'Ask', hint: 'Which orders are at risk?',
            content: <Stage title="Ask"
              text="Ask complex operational questions in natural language, without needing to know which systems hold the answers."
              story="Asked which customer orders are at risk if Northgate Metals can’t deliver, Silo finds six, and says which system it read and when."
              visual={shot(ask, 'Silo answering “Which customer orders are at risk if Northgate Metals can’t deliver?” with a table of six sales orders, read from the ERP.')} />,
          },
          {
            id: 'understand', label: 'Understand', hint: 'How is it connected?',
            content: <Stage title="Understand"
              text="Uncover relationships, dependencies and consequences across your connected organisation, supported by source evidence."
              story="Each of sales order SO-4821’s properties says where it came from, and its links lead to the customer, the part and the production run."
              visual={shot(understand, 'The page for sales order SO-4821: each property with the system it comes from, and links to its customer, part and production run.')} />,
          },
          {
            id: 'simulate', label: 'Simulate', hint: 'What happens if…?',
            content: <Stage title="Simulate"
              text="Explore possible outcomes, compare responses and understand the potential consequences of decisions before making them."
              story="A scenario where Northgate Metals can’t deliver reaches 18 parts, orders and production runs, and shows the path to each."
              visual={shot(simulate, 'The scenario “Northgate Metals can’t deliver”, reaching 18 objects, each listed with the path from the supplier that reached it.')} />,
          },
          {
            id: 'act', label: 'Act', hint: 'Change it, with control',
            content: <Stage title="Act"
              text="Move from understanding to supported execution with permissions, approvals and accountability."
              story="Moving purchase order PO-1182 to another supplier waits for approval, showing before and after, and that it can be undone."
              visual={shot(act, 'An approval to change purchase order PO-1182’s supplier from SUP-01 to SUP-02, showing before and after and that it can be undone.')} />,
          },
        ]} />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 05 everyone

const QUESTIONS = [
  ['Leadership', 'Where is our greatest operational exposure?'],
  ['Operations', 'What’s preventing us from meeting demand?'],
  ['Finance', 'Where are costs increasing, and why?'],
  ['Procurement', 'What happens if this supplier fails?'],
  ['Engineering', 'Which operations depend on this asset?'],
  ['IT', 'How is information connected and governed?'],
] as const;

function Everyone() {
  return (
    <section className={s.section} aria-labelledby="everyone-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>Built for everyone</Eyebrow>
          <h2 id="everyone-title" className={s.title}>Different people. Different questions. <span className={s.accent}>One intelligence layer.</span></h2>
          <p className={s.lead}>
            From the boardroom to the factory floor, everyone makes decisions that shape your organisation. Silo adapts to the
            person, the problem and the context — making complex operational intelligence accessible without compromising its depth.
          </p>
        </div>
        <div className={s.teams}>
          {QUESTIONS.map(([team, question]) => (
            <div key={team} className={s.teamCard}>
              <p className={s.teamName}>{team}</p>
              <p className={s.teamQuestion}>“{question}”</p>
            </div>
          ))}
        </div>
        <div className={s.everyoneClose}>
          <p className={s.statement}>Intelligence shouldn’t be limited by job title or technical ability.</p>
          <p className={s.note}>Accessible, not unrestricted: everyone sees only what they are allowed to, and changes wait for approval.</p>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 06 depth

const CAPABILITIES = [
  ['Dynamic connectivity', 'Connect existing systems without rebuilding your technology landscape.'],
  ['Adaptive ontology', 'Create a connected understanding of your organisation, its entities and their relationships.'],
  ['Cross-system reasoning', 'Investigate questions that extend beyond the boundaries of individual applications.'],
  ['Operational simulation', 'Explore potential outcomes before committing to decisions.'],
  ['Governed execution', 'Translate intelligence into supported actions within defined organisational controls.'],
] as const;

function Technology() {
  return (
    <section className={[s.section, s.sectionTinted].join(' ')} aria-labelledby="technology-title">
      <div className={s.container}>
        <div className={s.split}>
          <div>
            <Eyebrow>Technology</Eyebrow>
            <h2 id="technology-title" className={s.title}>More than artificial intelligence. <span className={s.accent}>Organisational intelligence.</span></h2>
          </div>
          <div className={s.splitAside}>
            <p className={s.lead}>Built to understand the relationships that make your organisation work.</p>
            <Link href="/platform" className={s.moreLink}>See the architecture <span aria-hidden="true">→</span></Link>
          </div>
        </div>
        <ul className={s.capabilities}>
          {CAPABILITIES.map(([title, text], i) => (
            <li key={title} className={s.capability}>
              <span className={s.cardNumber}>{String(i + 1).padStart(2, '0')}</span>
              <h3 className={s.cardTitle}>{title}</h3>
              <p className={s.cardText}>{text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 07 trust

export const SECURITY_POINTS = [
  ['Permission-aware intelligence', 'Silo answers as the person asking, reading only what they may see.'],
  ['Source evidence and lineage', 'Every figure says which system it came from and when it was read.'],
  ['Policy-controlled execution', 'Changes run only as defined actions, under rules you set.'],
  ['Human approval workflows', 'Changes wait for the people your policy names.'],
  ['Read-in-place architecture', 'Your data stays in your systems unless you choose to keep a copy.'],
  ['Action verification', 'A connection may write only after Silo proves it can write, check and undo.'],
  ['Accountability and auditability', 'Who asked, who approved and what changed, in a tamper-evident log.'],
] as const;

function Security() {
  return (
    <section className={s.section} aria-labelledby="security-title">
      <div className={s.container}>
        <div className={s.split}>
          <div>
            <Eyebrow>Security</Eyebrow>
            <h2 id="security-title" className={s.title}>Intelligence without boundaries. <span className={s.accent}>Never without control.</span></h2>
          </div>
          <div className={s.splitAside}>
            <p className={s.lead}>Enterprise intelligence should never come at the expense of enterprise security. Silo is designed around controlled access, traceable information and accountable execution.</p>
          </div>
        </div>
        <ul className={s.securityList}>
          {SECURITY_POINTS.map(([title, text]) => (
            <li key={title} className={s.securityItem}>
              <Tick />
              <span><strong>{title}.</strong> {text}</span>
            </li>
          ))}
        </ul>
        <div className={s.securityClose}>
          <p className={s.statement}>Your information. Your permissions. Your control.</p>
          <LinkButton href="/security" variant="secondary" arrow>How Silo keeps control</LinkButton>
        </div>
      </div>
    </section>
  );
}

export function Home() {
  return (
    <main id="main">
      <Hero />
      <Systems />
      <Problem />
      <Solution />
      <QuestionToAction />
      <Everyone />
      <Technology />
      <Security />
      <Closing />
    </main>
  );
}
