// Solutions, by sector: the situation, a piece of work Silo could carry out there, and the systems it crosses. The work
// illustrates what Silo is built to do (skills, scenarios and governed actions); none is a customer result.

import { Closing } from '../shared/closing.view.tsx';
import { PageHead } from '../shared/pageParts.view.tsx';
import { ValueCalculator } from './valueCalculator.view.tsx';
import p from '../shared/page.view.module.css';
import s from './solutions.view.module.css';

const SECTORS = [
  {
    id: 'operations', name: 'Enterprise operations',
    situation: 'Orders, suppliers, people and costs live in different systems, owned by different teams.',
    work: 'Reconcile supplier remittances against open invoices, and flag every line that does not match.',
    across: 'ERP, CRM, finance, procurement, documents',
  },
  {
    id: 'manufacturing', name: 'Manufacturing',
    situation: 'Production depends on parts, suppliers, machines and people, each tracked somewhere else.',
    work: 'Find the orders a stopped line puts at risk, and propose a response for approval.',
    across: 'ERP, production and quality systems, maintenance, plant data',
  },
  {
    id: 'engineering', name: 'Engineering',
    situation: 'Assets, designs, maintenance and changes are recorded in separate tools.',
    work: 'Check each build against its as-designed configuration, and prepare the board’s minutes in your own template.',
    across: 'Asset registers, maintenance systems, drawings and documents',
  },
  {
    id: 'logistics', name: 'Logistics',
    situation: 'Shipments, carriers, warehouses and customer promises move faster than reports.',
    work: 'Check goods received against their purchase orders, and produce the note with short deliveries flagged.',
    across: 'Warehouse and transport systems, ERP, carrier APIs, EDI',
  },
  {
    id: 'construction', name: 'Construction',
    situation: 'Projects run on programmes, subcontractors, materials and documents spread across firms and tools.',
    work: 'Find the work packages a late delivery reaches, and prepare the revised orders for approval.',
    across: 'Project controls, procurement, cost systems, document management',
  },
  {
    id: 'energy', name: 'Energy and utilities',
    situation: 'Networks, assets, field work and customers each have their own systems, and outages cross all of them.',
    work: 'Find the customers an asset failure reaches, and prepare the work orders for approval.',
    across: 'Asset management, work management, readings from equipment, CRM',
  },
  {
    id: 'defence', name: 'Defence',
    situation: 'Readiness depends on equipment, people, supply and information held in separate, often sensitive, systems.',
    work: 'Prepare a readiness return from equipment, spares and people records, with every figure sourced.',
    across: 'Equipment, spares and supply, maintenance, people and clearances',
  },
] as const;

export function Solutions() {
  return (
    <main id="main">
      <PageHead eyebrow="Solutions" title={<>Wherever work crosses systems, <span className={p.accent}>Silo connects it.</span></>}
        lead="Every sector runs on systems that were never designed to work together. Silo connects them as they are, so the work that crosses them can be done." />

      <section className={p.section} aria-label="Sectors">
        <div className={p.container}>
          <ul className={s.sectors}>
            {SECTORS.map((sector) => (
              <li key={sector.id} id={sector.id} className={p.card}>
                <h2 className={s.name}>{sector.name}</h2>
                <p className={p.small}>{sector.situation}</p>
                <p className={s.work}><span className={p.cardLabel}>For example</span> {sector.work}</p>
                <p className={s.across}><span className={p.cardLabel}>Across</span> {sector.across}</p>
              </li>
            ))}
          </ul>
          <p className={s.note}>The examples show the kind of work Silo is built to do, not results from a customer.</p>
        </div>
      </section>

      <ValueCalculator />

      <Closing />
    </main>
  );
}
