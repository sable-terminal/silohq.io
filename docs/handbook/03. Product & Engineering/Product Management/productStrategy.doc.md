# Product strategy

## Position

Silo competes directly with Palantir Foundry. It offers the same operational model (an ontology
of objects, links and actions, applications over it, and decisions written back) and differs on
six points (master specification, chapter 2):

| Difference | Silo's position |
|---|---|
| Who deploys it | The AI FDE does the integration, ontology, action and application work as proposals people confirm. Foundry is deployed by forward deployed engineers on site. |
| Whether data is copied | Nothing is copied by default. Silo reads in place and pushes work down into the source. Storage (a Silo) is opt-in, per purpose. |
| Whether writes are reversible | Every write captures prior state, is verified by reading the source back, is receipted, and can be undone with a three-way comparison and no time window. |
| Sovereignty | The sovereign cell runs off US-owned clouds, with UK-held keys and a self-hosted model. Cells are sealed by architecture. |
| Price | Self-serve prices are published; Enterprise is quoted. Provider cost is shown on storage. |
| Exit | Connectors, the ontology, functions, apps and Crons are data documents that can be exported whole and read without Silo. |

The claim Silo may make about the AI FDE is measured time and cost per engagement, once measured.
Until then it is a design, not a result (spec 2.3). Silo must not claim to be the first or only AI
deployment approach.

## Where Foundry is still ahead

Be honest about this in every conversation with a buyer:

- **Maturity.** Foundry runs in production at hundreds of customers. Silo has no production
  customer yet.
- **Accreditation.** Silo holds no certification (`docs/siloCertificationReadiness.doc.md` sets
  out the path).
- **Scale evidence.** Silo's scale figures are targets, not measurements, until the load tests
  report.
- **Field presence.** Silo's team is small.

Several gaps the October specification listed have since been closed: data pipelines with an AI
step, code functions in a sandbox, notebooks, machine learning models, process mining, workbooks,
reports, media sets, app branches and staged releases (D229 to D242, D383, D392). The line-by-line
comparison is `docs/siloPalantirParity.doc.md`.

## Who buys it

The buyer needs what Foundry does and cannot or will not buy it in the form Palantir sells it
(spec 1.4):

- no data team, and no budget for engineers on site, so the platform must deploy itself;
- must control where its data is and who can reach it, including UK public sector and defence
  buyers who need UK sovereignty;
- runs many systems that disagree with each other, and needs to act across them without a
  migration project first.

The first buyers in view are defence (the Ministry of Defence, Defence BattleLab), police, and
defence manufacturers through Innovate UK, at around £50,000 a customer. Evaluators judge
credibility partly from the interface, so Silo must look like serious operations software (see
User experience standards).

The product is industry agnostic. The market sequence is set in the business plan and never
changes the product.

## How it is sold

Decided 27 November 2026 (D298, D299, D301); figures are untested with customers.

| Way in | Terms |
|---|---|
| **Business** (self-serve) | The customer chooses systems, tokens and simulations; the price follows. £14 a person a month for the seat, plus £5 for each 100 tokens a person, plus £3 for each simulation a person, plus £20 for each connected system, a month, plus VAT. Tokens: 300 to 5,000 a person; simulations: none to 50; systems: 1 to 50. Annual: two months free, and a further 20% off seats. |
| **Pilot** | Never free (ENG-772). Self-serve: two months at £200 per user per month plus VAT, paid up front, for the users chosen. Contract (arranged with Silo): £7,500 plus VAT for eight weeks and five users. Either by card or by invoice (purchase order, 30 days); a contract pilot is always invoiced. Enterprise features on a shared cell with Business allowances. Credited against the first year if the customer converts within 30 days of its end. |
| **Enterprise** | Sales-led, on contract, as Palantir sells Foundry. Choosing it at sign-up sends an enquiry that Silo staff work in the admin portal. Dedicated and sovereign hosting are Enterprise only. |

Open for the company: VAT on subscriptions, contract and usage invoices
(`docs/siloOperations.doc.md`, section 11), and a sales contact address.

## Where it runs

One codebase runs everywhere:

- **Hosted commercial cells** on Google Cloud in europe-west (London, Frankfurt).
- **The sovereign cell**, kept off US-owned clouds; its UK provider is still an open decision,
  so sovereign means on-premises variants until one is chosen.
- **Dedicated cells** for a single customer.
- **Self-managed and air-gapped installs** on the customer's own servers.
- **Private links** (VPC to VPC) for Enterprise customers whose systems sit in a private network.

There is no desktop application (decided 28 October 2026).

## Strategic bets

1. **Connections connect themselves.** Silo writes a connector from a system's own documentation,
   tests it, and repairs it. A new system never needs a Silo release (decisions 1 and
   30 November 2026).
2. **General building blocks, composed by the AI FDE.** Never a feature built for one scenario
   (28 November 2026).
3. **The engine computes, the AI explains.** Figures are always the engine's, with their evidence
   (2 December 2026).
4. **Find and fix from one place.** An unprompted scan ranks inefficiencies in money (D414), and a
   finding becomes a fix the AI FDE builds (D416).
5. **Evidence travels with every value.** Coverage, disagreement and uncertainty are shown, never
   hidden (invariant 10).
6. **A network effect for connectors**, in commercial cells only: a connector one organisation
   builds for a public web API becomes available to others, never naming its author (D406).

## What must be proven next

- Silo on real customer systems, end to end (D403).
- Silo without Claude, on an open model on a GPU server (D404; deferred until deployment).
- The first design partner's deployment, timed (spec chapter 54).
- The Thales Luna HSM on real hardware (built, tested only against a simulated Luna).
