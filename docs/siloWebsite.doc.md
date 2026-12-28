# The Silo website: claims and what to confirm before publishing

The website (`website/`) follows the brief "SILO — Website positioning, copy and commercial experience" (6 December
2026). It uses the brief's headlines and copy, in the visual style of the first version. This document lists every
claim the site makes and its standing, and what the founders must decide before the site goes live.

## Claims and their standing

Standing, as the brief defines it:

- **Built**: in Silo today and tested by us. None of these is yet *commercially validated*, because no customer runs
  Silo in production.
- **Built, not yet proven outside**: in Silo and tested by us, but not yet shown working with a customer's own
  identity provider, network or hardware.
- **Illustrative**: an example, labelled as one on the page.

| Claim on the site | Where | Standing |
|---|---|---|
| Asks in plain language; answers say which system each figure came from and when it was read | Home, platform | Built |
| Skills: written by Silo from a description, sample files and templates; asks what it cannot settle; versioned; tested against cases with known answers before approval; its author never approves it | Home, platform | Built (docs/siloWorkProgramme.doc.md, J2–J5) |
| Work runs: every value from a named source, entered by a person or flagged; missing never filled; checks such as as-built against as-designed; review by a person; Word and Excel templates filled exactly | Home, platform | Built (J1, J3; the configuration control and goods received references walked on 4100) |
| Results put into systems through the organisation's own actions, once approved, verified and undoable | Home, platform | Built (publishing through Action types; tested end to end) |
| Reads as the person asking; only what they may see | Home, platform, security | Built |
| The language model plans the reads; it never runs a query or writes data | Platform, security | Built |
| Results are bounded | Platform, security | Built |
| Links across systems found from the data; confident ones applied, the rest wait for a person | Platform | Built (since 2 Dec 2026) |
| Metrics defined once; model changes proposed and approved | Platform | Built |
| Protocols: REST, GraphQL, SOAP, OData; PostgreSQL, SQL Server, Oracle, MySQL; Snowflake, BigQuery, Databricks; SFTP, email, HL7; file imports including EDI | Platform | Built (checked against `app/server`) |
| Connection drafted from a system's documentation (OpenAPI), reviewed by a person; reading, paging, filtering and error tests before it goes live | Platform | Built |
| Silo Agent on the customer's network: OPC UA, MQTT, file shares | Platform, architecture | Built, not yet proven outside (no customer hardware) |
| Scenarios over a dependency graph that people confirm; every object reached, with its path; runs recorded with their graph | Home, platform | Built |
| Probabilistic runs are opt-in | Platform | Built |
| Branches stage responses as actions, compared before any is proposed | Platform | Built |
| Writes only as defined actions; a connection may write only after passing a write test (write, check, undo) | Home, platform, security | Built (`connector.enable_writes` needs a passed write class run) |
| Approvers see before and after, and approve exactly what they read; a change after they looked refuses the decision | Platform, security | Built |
| Receipts; revert from the receipt where the system allows | Platform, security | Built |
| Tamper-evident (hash-chained) audit log | Home, platform, security | Built |
| Credentials encrypted, each with its own key; only the last four characters shown | Security | Built |
| Record text is shared with the language model; can be switched off per connection | Security | Built (on by default, decided 1 Dec 2026) |
| The language model can be hosted or run in your own environment | Platform, security | Built, not yet proven outside |
| Passwords with MFA; SSO through OIDC (Microsoft Entra ID, Google) and SAML; SCIM | Security | Built, not yet proven outside (no customer identity provider yet) |
| Roles and scopes; field policies, markings and clearances | Security | Built |
| Hosted by Silo in the UK (London); dedicated environment; your own cloud; on your premises | Architecture, security | UK hosting built (GCP europe-west2). The other three are built as one codebase but not yet deployed for a customer |
| Data read in place; a copy kept only where switched on | Home, security | Built |
| What each of six teams can do | Home | Illustrative |
| Nine industry pages: challenges, use cases, scenarios, value, roles (content/industries.content.ts) | Solutions | Illustrative, labelled on each page ("illustrative applications of the one platform", with Silo described as sector-agnostic; each conceptual scenario "not a product screen or a customer deployment"). Every "How Silo supports it" uses only the built capabilities above |
| Logistics scenario shown in real screens | Solutions | Real Silo screens; synthetic company and data (Northgate Metals), each screen's caption saying what it shows |
| Plant data read through the Silo Agent; writes to operational systems only as enabled, approved actions | Solutions (energy) | Built, not yet proven outside (the agent writes OPC UA and MQTT only on a signed grant) |
| Measures of value per industry | Solutions | Measures to agree, never results: "Silo publishes no results until a customer has measured them" |
| The product screens (Northgate Metals, Harbour Engineering, SO-4821, PO-1182) | Home, platform | Real Silo screens; synthetic company and data (captioned on every screen) |

Nothing on the site claims a customer, a result, a figure, a testimonial, a logo or a certification, apart from the
company's Cyber Essentials certificate (16 Dec 2026, ENG-631, ENG-632): the registry's live badge in the footer, and a
card saying what it is (on the home page's trust section and the security page's head), each linked to the registry's
page for the certificate, so a visitor can check it is current.

## Messaging (8 Dec 2026)

The founders' rewrite of the home page moved the site from accessing intelligence to putting it to work: asking is
the way in, not the point. The home page takes their copy; the platform page gains *Skills and work*; the solutions
page gives each sector an example of work instead of a question; the closing card and the site's description follow.
Three changes to the founders' wording keep it exact: the scenario shows the path by which each object is affected
(not "how each is impacted"); the cross-system tile shows a trace, not a chat; and the questions-answered section's
answers, which the rewrite left open, say only what is built.

## Solutions and industries (8 Dec 2026)

The founders' brief "Solutions and Industry Pages": the value calculator is removed; /solutions is a library of nine
industries, each with its own page at /solutions/<industry> from one typed entry in
`website/client/src/content/industries.content.ts` (a tenth is one more entry). The enquiry form takes the industry a
person came from (`/contact?industry=<slug>`, or chosen), kept as `enquiries.industry` (migration 0002) and named in
the team's email, so enquiries can be counted by industry; the privacy notice says so.

For the founders to verify before these pages go live:
- Each industry's use cases and scenario: plausible for that industry's buyers, and nothing in them beyond what Silo
  does (the wording is checked against the claims table above, but the industry framing is ours).
- The boundary statements, which say what Silo does not do: aerospace (never approves airworthiness, qualification,
  dispositions or certification), financial services (no investment advice, lending or credit decisions), energy
  (never acts on its own on plant or safety-critical equipment), life sciences (not validated for GxP use; not a
  medical device or clinical decision support), public sector (no decisions about individuals' eligibility, benefits,
  policing or access to services).
- Absent claims, on purpose: no certification beyond the company's Cyber Essentials, no accreditation, government
  framework, GxP validation, suitability for classified environments, named vendor integration, customer or figure.
- Imagery: no industry photography is used. The brief allows "a suitable visual": each industry has its own icon,
  hue and diagrams instead. Licensed photography, if wanted, is still to choose.
- Real screens exist only for the logistics scenario. The aerospace scenario could show real screens of the
  configuration control run (invented company) once captured; the other seven are conceptual views, labelled.

## Complimentary consultation (8 Dec 2026)

The founders' brief "Implement Silo's Complimentary Consultation Offering" and Tommy's rules: bookings on Monday,
Tuesday and Friday only, one per email address, automated confirmations, through a service. Built:
- `/consultation`;
- a feature on the home page, and a band on every industry page and the company page;
- "Free consultation" in the Company menu, the phone menu and the footer.
Bookings go through Cal.com on free accounts, one each for Tommy and Chris, shared between them by the website server
(round robin is a paid Cal.com feature; website/README.md, "Consultations"); "Book a demo" stays as it was. Live on silohq.io from
8 Dec 2026 (site revision silo-website-00015-san, API silo-website-api-00007-hgl), with Tommy as the only host until
Chris's account is added to the `silo-calcom-hosts` secret. Notices go to tommy@, chris@ and hello@silohq.io.

For the founders to confirm before it goes live:
- "Our team brings together years of experience across enterprise engineering, technology development,
  entrepreneurship, business growth and operational leadership": the brief's words about the team.
- "Following your consultation, receive a summary of our findings, recommendations and suggested next steps": a
  promise each consultation must keep.
- The free plan keeps Cal.com's name on its own pages and emails. Whether a free account's API key is accepted is
  to be confirmed on the first account (the pricing page is not explicit).
- Cal.com, a US company, receives each booker's name, email, time zone, organisation and topic. The privacy notice now
  says so, and says the description stays with Silo. Counsel to confirm the transfer terms (Cal.com's DPA).
- The optional "occasional updates" box is recorded with each booking. There is no mailing list yet: honour it when
  one exists, and only for those who ticked it.
- One booking per address "at a time": a cancelled consultation lets the address book again. Make it once ever by
  dropping the index's `where` clause (migration 0003).

## Published (8 Dec 2026)

Live at https://silohq.io, replacing the September site (website/README.md, "Hosting"). Settled at publishing: the
company number and registered office, and hello@silohq.io, are on the footer and the privacy notice (1, 2); enquiries are
kept in Postgres and emailed through Resend (7, 8). Still open: naming where the site is hosted (Google Cloud, London)
and who sends its email (Resend), for counsel (4). The retention job was built on 25 December 2026 (ENG-582).

## Home page copy and the workflow session offer (28 Dec 2026, ENG-803)

Tommy's copy, replacing 22 December's on the home page; the title, the layout and the one-pager stay.

- **Opening:** "Intelligence without boundaries." with the lead "Connect the systems you already use. Give your teams
  one place to do their work, spot costly problems earlier and test decisions before they act." The site's description
  and share image carry the same lead.
- **01 The problem:** "Your organisation works across systems. Your teams have to join them up.", in three paragraphs:
  the evidence for a slipped order, a rising cost or a failed check sits across systems; that work repeats and costs
  time and options; the same problem makes AI harder to put to work.
- **02 The solution:** "Intelligence that evolves with your organisation.": the C.H.A.O.S. Engine connects the systems
  and keeps a map of how the data fits together; one place to build apps and workflows, monitor for inefficiencies and
  compliance gaps, test decisions and put AI to work under the organisation's permissions and approvals; trace findings
  to source records and carry out approved actions; start with one workflow and build on it.
- **The offer, at the contact form on every page:** "Bring us one costly workflow." A free 30-minute session: how the
  workflow runs today, how Silo could handle it, and what to measure to know whether a pilot is worth paying for. The
  button reads "Request a free workflow session". The fields, the enquiry API and the privacy note are unchanged.

## For the founders to confirm before publishing

1. **Company details.** A UK company's website must show its registered name, number and registered office. Set
   `SITE.registration` in `website/client/src/utils/site.util.ts`; the footer and privacy notice show them once set.
2. **Contact email.** `SITE.contactEmail` is unset, so the enquiry form is the only way in. Set it to publish an
   address in the footer, the privacy notice and the form's failure message.
3. **Domain.** `NEXT_PUBLIC_SITE_URL` (canonical links, sitemap, share images); `https://silohq.io` until set.
4. **Privacy notice** (`/privacy`), for counsel's review. Three points in it are decisions:
   - Retention: it says enquiries are deleted 24 months after last contact. **Built (ENG-582, 25 December 2026):** the
     website server deletes, at start and every six hours, every enquiry received more than `RETENTION_MONTHS` (24)
     calendar months ago, and every consultation whose last contact (the later of its last change and its meeting) is
     that old. A consultation still being reserved is left to its own flow. It logs how many, never who. Live once the
     website is next deployed.
   - Where the website and its database are hosted. The notice does not say; add it once decided.
   - The hosting and email providers, which the notice describes but does not name.
5. **Certifications.** Cyber Essentials is held (16 Dec 2026). Its badge is in the footer (ENG-631), and a card with
   the badge and what it is sits in the home page's trust section and the security page's head (ENG-632), all from
   components/certification.component.tsx. The badge is the registry's live widget inside our own link to the
   certificate page: the widget's hover box only fits a frame of 160px or more, so the frame takes no pointer. Add any
   other certification only once it is held.
6. **Pricing.** No price is published. The founding pilot (£7,500 + VAT) and the philosophy "Charge for the scale of
   the intelligence, not the number of people who benefit from it" stay internal until approved.
7. **Enquiry email.** Set SMTP_* and ENQUIRY_FROM/ENQUIRY_TO on the website server so the team is told of each
   enquiry. Until then, enquiries are kept and listed by `npm run enquiries`.
8. **Hosting.** The website server keeps enquiries in SQLite: `ENQUIRIES_DB_PATH` must be on persistent storage, not
   a container's own disk.
9. **Resources.** The Resources section in the brief's structure is left out: there are no articles, case studies or
    technical papers yet, and the brief says not to publish thin pages.
