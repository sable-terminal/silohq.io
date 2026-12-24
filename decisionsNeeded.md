# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Developer Mode's dashboard (DM9, ENG-730), built as docs/siloDeveloperMode.doc.md 2.11 says, except where it sits.

**D-45 Where the Developer area sits.** 2.11 says "a Developer area in the workspace". The sidebar is spec 33.3's
fixed set of areas, in a fixed order the navigation tests hold, so a new area there changes the spec.
- (a) A Developer area in the sidebar, shown only to holders of `developer.use`, in Manage Silo after Files. Its tabs
  would be Getting started, Credentials and tools, Usage, Webhooks, API explorer and Code examples. *Recommended:* a
  developer finds everything in one place, as 2.11 means, and people without the role never see it.
- (b) Keep it in Account, beside the person's own things: Account › Developer (getting started, credentials,
  applications, signed-in tools, SDKs, CLI and reference), Developer usage, API explorer and Code examples, with
  Webhooks one link away in Connect.
- Until then: (b), which is how DM9 is being built. The pages link to one another, so moving them to (a) would change
  only the navigation.

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are
recorded in section 8 of docs/siloDataSilo.doc.md.

Answered on 23 December 2026: everything else, all as recommended.
- D-14, D-21, D-22 and D-27, with D-2 to D-8 confirmed as built: section 9 of docs/siloDataSilo.doc.md.
- D-24, D-25 and D-26, with Tommy's two requirements: section 5 of docs/siloDeployments.doc.md.

They are in Jira under the tickets named there, and the ones that need building are ENG-708 to ENG-711.

Answered on 24 December 2026: D-28 to D-44, Developer Mode's, all as recommended except D-29 and D-30 (b, each) and D-44 (b
for launch), with requirements Tommy added. They are recorded in section 6 of docs/siloDeveloperMode.doc.md, and the work is
in ENG-732 and ENG-734 to ENG-741.
