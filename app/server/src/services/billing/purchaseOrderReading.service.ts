// Reading a purchase order's fields from its text (ENG-746): the PO number, the amount and currency, the buyer, their
// accounts email, the billing address and the period it covers. The text comes from the document's own text layer, or
// OCR for a scan (utils/documentText.util.ts), inside the cell: no model reads it. Purchase orders are laid out every
// way, so this reads what the usual labels say and leaves a field empty where it cannot tell; staff confirm or correct
// every field beside the text before an invoice is raised from it.

export interface PurchaseOrderFields {
  poNumber: string | null;
  /** Pounds (or the currency's major unit), as written, to two places. */
  amount: string | null;
  currency: string | null;
  buyer: string | null;
  accountsEmail: string | null;
  billingAddress: string | null;
  /** The period it covers, as dates. */
  periodStart: string | null;
  periodEnd: string | null;
}

export const EMPTY_FIELDS: PurchaseOrderFields = {
  poNumber: null, amount: null, currency: null, buyer: null, accountsEmail: null, billingAddress: null, periodStart: null, periodEnd: null,
};

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONEY = /(?:(£|€|\$|GBP|EUR|USD)\s?)?(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2})(?:\s?(GBP|EUR|USD))?/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** The same patterns, for a yes or no: a global pattern's test() carries its position from one call to the next. */
const HAS_MONEY = new RegExp(MONEY.source);
const HAS_EMAIL = new RegExp(EMAIL.source);
const DATE = new RegExp([
  String.raw`\b(\d{4})-(\d{2})-(\d{2})\b`,
  String.raw`\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b`,
  String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTHS.join('|')}|${MONTHS.map((m) => m.slice(0, 3)).join('|')})\.?,?\s+(\d{4})\b`,
].join('|'), 'gi');

const CURRENCY: Record<string, string> = { '£': 'GBP', GBP: 'GBP', '€': 'EUR', EUR: 'EUR', $: 'USD', USD: 'USD' };

function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Every date in the text, in order, as ISO dates (day first where it is written with slashes, as in the UK). */
export function datesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DATE)) {
    let date: string | null = null;
    if (m[1] !== undefined) date = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    else if (m[4] !== undefined) date = isoDate(Number(m[6]), Number(m[5]), Number(m[4]));
    else if (m[7] !== undefined) {
      const month = MONTHS.findIndex((name) => name.startsWith(m[8]!.toLowerCase().slice(0, 3))) + 1;
      date = isoDate(Number(m[9]), month, Number(m[7]));
    }
    if (date !== null) out.push(date);
  }
  return out;
}

const amountOf = (digits: string): string => Number(digits.replaceAll(',', '')).toFixed(2);

/** The text after a label on its line, or on the next line where the label stands alone. */
function after(lines: readonly string[], label: RegExp): { value: string; index: number } | undefined {
  for (let i = 0; i < lines.length; i++) {
    const m = label.exec(lines[i]!);
    if (m === null) continue;
    const rest = lines[i]!.slice(m.index + m[0].length).replace(/^[\s:#.-]+/, '').trim();
    if (rest !== '') return { value: rest, index: i };
    const next = lines.slice(i + 1).find((l) => l.trim() !== '');
    if (next !== undefined) return { value: next.trim(), index: i + 1 };
  }
  return undefined;
}

export function readPurchaseOrderFields(text: string): PurchaseOrderFields {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim());
  const fields: PurchaseOrderFields = { ...EMPTY_FIELDS };

  // The PO number: after "Purchase order number", "PO No.", "Order number", "PO #" and the like; with a digit in it.
  const number = after(lines, /\b(?:purchase\s*order|p\.?\s?o\.?|order)\s*(?:number|no\.?|num|#|ref(?:erence)?)\b|\bp\.?o\.?\s*#/i);
  const token = number?.value.match(/[A-Za-z0-9][A-Za-z0-9\-/]{1,40}/g)?.find((t) => /\d/.test(t));
  if (token !== undefined) fields.poNumber = token;

  // The currency: the one its amounts are written in most.
  const tally = new Map<string, number>();
  for (const m of text.matchAll(MONEY)) {
    const code = CURRENCY[m[1] ?? m[3] ?? ''];
    if (code !== undefined) tally.set(code, (tally.get(code) ?? 0) + 1);
  }
  if (tally.size === 0 && /\bpounds?\s+sterling\b|\bsterling\b/i.test(text)) tally.set('GBP', 1);
  fields.currency = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  // The amount: the total's line ("Total", "Order total", "Grand total", "Total amount"), the last money on it; else the
  // largest amount anywhere.
  const totalLine = [...lines].reverse().find((l) => /\b(?:grand\s+total|order\s+total|total\s+(?:amount|value|due|payable|inc|incl)|total)\b/i.test(l) && HAS_MONEY.test(l));
  if (totalLine !== undefined) {
    const amounts = [...totalLine.matchAll(MONEY)];
    if (amounts.length > 0) fields.amount = amountOf(amounts.at(-1)![2]!);
  } else {
    const all = [...text.matchAll(MONEY)].map((m) => Number(m[2]!.replaceAll(',', '')));
    if (all.length > 0) fields.amount = Math.max(...all).toFixed(2);
  }

  // The accounts email: one on a line about invoices or accounts first, else the first in the text.
  const emails = lines.flatMap((l, i) => [...l.matchAll(EMAIL)].map((m) => ({ email: m[0], i, line: l })));
  const accounts = emails.find((e) => /invoice|accounts?|payable|finance|billing/i.test(`${lines[e.i - 1] ?? ''} ${e.line}`));
  fields.accountsEmail = (accounts ?? emails[0])?.email.toLowerCase() ?? null;

  // The buyer: after "Buyer", "Customer", "Bill to", "Invoice to", "Purchaser" or "Company".
  const buyer = after(lines, /\b(?:buyer|purchaser|customer|bill\s+to|invoice\s+to|company(?:\s+name)?)\b/i);
  if (buyer !== undefined && !HAS_EMAIL.test(buyer.value)) fields.buyer = buyer.value.slice(0, 200);

  // The billing address: the lines after "Invoice address", "Billing address" or "Bill to", to the next blank line.
  const addressAt = lines.findIndex((l) => /\b(?:invoice|billing|bill\s+to|accounts\s+payable)\s*address\b|\bbill\s+to\b|\binvoice\s+to\b/i.test(l));
  if (addressAt !== -1) {
    const block: string[] = [];
    const first = lines[addressAt]!.replace(/^.*?(?:address|bill\s+to|invoice\s+to)\s*[:-]?\s*/i, '').trim();
    if (first !== '') block.push(first);
    for (const l of lines.slice(addressAt + 1)) {
      if (l === '' || block.length >= 6) break;
      block.push(l);
    }
    const address = block.filter((l) => !HAS_EMAIL.test(l)).join(', ');
    if (address !== '') fields.billingAddress = address.slice(0, 500);
    // With no buyer named, the invoice address's first line, which is whom it is addressed to.
    if (fields.buyer === null && block[0] !== undefined && !HAS_EMAIL.test(block[0]) && !/\d/.test(block[0])) fields.buyer = block[0].slice(0, 200);
  }

  // The period: two dates on a line about the period, service or term; else "from ... to ...".
  const periodLine = lines.find((l) => /\b(?:period|service|term|subscription|licen[cs]e|covering|from)\b/i.test(l) && datesIn(l).length >= 2);
  const dates = periodLine === undefined ? [] : datesIn(periodLine);
  if (dates.length >= 2) {
    const [a, b] = [dates[0]!, dates[1]!].sort();
    fields.periodStart = a!;
    fields.periodEnd = b!;
  }
  return fields;
}

/** Whole months a period covers, both days counting, as billing reckons a term. */
export function periodMonths(start: string, end: string): number {
  const a = new Date(`${start}T00:00:00Z`);
  const b = new Date(`${end}T00:00:00Z`);
  b.setUTCDate(b.getUTCDate() + 1);
  return Math.max(1, (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + (b.getUTCDate() > a.getUTCDate() ? 1 : 0));
}
