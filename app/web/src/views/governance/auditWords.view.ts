// The audit log in the words its readers use (ENG-564). An event is recorded under a code ("query_executed"), and what it
// was on under a kind ("compiled_plan"): each said here as a person would say it, and anything not listed is the code
// spaced out, with the machinery's words (ontology, mutation, compile, conformance, service principal) put plainly.

import { humanise } from '../../utils/format.util.ts';

const EVENTS: Readonly<Record<string, string>> = {
  query_executed: 'Data read for a question',
  query_refused_source_unavailable: 'Question refused: a system did not answer',
  query_refused_bounds: 'Question refused: it would read too much',
  pushdown_local_filter_applied: 'Narrowed in Silo, as the system could not',
  compile_requested: 'Question asked',
  compile_refused: 'Question refused',
  compile_corrected: 'Question corrected',
  compile_escalated: 'Question passed to the stronger model',
  compile_clarification_returned: 'Question needed clarifying',
  plan_validated: 'Question checked before it ran',
  archetype_selected: 'Answer\'s form chosen',
  lineage_recorded: 'Where an answer came from, recorded',
  model_call_made: 'Silo\'s AI used',
  model_call_refused: 'Silo\'s AI not used: refused',
  ask_question_compiled: 'Ask question understood',
  ask_web_context_added: 'Web results added to an answer',
  ask_artifact_made: 'Ask made a table, chart or document',
  object_view_opened: 'Object opened',
  audit_chain_head_published: 'Audit log sealed for the day',
  proposal_created: 'Change to the model proposed',
  proposal_decision_confirmed: 'Draft confirmed',
  proposal_decision_corrected: 'Draft corrected',
  ontology_impact_computed: 'Reach of a model change worked out',
  ontology_proposal_approved: 'Model change approved',
  ontology_proposal_merged: 'Model change merged',
  ontology_change_committed: 'Model changed',
  ontology_branch_rebased: 'Model branch brought up to date',
  commit_recorded: 'Model change recorded',
  derivation_started: 'Drafting types from a system started',
  derivation_completed: 'Drafting types from a system finished',
  field_profiled: 'A field looked at (counts only)',
  conformance_run_started: 'Connector checks started',
  conformance_run_completed: 'Connector checks finished',
  conformance_test_failed: 'A connector check failed',
  connector_manifest_versioned: 'Connector version saved',
  connection_probing: 'Connection being tested',
  probe_started: 'Connection test started',
  probe_completed: 'Connection test finished',
  probe_failed: 'Connection test failed',
  credential_sealed: 'Secret stored, sealed',
  heal_proposed: 'Connector fix proposed',
  heal_halted: 'Connector fix stopped',
  text_tables_found: 'Tables found in a system\'s text',
  mutation_proposed: 'Change proposed',
  mutation_resolved: 'Change settled',
  mutation_executed: 'Change made',
  mutation_verified: 'Change read back and checked',
  blast_radius_computed: 'Reach of a change worked out',
  preview_generated: 'Change previewed',
  action_intent_bound: 'Change checked against what was approved',
  self_approval_used: 'A change approved by the person who proposed it',
  staged_action_promoted: 'Tried change turned into a proposal',
  scenario_action_promoted: 'Tried change turned into a proposal',
  graph_edge_proposed: 'Dependency proposed',
  graph_edge_confirmed: 'Dependency confirmed',
  explorer_search_run: 'Search run',
  estate_map_opened: 'Estate map opened',
};

const RESOURCES: Readonly<Record<string, string>> = {
  compiled_plan: 'A question',
  model_call: 'An AI request',
  result: 'An answer',
  ontology_proposal: 'A model change',
  ontology_branch: 'A model branch',
  ontology_version: 'A model version',
  conformance_run: 'Connector checks',
  manifest: 'A connector version',
  mutation: 'A change',
  approval_chain: 'An approval',
  dependency_edge: 'A dependency',
  staged_action: 'A tried change',
  heal_proposal: 'A connector fix',
  scenario_branch: 'A simulation branch',
  connector_batch: 'Connectors added together',
  detector_run: 'A run of checks for findings',
  ask_thread: 'An Ask thread',
};

/** The machinery's words, put plainly, in whatever is not listed above. */
const plainly = (text: string): string => text
  .replace(/\bontology\b/gi, 'model').replace(/\bmutations?\b/gi, 'change').replace(/\bcompile[ds]?\b/gi, 'question')
  .replace(/\bconformance\b/gi, 'connector check').replace(/\bservice principals?\b/gi, 'automation').replace(/\bmanifest\b/gi, 'connector version');

/** What happened, as a person says it. */
export function eventWords(code: string): string {
  const said = EVENTS[code] ?? plainly(humanise(code));
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** The kind of thing an event was on, as a person says it. */
export function resourceWords(kind: string): string {
  const said = RESOURCES[kind] ?? plainly(humanise(kind));
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** Who did it, where no person did: Silo's own services are Silo, never their internal names. */
export function actorWords(e: { operatorId: string | null; servicePrincipalId: string | null; systemService: string | null }): string {
  return e.operatorId !== null ? 'Silo staff' : e.servicePrincipalId !== null ? 'An automation' : 'Silo';
}
