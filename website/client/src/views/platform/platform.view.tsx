// The platform: how Silo fits across a customer's systems, then its five parts (connectivity, intelligence, simulation,
// skills and work, governed action), each with the technical detail behind a disclosure. Every sentence describes Silo
// as built (skills and work: docs/siloWorkProgramme.doc.md).

import type { StaticImageData } from 'next/image';
import { LinkButton } from '../../components/button.component.tsx';
import { ProductShot } from '../../components/productShot.component.tsx';
import { ArchitectureDiagram } from '../../diagrams/architecture.diagram.tsx';
import { DEMO_HREF } from '../../utils/site.util.ts';
import { Closing } from '../shared/closing.view.tsx';
import { PageHead, Ticks } from '../shared/pageParts.view.tsx';
import p from '../shared/page.view.module.css';
import act from '../../../public/product/act.png';
import simulate from '../../../public/product/simulate.png';
import understand from '../../../public/product/understand.png';

interface Part {
  id: string;
  eyebrow: string;
  title: string;
  text: string;
  points: readonly string[];
  depth: readonly string[];
  /** Beside the words: a real screen, or a short list. */
  shot?: { image: StaticImageData; alt: string };
  list?: { label: string; items: readonly (readonly [string, string])[] };
}

const KINDS = [
  ['APIs', 'REST, GraphQL, SOAP, OData'],
  ['Databases', 'PostgreSQL, SQL Server, Oracle, MySQL'],
  ['Warehouses', 'Snowflake, BigQuery, Databricks'],
  ['Files and messages', 'SFTP, email, HL7, EDI and file imports'],
  ['On site, through the Silo Agent', 'OPC UA, MQTT, file shares'],
] as const;

/** A run's stages, as the work engine runs them. */
const STAGES = [
  ['Gather', 'The inputs: your files, and records from your systems'],
  ['Find', 'Every value, with where it came from'],
  ['Check', 'Every rule, such as as-built against as-designed'],
  ['Review', 'What is flagged, settled by a person with a reason'],
  ['Produce', 'The deliverables, in your own Word and Excel templates'],
  ['Publish', 'Into your systems through their actions, once approved'],
] as const;

const PARTS: readonly Part[] = [
  {
    id: 'connectivity',
    eyebrow: 'Connectivity',
    title: 'Connect existing systems without rebuilding them.',
    text: 'Silo works with the systems you already run. It reads them where they are, and writes to them only where you allow it.',
    points: ['APIs, databases, data warehouses, files and email', 'A system inside your network, through the Silo Agent', 'Each connection tested before it goes live'],
    list: { label: 'What Silo connects to', items: KINDS },
    depth: [
      'Silo connects through protocol engines: REST, GraphQL, SOAP and OData APIs; PostgreSQL, SQL Server, Oracle and MySQL; Snowflake, BigQuery and Databricks; SFTP, email, HL7 and file imports, including EDI.',
      'Each connection is data, not code: a manifest that says which objects a system holds, how to read them and, only if you allow it, how to write. Silo can draft one from a system’s own documentation, such as an OpenAPI description, for a person to review. Tests of reading, paging, filtering and errors run before it goes live.',
      'For systems that cannot be reached from outside, the Silo Agent runs on your network, including OPC UA and MQTT on the plant floor, and file shares.',
    ],
  },
  {
    id: 'intelligence',
    eyebrow: 'Intelligence',
    title: 'One model of your organisation, and reasoning across it.',
    text: 'Silo models the things your organisation works with, such as suppliers, parts, orders and assets, and how they relate across systems. People ask in their own words and get answers with their sources.',
    points: ['Links found across systems, from the data itself', 'Every figure says where it came from', 'Answers only from what the person may see'],
    depth: [
      'The model holds object types, their properties, the links between them, and metrics defined once for everyone. Links across systems, such as an ERP’s customer references matching the CRM’s customers, are found from the data; confident ones are applied and the rest wait for a person. Changes to the model are proposed and approved like any other change.',
      'A question becomes a plan of reads across the model. The language model plans; it never runs a query or writes data itself. Silo runs the plan against your systems as the person asking, with bounded results, and says which system each figure came from and when it was read.',
      'The language model can be a hosted one or one run in your own environment.',
    ],
    shot: { image: understand, alt: 'The page for sales order SO-4821: each property with the system it comes from, and links to its customer, part and production run.' },
  },
  {
    id: 'simulation',
    eyebrow: 'Simulation',
    title: 'Explore outcomes before you commit.',
    text: 'Set a situation, such as a supplier that can’t deliver, and see everything it reaches and how. Stage responses side by side before any of them is proposed.',
    points: ['Dependencies proposed by Silo, confirmed by people', 'Every object reached, with the path that reached it', 'Responses staged and compared, not applied'],
    depth: [
      'Scenarios run over a dependency graph of your organisation: which parts depend on which suppliers, which orders on which parts. Silo proposes dependencies; a person confirms them.',
      'Each run is recorded with the version of the graph it used. Probabilistic runs are an option your organisation switches on.',
      'Branches stage responses as actions, so they can be compared before any is proposed for approval.',
    ],
    shot: { image: simulate, alt: 'The scenario “Northgate Metals can’t deliver”, reaching 18 objects, each listed with the path from the supplier that reached it.' },
  },
  {
    id: 'work',
    eyebrow: 'Skills and work',
    title: 'Business processes, carried out in Silo.',
    text: 'Describe a piece of work and give Silo your sample files and templates. It writes a skill for it: how the work is done, where each value comes from and the checks it must pass. It runs the work, flags what needs a person and produces the result in your own template.',
    points: ['Every value from a named source, entered by a person, or flagged', 'Tested against cases with known answers before it is approved', 'Put into your systems only once approved'],
    depth: [
      'A skill is kept and versioned: its procedure in words, its inputs, the types it reads and the actions it may take, its deliverables, its checks and its tests. Silo drafts one from a description, sample files and templates, tries it at once on the sample, and asks about anything it cannot settle.',
      'A run gathers the inputs, finds every value with where it came from, checks every rule and lists what is flagged for review. Missing is said, never filled. Word and Excel templates are filled exactly, and no AI touches the file.',
      'A change is asked for in words and made as a new version, tested against the skill’s cases and approved by someone other than its author; the version in use stays in use until then. Results go into your systems through your own actions, approved, verified and undoable as every write is.',
    ],
    list: { label: 'How a piece of work runs', items: STAGES },
  },
  {
    id: 'action',
    eyebrow: 'Governed action',
    title: 'Act, with control.',
    text: 'Changes are proposed exactly as they will be written, approved by the people your rules require, written back to your systems and kept as receipts.',
    points: ['Approvers see each record before and after', 'Nothing is written until it is approved', 'Undo from the receipt where the system allows'],
    depth: [
      'Every change is a defined action with typed inputs. A connection may write only after it passes a write test: a write, a check and an undo.',
      'Your routing policy decides who must approve. Approvers approve exactly what they read: if the records change after they looked, the decision is refused.',
      'Each change leaves a receipt, and a revert puts records back from it where the system allows. Who asked, who approved and what changed are kept in a tamper-evident audit log.',
    ],
    shot: { image: act, alt: 'An approval to change purchase order PO-1182’s supplier from SUP-01 to SUP-02, showing before and after and that it can be undone.' },
  },
];

export function Platform() {
  return (
    <main id="main">
      <PageHead eyebrow="Platform" title={<>The intelligence layer for your <span className={p.accent}>entire organisation.</span></>}
        lead="Silo connects the systems you already run, builds one model of how your organisation works, and lets people investigate, simulate and carry out work across it, with control at every step.">
        <LinkButton href={DEMO_HREF} arrow>Book a demonstration</LinkButton>
      </PageHead>

      <section className={p.section} aria-labelledby="overview-title">
        <div className={p.container}>
          <div className={p.sectionHead}>
            <p className={p.eyebrow}>Overview</p>
            <h2 id="overview-title" className={p.h2}>Alongside your systems, not instead of them.</h2>
            <p className={p.lead}>Your systems stay the systems of record. Silo sits across them, with governance at every layer.</p>
          </div>
          <ArchitectureDiagram />
        </div>
      </section>

      {PARTS.map((part, index) => (
        <section key={part.id} id={part.id} className={[p.section, index % 2 === 0 ? p.tinted : ''].join(' ')} aria-labelledby={`${part.id}-title`}>
          <div className={p.container}>
            <div className={p.split}>
              <div className={p.splitText}>
                <p className={p.eyebrow}>{part.eyebrow}</p>
                <h2 id={`${part.id}-title`} className={p.h2}>{part.title}</h2>
                <p className={p.text}>{part.text}</p>
                <Ticks items={part.points} />
                <details className={p.details}>
                  <summary>Technical detail</summary>
                  <div>{part.depth.map((d) => <p key={d}>{d}</p>)}</div>
                </details>
              </div>
              {part.shot !== undefined
                ? <ProductShot image={part.shot.image} alt={part.shot.alt} sizes="(max-width: 920px) 100vw, 640px" />
                : part.list !== undefined ? <ListCard {...part.list} /> : null}
            </div>
          </div>
        </section>
      ))}

      <Closing />
    </main>
  );
}

function ListCard({ label, items }: NonNullable<Part['list']>) {
  return (
    <div className={p.card}>
      <p className={p.cardLabel}>{label}</p>
      <dl className={p.kinds}>
        {items.map(([kind, examples]) => (
          <div key={kind} className={p.kind}>
            <dt className={p.h3}>{kind}</dt>
            <dd className={p.small}>{examples}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
