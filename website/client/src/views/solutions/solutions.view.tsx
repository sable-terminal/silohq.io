// Solutions, by sector: the situation, a question people in it ask, and the systems such a question crosses. The
// questions illustrate what Silo is built to answer; none is a customer result.

import { Closing } from '../shared/closing.view.tsx';
import { PageHead } from '../shared/pageParts.view.tsx';
import { ValueCalculator } from './valueCalculator.view.tsx';
import p from '../shared/page.view.module.css';
import s from './solutions.view.module.css';

const SECTORS = [
  {
    id: 'operations', name: 'Enterprise operations',
    situation: 'Orders, suppliers, people and costs live in different systems, owned by different teams.',
    question: 'Which customer commitments depend on a single supplier?',
    across: 'ERP, CRM, finance, procurement, documents',
  },
  {
    id: 'manufacturing', name: 'Manufacturing',
    situation: 'Production depends on parts, suppliers, machines and people, each tracked somewhere else.',
    question: 'Which orders are at risk if this line goes down?',
    across: 'ERP, production and quality systems, maintenance, plant data',
  },
  {
    id: 'engineering', name: 'Engineering',
    situation: 'Assets, designs, maintenance and changes are recorded in separate tools.',
    question: 'Which operations depend on this asset?',
    across: 'Asset registers, maintenance systems, drawings and documents',
  },
  {
    id: 'logistics', name: 'Logistics',
    situation: 'Shipments, carriers, warehouses and customer promises move faster than reports.',
    question: 'Which deliveries will miss their date, and for which customers?',
    across: 'Warehouse and transport systems, ERP, carrier APIs, EDI',
  },
  {
    id: 'construction', name: 'Construction',
    situation: 'Projects run on programmes, subcontractors, materials and documents spread across firms and tools.',
    question: 'Which work packages depend on this late delivery?',
    across: 'Project controls, procurement, cost systems, document management',
  },
  {
    id: 'energy', name: 'Energy and utilities',
    situation: 'Networks, assets, field work and customers each have their own systems, and outages cross all of them.',
    question: 'Which customers are affected if this asset fails?',
    across: 'Asset management, work management, readings from equipment, CRM',
  },
  {
    id: 'defence', name: 'Defence',
    situation: 'Readiness depends on equipment, people, supply and information held in separate, often sensitive, systems.',
    question: 'What can we deploy now, and what is stopping the rest?',
    across: 'Equipment, spares and supply, maintenance, people and clearances',
  },
] as const;

export function Solutions() {
  return (
    <main id="main">
      <PageHead eyebrow="Solutions" title={<>Wherever work crosses systems, <span className={p.accent}>Silo connects it.</span></>}
        lead="Every sector runs on systems that were never designed to work together. Silo connects them as they are, so the questions that cross them can be answered." />

      <section className={p.section} aria-label="Sectors">
        <div className={p.container}>
          <ul className={s.sectors}>
            {SECTORS.map((sector) => (
              <li key={sector.id} id={sector.id} className={p.card}>
                <h2 className={s.name}>{sector.name}</h2>
                <p className={p.small}>{sector.situation}</p>
                <p className={s.question}>“{sector.question}”</p>
                <p className={s.across}><span className={p.cardLabel}>Across</span> {sector.across}</p>
              </li>
            ))}
          </ul>
          <p className={s.note}>The questions are examples of what Silo is built to answer, not results from a customer.</p>
        </div>
      </section>

      <ValueCalculator />

      <Closing />
    </main>
  );
}
