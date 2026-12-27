// What a link means (C.H.A.O.S stage 6, ENG-642; v1.2 item 1). Structural truth, that one field's values are another's
// keys, is not business meaning: an asset's manufacturer and its supplier can both hold supplier codes, and a batch's
// test station can hold codes that happen to be stores'. Every join passes; only the meaning tells them apart. So each
// pattern carries a meaning: its role (what the field holding the key calls the record it names), its direction (the
// holder names the target) and its authority, the source of that meaning:
//   - declared: the source's own key, or a link a person declared through ontology governance;
//   - person:   a person confirmed the link, in their own words where they gave them;
//   - documented: documentation says it (stage 7): a data dictionary naming what the field refers to, or a signed vendor
//               schema pack written from the vendor's public documentation;
//   - names:    the source's names say it: the field is named for the key or the record it refers to (D408's affinity:
//               the same field name, the same name less _code/_no/_id, or the other object's name in it), or in an
//               abbreviation of it (stage 12: PRJ_CD for a project code, CCTR for a cost centre), or, between records of
//               one kind, for one replacing another (superseded_by, replaces);
//   - none:     the values alone. The field names something else ("station", "manufacturer"), so nothing says that what
//               it names is the record it matches. A person says whether it is.
// A meaning is established by any authority but none. Matching names are a signal from the source's own metadata,
// never proof that a join holds: the values prove that. Pure functions; names only, never a value.

export const snake = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
/** A field's name less the word saying it holds a key. */
export const stem = (s: string): string => snake(s).replace(/_(code|cd|no|nr|num|number|id|ref|key)$/, '');
export const singular = (s: string): string => snake(s).replace(/ies$/, 'y').replace(/(?<!s)s$/, '');
/** A kind of record named in words, one of them: "batches" is a batch (words only; affinity keeps D408's singular). */
export const noun = (s: string): string => snake(s).replace(/ies$/, 'y').replace(/(ch|sh|x|ss)es$/, '$1').replace(/(?<!s)s$/, '').replace(/_/g, ' ');

/**
 * ENG-801: words that, following a record's name, make the field one of its measures or details rather than the record
 * itself: a rental_duration is a number of days, an order_date a date, a customer_name a name. Plain English, for any
 * system. A key's own words (code, no, id, number, ref, key) are not among them: a customer_number names the customer.
 */
const DETAIL_WORDS: ReadonlySet<string> = new Set([
  'duration', 'count', 'total', 'sum', 'amount', 'amt', 'qty', 'quantity', 'date', 'dt', 'time', 'timestamp', 'name', 'desc', 'description',
  'title', 'status', 'type', 'rate', 'length', 'value', 'price', 'cost', 'rating', 'score', 'level', 'size', 'weight', 'days', 'hours',
  'minutes', 'years', 'age', 'flag', 'percent', 'pct', 'balance', 'limit', 'text', 'note', 'notes', 'comment', 'comments', 'address', 'email',
  'phone', 'url', 'year', 'month', 'period', 'version', 'seq', 'sequence', 'index', 'rank', 'width', 'height', 'depth', 'volume', 'average', 'avg',
]);
/** Whether the words from `at` on are a record's name and nothing describing it: no detail word follows (pure, ENG-801). */
const namesRecord = (words: readonly string[], at: number, length: number): boolean => !DETAIL_WORDS.has(words[at + length] ?? '');
/** Where a run of words appears in another, as a whole word or words, naming the record (pure). */
function namedAt(field: string, name: string): boolean {
  const words = snake(field).split('_');
  const run = name.split('_');
  for (let i = 0; i + run.length <= words.length; i += 1) {
    if (run.every((w, j) => words[i + j] === w) && namesRecord(words, i, run.length)) return true;
  }
  return false;
}

/**
 * Whether a field's name says it refers to the other object's key (pure; D408). ENG-801: the other object named in it
 * counts only where no detail word follows it (rental_duration is a number of days, not a rental).
 */
export function affinity(field: string, targetObject: string, targetField: string): boolean {
  const f = snake(field);
  const t = snake(targetField);
  const object = singular(targetObject);
  return f === t || (stem(f) !== '' && stem(f) === stem(t)) || (object.length >= 3 && (stem(f) === object || (!object.includes('_') && namedAt(f, object))));
}

/**
 * Whether a field's name holds the key's own name as a word (pure): "installed_part" holds a part_number, "charged_cost_centre"
 * a cost_centre_code. Wider than D408's affinity, which decides discovery's confidence and is left as it is: here the
 * name only says what the field means, never whether the values join. ENG-801: not where a detail word follows it
 * (rental_duration, customer_name).
 */
export function namesKey(field: string, targetField: string): boolean {
  const key = stem(targetField);
  return key.length >= 3 && namedAt(field, key);
}

/**
 * Whether a field's name is an abbreviation of the record or key it refers to (pure; stage 12, ENG-649): a legacy
 * system's PRJ_CD for a project_code, EMPNO for an employee, CC_CD, COSTC or CCTR for a cost centre. The name, less the
 * word saying it holds a key (written with or without an underscore: PRTNO), reads as pieces in order, one for each of
 * the target's words, each piece that word's first letter followed by some of its letters in order. A target of one
 * word needs three letters of it at least ("pt" could be many things), or the whole word. Deterministic: the source's
 * own names, never a model. Wider than affinity, which decides discovery's confidence and is left as it is: this only
 * says what the field means, never whether the values join, and a synonym (VENDOR for a supplier) is not an
 * abbreviation: a person or documentation says what it means.
 */
export function abbreviates(field: string, targetObject: string, targetField: string): boolean {
  const name = snake(field).replace(/(?:_|(?<=[a-z]{2}))(code|cd|no|nr|num|number|id|ref|key)$/, '').replace(/_/g, '');
  if (name.length < 2) return false;
  const forms = [singular(targetObject).split('_'), stem(targetField).split('_')];
  return forms.some((words) => words.length > 0 && words.every((w) => w.length > 0) && readsAs(name, words, words.length === 1));
}

const inOrder = (piece: string, word: string): boolean => {
  let i = 0;
  for (const c of word) if (c === piece[i]) i += 1;
  return i === piece.length;
};

function readsAs(name: string, words: readonly string[], single: boolean): boolean {
  if (words.length === 0) return name.length === 0;
  const [word, ...rest] = words as [string, ...string[]];
  if (name.length === 0 || name[0] !== word[0]) return false;
  for (let k = name.length; k >= 1; k -= 1) {
    const piece = name.slice(0, k);
    if (rest.length === 0 && k !== name.length) continue;
    if (single && k < 3 && piece !== word) continue;
    if (inOrder(piece, word) && readsAs(name.slice(k), rest, single)) return true;
  }
  return false;
}

/**
 * Whether two fields of one record, each naming a record of the same kind, say one is within the other (pure): a bill
 * of materials' parent and child, an assembly and its component. Otherwise they are two roles the holding record gives
 * (a batch's planned part and its fitted part), never records within each other: the names, not the values, say which.
 */
const CONTAINS = /(^|_)(parent|child|children|assembly|assy|component|comp|subassembly|sub|super|upper|lower|contains|contained|within|whole)(_|$)/;
export function containment(a: string, b: string): boolean {
  return CONTAINS.test(snake(a)) || CONTAINS.test(snake(b));
}

/** A field naming the record that replaced this one, or the one this replaced (pure): between records of one kind. */
const REPLACED_BY = /(^|_)(superseded|replaced|succeeded)_by(_|$)|(^|_)(successor|superseding|replacement)(_|$)/;
const REPLACES = /(^|_)(supersedes|replaces|predecessor|superseded|replaced)(_|$)/;

export type Replacement = 'replaced_by' | 'replaces';
export function replacementOf(field: string): Replacement | undefined {
  const f = snake(field);
  if (REPLACED_BY.test(f)) return 'replaced_by';
  return REPLACES.test(f) ? 'replaces' : undefined;
}

/** What a field calls the record it names, in words (pure): its name less the word saying it holds a key. */
export function roleOf(field: string, targetObject: string): string {
  const words = stem(field).replace(/_/g, ' ').trim();
  // A field that is only a key's word ("id", "code") calls it by the record it names.
  return words === '' || /^(code|cd|no|nr|num|number|id|ref|key)$/.test(words) ? singular(targetObject).replace(/_/g, ' ') : words;
}

/** ai (ENG-788): Silo's AI read what a field named for a role names, its values having held; never above a person. */
export type MeaningAuthority = 'declared' | 'person' | 'documented' | 'names' | 'behaviour' | 'learned' | 'ai' | 'none';
/** ENG-788: what Silo's AI said a field named for a role names, and why. */
export interface AiMeaning { role: string; reasons: string }
/**
 * ENG-790: what the link's records showed about it (utils/linkBehaviour.util.ts): supported (they behave as references
 * to the records named, by time or agreement with another path), contradicted (by time: no more within the named records'
 * lives than chance), or neither; and why, in words.
 */
/**
 * ENG-800: what Silo learned from a person's answer about other links, applied to this one: the answer for fields of this
 * name holding this key (yes, with the role, or no); and whether its system holds other parties' look-alike codes, so its
 * names stand only where its records could check them. `words` says why, for the reader.
 */
export interface LessonMeaning { answer?: 'yes' | 'no' | undefined; role?: string | null | undefined; system?: boolean | undefined; words?: string | undefined }

export interface BehaviourMeaning {
  verdict: 'supports' | 'contradicts' | 'insufficient'; words: string;
  /**
   * ENG-794: whether the records could have contradicted the link: a time test ran over enough records, against a life
   * chance would miss often enough. Only then may Silo's AI's reading settle what it means.
   */
  checked?: boolean | undefined;
}
/** target: the field is named for what it refers to; role: it names something else; replacement: one record replacing another. */
export type MeaningSays = 'target' | 'role' | 'replacement';

export interface LinkMeaning {
  /** What the holder's field calls the record it names, in words ("ordered part", "station"), or a person's words. */
  role: string;
  says: MeaningSays;
  /** For a replacement: whether the holder's record was replaced by the one it names, or replaced it. */
  replacement?: Replacement | undefined;
  authority: MeaningAuthority;
  /** A person's own words for the link, where they gave them when confirming it. */
  words: string | null;
  /** What documentation says the field is (a dictionary's description, a vendor pack's meaning), where it says (stage 7). */
  documented: string | null;
  /** ENG-788: why Silo's AI read the field so, where its reading settled the meaning; ENG-790: what its records showed. */
  reasons?: string | null;
  /** Declared, confirmed by a person, said by documentation or the source's names, or read by Silo's AI: used as fact only once it is. */
  established: boolean;
}

export interface MeaningEnds {
  holder: { connectionId: string; object: string; field: string };
  target: { connectionId: string; object: string; field: string };
}

/**
 * A pattern's meaning (pure). `origin` is the pattern's (declared_key and person_declared are the source's or a person's
 * own); `confirmed`, that a person confirmed it; `words`, theirs, where given; `extraHolderFields`, a key of several
 * fields' further holder fields, any of which may be the one named for the key.
 */
export function meaningOf(ends: MeaningEnds, origin: string, confirmed: boolean, words: string | null = null,
  extra: readonly { holderField: string; targetField: string }[] = [], documented: string | null = null, ai: AiMeaning | null = null,
  behaviour: BehaviourMeaning | null = null, lesson: LessonMeaning | null = null): LinkMeaning {
  const self = ends.holder.connectionId === ends.target.connectionId && ends.holder.object === ends.target.object;
  const replacement = self ? replacementOf(ends.holder.field) : undefined;
  const keys = [{ holderField: ends.holder.field, targetField: ends.target.field }, ...extra];
  const named = keys.some((k) => affinity(k.holderField, ends.target.object, k.targetField) || namesKey(k.holderField, k.targetField));
  // Stage 12 (ENG-649): or in an abbreviation of the record or key it refers to (PRJ_CD for a project code).
  const abbreviated = !named && keys.some((k) => abbreviates(k.holderField, ends.target.object, k.targetField));
  const says: MeaningSays = replacement !== undefined ? 'replacement' : named || abbreviated ? 'target' : 'role';
  // ENG-790: a field named for a role that nothing else settles is settled by how its records behave, where they show it;
  // ENG-788, ENG-794: else by Silo's AI's reading, where it gave one, only where its records could have contradicted it and
  // did not. Never on the AI's word alone: where nothing could check it, its reading waits for a person, ready to confirm.
  // ENG-796: a name is a reading too: where the records contradict it, it is overruled and the link waits for a person.
  // ENG-800: a person's lesson about fields of this name holding this key stands over a name or a reading (no: it waits;
  // yes: learned, unless its records contradict it); in a system holding others' look-alike codes, a name stands only
  // where its records could have contradicted it and did not.
  const contradicted = behaviour?.verdict === 'contradicts';
  const nameStands = says !== 'role' && !contradicted && (lesson?.system !== true || behaviour?.checked === true);
  const authority: MeaningAuthority = origin === 'declared_key' || origin === 'person_declared' ? 'declared'
    : confirmed ? 'person' : documented !== null ? 'documented' : lesson?.answer === 'no' ? 'none' : nameStands ? 'names'
      : behaviour?.verdict === 'supports' ? 'behaviour'
        : lesson?.answer === 'yes' && !contradicted ? 'learned'
          : ai !== null && behaviour?.checked === true && !contradicted ? 'ai' : 'none';
  return {
    // An abbreviation calls the record by its own name ("prj" is the project).
    role: words ?? (authority === 'ai' ? ai!.role : authority === 'learned' && lesson?.role ? lesson.role
      : abbreviated ? singular(ends.target.object).replace(/_/g, ' ') : roleOf(ends.holder.field, ends.target.object)), says,
    ...(replacement === undefined ? {} : { replacement }),
    authority, words, documented,
    ...(authority === 'ai' ? { reasons: ai!.reasons } : authority === 'behaviour' ? { reasons: behaviour!.words }
      : authority === 'learned' && lesson?.words !== undefined ? { reasons: lesson.words } : {}), established: authority !== 'none',
  };
}

/** A link's meaning in words, for the model and for people: "each batch names its ordered part in ordered_part_no". */
export function meaningPhrase(m: Pick<LinkMeaning, 'role' | 'says' | 'replacement'>, holder: string, target: string, field: string): string {
  if (m.says === 'replacement') {
    return m.replacement === 'replaced_by' ? `each ${holder} names the ${target} that replaced it, in ${field}` : `each ${holder} names the ${target} it replaced, in ${field}`;
  }
  const role = m.role.toLowerCase();
  const plain = role === target.toLowerCase() || singular(role) === singular(target);
  return plain ? `each ${holder} names its ${target} in ${field}` : `each ${holder} names its ${role} in ${field}, a ${target}`;
}

/**
 * The data types whose values describe a record rather than name one: dates, times, amounts, measures and flags. A
 * field of one of these that is not its records' declared key is unique only by chance, so it names no record.
 */
export const VALUE_TYPES: ReadonlySet<string> = new Set(['date', 'timestamp', 'duration', 'decimal', 'money', 'boolean']);

const VALUE_WORDS: Readonly<Record<string, string>> = {
  date: 'a date', timestamp: 'a time', duration: 'a duration', decimal: 'an amount', money: 'an amount of money', boolean: 'a yes or no',
};

/**
 * The typed-ends test (pure): why a link into this field cannot mean a reference, or undefined where it may. A key the
 * source declares (its identifier, or a field it declares unique) may be of any type: a date can be a calendar's key.
 */
export function valueNotKey(target: { object: string; field: string; declaredKey: boolean; dataType: string | undefined; money: boolean }): string | undefined {
  if (target.declaredKey || target.dataType === undefined) return undefined;
  const type = target.money ? 'money' : target.dataType;
  if (!VALUE_TYPES.has(type)) return undefined;
  return `${target.object}.${target.field} is ${VALUE_WORDS[type]}, not a key: its values are each different by chance and name no record`;
}
