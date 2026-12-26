# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

None.

**Needed from Tommy, not decisions.** Accounts, hardware or spending only he can provide:
- ENG-439: a mailbox, a write-back sandbox and a hosted test cell.
- ENG-560: a test HubSpot account, not Silo's own data.
- ENG-570: a real Thales Luna HSM.
- ENG-572: approval to run a real Google Cloud cell (paid cloud).
- ENG-573: test tenants for Entra, Google, SAML and SCIM.
- ENG-574: real or vendor-supplied plant for OPC UA and MQTT.
- ENG-740: Silo's Apple Developer ID and a Windows code-signing certificate.
- Parked until deployment, as agreed: ENG-576, ENG-577 and ENG-713.

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are
recorded in section 8 of docs/siloDataSilo.doc.md.

Answered on 23 December 2026: everything else, all as recommended.
- D-14, D-21, D-22 and D-27, with D-2 to D-8 confirmed as built: section 9 of docs/siloDataSilo.doc.md.
- D-24, D-25 and D-26, with Tommy's two requirements: section 5 of docs/siloDeployments.doc.md.

They are in Jira under the tickets named there, and the ones that need building are ENG-708 to ENG-711.

Answered on 24 December 2026: D-28 to D-44, Developer Mode's, all as recommended except D-29 and D-30 (b, each) and D-44 (b
for launch), with requirements Tommy added. They are recorded in section 6 of docs/siloDeveloperMode.doc.md, and the work is
in ENG-732 and ENG-734 to ENG-741.

Answered on 25 December 2026: D-45 to D-50, all as recommended ("agree with all your recommendations").
- D-45, the Developer area in the sidebar: section 7 of docs/siloDeveloperMode.doc.md, built under ENG-749.
- D-46 to D-50, billing and contract deployments: section 4 of docs/siloBilling.doc.md. D-50 (Google Workspace for staff
  sign-in) was built under ENG-750.

Two of them need Tommy to do something: register Silo's Xero app (D-48), and set Google Workspace up for staff sign-in
(D-50). Each step is in section 4 of docs/siloBilling.doc.md.

Answered on 25 December 2026, the second set: D-51 to D-60, all as recommended ("agree with all your recommendations").
- D-51 to D-58, C.H.A.O.S's: the Decisions section of docs/siloChaos.doc.md. Invariant 9's clarification (D-52) is in
  the product requirements and docs/siloSpecAmendments.doc.md; D-53, D-54 and D-55 were built the same day (ENG-648,
  ENG-650, ENG-662).
- D-59, storage paid for upfront across every store: docs/siloBilling.doc.md and the spec amendment for ENG-671.
- D-60, the handbook's three proposals adopted, CI first: `.github/workflows/ci.yml` and the handbook (ENG-578 to
  ENG-580).

