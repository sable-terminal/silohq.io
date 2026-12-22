// The solution page (ENG-704, ENG-705; Tommy's copy, 22 December 2026): the platform in four parts (Connect, C.H.A.O.S.,
// Application and the platform's capabilities), each a numbered chapter: its title and description on the left, its
// points beside them on the right, one open at a time; ink and white in turn. The orb at the top is the solution's: settled into order.

import { Disclosures } from '../../components/disclosures.component.tsx';
import { Orb } from '../../components/orb.component.tsx';
import { Talk } from '../../components/talk.component.tsx';
import p from '../shared/page.view.module.css';

interface Part {
  id: string;
  label: string;
  title: string;
  lead: string;
  items: { title: string; body: string }[];
}

const PARTS: readonly Part[] = [
  {
    id: 'connect',
    label: 'Connect',
    title: 'Bring your existing systems together.',
    lead: 'Connect establishes the foundation for organisational intelligence by bringing together the systems, applications and data sources your organisation already relies on, without requiring them to be replaced.',
    items: [
      { title: 'System integrations', body: 'Connect information across enterprise applications, databases, APIs and other data sources. Bring disconnected systems into a shared environment while allowing each to continue serving its original purpose.' },
      { title: 'Custom connector generation', body: 'Silo can generate bespoke connectors for systems that are not already supported, reducing the engineering effort traditionally associated with enterprise integrations and allowing the platform to adapt to your technology landscape.' },
      { title: 'Continuous data synchronisation', body: 'Maintain an up-to-date understanding of information across connected systems. As underlying data changes, Silo reflects those changes within its organisational model.' },
      { title: 'Data warehouses and databases', body: 'Connect existing databases and data warehouses, allowing structured information to contribute to organisational intelligence without requiring organisations to abandon their existing data infrastructure.' },
      { title: 'Controlled read and write access', body: 'Go beyond retrieving information. Silo enables authorised actions across connected systems, governed by organisational permissions, policies and approval processes.' },
    ],
  },
  {
    id: 'chaos',
    label: 'C.H.A.O.S.',
    title: 'Turn disconnected data into organisational understanding.',
    lead: 'C.H.A.O.S. creates an ever-evolving map of an organisation’s data, entities and relationships. It transforms fragmented information into a unified understanding of how the organisation operates, providing the foundation for intelligence across the platform.',
    items: [
      { title: 'Organisational mapping', body: 'Establish a connected representation of your organisation, bringing together customers, suppliers, assets, orders, employees and other business entities alongside the relationships between them.' },
      { title: 'Data modelling', body: 'Identify and organise data from different systems into meaningful business entities. Information is understood within its operational context rather than as isolated records, tables or documents.' },
      { title: 'Continuous model evolution', body: 'Organisations are constantly changing. As new systems, information and relationships emerge, C.H.A.O.S. evolves alongside them, maintaining a representation of the organisation as it develops.' },
      { title: 'Data lineage and provenance', body: 'Understand where information originates and how it relates to its underlying sources. Silo provides traceability, allowing people to interrogate the evidence behind information and decisions.' },
      { title: 'AI readiness', body: 'Give artificial intelligence a structured, contextual and governed understanding of your organisation. By establishing meaningful relationships between fragmented sources of information, C.H.A.O.S. provides the foundation for more reliable and operationally relevant AI.' },
    ],
  },
  {
    id: 'application',
    label: 'Application',
    title: 'A workspace that adapts to the way you work.',
    lead: 'Application transforms organisational intelligence into a dynamic working environment. Rather than confining people to predetermined interfaces and processes, Silo adapts to their responsibilities, tasks and objectives.',
    items: [
      { title: 'Dynamic workspaces', body: 'Work within an environment that adapts to the task at hand. Relevant information, tools and interfaces can be brought together within a single workspace, reducing the need to navigate disconnected applications.' },
      { title: 'Custom applications', body: 'Create purpose-built applications using connected organisational data and capabilities. Build interfaces around the specific needs of teams and individuals rather than adapting their processes to predetermined software.' },
      { title: 'Intelligent workflows', body: 'Create workflows that operate across existing systems, combining organisational intelligence, automation, human input and approval processes to reduce repetitive work and operational inefficiencies.' },
      { title: 'Artificial intelligence', body: 'Harness AI that can reason across organisational information within established permissions and controls. Enable people to investigate problems, explore relationships, develop solutions and undertake complex tasks.' },
      { title: 'Investigation and analysis', body: 'Explore complex operational questions across multiple systems and data sources. Examine relationships, identify dependencies and investigate the underlying causes and potential consequences of business events.' },
      { title: 'Cross-system actions', body: 'Turn intelligence into action. Perform authorised updates and execute workflows across connected systems from a single working environment, without compromising organisational governance.' },
    ],
  },
  {
    id: 'capabilities',
    label: 'Platform capabilities',
    title: 'Built for the complexity of modern organisations.',
    lead: 'Silo extends beyond a connected working environment, providing capabilities that allow organisations to anticipate change, maintain control and adapt as their requirements evolve.',
    items: [
      { title: 'Simulation and scenario analysis', body: 'Explore how changes in one area of an organisation could affect others. Use organisational relationships and dependencies to examine potential outcomes, evaluate assumptions and inform decisions before taking action.' },
      { title: 'Proactive monitoring', body: 'Move beyond reacting to problems after they occur. Monitor organisational data and relationships to identify emerging risks, operational inefficiencies, compliance concerns and opportunities for improvement.' },
      { title: 'Data Silo', body: 'Access integrated data warehousing capabilities designed for organisational intelligence. Store, query and analyse data using Silo-managed infrastructure or connect existing warehouse investments.' },
      { title: 'Permissions and governance', body: 'Maintain control over how information is accessed and actions are performed. Organisational permissions, policies and approval processes govern the activities of both people and artificial intelligence.' },
      { title: 'Security', body: 'Security is embedded throughout the platform, with organisational data isolation, access controls, encryption, auditability and traceability designed to protect information and maintain accountability.' },
      { title: 'Deployment options', body: 'Choose a deployment model aligned with your organisation’s operational, security and infrastructure requirements, including shared cloud environments, dedicated infrastructure and on-premises deployments.' },
      { title: 'Extensibility', body: 'As your organisation introduces new technologies, develops new processes and encounters new challenges, Silo can extend its integrations, organisational model, applications and workflows to accommodate them.' },
    ],
  },
];

export function Solution() {
  return (
    <main id="main">
      <section className={[p.hero, p.heroShort].join(' ')} aria-labelledby="solution-title">
        <Orb stage={2} size={0.85} />
        <div className={p.container}>
          <div className={p.heroInner}>
            <p className={p.eyebrow}>The solution</p>
            <h1 id="solution-title" className={[p.display, p.displayLong].join(' ')}>One platform. An ever-evolving understanding of your organisation<span className={p.dot}>.</span></h1>
            <p className={p.heroLead}>Silo connects existing technology, establishes a unified understanding of an organisation and provides an adaptive working environment in which its people can investigate, build, simulate and act.</p>
          </div>
        </div>
      </section>

      {PARTS.map((part, i) => (
        <section key={part.id} id={part.id} className={[i % 2 === 1 ? 'light' : '', p.chapter].join(' ')} aria-labelledby={`${part.id}-title`}>
          <div className={p.container}>
            <p className={p.chapterHead}><b>{String(i + 1).padStart(2, '0')}</b><span>{part.label}</span></p>
            <div className={p.split}>
              <div>
                <h2 id={`${part.id}-title`} className={p.title}>{part.title}</h2>
                <div className={p.body}><p>{part.lead}</p></div>
              </div>
              <Disclosures items={part.items} />
            </div>
          </div>
        </section>
      ))}

      <Talk />
    </main>
  );
}
