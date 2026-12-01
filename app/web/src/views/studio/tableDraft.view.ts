// D385: what Ask's draft said of a pipeline it made from a question (what Silo added, what it left out, the column each
// row is one of), for the pipeline page to show: kept for this browser tab only, a convenience never relied on.

/** D385: what Ask's draft said, for the pipeline it made from a question: kept for this browser tab only. */
export interface TableDraftNotes { identifier: string | null; added: { column: string; why: string }[]; notCarried: string[] }
const notesKey = (pipelineId: string) => `silo.tableDraft.${pipelineId}`;
export function keepDraftNotes(pipelineId: string, notes: TableDraftNotes): void {
  try { sessionStorage.setItem(notesKey(pipelineId), JSON.stringify(notes)); } catch { /* the notes are a convenience */ }
}
export function draftNotes(pipelineId: string): TableDraftNotes | undefined {
  try {
    const raw = sessionStorage.getItem(notesKey(pipelineId));
    return raw === null ? undefined : JSON.parse(raw) as TableDraftNotes;
  } catch { return undefined; }
}

