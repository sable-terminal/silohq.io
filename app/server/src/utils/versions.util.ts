// Version order, per ecosystem, for deciding whether a component's version falls in an
// advisory's affected range (OSV schema, "Evaluation"). Each comparator returns a negative
// number, zero or a positive number, or undefined when either version cannot be read in
// that ecosystem's scheme: the caller then counts the match as unresolved, never as safe.
//
// - Semantic Versioning 2.0 precedence: npm, crates.io, Go (a leading "v" allowed), Hex,
//   Pub, NuGet and Packagist, with any number of numeric parts.
// - PEP 440: PyPI (epoch, release, pre-, post- and development releases, local labels).
// - dpkg (Debian Policy 5.6.12): Debian and Ubuntu, epoch:upstream-revision, "~" first.
// - apk: Alpine, numbers, a letter, suffixes (_alpha to _p) and -rN.
// - rpm (D324): Red Hat, Fedora, SUSE, AlmaLinux, Rocky, Oracle and Amazon Linux;
//   epoch:version-release by rpmvercmp ("~" before anything, "^" after the end).
// - Maven (D324): ComparableVersion's order (alpha < beta < milestone < rc < snapshot <
//   release < sp; "1.0" equals "1"); RubyGems (D324): letters make a prerelease.
// - generic (D324): any dotted version with letters, by rpmvercmp over the whole text.
// An ecosystem without one here (Hackage, CRAN and others) is evaluated from the advisory's
// list of affected versions only.
//
// Ranges (D324), for expressions and filters: alternatives joined by "||", each its bounds
// (<, <=, >, >=, =, != or words: below, up to, above, from, not, exactly), "a - b" inclusive,
// Maven and NuGet intervals ([1.0,2.0), (,1.0],[1.2,)), and for semver npm's ^, ~ and 1.2.x.

export type Comparator = (a: string, b: string) => number | undefined;

const sign = (n: number): number => (n < 0 ? -1 : n > 0 ? 1 : 0);
const compareBig = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);

// ----------------------------------------------------------------------------- semver

interface Semver { numbers: bigint[]; pre: string[] }

function parseSemver(version: string): Semver | undefined {
  const text = version.trim().replace(/^v/i, '').split('+')[0]!;
  const dash = text.indexOf('-');
  const core = dash < 0 ? text : text.slice(0, dash);
  const pre = dash < 0 ? [] : text.slice(dash + 1).split('.');
  const parts = core.split('.');
  if (parts.length === 0 || parts.some((p) => !/^[0-9]+$/.test(p)) || pre.some((p) => p === '' || !/^[0-9A-Za-z-]+$/.test(p))) return undefined;
  return { numbers: parts.map((p) => BigInt(p)), pre };
}

export const compareSemver: Comparator = (a, b) => {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (x === undefined || y === undefined) return undefined;
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
    const c = compareBig(x.numbers[i] ?? 0n, y.numbers[i] ?? 0n);
    if (c !== 0) return c;
  }
  if (x.pre.length === 0 || y.pre.length === 0) return sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^[0-9]+$/.test(p);
    const qn = /^[0-9]+$/.test(q);
    if (pn && qn) {
      const c = compareBig(BigInt(p), BigInt(q));
      if (c !== 0) return c;
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
};

// ----------------------------------------------------------------------------- PEP 440

const PEP440 = new RegExp(
  '^v?(?:([0-9]+)!)?([0-9]+(?:\\.[0-9]+)*)'
  + '(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?([0-9]*))?'
  + '(?:-([0-9]+)|[-_.]?(post|rev|r)[-_.]?([0-9]*))?'
  + '(?:[-_.]?(dev)[-_.]?([0-9]*))?'
  + '(?:\\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$', 'i');

type Key = (number | string)[];

function pep440Key(version: string): { epoch: number; release: bigint[]; pre: [number, number]; post: number; dev: number; local: Key[] } | undefined {
  const m = PEP440.exec(version.trim());
  if (m === null) return undefined;
  const release = m[2]!.split('.').map((p) => BigInt(p));
  while (release.length > 1 && release[release.length - 1] === 0n) release.pop();
  const letter = m[3]?.toLowerCase();
  const rank = letter === undefined ? undefined : letter === 'a' || letter === 'alpha' ? 0 : letter === 'b' || letter === 'beta' ? 1 : 2;
  const hasPost = m[5] !== undefined || m[6] !== undefined;
  const post = m[5] !== undefined ? Number(m[5]) : m[6] !== undefined ? Number(m[7] || 0) : -Infinity;
  const hasDev = m[8] !== undefined;
  const dev = hasDev ? Number(m[9] || 0) : Infinity;
  // A development release with no pre- or post-release sorts before every pre-release.
  const pre: [number, number] = rank !== undefined ? [rank, Number(m[4] || 0)] : !hasPost && hasDev ? [-Infinity, 0] : [Infinity, 0];
  const local = m[10] === undefined ? [] : m[10].toLowerCase().split(/[-_.]/).map((s) => (/^[0-9]+$/.test(s) ? [1, Number(s)] : [0, s]));
  return { epoch: Number(m[1] ?? 0), release, pre, post, dev, local };
}

const compareKey = (a: Key, b: Key): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const p = a[i];
    const q = b[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
};

export const comparePep440: Comparator = (a, b) => {
  const x = pep440Key(a);
  const y = pep440Key(b);
  if (x === undefined || y === undefined) return undefined;
  if (x.epoch !== y.epoch) return sign(x.epoch - y.epoch);
  for (let i = 0; i < Math.max(x.release.length, y.release.length); i++) {
    const c = compareBig(x.release[i] ?? 0n, y.release[i] ?? 0n);
    if (c !== 0) return c;
  }
  const pre = compareKey(x.pre, y.pre);
  if (pre !== 0) return pre;
  if (x.post !== y.post) return x.post < y.post ? -1 : 1;
  if (x.dev !== y.dev) return x.dev < y.dev ? -1 : 1;
  if (x.local.length === 0 || y.local.length === 0) return sign(x.local.length - y.local.length);
  for (let i = 0; i < Math.max(x.local.length, y.local.length); i++) {
    const p = x.local[i];
    const q = y.local[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const c = compareKey(p, q);
    if (c !== 0) return c;
  }
  return 0;
};

// ----------------------------------------------------------------------------- dpkg

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';

function order(c: string | undefined): number {
  if (c === undefined || isDigit(c)) return 0;
  if (/[A-Za-z]/.test(c)) return c.charCodeAt(0);
  if (c === '~') return -1;
  return c.charCodeAt(0) + 256;
}

function verrevcmp(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    while ((i < a.length && !isDigit(a[i])) || (j < b.length && !isDigit(b[j]))) {
      const x = order(i < a.length ? a[i] : undefined);
      const y = order(j < b.length ? b[j] : undefined);
      if (x !== y) return sign(x - y);
      i += 1;
      j += 1;
    }
    while (a[i] === '0') i += 1;
    while (b[j] === '0') j += 1;
    let firstDiff = 0;
    while (isDigit(a[i]) && isDigit(b[j])) {
      if (firstDiff === 0) firstDiff = a.charCodeAt(i) - b.charCodeAt(j);
      i += 1;
      j += 1;
    }
    if (isDigit(a[i])) return 1;
    if (isDigit(b[j])) return -1;
    if (firstDiff !== 0) return sign(firstDiff);
  }
  return 0;
}

function parseDpkg(version: string): { epoch: number; upstream: string; revision: string } | undefined {
  const text = version.trim();
  const colon = text.indexOf(':');
  const epochText = colon < 0 ? '0' : text.slice(0, colon);
  if (!/^[0-9]+$/.test(epochText)) return undefined;
  const rest = colon < 0 ? text : text.slice(colon + 1);
  const dash = rest.lastIndexOf('-');
  const upstream = dash < 0 ? rest : rest.slice(0, dash);
  if (upstream === '' || !isDigit(upstream[0]) || !/^[A-Za-z0-9.+~:-]+$/.test(rest)) return undefined;
  return { epoch: Number(epochText), upstream, revision: dash < 0 ? '' : rest.slice(dash + 1) };
}

export const compareDpkg: Comparator = (a, b) => {
  const x = parseDpkg(a);
  const y = parseDpkg(b);
  if (x === undefined || y === undefined) return undefined;
  if (x.epoch !== y.epoch) return sign(x.epoch - y.epoch);
  return verrevcmp(x.upstream, y.upstream) || verrevcmp(x.revision, y.revision);
};

// ----------------------------------------------------------------------------- apk

const APK_SUFFIX: Record<string, number> = { alpha: 0, beta: 1, pre: 2, rc: 3, '': 4, cvs: 5, svn: 6, git: 7, hg: 8, p: 9 };
const APK = /^([0-9]+(?:\.[0-9]+)*)([a-z]?)((?:_(?:alpha|beta|pre|rc|cvs|svn|git|hg|p)[0-9]*)*)(?:-r([0-9]+))?$/;

function parseApk(version: string): { numbers: bigint[]; letter: string; suffixes: [number, bigint][]; revision: bigint } | undefined {
  const m = APK.exec(version.trim());
  if (m === null) return undefined;
  const suffixes = [...m[3]!.matchAll(/_([a-z]+)([0-9]*)/g)].map((s): [number, bigint] => [APK_SUFFIX[s[1]!]!, BigInt(s[2] || 0)]);
  return { numbers: m[1]!.split('.').map((p) => BigInt(p)), letter: m[2]!, suffixes, revision: BigInt(m[4] ?? 0) };
}

export const compareApk: Comparator = (a, b) => {
  const x = parseApk(a);
  const y = parseApk(b);
  if (x === undefined || y === undefined) return undefined;
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
    const p = x.numbers[i];
    const q = y.numbers[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const c = compareBig(p, q);
    if (c !== 0) return c;
  }
  if (x.letter !== y.letter) return x.letter < y.letter ? -1 : 1;
  for (let i = 0; i < Math.max(x.suffixes.length, y.suffixes.length); i++) {
    const [pr, pn] = x.suffixes[i] ?? [APK_SUFFIX['']!, 0n];
    const [qr, qn] = y.suffixes[i] ?? [APK_SUFFIX['']!, 0n];
    if (pr !== qr) return sign(pr - qr);
    const c = compareBig(pn, qn);
    if (c !== 0) return c;
  }
  return compareBig(x.revision, y.revision);
};

// ----------------------------------------------------------------------------- by ecosystem

const SEMVER_ECOSYSTEMS = new Set(['npm', 'crates.io', 'Go', 'Hex', 'Pub', 'NuGet', 'Packagist']);

const RPM_ECOSYSTEMS = new Set(['Red Hat', 'Rocky Linux', 'AlmaLinux', 'openSUSE', 'SUSE', 'Mageia', 'Oracle Linux', 'Fedora', 'CentOS', 'Amazon Linux']);

/** The comparator for an OSV ecosystem ("Debian:12" and "Alpine:v3.19" by their base), or undefined. */
export function comparatorFor(ecosystem: string): Comparator | undefined {
  const base = ecosystem.split(':')[0]!;
  if (SEMVER_ECOSYSTEMS.has(base)) return compareSemver;
  if (base === 'PyPI') return comparePep440;
  if (base === 'Debian' || base === 'Ubuntu') return compareDpkg;
  if (base === 'Alpine') return compareApk;
  if (base === 'Maven') return compareMaven;
  if (base === 'RubyGems') return compareGem;
  if (RPM_ECOSYSTEMS.has(base)) return compareRpm;
  return undefined;
}

// ----------------------------------------------------------------------------- rpm (D324)

/** rpmvercmp: runs of digits compared as numbers, runs of letters as text, "~" before anything, "^" after the end. */
function rpmvercmp(a: string, b: string): number {
  if (a === b) return 0;
  let i = 0;
  let j = 0;
  const alnum = (c: string | undefined) => c !== undefined && /[0-9A-Za-z]/.test(c);
  for (;;) {
    while (i < a.length && !alnum(a[i]) && a[i] !== '~' && a[i] !== '^') i++;
    while (j < b.length && !alnum(b[j]) && b[j] !== '~' && b[j] !== '^') j++;
    if (a[i] === '~' || b[j] === '~') {
      if (a[i] !== '~') return 1;
      if (b[j] !== '~') return -1;
      i++; j++;
      continue;
    }
    if (a[i] === '^' || b[j] === '^') {
      if (i >= a.length) return -1;
      if (j >= b.length) return 1;
      if (a[i] !== '^') return 1;
      if (b[j] !== '^') return -1;
      i++; j++;
      continue;
    }
    if (i >= a.length || j >= b.length) break;
    const digits = /[0-9]/.test(a[i]!);
    const run = digits ? /^[0-9]+/ : /^[A-Za-z]+/;
    const x = run.exec(a.slice(i))![0];
    const y = run.exec(b.slice(j))?.[0] ?? '';
    i += x.length;
    j += y.length;
    if (y === '') return digits ? 1 : -1;
    if (digits) {
      const p = x.replace(/^0+/, '');
      const q = y.replace(/^0+/, '');
      if (p.length !== q.length) return p.length < q.length ? -1 : 1;
      if (p !== q) return p < q ? -1 : 1;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  if (i >= a.length && j >= b.length) return 0;
  return i >= a.length ? -1 : 1;
}

function parseRpm(version: string): { epoch: bigint; version: string; release: string } | undefined {
  const text = version.trim();
  if (text === '' || /\s/.test(text)) return undefined;
  const colon = text.indexOf(':');
  const epoch = colon < 0 ? '0' : text.slice(0, colon);
  if (!/^[0-9]+$/.test(epoch)) return undefined;
  const rest = colon < 0 ? text : text.slice(colon + 1);
  const dash = rest.lastIndexOf('-');
  const v = dash < 0 ? rest : rest.slice(0, dash);
  if (v === '' || !/[0-9A-Za-z]/.test(v)) return undefined;
  return { epoch: BigInt(epoch), version: v, release: dash < 0 ? '' : rest.slice(dash + 1) };
}

/** RPM (Red Hat, Fedora, SUSE, AlmaLinux, Rocky, Oracle Linux): epoch:version-release; a release compared only when both have one. */
export const compareRpm: Comparator = (a, b) => {
  const x = parseRpm(a);
  const y = parseRpm(b);
  if (x === undefined || y === undefined) return undefined;
  const e = compareBig(x.epoch, y.epoch);
  if (e !== 0) return e;
  const v = rpmvercmp(x.version, y.version);
  if (v !== 0) return v;
  return x.release === '' || y.release === '' ? 0 : rpmvercmp(x.release, y.release);
};

/** Any dotted version with letters (firmware, appliances): rpmvercmp over the whole text. */
export const compareGeneric: Comparator = (a, b) => {
  const x = a.trim();
  const y = b.trim();
  if (!/[0-9]/.test(x) || !/[0-9]/.test(y) || /\s/.test(x) || /\s/.test(y)) return undefined;
  return rpmvercmp(x, y);
};

// ----------------------------------------------------------------------------- maven (D324)

// Maven's ComparableVersion: items split at "." and "-" and where digits meet letters; a "-" or a
// change between digits and letters opens a nested list. Known qualifiers order alpha < beta <
// milestone < rc (cr) < snapshot < the release ("", ga, final, release) < sp < anything else
// (alphabetically); a, b and m directly followed by a digit are alpha, beta and milestone.
type MavenItem = { kind: 'int'; value: bigint } | { kind: 'string'; value: string } | { kind: 'list'; items: MavenItem[] };
const QUALIFIERS = ['alpha', 'beta', 'milestone', 'rc', 'snapshot', '', 'sp'];
const QUALIFIER_ALIAS: Record<string, string> = { ga: '', final: '', release: '', cr: 'rc' };
const RELEASE_INDEX = String(QUALIFIERS.indexOf(''));

const qualifierKey = (q: string): string => {
  const at = QUALIFIERS.indexOf(q);
  return at >= 0 ? String(at) : `${QUALIFIERS.length}-${q}`;
};

function mavenString(value: string, followedByDigit: boolean): MavenItem {
  let v = value;
  if (followedByDigit && v.length === 1) v = v === 'a' ? 'alpha' : v === 'b' ? 'beta' : v === 'm' ? 'milestone' : v;
  return { kind: 'string', value: QUALIFIER_ALIAS[v] ?? v };
}

const mavenItem = (digits: boolean, text: string): MavenItem => (digits ? { kind: 'int', value: BigInt(text) } : mavenString(text, false));

const isNull = (item: MavenItem): boolean => (item.kind === 'int' ? item.value === 0n : item.kind === 'string' ? qualifierKey(item.value) === RELEASE_INDEX : item.items.length === 0);

function normalize(list: Extract<MavenItem, { kind: 'list' }>): void {
  for (let i = list.items.length - 1; i >= 0; i--) {
    const last = list.items[i]!;
    if (isNull(last)) list.items.splice(i, 1);
    else if (last.kind !== 'list') break;
  }
}

function parseMaven(version: string): MavenItem | undefined {
  const text = version.trim().toLowerCase();
  if (text === '' || /\s/.test(text)) return undefined;
  const root: Extract<MavenItem, { kind: 'list' }> = { kind: 'list', items: [] };
  let list = root;
  const stack = [root];
  let digits = false;
  let start = 0;
  const open = () => { const next: Extract<MavenItem, { kind: 'list' }> = { kind: 'list', items: [] }; list.items.push(next); list = next; stack.push(next); };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '.' || c === '-') {
      list.items.push(i === start ? { kind: 'int', value: 0n } : mavenItem(digits, text.slice(start, i)));
      start = i + 1;
      if (c === '-') open();
    } else if (c >= '0' && c <= '9') {
      if (!digits && i > start) { list.items.push(mavenString(text.slice(start, i), true)); start = i; open(); }
      digits = true;
    } else {
      if (digits && i > start) { list.items.push(mavenItem(true, text.slice(start, i))); start = i; open(); }
      digits = false;
    }
  }
  if (text.length > start) list.items.push(mavenItem(digits, text.slice(start)));
  while (stack.length > 0) normalize(stack.pop()!);
  return root;
}

function compareMavenItems(a: MavenItem | undefined, b: MavenItem | undefined): number {
  if (a === undefined) return b === undefined ? 0 : -compareMavenItems(b, undefined);
  if (a.kind === 'int') {
    if (b === undefined) return a.value === 0n ? 0 : 1;
    return b.kind === 'int' ? compareBig(a.value, b.value) : 1;
  }
  if (a.kind === 'string') {
    if (b === undefined) { const k = qualifierKey(a.value); return k < RELEASE_INDEX ? -1 : k > RELEASE_INDEX ? 1 : 0; }
    if (b.kind === 'int' || b.kind === 'list') return -1;
    const x = qualifierKey(a.value);
    const y = qualifierKey(b.value);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (b === undefined) return a.items.length === 0 ? 0 : compareMavenItems(a.items[0], undefined);
  if (b.kind === 'int') return -1;
  if (b.kind === 'string') return 1;
  for (let i = 0; i < Math.max(a.items.length, b.items.length); i++) {
    const c = compareMavenItems(a.items[i], b.items[i]);
    if (c !== 0) return c;
  }
  return 0;
}

/** Maven (and Gradle): ComparableVersion's order. */
export const compareMaven: Comparator = (a, b) => {
  const x = parseMaven(a);
  const y = parseMaven(b);
  return x === undefined || y === undefined ? undefined : compareMavenItems(x, y);
};

// ----------------------------------------------------------------------------- rubygems (D324)

function parseGem(version: string): (bigint | string)[] | undefined {
  const text = version.trim();
  if (!/^[0-9]+(?:\.[0-9a-zA-Z]+)*(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(text)) return undefined;
  const segments = (text.replaceAll('-', '.pre.').match(/[0-9]+|[a-z]+/gi) ?? []).map((s) => (/^[0-9]/.test(s) ? BigInt(s) : s));
  // Trailing zeros dropped from the release part and from the prerelease part (Gem::Version#canonical_segments).
  const firstString = segments.findIndex((s) => typeof s === 'string');
  const release = firstString < 0 ? segments : segments.slice(0, firstString);
  const pre = firstString < 0 ? [] : segments.slice(firstString);
  const trim = (part: (bigint | string)[]) => { const out = [...part]; while (out.length > 0 && out.at(-1) === 0n) out.pop(); return out; };
  return [...trim(release), ...trim(pre)];
}

/** RubyGems: numeric segments as numbers; a segment with letters is a prerelease, before any number. */
export const compareGem: Comparator = (a, b) => {
  const x = parseGem(a);
  const y = parseGem(b);
  if (x === undefined || y === undefined) return undefined;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? 0n;
    const q = y[i] ?? 0n;
    if (p === q) continue;
    if (typeof p === 'string' && typeof q === 'bigint') return -1;
    if (typeof p === 'bigint' && typeof q === 'string') return 1;
    return p < q ? -1 : 1;
  }
  return 0;
};

// ----------------------------------------------------------------------------- schemes and ranges (D324)

/** The version schemes an expression names (an OSV ecosystem name is taken too). */
export const VERSION_SCHEMES = ['semver', 'pep440', 'deb', 'apk', 'rpm', 'maven', 'rubygems', 'generic'] as const;
export type VersionScheme = (typeof VERSION_SCHEMES)[number];

const SCHEME_COMPARATOR: Record<VersionScheme, Comparator> = {
  semver: compareSemver, pep440: comparePep440, deb: compareDpkg, apk: compareApk, rpm: compareRpm, maven: compareMaven, rubygems: compareGem, generic: compareGeneric,
};

/** The comparator for a scheme name or an OSV ecosystem, or undefined. */
export function comparatorNamed(name: string): Comparator | undefined {
  const lower = name.trim().toLowerCase();
  if ((VERSION_SCHEMES as readonly string[]).includes(lower)) return SCHEME_COMPARATOR[lower as VersionScheme];
  if (lower === 'dpkg') return compareDpkg;
  return comparatorFor(name.trim());
}

type Bound = { op: '<' | '<=' | '>' | '>=' | '=' | '!='; version: string };
const WORDS: [RegExp, Bound['op']][] = [
  [/^(?:below|before|under|less than)\s+/i, '<'], [/^(?:up to|at most|until)\s+/i, '<='], [/^(?:above|after|later than|greater than)\s+/i, '>'],
  [/^(?:from|at least|since)\s+/i, '>='], [/^(?:not)\s+/i, '!='], [/^(?:exactly|only)\s+/i, '='],
];

/** npm's shorthands, semver only: ^1.2.3, ~1.2, 1.2.x (and 1.2) as the bounds they stand for. */
function semverShorthand(token: string): Bound[] | undefined {
  const kind = token.startsWith('^') ? '^' : token.startsWith('~') ? '~' : '';
  const body = kind === '' ? token : token.slice(1);
  const dash = body.indexOf('-');
  const core = dash < 0 ? body : body.slice(0, dash);
  const m = /^v?(\d+|[x*])(?:\.(\d+|[x*]))?(?:\.(\d+|[x*]))?$/i.exec(core);
  if (m === null) return undefined;
  const given: bigint[] = [];
  for (const p of [m[1], m[2], m[3]]) { if (p === undefined || /^[x*]$/i.test(p)) break; given.push(BigInt(p)); }
  const partial = given.length < 3;
  if (kind === '' && !partial) return undefined;
  if (given.length === 0) return [];
  const low = `${[...given, 0n, 0n, 0n].slice(0, 3).join('.')}${partial || dash < 0 ? '' : body.slice(dash)}`;
  const firstNonZero = given.findIndex((p) => p !== 0n);
  const bump = kind === '^' ? (firstNonZero < 0 ? given.length - 1 : firstNonZero) : kind === '~' ? Math.min(1, given.length - 1) : given.length - 1;
  const high = [...given.slice(0, bump + 1).map((p, i) => (i === bump ? p + 1n : p)), 0n, 0n, 0n].slice(0, 3).join('.');
  return [{ op: '>=', version: low }, { op: '<', version: `${high}-0` }];
}

/** A range: alternatives joined by "||", each its bounds (operators or words, spaces or commas between); "a - b" inclusive; Maven's [1.0,2.0) intervals; * any. */
export function parseRange(range: string, scheme: string): Bound[][] | undefined {
  const text = range.trim();
  if (text === '' || text === '*') return [[]];
  if (/^[[(]/.test(text)) return parseIntervals(text);
  const alternatives: Bound[][] = [];
  for (const alternative of text.split('||')) {
    const part = alternative.trim();
    if (part === '' || part === '*') { alternatives.push([]); continue; }
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(part);
    if (hyphen) { alternatives.push([{ op: '>=', version: hyphen[1]! }, { op: '<=', version: hyphen[2]! }]); continue; }
    const bounds: Bound[] = [];
    let rest = part.replace(/,/g, ' ').trim();
    while (rest !== '') {
      const word = WORDS.find(([w]) => w.test(rest));
      let op: Bound['op'] | undefined;
      if (word) { op = word[1]; rest = rest.replace(word[0], ''); }
      const m = /^(<=|>=|==|!=|<|>|=)?\s*(\S+)\s*/.exec(rest);
      if (m === null) return undefined;
      rest = rest.slice(m[0].length);
      const token = m[2]!;
      if (op === undefined && m[1] === undefined && scheme.trim().toLowerCase() === 'semver') {
        const short = semverShorthand(token);
        if (short !== undefined) { bounds.push(...short); continue; }
      }
      const given = (m[1] === '==' ? '=' : m[1]) as Bound['op'] | undefined;
      if (op !== undefined && given !== undefined) return undefined;
      bounds.push({ op: op ?? given ?? '=', version: token });
    }
    alternatives.push(bounds);
  }
  return alternatives;
}

/** Maven / NuGet interval notation: [1.0,2.0) and (,1.0],[1.2,) (each interval an alternative); [1.5] exactly. */
function parseIntervals(text: string): Bound[][] | undefined {
  const out: Bound[][] = [];
  const pattern = /\s*([[(])\s*([^,\])]*?)\s*(?:(,)\s*([^\])]*?)\s*)?([\])])\s*(?:,|$)/y;
  let at = 0;
  while (at < text.length) {
    pattern.lastIndex = at;
    const m = pattern.exec(text);
    if (m === null) return undefined;
    at = pattern.lastIndex;
    const [, open, low, comma, high, close] = m;
    if (comma === undefined) {
      if (open !== '[' || close !== ']' || low === '') return undefined;
      out.push([{ op: '=', version: low! }]);
      continue;
    }
    const bounds: Bound[] = [];
    if (low !== '') bounds.push({ op: open === '[' ? '>=' : '>', version: low! });
    if (high !== undefined && high !== '') bounds.push({ op: close === ']' ? '<=' : '<', version: high });
    out.push(bounds);
  }
  return out.length === 0 ? undefined : out;
}

/** Whether a version is in a range under a scheme; undefined when either cannot be read (never taken as "not affected"). */
export function versionInRange(version: string, range: string, scheme: string): boolean | undefined {
  const compare = comparatorNamed(scheme);
  const alternatives = parseRange(range, scheme);
  if (compare === undefined || alternatives === undefined) return undefined;
  if (compare(version, version) === undefined) return undefined;
  let unreadable = false;
  for (const bounds of alternatives) {
    let holds = true;
    for (const b of bounds) {
      const c = compare(version, b.version);
      if (c === undefined) { unreadable = true; holds = false; break; }
      const ok = b.op === '<' ? c < 0 : b.op === '<=' ? c <= 0 : b.op === '>' ? c > 0 : b.op === '>=' ? c >= 0 : b.op === '=' ? c === 0 : c !== 0;
      if (!ok) { holds = false; break; }
    }
    if (holds) return true;
  }
  return unreadable ? undefined : false;
}
