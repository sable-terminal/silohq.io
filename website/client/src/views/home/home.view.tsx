// The home page, in the brief's order (vision, problem, solution, demonstration, depth, everyone, trust, conversion),
// laid out after the Gro site (8 Dec 2026): a hero with the product in a window and what it shows beside it, a band of
// promises, three steps as cards, a walk through, a grid of what Silo does, questions answered, and a closing card.
// The headlines and their support are the agreed copy. Every screen is real Silo, showing a synthetic company's data;
// the deeper detail (architecture, how each part works) is on the platform and security pages, not here. Nothing claims
// a customer, a result, a figure, a testimonial, a logo or a certification (docs/siloWebsite.doc.md).

import Link from 'next/link';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { ProductShot } from '../../components/productShot.component.tsx';
import { DEMO_HREF, SITE } from '../../utils/site.util.ts';
import { Closing } from '../shared/closing.view.tsx';
import { Walkthrough } from './walkthrough.view.tsx';
import act from '../../../public/product/act.png';
import ask from '../../../public/product/ask.png';
import simulate from '../../../public/product/simulate.png';
import understand from '../../../public/product/understand.png';
import s from './home.view.module.css';

function Eyebrow({ children }: { children: string }) {
  return <p className={s.eyebrow}>{children}</p>;
}

// ------------------------------------------------------------------------------------------------ 01 vision

function Hero() {
  return (
    <section className={s.hero} aria-labelledby="hero-title">
      <div className={s.heroWash} aria-hidden="true" />
      <div className={[s.container, s.heroGrid].join(' ')}>
        <div className={s.heroCopy}>
          <p className={s.badge}><span className={s.badgeDot} aria-hidden="true" />{SITE.positioning.replace(/\.$/, '')}</p>
          <h1 id="hero-title" className={s.heroTitle}>Intelligence <span className={s.accent}>without boundaries.</span></h1>
          <p className={s.heroLead}>Connect your systems. Understand your entire organisation. Make decisions with the full picture.</p>
          <div className={s.ctaRow}>
            <LinkButton href={DEMO_HREF} arrow>Book a demonstration</LinkButton>
            <LinkButton href="/platform" variant="secondary">Explore the platform</LinkButton>
          </div>
          <ul className={s.ticks}>
            <li><Icon name="tick" size={15} />Keep the systems you have</li>
            <li><Icon name="tick" size={15} />Every figure says where it came from</li>
            <li><Icon name="tick" size={15} />Nothing changes without approval</li>
          </ul>
        </div>
        <div className={s.heroVisual}>
          <div className={s.orbViolet} aria-hidden="true" />
          <div className={s.orbAmber} aria-hidden="true" />
          <div className={s.heroShot}>
            <ProductShot image={ask} priority sizes="(max-width: 1100px) 100vw, 560px"
              alt="Silo answering “Which customer orders are at risk if Northgate Metals can’t deliver?” with six sales orders, their customers, parts, quantities, values and due dates, read from the ERP." />
          </div>
          {/* What the screen beside shows, said in a few words: the same synthetic company and its data. */}
          <div className={[s.float, s.floatTop].join(' ')} aria-hidden="true">
            <span className={s.floatIcon} data-tone="violet"><Icon name="message" size={16} /></span>
            <span><strong>6 orders at risk</strong><small>if Northgate Metals can’t deliver</small></span>
          </div>
          <div className={[s.float, s.floatMid].join(' ')} aria-hidden="true">
            <span className={s.floatIcon} data-tone="blue"><Icon name="search" size={16} /></span>
            <span><strong>Read from the ERP</strong><small>Every figure, with its source</small></span>
          </div>
          <div className={[s.float, s.floatLow].join(' ')} aria-hidden="true">
            <span className={s.floatIcon} data-tone="green"><Icon name="check" size={16} /></span>
            <span><strong>Waiting for approval</strong><small>PO-1182, and it can be undone</small></span>
          </div>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ the promises

const PROMISES: readonly { icon: IconName; title: string; text: string }[] = [
  { icon: 'plug', title: 'Keep your systems', text: 'Silo reads them where they are' },
  { icon: 'search', title: 'Every figure sourced', text: 'Which system, and when it was read' },
  { icon: 'shield', title: 'Nothing changes unapproved', text: 'Changes wait for the people you name' },
  { icon: 'pin', title: 'Hosted in the UK', text: 'In London, on Google Cloud' },
];

function Promises() {
  return (
    <section className={s.promises} aria-label="What Silo promises">
      <ul className={[s.container, s.promiseRow].join(' ')}>
        {PROMISES.map((p) => (
          <li key={p.title} className={s.promise}>
            <span className={s.promiseIcon}><Icon name={p.icon} size={18} /></span>
            <span><strong>{p.title}</strong><small>{p.text}</small></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 02 problem

function Problem() {
  return (
    <section className={s.section} aria-labelledby="problem-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>The problem</Eyebrow>
          <h2 id="problem-title" className={s.title}>Your business operates as one organisation. <span className={s.muted}>Your technology doesn’t.</span></h2>
          <p className={s.lead}>Information is fragmented. Systems operate independently. Decisions are made without the full picture.</p>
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

const PRINCIPLES: readonly { icon: IconName; tone: string; title: string; text: string }[] = [
  { icon: 'plug', tone: 'violet', title: 'Connect', text: 'Bring your existing systems into a connected intelligence environment.' },
  { icon: 'network', tone: 'blue', title: 'Understand', text: 'Uncover relationships, dependencies and consequences across your organisation.' },
  { icon: 'zap', tone: 'amber', title: 'Act', text: 'Make informed decisions and translate intelligence into controlled action.' },
];

function Solution() {
  return (
    <section id="how-it-works" className={s.section} aria-labelledby="silo-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>How it works</Eyebrow>
          <h2 id="silo-title" className={s.title}>One organisation. <span className={s.accent}>Connected intelligence.</span></h2>
          <p className={s.lead}>Silo is the intelligence layer across your existing systems, transforming fragmented information into a connected understanding of your business.</p>
        </div>
        <ol className={s.stepsRow}>
          {PRINCIPLES.map((p, i) => (
            <li key={p.title} className={s.stepCard}>
              <div className={s.stepTop}>
                <span className={s.stepIcon} data-tone={p.tone}><Icon name={p.icon} size={20} /></span>
                <span className={s.stepNumber}>{String(i + 1).padStart(2, '0')}</span>
              </div>
              <h3 className={s.cardTitle}>{p.title}</h3>
              <p className={s.cardText}>{p.text}</p>
            </li>
          ))}
        </ol>
        <p className={s.statementCenter}>Keep your systems. Unlock their collective intelligence.</p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 04 demonstration

function QuestionToAction() {
  return (
    <section id="question-to-action" className={[s.section, s.walkSection].join(' ')} aria-labelledby="action-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>From question to action</Eyebrow>
          <h2 id="action-title" className={s.title}>Go beyond knowing. <span className={s.accent}>Start understanding.</span></h2>
          <p className={s.lead}>One story in four real screens: a critical supplier becomes unavailable.</p>
        </div>
        <Walkthrough steps={[
          {
            id: 'ask', title: 'Ask', image: ask,
            text: 'Ask complex operational questions in natural language, without needing to know which systems hold the answers.',
            story: 'Asked which customer orders are at risk if Northgate Metals can’t deliver, Silo finds six, and says which system it read and when.',
            alt: 'Silo answering “Which customer orders are at risk if Northgate Metals can’t deliver?” with a table of six sales orders, read from the ERP.',
          },
          {
            id: 'understand', title: 'Understand', image: understand,
            text: 'Uncover relationships, dependencies and consequences across your connected organisation, supported by source evidence.',
            story: 'Each of sales order SO-4821’s properties says where it came from, and its links lead to the customer, the part and the production run.',
            alt: 'The page for sales order SO-4821: each property with the system it comes from, and links to its customer, part and production run.',
          },
          {
            id: 'simulate', title: 'Simulate', image: simulate,
            text: 'Explore possible outcomes, compare responses and understand the potential consequences of decisions before making them.',
            story: 'A scenario where Northgate Metals can’t deliver reaches 18 parts, orders and production runs, and shows the path to each.',
            alt: 'The scenario “Northgate Metals can’t deliver”, reaching 18 objects, each listed with the path from the supplier that reached it.',
          },
          {
            id: 'act', title: 'Act', image: act,
            text: 'Move from understanding to supported execution with permissions, approvals and accountability.',
            story: 'Moving purchase order PO-1182 to another supplier waits for approval, showing before and after, and that it can be undone.',
            alt: 'An approval to change purchase order PO-1182’s supplier, showing before and after and that it can be undone.',
          },
        ]} />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 05 depth

function Technology() {
  return (
    <section className={s.section} aria-labelledby="technology-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>Technology</Eyebrow>
          <h2 id="technology-title" className={s.title}>More than artificial intelligence. <span className={s.accent}>Organisational intelligence.</span></h2>
          <p className={s.lead}>Built to understand the relationships that make your organisation work.</p>
        </div>
        <ul className={s.bento}>
          <li className={[s.tile, s.tileWide].join(' ')} data-tone="violet">
            <div className={s.tileCopy}>
              <span className={s.tileIcon}><Icon name="message" size={16} /></span>
              <h3 className={s.tileTitle}>Cross-system reasoning</h3>
              <p className={s.tileText}>Investigate questions that extend beyond the boundaries of individual applications.</p>
            </div>
            <div className={s.chat} aria-hidden="true">
              <span className={s.bubbleAsk}>Which orders are at risk if Northgate Metals can’t deliver?</span>
              <span className={s.bubbleAnswer}>6 sales orders, read from the ERP.</span>
            </div>
          </li>
          <li className={[s.tile, s.tileWide].join(' ')} data-tone="blue">
            <div className={s.tileCopy}>
              <span className={s.tileIcon}><Icon name="branch" size={16} /></span>
              <h3 className={s.tileTitle}>Operational simulation</h3>
              <p className={s.tileText}>Explore potential outcomes before committing to decisions.</p>
            </div>
            <div className={s.reach} aria-hidden="true">
              <span className={s.reachFigure}>18</span>
              <span className={s.reachWords}>parts, orders and runs reached</span>
            </div>
          </li>
          <li className={s.tile} data-tone="amber">
            <span className={s.tileIcon}><Icon name="plug" size={16} /></span>
            <h3 className={s.tileTitle}>Dynamic connectivity</h3>
            <p className={s.tileText}>Connect existing systems without rebuilding your technology landscape.</p>
          </li>
          <li className={s.tile} data-tone="green">
            <span className={s.tileIcon}><Icon name="layers" size={16} /></span>
            <h3 className={s.tileTitle}>Adaptive ontology</h3>
            <p className={s.tileText}>Create a connected understanding of your organisation, its entities and their relationships.</p>
          </li>
          <li className={s.tile} data-tone="rose">
            <span className={s.tileIcon}><Icon name="shield" size={16} /></span>
            <h3 className={s.tileTitle}>Governed execution</h3>
            <p className={s.tileText}>Translate intelligence into supported actions within defined organisational controls.</p>
          </li>
          <li className={s.tile} data-tone="grey">
            <span className={s.tileIcon}><Icon name="lock" size={16} /></span>
            <h3 className={s.tileTitle}>Permission-aware</h3>
            <p className={s.tileText}>Silo answers as the person asking, reading only what they may see.</p>
          </li>
        </ul>
        <p className={s.centerLink}><Link href="/platform" className={s.moreLink}>See the architecture <span aria-hidden="true">→</span></Link></p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 06 everyone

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
    <section className={[s.section, s.tinted].join(' ')} aria-labelledby="everyone-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>Built for everyone</Eyebrow>
          <h2 id="everyone-title" className={s.title}>Different people. Different questions. <span className={s.accent}>One intelligence layer.</span></h2>
          <p className={s.lead}>
            From the boardroom to the factory floor, everyone makes decisions that shape your organisation. Silo adapts to the
            person, the problem and the context — making complex operational intelligence accessible without compromising its depth.
          </p>
        </div>
        <ul className={s.teams}>
          {QUESTIONS.map(([team, question]) => (
            <li key={team} className={s.teamCard}>
              <p className={s.teamQuestion}>“{question}”</p>
              <p className={s.teamName}><span className={s.teamInitial} aria-hidden="true">{team.slice(0, 1)}</span>{team}</p>
            </li>
          ))}
        </ul>
        <div className={s.everyoneClose}>
          <p className={s.statement}>Intelligence shouldn’t be limited by job title or technical ability.</p>
          <p className={s.note}>Accessible, not unrestricted: everyone sees only what they are allowed to, and changes wait for approval.</p>
        </div>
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
        <div className={s.securityGrid}>
          <div>
            <Eyebrow>Security</Eyebrow>
            <h2 id="security-title" className={s.title}>Intelligence without boundaries. <span className={s.accent}>Never without control.</span></h2>
            <p className={s.lead}>Enterprise intelligence should never come at the expense of enterprise security. Silo is designed around controlled access, traceable information and accountable execution.</p>
            <div className={s.securityCta}>
              <LinkButton href="/security" variant="secondary" arrow>How Silo keeps control</LinkButton>
            </div>
          </div>
          <ul className={s.securityList}>
            {SECURITY_POINTS.map(([title, text]) => (
              <li key={title} className={s.securityItem}>
                <span className={s.securityTick}><Icon name="tick" size={14} /></span>
                <span><strong>{title}.</strong> {text}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className={s.statementCenter}>Your information. Your permissions. Your control.</p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ questions

/** Each answer says only what docs/siloWebsite.doc.md lists as built. */
const FAQ = [
  ['Does Silo copy our data?',
    'No, unless you choose to. Silo reads your systems where they are, as the person asking. A copy is kept only where you switch one on.'],
  ['Which systems can Silo connect to?',
    'Systems with an API (REST, GraphQL, SOAP or OData), databases (PostgreSQL, SQL Server, Oracle, MySQL), warehouses (Snowflake, BigQuery, Databricks), SFTP, email, HL7 and file imports including EDI. Where a system has documentation but no ready connection, Silo drafts one from it, and a person reviews it before it goes live.'],
  ['Can Silo change things in our systems?',
    'Only as actions you define, and only through a connection that has passed a write test. Each change waits for the people your policy names: they see before and after, and approve exactly what they read. Where the system allows, a change can be reverted from its receipt.'],
  ['Who sees what?',
    'Everyone sees only what they may see. Silo reads as the person asking, under their roles, scopes and field policies, and every figure says which system it came from.'],
  ['Does the AI run queries or write data?',
    'No. The language model plans what to read; it never runs a query or writes data, and every result is bounded.'],
  ['Where is Silo hosted?',
    'Silo is hosted in the UK, in London. The same codebase is built to run in a dedicated environment, in your own cloud or on your premises: talk to us about which suits you.'],
  ['How do we start?',
    'Book a demonstration. We are welcoming founding customer partners, and we will scope a pilot with you.'],
] as const;

function Questions() {
  return (
    <section className={s.section} aria-labelledby="faq-title">
      <div className={[s.container, s.faqWrap].join(' ')}>
        <h2 id="faq-title" className={[s.title, s.faqTitle].join(' ')}>Questions, answered.</h2>
        <div className={s.faq}>
          {FAQ.map(([q, a]) => (
            <details key={q} className={s.faqItem}>
              <summary className={s.faqQuestion}>{q}<span className={s.faqPlus} aria-hidden="true"><Icon name="plus" size={14} /></span></summary>
              <p className={s.faqAnswer}>{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Home() {
  return (
    <main id="main">
      <Hero />
      <Promises />
      <Problem />
      <Solution />
      <QuestionToAction />
      <Technology />
      <Everyone />
      <Security />
      <Questions />
      <Closing />
    </main>
  );
}
