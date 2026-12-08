// An industry's page, made from its entry in content/industries.content.ts: the hero, its challenges, its connected
// environment, six use cases, the featured scenario, the value and how it could be measured, its people, the platform's
// controls with the industry's own considerations, related industries, and the way in. Every page shares this layout;
// what differs is the industry's own content, hue, diagram and scenario.

import Link from 'next/link';
import { LinkButton } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { enquiryHref, industryHref, industryOf, type Industry } from '../../content/industries.content.ts';
import { EnvironmentDiagram } from '../../diagrams/environment.diagram.tsx';
import { SITE } from '../../utils/site.util.ts';
import { Closing } from '../shared/closing.view.tsx';
import { ConsultationBand } from '../shared/consultationOffer.view.tsx';
import { Controls } from '../shared/controls.view.tsx';
import { IndustryCard } from './industryCard.view.tsx';
import { FeaturedScenario } from './scenario.view.tsx';
import p from '../shared/page.view.module.css';
import s from './industry.view.module.css';

const STAGES = ['Investigate', 'Understand', 'Simulate', 'Execute'] as const;

function Breadcrumb({ industry }: { industry: Industry }) {
  const trail = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Solutions', item: `${SITE.url}/solutions` },
      { '@type': 'ListItem', position: 2, name: industry.name, item: `${SITE.url}${industryHref(industry.slug)}` },
    ],
  };
  return (
    <nav aria-label="Breadcrumb" className={s.breadcrumb}>
      <ol>
        <li><Link href="/solutions">Solutions</Link></li>
        <li aria-current="page">{industry.name}</li>
      </ol>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(trail) }} />
    </nav>
  );
}

function Hero({ industry }: { industry: Industry }) {
  return (
    <header className={s.hero}>
      <div className={[p.container, s.heroGrid].join(' ')}>
        <div className={s.heroCopy}>
          <Breadcrumb industry={industry} />
          <p className={s.badge}><Icon name={industry.icon} size={15} />{industry.name}</p>
          <h1 className={p.h1}>{industry.hero.title} <span className={p.accent}>{industry.hero.accent}</span></h1>
          <p className={p.lead}>{industry.hero.lead}</p>
          <div className={p.ctaRow}>
            <LinkButton href={enquiryHref(industry.slug)} arrow>Book a demonstration</LinkButton>
            <LinkButton href="#use-cases" variant="secondary">Explore use cases</LinkButton>
          </div>
        </div>
        {/* The industry's visual: its featured scenario at a glance, on its hue. */}
        <a href="#scenario" className={s.caseCard}>
          <span className={s.caseTop}>
            <span className={s.caseIcon} aria-hidden="true"><Icon name={industry.icon} size={22} /></span>
            <span className={s.caseLabel}>Featured scenario</span>
          </span>
          <span className={s.caseSituation}>{industry.scenario.situation}</span>
          <span className={s.caseStages}>
            {STAGES.map((stage, i) => (
              <span key={stage} className={s.caseStage}><span className={s.caseNumber}>{i + 1}</span><span><strong>{stage}</strong>{industry.scenario.stages[i]}</span></span>
            ))}
          </span>
          <span className={s.caseMore}>See it worked through <Icon name="arrow" size={14} /></span>
        </a>
      </div>
    </header>
  );
}

function Challenge({ industry }: { industry: Industry }) {
  return (
    <section className={p.section} aria-labelledby="challenge-title">
      <div className={[p.container, s.challenge].join(' ')}>
        <div className={p.splitText}>
          <p className={p.eyebrow}>The challenge</p>
          <h2 id="challenge-title" className={p.h2}>{industry.challenge.title}</h2>
          <p className={p.text}>{industry.challenge.text}</p>
        </div>
        <ul className={s.challenges}>
          {industry.challenge.points.map(([title, why]) => (
            <li key={title} className={s.challengeItem}>
              <h3 className={s.challengeTitle}>{title}</h3>
              <p className={p.small}>{why}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Environment({ industry }: { industry: Industry }) {
  return (
    <section className={[p.section, p.tinted].join(' ')} aria-labelledby="environment-title">
      <div className={p.container}>
        <div className={s.centerHead}>
          <p className={p.eyebrow}>Connected environment</p>
          <h2 id="environment-title" className={p.h2}>Across the systems you already run.</h2>
          <p className={p.lead}>Silo sits across your existing technology, not in place of it: one understanding of your operation, with every action governed.</p>
        </div>
        <EnvironmentDiagram industry={industry} />
      </div>
    </section>
  );
}

function UseCases({ industry }: { industry: Industry }) {
  return (
    <section id="use-cases" className={p.section} aria-labelledby="use-cases-title">
      <div className={p.container}>
        <div className={s.centerHead}>
          <p className={p.eyebrow}>Use cases</p>
          <h2 id="use-cases-title" className={p.h2}>Complete pieces of work, <span className={p.accent}>not just answers.</span></h2>
          <p className={p.lead}>Illustrative applications of the one platform, each built on what Silo does today. Silo is sector-agnostic: the same capabilities apply to any application, in any industry.</p>
        </div>
        <ol className={s.useCases}>
          {industry.useCases.map((u, i) => (
            <li key={u.name} className={s.useCase}>
              <p className={s.useCaseNumber}>{String(i + 1).padStart(2, '0')}</p>
              <h3 className={s.useCaseName}>{u.name}</h3>
              <dl className={s.useCaseParts}>
                <div><dt>The problem</dt><dd>{u.problem}</dd></div>
                <div><dt>How Silo supports it</dt><dd>{u.support}</dd></div>
                <div><dt>The value</dt><dd>{u.value}</dd></div>
              </dl>
              <ul className={s.useCaseSystems} aria-label="Systems it crosses">{u.systems.map((system) => <li key={system}>{system}</li>)}</ul>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Value({ industry }: { industry: Industry }) {
  return (
    <section className={p.section} aria-labelledby="value-title">
      <div className={[p.container, s.value].join(' ')}>
        <div className={p.splitText}>
          <p className={p.eyebrow}>Business value</p>
          <h2 id="value-title" className={p.h2}>What changes for your organisation.</h2>
          <ul className={s.valueList}>
            {industry.value.map((v) => <li key={v}><span className={s.valueTick}><Icon name="tick" size={13} /></span>{v}</li>)}
          </ul>
        </div>
        <aside className={s.measures} aria-labelledby="measures-title">
          <h3 id="measures-title" className={s.measuresTitle}>How you could measure it</h3>
          <ul className={s.measureList}>{industry.measures.map((m) => <li key={m}>{m}</li>)}</ul>
          <p className={p.small}>Measures like these can be agreed at the start of a pilot, so its value is judged on your own figures. Silo publishes no results until a customer has measured them.</p>
        </aside>
      </div>
    </section>
  );
}

function People({ industry }: { industry: Industry }) {
  return (
    <section className={[p.section, p.tinted].join(' ')} aria-labelledby="people-title">
      <div className={p.container}>
        <div className={s.centerHead}>
          <p className={p.eyebrow}>Built for your people</p>
          <h2 id="people-title" className={p.h2}>The work your people do, supported.</h2>
          <p className={p.lead}>Each person works within their own permissions, in their own words, with no technical expertise needed.</p>
        </div>
        <ul className={s.roles}>
          {industry.roles.map(([role, work]) => (
            <li key={role} className={s.role}>
              <h3 className={s.roleName}>{role}</h3>
              <p className={p.small}>{work}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Governance({ industry }: { industry: Industry }) {
  return (
    <section className={p.section} aria-labelledby="governance-title">
      <div className={p.container}>
        <div className={s.centerHead}>
          <p className={p.eyebrow}>Security and governance</p>
          <h2 id="governance-title" className={p.h2}>The same controls, <span className={p.accent}>in every industry.</span></h2>
          <p className={p.lead}>Every capability on this page runs within the platform’s controls, whichever industry it serves.</p>
        </div>
        <Controls />
        <div className={s.considerations}>
          <div className={s.considerationsHead}>
            <h3 className={s.considerationsTitle}>In {industry.name.replace(' & ', ' and ').toLowerCase()}</h3>
            <p className={s.boundary}>{industry.governance.boundary}</p>
          </div>
          <ul className={s.considerationsList}>
            {industry.governance.points.map((point) => <li key={point}><span className={s.valueTick}><Icon name="tick" size={13} /></span>{point}</li>)}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Related({ industry }: { industry: Industry }) {
  const related = industry.related.map(industryOf).filter((i): i is Industry => i !== undefined);
  return (
    <section className={[p.section, s.related].join(' ')} aria-labelledby="related-title">
      <div className={p.container}>
        <div className={s.relatedHead}>
          <h2 id="related-title" className={p.h2}>Related industries</h2>
          <Link href="/solutions#industries" className={s.moreLink}>All industries <span aria-hidden="true">→</span></Link>
        </div>
        <ul className={s.relatedGrid}>
          {related.map((r) => <li key={r.slug}><IndustryCard industry={r} /></li>)}
        </ul>
      </div>
    </section>
  );
}

export function IndustryPage({ industry }: { industry: Industry }) {
  return (
    <main id="main" data-hue={industry.hue}>
      <Hero industry={industry} />
      <Challenge industry={industry} />
      <Environment industry={industry} />
      <UseCases industry={industry} />
      <FeaturedScenario industry={industry} />
      <Value industry={industry} />
      <People industry={industry} />
      <Governance industry={industry} />
      <ConsultationBand title={`Bring us ${/^[aeiou]/i.test(industry.name) ? 'an' : 'a'} ${industry.name.replace(' & ', ' and ').toLowerCase()} challenge.`}
        text={industry.consultation} industry={industry.slug} placement={`industry:${industry.slug}`} />
      <Related industry={industry} />
      <Closing title={industry.closing.title} lead={industry.closing.lead} href={enquiryHref(industry.slug)} />
    </main>
  );
}
