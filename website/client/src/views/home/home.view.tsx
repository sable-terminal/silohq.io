// The home page: what Silo is, the problem it removes, how it works (ask, understand, simulate, act), the industries
// it serves, how it is governed, and how to start. Its words follow the commercial playbook (v1.1): claims are what
// Silo does today; illustrations are marked illustrative; no customer, figure or certification is claimed.

import type { ReactNode } from 'react';
import { LinkButton } from '../../components/button.component.tsx';
import { Tabs } from '../../components/tabs.component.tsx';
import { contactHref } from '../../utils/site.util.ts';
import { ApprovalMock, AskMock, ModelMock, PlanMock, QuestionCard, ScenarioMock, TrailMock } from './mocks.view.tsx';
import s from './home.view.module.css';

const DEMO = contactHref('A demonstration of Silo');
const PILOT = contactHref('A Silo pilot');

function Tick() {
  return <svg viewBox="0 0 16 16" className={s.tick} aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function Eyebrow({ children, dark = false }: { children: string; dark?: boolean }) {
  return <p className={[s.eyebrow, dark ? s.eyebrowDark : ''].join(' ')}>{children}</p>;
}

// ------------------------------------------------------------------------------------------------ hero

function Hero() {
  return (
    <section className={s.hero} aria-labelledby="hero-title">
      <div className={[s.container, s.heroGrid].join(' ')}>
        <div className={s.heroCopy}>
          <p className={s.badge}><span className={s.badgeDot} aria-hidden="true" />The intelligence layer for your organisation</p>
          <h1 id="hero-title" className={s.heroTitle}>Intelligence <span className={s.accent}>without boundaries.</span></h1>
          <p className={s.heroLead}>
            Silo connects the systems you already have, understands how your business operates, and lets your people
            investigate, reason, simulate and act across the whole organisation, whatever their technical ability.
          </p>
          <div className={s.ctaRow}>
            <LinkButton href={DEMO} arrow>Book a demonstration</LinkButton>
            <LinkButton href="#platform" variant="secondary">See how it works</LinkButton>
          </div>
          <ul className={s.checks}>
            <li><Tick />Works with your existing systems</li>
            <li><Tick />Answers show their sources</li>
            <li><Tick />Your permissions respected</li>
            <li><Tick />Nothing changes without approval</li>
          </ul>
        </div>
        <div className={s.heroVisual}><AskMock /></div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ systems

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

// ------------------------------------------------------------------------------------------------ the problem

const PROBLEMS = [
  ['Information is fragmented', 'Every system is good at what it does. None of them has the complete picture.'],
  ['Departments are disconnected', 'Operations, finance, supply chain and engineering each see their own part of the business.'],
  ['Decisions lack the full picture', 'So people become the integration layer: chasing colleagues, searching systems and reconciling spreadsheets.'],
] as const;

function Problem() {
  return (
    <section className={s.section} aria-labelledby="problem-title">
      <div className={s.container}>
        <div className={s.split}>
          <div>
            <Eyebrow>Why it matters</Eyebrow>
            <h2 id="problem-title" className={s.title}>Your business operates as one organisation. <span className={s.muted}>Your technology doesn’t.</span></h2>
          </div>
          <div className={s.splitAside}>
            <p className={s.lead}>
              When something goes wrong, the answer is spread across systems that don’t talk to each other. Silo removes that
              fragmentation, so your people can see how one part of the business affects another, anticipate the consequences of
              a decision and act with confidence.
            </p>
            <p className={s.monoLine}>Less time searching. Less time guessing. More informed decisions.</p>
          </div>
        </div>
        <ol className={s.problemGrid}>
          {PROBLEMS.map(([title, text], i) => (
            <li key={title} className={s.problemCard}>
              <span className={s.cardNumber}>{String(i + 1).padStart(2, '0')}</span>
              <h3 className={s.cardTitle}>{title}</h3>
              <p className={s.cardText}>{text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ the platform

function Stage({ title, text, points, visual }: { title: string; text: string; points: readonly string[]; visual: ReactNode }) {
  return (
    <div className={s.stage}>
      <div className={s.stageCopy}>
        <h3 className={s.stageTitle}>{title}</h3>
        <p className={s.stageText}>{text}</p>
        <ul className={s.stagePoints}>{points.map((p) => <li key={p}><Tick />{p}</li>)}</ul>
      </div>
      <div className={s.stageVisual}>{visual}</div>
    </div>
  );
}

function Platform() {
  return (
    <section id="platform" className={[s.section, s.sectionTinted].join(' ')} aria-labelledby="platform-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>The platform</Eyebrow>
          <h2 id="platform-title" className={s.title}>Ask. Understand. Simulate. <span className={s.accent}>Act.</span></h2>
          <p className={s.lead}>From a question to a governed change, in one place: not a dashboard that tells you what happened, but a way to work out why, what could happen next and what to do about it.</p>
        </div>
        <Tabs label="How Silo works" variant="steps" tabs={[
          {
            id: 'ask', label: 'Ask', hint: 'One question across every system',
            content: <Stage title="One question across every system" visual={<PlanMock />}
              text="Ask in your own words. Silo works out which systems hold the answer, reads them where they are, as you, and brings the result together: a table, a chart or a document you can keep working on."
              points={['No queries to write, no data to move first', 'Each step shows the system it read', 'Only what you are allowed to see']} />,
          },
          {
            id: 'understand', label: 'Understand', hint: 'Relationships and evidence',
            content: <Stage title="Relationships and evidence" visual={<ModelMock />}
              text="Silo builds a model of your organisation: the things you work with, such as suppliers, orders, assets and customers, and how they link across systems. It asks you where it isn’t sure."
              points={['Built from your systems, confirmed by your people', 'Links found across systems, not just within one', 'Every value traceable to its source']} />,
          },
          {
            id: 'simulate', label: 'Simulate', hint: 'Consequences before committing',
            content: <Stage title="Consequences before committing" visual={<ScenarioMock />}
              text="Try a response before you commit to it. Silo plays out the change across everything it touches and sets the options side by side, so you can see what each one would mean."
              points={['Explore without touching live systems', 'Compare responses on the measures that matter', 'Take the one you choose straight to action']} />,
          },
          {
            id: 'act', label: 'Act', hint: 'Approved, governed, reversible',
            content: <Stage title="Approved, governed, reversible" visual={<ApprovalMock />}
              text="When it’s time to act, Silo proposes the change exactly as it will be written, routes it to the people who must approve it, writes it back to your systems and checks it landed."
              points={['Approvers see exactly what will change', 'Every change kept as a receipt', 'Undo from the receipt when you need to']} />,
          },
        ]} />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ what Silo isn't

const OTHERS = [
  ['Dashboards', 'tell you what happened.'],
  ['Chatbots', 'retrieve information.'],
  ['Automation', 'follows instructions.'],
] as const;

function Contrast() {
  return (
    <section className={s.section} aria-labelledby="contrast-title">
      <div className={s.container}>
        <div className={s.split}>
          <div>
            <Eyebrow>What Silo isn’t</Eyebrow>
            <h2 id="contrast-title" className={s.title}>Not another system to manage.</h2>
          </div>
          <p className={[s.lead, s.splitAside].join(' ')}>Silo is what makes the systems you already have more powerful. It goes beyond the tools you may already use.</p>
        </div>
        <div className={s.contrastGrid}>
          {OTHERS.map(([name, does]) => (
            <div key={name} className={s.contrastCard}>
              <p className={s.contrastName}>{name}</p>
              <p className={s.contrastDoes}>{does}</p>
            </div>
          ))}
          <div className={[s.contrastCard, s.contrastSilo].join(' ')}>
            <p className={s.contrastName}>Silo</p>
            <p className={s.contrastDoes}>helps you understand what’s happening, why it matters, what could happen next and what you can do about it.</p>
          </div>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ the message

const PILLARS = [
  ['Connect anything', 'Silo connects a system from its documentation: it writes the connector, tests it and asks you only what it can’t work out. Systems inside your own network connect through the Silo Agent, which runs on your side.'],
  ['Understand everything', 'Your organisation, modelled as it really works: the things in each system, how they relate across systems, and the evidence behind every answer.'],
  ['Act with control', 'Changes are previewed, approved by the right people, written back to your systems, checked and kept as receipts. Nothing bypasses your permissions or governance.'],
] as const;

function Message() {
  return (
    <section className={s.band} aria-labelledby="message-title">
      <div className={s.bandGlow} aria-hidden="true" />
      <div className={[s.container, s.bandInner].join(' ')}>
        <Eyebrow dark>Our approach</Eyebrow>
        <h2 id="message-title" className={[s.title, s.bandTitle].join(' ')}>Connect anything. Understand everything. <span className={s.accentLight}>Act with control.</span></h2>
        <div className={s.pillars}>
          {PILLARS.map(([title, text], i) => (
            <div key={title} className={s.pillar}>
              <span className={s.pillarNumber}>{String(i + 1).padStart(2, '0')}</span>
              <h3 className={s.pillarTitle}>{title}</h3>
              <p className={s.pillarText}>{text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ one problem, start to finish

const WALK = [
  ['Identify', 'Silo finds the orders, materials, production schedules and customer commitments that depend on the supplier.'],
  ['Explore', 'It looks at alternative suppliers, the inventory you have and the changes production could make.'],
  ['Compare', 'Each response is simulated, its consequences set side by side.'],
  ['Act', 'The chosen response is proposed, approved by the right people and written back to your systems.'],
] as const;

function Walkthrough() {
  return (
    <section className={s.section} aria-labelledby="walk-title">
      <div className={s.container}>
        <div className={s.centerHead}>
          <Eyebrow>One problem, start to finish</Eyebrow>
          <h2 id="walk-title" className={s.title}>A critical supplier can’t deliver.</h2>
          <p className={s.lead}>What usually takes days of phone calls and spreadsheets, in one place.</p>
        </div>
        <ol className={s.walk}>
          {WALK.map(([title, text], i) => (
            <li key={title} className={s.walkStep}>
              <span className={s.walkNumber}>{i + 1}</span>
              <h3 className={s.cardTitle}>{title}</h3>
              <p className={s.cardText}>{text}</p>
            </li>
          ))}
        </ol>
        <p className={s.walkQuestion}>How would your team establish all of that today?</p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ industries

const INDUSTRIES = [
  ['manufacturing', 'Manufacturing', 'Production, suppliers and operational efficiency', 'What happens if a critical supplier fails?', ['Suppliers and purchase orders', 'Materials and production schedules', 'Customer orders and commitments']],
  ['engineering', 'Engineering', 'Assets, projects and resource management', 'Which projects are affected if this asset becomes unavailable?', ['Assets and their maintenance', 'Projects and their resources', 'People and their schedules']],
  ['logistics', 'Logistics', 'Disruption, inventory and operational visibility', 'Which customer commitments are at risk from this disruption?', ['Shipments and routes', 'Inventory across sites', 'Customer orders and service levels']],
  ['construction', 'Construction', 'Project coordination, costs and delays', 'Which projects are running late, and what is holding them up?', ['Programmes and milestones', 'Subcontractors and deliveries', 'Budgets, costs and variations']],
  ['energy', 'Energy', 'Infrastructure, maintenance and operational risk', 'Which assets are overdue for maintenance, and what depends on them?', ['Assets and sites', 'Work orders and maintenance history', 'Readings from equipment']],
  ['defence', 'Defence', 'Complex operations and governed intelligence', 'How many assets can we deploy now, and what is stopping the rest?', ['Equipment and its readiness', 'Spares, supply and maintenance', 'People, training and clearances']],
] as const;

const TEAMS = [
  ['Finance', 'Where are discrepancies appearing across our operational and financial records?'],
  ['Leadership', 'Where are our most significant operational dependencies?'],
  ['IT', 'How is information connected, accessed and governed across our systems?'],
] as const;

function Industries() {
  return (
    <section id="industries" className={[s.section, s.sectionTinted].join(' ')} aria-labelledby="industries-title">
      <div className={s.container}>
        <div className={s.split}>
          <div>
            <Eyebrow>Industries</Eyebrow>
            <h2 id="industries-title" className={s.title}>Built for organisations with expensive problems.</h2>
          </div>
          <p className={[s.lead, s.splitAside].join(' ')}>Wherever operations run across many systems, and a missed connection costs time, money or readiness.</p>
        </div>
        <Tabs label="Industries" tabs={INDUSTRIES.map(([id, name, focus, question, across]) => ({
          id, label: name,
          content: (
            <div className={s.industry}>
              <div className={s.industryCopy}>
                <h3 className={s.industryName}>{name}</h3>
                <p className={s.industryFocus}>{focus}</p>
                <p className={s.cardText}>Ask the question that should be easy to answer but isn’t, and get an answer drawn from every system that holds part of it, with the evidence behind it.</p>
                <LinkButton href={contactHref(`Silo for ${name.toLowerCase()}`)} variant="secondary" size="sm" arrow>Talk to us about {name.toLowerCase()}</LinkButton>
              </div>
              <QuestionCard question={question} across={across} />
            </div>
          ),
        }))} />
        <div className={s.teams}>
          {TEAMS.map(([team, question]) => (
            <div key={team} className={s.teamCard}>
              <p className={s.teamName}>{team}</p>
              <p className={s.teamQuestion}>“{question}”</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ governance

const GOVERNED = [
  ['Your permissions, respected', 'Silo reads each system as the person asking, so people see only what they’re allowed to, down to the field.'],
  ['Evidence for every answer', 'Every answer shows the systems and records it came from, so it can be checked rather than taken on trust.'],
  ['Approval before any change', 'Changes are previewed exactly as they will be written and approved by the people your rules require.'],
  ['Receipts and undo', 'Every change is checked after it is written and kept as a receipt, and can be reverted from it.'],
  ['Sensitive information, marked', 'Classifications, compartments and clearances decide who can see what, alongside each system’s own permissions.'],
  ['Deployed where you need it', 'Hosted by Silo in the UK, in an environment dedicated to you, or run in your own environment.'],
] as const;

function Governance() {
  return (
    <section id="governance" className={s.section} aria-labelledby="governance-title">
      <div className={s.container}>
        <div className={s.governTop}>
          <div className={s.governCopy}>
            <Eyebrow>Governed by design</Eyebrow>
            <h2 id="governance-title" className={s.title}>Nothing changes <span className={s.accent}>without your yes.</span></h2>
            <p className={s.lead}>
              AI conclusions shouldn’t be treated as unquestionable facts. Silo is built around evidence, source lineage and
              governed execution: people can inspect what sits behind every answer, and every action runs within your controls.
            </p>
          </div>
          <TrailMock />
        </div>
        <ul className={s.governGrid}>
          {GOVERNED.map(([title, text]) => (
            <li key={title} className={s.governItem}>
              <h3 className={s.cardTitle}>{title}</h3>
              <p className={s.cardText}>{text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ pilot

const PILOT_POINTS = [
  'One operational problem you already recognise',
  'A small number of your own systems, connected',
  'Success criteria agreed before we start',
  'Results measured against your own baseline',
  'A clear view of what production would involve',
] as const;

function Pilot() {
  return (
    <section id="pilot" className={[s.section, s.sectionTinted].join(' ')} aria-labelledby="pilot-title">
      <div className={[s.container, s.pilot].join(' ')}>
        <div>
          <Eyebrow>Start with a pilot</Eyebrow>
          <h2 id="pilot-title" className={s.title}>Prove the value before the commitment.</h2>
          <p className={s.lead}>
            A Silo pilot is a focused, paid deployment that establishes whether Silo can solve a specific operational problem
            for you, and what that is worth. Not an open-ended trial: a clear question, measured honestly.
          </p>
        </div>
        <div className={s.pilotCard}>
          <p className={s.pilotLabel}>A Silo pilot</p>
          <ul className={s.pilotList}>{PILOT_POINTS.map((p) => <li key={p}><Tick />{p}</li>)}</ul>
          <LinkButton href={PILOT} arrow>Discuss a pilot</LinkButton>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ questions

const FAQ = [
  ['Does Silo replace our systems?', 'No. Silo isn’t another system to manage. It connects the systems you already have, reads them where they are, and writes back to them only through changes your people approve.'],
  ['We already have dashboards.', 'That’s a good foundation. Dashboards help you monitor information. Silo helps you investigate what sits behind it, how different parts of the business affect one another, and what actions might be appropriate.'],
  ['We already use an AI assistant.', 'It may already be valuable to you. Silo is focused on connecting operational information across systems, understanding relationships and dependencies, exploring decisions and supporting governed action. The question is whether your existing tools already solve the operational problem in front of you.'],
  ['What happens if the AI gets something wrong?', 'Its conclusions shouldn’t be treated as unquestionable facts, and Silo doesn’t ask you to. Every answer shows the records and systems it came from, and nothing changes in your systems until a person approves it.'],
  ['Is our data secure?', 'Silo reads your systems as the person asking, so people only see what they are allowed to. We’ll take your technical and security teams through our architecture, access controls, data handling and deployment options, and work with them to establish whether a deployment meets your requirements.'],
  ['Could our IT team build this?', 'They may well be capable of it. The question is whether building and maintaining connectivity, organisational modelling, cross-system reasoning, simulation and governance is the best use of their time.'],
  ['How do we get started?', 'With a conversation about the problem you want to solve. If Silo is a fit, we propose a focused pilot with agreed success criteria, so you can assess both the technology and our ability to deliver before a larger commitment.'],
] as const;

function Questions() {
  return (
    <section id="questions" className={s.section} aria-labelledby="questions-title">
      <div className={[s.container, s.faqWrap].join(' ')}>
        <div className={s.centerHead}>
          <Eyebrow>Questions</Eyebrow>
          <h2 id="questions-title" className={s.title}>Good questions to ask us.</h2>
        </div>
        <div className={s.faq}>
          {FAQ.map(([question, answer]) => (
            <details key={question} className={s.faqItem}>
              <summary className={s.faqQuestion}>{question}<span className={s.faqSign} aria-hidden="true" /></summary>
              <p className={s.faqAnswer}>{answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ closing

function Closing() {
  return (
    <section className={s.closingWrap} aria-labelledby="closing-title">
      <div className={s.container}>
        <div className={s.closing}>
          <div className={s.bandGlow} aria-hidden="true" />
          <div className={s.closingInner}>
            <h2 id="closing-title" className={[s.title, s.bandTitle].join(' ')}>Your business operates as one organisation. <span className={s.accentLight}>Your technology should too.</span></h2>
            <p className={s.closingLead}>How much of your team’s time is spent finding and piecing together information, rather than doing something with it?</p>
            <div className={s.ctaRow}>
              <LinkButton href={DEMO} variant="light" arrow>Book a demonstration</LinkButton>
              <LinkButton href={PILOT} variant="ghostLight">Discuss a pilot</LinkButton>
            </div>
          </div>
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
      <Platform />
      <Contrast />
      <Message />
      <Walkthrough />
      <Industries />
      <Governance />
      <Pilot />
      <Questions />
      <Closing />
    </main>
  );
}
