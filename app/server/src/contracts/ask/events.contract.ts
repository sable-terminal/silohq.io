// Ask's audit events (spec 36.13). They travel as the audit service's audit_event, whose
// catalogue lists these names. ask_question_compiled carries the manifest reference and the
// tokens charged, never the question or a result value.

export const ASK_EVENTS = [
  'ask_question_compiled', 'ask_replied', 'ask_refused', 'ask_clarification_offered', 'ask_clarification_chosen', 'ask_rephrase_uncharged',
  'ask_action_proposed', 'ask_cron_proposed', 'ask_pipeline_run_proposed', 'ask_computed', 'ask_computation_failed', 'ask_recomputed', 'ask_scenario_started', 'ask_web_context_added', 'ask_web_policy_changed',
  'ask_thread_archived',
  // D313: the asker's own documents cited beside a turn (counts only, never a name or a passage).
  'ask_document_context_added',
  // D396: answers kept as checks, and their runs (counts only, never a question).
  'ask_check_kept', 'ask_check_removed', 'ask_checks_run',
  // D418: what Ask made, beside the conversation: made, edited (what changed, by name), a version shown, kept as a report.
  'ask_artifact_made', 'ask_artifact_edited', 'ask_artifact_shown', 'ask_artifact_kept',
  // D422: a replay of what Ask made kept in Files as a video (references and counts only).
  'ask_artifact_replay_kept',
  // ENG-861: a picture of an answer's chart kept in Files, SVG or PNG (references and counts only).
  'ask_artifact_picture_kept',
  // WS5: a thread shared with a named colleague, and the share revoked (references only).
  'ask_thread_shared', 'ask_thread_share_revoked',
] as const;
export type AskEventName = (typeof ASK_EVENTS)[number];
