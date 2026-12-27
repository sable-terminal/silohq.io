// The query path's audit events (spec 26.14, 27.12; catalogue chapter 77), raised by
// compile, the planner and the executor as the audit service's audit_event. Query events
// are the high-volume class (spec 63.4). References, counts, bound names and closed-set
// reasons only: never a question, a value or a parameter.

export const QUERY_EVENTS = [
  // Compile (spec 26.14). tokens_charged is metering's own record.
  'compile_requested', 'compile_refused', 'compile_clarification_returned', 'compile_reply_returned', 'compile_edit_returned', 'compile_corrected', 'compile_value_unmatched', 'compile_values_shown', 'compile_routed', 'compile_escalated', 'compile_link_rerouted', 'compile_pipeline_run_returned', 'compile_computation_returned', 'plan_validated', 'plan_bounds_refused',
  // The engine (spec 27.12). query_executed is listed with the platform events.
  'query_refused_bounds', 'query_refused_source_unavailable', 'pushdown_local_filter_applied', 'aggregate_partial_pushdown_used',
  // 27.12 (D207): a fresh answer's lineage, its columns and the systems, objects and engines they came from.
  'lineage_recorded',
  // 62.4, 62.8 (D207): a stored plan's prompt vocabulary carries markings, which its views and answers inherit.
  'prompt_vocabulary_marked',
  // The object view (spec 34): the object, the reader and how many properties were withheld, never a value.
  'object_view_opened',
  // D311: a time series read: the object, the property, the read's kind and who reduced it, never a point.
  'series_read',
  // Spec 57.11: a type the reader's markings left out of a question's vocabulary, by reference and the count of
  // markings lacking, never the question. One per type per compile: the evidence the compiler rule is enforced.
  'type_dropped_from_plan',
] as const;
export type QueryEventName = (typeof QUERY_EVENTS)[number] | 'query_executed';

/**
 * Compile's standard-class events (spec 26.14): calendar_changed is read first, since it changes every saved period's meaning.
 * Each person's own model (4 Dec 2026): a name set or removed (its kind, never its words), and an administrator's read of it.
 */
export const COMPILE_EVENTS = [
  'calendar_changed', 'personal_name_set', 'personal_name_removed', 'personal_model_read',
  // Each person's own model, stage 2: their calculations and metrics (the kind or measure, never the words or numbers).
  'personal_calculation_set', 'personal_calculation_removed', 'personal_metric_set', 'personal_metric_removed',
  // Stage 3: a saved set put in their model, or taken out (the set by reference).
  'personal_set_added', 'personal_set_removed',
  // Stage 4: learning from use switched on or off, or reset (their counts deleted).
  'personal_learning_switched', 'personal_learning_reset',
  // Stage 6: a calculation or metric shared, unshared or copied; a metric proposed, and given way to the organisation's.
  'personal_element_shared', 'personal_element_unshared', 'personal_element_copied', 'personal_metric_proposed', 'personal_metric_adopted',
  // A calculation, a name or a set proposed to the organisation, and given way to the organisation's once merged.
  'personal_calculation_proposed', 'personal_name_proposed', 'personal_set_proposed',
  'personal_calculation_adopted', 'personal_name_adopted', 'personal_set_adopted',
] as const;
export type CompileEventName = (typeof COMPILE_EVENTS)[number];
