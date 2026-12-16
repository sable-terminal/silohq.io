// The industries the Solutions section shows (8 Dec 2026, the founders' brief "Solutions and Industry Pages"): one entry
// each, read by the library page, the industry pages, the menus, the sitemap and the enquiry form. A tenth industry is a
// new entry here, nothing else.
//
// Every entry describes possible uses of the one Silo platform, never a customer deployment. "How Silo supports it" uses
// only what Silo does today: connecting systems, linking records with their sources, scenarios over confirmed
// dependencies, branches compared before any is proposed, skills that check values and fill templates exactly, and
// changes as defined actions that wait for approval (docs/siloWebsite.doc.md). No figure, customer, certification
// (beyond the company's Cyber Essentials badge in the footer), accreditation or vendor integration is claimed. System categories are kinds of system, not products.

import type { IconName } from '../components/icon.component.tsx';

/** The accent each industry is drawn in (globals.css, [data-hue]). */
export type Hue = 'steel' | 'indigo' | 'blue' | 'green' | 'amber' | 'teal' | 'orange' | 'rose' | 'violet';

export interface UseCase {
  name: string;
  /** The operational problem, as the people who have it would put it. */
  problem: string;
  /** How Silo supports the work, in terms of what Silo does today. */
  support: string;
  /** What the organisation gets: never a figure. */
  value: string;
  /** The kinds of system the work crosses. */
  systems: readonly string[];
}

/** A conceptual view of the four stages: drawn as a diagram and labelled as one, never shown as a product screen. */
export interface Concept {
  /** Investigate: what is found, and the kind of system it is read from. */
  found: readonly (readonly [string, string])[];
  /** Understand: the chain of dependencies, from the cause to what it reaches. */
  chain: readonly string[];
  /** Simulate: the responses compared, each with its consequence in words. */
  options: readonly (readonly [string, string])[];
  /** Execute: what is prepared, and who approves it. */
  prepared: { deliverable: string; approver: string };
}

export interface Scenario {
  situation: string;
  /** What happens at each stage: investigate, understand, simulate, execute. */
  stages: readonly [string, string, string, string];
  /** A conceptual view, where there are no real screens of this scenario. */
  concept?: Concept;
  /** Real Silo screens of this scenario (a synthetic company's data), in place of the conceptual view. */
  screens?: true;
}

export interface Industry {
  slug: string;
  name: string;
  /** The library card's line: outcome-led. */
  short: string;
  icon: IconName;
  hue: Hue;
  meta: { title: string; description: string };
  /** The headline as plain words then the accented end; the supporting line. */
  hero: { title: string; accent: string; lead: string };
  challenge: { title: string; text: string; points: readonly (readonly [string, string])[] };
  /** Kinds of system, for the connected environment: illustrative, not products. */
  systems: readonly string[];
  outcomes: readonly string[];
  /** Six, so the grid is always full. */
  useCases: readonly UseCase[];
  scenario: Scenario;
  value: readonly string[];
  /** Measures an organisation could use to judge a deployment: Silo publishes no figures for them. */
  measures: readonly string[];
  /** Six, so the grid is always full (three by two, two by three). */
  roles: readonly (readonly [string, string])[];
  governance: { points: readonly string[]; boundary: string };
  /** Three, shown in one row. */
  related: readonly string[];
  /** The consultation band's line: what a conversation could explore in this industry. */
  consultation: string;
  closing: { title: string; lead: string };
}

export const INDUSTRIES: readonly Industry[] = [
  {
    slug: 'manufacturing',
    name: 'Manufacturing',
    short: 'Connect production, engineering, quality and supply chain to improve operational visibility and coordinate complex manufacturing processes.',
    icon: 'factory',
    hue: 'steel',
    meta: {
      title: 'Manufacturing intelligence and operational execution',
      description: 'Connect production, engineering, quality and supply chain information with Silo. Explore connected operational intelligence for manufacturing organisations.',
    },
    hero: {
      title: 'Intelligence across',
      accent: 'every stage of production.',
      lead: 'Connect production, engineering, quality, inventory and supply chain to understand operational dependencies, resolve disruptions and support more efficient manufacturing processes.',
    },
    challenge: {
      title: 'Production is connected. Your systems aren’t.',
      text: 'Manufacturing depends on the coordination of materials, machines, people, engineering information and customer commitments. Yet the systems managing those activities often operate independently.',
      points: [
        ['Fragmented production and planning information', 'Schedules live in planning tools, progress in the MES and orders in the ERP, so the current picture is assembled by hand.'],
        ['Material shortages and supplier disruption', 'A late delivery is visible in purchasing long before production feels it, but the link between the two is rarely drawn.'],
        ['Manual quality and engineering reconciliation', 'Inspection results, batch records and engineering requirements sit in different systems and are compared line by line.'],
        ['Limited visibility of downstream consequences', 'When a machine, material or batch changes, it is hard to see which orders and customers it reaches.'],
      ],
    },
    systems: ['ERP', 'MES', 'MRP', 'PLM', 'QMS', 'Maintenance systems', 'Production spreadsheets', 'Engineering documentation'],
    outcomes: ['Disruptions understood before they reach customers', 'Shortages resolved with the alternatives in view', 'Production and quality records reconciled', 'Plan changes made with approval'],
    useCases: [
      {
        name: 'Production disruption management',
        problem: 'A delay on one line ripples into work orders, materials and customer dates, and tracing it takes hours across systems.',
        support: 'Silo follows the delay from the line to the work orders on it and the customer orders they feed, each record with the system it came from.',
        value: 'Earlier, better-informed conversations with planners and customers.',
        systems: ['MES', 'ERP', 'Planning'],
      },
      {
        name: 'Material availability and shortage resolution',
        problem: 'Shortages surface late because stock, purchase orders, bills of materials and schedules are checked separately.',
        support: 'Silo joins inventory, open purchase orders, bills of materials and the schedule, lists the shortages, and stages alternatives such as another supplier or sequence for comparison.',
        value: 'Shortages found and resolved sooner, with fewer surprises on the shop floor.',
        systems: ['ERP', 'MRP', 'Inventory'],
      },
      {
        name: 'Quality investigation',
        problem: 'Investigations stall while non-conformances, inspection results and batch records are gathered from different places.',
        support: 'Silo brings the non-conformance, inspection results, batch information and engineering requirements together, linked and sourced, so the investigation starts from the evidence.',
        value: 'Less time gathering evidence, more time on the cause.',
        systems: ['QMS', 'MES', 'PLM'],
      },
      {
        name: 'Engineering change impact',
        problem: 'An engineering change touches products, work orders, materials and documents that nobody can list with confidence.',
        support: 'A scenario follows the change through confirmed dependencies to every product, work order, material and document it reaches, with the path to each.',
        value: 'Changes planned with their full reach in view.',
        systems: ['PLM', 'ERP', 'MES'],
      },
      {
        name: 'Production documentation',
        problem: 'Manufacturing records are reconciled and typed into controlled templates by hand, batch after batch.',
        support: 'A skill reconciles the records, checks every value against your rules, flags what needs a person and fills your approved Word or Excel template exactly.',
        value: 'Consistent documentation with every value traceable, and less administration.',
        systems: ['MES', 'QMS', 'Your templates'],
      },
      {
        name: 'Maintenance coordination',
        problem: 'Maintenance and production plans are made apart, so planned work collides with demand.',
        support: 'Silo links equipment, maintenance work orders and the production schedule, and shows which orders a planned or unplanned stoppage reaches.',
        value: 'Maintenance planned around production, not against it.',
        systems: ['Maintenance', 'MES', 'Planning'],
      },
    ],
    scenario: {
      situation: 'A critical production machine becomes unavailable.',
      stages: [
        'Investigate affected work orders and production commitments.',
        'Understand material, machine, labour and scheduling dependencies.',
        'Compare alternative production sequences and available capacity.',
        'Prepare a revised production plan for authorised review and execution.',
      ],
      concept: {
        found: [['Work orders scheduled on the machine', 'MES'], ['Customer orders those work orders feed', 'ERP'], ['The repair work order and its estimate', 'Maintenance']],
        chain: ['Machine', 'Work orders', 'Materials, labour and tooling', 'Customer commitments'],
        options: [['Resequence onto another line', 'Priority orders held; lower-priority runs move back'], ['Wait for the repair, then add shifts', 'Fewer changeovers; depends on the repair estimate']],
        prepared: { deliverable: 'Revised production plan', approver: 'Production manager' },
      },
    },
    value: [
      'Reduce time spent reconciling operational information.',
      'Identify production risks earlier.',
      'Improve coordination between engineering and operations.',
      'Reduce avoidable manual administrative work.',
      'Support more informed production planning.',
      'Improve visibility of operational dependencies.',
    ],
    measures: ['Investigation time', 'Schedule adherence', 'Downtime impact', 'Manual processing hours', 'Shortage resolution time', 'Rework'],
    roles: [
      ['Production managers', 'Re-plan around disruption with the affected orders and their consequences in front of them.'],
      ['Manufacturing engineers', 'Assess engineering changes across products, work orders and documents.'],
      ['Planners', 'Compare sequences and capacity before committing a revised plan.'],
      ['Quality teams', 'Start investigations from linked, sourced evidence and prepare controlled records.'],
      ['Supply chain teams', 'Find shortages early and stage alternative suppliers for approval.'],
      ['Operations directors', 'See operational exposure across sites and approve the responses that matter.'],
    ],
    governance: {
      points: [
        'Changes to plans and orders go through the approvals your procedures require.',
        'Engineering and quality values keep their source, so each can be checked.',
        'Commercial and engineering information is restricted by role and field.',
      ],
      boundary: 'Silo prepares plans, records and changes; your people decide and approve them. Nothing is written to a system until they have.',
    },
    related: ['aerospace-defence', 'logistics-supply-chain', 'energy-utilities'],
    consultation: 'Explore how your manufacturing operations could benefit from connected intelligence, improved processes and reduced manual work.',
    closing: { title: 'Build a more connected manufacturing operation.', lead: 'Bring a real production challenge. We will show you how Silo would work through it with your systems.' },
  },
  {
    slug: 'aerospace-defence',
    name: 'Aerospace & Defence',
    short: 'Bring configuration, engineering, production and quality intelligence together across complex, highly controlled programmes.',
    icon: 'plane',
    hue: 'indigo',
    meta: {
      title: 'Aerospace and defence: configuration, engineering and production intelligence',
      description: 'Bring configuration, engineering, production and quality information together with Silo, for traceable decisions and controlled documentation across complex programmes.',
    },
    hero: {
      title: 'Connected intelligence for',
      accent: 'complex engineering programmes.',
      lead: 'Bring engineering, configuration, production, quality and supply chain information together to support traceable decisions and controlled operational processes.',
    },
    challenge: {
      title: 'Complex programmes demand a connected understanding.',
      text: 'Aerospace and defence programmes depend on precise configurations, controlled documentation, supplier assurance and extensive traceability across long product lifecycles.',
      points: [
        ['Disconnected as-designed and as-built information', 'The approved configuration lives in PLM while build records live in production and ERP systems, so comparing them is a manual exercise.'],
        ['Complex engineering change dependencies', 'A change to one part can reach assemblies, documents and programmes recorded in different tools.'],
        ['Extensive manual documentation and reconciliation', 'Declared component lists, review packs and board minutes are assembled by hand from several sources.'],
        ['Fragmented supplier, quality and component evidence', 'Batch, test and qualification evidence is held by different teams and systems, which slows assurance.'],
      ],
    },
    systems: ['PLM', 'ERP', 'MES', 'QMS', 'Configuration management', 'Requirements management', 'Controlled document repositories'],
    outcomes: ['As-built reconciled against as-designed', 'Changes assessed across the programme', 'Controlled documentation prepared for approval', 'Evidence traceable to its source'],
    useCases: [
      {
        name: 'Configuration reconciliation',
        problem: 'Confirming that what was built matches the approved configuration means comparing records line by line across systems.',
        support: 'A skill compares each position’s as-built record with the approved configuration on part, issue and variant, and flags every discrepancy for review. A missing value is said, never guessed.',
        value: 'Discrepancies found consistently, each with its evidence.',
        systems: ['PLM', 'ERP', 'MES'],
      },
      {
        name: 'Engineering change assessment',
        problem: 'The full reach of a change across assemblies, components and documentation is hard to establish.',
        support: 'A scenario follows the change through confirmed dependencies to the assemblies, components, documents and programmes it reaches, with the path to each.',
        value: 'Changes assessed earlier, with their reach in view.',
        systems: ['PLM', 'Configuration management', 'Requirements'],
      },
      {
        name: 'Parts and materials assurance',
        problem: 'Specifications, batch records, test results and qualification evidence for a component sit in different places.',
        support: 'Silo links each component to its specification, batches, test results and qualification evidence, each with the system it came from.',
        value: 'Assurance evidence complete and checkable in one place.',
        systems: ['ERP', 'QMS', 'PLM'],
      },
      {
        name: 'Controlled documentation preparation',
        problem: 'Engineering reports, declared component lists and review packs take days to assemble from several systems.',
        support: 'A skill gathers the records, checks each value against your rules and fills your own templates exactly. Nothing is published until an authorised person approves it.',
        value: 'Consistent documentation, prepared faster, with every value traceable.',
        systems: ['PLM', 'ERP', 'Document repositories'],
      },
      {
        name: 'Non-conformance investigation',
        problem: 'Disposition needs manufacturing evidence, configuration records and quality history together.',
        support: 'Silo brings the non-conformance, the configuration it concerns, the build records and the quality history together, linked and sourced, for the engineers who decide.',
        value: 'Better-evidenced disposition, with engineering authority untouched.',
        systems: ['QMS', 'MES', 'PLM'],
      },
      {
        name: 'Programme dependency management',
        problem: 'Supplier, engineering and production changes reach milestones in ways no single plan shows.',
        support: 'A scenario follows a late supplier or a change through parts and work to the milestones that depend on them.',
        value: 'Milestone risk seen earlier, with the dependencies that cause it.',
        systems: ['ERP', 'Planning', 'Supplier management'],
      },
    ],
    scenario: {
      situation: 'Prepare an as-built declared components list for a production batch.',
      stages: [
        'Investigate the applicable approved configuration, component records and batch evidence.',
        'Understand relationships between component identifiers, specifications, revisions and production records.',
        'Evaluate discrepancies and their potential impact on the configuration.',
        'Prepare the reconciled documentation and supporting review pack for authorised engineering approval.',
      ],
      concept: {
        found: [['Approved configuration for the build', 'PLM'], ['Batch, lot and date code for each position', 'ERP'], ['Test results for each batch', 'Quality records']],
        chain: ['Position', 'Component and its issue', 'Batch and test evidence', 'Approved configuration'],
        options: [['Accept a discrepancy with a reason', 'Recorded in the minutes, with who accepted it'], ['Leave a position out pending evidence', 'The list is produced without it, and says so']],
        prepared: { deliverable: 'Declared components list and review pack', approver: 'Engineering authority' },
      },
    },
    value: [
      'Reduce repetitive engineering administration.',
      'Improve configuration visibility.',
      'Strengthen traceability between records and source evidence.',
      'Support more consistent documentation preparation.',
      'Identify engineering dependencies earlier.',
      'Preserve human engineering authority.',
    ],
    measures: ['Documentation preparation time', 'Reconciliation effort', 'Discrepancy resolution time', 'Evidence completeness', 'Engineering review effort'],
    roles: [
      ['Systems engineers', 'Assess changes across assemblies and requirements with their dependencies traced.'],
      ['Component engineers', 'Assure parts and materials with specifications, batches and test evidence linked.'],
      ['Configuration managers', 'Reconcile as-built against as-designed and prepare declared component lists for approval.'],
      ['Quality engineers', 'Investigate non-conformances from linked, sourced evidence.'],
      ['Programme managers', 'See how supplier and engineering changes reach milestones.'],
      ['Supply chain teams', 'Trace supplier disruption to the parts and programmes it affects.'],
    ],
    governance: {
      points: [
        'Markings and clearances restrict controlled technical information to the people cleared for it.',
        'Silo reads in place and keeps a copy only where you switch one on, so controlled information stays in the systems that hold it.',
        'Approved configuration baselines are read, and changed only through an approved action.',
        'Every disposition and approval stays with your engineers.',
      ],
      boundary: 'Silo prepares evidence and documentation for your engineers. It never approves airworthiness, qualification, safety-critical dispositions or certification.',
    },
    related: ['manufacturing', 'logistics-supply-chain', 'public-sector'],
    consultation: 'Explore opportunities to improve complex engineering workflows, connect enterprise systems and strengthen operational understanding.',
    closing: { title: 'Connect the intelligence behind your engineering programmes.', lead: 'Bring a real configuration or documentation challenge, and see how Silo would work through it.' },
  },
  {
    slug: 'logistics-supply-chain',
    name: 'Logistics & Supply Chain',
    short: 'Understand dependencies, anticipate disruption and coordinate decisions across interconnected supply networks.',
    icon: 'truck',
    hue: 'blue',
    meta: {
      title: 'Logistics and supply chain intelligence and coordinated response',
      description: 'Connect suppliers, inventory, orders and transport with Silo to see disruption coming, understand its impact and coordinate an approved response.',
    },
    hero: {
      title: 'See disruption coming. Understand its impact.',
      accent: 'Coordinate your response.',
      lead: 'Connect suppliers, inventory, orders, transport and operational commitments to build a more connected and resilient supply chain.',
    },
    challenge: {
      title: 'A disruption in one place can affect everything else.',
      text: 'Supply networks depend on interconnected suppliers, distribution facilities, transport routes and customer commitments. Fragmented information makes it difficult to understand the full consequences of change.',
      points: [
        ['Disconnected supplier and order information', 'Supplier commitments, purchase orders and customer orders sit in separate systems, so the link between them is rebuilt for every exception.'],
        ['Late visibility of disruption', 'A delayed shipment is known to one team long before the customers it affects are identified.'],
        ['Manual exception management', 'Each exception is chased by email and spreadsheet, one order at a time.'],
        ['Competing demands on the same stock', 'Allocation is decided without a clear view of every commitment the stock is needed for.'],
      ],
    },
    systems: ['ERP', 'WMS', 'TMS', 'Order management', 'Procurement', 'Supplier management', 'Shipment tracking'],
    outcomes: ['Disruption traced to every order it reaches', 'Alternatives compared before committing', 'Purchase order changes approved and recorded', 'Customer commitments protected'],
    useCases: [
      {
        name: 'Supplier disruption management',
        problem: 'When a supplier cannot deliver, nobody can say at once which orders, stock and customers are affected.',
        support: 'Silo follows the supplier to its purchase orders, the parts and stock they replenish, and the customer orders that depend on them, with the path to each.',
        value: 'Affected customers known early enough to act.',
        systems: ['ERP', 'Procurement', 'Order management'],
      },
      {
        name: 'Order fulfilment coordination',
        problem: 'Stock, warehouse activity, transport capacity and delivery promises are managed by different teams.',
        support: 'Silo links each order to its stock, warehouse tasks, transport bookings and promised date, so a fulfilment risk is seen with its cause.',
        value: 'Earlier warning when a promise is at risk.',
        systems: ['WMS', 'TMS', 'Order management'],
      },
      {
        name: 'Inventory allocation',
        problem: 'Stock is allocated location by location, without a view of every competing demand.',
        support: 'Silo brings stock positions and the orders competing for them together, and stages alternative allocations as branches to compare before any is proposed.',
        value: 'Allocation decided with every commitment in view.',
        systems: ['ERP', 'WMS'],
      },
      {
        name: 'Transport exception management',
        problem: 'A delayed shipment is tracked, but its downstream consequences are not.',
        support: 'Silo follows the shipment to the orders, customers and replenishments it carries, and shows which commitments it puts at risk.',
        value: 'Exceptions handled by consequence, not by arrival order.',
        systems: ['TMS', 'Shipment tracking', 'Order management'],
      },
      {
        name: 'Supplier performance investigation',
        problem: 'Delivery, quality, purchasing and contract information about a supplier is held in different places.',
        support: 'Silo brings each supplier’s deliveries, quality records, purchase orders and contract terms together, each figure with its source.',
        value: 'Supplier conversations grounded in evidence.',
        systems: ['Procurement', 'QMS', 'Supplier management'],
      },
      {
        name: 'Procurement workflow support',
        problem: 'Changing a supplier or an order means re-keying the same change into several systems, with approvals by email.',
        support: 'Silo prepares the change as a defined action, shows the approver each record before and after, writes it once approved, and keeps a receipt it can be undone from where the system allows.',
        value: 'Changes made once, approved properly and recorded.',
        systems: ['ERP', 'Procurement'],
      },
    ],
    scenario: {
      situation: 'A critical supplier cannot fulfil an upcoming delivery.',
      stages: [
        'Investigate affected purchase orders, inventory and demand.',
        'Understand downstream dependencies across customer orders and operational commitments.',
        'Compare alternative suppliers, inventory allocation and delivery options.',
        'Prepare an approved procurement and fulfilment response.',
      ],
      screens: true,
    },
    value: [
      'Improve supply chain visibility.',
      'Identify disruption consequences earlier.',
      'Reduce manual exception management.',
      'Support faster supplier decisions.',
      'Improve coordination across operational teams.',
      'Protect customer delivery commitments.',
    ],
    measures: ['Exception resolution time', 'Fulfilment performance', 'Shortage frequency', 'Expedited shipping costs', 'Supplier investigation time'],
    roles: [
      ['Supply chain directors', 'See exposure across the network and approve the responses that matter.'],
      ['Procurement managers', 'Compare alternative suppliers and put approved changes through once.'],
      ['Logistics coordinators', 'Handle transport exceptions by the commitments they put at risk.'],
      ['Warehouse managers', 'Plan work around the orders and promises it serves.'],
      ['Demand planners', 'Allocate stock with every competing demand in view.'],
      ['Customer service teams', 'Tell customers early, with the orders at risk and the reason in front of them.'],
    ],
    governance: {
      points: [
        'Supplier and order changes wait for the approvers your policy names, who see each record before and after.',
        'Commercial terms and supplier information are restricted by role and field.',
        'Every change leaves a receipt, and can be reverted from it where the system allows.',
      ],
      boundary: 'Silo prepares and proposes changes; your people approve them, and nothing is written until they do.',
    },
    related: ['manufacturing', 'retail-consumer-goods', 'construction-infrastructure'],
    consultation: 'Discover opportunities to improve operational visibility, reduce manual coordination and better understand supply chain dependencies.',
    closing: { title: 'Build a supply chain that understands its own dependencies.', lead: 'Bring a real disruption you have faced. We will show you how Silo would work through it.' },
  },
  {
    slug: 'financial-services',
    name: 'Financial Services',
    short: 'Connect fragmented financial and operational information to support reconciliation, risk management and controlled workflows.',
    icon: 'coins',
    hue: 'green',
    meta: {
      title: 'Financial services: reconciliation, risk and controlled workflows',
      description: 'Bring financial, operational and risk information together with Silo for reconciliation, investigation and accountable business processes, with segregation of duties.',
    },
    hero: {
      title: 'Connected financial intelligence.',
      accent: 'Controlled operational execution.',
      lead: 'Bring financial, operational and risk information together to support complex investigations, reconciliation and accountable business processes.',
    },
    challenge: {
      title: 'Financial decisions depend on more than financial data.',
      text: 'Financial organisations rely on numerous transactional, operational, compliance and customer systems. Reconciling information across those environments creates significant manual work and operational complexity.',
      points: [
        ['Reconciliation across many sources', 'Transactions, ledgers and supporting records come from different systems, and are matched by hand.'],
        ['Operational risk without the full picture', 'Incidents, processes and controls are recorded apart, so their relationships are hard to see.'],
        ['Exceptions handled one by one', 'Each break is investigated from scratch, with the evidence gathered again each time.'],
        ['Evidence for every figure', 'Reporting and audit need each number traceable to its source, which is slow to assemble.'],
      ],
    },
    systems: ['Accounting platforms', 'Core banking systems', 'CRM', 'Transaction systems', 'Risk platforms', 'Compliance tools', 'Document repositories'],
    outcomes: ['Breaks found and explained', 'Exceptions resolved consistently', 'Reporting backed by evidence', 'Corrections approved with segregation of duties'],
    useCases: [
      {
        name: 'Financial reconciliation',
        problem: 'Matching transactions to ledger entries and supporting records takes up the close.',
        support: 'A skill matches transactions, ledger entries and supporting records by your rules, flags every break with why, and never fills a missing value.',
        value: 'Less manual matching; every break explained with its evidence.',
        systems: ['Transaction systems', 'Accounting', 'Documents'],
      },
      {
        name: 'Operational risk investigation',
        problem: 'Understanding an incident means connecting it to the processes, controls and systems involved.',
        support: 'Silo links incidents to the processes, controls and dependencies they touch, each with its source, so the investigation sees the whole chain.',
        value: 'Risk investigated with its full context.',
        systems: ['Risk platforms', 'Compliance tools'],
      },
      {
        name: 'Customer onboarding support',
        problem: 'Onboarding stalls while information and documents are gathered and checked against internal requirements.',
        support: 'A skill gathers the authorised customer information and documents, checks them against your requirements and prepares the review pack. The decision stays with your reviewers.',
        value: 'Consistent review packs, with anything missing said plainly.',
        systems: ['CRM', 'Document repositories', 'Compliance tools'],
      },
      {
        name: 'Financial reporting preparation',
        problem: 'Reporting outputs are assembled from many sources, then checked for their evidence.',
        support: 'A skill brings the supporting records together and fills your reporting templates, each value with its source, for review before anything is issued.',
        value: 'Evidence-backed outputs, prepared with less effort.',
        systems: ['Accounting', 'Transaction systems'],
      },
      {
        name: 'Exception management',
        problem: 'Transaction and operational exceptions are worked through inboxes, and resolution varies by person.',
        support: 'Silo investigates each exception against the related records and prepares its resolution as a defined action for approval.',
        value: 'Consistent resolution, with an audit trail for each.',
        systems: ['Transaction systems', 'Core banking'],
      },
      {
        name: 'Commercial exposure analysis',
        problem: 'Exposure to a counterparty is spread across contracts, obligations and financial records.',
        support: 'Silo links counterparties to their contracts, obligations and balances, and a scenario shows what a counterparty event would reach.',
        value: 'Exposure understood across the organisation, not system by system.',
        systems: ['CRM', 'Accounting', 'Document repositories'],
      },
    ],
    scenario: {
      situation: 'A reconciliation identifies discrepancies between transaction records and the financial ledger.',
      stages: [
        'Investigate the underlying transactions and supporting records.',
        'Understand relationships between accounts, settlements and operational processes.',
        'Evaluate possible explanations and proposed corrections.',
        'Prepare reconciliation outputs and corrective actions for authorised financial review.',
      ],
      concept: {
        found: [['Transactions without a matching ledger entry', 'Transaction system'], ['Ledger entries without a transaction', 'Accounting'], ['Settlement records for each', 'Core banking']],
        chain: ['Transaction', 'Settlement', 'Account', 'Ledger entry'],
        options: [['Post a correcting entry', 'Clears the break; needs finance approval'], ['Hold for the counterparty’s confirmation', 'The break stays open, with why recorded']],
        prepared: { deliverable: 'Reconciliation report and proposed corrections', approver: 'Financial controller' },
      },
    },
    value: [
      'Reduce manual reconciliation effort.',
      'Improve visibility of operational risk.',
      'Strengthen evidence-backed reporting.',
      'Support consistent exception resolution.',
      'Improve accountability across financial workflows.',
      'Preserve segregation of duties.',
    ],
    measures: ['Reconciliation time', 'Exception backlog', 'Reporting preparation effort', 'Resolution time', 'Evidence completeness'],
    roles: [
      ['Finance operations', 'Work reconciliation breaks from linked evidence, not spreadsheets.'],
      ['Controllers', 'Review and approve corrections, with every value traceable.'],
      ['Risk teams', 'Investigate incidents with their processes, controls and dependencies connected.'],
      ['Compliance teams', 'Prepare evidence packs from authorised records.'],
      ['Internal audit', 'Follow who asked, who approved and what changed in a tamper-evident log.'],
      ['Operations leadership', 'See where exceptions arise and approve the responses that matter.'],
    ],
    governance: {
      points: [
        'Segregation of duties: changes wait for the approvers your policy names, and a skill’s author never approves it.',
        'Financial and customer information is restricted by role, scope and field.',
        'Who asked, who approved and what changed are kept in a tamper-evident log.',
      ],
      boundary: 'Silo supports your people’s work. It does not give investment advice, or make lending or credit decisions.',
    },
    related: ['public-sector', 'retail-consumer-goods', 'life-sciences-healthcare'],
    consultation: 'Explore opportunities to reduce manual reconciliation, connect financial and operational information and strengthen control over your processes.',
    closing: { title: 'Bring greater intelligence to financial operations.', lead: 'Bring a real reconciliation or exception problem, and see how Silo would work through it.' },
  },
  {
    slug: 'energy-utilities',
    name: 'Energy & Utilities',
    short: 'Understand critical assets, operational dependencies and infrastructure risks across complex environments.',
    icon: 'zap',
    hue: 'amber',
    meta: {
      title: 'Energy and utilities: asset, maintenance and infrastructure intelligence',
      description: 'Connect asset, maintenance, operational and commercial information with Silo to understand infrastructure dependencies, and plan maintenance and outages with control.',
    },
    hero: {
      title: 'Understand the infrastructure',
      accent: 'your operations depend on.',
      lead: 'Connect asset, maintenance, operational and commercial information to support infrastructure resilience and informed operational planning.',
    },
    challenge: {
      title: 'Critical infrastructure cannot be understood in isolation.',
      text: 'Energy and utility operations depend on complex relationships between physical assets, maintenance activities, workforce availability, suppliers and service commitments.',
      points: [
        ['Assets recorded in isolation', 'Asset registers, network maps and maintenance history are held separately, so dependencies are carried in people’s heads.'],
        ['Maintenance planned apart from operations', 'Work, spares and crews are scheduled without a full view of the capacity and services they affect.'],
        ['Slow incident investigation', 'Monitoring data, maintenance history and operational records are gathered by hand after every incident.'],
        ['Unclear outage consequences', 'It is hard to see which services and customers an asset’s unavailability would reach.'],
      ],
    },
    systems: ['Enterprise asset management', 'CMMS', 'GIS', 'ERP', 'Operational historians', 'Work management', 'Monitoring systems'],
    outcomes: ['Asset dependencies understood', 'Maintenance planned with its consequences in view', 'Incidents investigated from linked evidence', 'Plans approved before work starts'],
    useCases: [
      {
        name: 'Asset dependency intelligence',
        problem: 'Which assets, locations and services depend on each other is rarely recorded in one place.',
        support: 'Silo links assets, locations, processes and service commitments across systems, with dependencies that people confirm.',
        value: 'Dependencies visible before they matter.',
        systems: ['Asset management', 'GIS'],
      },
      {
        name: 'Maintenance planning',
        problem: 'Condition, history, spares and crew availability are checked in different systems.',
        support: 'Silo brings asset condition, maintenance records, spare parts and workforce availability together for each planned job.',
        value: 'Plans made with every constraint in view.',
        systems: ['CMMS', 'ERP', 'Work management'],
      },
      {
        name: 'Outage impact assessment',
        problem: 'The consequences of taking an asset out of service are estimated from experience.',
        support: 'A scenario follows the asset’s unavailability through confirmed dependencies to the capacity and services it reaches, with the path to each.',
        value: 'Outages planned with their reach understood.',
        systems: ['Asset management', 'GIS', 'Work management'],
      },
      {
        name: 'Infrastructure project coordination',
        problem: 'Engineering changes, procurement and schedules for a project drift apart.',
        support: 'Silo links engineering changes, purchase orders, schedules and asset records, and shows what a late item reaches.',
        value: 'Projects coordinated across engineering, procurement and operations.',
        systems: ['ERP', 'Project schedules', 'Asset management'],
      },
      {
        name: 'Operational incident investigation',
        problem: 'After an incident, the evidence is spread across monitoring, maintenance and operational records.',
        support: 'Silo brings authorised monitoring readings, maintenance history and operational records together, linked and sourced. Plant data can be read through the Silo Agent on your network.',
        value: 'Investigations start from the evidence, not from gathering it.',
        systems: ['Historians', 'CMMS', 'Monitoring'],
      },
      {
        name: 'Spare parts and resource coordination',
        problem: 'Spares and crews are committed to several jobs at once without anyone seeing the conflict.',
        support: 'Silo links spares and crews to the jobs that need them, and flags where one resource is promised twice.',
        value: 'Fewer jobs stalled for parts or people.',
        systems: ['ERP', 'CMMS', 'Work management'],
      },
    ],
    scenario: {
      situation: 'A critical infrastructure asset requires unexpected maintenance.',
      stages: [
        'Investigate the asset’s condition, maintenance history and associated work orders.',
        'Understand dependencies across operational capacity, connected assets and resource requirements.',
        'Compare maintenance scheduling and resource allocation options.',
        'Prepare a maintenance coordination plan for authorised review.',
      ],
      concept: {
        found: [['The asset’s condition readings', 'Historian'], ['Its maintenance history and open work orders', 'CMMS'], ['Spares and crews for the job', 'ERP and work management']],
        chain: ['Asset', 'Connected assets', 'Operational capacity', 'Dependent services'],
        options: [['Repair now with an available crew', 'Restores capacity sooner; defers planned work'], ['Schedule for the next low-demand window', 'Less disruption; the asset runs on until then']],
        prepared: { deliverable: 'Maintenance coordination plan', approver: 'Asset manager' },
      },
    },
    value: [
      'Improve asset and dependency visibility.',
      'Support more informed maintenance planning.',
      'Reduce manual incident investigation.',
      'Improve coordination of operational resources.',
      'Understand potential outage consequences.',
      'Support infrastructure resilience.',
    ],
    measures: ['Maintenance planning effort', 'Incident investigation time', 'Resource availability', 'Work order backlog', 'Service disruption impact'],
    roles: [
      ['Asset managers', 'Understand asset dependencies and approve maintenance plans with their consequences in view.'],
      ['Maintenance engineers', 'Plan jobs with condition, history, spares and crews together.'],
      ['Operations teams', 'See which services an outage would reach before it happens.'],
      ['Infrastructure planners', 'Coordinate projects across engineering, procurement and assets.'],
      ['Commercial teams', 'Understand the service commitments each asset supports.'],
      ['Health and safety teams', 'Investigate incidents with monitoring, maintenance and operational records linked.'],
    ],
    governance: {
      points: [
        'Systems inside your network are reached through the Silo Agent, which runs on your side.',
        'Changes go only through defined actions and the approvals your procedures require.',
        'Information about critical assets is restricted by role, field and marking.',
      ],
      boundary: 'Silo never acts on its own on plant or safety-critical equipment: a write to an operational system runs only as an action your organisation has enabled, after the approvals your procedures require.',
    },
    related: ['manufacturing', 'construction-infrastructure', 'public-sector'],
    consultation: 'Explore how connecting asset, maintenance and operational information could improve planning and reduce manual investigation.',
    closing: { title: 'Connected intelligence for resilient infrastructure.', lead: 'Bring a real asset or maintenance challenge, and see how Silo would work through it.' },
  },
  {
    slug: 'life-sciences-healthcare',
    name: 'Life Sciences & Healthcare',
    short: 'Connect operational, quality and compliance information to support controlled processes and service delivery.',
    icon: 'flask',
    hue: 'teal',
    meta: {
      title: 'Life sciences and healthcare: quality, batch and operational intelligence',
      description: 'Bring operational, quality, supply and compliance information together with Silo to support traceable investigations, documentation and service delivery, with decisions left to authorised people.',
    },
    hero: {
      title: 'Connected intelligence for',
      accent: 'complex, controlled environments.',
      lead: 'Bring operational, quality, supply and compliance information together to support traceable processes and more coordinated service delivery.',
    },
    challenge: {
      title: 'Quality and operational performance depend on connected information.',
      text: 'Life sciences and healthcare organisations operate across complex systems, controlled processes, extensive documentation and sensitive information.',
      points: [
        ['Evidence spread across controlled systems', 'Deviations, laboratory results and batch records sit in different systems, each with its own controls.'],
        ['Documentation-heavy processes', 'Batch review and investigation packs are compiled by hand from many records.'],
        ['Supply and material uncertainty', 'Material availability and supplier qualification are tracked apart from the operations that depend on them.'],
        ['Sensitive information', 'Personal and controlled information must reach only the people entitled to it.'],
      ],
    },
    systems: ['LIMS', 'QMS', 'ERP', 'Manufacturing systems', 'Inventory platforms', 'Workforce systems', 'Healthcare operational systems'],
    outcomes: ['Investigations started from linked evidence', 'Documentation prepared consistently', 'Material risks seen earlier', 'Decisions left with authorised people'],
    useCases: [
      {
        name: 'Quality investigation support',
        problem: 'A deviation investigation begins by gathering laboratory, batch and procedure records from separate systems.',
        support: 'Silo links the deviation to the laboratory records, batches, equipment and procedures it concerns, each with its source.',
        value: 'Investigations start sooner, from complete evidence.',
        systems: ['QMS', 'LIMS', 'Manufacturing systems'],
      },
      {
        name: 'Batch documentation preparation',
        problem: 'Batch review documentation is compiled by hand from manufacturing and quality records.',
        support: 'A skill gathers the manufacturing and quality evidence, checks each value against your rules and prepares the review documentation in your template for authorised review. Silo never releases a batch.',
        value: 'Consistent documentation, every value traceable.',
        systems: ['Manufacturing systems', 'LIMS', 'QMS'],
      },
      {
        name: 'Supplier and material assurance',
        problem: 'Material availability, qualification evidence and supplier performance are checked separately.',
        support: 'Silo links materials to their suppliers, qualification evidence, stock and the operations that need them.',
        value: 'Material risks seen before they reach production or services.',
        systems: ['ERP', 'QMS', 'Inventory'],
      },
      {
        name: 'Corrective action coordination',
        problem: 'Corrective actions lose their link to the events and investigations behind them.',
        support: 'Silo links quality events, investigations, owners and corrective actions, and shows what is waiting for whom.',
        value: 'Corrective actions followed to completion with their context.',
        systems: ['QMS'],
      },
      {
        name: 'Operational capacity planning',
        problem: 'Facilities, equipment and staff constraints are planned in different tools.',
        support: 'Silo brings resource, facility, equipment and workforce information together, and a scenario shows what a constraint reaches.',
        value: 'Capacity decisions made with every constraint in view.',
        systems: ['Workforce systems', 'ERP', 'Manufacturing systems'],
      },
      {
        name: 'Audit evidence preparation',
        problem: 'Audit preparation means collecting supporting records from many systems under time pressure.',
        support: 'A skill collects the authorised records and prepares a traceable evidence pack, with anything missing said plainly.',
        value: 'Audit packs prepared consistently, every item traceable.',
        systems: ['QMS', 'Document repositories', 'LIMS'],
      },
    ],
    scenario: {
      situation: 'A quality deviation is identified during a manufacturing process.',
      stages: [
        'Investigate associated batch records, materials and quality evidence.',
        'Understand relationships between affected batches, equipment and procedures.',
        'Evaluate the potential operational scope of the deviation.',
        'Prepare an investigation pack for authorised quality review.',
      ],
      concept: {
        found: [['The deviation record', 'QMS'], ['Batch records for the affected step', 'Manufacturing system'], ['Laboratory results for those batches', 'LIMS']],
        chain: ['Deviation', 'Batches', 'Equipment and materials', 'Procedures'],
        options: [['Scope limited to the affected batch', 'A smaller review; rests on the equipment evidence'], ['Scope extended to batches on the same equipment', 'A wider review; more certainty about the cause']],
        prepared: { deliverable: 'Investigation pack', approver: 'Quality assurance' },
      },
    },
    value: [
      'Reduce manual evidence collection.',
      'Support consistent quality documentation.',
      'Improve operational coordination.',
      'Strengthen information traceability.',
      'Support audit preparation.',
      'Preserve authorised quality and clinical decision-making.',
    ],
    measures: ['Investigation preparation time', 'Documentation effort', 'Evidence completeness', 'Quality backlog', 'Resource planning effort'],
    roles: [
      ['Quality assurance', 'Start investigations from linked evidence and approve documentation with every value traceable.'],
      ['Laboratory operations', 'See how results connect to batches, equipment and procedures.'],
      ['Manufacturing teams', 'Prepare batch documentation consistently.'],
      ['Compliance teams', 'Prepare audit evidence packs from authorised records.'],
      ['Healthcare operations', 'Plan capacity with facilities, equipment and workforce in view.'],
      ['Supply chain teams', 'Assure materials and suppliers before they affect operations.'],
    ],
    governance: {
      points: [
        'Personal information is restricted by role, field and marking, and read only as the person asking may see it.',
        'Controlled records are read in place; a copy is kept only where you switch one on.',
        'Quality, release and clinical decisions stay with authorised people.',
      ],
      boundary: 'Silo is not validated for GxP use, and it is not a medical device or a clinical decision support system. Talk to us about validation for your use.',
    },
    related: ['manufacturing', 'public-sector', 'logistics-supply-chain'],
    consultation: 'Explore opportunities to reduce manual evidence collection, connect quality and operational information and support controlled processes.',
    closing: { title: 'Bring intelligence into the processes that demand precision.', lead: 'Bring a real investigation or documentation challenge, and see how Silo would work through it.' },
  },
  {
    slug: 'construction-infrastructure',
    name: 'Construction & Infrastructure',
    short: 'Bring project, commercial, procurement and engineering information together to support coordinated delivery.',
    icon: 'hardhat',
    hue: 'orange',
    meta: {
      title: 'Construction and infrastructure: project delivery intelligence',
      description: 'Bring engineering, procurement, commercial and project information together with Silo to understand dependencies, assess delays and changes, and coordinate delivery.',
    },
    hero: {
      title: 'Connect the moving parts of',
      accent: 'complex project delivery.',
      lead: 'Bring engineering, procurement, commercial and project information together to understand dependencies and coordinate delivery.',
    },
    challenge: {
      title: 'Projects don’t fail in individual systems. They fail between them.',
      text: 'Construction and infrastructure projects rely on coordination across contractors, suppliers, engineering teams, schedules, budgets and contractual commitments.',
      points: [
        ['Dependencies held between firms', 'Work packages depend on suppliers, subcontractors and designs managed in other organisations’ systems.'],
        ['Delays found late', 'A late delivery is known to procurement before planners see which activities it reaches.'],
        ['Changes with hidden commercial impact', 'A design change affects procurement, programme and cost, and each is assessed separately.'],
        ['Reporting by hand', 'Progress and change reports are assembled from schedules, cost systems and documents every period.'],
      ],
    },
    systems: ['Project management', 'BIM information repositories', 'ERP', 'Procurement', 'Document management', 'Cost management', 'Scheduling'],
    outcomes: ['Delays traced to the work they reach', 'Changes assessed across programme and cost', 'Recovery plans compared and approved', 'Reports prepared from source records'],
    useCases: [
      {
        name: 'Project dependency intelligence',
        problem: 'Relationships between work packages, materials, contractors and milestones are rarely recorded together.',
        support: 'Silo links work packages to their materials, contractors and milestones across systems, with dependencies that people confirm.',
        value: 'Dependencies visible across the project.',
        systems: ['Scheduling', 'Procurement', 'Project management'],
      },
      {
        name: 'Programme delay assessment',
        problem: 'The downstream effect of a delay is worked out by hand from the programme.',
        support: 'A scenario follows the delay through confirmed dependencies to the activities and milestones it reaches, with the path to each.',
        value: 'Delays understood before they compound.',
        systems: ['Scheduling', 'Project management'],
      },
      {
        name: 'Change impact analysis',
        problem: 'Design changes reach procurement, schedule and cost, each assessed by a different team.',
        support: 'Silo follows the change to the purchase orders, activities and cost lines it touches, so its impact is assessed once, together.',
        value: 'Change decisions made with commercial and programme impact in view.',
        systems: ['BIM repositories', 'Procurement', 'Cost management'],
      },
      {
        name: 'Cost variance investigation',
        problem: 'Budgets, commitments and actual spend live in different systems.',
        support: 'A skill reconciles budgets, purchase orders, commitments and actual expenditure by your rules, and flags each variance with its evidence.',
        value: 'Variances explained with their source.',
        systems: ['Cost management', 'ERP', 'Procurement'],
      },
      {
        name: 'Procurement coordination',
        problem: 'Material and supplier constraints are discovered when the work is ready to start.',
        support: 'Silo links materials and suppliers to the activities that need them, and flags constraints ahead of the programme.',
        value: 'Fewer activities waiting for materials.',
        systems: ['Procurement', 'Scheduling'],
      },
      {
        name: 'Project documentation preparation',
        problem: 'Progress reports, change documentation and handover packs take days to compile.',
        support: 'A skill gathers the project records and fills your templates, each value with its source, for review before issue.',
        value: 'Consistent documentation with less effort.',
        systems: ['Document management', 'Scheduling', 'Cost management'],
      },
    ],
    scenario: {
      situation: 'A critical material delivery is delayed.',
      stages: [
        'Investigate affected procurement commitments and work packages.',
        'Understand dependencies across contractors, installation activities and milestones.',
        'Compare alternative sequencing and procurement responses.',
        'Prepare a coordinated recovery plan for project leadership.',
      ],
      concept: {
        found: [['The delayed delivery and its purchase order', 'Procurement'], ['Work packages waiting on the material', 'Scheduling'], ['Contractors booked for those packages', 'Project management']],
        chain: ['Delivery', 'Work packages', 'Installation activities', 'Milestones'],
        options: [['Resequence work around the delay', 'Holds the milestone; moves contractor bookings'], ['Source the material elsewhere', 'Restores the sequence; adds cost to approve']],
        prepared: { deliverable: 'Recovery plan', approver: 'Project director' },
      },
    },
    value: [
      'Improve visibility of project dependencies.',
      'Identify potential delays earlier.',
      'Reduce manual project reporting.',
      'Support informed change management.',
      'Improve commercial and operational coordination.',
      'Strengthen project documentation traceability.',
    ],
    measures: ['Reporting preparation time', 'Delay investigation time', 'Change assessment effort', 'Cost variance resolution', 'Milestone performance'],
    roles: [
      ['Project directors', 'Approve recovery plans with programme and commercial impact in view.'],
      ['Planners', 'Assess delays through their dependencies, not by hand.'],
      ['Quantity surveyors', 'Reconcile commitments and spend, with every variance evidenced.'],
      ['Engineering teams', 'Assess design changes across procurement, programme and cost.'],
      ['Procurement managers', 'See material constraints before the work is ready to start.'],
      ['Commercial managers', 'Understand the cost of a change before it is agreed.'],
    ],
    governance: {
      points: [
        'Commercial information is restricted by role, scope and field, so each person sees only what they may.',
        'Changes to orders and plans go through the approvals your procedures require.',
        'Every value in a report keeps its source.',
      ],
      boundary: 'Silo prepares plans, reports and changes; your project leadership decides and approves them.',
    },
    related: ['energy-utilities', 'logistics-supply-chain', 'public-sector'],
    consultation: 'Explore how connecting project, procurement and commercial information could clarify dependencies and reduce manual reporting.',
    closing: { title: 'Deliver complex projects with a more connected understanding.', lead: 'Bring a real delivery challenge, and see how Silo would work through it.' },
  },
  {
    slug: 'retail-consumer-goods',
    name: 'Retail & Consumer Goods',
    short: 'Connect inventory, demand, suppliers and commercial operations to support faster, more informed decisions.',
    icon: 'bag',
    hue: 'rose',
    meta: {
      title: 'Retail and consumer goods: inventory, demand and commercial intelligence',
      description: 'Connect inventory, demand, suppliers and commercial operations with Silo to coordinate replenishment, allocation and supplier response across stores and channels.',
    },
    hero: {
      title: 'Connect demand, inventory',
      accent: 'and commercial performance.',
      lead: 'Bring your products, suppliers, customers and operational systems together to support more coordinated commercial decisions.',
    },
    challenge: {
      title: 'Demand changes faster than disconnected systems can respond.',
      text: 'Retailers and consumer goods businesses operate across inventory, distribution, suppliers, promotions and multiple sales channels. Fragmented information makes it difficult to coordinate responses.',
      points: [
        ['Stock and demand seen apart', 'Store sales, online orders and stock positions are reported separately, so availability is out of date somewhere.'],
        ['Promotions planned without their consequences', 'Promotional activity is agreed before its effect on stock, fulfilment and capacity is understood.'],
        ['Supplier issues found by customers', 'A supplier problem reaches shelves and orders before the affected products are identified.'],
        ['Analysis by spreadsheet', 'Commercial performance is investigated by joining exports from several systems.'],
      ],
    },
    systems: ['ERP', 'POS', 'Ecommerce', 'WMS', 'CRM', 'Product information management', 'Procurement', 'Demand planning'],
    outcomes: ['Availability seen across stores and channels', 'Allocations compared before committing', 'Supplier issues traced to products and orders', 'Replenishment changes approved and recorded'],
    useCases: [
      {
        name: 'Inventory availability intelligence',
        problem: 'Stock, demand and replenishment are checked location by location and channel by channel.',
        support: 'Silo links stock positions, sales and replenishment orders across locations and channels, each figure with its source.',
        value: 'One view of availability, from the systems that hold it.',
        systems: ['POS', 'Ecommerce', 'WMS', 'ERP'],
      },
      {
        name: 'Promotion impact assessment',
        problem: 'Promotions are agreed before their effect on stock and fulfilment is known.',
        support: 'A scenario follows a promoted product to its stock, inbound supply, fulfilment and capacity, showing what the promotion would reach.',
        value: 'Promotions planned with their operational consequences in view.',
        systems: ['Demand planning', 'WMS', 'ERP'],
      },
      {
        name: 'Supplier disruption response',
        problem: 'When a supplier fails, listing the affected products and orders takes days.',
        support: 'Silo follows the supplier to its products, open orders and customer commitments, and prepares replenishment changes for approval.',
        value: 'Affected products and customers known early enough to act.',
        systems: ['Procurement', 'ERP', 'Order management'],
      },
      {
        name: 'Commercial performance investigation',
        problem: 'Explaining a change in performance means joining sales, cost, inventory and product data by hand.',
        support: 'Silo brings sales, costs, inventory and product information together, linked and sourced, so the investigation starts from the facts.',
        value: 'Performance explained with evidence, not exports.',
        systems: ['POS', 'ERP', 'Product information'],
      },
      {
        name: 'Stock allocation support',
        problem: 'Stock is allocated without a full view of competing demand across stores and channels.',
        support: 'Silo brings competing demand together and stages alternative allocations as branches to compare before any is proposed.',
        value: 'Allocation decided with every channel in view.',
        systems: ['WMS', 'POS', 'Ecommerce'],
      },
      {
        name: 'Product quality investigation',
        problem: 'Tracing a product issue to its supplier, batches and where they were sold is slow.',
        support: 'Silo links the product to its supplier, batches and distribution, so the scope of an issue is clear before action is taken.',
        value: 'Investigations scoped on evidence.',
        systems: ['Product information', 'Procurement', 'WMS'],
      },
    ],
    scenario: {
      situation: 'Demand for a promoted product exceeds expectations.',
      stages: [
        'Investigate sales, inventory and incoming supply.',
        'Understand dependencies across stores, online orders and distribution facilities.',
        'Compare stock allocation and replenishment options.',
        'Prepare a coordinated inventory response for authorised execution.',
      ],
      concept: {
        found: [['Sales of the product by store and channel', 'POS and ecommerce'], ['Stock on hand and in transit', 'WMS'], ['Inbound purchase orders', 'ERP']],
        chain: ['Promoted product', 'Stores and online orders', 'Distribution centres', 'Inbound supply'],
        options: [['Rebalance stock between stores', 'Quick to do; leaves some stores short'], ['Expedite inbound supply', 'Covers demand; adds cost to approve']],
        prepared: { deliverable: 'Inventory response', approver: 'Head of inventory' },
      },
    },
    value: [
      'Improve inventory visibility.',
      'Support more responsive replenishment.',
      'Reduce manual commercial analysis.',
      'Identify potential fulfilment risks.',
      'Improve coordination across sales and supply teams.',
      'Support informed product and promotion decisions.',
    ],
    measures: ['Stock availability', 'Investigation time', 'Fulfilment performance', 'Inventory allocation effort', 'Commercial reporting time'],
    roles: [
      ['Retail operations', 'See availability across stores and act on gaps before customers notice.'],
      ['Category managers', 'Investigate performance with sales, cost and stock connected.'],
      ['Merchandisers', 'Plan promotions with their stock and fulfilment consequences in view.'],
      ['Commercial teams', 'Prepare supplier changes for approval, with the evidence attached.'],
      ['Inventory planners', 'Compare allocation and replenishment options before committing.'],
      ['Supply chain teams', 'Trace supplier issues to products and orders.'],
    ],
    governance: {
      points: [
        'Customer information is restricted by role and field, and read only as the person asking may see it.',
        'Changes to orders and allocations wait for the approvers your policy names.',
        'Every figure says which system it came from and when it was read.',
      ],
      boundary: 'Silo prepares responses and changes; your people approve them before anything is written.',
    },
    related: ['logistics-supply-chain', 'manufacturing', 'financial-services'],
    consultation: 'Explore how connecting inventory, demand and supplier information could support faster, better-coordinated commercial decisions.',
    closing: { title: 'Bring connected intelligence to every commercial decision.', lead: 'Bring a real commercial or inventory challenge, and see how Silo would work through it.' },
  },
  {
    slug: 'public-sector',
    name: 'Public Sector',
    short: 'Bring disconnected operational information together to support resource allocation, service delivery and accountable decisions.',
    icon: 'landmark',
    hue: 'violet',
    meta: {
      title: 'Public sector: connected intelligence for coordinated services',
      description: 'Bring operational information, resources and processes together with Silo to support evidence-backed decisions and accountable service delivery, with people making every decision.',
    },
    hero: {
      title: 'Connected intelligence for',
      accent: 'better coordinated public services.',
      lead: 'Bring operational information, resources and organisational processes together to support informed decisions and accountable service delivery.',
    },
    challenge: {
      title: 'Public services are interconnected. Their information often isn’t.',
      text: 'Public organisations operate across departments, legacy systems, service providers and complex administrative processes. Disconnected information makes it difficult to coordinate resources and understand the wider consequences of decisions.',
      points: [
        ['Departments on separate systems', 'Case management, finance, assets and workforce are held in systems that were never joined up.'],
        ['Systems that cannot simply be replaced', 'Services depend on systems that must keep running while the organisation changes around them.'],
        ['Administrative load', 'Reports, review packs and returns are compiled by hand from several sources.'],
        ['Accountability for every decision', 'Decisions must be explainable, with the evidence behind them kept.'],
      ],
    },
    systems: ['Case management', 'Finance', 'Procurement', 'Asset management', 'Workforce systems', 'Service management', 'Document repositories'],
    outcomes: ['Services coordinated across departments', 'Resources allocated on evidence', 'Documents prepared consistently', 'Decisions recorded with their evidence'],
    useCases: [
      {
        name: 'Service delivery coordination',
        problem: 'Service requests, resources and responsibilities are tracked by different departments.',
        support: 'Silo links service requests to the teams, resources and responsibilities involved, so a delay is seen with its cause.',
        value: 'Services coordinated across departmental boundaries.',
        systems: ['Service management', 'Case management', 'Workforce'],
      },
      {
        name: 'Resource allocation support',
        problem: 'Demand, workforce availability and priorities are weighed without one view of them.',
        support: 'Silo brings demand, availability and priorities together, and stages alternative allocations as branches to compare before any is proposed.',
        value: 'Allocation decided on evidence, by the people accountable for it.',
        systems: ['Workforce', 'Service management'],
      },
      {
        name: 'Procurement intelligence',
        problem: 'Contracts, suppliers, spend and service commitments are held apart.',
        support: 'Silo links contracts to suppliers, spend and the services that depend on them, each figure with its source.',
        value: 'Spend and supplier risk understood against the services they support.',
        systems: ['Procurement', 'Finance', 'Document repositories'],
      },
      {
        name: 'Public asset management',
        problem: 'How facilities, infrastructure and maintenance affect services is hard to see.',
        support: 'Silo links facilities and infrastructure to their maintenance and the services delivered from them; a scenario shows what a closure would reach.',
        value: 'Asset decisions made with service consequences in view.',
        systems: ['Asset management', 'Service management'],
      },
      {
        name: 'Administrative workflow support',
        problem: 'Reports, review packs and internal documents are compiled by hand.',
        support: 'A skill gathers the records, checks each value against your rules and prepares the document in your template, for review before issue.',
        value: 'Less repetitive administration, every value traceable.',
        systems: ['Document repositories', 'Finance', 'Case management'],
      },
      {
        name: 'Operational performance investigation',
        problem: 'Service delays have causes that cross departments.',
        support: 'Silo connects information across departments to show where a backlog builds and what it depends on.',
        value: 'Bottlenecks found and addressed on evidence.',
        systems: ['Service management', 'Workforce', 'Case management'],
      },
    ],
    scenario: {
      situation: 'Demand for a public service increases unexpectedly.',
      stages: [
        'Investigate service requests, existing backlogs and resource availability.',
        'Understand dependencies across teams, facilities and external providers.',
        'Compare resource allocation and operational response options.',
        'Prepare a coordinated response for authorised decision-makers.',
      ],
      concept: {
        found: [['Service requests and the current backlog', 'Service management'], ['Staff availability by team', 'Workforce system'], ['External provider capacity', 'Procurement']],
        chain: ['Service demand', 'Teams', 'Facilities', 'External providers'],
        options: [['Redeploy staff from another team', 'Faster; delays that team’s work'], ['Extend an external provider’s contract', 'More capacity; needs procurement approval']],
        prepared: { deliverable: 'Coordinated response', approver: 'Service director' },
      },
    },
    value: [
      'Reduce repetitive administrative work.',
      'Improve coordination between departments.',
      'Support evidence-backed resource decisions.',
      'Strengthen operational accountability.',
      'Improve visibility of service dependencies.',
      'Unlock more value from existing public sector systems.',
    ],
    measures: ['Administrative processing time', 'Service backlog', 'Resource planning effort', 'Reporting preparation time', 'Service response time'],
    roles: [
      ['Service managers', 'Coordinate delivery across teams with the backlog and its causes in view.'],
      ['Operational leaders', 'Approve responses with their consequences understood.'],
      ['Finance teams', 'Reconcile spend and prepare evidence-backed reports.'],
      ['Procurement teams', 'Understand contracts and suppliers against the services they support.'],
      ['Asset managers', 'Plan maintenance and closures with service consequences in view.'],
      ['Digital transformation teams', 'Connect existing systems without replacing them.'],
    ],
    governance: {
      points: [
        'Personal information is restricted by role, field and marking, and read only as the person asking may see it.',
        'Every change records who asked, who approved and the evidence behind it.',
        'Hosted in the UK, in London.',
      ],
      boundary: 'Silo supports the people who make decisions. It does not make decisions about individuals’ eligibility, benefits, policing or access to essential services.',
    },
    related: ['financial-services', 'energy-utilities', 'life-sciences-healthcare'],
    consultation: 'Explore opportunities to reduce repetitive administration, connect information across departments and support accountable decisions.',
    closing: { title: 'Help your people deliver more connected public services.', lead: 'Bring a real service challenge, and see how Silo would work through it.' },
  },
];

export const industryOf = (slug: string): Industry | undefined => INDUSTRIES.find((i) => i.slug === slug);

/** An industry's page, and the enquiry form started from it. */
export const industryHref = (slug: string): string => `/solutions/${slug}`;
export const enquiryHref = (slug: string): string => `/contact?industry=${slug}`;

// Card grids are always full (8 Dec 2026): six use cases and six roles fill three columns or two, four challenges fill
// two by two, three related industries fill one row. An entry that would leave a card on its own stops the build.
for (const i of INDUSTRIES) {
  const counts = { useCases: [i.useCases.length, 6], roles: [i.roles.length, 6], challenges: [i.challenge.points.length, 4], related: [i.related.length, 3] } as const;
  for (const [what, [has, wants]] of Object.entries(counts)) {
    if (has !== wants) throw new Error(`${i.slug}: ${has} ${what}, where the page's grid needs ${wants}`);
  }
  for (const r of i.related) if (industryOf(r) === undefined) throw new Error(`${i.slug}: related industry "${r}" is not in the list`);
}
