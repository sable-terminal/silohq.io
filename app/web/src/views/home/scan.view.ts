// What the scan found (D414), in words: each finding as one sentence from its figures, about what it names (a supplier,
// a part) as the reader may see it. Figures are Silo's (computed by the scan's detectors), never a model's; an amount
// at stake is said as the records' own amount, without a currency the finding does not carry.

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
    default:
      return `${f.detectorName}: ${who}.`;
  }
}

/** What is at stake, where the finding says. */
export function scanStake(f: ScanFinding): string | undefined {
  const v = f.figures['atStake'];
  if (v === null || v === undefined || v <= 0) return undefined;
  return f.detector === 'price_creep' ? `cost ${formatNumber(v, 2)} more` : `${formatNumber(v, 2)} at stake`;
}
