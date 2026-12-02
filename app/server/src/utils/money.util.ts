// D401: money. An integer or decimal property is an amount of money where its typeParams say in which currency: one for
// every value (currency, an ISO 4217 code) or each object's own, held in a text property of the same type
// (currencyProperty, its API name). Amounts in different currencies are never added together: a total over several says
// which currencies it found instead.

const CODE = /^[A-Z]{3}$/;
/** Symbols people and receipts write, as their codes. */
const SYMBOLS: Readonly<Record<string, string>> = { '£': 'GBP', $: 'USD', '€': 'EUR', '¥': 'JPY', '₹': 'INR', 'US$': 'USD', 'A$': 'AUD', 'C$': 'CAD' };

export interface Money {
  /** One currency for every value. */
  code?: string;
  /** The API name of the text property holding each object's currency. */
  property?: string;
}

/** The money a property's typeParams declare, or undefined where it is not money. */
export function moneyOf(typeParams: Record<string, unknown> | undefined): Money | undefined {
  if (typeParams === undefined) return undefined;
  const code = typeof typeParams['currency'] === 'string' && CODE.test(typeParams['currency']) ? typeParams['currency'] : undefined;
  const property = typeof typeParams['currencyProperty'] === 'string' && typeParams['currencyProperty'] !== '' ? typeParams['currencyProperty'] : undefined;
  if (code === undefined && property === undefined) return undefined;
  return { ...(code === undefined ? {} : { code }), ...(property === undefined ? {} : { property }) };
}

/** A currency as written (gbp, £, GBP) as its code; null where it names none. */
export function currencyCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (SYMBOLS[v] !== undefined) return SYMBOLS[v]!;
  const upper = v.toUpperCase();
  return CODE.test(upper) ? upper : null;
}

/** Whether typeParams name a currency the way moneyOf reads it (for checking a type as it is saved). */
export function moneyIssue(typeParams: Record<string, unknown>): string | undefined {
  if (typeParams['currency'] !== undefined && !(typeof typeParams['currency'] === 'string' && CODE.test(typeParams['currency']))) {
    return 'its currency is a three-letter code, such as GBP';
  }
  if (typeParams['currencyProperty'] !== undefined && typeof typeParams['currencyProperty'] !== 'string') return 'its currency property is named by its API name';
  return undefined;
}
