# Each person's own model

On 4 December 2026 Tommy asked for an organisation-wide ontology with each person having their own as well, "so the
app kind of adapts to whose using it and how they are using it".

This document is the programme's record. It follows the background work programme (docs/siloBackgroundWork.doc.md).

## Where it starts

- **The organisation's model is one per organisation.** The database allows one main version per organisation
  (`ontology_branches_one_main`). It changes only through a proposal: a branch, a proposal, approval by someone who is
  not its author, and a merge into a new main version.
- **Access is already per person.** Markings and clearances on types, properties and connections hide what a person is
  not cleared for. Permissions decide who may read, propose, approve and act.
- **Personal layers exist, but they do not change the vocabulary or adapt anything:**
  - working branches, which are drafts of the organisation's model;
  - saved object sets, private or shared;
  - Lenses, a private layer of working sets and decisions on findings;
  - Ask threads, saved answers, the dashboard and checks.

## Decided (4 December 2026)

**What a person may add to their own model:**
- their own names for types, properties and links ("vendors" for suppliers);
- their own calculated properties and metrics ("days late");
- saved sets used as types ("my key suppliers");
- their own data: types from files or systems they connect themselves.

**What their own model is:**
- It is built on the organisation's model, and Ask, Explore and Home use it for that person.
- It can be shared with others, or proposed into the organisation's model through the usual proposal.
- It never widens access. A calculated property carries the markings of what it is calculated from, and a person's own
  data is held under the organisation's residency, markings and plan limits.

**Silo learns from how each person works:**
- what it watches: which types, properties, questions and pages they use;
- what it adapts: what comes first on Home, the order of Explore's list, Ask's suggestions, the default columns, and
  which findings rank first;
- it is on by default, every adaptation says why, and each person can reset it or switch it off;
- only counts and references are kept, never values;
- it changes what comes first, never what anyone may see.

**Administrators can read anyone's own model and how they use Silo.**
- Each person is told so in Silo.
- Every time an administrator reads it, the audit log records it.
- The company's privacy notice to staff needs to say so. This is employee monitoring under UK GDPR, and needs a
  stated purpose and a legitimate interests assessment. That is for the company and its counsel, not the product.

## Next

The design (storage, how a person's layer is compiled into their vocabulary, how Lenses and saved sets fold into it so
nobody has to learn what a Lens is, and the personal data sources' governance) is written here before it is built.
