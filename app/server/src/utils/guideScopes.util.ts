// A connect guide names the scopes to allow at the provider as {silo.scopes}, which Silo fills in where it is shown with
// the scopes the connection asks for now: after a correction (a retired scope replaced) and without those its maker left
// out (D434). A guide's writer told to write the placeholder sometimes writes the list out instead, and a list written
// out goes stale. So the scopes a guide spells out are put back as the placeholder, for every connector alike.

export const SCOPES_PLACEHOLDER = '{silo.scopes}';

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A scope written as a scope's name (crm.objects.contacts.read, channels:read, a URL), not a word a sentence could use. */
const distinctive = (scope: string) => /[.:/_]/.test(scope);

const QUOTE_OPEN = `["'\`\u201c\u2018]`;
const QUOTE_CLOSE = `["'\`\u201d\u2019]`;
// What separates the names in a list: a comma, a semicolon, a slash, a space or a line, "and" or "or", a bullet.
const BETWEEN = '(?:[ \\t]*(?:,|;|/|\\n|[ \\t])[ \\t]*(?:(?:and|or)[ \\t]+)?(?:[-*\u2022][ \\t]+)?)';
const PLACED = '\\{silo\\.scopes\\}';
// A list a name the connector no longer asks for interrupts (one written out before a correction), or one written twice.
const BROKEN = new RegExp(`${PLACED}(?:${BETWEEN}${QUOTE_OPEN}?[\\w.:/-]+${QUOTE_CLOSE}?)?${BETWEEN}${PLACED}`, 'g');

/**
 * The text with each list of the given scopes put back as {silo.scopes}: two or more separated by commas, "and", spaces,
 * slashes or a bulleted list, each bare, quoted or in backticks, where one is plainly a scope's name or the list is
 * written as one (commas, quotes); and the one scope a connector asks for, where it is plainly a scope's name. A single
 * scope among several, or one that reads as an everyday word ("oauth", "email"), is left alone: the sentence may be
 * about something else. also: scopes the connector no longer asks for, which a list may still name.
 */
export function scopesAsPlaceholder(text: string, scopes: readonly string[], also: readonly string[] = []): string {
  const asked = [...new Set(scopes.map((s) => s.trim()).filter((s) => s !== ''))];
  const known = [...new Set([...asked, ...also.map((s) => s.trim()).filter((s) => s !== '')])].sort((a, b) => b.length - a.length);
  if (known.length === 0) return text;
  const scope = `(?:${known.map(escaped).join('|')})`;
  const one = `(?:${QUOTE_OPEN}${scope}${QUOTE_CLOSE}|${scope})`;
  // Not inside a longer name (crm.objects.contacts.read.extra), but a sentence's full stop may follow.
  const run = new RegExp(`(?<![\\w.:/-])${one}(?:${BETWEEN}${one})*(?![\\w:/-]|\\.\\w)`, 'g');
  const named = new RegExp(`(?<![\\w.:/-])${scope}(?![\\w:/-]|\\.\\w)`, 'g');
  let out = text.replace(run, (found) => {
    const names = found.match(named) ?? [];
    const listed = names.length >= 2 && (names.some(distinctive) || /[,;\n`"'\u201c\u2018]/.test(found));
    const only = names.length === 1 && asked.length === 1 && names[0] === asked[0] && distinctive(names[0]);
    return listed || only ? SCOPES_PLACEHOLDER : found;
  });
  // A scope plainly named beside the placeholder (past a name it no longer asks for, say) is of the same list.
  const plain = known.filter(distinctive);
  const stale = `(?:${BETWEEN}${QUOTE_OPEN}?[\\w.:/-]+${QUOTE_CLOSE}?)?${BETWEEN}`;
  const beside = plain.length === 0 ? undefined : (() => {
    const named = `(?:${QUOTE_OPEN}(?:${plain.map(escaped).join('|')})${QUOTE_CLOSE}|(?:${plain.map(escaped).join('|')}))`;
    return new RegExp(`${PLACED}${stale}${named}(?![\\w:/-]|\\.\\w)|(?<![\\w.:/-])${named}${stale}${PLACED}`, 'g');
  })();
  const join = (t: string) => {
    const one = t.replace(BROKEN, SCOPES_PLACEHOLDER);
    return beside === undefined ? one : one.replace(beside, SCOPES_PLACEHOLDER);
  };
  for (let joined = join(out); joined !== out; joined = join(out)) out = joined;
  return out;
}

/** A guide's steps with the scopes they list put back as {silo.scopes}; a step whose text would grow past its bound kept as it was. */
export function stepsWithScopesPlaceholder<T extends { title: string; detail: string }>(steps: readonly T[], scopes: readonly string[], also: readonly string[] = []): T[] {
  return steps.map((step) => {
    const title = scopesAsPlaceholder(step.title, scopes, also);
    const detail = scopesAsPlaceholder(step.detail, scopes, also);
    return { ...step, title: title.length <= 200 ? title : step.title, detail: detail.length <= 2_000 ? detail : step.detail };
  });
}
