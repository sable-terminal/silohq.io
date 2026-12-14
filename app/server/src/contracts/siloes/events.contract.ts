// The audit events of Siloes (spec 66.12, 67.9, 68.11, 70.8): enabling and creating a Silo,
// its concepts and fields, retention, purge, Capture's queue and Import's files. The Object
// Index's (69.10) and the Warehouse's (69.22) are listed with their contracts.

export const SILO_EVENTS = [
  // 66
  'silo_enabled', 'silo_disabled', 'silo_created', 'silo_concept_added', 'silo_concept_removed', 'silo_fields_changed',
  // 67, 70
  'retention_changed', 'retention_swept', 'transition_captured_batch', 'purge_requested', 'purge_approved', 'purge_rejected',
  'purge_completed', 'purge_failed', 'capture_queue_drained',
  // 68
  'silo_source_created', 'silo_definition_published', 'file_received', 'file_processed', 'file_failed', 'extraction_flagged',
  // D385: a newer file in a source that keeps only its newest replaced this one's rows.
  'file_superseded', 'file_read_with',
  'extraction_confirmed', 'silo_import_purged', 'extraction_carveout_acknowledged',
  // D311: points appended to a series Silo (counts only, never a name or a value), and its files purged.
  'series_points_appended', 'silo_series_purged',
  // Their own model: a person's own Silo given to the organisation (its owner's marking declassified), no longer theirs alone.
  'silo_released',
  // D326: a super admin accepted that whoever runs the organisation's own store can read what a Silo keeps there.
  'silo_store_acknowledged',
] as const;
export type SiloEventName = (typeof SILO_EVENTS)[number];
