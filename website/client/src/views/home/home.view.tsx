// The home page, in the brief's order (vision, problem, solution, demonstration, depth, everyone, trust, conversion),
// laid out after the Gro site (8 Dec 2026): a hero with the product in a window and what it shows beside it, a band of
// promises, three steps as cards, a walk through, a grid of what Silo does, questions answered, and a closing card.
// The copy is the founders' of 8 Dec 2026: from accessing intelligence to putting it to work, so asking is the way in,
// never the point. Every screen is real Silo, showing a synthetic company's data;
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
          <p className={s.heroLead}>Connect your systems. Solve complex problems. Make better decisions and turn them into action.</p>
          <div className={s.ctaRow}>
            <LinkButton href={DEMO_HREF} arrow>Book a demonstration</LinkButton>
            <LinkButton href="/platform" variant="secondary">Explore the platform</LinkButton>
          </div>
          <ul className={s.ticks}>
            <li><Icon name="tick" size={15} />Keep the systems you have</li>
            <li><Icon name="tick" size={15} />Intelligence grounded in evidence</li>
            <li><Icon name="tick" size={15} />Action without losing control</li>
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
            <span className={s.floatIcon} data-tone="violet"><Icon name="search" size={16} /></span>
            <span><strong>6 orders at risk</strong><small>if Northgate Metals can’t deliver</small></span>
          </div>
          <div className={[s.float, s.floatMid].join(' ')} aria-hidden="true">
            <span className={s.floatIcon} data-tone="blue"><Icon name="layers" size={16} /></span>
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
  { icon: 'plug', title: 'Keep your systems', text: 'Unlock more from the technology you already have' },
  { icon: 'search', title: 'Intelligence you can trust', text: 'Every insight traceable to its source' },
  { icon: 'shield', title: 'Controlled execution', text: 'Your permissions, policies and approvals' },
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
          <p className={s.lead}>Information is fragmented. Systems operate independently. Even straightforward business processes become unnecessarily complex.</p>
        </div>
        <div className={s.integration}>
          <h3 className={s.integrationTitle}>People have become the integration layer.</h3>
          <p className={s.integrationChores}>
            <span>Chasing colleagues.</span> <span>Searching systems.</span> <span>Reconciling spreadsheets.</span> <span>Repeating manual processes.</span>
          </p>
          <p className={s.integrationText}>Spending more time piecing together information than doing something with it.</p>
          <p className={s.integrationBetter}>There is a better way.</p>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 03 solution

const PRINCIPLES: readonly { icon: IconName; tone: string; title: string; text: string }[] = [
  { icon: 'plug', tone: 'violet', title: 'Connect', text: 'Bring your existing systems together without replacing the technology your organisation depends on.' },
  { icon: 'network', tone: 'blue', title: 'Understand', text: 'Build a connected understanding of your organisation, its processes, relationships and dependencies.' },
  { icon: 'zap', tone: 'amber', title: 'Act', text: 'Solve operational problems, explore decisions and execute complex business processes within your organisational controls.' },
];

function Solution() {
  return (
    <section id="how-it-works" className={s.section} aria-labelledby="silo-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>How it works</Eyebrow>
          <h2 id="silo-title" className={s.title}>One organisation. <span className={s.accent}>Connected intelligence.</span></h2>
          <p className={s.lead}>Silo connects your existing systems, understands how your organisation operates and gives your people the intelligence and tools to do more with them.</p>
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

function InAction() {
  return (
    <section id="in-action" className={[s.section, s.walkSection].join(' ')} aria-labelledby="action-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>Intelligence in action</Eyebrow>
          <h2 id="action-title" className={s.title}>From complex problems <span className={s.accent}>to meaningful outcomes.</span></h2>
          <p className={s.lead}>Investigate disruptions, understand their impact, explore possible responses and put decisions into action — all within one connected environment.</p>
          <p className={s.storyIntro}>One story in four real screens: a critical supplier becomes unavailable.</p>
        </div>
        <Walkthrough steps={[
          {
            id: 'investigate', title: 'Investigate', image: ask,
            text: 'Identify problems and uncover their wider operational impact without manually searching across disconnected systems.',
            story: 'Silo identifies six customer orders at risk if Northgate Metals can’t deliver, with evidence read directly from the ERP.',
            alt: 'Silo answering “Which customer orders are at risk if Northgate Metals can’t deliver?” with a table of six sales orders, read from the ERP.',
          },
          {
            id: 'understand', title: 'Understand', image: understand,
            text: 'Discover how different parts of your organisation interact, uncovering dependencies and consequences that individual systems cannot show alone.',
            story: 'Sales order SO-4821 is connected to its customer, part and production run, with every property traceable to its source.',
            alt: 'The page for sales order SO-4821: each property with the system it comes from, and links to its customer, part and production run.',
          },
          {
            id: 'simulate', title: 'Simulate', image: simulate,
            text: 'Explore alternative responses and understand their potential consequences before committing to a decision.',
            story: 'A scenario where Northgate Metals can’t deliver reveals 18 affected parts, orders and production runs, and the path by which each is affected.',
            alt: 'The scenario “Northgate Metals can’t deliver”, reaching 18 objects, each listed with the path from the supplier that reached it.',
          },
          {
            id: 'execute', title: 'Execute', image: act,
            text: 'Turn decisions into controlled actions across your existing systems, without losing visibility or accountability.',
            story: 'A proposed supplier change for purchase order PO-1182 is prepared for approval, with the change before and after, and how it can be undone, clearly presented.',
            alt: 'An approval to change purchase order PO-1182’s supplier, showing before and after and that it can be undone.',
          },
        ]} />
        <p className={s.statementCenter}>Don’t just understand what’s happening. Do something about it.</p>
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
          <p className={s.lead}>An intelligence platform built around how your organisation actually operates — not the boundaries of individual applications.</p>
        </div>
        <ul className={s.bento}>
          <li className={[s.tile, s.tileWide].join(' ')} data-tone="violet">
            <div className={s.tileCopy}>
              <span className={s.tileIcon}><Icon name="network" size={16} /></span>
              <h3 className={s.tileTitle}>Cross-system reasoning</h3>
              <p className={s.tileText}>Solve complex operational problems using information and relationships across your connected systems.</p>
            </div>
            {/* The trace behind the walk through's first screen: from the supplier, through its parts, to the orders. */}
            <ol className={s.trace} aria-hidden="true">
              <li><small>Supplier</small>Northgate Metals</li>
              <li><small>Parts</small>The parts it supplies</li>
              <li data-end=""><small>Sales orders · ERP</small>6 at risk</li>
            </ol>
          </li>
          <li className={[s.tile, s.tileWide].join(' ')} data-tone="blue">
            <div className={s.tileCopy}>
              <span className={s.tileIcon}><Icon name="branch" size={16} /></span>
              <h3 className={s.tileTitle}>Operational simulation</h3>
              <p className={s.tileText}>Explore possibilities, compare responses and understand potential consequences before acting.</p>
            </div>
            <div className={s.reach} aria-hidden="true">
              <span className={s.reachFigure}>18</span>
              <span className={s.reachWords}>parts, orders and runs reached</span>
            </div>
          </li>
          <li className={s.tile} data-tone="amber">
            <span className={s.tileIcon}><Icon name="plug" size={16} /></span>
            <h3 className={s.tileTitle}>Dynamic connectivity</h3>
            <p className={s.tileText}>Extend intelligence across your existing technology landscape without rebuilding it.</p>
          </li>
          <li className={s.tile} data-tone="green">
            <span className={s.tileIcon}><Icon name="layers" size={16} /></span>
            <h3 className={s.tileTitle}>Adaptive ontology</h3>
            <p className={s.tileText}>Build a connected understanding of your organisation, its entities, relationships and dependencies.</p>
          </li>
          <li className={s.tile} data-tone="rose">
            <span className={s.tileIcon}><Icon name="workflow" size={16} /></span>
            <h3 className={s.tileTitle}>Adaptive capabilities</h3>
            <p className={s.tileText}>Adapt intelligence and workflows to the way your organisation operates, rather than forcing your people to work around rigid software.</p>
          </li>
          <li className={s.tile} data-tone="grey">
            <span className={s.tileIcon}><Icon name="shield" size={16} /></span>
            <h3 className={s.tileTitle}>Governed execution</h3>
            <p className={s.tileText}>Translate decisions into controlled, traceable actions across your connected systems.</p>
          </li>
        </ul>
        <p className={s.centerLink}><Link href="/platform" className={s.moreLink}>See the architecture <span aria-hidden="true">→</span></Link></p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 06 everyone

const TEAMS = [
  ['Leadership', 'Understand operational exposure, evaluate strategic decisions and anticipate their wider impact.'],
  ['Operations', 'Investigate disruptions, identify bottlenecks and coordinate operational responses.'],
  ['Finance', 'Reconcile information, investigate cost variances and understand financial performance.'],
  ['Procurement', 'Assess supplier risk, evaluate alternatives and prepare purchasing decisions.'],
  ['Engineering', 'Investigate dependencies, reconcile configurations and support complex engineering processes.'],
  ['IT', 'Connect systems, govern information and maintain visibility over organisational intelligence.'],
] as const;

function Everyone() {
  return (
    <section className={[s.section, s.tinted].join(' ')} aria-labelledby="everyone-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>Built for everyone</Eyebrow>
          <h2 id="everyone-title" className={s.title}>Different people. Different challenges. <span className={s.accent}>One intelligence layer.</span></h2>
          <p className={s.lead}>From the boardroom to the factory floor, Silo adapts to the person, the objective and the operational context.</p>
          <p className={s.lead}>One platform that brings intelligence into the work your people already do.</p>
        </div>
        <ul className={s.teams}>
          {TEAMS.map(([team, work]) => (
            <li key={team} className={s.teamCard}>
              <h3 className={s.teamName}><span className={s.teamInitial} aria-hidden="true">{team.slice(0, 1)}</span>{team}</h3>
              <p className={s.teamWork}>{work}</p>
            </li>
          ))}
        </ul>
        <div className={s.everyoneClose}>
          <p className={s.statement}>Intelligence shouldn’t be limited by job title or technical ability.</p>
          <p className={s.note}>Accessible, not unrestricted. Every capability operates within your organisation’s permissions and policies.</p>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ 07 trust

export const SECURITY_POINTS = [
  ['Permission-aware intelligence', 'Intelligence operates within the access permissions of the individual.'],
  ['Source evidence and lineage', 'Trace information back to its originating system and when it was retrieved.'],
  ['Policy-controlled execution', 'Actions operate within defined organisational rules and controls.'],
  ['Human approval workflows', 'Decisions requiring approval remain with the people you authorise.'],
  ['Read-in-place architecture', 'Your data stays in your existing systems unless you choose to retain a copy.'],
  ['Action verification', 'Supported write operations are validated, with verification and reversal where available.'],
  ['Accountability and auditability', 'A tamper-evident record of who initiated, approved and executed each action.'],
] as const;

function Security() {
  return (
    <section className={s.section} aria-labelledby="security-title">
      <div className={s.container}>
        <div className={s.securityGrid}>
          <div>
            <Eyebrow>Security</Eyebrow>
            <h2 id="security-title" className={s.title}>Intelligence without boundaries. <span className={s.accent}>Never without control.</span></h2>
            <p className={s.lead}>Giving your organisation more intelligence shouldn’t mean giving up control.</p>
            <p className={s.lead}>Silo is designed around controlled access, traceable information and accountable execution — from the first investigation to the final action.</p>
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
  ['Does Silo replace our existing systems?',
    'No. Your systems stay the systems of record. Silo connects to them, reads them where they are, and writes to them only through actions you define and approve.'],
  ['Which systems can Silo connect to?',
    'Systems with an API (REST, GraphQL, SOAP or OData), databases (PostgreSQL, SQL Server, Oracle, MySQL), warehouses (Snowflake, BigQuery, Databricks), SFTP, email, HL7 and file imports including EDI. Where a system has documentation but no ready connection, Silo drafts one from it, and a person reviews it before it goes live.'],
  ['What kinds of business processes can Silo support?',
    'Work that crosses your systems and follows a procedure: reconciling records, checking a build against its design, preparing documents in your own Word and Excel templates, and putting the results back into the systems they belong to. Silo writes a skill for the process from a description, your sample files and templates, and asks about anything it cannot settle. Each version is tested against cases with known answers before it is approved. Every value says where it came from; anything Silo cannot verify is flagged for a person, never guessed.'],
  ['Can Silo execute actions across our systems?',
    'Yes, as actions you define, and only through a connection that has passed a write test. Each change waits for the people your policy names: they see before and after, and approve exactly what they read. Where the system allows, a change can be reverted from its receipt.'],
  ['Does Silo copy our data?',
    'No, unless you choose to. Silo reads your systems where they are, as the person asking. A copy is kept only where you switch one on.'],
  ['How are permissions and approvals enforced?',
    'Silo works as the person using it, under their roles, scopes and field policies, so everyone sees only what they may see. Changes run only as defined actions, and wait for the approvals your policy requires. A skill never grants itself a permission, and its author never approves it. Who asked, who approved and what changed are kept in a tamper-evident log.'],
  ['Do our people need technical expertise to use Silo?',
    'No. People describe what they need in their own words, and Silo shows its working: where each figure came from, what it flagged and what is waiting for whom. Connecting a system is guided step by step, and your administrators decide who may do what.'],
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
      <InAction />
      <Technology />
      <Everyone />
      <Security />
      <Questions />
      <Closing />
    </main>
  );
}
