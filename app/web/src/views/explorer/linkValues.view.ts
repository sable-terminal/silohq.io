// D424: a link's own values in words, beside the object it reaches: "Share 70" for a supplier's share of a region,
// "Amount 120.5" for what an invoice billed. Once for each record joining the two; several are said one after another.
// Pure.

import { formatDate, formatNumber } from '../../utils/format.util.ts';

export interface LinkProperty { apiName: string; displayName: string; dataType: string }

/** One value as people read it: numbers grouped (money to at most two places), dates as dates, yes or no. */
export function linkValueText(value: unknown, dataType: string): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (typeof value === 'number') return dataType === 'money' ? formatNumber(value, 2) : formatNumber(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if ((dataType === 'date' || dataType === 'timestamp') && typeof value === 'string') return formatDate(value);
  return String(value);
}

/** Every record's values: "Share 70", or "Share 70; Share 30" where two records join the same two. */
export function linkValueWords(properties: readonly LinkProperty[], values: readonly Record<string, unknown>[]): string {
  return values.map((v) => properties.map((p) => `${p.displayName} ${linkValueText(v[p.apiName], p.dataType)}`).join(', ')).join('; ');
}
