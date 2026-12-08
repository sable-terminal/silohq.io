// The work engine's evaluation (8 Dec 2026; docs/siloWorkProgramme.doc.md J3). Pure: given a skill's definition, the
// tables and values a person gave, records found for it (by the caller, as the person) and the decisions people made,
// it works out every field of every item with where the value came from, applies the person's rules, the checks and the
// comparison, and says exactly what is flagged and why. Nothing here guesses: a value is read from where the skill
// says, or it is flagged; a record is the one record its keys find, or it is flagged; a date is one Silo can read
// without assuming a format, or it is flagged.

import type { FieldType, SkillDefinition, SkillField, SkillFinding, SkillLookup } from '../../contracts/workspace/skill.contract.ts';
import { compileCel } from '../expression-evaluator/cel.service.ts';
import { fromSerial } from '../siloes-import/workbook.service.ts';
import { isoToday } from '../../utils/time.util.ts';

export type Scalar = string | number | boolean | null;

/** Where a value came from. */
export type Provenance =
  | { kind: 'column'; table: string; row: number; header: string }
  | { kind: 'value'; input: string }
  | { kind: 'record'; objectType: string; objectId: string; property: string; records: { connectionId: string; sourceObject: string; reference: string }[]; chosenFrom?: number; chosenBy?: { by: string; at: string; note: string | null } }
  | { kind: 'rule'; cel: string }
  | { kind: 'person'; by: string; at: string; note: string | null }
  | { kind: 'constant' }
  | { kind: 'read'; from: string; callId: string | null }
  | { kind: 'none' };

/** Why a value or an item is flagged. */
export type FlagCode = 'missing' | 'not_found' | 'ambiguous' | 'invalid' | 'rule' | 'unconfirmed' | 'person_needed' | 'differs' | 'withheld' | 'check' | 'no_reference' | 'blocked_by';

export interface Flag { code: FlagCode; message: string; severity: 'block' | 'review'; decided?: Decision | undefined }
export interface FoundValue { value: Scalar; source: Provenance; flags: Flag[] }
/** What a lookup found for an item: every record its keys found, the one it reads, and why there is none. */
export interface LookupResult { candidates: FoundRecord[]; record?: FoundRecord; chosenFrom?: number; chosenBy?: { by: string; at: string; note: string | null }; flags: Flag[] }
export interface Item {
  index: number; row: number; label: string; values: Record<string, FoundValue>; flags: Flag[]; excluded: boolean;
  /** Where a lookup found several records and Silo chose none: each record found, with the values the skill reads, for a person to choose. */
  choices?: { lookup: string; label: string; candidates: { id: string; values: Record<string, Scalar> }[] }[];
}
export interface Evidence {
  items: Item[];
  /** Flags of the run itself: a reference row with no item. */
  flags: Flag[];
  counts: { items: number; ok: number; flagged: number; open: number };
}

/** A person's decision on a flagged value, an item, or a run-level flag. item -1: the run; field null: the item. */
export interface Decision {
  item: number; field: string | null; decision: 'confirm' | 'set' | 'exclude' | 'choose'; value?: Scalar | undefined; note: string | null; by: string; at: string;
}

/** A record as found for the person: its id, values by API name, which it may not see, and its source records. */
export interface FoundRecord {
  id: string; values: Record<string, unknown>; withheld: readonly string[];
  records: readonly { connectionId: string; sourceObject: string; reference: string }[];
}
/**
 * What a lookup found: by key, and (8 Dec 2026) how many records were left out because their systems disagree on the
 * property matched (Silo never chooses between them, so one of those may be the record), with the properties their
 * systems match on, to match on instead.
 */
export type Found = Map<string, FoundRecord[]> & { leftOutForDispute?: number; agreedOn?: readonly string[] };
/** Records of a type whose property is one of the keys, by key (the caller finds them as the person). */
export type FindRecords = (request: { objectType: string; property: string; keys: readonly string[]; read: readonly string[] }) => Promise<Found>;
/** Silo's AI reading a value from a text, as told; null where it found none. */
export type ReadText = (request: { text: string; instruction: string; type: FieldType }) => Promise<{ value: Scalar; callId: string | null }>;

export interface Table { name: string; header: string[]; rows: Record<string, string>[]; dateSystem: 1900 | 1904 }

const EXPRESSION_BOUNDS = { steps: 20_000, timeMs: 20 };
const norm = (v: Scalar, ignoreCase: boolean): string => (v === null ? '' : ignoreCase ? String(v).trim().toLowerCase() : String(v).trim());

// ----------------------------------------------------------------------------- the definition checked

/** What is wrong with a definition, by path: a run of a definition with findings is refused. */
export function checkSkill(def: SkillDefinition): SkillFinding[] {
  const out: SkillFinding[] = [];
  const find = (path: string, message: string) => out.push({ path, message });
  const inputs = new Map(def.inputs.map((i) => [i.key, i]));
  if (inputs.size !== def.inputs.length) find('inputs', 'two inputs have the same key');
  const items = inputs.get(def.items.from);
  if (items === undefined || items.kind !== 'table') find('items.from', `${def.items.from} is not a table the person gives`);
  const columns = new Set(items?.kind === 'table' ? items.columns.map((c) => c.key) : []);
  const fields = new Map(def.fields.map((f) => [f.key, f]));
  if (fields.size !== def.fields.length) find('fields', 'two fields have the same key');
  if (!fields.has(def.items.label)) find('items.label', `${def.items.label} is not one of the fields`);
  const names = { item: 'map' as const, values: 'map' as const, value: 'dyn' as const, today: 'string' as const };
  const compiles = (path: string, source: string) => {
    try {
      compileCel(source, names);
    } catch {
      find(path, 'the expression does not compile');
    }
  };
  def.fields.forEach((f, i) => {
    const path = `fields.${i}`;
    const s = f.source;
    if (s.kind === 'column' && !columns.has(s.column)) find(`${path}.source.column`, `${s.column} is not a column of ${def.items.from}`);
    if (s.kind === 'value' && inputs.get(s.input)?.kind !== 'value') find(`${path}.source.input`, `${s.input} is not a value the person gives`);
    if (s.kind === 'record' && !def.lookups.some((l) => l.key === s.lookup)) find(`${path}.source.lookup`, `${s.lookup} is not one of the lookups`);
    if (s.kind === 'rule') compiles(`${path}.source.cel`, s.cel);
    if (s.kind === 'read' && !fields.has(s.from)) find(`${path}.source.from`, `${s.from} is not one of the fields`);
    f.rules.forEach((r, j) => compiles(`${path}.rules.${j}.cel`, r.cel));
  });
  def.lookups.forEach((l, i) => {
    l.match.forEach((m, j) => { if (!fields.has(m.field)) find(`lookups.${i}.match.${j}.field`, `${m.field} is not one of the fields`); });
    if (l.choose === 'latest' && l.orderBy === undefined) find(`lookups.${i}.orderBy`, 'the latest of several is the latest by a property: name it');
  });
  if (new Set(def.lookups.map((l) => l.key)).size !== def.lookups.length) find('lookups', 'two lookups have the same key');
  // Every field can be worked out: what it needs comes first, and nothing needs itself.
  if (order(def) === undefined) find('fields', 'some fields need one another in a circle');
  def.checks.forEach((c, i) => compiles(`checks.${i}.cel`, c.cel));
  if (def.comparison !== undefined) {
    const against = inputs.get(def.comparison.against);
    if (against?.kind !== 'table') find('comparison.against', `${def.comparison.against} is not a table the person gives`);
    const theirs = new Set(against?.kind === 'table' ? against.columns.map((c) => c.key) : []);
    [...def.comparison.on, ...def.comparison.compare].forEach((p, i) => {
      if (!fields.has(p.field)) find(`comparison.${i}.field`, `${p.field} is not one of the fields`);
      if (!theirs.has(p.column)) find(`comparison.${i}.column`, `${p.column} is not a column of ${def.comparison!.against}`);
    });
  }
  def.deliverables.forEach((d, i) => {
    for (const c of d.columns ?? []) if (!fields.has(c)) find(`deliverables.${i}.columns`, `${c} is not one of the fields`);
    if (d.template === undefined && (d.columns ?? []).length === 0) find(`deliverables.${i}`, 'a deliverable without a template names the fields it holds');
    for (const v of d.values) if (v.from.kind === 'value' && inputs.get(v.from.input)?.kind !== 'value') find(`deliverables.${i}.values`, `${v.from.input} is not a value the person gives`);
  });
  if (new Set(def.publish.map((p) => p.key)).size !== def.publish.length) find('publish', 'two publishing steps have the same key');
  def.publish.forEach((p, i) => {
    if (p.target !== undefined) {
      if (p.per === 'work') find(`publish.${i}.target`, 'an Action for the whole piece of work changes no one item\'s record');
      else if (!def.lookups.some((l) => l.key === p.target)) find(`publish.${i}.target`, `${p.target} is not one of the lookups`);
      // The record is known by the values read from it: one field at least reads it.
      else if (!def.fields.some((f) => f.source.kind === 'record' && f.source.lookup === p.target)) find(`publish.${i}.target`, `no field reads from ${p.target}, so its record is not known`);
    }
    for (const [name, s] of Object.entries(p.parameters)) {
      const at = `publish.${i}.parameters.${name}`;
      if (s.kind === 'field' && p.per === 'work') find(at, 'an Action for the whole piece of work reads no one item\'s field');
      else if (s.kind === 'field' && !fields.has(s.field)) find(at, `${s.field} is not one of the fields`);
      if (s.kind === 'value' && inputs.get(s.input)?.kind !== 'value') find(at, `${s.input} is not a value the person gives`);
      if (s.kind === 'deliverable' && !def.deliverables.some((d) => d.key === s.deliverable)) find(at, `${s.deliverable} is not one of the deliverables`);
    }
  });
  return out;
}

/** The fields each lookup matches on, by lookup. */
const matchesOf = (def: SkillDefinition): ReadonlyMap<string, string[]> => new Map(def.lookups.map((l) => [l.key, l.match.map((m) => m.field)]));

/** What a field needs before it can be worked out. */
function needs(f: SkillField, lookupMatch: ReadonlyMap<string, string[]>): string[] {
  const s = f.source;
  if (s.kind === 'record') return lookupMatch.get(s.lookup) ?? [];
  if (s.kind === 'read') return [s.from];
  if (s.kind === 'rule') return [...s.cel.matchAll(/\bitem\.([a-z][a-z0-9_]*)/g)].map((m) => m[1]!);
  return [];
}

/** The fields in an order that works each out after what it needs; undefined where they need one another. */
export function order(def: SkillDefinition): SkillField[] | undefined {
  const lookupMatch = matchesOf(def);
  const byKey = new Map(def.fields.map((f) => [f.key, f]));
  const done = new Set<string>();
  const out: SkillField[] = [];
  let progress = true;
  while (out.length < def.fields.length && progress) {
    progress = false;
    for (const f of def.fields) {
      if (done.has(f.key)) continue;
      if (needs(f, lookupMatch).every((n) => done.has(n) || !byKey.has(n))) {
        out.push(f);
        done.add(f.key);
        progress = true;
      }
    }
  }
  return out.length === def.fields.length ? out : undefined;
}

// ----------------------------------------------------------------------------- values typed

/** A value as its field's type, or why it is not one: never a guessed format. */
export function typed(raw: unknown, type: FieldType, dateSystem: 1900 | 1904 = 1900): { value: Scalar } | { invalid: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { value: null };
  if (type === 'text') return { value: typeof raw === 'string' ? raw.trim() : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : JSON.stringify(raw) };
  if (type === 'number') {
    const n = typeof raw === 'number' ? raw : Number(String(raw).replaceAll(',', '').trim());
    return Number.isFinite(n) ? { value: n } : { invalid: `${String(raw)} is not a number` };
  }
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return { value: raw };
    const t = String(raw).trim().toLowerCase();
    if (['yes', 'y', 'true', '1'].includes(t)) return { value: true };
    if (['no', 'n', 'false', '0'].includes(t)) return { value: false };
    return { invalid: `${String(raw)} is not yes or no` };
  }
  // A date: ISO as written, an ISO timestamp's day, or a spreadsheet's serial date. 03/04/2026 is refused, never read either way.
  const t = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t) && !Number.isNaN(Date.parse(`${t}T00:00:00Z`))) return { value: t };
  if (/^\d{4}-\d{2}-\d{2}T/.test(t) && !Number.isNaN(Date.parse(t))) return { value: t.slice(0, 10) };
  if (/^\d{1,6}(\.\d+)?$/.test(t)) {
    const d = fromSerial(t, dateSystem, 'date');
    if (d !== undefined) return { value: d };
  }
  return { invalid: `${t} is not a date Silo can read without assuming its format (write it as 2026-12-08)` };
}

const shownValue = (v: Scalar) => (v === null ? 'nothing' : String(v));

// ----------------------------------------------------------------------------- the run worked out

export async function evaluate(def: SkillDefinition, given: { tables: ReadonlyMap<string, Table>; values: Readonly<Record<string, Scalar>> },
  find: FindRecords, read: ReadText | undefined, decisions: readonly Decision[], prepared: { by: string }): Promise<Evidence> {
  const fields = order(def);
  if (fields === undefined) throw new Error('the skill\'s fields need one another in a circle');
  const table = given.tables.get(def.items.from);
  if (table === undefined) throw new Error(`no ${def.items.from} was given`);
  const input = def.inputs.find((i) => i.key === def.items.from);
  const columns = input?.kind === 'table' ? input.columns : [];
  const headerOf = new Map(columns.map((c) => [c.key, c.header]));
  const typeOfColumn = new Map(columns.map((c) => [c.key, c.type]));
  const valuesTyped: Record<string, Scalar> = {};
  for (const i of def.inputs) if (i.kind === 'value') valuesTyped[i.key] = given.values[i.key] ?? null;

  // Rows that are wholly empty are not items.
  const rows = table.rows.map((r, i) => ({ r, row: i + 2 })).filter(({ r }) => Object.values(r).some((v) => v.trim() !== ''));
  const items: Item[] = rows.map(({ row }, index) => ({ index, row, label: '', values: {}, flags: [], excluded: false }));
  const programs = new Map<string, ReturnType<typeof compileCel>>();
  const program = (source: string) => {
    let p = programs.get(source);
    if (p === undefined) {
      p = compileCel(source, { item: 'map', values: 'map', value: 'dyn', today: 'string' });
      programs.set(source, p);
    }
    return p;
  };
  const activation = (item: Item, value?: Scalar) => ({
    item: Object.fromEntries(Object.entries(item.values).map(([k, v]) => [k, v.value])), values: valuesTyped, value: value ?? null, today: isoToday(),
  });
  const flag = (code: FlagCode, message: string, severity: 'block' | 'review' = code === 'blocked_by' ? 'block' : 'review'): Flag => ({ code, message, severity });
  const open = (f: Flag) => f.decided === undefined;
  /** Settled: nothing about it is still open (a flag a person decided no longer holds anything up). */
  const okOf = (v: FoundValue | undefined) => v !== undefined && !v.flags.some(open);
  // People's decisions on values, applied as each value is worked out, so what is worked out from it follows.
  const decidedOn = new Map<string, Decision[]>();
  for (const d of decisions) if (d.item >= 0 && d.field !== null) decidedOn.set(`${d.item}:${d.field}`, [...(decidedOn.get(`${d.item}:${d.field}`) ?? []), d]);
  /** Required, then the person's own rules: the flags a value with nothing else open earns. */
  const judged = (it: Item, f: SkillField, value: Scalar): Flag[] => {
    if (value === null) return f.required ? [flag('missing', `${f.label} is required and there is none`, 'block')] : [];
    return f.rules.flatMap((r) => {
      let holds = false;
      try {
        holds = program(r.cel).evaluate(activation(it, value), EXPRESSION_BOUNDS) === true;
      } catch {
        holds = false;
      }
      return holds ? [] : [flag('rule', r.message, 'block')];
    });
  };
  const settle = (it: Item, f: SkillField, found: FoundValue): FoundValue => {
    const said = decidedOn.get(`${it.index}:${f.key}`) ?? [];
    // The value as found is judged first, so what was wrong with it stays in the evidence after a person answers it.
    let v: FoundValue = found.flags.some(open) ? found : { ...found, flags: [...found.flags, ...judged(it, f, found.value)] };
    const set = said.filter((d) => d.decision === 'set').at(-1);
    if (set !== undefined) {
      const t = typed(set.value ?? null, f.type);
      // A person's value is judged by the same rules: theirs must pass them too.
      if (!('invalid' in t)) v = { value: t.value, source: { kind: 'person', by: set.by, at: set.at, note: set.note }, flags: [...v.flags.map((x) => ({ ...x, decided: set })), ...judged(it, f, t.value)] };
      else v = { ...v, flags: [...v.flags, flag('invalid', `the value set: ${t.invalid}`, 'block')] };
    }
    // Confirmed as it is: a flag that blocks cannot be waved through, only answered with a value or by leaving the item out.
    const confirm = said.filter((d) => d.decision === 'confirm').at(-1);
    if (confirm !== undefined) for (const x of v.flags) if (x.severity === 'review' && x.decided === undefined) x.decided = confirm;
    return v;
  };

  // Each lookup worked out once, when the fields it matches on are settled: one record per item, or flagged.
  const lookups = new Map(def.lookups.map((l) => [l.key, l]));
  const propertiesOf = (l: SkillLookup) => [...new Set([...def.fields.flatMap((f) => (f.source.kind === 'record' && f.source.lookup === l.key ? [f.source.property] : [])),
    ...l.match.slice(1).map((m) => m.property), ...(l.orderBy === undefined ? [] : [l.orderBy])])];
  const looked = new Map<string, Map<number, LookupResult>>();
  const choices = new Map<string, Decision>();
  for (const d of decisions) if (d.item >= 0 && d.decision === 'choose' && d.field?.startsWith('lookup:')) choices.set(`${d.item}:${d.field.slice(7)}`, d);
  const lookupFor = async (l: SkillLookup): Promise<Map<number, LookupResult>> => {
    const done = looked.get(l.key);
    if (done !== undefined) return done;
    const [first, ...rest] = l.match;
    const keys = [...new Set(items.map((it) => it.values[first!.field]).filter((v) => okOf(v) && v!.value !== null).map((v) => String(v!.value)))];
    const found: Found = keys.length === 0 ? new Map<string, FoundRecord[]>() : await find({ objectType: l.objectType, property: first!.property, keys, read: propertiesOf(l) });
    const out = new Map<number, LookupResult>();
    for (const it of items) {
      const keyValues = l.match.map((m) => it.values[m.field]);
      if (keyValues.some((v) => !okOf(v) || v!.value === null)) {
        out.set(it.index, { candidates: [], flags: [flag('blocked_by', `not looked up: ${l.match.map((m) => m.field).join(' and ')} ${keyValues.length > 1 ? 'are' : 'is'} not settled`)] });
        continue;
      }
      const candidates = (found.get(String(keyValues[0]!.value)) ?? [])
        .filter((c) => rest.every((m) => norm(c.values[m.property] as Scalar ?? null, true) === norm(it.values[m.field]!.value, true)));
      const keysSaid = l.match.map((m) => `${m.property} ${shownValue(it.values[m.field]!.value)}`).join(', ');
      // A person's choice among the records found stands, while the record they chose is still among them.
      const choice = choices.get(`${it.index}:${l.key}`);
      const chosenByPerson = choice === undefined ? undefined : candidates.find((c) => c.id === String(choice.value));
      if (chosenByPerson !== undefined) {
        out.set(it.index, { candidates, record: chosenByPerson, chosenBy: { by: choice!.by, at: choice!.at, note: choice!.note }, flags: [] });
        continue;
      }
      if (candidates.length === 0) {
        // Where some records' systems disagree on the property matched, nothing found is not "none": one of those may be it.
        const disputed = found.leftOutForDispute ?? 0;
        const instead = (found.agreedOn ?? []).filter((p) => p !== first!.property);
        out.set(it.index, { candidates, flags: [flag('not_found', disputed === 0 ? `no ${l.objectType} with ${keysSaid}`
          : `no ${l.objectType} with ${keysSaid} that its systems agree on; ${disputed} ${l.objectType} record${disputed === 1 ? '\'s' : 's\''} systems disagree on ${first!.property}, and one may be it`
            + `${instead.length > 0 ? `: match on ${instead.join(' or ')} instead, or set the values here` : ': set the values here'}`, 'block')] });
        continue;
      }
      if (candidates.length === 1) {
        out.set(it.index, { candidates, record: candidates[0]!, flags: [] });
        continue;
      }
      if (l.choose !== 'latest' || l.orderBy === undefined) {
        out.set(it.index, { candidates, flags: [flag('ambiguous', `${candidates.length} ${l.objectType} records have ${keysSaid}: Silo does not choose one`, 'block')] });
        continue;
      }
      const ordered = [...candidates].sort((a, b) => String(b.values[l.orderBy!] ?? '').localeCompare(String(a.values[l.orderBy!] ?? ''), undefined, { numeric: true }));
      if (String(ordered[0]!.values[l.orderBy] ?? '') === String(ordered[1]!.values[l.orderBy] ?? '')) {
        out.set(it.index, { candidates, flags: [flag('ambiguous', `${candidates.length} ${l.objectType} records have ${keysSaid} and the same ${l.orderBy}: Silo does not choose one`, 'block')] });
        continue;
      }
      out.set(it.index, { candidates, record: ordered[0]!, chosenFrom: candidates.length, flags: [] });
    }
    looked.set(l.key, out);
    return out;
  };

  for (const f of fields) {
    const s = f.source;
    if (s.kind === 'record') {
      const lookup = lookups.get(s.lookup)!;
      const results = await lookupFor(lookup);
      for (const it of items) {
        const r = results.get(it.index)!;
        if (r.record === undefined) {
          // The lookup's own flag, said once for the item on each field read from it; a field that is not required is flagged for review only where none was found.
          it.values[f.key] = settle(it, f, { value: null, source: { kind: 'none' }, flags: r.flags.map((x) => (x.code === 'not_found' && !f.required ? { ...x, severity: 'review' as const } : { ...x })) });
          continue;
        }
        const chosen = r.record;
        const source: Provenance = { kind: 'record', objectType: lookup.objectType, objectId: chosen.id, property: s.property, records: [...chosen.records], ...(r.chosenFrom === undefined ? {} : { chosenFrom: r.chosenFrom }), ...(r.chosenBy === undefined ? {} : { chosenBy: r.chosenBy }) };
        if (chosen.withheld.includes(s.property)) {
          it.values[f.key] = settle(it, f, { value: null, source, flags: [flag('withheld', `${s.property} of this ${lookup.objectType} is not visible to you`, 'block')] });
          continue;
        }
        const t = typed(chosen.values[s.property], f.type);
        it.values[f.key] = settle(it, f, 'invalid' in t ? { value: null, source, flags: [flag('invalid', t.invalid, 'block')] } : { value: t.value, source, flags: [] });
      }
    } else {
      for (const it of items) {
        const row = rows[it.index]!;
        let found: FoundValue;
        if (s.kind === 'column') {
          const t = typed(row.r[headerOf.get(s.column) ?? ''], typeOfColumn.get(s.column) === 'date' || f.type === 'date' ? 'date' : f.type, table.dateSystem);
          const source: Provenance = { kind: 'column', table: table.name, row: row.row, header: headerOf.get(s.column) ?? s.column };
          found = 'invalid' in t ? { value: null, source, flags: [flag('invalid', t.invalid, 'block')] } : { value: t.value, source, flags: [] };
        } else if (s.kind === 'value') {
          const t = typed(valuesTyped[s.input], f.type);
          found = 'invalid' in t ? { value: null, source: { kind: 'value', input: s.input }, flags: [flag('invalid', t.invalid, 'block')] } : { value: t.value, source: { kind: 'value', input: s.input }, flags: [] };
        } else if (s.kind === 'constant') {
          found = { value: s.value, source: { kind: 'constant' }, flags: [] };
        } else if (s.kind === 'person') {
          // Required, a person enters it before anything is produced; optional, they may.
          found = { value: null, source: { kind: 'none' }, flags: f.required ? [flag('person_needed', 'a person enters this when they review it', 'block')] : [] };
        } else if (s.kind === 'rule') {
          const needed = needs(f, matchesOf(def)).filter((n) => !okOf(it.values[n]));
          if (needed.length > 0) found = { value: null, source: { kind: 'rule', cel: s.cel }, flags: [flag('blocked_by', `not worked out: ${needed.join(', ')} ${needed.length > 1 ? 'are' : 'is'} not settled`)] };
          else {
            try {
              const v = program(s.cel).evaluate(activation(it), EXPRESSION_BOUNDS);
              const t = typed(v, f.type);
              found = 'invalid' in t ? { value: null, source: { kind: 'rule', cel: s.cel }, flags: [flag('invalid', t.invalid, 'block')] } : { value: t.value, source: { kind: 'rule', cel: s.cel }, flags: [] };
            } catch {
              found = { value: null, source: { kind: 'rule', cel: s.cel }, flags: [flag('invalid', 'the rule could not be worked out for this item', 'block')] };
            }
          }
        } else {
          // Silo's AI reading a text: never trusted unchecked; a person confirms it unless a rule settles it.
          const from = it.values[s.from];
          if (!okOf(from) || from!.value === null || read === undefined) {
            found = { value: null, source: { kind: 'read', from: s.from, callId: null }, flags: [flag(read === undefined ? 'unconfirmed' : 'blocked_by', read === undefined ? 'Silo\'s AI cannot read text here' : `not read: ${s.from} is not settled`)] };
          } else {
            const got = await read({ text: String(from!.value), instruction: s.instruction, type: f.type });
            const t = typed(got.value, f.type);
            found = 'invalid' in t || t.value === null
              ? { value: null, source: { kind: 'read', from: s.from, callId: got.callId }, flags: [flag('not_found', 'Silo\'s AI found no value in the text')] }
              : { value: t.value, source: { kind: 'read', from: s.from, callId: got.callId }, flags: f.rules.length > 0 ? [] : [flag('unconfirmed', 'read by Silo\'s AI: a person confirms it')] };
          }
        }
        it.values[f.key] = settle(it, f, found);
      }
    }
  }
  for (const it of items) it.label = it.values[def.items.label]?.value === null || it.values[def.items.label] === undefined ? `Row ${it.row}` : String(it.values[def.items.label]!.value);

  // Checks across each item's fields: only over fields that are settled.
  for (const c of def.checks) {
    const reads = [...c.cel.matchAll(/\bitem\.([a-z][a-z0-9_]*)/g)].map((m) => m[1]!);
    for (const it of items) {
      if (reads.some((k) => !okOf(it.values[k]))) continue;
      let holds = false;
      try {
        holds = program(c.cel).evaluate(activation(it), EXPRESSION_BOUNDS) === true;
      } catch {
        holds = false;
      }
      if (!holds) it.flags.push(flag('check', `${c.label}: ${c.message}`, c.severity));
    }
  }

  // The comparison with the reference: matched on every key, each compared field the same, nothing missing either side.
  const runFlags: Flag[] = [];
  const cmp = def.comparison;
  if (cmp !== undefined) {
    const ref = given.tables.get(cmp.against);
    const refInput = def.inputs.find((i) => i.key === cmp.against);
    const refHeader = new Map(refInput?.kind === 'table' ? refInput.columns.map((c) => [c.key, c.header]) : []);
    const refType = new Map(refInput?.kind === 'table' ? refInput.columns.map((c) => [c.key, c.type]) : []);
    // A reference without the columns it is matched and compared on is the wrong file, or read wrongly: said once, and no
    // item is matched against it (never every item flagged as missing from a list that could not be read).
    const lacking = ref === undefined ? [] : [...new Set([...cmp.on, ...cmp.compare].map((c) => refHeader.get(c.column) ?? c.column))].filter((h) => !ref.header.includes(h));
    if (ref === undefined) runFlags.push(flag('missing', `no ${cmp.label} reference was given`, 'block'));
    else if (lacking.length > 0) {
      runFlags.push(flag('missing', `the ${refInput?.label ?? cmp.against} given has no column ${lacking.map((h) => `"${h}"`).join(', ')} (its first row reads ${ref.header.slice(0, 6).map((h) => `"${h}"`).join(', ') || 'nothing'}): give the right file, or the list as its first sheet`, 'block'));
    } else {
      const refRows = ref.rows.map((r, i) => ({ r, row: i + 2 })).filter(({ r }) => Object.values(r).some((v) => v.trim() !== ''));
      const refValue = (r: Record<string, string>, column: string, type: FieldType): Scalar => {
        const t = typed(r[refHeader.get(column) ?? ''], refType.get(column) ?? type, ref.dateSystem);
        return 'invalid' in t ? (r[refHeader.get(column) ?? ''] ?? null) : t.value;
      };
      const fieldType = (k: string) => def.fields.find((x) => x.key === k)?.type ?? 'text';
      const refKey = (r: Record<string, string>) => cmp.on.map((o) => norm(refValue(r, o.column, fieldType(o.field)), cmp.ignoreCase)).join('\u0000');
      const byKey = new Map<string, typeof refRows>();
      for (const rr of refRows) byKey.set(refKey(rr.r), [...(byKey.get(refKey(rr.r)) ?? []), rr]);
      const used = new Set<number>();
      for (const it of items) {
        if (cmp.on.some((o) => !okOf(it.values[o.field]))) continue;
        const k = cmp.on.map((o) => norm(it.values[o.field]!.value, cmp.ignoreCase)).join('\u0000');
        const matched = byKey.get(k) ?? [];
        if (matched.length === 0) {
          it.flags.push(flag('no_reference', `not in the ${cmp.label}`, 'review'));
          continue;
        }
        if (matched.length > 1) {
          it.flags.push(flag('ambiguous', `${matched.length} rows of the ${cmp.label} match it: Silo does not choose one`, 'block'));
          for (const m of matched) used.add(m.row);
          continue;
        }
        used.add(matched[0]!.row);
        for (const c of cmp.compare) {
          const v = it.values[c.field];
          if (v === undefined || v.flags.length > 0) continue;
          const theirs = refValue(matched[0]!.r, c.column, fieldType(c.field));
          if (norm(v.value, cmp.ignoreCase) !== norm(theirs, cmp.ignoreCase)) {
            const label = def.fields.find((x) => x.key === c.field)?.label ?? c.field;
            v.flags.push(flag('differs', `${label} is ${shownValue(v.value)}; the ${cmp.label} has ${shownValue(theirs)} (row ${matched[0]!.row})`, 'review'));
          }
        }
      }
      for (const rr of refRows) {
        if (used.has(rr.row)) continue;
        const said = cmp.on.map((o) => `${shownValue(refValue(rr.r, o.column, 'text'))}`).join(', ');
        runFlags.push(flag('no_reference', `row ${rr.row} of the ${cmp.label} (${said}) has no item`, 'review'));
      }
    }
  }

  // People's decisions on what the checks and the comparison flagged: a difference accepted, an item left out.
  for (const d of decisions) {
    if (d.item === -1) {
      const f = runFlags[Number(d.field ?? -1)];
      if (f !== undefined && d.decision === 'confirm') f.decided = d;
      continue;
    }
    const it = items[d.item];
    if (it === undefined) continue;
    if (d.decision === 'exclude') {
      it.excluded = true;
      for (const f of it.flags) f.decided = d;
      for (const v of Object.values(it.values)) for (const f of v.flags) f.decided = d;
      continue;
    }
    if (d.field === null) {
      if (d.decision === 'confirm') for (const f of it.flags) if (f.severity === 'review') f.decided = d;
      continue;
    }
    // A value's own flags were decided as it was worked out; a difference the comparison found is decided here.
    const v = it.values[d.field];
    if (v === undefined || d.decision !== 'confirm') continue;
    for (const f of v.flags) if (f.severity === 'review' && f.decided === undefined) f.decided = d;
  }
  // Each lookup that found several records for an item and chose none: the records, for a person to choose between.
  for (const [key, results] of looked) {
    const l = lookups.get(key)!;
    const read = propertiesOf(l);
    for (const it of items) {
      const r = results.get(it.index);
      if (r === undefined || r.record !== undefined || r.candidates.length < 2) continue;
      (it.choices ??= []).push({
        lookup: key, label: l.label,
        candidates: r.candidates.slice(0, 20).map((c) => ({ id: c.id, values: Object.fromEntries([l.match[0]!.property, ...read].filter((p) => !c.withheld.includes(p)).map((p) => [p, (c.values[p] ?? null) as Scalar])) })),
      });
    }
  }
  const itemOpen = (it: Item) => !it.excluded && (it.flags.some(open) || Object.values(it.values).some((v) => v.flags.some(open)));
  const flagged = items.filter((it) => it.flags.length > 0 || Object.values(it.values).some((v) => v.flags.length > 0)).length;
  return {
    items, flags: runFlags,
    counts: { items: items.length, ok: items.length - flagged, flagged, open: items.filter(itemOpen).length + runFlags.filter(open).length },
  };
}

// ----------------------------------------------------------------------------- the deliverable's values

/** What a deliverable is filled with: each included item's fields, every flag with how it was decided, the run's values. */
export function fillingOf(def: SkillDefinition, evidence: Evidence, facts: { today: string; preparedBy: string; skill: string; version: number },
  given: Readonly<Record<string, Scalar>>, entered: Readonly<Record<string, Scalar>>, deliverable: SkillDefinition['deliverables'][number])
  : { values: Record<string, Scalar>; lists: { items: Record<string, Scalar>[]; flags: Record<string, Scalar>[] } } {
  const included = evidence.items.filter((it) => !it.excluded);
  const decision = (f: Flag) => (f.decided === undefined ? 'open' : f.decided.decision === 'set' ? `set by a person${f.decided.note === null ? '' : `: ${f.decided.note}`}`
    : f.decided.decision === 'exclude' ? `left out${f.decided.note === null ? '' : `: ${f.decided.note}`}` : `accepted${f.decided.note === null ? '' : `: ${f.decided.note}`}`);
  const labelOf = (k: string) => def.fields.find((f) => f.key === k)?.label ?? k;
  // What was flagged, each said once: what followed from another flag (not looked up, not worked out) is left out, and an
  // item left out is one line, its first cause.
  // An item's own flag is named by what raised it: a check by its label (its message after it), anything else as the item.
  const ownField = (f: Flag): { field: string; f: Flag } => {
    const at = f.code === 'check' ? f.message.indexOf(': ') : -1;
    return at > 0 ? { field: f.message.slice(0, at), f: { ...f, message: f.message.slice(at + 2) } } : { field: 'The item', f };
  };
  const causes = (it: Item) => [
    ...it.flags.map(ownField),
    ...Object.entries(it.values).flatMap(([k, v]) => v.flags.filter((f) => f.code !== 'blocked_by').map((f) => ({ field: labelOf(k), f }))),
  ];
  // Which record was read where several were found: chosen by a person (with why), or the latest by the skill's rule.
  const chosen = (it: Item) => {
    const seen = new Set<string>();
    return Object.values(it.values).flatMap((v) => {
      const s = v.source;
      if (s.kind !== 'record' || (s.chosenBy === undefined && s.chosenFrom === undefined) || seen.has(s.objectId)) return [];
      seen.add(s.objectId);
      const lookup = def.lookups.find((l) => l.objectType === s.objectType);
      return [{
        item_label: it.label, field: lookup?.label ?? s.objectType,
        message: s.chosenBy !== undefined ? 'several records were found; a person chose the one read' : `${s.chosenFrom} records were found; the latest by ${lookup?.orderBy ?? 'its order'} was read`,
        decision: s.chosenBy !== undefined ? `chosen${s.chosenBy.note === null ? '' : `: ${s.chosenBy.note}`}` : 'chosen by the skill\'s rule',
      }];
    });
  };
  const flags = [
    ...evidence.items.flatMap((it) => {
      const all = causes(it);
      if (it.excluded) {
        const first = all[0];
        return first === undefined ? [] : [{ item_label: it.label, field: first.field, message: first.f.message, decision: decision(first.f) }];
      }
      // One message said for several fields from one record (none found) is said once.
      const said = new Set<string>();
      return [
        ...all.filter(({ f }) => (said.has(f.message) ? false : (said.add(f.message), true))).map(({ field, f }) => ({ item_label: it.label, field, message: f.message, decision: decision(f) })),
        ...chosen(it),
      ];
    }),
    ...evidence.flags.map((f) => ({ item_label: '', field: 'The work as a whole', message: f.message, decision: decision(f) })),
  ];
  const values: Record<string, Scalar> = {};
  for (const v of deliverable.values) {
    const from = v.from;
    values[v.key] = from.kind === 'value' ? given[from.input] ?? null : from.kind === 'person' ? entered[v.key] ?? null : from.kind === 'constant' ? from.value
      : from.fact === 'today' ? facts.today : from.fact === 'items' ? included.length : from.fact === 'flagged' ? evidence.counts.flagged
        : from.fact === 'decided' ? flags.filter((f) => f.decision !== 'open').length : from.fact === 'prepared_by' ? facts.preparedBy : from.fact === 'skill' ? facts.skill : facts.version;
  }
  return { values, lists: { items: included.map((it) => Object.fromEntries(Object.entries(it.values).map(([k, v]) => [k, v.value]))), flags } };
}

/** Whether the run may be produced: nothing open, and every value a person enters entered. */
export const ready = (evidence: Evidence): boolean => evidence.counts.open === 0;

// ----------------------------------------------------------------------------- a version tested on a case (J5)

/** Where a version's answer on a case differs from the case's known answers: by the expected item's position and the field's key. */
export interface Difference { item: number; field: string | null; kind: 'value' | 'flagged' | 'unflagged' | 'missing_item' | 'extra_item' }

const same = (a: Scalar, b: Scalar): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-9 : a === b);

/**
 * A version's run on a case against the case's known answers (the kept run, as people settled it). It must never give a
 * different answer silently:
 * - a value the skill found itself in the case is found again, the same, and not newly flagged;
 * - a value a person set or accepted is found the same, or is flagged for a person again (never a different value unflagged);
 * - an item a check or lookup flagged is flagged for the same reasons again, and nothing clear is newly flagged;
 * - the same items, matched by what names them.
 */
export function compareEvidence(expected: Evidence, actual: Evidence): Difference[] {
  const out: Difference[] = [];
  const key = (label: string) => label.trim().toLowerCase();
  const byLabel = new Map(actual.items.map((it) => [key(it.label), it]));
  const seen = new Set<string>();
  for (const e of expected.items) {
    if (e.excluded) continue;
    const a = byLabel.get(key(e.label));
    if (a === undefined) {
      out.push({ item: e.index, field: null, kind: 'missing_item' });
      continue;
    }
    seen.add(key(e.label));
    // The item's own flags (checks, lookups) by reason: none lost, none new.
    const count = (flags: readonly Flag[]) => flags.reduce((m, x) => m.set(x.code, (m.get(x.code) ?? 0) + 1), new Map<string, number>());
    const was = count(e.flags);
    const now = count(a.flags);
    if ([...was].some(([code, n]) => (now.get(code) ?? 0) < n)) out.push({ item: e.index, field: null, kind: 'unflagged' });
    if ([...now].some(([code, n]) => (was.get(code) ?? 0) < n)) out.push({ item: e.index, field: null, kind: 'flagged' });
    for (const [field, ev] of Object.entries(e.values)) {
      const av = a.values[field];
      if (av === undefined) {
        out.push({ item: e.index, field, kind: 'value' });
        continue;
      }
      const aOpen = av.flags.some((f) => f.decided === undefined);
      const settledByPerson = ev.source.kind === 'person' || ev.flags.length > 0;
      if (settledByPerson) {
        if (!aOpen && !same(av.value, ev.value)) out.push({ item: e.index, field, kind: 'value' });
      } else if (aOpen) out.push({ item: e.index, field, kind: 'flagged' });
      else if (!same(av.value, ev.value)) out.push({ item: e.index, field, kind: 'value' });
    }
  }
  for (const a of actual.items) if (!seen.has(key(a.label)) && !expected.items.some((e) => e.excluded && key(e.label) === key(a.label))) out.push({ item: -1, field: null, kind: 'extra_item' });
  return out;
}
