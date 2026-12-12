# 03. Product & Engineering

Everything required to understand, develop and maintain the Silo platform.

Written 12 December 2026 from the master specification (28 October 2026), its amendments, the
design decisions D1 to D440, and the code. Where this folder and those sources disagree, the
sources win, and this folder is corrected.

## Contents

| Folder | Document | What it answers |
|---|---|---|
| Product Management | [Product vision](Product%20Management/productVision.doc.md) | What Silo is for, and what it will never be |
| | [Product strategy](Product%20Management/productStrategy.doc.md) | Who buys it, why it wins, how it is sold |
| | [Product requirements](Product%20Management/productRequirements.doc.md) | The binding rules every feature obeys, and where requirements live |
| | [Roadmap principles](Product%20Management/roadmapPrinciples.doc.md) | How the order of work is decided, and what comes next |
| | [User experience standards](Product%20Management/userExperienceStandards.doc.md) | How every page looks, reads and behaves |
| | [Feature prioritisation framework](Product%20Management/featurePrioritisationFramework.doc.md) | How a request becomes a numbered decision and gets built |
| Architecture | [Platform architecture](Architecture/platformArchitecture.doc.md) | Cells, layers, planes, services and the request paths |
| | [Intelligence and reasoning](Architecture/intelligenceAndReasoning.doc.md) | Ask, the model gateway, reading text, recognition, the benchmark |
| | [Dynamic connectivity](Architecture/dynamicConnectivity.doc.md) | Manifests, protocol engines, the AI connector builder, the Silo Agent |
| | [Adaptive ontology](Architecture/adaptiveOntology.doc.md) | The organisation model, how it is derived, and each person's own |
| | [Simulation engine](Architecture/simulationEngine.doc.md) | Dependency graphs, failure scenarios, branches, what-if and optimisation |
| | [Skills framework](Architecture/skillsFramework.doc.md) | How Silo does a person's job, tested before it is trusted |
| | [Governed execution](Architecture/governedExecution.doc.md) | How every write is previewed, approved, verified, receipted and undone |
| | [Infrastructure architecture](Architecture/infrastructureArchitecture.doc.md) | Hosting, sovereignty, stores, keys, Fleet and operations |
| Engineering | [Development standards](Engineering/developmentStandards.doc.md) | The rules code follows, and the tests that enforce them |
| | [Testing strategy](Engineering/testingStrategy.doc.md) | What is tested, how, and what is not yet |
| | [Code review procedures](Engineering/codeReviewProcedures.doc.md) | How changes reach main today, and the procedure proposed for a larger team |
| | [Release management](Engineering/releaseManagement.doc.md) | Fleet, channels and gates, and what must happen before the first release |
| | [Development environments](Engineering/developmentEnvironments.doc.md) | Running Silo and its tests on a laptop, and the known traps |
| | [Technical documentation](Engineering/technicalDocumentation.doc.md) | Which document holds what, and when to update each |
| Architecture Decision Records | [Technical decisions](Architecture%20Decision%20Records/technicalDecisions.doc.md) | The decisions that shape the platform, with where each is recorded |
| | [Alternatives considered](Architecture%20Decision%20Records/alternativesConsidered.doc.md) | What else was weighed, and why it lost |
| | [Decision rationale](Architecture%20Decision%20Records/decisionRationale.doc.md) | The reasoning that recurs across decisions, and the template for new ones |

## How to read the status words

- **Built**: in the code and covered by tests.
- **Built, not proven**: in the code and tested against stand-ins (a fake provider, a simulated
  HSM), never against the real thing.
- **Not built**: nothing exists.
- **Target** and **untested** mark figures nobody has measured yet.

## Keeping it current

The owner of the product and of this folder is Tommy Rowe, CEO. When a decision changes
something written here, the decision's own record (its D-number in
`docs/siloDatabaseDesign.doc.md` or a programme document, and its wording in
`docs/siloSpecAmendments.doc.md`) is written first, then the page here that it changes.
