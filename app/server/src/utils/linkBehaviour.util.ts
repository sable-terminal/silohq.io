// How a found link's records behave (ENG-790, pure): evidence that a field really refers to the records its values
// match, from what the records do rather than what they are called.
//
// - Time: a record names something that existed on its date. An order's customer had been won, an approval's approver
//   was employed, a work order's asset was in service. Each of the holder's dated records is set against the life of the
//   record its value names (from one of its dates to another, or from one date on) and the share that falls within it
//   is compared with chance: the same records set against the lives of other records of the kind (a shuffle), and
//   against those whose keys are next to it (codes are often numbered in the order made, so two kinds of code numbered
//   in date order agree with time by their numbering alone, which the neighbours' lives share). The link is supported
//   only where its records fall outside a life at most half as often as chance would put them, at most 3% of the time,
//   over enough records that chance could not do it (a Chernoff bound below one in a billion). Where the records fall
//   within a life as often as chance would put them (within five points), and chance is well short of all, the records
//   behave as if their values were not references: that contradicts it, which is said, and keeps Silo's AI's reading from
//   settling it.
// - Agreement: the same record reached by two paths. A despatch's consignee and its order's customer are the same
//   customer, an invoice's cost centre and its order's. The link is supported where its value agrees with a path whose
//   every link is established at least nine times in ten, where chance (a shuffle) agrees at most three in ten. Two
//   paths disagreeing contradict nothing: a record may rightly name another (a delivery to a related account).
//
// Values never leave the call that reads them; this file sees only dates as instants and keys as text.

/** A day, in milliseconds: a record entered a day either side of a life is within it. */
export const DAY_MS = 86_400_000;
/** The fewest of a holder's dated records, and distinct records named, a verdict is drawn from. */
export const MIN_PAIRS = 30;
export const MIN_TARGETS = 10;
/** A verdict below this many chances in one, under chance, is not chance. */
export const NOT_CHANCE = 1e-9;
/**
 * A time test whose chance is at most this could contradict a link (ENG-794): a wrong link's records land near chance, a
 * true one's near all of them, far enough apart to tell. Above it, the records cannot check a reading either way.
 */
export const CHECKS_AT = 0.7;

export type BehaviourVerdict = 'supports' | 'contradicts' | 'insufficient';

/** One of the holder's dated records and the life of the record its value names. */
export interface DatedPair {
  /** The holder record's date, as an instant. */
  at: number;
  /** The named record's key, for its neighbours. */
  key: string;
  /** Its life: from (required for a test), to (none: it lasts). */
  from: number | null;
  to: number | null;
}

/** What one test found: the share within a life, the share chance gives, over how many records and records named. */
export interface TestFinding {
  verdict: BehaviourVerdict;
  /** Whether the test ran at all (enough records and records named; for a life with an end, some ending). */
  ran: boolean;
  observed: number;
  chance: number;
  pairs: number;
  targets: number;
  /** Below NOT_CHANCE where the share could not come by chance. */
  bound: number;
}

/** mulberry32, seeded: the same shuffles for the same records. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The Chernoff bound on a binomial: the chance of at least k of n where each is p, at most exp(-n KL(k/n || p)). An upper
 * bound, so a verdict drawn from it is never easier than the exact tail would make it.
 */
export function chernoffAtLeast(k: number, n: number, p: number): number {
  if (n === 0) return 1;
  const q = k / n;
  if (q <= p) return 1;
  if (p <= 0) return 0;
  if (q >= 1) return Math.exp(n * Math.log(p));
  const kl = q * Math.log(q / p) + (1 - q) * Math.log((1 - q) / (1 - p));
  return Math.exp(-n * kl);
}

const within = (at: number, from: number | null, to: number | null, bounded: boolean) =>
  from !== null && at >= from - DAY_MS && (!bounded || to === null || at <= to + DAY_MS);

/** Keys in their natural order (P-00012 before P-00102): neighbours are those made about the same time where numbered so. */
const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/**
 * Time (pure): whether the holder's records fall within the lives of the records they name more than chance would put
 * them. `bounded`: the life ends at `to`; otherwise only its start is tested (named after it was made).
 */
export function timeTest(pairs: readonly DatedPair[], bounded: boolean): TestFinding {
  const usable = pairs.filter((p) => p.from !== null && Number.isFinite(p.at));
  const lives = new Map<string, { from: number | null; to: number | null }>();
  for (const p of usable) lives.set(p.key, { from: p.from, to: p.to });
  const keys = [...lives.keys()].sort(natural);
  const n = usable.length;
  const empty: TestFinding = { verdict: 'insufficient', ran: false, observed: 0, chance: 0, pairs: n, targets: keys.length, bound: 1 };
  if (n < MIN_PAIRS || keys.length < MIN_TARGETS) return empty;
  // A bounded life that never ends anywhere tests nothing a start alone does not.
  if (bounded && ![...lives.values()].some((l) => l.to !== null)) return empty;
  const hits = usable.filter((p) => within(p.at, p.from, p.to, bounded)).length;
  const observed = hits / n;
  // Chance: each record set against another named record's life, shuffled eight times.
  const random = seeded(n * 7919 + keys.length);
  let shuffled = 0;
  for (let round = 0; round < 8; round += 1) {
    for (const p of usable) {
      const other = lives.get(keys[Math.floor(random() * keys.length)]!)!;
      if (within(p.at, other.from, other.to, bounded)) shuffled += 1;
    }
  }
  // And against the records whose keys are next to it, up to three either side.
  const index = new Map(keys.map((k, i) => [k, i]));
  let near = 0;
  let nearN = 0;
  for (const p of usable) {
    const i = index.get(p.key)!;
    for (let d = -3; d <= 3; d += 1) {
      const other = keys[i + d];
      if (d === 0 || other === undefined) continue;
      const life = lives.get(other)!;
      nearN += 1;
      if (within(p.at, life.from, life.to, bounded)) near += 1;
    }
  }
  const chance = Math.max(shuffled / (8 * n), nearN === 0 ? 0 : near / nearN);
  const bound = chernoffAtLeast(hits, n, chance);
  const supports = observed >= 0.97 && (1 - observed) <= 0.5 * (1 - chance) && bound < NOT_CHANCE;
  // Within five points of chance, where chance is well short of all, the records behave as if their values were not
  // references. (Far below chance is no contradiction: a date that is a life's end, taken as its start, puts real
  // references there.) A true link tested against a date unrelated to it can land here too: it then waits for a person,
  // which is safe; a wrong one never becomes fact.
  const contradicts = !supports && chance <= CHECKS_AT && Math.abs(observed - chance) <= 0.05;
  return { verdict: supports ? 'supports' : contradicts ? 'contradicts' : 'insufficient', ran: true, observed, chance, pairs: n, targets: keys.length, bound };
}

/** One of the holder's records: its value for the link, and the same record's key reached by another path. */
export interface AgreementPair { direct: string; via: string }

/** Agreement (pure): whether the link's value is the one another path reaches, more than chance would make it. */
export function agreementTest(pairs: readonly AgreementPair[]): TestFinding {
  const n = pairs.length;
  const distinct = new Set(pairs.map((p) => p.direct)).size;
  if (n < MIN_PAIRS || distinct < MIN_TARGETS) return { verdict: 'insufficient', ran: false, observed: 0, chance: 0, pairs: n, targets: distinct, bound: 1 };
  const hits = pairs.filter((p) => p.direct === p.via).length;
  const observed = hits / n;
  const random = seeded(n * 104_729 + distinct);
  let shuffled = 0;
  for (let round = 0; round < 8; round += 1) {
    for (const p of pairs) if (pairs[Math.floor(random() * n)]!.via === p.direct) shuffled += 1;
  }
  const chance = shuffled / (8 * n);
  const bound = chernoffAtLeast(hits, n, Math.max(chance, 1 / n));
  const supports = observed >= 0.9 && chance <= 0.3 && bound < NOT_CHANCE;
  return { verdict: supports ? 'supports' : 'insufficient', ran: true, observed, chance, pairs: n, targets: distinct, bound };
}

/**
 * Whether a time test could have contradicted the link (pure, ENG-794): it ran, and chance missed the lives often enough
 * that a wrong link's records would have shown it. Only such a test lets Silo's AI's reading settle a link.
 */
export const couldContradict = (f: TestFinding): boolean => f.ran && f.chance <= CHECKS_AT;

/** Its dates' order across the named records: whether `from` comes no later than `to` (a life), in nearly all that hold both. */
export function isLife(rows: readonly { from: number | null; to: number | null }[]): boolean {
  const both = rows.filter((r) => r.from !== null && r.to !== null);
  if (both.length === 0) return rows.some((r) => r.from !== null);
  return both.filter((r) => r.from! <= r.to! + DAY_MS).length >= 0.99 * both.length;
}

/** A finding in words, never a value: "98.9% of 4,000 visits fell within the life of the employee named (chance 81.2%)". */
export function findingWords(f: TestFinding, what: string): string {
  const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;
  return `${pct(f.observed)} of ${f.pairs.toLocaleString('en-GB')} ${what} (chance ${pct(f.chance)}), naming ${f.targets.toLocaleString('en-GB')} records`;
}
