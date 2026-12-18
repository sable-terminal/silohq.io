// C.H.A.O.S stage 10 (D442; CH-80 to 87): how a pipeline's updates from proven links are said, in plain words. Pure.
//
// When Silo proves a link between two kinds of record, it looks for pipelines joining them on fields it has not
// proven (or found do not link), and offers the join on the proven key instead. Two checks are kept with each offer:
// the link holds, and the pipeline still gives the right result with it. Within limits the owner set, Silo makes the
// change itself; otherwise the owner decides.

import type { Output } from '../../api/client.api.ts';
import type { Tone } from '../../components/badge.component.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';

export type PipelineUpdate = Output<'listPipelineUpdates'>['updates'][number];
export type UpdateLimits = Output<'listPipelineUpdates'>['limits'];

export const UPDATE_STATUS: Record<PipelineUpdate['status'], { label: string; tone: Tone }> = {
  checking: { label: 'To check', tone: 'info' },
  waiting: { label: 'Waiting for you', tone: 'warn' },
  released: { label: 'Made by Silo', tone: 'ok' },
  approved: { label: 'Approved', tone: 'ok' },
  declined: { label: 'Declined', tone: 'neutral' },
  blocked: { label: 'Stopped by its checks', tone: 'danger' },
  superseded: { label: 'No longer applies', tone: 'neutral' },
};

/** Why Silo offers it. */
export function reasonWords(u: Pick<PipelineUpdate, 'reason'>): string {
  return u.reason === 'improve'
    ? 'It joins on fields Silo has not proven. A link Silo proved joins the same records by their key.'
    : 'It joins on fields Silo found do not link these records. A link Silo proved joins them correctly.';
}

const pairs = (on: readonly (readonly [string, string])[]) => on.map(([l, r]) => `${l} = ${r}`).join(' and ');

/** The join, before and after. */
export function changeWords(u: Pick<PipelineUpdate, 'change' | 'step'>): string {
  return `Step ${u.step + 1} joins on ${pairs(u.change.from)}; it would join on ${pairs(u.change.to)}`;
}

/** The link it follows, where the reader may see it. */
export function linkWords(u: Pick<PipelineUpdate, 'link'>): string {
  const { holder, target } = u.link;
  return holder === null || target === null ? 'a link Silo proved' : `${holder.object}.${holder.field} to ${target.object}.${target.field}`;
}

/** What the two checks found, line by line: counts and totals, never a row. */
export function checkLines(c: NonNullable<PipelineUpdate['checks']>): string[] {
  const lines = [c.link.holds ? 'The link holds: tested against the records' : 'The link does not hold now'];
  if (!c.pipeline.ran) {
    if (c.pipeline.failure !== null) lines.push(`The changed pipeline does not run: ${c.pipeline.failure}`);
    return lines;
  }
  lines.push(`Rows it gives: ${formatNumber(c.pipeline.rows.before)} now, ${formatNumber(c.pipeline.rows.after)} after`);
  for (const t of c.pipeline.totals) lines.push(`Total of ${t.column}: ${formatNumber(t.before)} now, ${formatNumber(t.after)} after`);
  lines.push(`The changed join: ${plural(c.pipeline.join.into, 'row')} in, ${formatNumber(c.pipeline.join.out)} out`);
  if (c.pipeline.multiplied) lines.push('It would count records more than once');
  if (!c.pipeline.sameColumns) lines.push('Its columns would change');
  if (c.pipeline.readsMore.length > 0) lines.push(`It would also read ${c.pipeline.readsMore.join(', ')}`);
  if (!c.pipeline.complete) lines.push('An input was not read whole');
  lines.push(c.checkedAs === 'owner' ? 'Checked as you' : 'Checked by its schedule, as you would');
  return lines;
}

/** The owner's standing decision, said. */
export function limitsWords(l: UpdateLimits): string {
  return l === null
    ? 'Off: every update waits for you'
    : `On: Silo makes an update itself when its rows move no more than ${formatNumber(l.rowsPercent)}% and each total no more than ${formatNumber(l.totalsPercent)}%`;
}

/** The next step on an update, marked: check it, decide it, or nothing to do. */
export function nextStep(u: Pick<PipelineUpdate, 'status'>): 'check' | 'decide' | null {
  return u.status === 'checking' ? 'check' : u.status === 'waiting' ? 'decide' : null;
}
