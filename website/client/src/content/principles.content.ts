// The platform's seven controls, as the home page and every industry page state them (the founders' copy, 8 Dec 2026).
// Each is built (docs/siloWebsite.doc.md); an industry page adds its own considerations beside them, never in place.

export const SECURITY_POINTS = [
  ['Permission-aware intelligence', 'Intelligence operates within the access permissions of the individual.'],
  ['Source evidence and lineage', 'Trace information back to its originating system and when it was retrieved.'],
  ['Policy-controlled execution', 'Actions operate within defined organisational rules and controls.'],
  ['Human approval workflows', 'Decisions requiring approval remain with the people you authorise.'],
  ['Read-in-place architecture', 'Your data stays in your existing systems unless you choose to retain a copy.'],
  ['Action verification', 'Supported write operations are validated, with verification and reversal where available.'],
  ['Accountability and auditability', 'A tamper-evident record of who initiated, approved and executed each action.'],
] as const;
