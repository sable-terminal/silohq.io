// ENG-609: decisions on findings, in words. A dismissal holds until the finding gets worse (what is at stake grows by more
// than a quarter); a finding put off comes back when the person who put it off said: on a date, sooner if it gets worse,
// or either. One that came back says why. Pure, so Findings, Home and the tests say the same.

import type { Output } from '../../api/client.api.ts';
import { formatDate, formatNumber } from '../../utils/format.util.ts';
import { amount } from './scan.view.ts';

export type Returned = Output<'listScanFindings'>['findings'][number]['returned'][number];

/** How a finding put off comes back: "until 14 Jan 2027, or sooner if it gets worse". */
export function putOffWords(d: { deferUntil: string | null; orWorse: boolean }): string {
  if (d.deferUntil !== null) return `until ${formatDate(d.deferUntil)}${d.orWorse ? ', or sooner if it gets worse' : ''}`;
  return d.orWorse ? 'until it gets worse' : 'until it is undone';
}

/** What a decision means from now on, beside its badge. */
export function holdsWords(disposition: 'confirmed' | 'dismissed' | 'deferred', d: { deferUntil: string | null; orWorse: boolean } | null): string | undefined {
  if (disposition === 'dismissed') return 'back only if it gets worse';
  if (disposition === 'deferred' && d !== null) return `put off ${putOffWords(d)}`;
  return undefined;
}

/** A list's word for why a finding is back. */
export function backShort(returned: readonly Returned[]): string | undefined {
  if (returned.length === 0) return undefined;
  return returned.some((r) => r.why === 'worse') ? 'Back: it got worse' : 'Back: its date came';
}

/**
 * Why it is back, in full: who decided what and when, and how much it grew. Where the finding measures what is at stake
 * (an amount its records hold), that amount, as money where it is money; otherwise Silo's own measure of its size (how
 * late, on how many records), said as such.
 */
export function backSentence(r: Returned, nameOf: (membershipId: string) => string, stake: { atStake: boolean; currency: string | null }): string {
  const who = r.forYou ? 'You' : `${nameOf(r.decidedBy)}, for the organisation,`;
  const grew = r.scoreThen === null ? 'it has grown'
    : stake.atStake ? `what is at stake has grown from ${amount(r.scoreThen, stake.currency)} to ${amount(r.scoreNow, stake.currency)}`
      : `it has grown from ${formatNumber(r.scoreThen, 3)} to ${formatNumber(r.scoreNow, 3)}, by Silo's measure of its size`;
  if (r.why === 'due') return `${who} put it off until ${formatDate(r.deferUntil)}, and that day has come.`;
  if (r.disposition === 'dismissed') return `${who} dismissed it on ${formatDate(r.decidedAt)}. Since then ${grew}: more than a quarter, so it is back.`;
  const until = r.deferUntil === null ? 'until it got worse' : `until ${formatDate(r.deferUntil)}, or sooner if it got worse`;
  return `${who} put it off on ${formatDate(r.decidedAt)} ${until}. Since then ${grew}: more than a quarter, so it is back.`;
}

/** The choices for when a finding put off comes back. */
export const COME_BACK = [
  { value: 'week', label: 'In a week' },
  { value: 'month', label: 'In 30 days' },
  { value: 'quarter', label: 'In 90 days' },
  { value: 'date', label: 'On a date' },
  { value: 'worse', label: 'Only if it gets worse' },
] as const;
export type ComeBack = typeof COME_BACK[number]['value'];

/** The moment a choice means, from now: a day's start in the person's own time for a date they chose. */
export function comeBackAt(choice: ComeBack, date: string, now: number = Date.now()): string | undefined {
  const days = { week: 7, month: 30, quarter: 90 } as const;
  if (choice === 'worse') return undefined;
  if (choice === 'date') {
    const at = new Date(`${date}T00:00:00`);
    return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
  }
  return new Date(now + days[choice] * 86_400_000).toISOString();
}
