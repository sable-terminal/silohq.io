// What the scan found (D414), in words: each finding as one sentence from its figures, about what it names (a supplier,
// a part) as the reader may see it. Figures are Silo's (computed by the scan's detectors), never a model's; an amount
// at stake is said in its currency where every record it rests on names the same one.

import type { Output } from '../../api/client.api.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';

export type ScanFinding = Output<'listScanFindings'>['findings'][number];

/** Who or what a finding is about, as the reader may see it. */
export function scanSubject(f: ScanFinding): string {
  if (f.about !== null) return f.about.title ?? `one ${f.about.typeName.toLowerCase()}`;
  return f.groupedBy !== null ? `one ${f.groupedBy.toLowerCase()}` : 'one group';
}

const n = (v: number | null | undefined, digits?: number) => formatNumber(v ?? 0, digits);

/** The finding as one sentence. */
export function scanSentence(f: ScanFinding): string {
  const who = scanSubject(f);
  const x = f.figures;
  const records = f.objectTypePlural.toLowerCase();
  switch (f.detector) {
    case 'late_against_plan':
      return `${who}: ${records} ${n(x['lately'], 1)} days late on average lately${x['earlier'] !== null && x['earlier'] !== undefined ? `, against ${n(x['earlier'], 1)} before` : ''}`
        + `${x['everyone'] !== undefined ? ` and ${n(x['everyone'], 1)} for everyone` : ''}.`;
    case 'price_creep':
      return `${who}: price up ${n(f.value, 1)}%, from ${n(x['was'], 2)} to ${n(x['now'], 2)} per unit.`;
    case 'failure_rate':
      return `${who}: ${n(x['failed'])} of ${n(x['records'])} ${records} failed (${n(f.value, 1)}%, against ${n(x['everyone'], 1)}% for everyone).`;
    case 'overdue_open':
      return `${who}: ${plural(x['overdue'] ?? f.records, records.replace(/s$/, ''), records)} past their planned date, the oldest by ${n(x['mostDaysOverdue'])} days.`;
    case 'problem_reach': {
      const reached = f.reached.map((r) => `${n(r.count)} ${r.count === 1 ? r.name.replace(/s$/, '') : r.name}`.toLowerCase());
      const parties = f.parties.map((p) => `${n(p.count)} ${p.count === 1 ? p.name.toLowerCase() : `${p.name.toLowerCase().replace(/s$/, '')}s`}`);
      const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
      return `${who}, open and critical: its lot reached ${list(reached)}${parties.length > 0 ? `, for ${list(parties)}` : ''}.`;
    }
    default:
      return `${f.detectorName}: ${who}.`;
  }
}

/** An amount in its currency where the finding names one (GBP 12,120.00 as £12,120.00), else the figure alone. */
function amount(v: number, currency: string | null): string {
  if (currency === null) return formatNumber(v, 2);
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 0 }).format(v);
  } catch {
    return `${currency} ${formatNumber(v, 2)}`;
  }
}

/** What is at stake, where the finding says. */
export function scanStake(f: ScanFinding): string | undefined {
  const v = f.figures['atStake'];
  if (v === null || v === undefined || v <= 0) return undefined;
  return f.detector === 'price_creep' ? `cost ${amount(v, f.currency)} more` : `${amount(v, f.currency)} at stake`;
}

/** A question to ask Silo about a finding, in the asker's words: its evidence, to look at and discuss. */
export function scanQuestion(f: ScanFinding): string {
  const who = scanSubject(f);
  const records = f.objectTypePlural.toLowerCase();
  switch (f.detector) {
    case 'late_against_plan': return `Show ${who}'s ${records} received in the last six months, with when each was promised and received.`;
    case 'price_creep': return `What unit price did we pay on each of ${who}'s ${records}, oldest first?`;
    case 'failure_rate': return `Show the ${records} for ${who} that failed, newest first.`;
    case 'overdue_open': return `Which ${records} for ${who} are still open past their planned date?`;
    case 'problem_reach': return `What used the lot named in ${who}, and which customers had them?`;
    default: return `Explain this finding about ${who}.`;
  }
}

