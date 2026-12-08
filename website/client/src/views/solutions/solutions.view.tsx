// Solutions: the library of industries (8 Dec 2026, the founders' brief). Silo is one platform that adapts to each
// organisation, never a set of industry editions: the page says so first, then shows the industries, then what they all
// share. Each industry's own page is views/solutions/industry.view.tsx, from content/industries.content.ts.

import { LinkButton } from '../../components/button.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { INDUSTRIES } from '../../content/industries.content.ts';
import { AdaptDiagram } from '../../diagrams/adapt.diagram.tsx';
import { DEMO_HREF } from '../../utils/site.util.ts';
import { Closing } from '../shared/closing.view.tsx';
import { PageHead } from '../shared/pageParts.view.tsx';
import { IndustryCard } from './industryCard.view.tsx';
import p from '../shared/page.view.module.css';
import s from './solutions.view.module.css';

const CAPABILITIES: readonly { icon: IconName; title: string; text: string }[] = [
  { icon: 'plug', title: 'Connect your systems', text: 'Bring intelligence across existing applications without replacing them.' },
  { icon: 'network', title: 'Understand your organisation', text: 'Discover relationships, dependencies and operational context.' },
  { icon: 'search', title: 'Solve complex problems', text: 'Investigate issues that extend beyond individual systems.' },
  { icon: 'branch', title: 'Explore possible outcomes', text: 'Understand the potential consequences of decisions before committing.' },
  { icon: 'workflow', title: 'Support real business processes', text: 'Bring intelligence into the workflows and tasks your people perform.' },
  { icon: 'shield', title: 'Act with control', text: 'Translate decisions into governed, traceable execution.' },
];

export function Solutions() {
  return (
    <main id="main">
      <PageHead eyebrow="Solutions" title={<>One platform. <span className={p.accent}>Endless applications.</span></>}
        lead="Every organisation operates differently. But the challenges of fragmented information, disconnected systems and complex operational processes are universal.">
        <p className={p.lead}>Silo adapts to your organisation, bringing intelligence and controlled execution to the work your people already do.</p>
        <div className={p.ctaRow}>
          <LinkButton href={DEMO_HREF} arrow>Book a demonstration</LinkButton>
          <LinkButton href="#industries" variant="secondary">Explore industries</LinkButton>
        </div>
      </PageHead>

      <section className={p.section} aria-labelledby="adapt-title">
        <div className={p.container}>
          <div className={s.adapt}>
            <div className={p.splitText}>
              <p className={p.eyebrow}>Built to adapt</p>
              <h2 id="adapt-title" className={p.h2}>Your industry is unique. <span className={p.accent}>Your intelligence platform doesn’t need to be.</span></h2>
              <p className={p.text}>Silo isn’t built around a single industry, department or predefined business process.</p>
              <p className={p.text}>It connects to your existing systems, develops an understanding of your organisation and adapts its capabilities to the problems your people need to solve.</p>
              <p className={p.text}>Whether you’re managing a production facility, coordinating a global supply chain or delivering public services, Silo brings the same connected intelligence to your operational environment.</p>
              <p className={s.statement}>One platform. Your systems. Your processes. Your organisation.</p>
            </div>
            <AdaptDiagram />
          </div>
        </div>
      </section>

      <section id="industries" className={[p.section, p.tinted].join(' ')} aria-labelledby="industries-title">
        <div className={p.container}>
          <div className={s.centerHead}>
            <p className={p.eyebrow}>Explore by industry</p>
            <h2 id="industries-title" className={p.h2}>Intelligence built around your world.</h2>
            <p className={p.lead}>Discover how Silo can support the challenges, decisions and processes that shape your industry.</p>
          </div>
          <ul className={s.library}>
            {INDUSTRIES.map((industry) => <li key={industry.slug}><IndustryCard industry={industry} /></li>)}
          </ul>
        </div>
      </section>

      <section className={p.section} aria-labelledby="shared-title">
        <div className={p.container}>
          <div className={s.centerHead}>
            <p className={p.eyebrow}>The same platform</p>
            <h2 id="shared-title" className={p.h2}>Different industries. <span className={p.accent}>Shared capabilities.</span></h2>
            <p className={p.lead}>Every industry benefits from the same underlying platform: the same connections, understanding, reasoning, simulation and governed execution, adapted to the organisation using it.</p>
          </div>
          <ul className={s.capabilities}>
            {CAPABILITIES.map((c) => (
              <li key={c.title} className={s.capability}>
                <span className={s.capabilityIcon}><Icon name={c.icon} size={18} /></span>
                <h3 className={s.capabilityTitle}>{c.title}</h3>
                <p className={p.text}>{c.text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className={s.beyondWrap} aria-labelledby="beyond-title">
        <div className={p.container}>
          <div className={s.beyond}>
            <div>
              <h2 id="beyond-title" className={p.h2}>Don’t see your industry?</h2>
              <p className={p.text}>Silo isn’t limited to the industries shown here. Its capabilities are designed to adapt to your systems, organisational structure and operational challenges.</p>
              <p className={p.text}>If your organisation relies on multiple systems, complex information and interconnected decisions, Silo could help.</p>
            </div>
            <LinkButton href="/contact?industry=another" variant="secondary" arrow>Discuss your organisation</LinkButton>
          </div>
        </div>
      </section>

      <Closing title="Discover what Silo could do for your organisation."
        lead="Start with a real operational challenge. Explore how connected intelligence could change the way your organisation approaches it." />
    </main>
  );
}
