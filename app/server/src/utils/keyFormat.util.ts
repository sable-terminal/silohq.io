// Key transforms (C.H.A.O.S, CH-78, ENG-641): the same key written differently in two systems ("PN-00204" in one, "204"
// in another, "acme-7" and "ACME-7", a code with or without its check digit), learned once per pattern from the values
// and applied to every record. Each side's format is learned, so a key converts both ways, deterministically: from the
// record holding it to the form the other system identifies records by, and back, to read the holders of a key.
//
// A numbered key is a prefix, digits and a suffix: the prefix and suffix compared without case and written as the
// side writes them; the digits a number, zero-padded to the side's width or written without leading zeros; a check
// digit after them by GS1's mod 10 (barcodes, GTINs) or Luhn's where every value of the side carries one. A key with
// no digits differs only in case. Nothing is guessed: a value that does not fit its side's format converts to nothing.
//
// Pure: no I/O. The values passed in live only in the caller's memory.

export type CheckScheme = 'gs1' | 'luhn';

/** How one side writes a numbered key. */
export interface NumberedFormat {
  /** As the side writes it; compared without case. */
  prefix: string;
  suffix: string;
  /** The digits zero-padded to this width (the check digit not counted); 0: written without leading zeros. */
  width: number;
  check: CheckScheme | null;
}

export type KeyTransform =
  | { kind: 'numbered'; holder: NumberedFormat; target: NumberedFormat }
  /** Letters only differ: the holder writes them in one case, the target in the other. */
  | { kind: 'case'; holder: 'upper' | 'lower'; target: 'upper' | 'lower' };

/** Fewer distinct values than this and a format, a check digit above all, could be chance. */
export const MIN_FORMAT_VALUES = 10;

const NUMBERED = /^(\D*?)(\d+)(\D*)$/;

/** A check digit for these digits by the scheme (pure). */
export function checkDigit(digits: string, scheme: CheckScheme): string {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (scheme === 'gs1') {
      sum += d * (i % 2 === 0 ? 3 : 1);
    } else {
      const doubled = i % 2 === 0 ? d * 2 : d;
      sum += doubled > 9 ? doubled - 9 : doubled;
    }
  }
  return String((10 - (sum % 10)) % 10);
}

interface Parsed { prefix: string; digits: string; suffix: string }
const parse = (v: string): Parsed | undefined => {
  const m = NUMBERED.exec(v);
  return m === null ? undefined : { prefix: m[1]!, digits: m[2]!, suffix: m[3]! };
};

/**
 * One side's numbered format from its values (pure), with or without a check digit; undefined where too few share one.
 * `share` of the values must fit it (1: every one; discovery passes D408's containment share, so a few stray values do
 * not hide a format, and those values convert to nothing).
 */
export function learnFormat(values: readonly string[], check: CheckScheme | null, share = 1): NumberedFormat | undefined {
  if (values.length < (check === null ? 1 : MIN_FORMAT_VALUES)) return undefined;
  const enough = (n: number) => n > 0 && n / values.length >= share;
  // The prefix and suffix most values share (without case), written as most of them write it.
  const groups = new Map<string, Parsed[]>();
  for (const v of values) {
    const p = parse(v.trim());
    if (p === undefined) continue;
    const key = `${p.prefix.toUpperCase()}\u0000${p.suffix.toUpperCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const group = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  if (group === undefined || !enough(group.length)) return undefined;
  const commonest = (xs: string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1])[0]![0];
  const prefix = commonest(group.map((p) => p.prefix));
  const suffix = commonest(group.map((p) => p.suffix));
  // With a check digit, only the values carrying a valid one count.
  const bodies = group.flatMap((p) => (check === null ? [p.digits]
    : p.digits.length >= 2 && checkDigit(p.digits.slice(0, -1), check) === p.digits.slice(-1) ? [p.digits.slice(0, -1)] : []));
  if (!enough(bodies.length)) return undefined;
  // Leading zeros seen: a fixed width, where enough are written at the commonest one. Otherwise written without them, where
  // enough are (a stray "0042" among plain numbers converts to nothing; a run of one length without a zero reads the
  // same either way).
  const isPadded = (b: string) => b.length > 1 && b.startsWith('0');
  if (bodies.some(isPadded)) {
    const width = Number(commonest(bodies.map((b) => String(b.length))));
    if (enough(bodies.filter((b) => b.length === width).length)) return { prefix, suffix, width, check };
  }
  return enough(bodies.filter((b) => !isPadded(b)).length) ? { prefix, suffix, width: 0, check } : undefined;
}

const compatible = (a: string, b: string) => a === '' || b === '' || a.toUpperCase() === b.toUpperCase();

/** Whether a format writes a bare number: no prefix or suffix, so its values fall in any run of record numbers (pure). */
export const bareNumber = (f: NumberedFormat) => f.prefix.trim() === '' && f.suffix.trim() === '';

const sameFormat = (a: NumberedFormat, b: NumberedFormat) =>
  a.prefix.toUpperCase() === b.prefix.toUpperCase() && a.suffix.toUpperCase() === b.suffix.toUpperCase() && a.width === b.width && a.check === b.check;

/** The number a value of this format holds, without leading zeros; undefined where the value does not fit (pure). */
function numberOf(value: string, format: NumberedFormat): string | undefined {
  const p = parse(value.trim());
  if (p === undefined || p.prefix.toUpperCase() !== format.prefix.toUpperCase() || p.suffix.toUpperCase() !== format.suffix.toUpperCase()) return undefined;
  let body = p.digits;
  if (format.check !== null) {
    if (body.length < 2 || checkDigit(body.slice(0, -1), format.check) !== body.slice(-1)) return undefined;
    body = body.slice(0, -1);
  }
  if (format.width > 0 && body.length !== format.width) return undefined;
  if (format.width === 0 && body.length > 1 && body.startsWith('0')) return undefined;
  return body.replace(/^0+(?=\d)/, '');
}

/** A number written in this format; undefined where it does not fit the width (pure). */
function written(n: string, format: NumberedFormat): string | undefined {
  if (format.width > 0 && n.length > format.width) return undefined;
  const body = format.width > 0 ? n.padStart(format.width, '0') : n;
  return `${format.prefix}${body}${format.check === null ? '' : checkDigit(body, format.check)}${format.suffix}`;
}

const caseOf = (values: readonly string[]): 'upper' | 'lower' | undefined => {
  const lettered = values.filter((v) => /[A-Za-z]/.test(v));
  if (lettered.length === 0) return undefined;
  if (lettered.every((v) => v === v.toUpperCase())) return 'upper';
  if (lettered.every((v) => v === v.toLowerCase())) return 'lower';
  return undefined;
};

/** A holder's key in the form the target identifies records by; null where it does not fit the holder's format (pure). */
export function toTarget(t: KeyTransform, value: string): string | null {
  if (t.kind === 'case') return t.target === 'upper' ? value.trim().toUpperCase() : value.trim().toLowerCase();
  const n = numberOf(value, t.holder);
  return n === undefined ? null : written(n, t.target) ?? null;
}

/** A target's key in the form its holders write it; null where it does not fit the target's format (pure). */
export function toHolder(t: KeyTransform, value: string): string | null {
  if (t.kind === 'case') return t.holder === 'upper' ? value.trim().toUpperCase() : value.trim().toLowerCase();
  const n = numberOf(value, t.target);
  return n === undefined ? null : written(n, t.holder) ?? null;
}

/** The most characters a code's prefix and suffix hold together (ENG-795): "PN-", "ACME-", "-GB", never a phrase. */
export const CODE_AFFIX_MAX = 8;

/**
 * Whether a numbered format is a code's (pure, ENG-795): no white space around its digits, and a short prefix and suffix.
 * "PN-00204", "ACME-7" and "204" are; "Site 1" and "1 Example Street" are text with a number in it.
 */
export const codeShaped = (f: NumberedFormat): boolean => !/\s/.test(f.prefix + f.suffix) && (f.prefix + f.suffix).length <= CODE_AFFIX_MAX;

/**
 * The transforms worth testing between a holder's values and a target's keys (pure): each side's format as its values
 * show it, with a check digit on either side where every value carries a valid one. Never the identity: exact matching
 * is tried first. The caller counts how many holder values each one finds among the keys and keeps one only by the
 * same rule as an exact match (D408's containment and credibility).
 */
export function candidateTransforms(holderValues: readonly string[], keys: readonly string[], share = 1): KeyTransform[] {
  const out: KeyTransform[] = [];
  const holderCase = caseOf(holderValues);
  const keyCase = caseOf(keys);
  const schemes: (CheckScheme | null)[] = [null, 'gs1', 'luhn'];
  const holderFormats = schemes.map((s) => learnFormat(holderValues, s, share)).filter((f): f is NumberedFormat => f !== undefined);
  const keyFormats = schemes.map((s) => learnFormat(keys, s, share)).filter((f): f is NumberedFormat => f !== undefined);
  for (const h of holderFormats) {
    for (const k of keyFormats) {
      // A check digit on both sides is the same digits: only a difference in it is a transform.
      if (h.check !== null && k.check !== null) continue;
      // A prefix or suffix added or dropped, never one swapped for another: two numbered code families ("ST-07",
      // "PN-0007") overlap by chance in every run of numbers.
      if (!compatible(h.prefix, k.prefix) || !compatible(h.suffix, k.suffix)) continue;
      // ENG-795: a code on both sides, never text around a number ("Site 1", "1 Example Street", "Unit 4"): those share
      // their numbers with any run of record numbers by chance.
      if (!codeShaped(h) || !codeShaped(k)) continue;
      if (!sameFormat(h, k)) out.push({ kind: 'numbered', holder: h, target: k });
    }
  }
  if (out.length === 0 && holderCase !== undefined && keyCase !== undefined && holderCase !== keyCase) {
    out.push({ kind: 'case', holder: holderCase, target: keyCase });
  }
  return out;
}

/** The transform in words, for the map and the answer's lineage (pure). */
export function describeTransform(t: KeyTransform): string {
  if (t.kind === 'case') return `the same key, in ${t.holder} case on one side and ${t.target} case on the other`;
  const side = (f: NumberedFormat) => [
    f.prefix === '' ? 'no prefix' : `prefix "${f.prefix}"`,
    f.width > 0 ? `${f.width} digits` : 'no leading zeros',
    ...(f.suffix === '' ? [] : [`suffix "${f.suffix}"`]),
    ...(f.check === null ? [] : [`a ${f.check === 'gs1' ? 'GS1' : 'Luhn'} check digit`]),
  ].join(', ');
  return `the same number written differently: ${side(t.holder)} where it is held; ${side(t.target)} where it identifies the record`;
}

/** The transform's shape in a few words, for evidence with little room (pure): `digits → "PN-" + 5 digits`. */
export function transformShape(t: KeyTransform): string {
  if (t.kind === 'case') return `${t.holder} case → ${t.target} case`;
  const side = (f: NumberedFormat) => [
    ...(f.prefix === '' ? [] : [`"${f.prefix}"`]),
    f.width > 0 ? `${f.width} digits` : 'digits',
    ...(f.check === null ? [] : [`${f.check === 'gs1' ? 'GS1' : 'Luhn'} check digit`]),
    ...(f.suffix === '' ? [] : [`"${f.suffix}"`]),
  ].join(' + ');
  return `${side(t.holder)} → ${side(t.target)}`;
}

/** A key of several fields as one value (pure; ENG-641): every part present, each written as read. Null: a part is missing. */
export const tupleKey = (values: readonly unknown[]): string | null =>
  values.some((v) => v === null || v === undefined || String(v).trim() === '') ? null : JSON.stringify(values.map((v) => String(v).trim()));
