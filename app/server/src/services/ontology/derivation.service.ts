// Derivation and confirmation (spec 22). Derivation reads a connection's declared structure
// (objects, fields, identifiers, foreign keys) and proposes, filled in, an object type per
// source object and a link type per declared foreign key between them, each with its
// confidence and the evidence that produced it. Proposals live on their own derivation
// branch, never on main, and nothing exists until a person confirms it.
//
// A person holding ontology.confirm, who did not request the derivation, accepts, corrects
// or rejects each decision. What they accept is committed on the derivation branch with
// them as the confirmer of every mapping, and their decision is the proposal's
// ontology.confirm approval; merge then brings it to main. Decisions left undecided move to
// a fresh derivation proposal, so the confident part can merge while the rest waits.
//
// Field profiles (spec 22.3) are taken first, best effort, through connect-runtime, which
// returns counts only (profiles.service.ts); with them an identifier is confirmed unique or
// flagged, a title is ranked by distinctness when no field is named for one, and a field
// whose values mostly do not read as its declared type is flagged. A source that cannot be
// profiled leaves the declared schema and naming as the evidence, and confidence says so.
//
// Value overlap (spec 22.4) follows (overlap.service.ts): where a field of the connection holds
// many of the identifiers another system already gives an existing type, derivation also
// proposes the object contributing to that type, matched on that property, with the counts
// as its evidence; only counts are kept. A reviewed concept template whose field names the
// object holds names its proposal (templates.service.ts, spec 22.7), says so, and is recorded
// on the type when it is confirmed.

import type { LinkTypeDefinition, ObjectTypeDefinition } from '../../contracts/ontology/element.contract.ts';
import type { VersionView } from '../../contracts/ontology/manifest.contract.ts';
import type { DecisionView, ProposalView } from '../../contracts/ontology/proposal.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import {
  conceptTemplateRepo, contributingObjectRepo, fieldAliasRepo, fieldFingerprintSetRepo, fieldProfileRepo, linkTypeRepo, objectTypeRepo, ontologyBranchRepo, ontologyDependencyRepo, ontologyProposalRepo,
} from '../../repos/ontology/index.repo.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { personalSourceRepo } from '../../repos/workspace/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { classify, diff, findById, highest, replacedByJoin, withEntries, type AnyEntry, type Content, type ObjectTypeEntry } from './content.service.ts';
import { acting, allowed, demand, mainBranch, person, recordEvent, type Context, type OntologyDeps } from './deps.service.ts';
import { resolveLinkType, resolveObjectType } from './elements.service.ts';
import { chooseRoleTargets, findLinksAcross, type AcrossFinding, type RoleNumberField } from './linksAcross.service.ts';
import { WHEN_NAMES } from '../../utils/effective.util.ts';
import { findIndexed, indexConnection, mergeFindings } from './fingerprintIndex.service.ts';
import { applySchemaPacks } from './schemaPacks.service.ts';

/** Objects of other systems indexed in one derivation, at most (the rest on the next): D408's own bound on object reads. */
const MAX_INDEXED_OBJECTS = 120;
import { recordDiscovered, type Discovered } from './relationshipMap.service.ts';
import { readMeanings, type Meaning } from './meanings.service.ts';
import { findOverlaps, joined, type OverlapFinding } from './overlap.service.ts';
import { profileObjects, profileView, type ProfileView } from './profiles.service.ts';
import { transformShape } from '../../utils/keyFormat.util.ts';
import { nameFor, type TemplateMatch } from './templates.service.ts';
import { createSourceSchemas, PROPOSED_TYPE, type SourceObject, type SourceSchema } from './sourceSchema.service.ts';
import { commit, readContent, versionToView, type Write } from './store.service.ts';
import { approveProposal, computeImpact, demandSecondReviewer, mergeProposal, openProposal, proposalView, rebaseBranch, recordApproval, sourceOf } from './versioning.service.ts';
import { startScan } from '../../contracts/recognition/detector.contract.ts';

type ObjectTypeProposal = Omit<ObjectTypeDefinition, 'expectedHeadVersionId'>;
type LinkTypeProposal = Omit<LinkTypeDefinition, 'expectedHeadVersionId'>;

const snake = (name: string): string => {
  const s = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const lettered = /^[a-z]/.test(s) ? s : `f_${s}`;
  return lettered.slice(0, 63) || 'field';
};
const words = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim();
const title = (name: string): string => words(name).replace(/\b\w/g, (c) => c.toUpperCase());
/** ENG-779: a type's name in one case whatever its source wrote ("Work Order" beside "Purchase order"): sentence case, acronyms kept. */
// ENG-806: and the ones operations systems use (a bill of materials, a nonconformance, a goods received note).
const ACRONYMS = /^(id|po|sku|vat|url|api|uk|us|eu|crm|erp|hr|it|kpi|sla|rma|gl|ap|ar|bom|ncr|grn|rfq|ecn|eco|coc|oem|wip|sop|mro)$/i;
/** ENG-806: an acronym for the many (KPIs, POs, IDs): never a word of its own ("its", "us"). */
const PLURAL_ACRONYM = /^(id|po|sku|kpi|sla|rma|bom|ncr|grn|rfq|ecn|eco|coc|oem|sop)s$/i;
const sentence = (name: string): string => name.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').map((w, i) => (PLURAL_ACRONYM.test(w) ? `${w.slice(0, -1).toUpperCase()}s`
  : ACRONYMS.test(w) || (w.length > 1 && w === w.toUpperCase() && /[A-Z]/.test(w)) ? w.toUpperCase()
  : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join(' ');
/**
 * Words whose plural is not made with -s (7 Dec 2026: a system's "people" became the type People, linked as "has peoples";
 * its "equipment", "has equipments"): another word for the many, or the same word for one and many.
 */
const IRREGULAR: Readonly<Record<string, string>> = {
  person: 'people', child: 'children', man: 'men', woman: 'women', foot: 'feet', tooth: 'teeth', mouse: 'mice', criterion: 'criteria',
  datum: 'data', medium: 'media', analysis: 'analyses', crisis: 'crises', thesis: 'theses',
};
const ONE_OF: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(IRREGULAR).map(([one, many]) => [many, one]));
const UNCOUNTED = new Set(['equipment', 'personnel', 'staff', 'information', 'software', 'hardware', 'firmware', 'furniture', 'machinery',
  'baggage', 'luggage', 'news', 'feedback', 'research', 'evidence', 'freight', 'cargo', 'ammunition', 'clothing', 'stock', 'aircraft', 'materiel']);
/** The replacement written as the word was: Person for People, person for people. */
const likeCase = (word: string, replacement: string): string => (/^[A-Z]/.test(word) ? replacement[0]!.toUpperCase() + replacement.slice(1) : replacement);
/** The last word of a name changed, the rest kept ("Work order" → "Work orders"). */
const lastWord = (name: string, change: (word: string) => string): string => (/[A-Za-z]+$/.test(name) ? name.replace(/[A-Za-z]+$/, change) : change(name));

const plural = (display: string): string => lastWord(display, (w) => {
  const lower = w.toLowerCase();
  if (UNCOUNTED.has(lower) || ONE_OF[lower] !== undefined) return w;
  if (IRREGULAR[lower] !== undefined) return likeCase(w, IRREGULAR[lower]!);
  return /s$/i.test(w) ? w : /[^aeiou]y$/i.test(w) ? `${w.slice(0, -1)}ies` : `${w}s`;
});
/** One of them, as a type is named: a system names its object for the many (messages, Companies, Addresses, People). */
const singular = (display: string): string => lastWord(display, (w) => {
  const lower = w.toLowerCase();
  if (UNCOUNTED.has(lower) || IRREGULAR[lower] !== undefined) return w;
  if (ONE_OF[lower] !== undefined) return likeCase(w, ONE_OF[lower]!);
  if (PLURAL_ACRONYM.test(w)) return w.slice(0, -1);
  return /[^aeiou]ies$/i.test(w) ? `${w.slice(0, -3)}y`
    : /(ss|us|is)$/i.test(w) ? w : /(sses|ches|shes|xes|zes|uses)$/i.test(w) ? w.slice(0, -2) : /s$/i.test(w) ? w.slice(0, -1) : w;
});

function freeName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, 60)}_${n}`;
  taken.add(name);
  return name;
}

/** A declared source field mapped to a property of its own name and declared type. */
const DECLARED_FIELD_CONFIDENCE = 0.9;

/** Names for what a record is called, written out or as older systems abbreviate them (VEND_NM, MATL_DESC). */
const TITLE_NAMES = /^(name|title|label|display_?name|full_?name|subject|description|desc|nm)$|_(name|nm|desc|description)$/i;
/** Which of the names for a title says most what one is: a name or a subject before a sender's name, a description last. */
const titleRank = (name: string): number => (/^(name|title|display_?name|full_?name|nm)$/i.test(name) ? 0 : /^(label|subject)$/i.test(name) ? 1
  : /_(name|nm)$/i.test(name) ? 2 : 3);
/** A description longer than this is an account of the record, not what it is called (D410). */
const TITLE_MAX_LENGTH = 80;
/** A name or description whose values are fewer than this share of its records names a kind of record, not a record (D417). */
const TITLE_MIN_DISTINCT = 0.05;
/** D401: a number named for money (an amount, a total, a price), money in the currency beside it; D409: as abbreviated (NET_PRC, GR_VAL). */
const MONEY_NAMES = /(^|_)(amount|amt|total|price|prc|cost|paid|value|val|fee|balance|subtotal|tax|charge|spend|spent|revenue|compensation|comp|refund|credit|payment|rebate)(_|$)/i;
/** A field naming a currency, written out or abbreviated (CURR, CCY); D409: or found holding currency codes. */
const CURRENCY_NAMES = /^(currency|currency_code|currency_cd|ccy|curr|cur|crncy)$/i;
/** A date that says when one happened, for the type's usual time: received, created, sent and the like, as written or abbreviated. */

/** Below this share of a field's values reading as its declared type, the field is flagged. */
const TYPE_CONFORMANCE_FLOOR = 0.95;

/** The text field most distinct and least empty, when profiles rank them; ties go to declared order. */
function rankedTitle(o: SourceObject, profiles: ReadonlyMap<string, ProfileView>) {
  let best: { field: SourceObject['fields'][number]; score: number } | undefined;
  for (const f of o.fields) {
    const p = profiles.get(f.name);
    if (f.type !== 'string' || o.identifier.includes(f.name) || p === undefined || p.rowCount === 0) continue;
    const filled = (p.rowCount - p.nullCount - p.emptyCount) / p.rowCount;
    const distinct = p.distinctCount === null ? filled : p.distinctCount / p.rowCount;
    const score = distinct + filled;
    if (best === undefined || score > best.score) best = { field: f, score };
  }
  return best?.field;
}

/** One object type proposal per source object, filled in (spec 22.5). */
function proposeObjectType(source: SourceSchema, o: SourceObject, apiName: string, profiles: ReadonlyMap<string, ProfileView>, named?: TemplateMatch,
  aliases?: ReadonlyMap<string, string>, meanings: ReadonlyMap<string, Meaning> = new Map())
  : DecisionView & { kind: 'object_type' } {
  const names = new Set<string>();
  const propertyOf = new Map<string, string>();
  for (const f of o.fields) propertyOf.set(f.name, freeName(snake(f.name), names));
  const identifier = o.identifier[0]!;
  // A name says what one is; a long description is an account of it, never its title (D410).
  const short = (f: SourceObject['fields'][number]) => (profiles.get(f.name)?.maxLength ?? 0) <= TITLE_MAX_LENGTH;
  // A prefixed name is this record's only where the prefix names the record (VEND_NM in a vendor table); CUST_NM on a
  // build is its customer's name, not the build's (D410).
  const own = (name: string) => {
    const prefix = /^(.+?)_(name|nm|desc|description)$/i.exec(name)?.[1]?.toLowerCase().replace(/_/g, '');
    if (prefix === undefined || /^(display|full)$/.test(prefix)) return true;
    const object = singular(o.name).toLowerCase().replace(/_/g, '');
    return object.startsWith(prefix) || prefix.startsWith(object);
  };
  // D417: and one that tells records apart: "Pump fault" on a thousand work orders says what kind each is, not which; a
  // name repeated now and then (two J. Smiths among customers) still does.
  const varied = (f: SourceObject['fields'][number]) => {
    const p = profiles.get(f.name);
    if (p === undefined || p.distinctCount === null || p.rowCount === 0) return true;
    const filled = p.rowCount - p.nullCount - p.emptyCount;
    return filled === 0 || p.distinctCount / filled >= TITLE_MIN_DISTINCT;
  };
  const titled = o.fields.filter((f) => f.type === 'string' && TITLE_NAMES.test(f.name) && short(f) && own(f.name) && varied(f)).sort((a, b) => titleRank(a.name) - titleRank(b.name))[0];
  // With no name, a record's own number is what people call it (a serial, an RMA, an order number: 3 to 24 characters,
  // never an opaque id), before another field that happens to be unique (D410: builds were titled by work order).
  const number = profiles.get(identifier);
  const numbered = titled === undefined && o.identifier.length === 1 && o.fields.find((f) => f.name === identifier)?.type === 'string'
    && number !== undefined && (number.minLength ?? 0) >= 3 && (number.maxLength ?? 99) <= 24 ? o.fields.find((f) => f.name === identifier) : undefined;
  const ranked = titled === undefined && numbered === undefined ? rankedTitle(o, profiles) : undefined;
  const titleField = titled ?? numbered ?? ranked ?? o.fields.find((f) => f.type === 'string' && !o.identifier.includes(f.name));
  const evidence: DecisionView['evidence'] = [
    { source: 'schema', detail: `declared object ${o.name}: ${o.fields.length} fields, identifier ${o.identifier.join(', ')}` },
  ];
  if (named !== undefined) {
    evidence.push({ source: 'template', detail: `named by the concept template ${named.template.name}: ${named.matched} of its ${named.total} field names are ${o.name}'s` });
  }
  let confidence = 0.9;
  if (o.identifier.length > 1) {
    confidence = Math.min(confidence, 0.6);
    evidence.push({ source: 'schema', detail: `composite identifier: ${identifier} proposed alone; check it identifies a record` });
  }
  const id = profiles.get(identifier);
  if (id === undefined) {
    if (profiles.size === 0) evidence.push({ source: 'profile', detail: `${o.name} not profiled: the evidence is the declared schema` });
  } else if (id.distinctCount === id.rowCount && id.nullCount === 0) {
    evidence.push({ source: 'profile', detail: `identifier ${identifier}: unique and never null across all ${id.rowCount} rows` });
  } else if (id.distinctCount === null) {
    evidence.push({ source: 'profile', detail: `identifier ${identifier}: ${id.rowCount} rows examined of more, ${id.nullCount} null; uniqueness unchecked` });
    if (id.nullCount > 0) confidence = Math.min(confidence, 0.5);
  } else {
    confidence = Math.min(confidence, 0.5);
    evidence.push({ source: 'profile', detail: `identifier ${identifier}: ${id.distinctCount} distinct, ${id.nullCount} null in ${id.rowCount} rows; check it identifies a record` });
  }
  if (titleField && titled !== undefined) {
    evidence.push({ source: 'naming', detail: `title ${titleField.name}, by its name` });
  } else if (numbered !== undefined) {
    evidence.push({ source: 'profile', detail: `title ${numbered.name}: the record's own number, ${number!.minLength} to ${number!.maxLength} characters, and no field names it` });
  } else if (ranked !== undefined) {
    confidence = Math.min(confidence, 0.75);
    evidence.push({ source: 'profile', detail: `title ${ranked.name}: the most distinct, least empty text field` });
  } else {
    confidence = Math.min(confidence, 0.6);
    evidence.push({ source: 'naming', detail: titleField ? `title ${titleField.name}: the first text field` : `title ${identifier}: no text field` });
  }
  for (const f of o.fields) {
    const p = profiles.get(f.name);
    const present = p === undefined ? 0 : p.rowCount - p.nullCount;
    if (p === undefined || present === 0 || f.type === 'json' || p.typeConformanceCount / present >= TYPE_CONFORMANCE_FLOOR) continue;
    confidence = Math.min(confidence, 0.7);
    evidence.push({ source: 'profile', detail: `${f.name}: ${present - p.typeConformanceCount} of ${present} values do not read as ${f.type}` });
  }
  // A single field the source declares unique, other than the identifier, is a match key
  // candidate for resolution across systems (spec 19.4, 23): a natural key such as an email
  // address. The identifier is not: a source's own record number means nothing elsewhere.
  // A derived type comes from one system, which has no match keys (nothing to resolve): the
  // candidate is said in the evidence and becomes one when another system joins the type
  // (overlap.service.ts). Proposed as a match key here, it made the whole connection's types
  // refused (D407: a database declaring a unique lot number got no types at all).
  const candidates = (o.uniqueKeys ?? []).filter((k) => k.length === 1 && k[0] !== identifier && propertyOf.has(k[0]!)).slice(0, 8);
  for (const k of candidates) evidence.push({ source: 'schema', detail: `${propertyOf.get(k[0]!)!} is declared unique: a match key candidate for resolution` });
  const matchKeys: { property: string }[] = [];
  // D401: a field naming a currency, for the amounts beside it; D409: or holding only currency codes.
  const currencyField = o.fields.find((f) => f.type === 'string' && CURRENCY_NAMES.test(f.name))
    ?? o.fields.find((f) => f.type === 'string' && meanings.get(f.name)?.kind === 'currency');
  // D409: what text fields mean, from their values: dates written YYYYMMDD, yes and no as Y and N.
  for (const [field, m] of meanings) {
    if (m.kind === 'date') evidence.push({ source: 'profile', detail: `${field}: ${m.dates} of ${m.present} values are dates written YYYYMMDD; read as dates` });
    if (m.kind === 'flag') evidence.push({ source: 'profile', detail: `${field}: every value is ${Object.keys(m.valueMap).join(' or ')}; read as yes or no` });
    if (m.kind === 'currency' && field === currencyField?.name && !CURRENCY_NAMES.test(field)) evidence.push({ source: 'profile', detail: `${field}: every value is a currency code; the amounts beside it are money in it` });
  }
  const dataTypeOf = (f: SourceObject['fields'][number]) => {
    const m = meanings.get(f.name);
    return m?.kind === 'date' ? 'date' as const : m?.kind === 'flag' ? 'boolean' as const : PROPOSED_TYPE[f.type];
  };
  // The type's usual time: the date named for when one happened, else its only date; a period in a question means it.
  const dated = o.fields.filter((f) => f.type === 'date' || f.type === 'date-time' || meanings.get(f.name)?.kind === 'date');
  const usual = dated.find((f) => WHEN_NAMES.test(f.name)) ?? (dated.length === 1 ? dated[0] : undefined);
  if (usual !== undefined) evidence.push({ source: 'naming', detail: `usual time ${usual.name}` });
  const timeFields = dated.map((f) => ({
    property: propertyOf.get(f.name)!, meaning: words(f.name.replace(/(_at|_on|_date|At|On|Date)$/, '')).toLowerCase() || 'dated', isDefault: f === usual,
  }));
  const definition: ObjectTypeProposal = {
    displayName: named?.template.name ?? sentence(singular(o.label ?? title(o.name))),
    pluralName: named !== undefined ? plural(named.template.name) : sentence(pluralOf(singular(o.label ?? title(o.name)))),
    description: undefined,
    contributingObjects: [{ connectionId: source.connectionId, sourceObject: o.name, identifierFieldPath: identifier }],
    properties: o.fields.map((f) => {
      const m = meanings.get(f.name);
      return {
        apiName: propertyOf.get(f.name)!, displayName: aliases?.get(f.name) ?? sentence(title(f.name)), description: undefined, dataType: dataTypeOf(f),
        // D401: an amount beside a currency is money in it; D409: a date read from text says how it is written.
        typeParams: m?.kind === 'date' ? { written: m.written }
          : currencyField !== undefined && MONEY_NAMES.test(f.name) && (PROPOSED_TYPE[f.type] === 'decimal' || PROPOSED_TYPE[f.type] === 'integer')
            ? { currencyProperty: propertyOf.get(currencyField.name)! } : {},
        nullable: f.nullable,
        mappings: [{ connectionId: source.connectionId, sourceObject: o.name, fieldPath: f.name, ...(m?.kind === 'flag' ? { valueMap: m.valueMap } : {}) }],
      };
    }),
    primaryKey: propertyOf.get(identifier)!,
    title: propertyOf.get((titleField ?? { name: identifier }).name)!,
    // A derived type comes from one system: nothing to split.
    matchKeys, disjointSources: false, timeFields, implements: [], visual: {},
  };
  return { id: uuidv7(), kind: 'object_type', apiName, confidence, evidence, status: 'undecided', definition, ...(named === undefined ? {} : { templateId: named.template.id }) };
}

/** One link type per declared foreign key between two of the connection's objects (spec 21.8, 22.1). */
function proposeLinks(source: SourceSchema, typeOf: Map<string, DecisionView & { kind: 'object_type' }>, taken: Set<string>)
  : (DecisionView & { kind: 'link_type' })[] {
  const links: (DecisionView & { kind: 'link_type' })[] = [];
  for (const o of source.objects) {
    for (const r of o.relationships) {
      const holder = typeOf.get(o.name);
      const target = typeOf.get(r.targetObject);
      // A reference without a declared key is not a link: Silo must be able to show the key.
      if (!holder || !target || r.kind === 'reference') continue;
      const unique = o.identifier.length === 1 && o.identifier[0] === r.field;
      const definition: LinkTypeProposal = {
        forwardName: `has ${holder.definition.pluralName.toLowerCase()}`.slice(0, 100),
        reverseName: `belongs to ${target.definition.displayName.toLowerCase()}`.slice(0, 100),
        from: target.apiName, to: holder.apiName, cardinality: unique ? 'one_to_one' : 'one_to_many',
        routes: [{ connectionId: source.connectionId, sourceObject: o.name, foreignKeyField: r.field, referencedField: r.targetField, origin: 'declared_fk' }],
        defaultRoute: 0,
      };
      links.push({
        id: uuidv7(), kind: 'link_type', apiName: freeName(snake(`${target.apiName}_${holder.apiName}`), taken), confidence: 0.95,
        evidence: [{ source: 'declared_fk', detail: `${o.name}.${r.field} references ${r.targetObject}.${r.targetField} (${unique ? 'unique' : 'not unique'})` }],
        status: 'undecided', definition,
      });
    }
  }
  return links;
}

/** ENG-815: words a key field's role is often shortened to, written out. */
const ROLE_WORDS: Readonly<Record<string, string>> = {
  alt: 'alternative', alternate: 'alternative', pref: 'preferred', prim: 'primary', pri: 'primary', sec: 'secondary', orig: 'original',
  curr: 'current', prev: 'previous', resp: 'responsible', mgr: 'manager', acct: 'account', cust: 'customer', supp: 'supplier',
  supl: 'supplier', vend: 'vendor', dflt: 'default', def: 'default', bkp: 'backup', parent: 'parent', src: 'source', dest: 'destination',
};

/** ENG-815: the role a key field gives the record it points at: its words less a trailing id or code ("preferred_supplier_id": "preferred supplier"). */
export function roleOf(field: string): string {
  const said = words(field).toLowerCase().split(/\s+/).filter((w) => w !== '');
  while (said.length > 1 && /^(id|ids|code|cd|key|no|num|number|nr|ref|reference|fk)$/.test(said.at(-1)!)) said.pop();
  return said.map((w) => ROLE_WORDS[w] ?? w).join(' ');
}

/**
 * ENG-815: links between the same two types that would read alike ("Supplier has parts" for a part's preferred supplier
 * and for its alternative one, so "State a dependency" offered the same words twice) are each named for the field it
 * reads: "has parts as preferred supplier", read back "preferred supplier". A link alone between its two types, or one
 * already in the ontology, keeps its name; only the new ones are renamed, and only where their fields differ.
 */
export function namedForRoles(decisions: DecisionView[], existing: readonly { from: string; to: string; forwardName: string }[]): DecisionView[] {
  const links = decisions.filter((d): d is DecisionView & { kind: 'link_type' } => d.kind === 'link_type');
  const key = (from: string, to: string, name: string) => `${from}|${to}|${name.toLowerCase()}`;
  const seen = new Map<string, number>();
  for (const e of existing) seen.set(key(e.from, e.to, e.forwardName), (seen.get(key(e.from, e.to, e.forwardName)) ?? 0) + 1);
  for (const l of links) {
    const k = key(l.definition.from, l.definition.to, l.definition.forwardName);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  return decisions.map((d) => {
    if (d.kind !== 'link_type') return d;
    const def = d.definition as LinkTypeProposal;
    const field = def.routes[0]?.foreignKeyField;
    if ((seen.get(key(def.from, def.to, def.forwardName)) ?? 0) < 2 || field === undefined) return d;
    const role = roleOf(field);
    const plainName = def.reverseName.replace(/^belongs to /, '');
    if (role === '' || role === plainName) return d;
    return { ...d, definition: { ...def, forwardName: `${def.forwardName} as ${role}`.slice(0, 100), reverseName: role.slice(0, 100) } };
  });
}

/** Below a declared key's: a reference read from matching names and types is a guess a person checks. */
const REFERENCE_CONFIDENCE = 0.5;

/**
 * A reference the source states without a declared key (discovery infers them from matching
 * column names and types): proposed at lower confidence and labelled inferred (spec 19.4). A
 * person accepts or rejects it; accepted, its route keeps the origin inferred (D75).
 */
function referenceDecisions(source: SourceSchema, typeOf: Map<string, DecisionView & { kind: 'object_type' }>, taken: Set<string>)
  : (DecisionView & { kind: 'link_type' })[] {
  const links: (DecisionView & { kind: 'link_type' })[] = [];
  for (const o of source.objects) {
    for (const r of o.relationships) {
      const holder = typeOf.get(o.name);
      const target = typeOf.get(r.targetObject);
      if (!holder || !target || r.kind !== 'reference') continue;
      links.push({
        id: uuidv7(), kind: 'link_type', apiName: freeName(snake(`${target.apiName}_${holder.apiName}`), taken), confidence: REFERENCE_CONFIDENCE,
        evidence: [{ source: 'naming', detail: `${o.name}.${r.field} matches ${r.targetObject}.${r.targetField} by name and type. Inferred: no key is declared.` }],
        status: 'undecided',
        definition: {
          forwardName: `has ${holder.definition.pluralName.toLowerCase()}`.slice(0, 100),
          reverseName: `belongs to ${target.definition.displayName.toLowerCase()}`.slice(0, 100),
          from: target.apiName, to: holder.apiName, cardinality: 'one_to_many',
          routes: [{ connectionId: source.connectionId, sourceObject: o.name, foreignKeyField: r.field, referencedField: r.targetField, origin: 'inferred' }],
          defaultRoute: 0,
        },
      });
    }
  }
  return links;
}


/** At most this many other systems are read for links across systems in one derivation. */
const MAX_SYSTEMS_ACROSS = 30;

/**
 * Links found from the values (D408): one link type per finding, between the type holding the key and the type it
 * refers to, each either this connection's (a decision here) or one that exists; its route reads the key in the
 * holder's system and, across systems, the referenced field in the other's; marked inferred. Not where a link already
 * reads the same key.
 */
function acrossDecisions(findings: readonly AcrossFinding[], source: SourceSchema, typeOf: Map<string, DecisionView & { kind: 'object_type' }>,
  content: Content, taken: Set<string>): (DecisionView & { kind: 'link_type' })[] {
  const existing = (connectionId: string, object: string) => content.objectTypes.find((t) => t.status === 'active'
    && t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === object));
  const named = (connectionId: string, object: string): { apiName: string; displayName: string; pluralName: string } | undefined => {
    if (connectionId === source.connectionId) {
      const d = typeOf.get(object);
      return d === undefined ? undefined : { apiName: d.apiName, displayName: d.definition.displayName, pluralName: d.definition.pluralName };
    }
    const t = existing(connectionId, object);
    return t === undefined ? undefined : { apiName: t.apiName, displayName: t.displayName, pluralName: t.pluralName };
  };
  const already = (f: AcrossFinding) => content.linkTypes.some((l) => l.status === 'active' && l.routes.some((r) =>
    r.connectionId === f.holder.connectionId && r.sourceObject === f.holder.object && r.foreignKeyField === f.holder.field
    // Stage 6: a key held once per period is another link from the same field (a part's revisions beside the part).
    && (f.asOf === undefined || r.asOf !== undefined)));
  return findings.flatMap((f) => {
    const holder = named(f.holder.connectionId, f.holder.object);
    const target = named(f.target.connectionId, f.target.object);
    if (holder === undefined || target === undefined || already(f)) return [];
    const across = f.holder.connectionId !== f.target.connectionId;
    const definition: LinkTypeProposal = {
      forwardName: `has ${holder.pluralName.toLowerCase()}`.slice(0, 100),
      reverseName: `belongs to ${target.displayName.toLowerCase()}`.slice(0, 100),
      from: target.apiName, to: holder.apiName, cardinality: f.oneToOne ? 'one_to_one' : 'one_to_many',
      routes: [{
        connectionId: f.holder.connectionId, sourceObject: f.holder.object, foreignKeyField: f.holder.field, referencedField: f.target.field,
        ...(across ? { referencedConnectionId: f.target.connectionId, referencedObject: f.target.object } : {}), origin: 'inferred',
        ...(f.transform === undefined ? {} : { keyTransform: f.transform }),
        ...(f.extra === undefined ? {} : { extraKeyFields: f.extra.map((e) => ({ foreignKeyField: e.holderField, referencedField: e.targetField })) }),
        ...(f.asOf === undefined ? {} : { asOf: f.asOf }),
      }],
      defaultRoute: 0,
    };
    const key = f.extra !== undefined ? `(${[f.target.field, ...f.extra.map((e) => e.targetField)].join(', ')}) keys`
      : f.asOf !== undefined ? `${f.target.field} values (one record per period, at each record's ${f.asOf.holderTime})`
        : f.target.kind === 'identifier' ? 'identifiers' : f.target.kind === 'unique' ? `${f.target.field} values (declared unique)` : `${f.target.field} values (each different when profiled)`;
    const held = f.extra === undefined ? `${f.holder.object}.${f.holder.field} values` : `(${[f.holder.field, ...f.extra.map((e) => e.holderField)].join(', ')}) pairs in ${f.holder.object}`;
    return [{
      id: uuidv7(), kind: 'link_type' as const, apiName: freeName(snake(`${target.apiName}_${holder.apiName}`), taken), confidence: f.confidence,
      // The evidence's detail is at most 300 characters (proposal.contract.ts): long system and field names are cut there.
      evidence: [{ source: 'overlap' as const, detail: (`${f.contained} of ${f.distinct} distinct ${held}${across ? ` in ${f.holder.system}` : ''} are `
        + `${f.target.object} ${key}${across ? ` in ${f.target.system}` : ''}${f.transform === undefined ? '' : ` once converted (${transformShape(f.transform)})`}${f.affinity ? ', and the field is named for it' : ''}. `
        + (f.rows === undefined ? '' : `Over records, ${f.rows.contained} of ${f.rows.total} hold a key; the rest name no record (D-54). `)
        + (across ? 'Inferred from the values: no system declares a key into another.' : 'Inferred from the values: the system declares no key between them.')
        + (f.observedFingerprints === undefined ? '' : ' Found by the fingerprint index.')
        + (f.chosen === undefined ? '' : ` Whole numbers fit ${f.chosen.among} kinds of record; Silo's AI read the name as this one: ${f.chosen.reasons}`)).slice(0, 300) }],
      status: 'undecided' as const, definition,
    }];
  });
}

/** A decision to join a derived object to an existing type, matched on the overlapping property (spec 22.4). */
function overlapDecisions(findings: readonly OverlapFinding[], source: SourceSchema, content: Content): (DecisionView & { kind: 'object_type' })[] {
  // The strongest finding per object and type: one decision each.
  const best = new Map<string, OverlapFinding>();
  for (const f of findings) {
    const key = `${f.object}/${f.typeApiName}`;
    if ((best.get(key)?.probability ?? -1) < f.probability) best.set(key, f);
  }
  return [...best.values()].flatMap((f) => {
    const type = content.objectTypes.find((t) => t.apiName === f.typeApiName && t.status === 'active');
    if (type === undefined) return [];
    return [{
      id: uuidv7(), kind: 'object_type' as const, apiName: type.apiName, confidence: f.probability,
      evidence: [{ source: 'overlap' as const, detail: `${f.shared} of ${f.sampled} distinct ${f.object}.${f.field} values are held in ${f.sourceObject}.${f.fieldPath}, `
        + `which ${type.apiName}.${f.property} maps: ${f.object} proposed as contributing to ${type.apiName}, matched on ${f.property}.` }],
      status: 'undecided' as const, definition: joined(type, content, source, f),
    }];
  });
}

export async function startDerivation(deps: OntologyDeps, ctx: Context, connectionId: string,
  options: { profile?: boolean; overlap?: boolean; /** D379: only these source objects. */ only?: readonly string[];
    /** Their own model, stage 5: a person's own file, its owner checked by derivePersonal. */ personal?: boolean } = {})
  : Promise<ProposalView> {
  const actor = acting(ctx);
  if (options.personal !== true) await demand(deps, ctx, 'ontology.propose');
  const main = await mainBranch(deps, actor);
  // discover objects -> profile fields -> ... (spec 22.2): best effort, outside the transaction.
  if (options.profile !== false) await profileObjects(deps, ctx, connectionId);
  // What text fields mean, from their values (D409): bounded reads, outside the transaction, with profiling.
  const meanings = options.profile === false ? new Map<string, Map<string, Meaning>>()
    : await readMeanings(deps, ctx, await inTransaction(deps.databases.pool('control'), ctx.request, (db) => createSourceSchemas(db).of(connectionId), { readOnly: true }), options.only);
  // Value overlap with the types other systems already feed (spec 22.4): bounded reads, outside the transaction.
  const overlaps = options.overlap === false ? [] : await findOverlaps(deps, ctx, ...await inTransaction(deps.databases.pool('control'), ctx.request,
    async (db) => [await createSourceSchemas(db).of(connectionId), await readContent(db, actor.organisationId, main.headVersionId!)] as const, { readOnly: true }));
  // Links found from the values (D408), with value overlap: the other systems feeding types, their latest profiles and this one's.
  const across = options.overlap === false ? [] : await (async () => {
    const read = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const content = await readContent(db, actor.organisationId, main.headVersionId!);
      const schemas = createSourceSchemas(db);
      const fed = new Map<string, Set<string>>();
      for (const t of content.objectTypes.filter((x) => x.status === 'active')) {
        for (const c of t.contributingObjects) if (c.connectionId !== connectionId) fed.set(c.connectionId, (fed.get(c.connectionId) ?? new Set()).add(c.sourceObject));
      }
      // D408 reads at most MAX_SYSTEMS_ACROSS other systems; the fingerprint index (stage 7) reaches every one.
      const everyOther: SourceSchema[] = [];
      for (const [id, objects] of fed) {
        try {
          const schema = await schemas.of(id);
          everyOther.push({ ...schema, objects: schema.objects.filter((o) => objects.has(o.name)) });
        } catch {
          // A connection whose manifest cannot be read gives nothing.
        }
      }
      const others = everyOther.slice(0, MAX_SYSTEMS_ACROSS);
      const profiles = new Map<string, Map<string, Map<string, ProfileView>>>();
      for (const id of [connectionId, ...everyOther.map((o) => o.connectionId)]) {
        const byObject = new Map<string, Map<string, ProfileView>>();
        for (const p of (await fieldProfileRepo.latestForConnection(db, id)).map(profileView)) {
          if (!byObject.has(p.sourceObject)) byObject.set(p.sourceObject, new Map());
          byObject.get(p.sourceObject)!.set(p.fieldPath, p);
        }
        profiles.set(id, byObject);
      }
      const indexed = new Set((await fieldFingerprintSetRepo.indexedConnections(db)).map((x) => x.connectionId));
      return { source: await schemas.of(connectionId), others, everyOther, profiles, fed, indexed };
    }, { readOnly: true });
    // ENG-802: whole numbers named as a reference but for no kind of record they match: Silo's AI reads which, if any.
    const roleNumbers: RoleNumberField[] = [];
    const named = await findLinksAcross(deps, ctx, read.source, read.others, read.profiles, options.only, roleNumbers);
    const d408 = [...named, ...await chooseRoleTargets(deps, ctx, roleNumbers)];
    // Stage 7 (ENG-643): the fingerprint index. This connection indexed afresh, and each other system not yet indexed
    // (connected before the index, or past D408's bound), then every key of every indexed system compared in one query.
    // Best effort: what the index cannot do leaves D408's findings as they are.
    try {
      await indexConnection(deps, ctx, read.source, read.profiles.get(connectionId) ?? new Map());
      let objectsIndexed = 0;
      for (const other of read.everyOther) {
        if (read.indexed.has(other.connectionId) || objectsIndexed >= MAX_INDEXED_OBJECTS) continue;
        objectsIndexed += other.objects.length;
        await indexConnection(deps, ctx, other, read.profiles.get(other.connectionId) ?? new Map());
      }
      const typed = (id: string, object: string) => id === connectionId || read.fed.get(id)?.has(object) === true;
      const found = (await findIndexed(deps, ctx, connectionId, [read.source, ...read.everyOther], typed))
        .filter((f) => options.only === undefined || [f.holder, f.target].some((p) => p.connectionId === connectionId && options.only!.includes(p.object)));
      return mergeFindings(d408, found);
    } catch (error) {
      deps.logger.failure('the fingerprint index could not be used', error, { event: 'ontology.fingerprint_index_failed', resourceType: 'connection', resourceId: connectionId });
      return d408;
    }
  })();
  const derived = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const source = await createSourceSchemas(db).of(connectionId);
    const profiles = new Map<string, Map<string, ProfileView>>();
    for (const p of (await fieldProfileRepo.latestForConnection(db, connectionId)).map(profileView)) {
      if (!profiles.has(p.sourceObject)) profiles.set(p.sourceObject, new Map());
      profiles.get(p.sourceObject)!.set(p.fieldPath, p);
    }
    const mainContent = await readContent(db, actor.organisationId, main.headVersionId!);
    // Names held anywhere, main or a branch: a type proposed and not yet applied holds its name too (the UI walkthrough:
    // a second "Derived from gmail" proposed Labels again, and accepting it met the first's type as a database conflict).
    const taken = new Set([...mainContent.objectTypes, ...mainContent.linkTypes].map((e) => e.apiName)
      .concat(await objectTypeRepo.apiNames(db, actor.organisationId), await linkTypeRepo.apiNames(db, actor.organisationId)));
    const typeOf = new Map<string, DecisionView & { kind: 'object_type' }>();
    const templates = await conceptTemplateRepo.listReviewed(db);
    // The organisation's names for the connection's columns (21.6): each property built over one is named by it.
    const aliases = new Map((await fieldAliasRepo.live(db, connectionId)).map((a) => [a.fieldPath, a.alias]));
    for (const o of source.objects) {
      if (options.only !== undefined && !options.only.includes(o.name)) continue;
      const named = nameFor(templates, o.fields.map((f) => f.name));
      typeOf.set(o.name, proposeObjectType(source, o, freeName(snake(named?.template.name ?? o.name), taken), profiles.get(o.name) ?? new Map(), named, aliases,
        meanings.get(o.name)));
    }
    // A field whose values repeat cannot tell its records apart, so it never joins them to another system's type: it
    // refers to that type's records instead (a link across systems, D408). Unprofiled, the overlap decides as before.
    const repeats = (f: OverlapFinding) => {
      const p = profiles.get(f.object)?.get(f.field);
      return p !== undefined && p.distinctCount !== null && p.distinctCount < p.rowCount - p.nullCount;
    };
    // ENG-659: a field whose values are the keys of a third kind of record refers to those records, as both sides of the
    // overlap may: two systems holding the same suppliers' codes both name suppliers, which says nothing about whether
    // they keep the same kind of record. A small sample of a large master's codes need not repeat, so this is told from
    // the links found, not from the field's profile alone.
    const refersElsewhere = (f: OverlapFinding) => across.some((a) => a.holder.connectionId === connectionId && a.holder.object === f.object
      && a.holder.field === f.field && !(a.target.connectionId === f.connectionId && a.target.object === f.sourceObject));
    // ENG-659: a field holding another type's own record keys (its primary key) refers to those records, unless it is the
    // new object's own identifier too (two customer systems keyed on customer_no keep the same customers). A natural key
    // that is not the type's primary key (an email, a VAT number) is unchanged: it may identify where it is not the id.
    const referencesKeys = (f: OverlapFinding) => {
      const type = mainContent.objectTypes.find((t) => t.apiName === f.typeApiName && t.status === 'active');
      const property = type?.properties.find((p) => p.apiName === f.property);
      const own = source.objects.find((o) => o.name === f.object)?.identifier ?? [];
      return type !== undefined && property !== undefined && property.identityId === type.primaryKeyPropertyIdentityId && !(own.length === 1 && own[0] === f.field);
    };
    const identifying = overlaps.filter((f) => !repeats(f) && !refersElsewhere(f) && !referencesKeys(f) && (options.only === undefined || options.only.includes(f.object)));
    const joins = overlapDecisions(identifying, source, mainContent);
    // ENG-815: two links between the same two types are named for the fields they read, never alike.
    const apiOf = new Map(mainContent.objectTypes.map((t) => [t.id, t.apiName]));
    const decisions: DecisionView[] = namedForRoles([
      ...typeOf.values(), ...joins, ...proposeLinks(source, typeOf, taken), ...referenceDecisions(source, typeOf, taken),
      ...acrossDecisions(across, source, typeOf, mainContent, taken),
    ], mainContent.linkTypes.filter((l) => l.status === 'active').map((l) => ({ from: apiOf.get(l.fromTypeId) ?? '', to: apiOf.get(l.toTypeId) ?? '', forwardName: l.forwardName })));

    const branchId = uuidv7();
    await ontologyBranchRepo.insert(db, {
      id: branchId, organisationId: actor.organisationId, name: `derivation ${source.connectionName} ${branchId.slice(-8)}`.slice(0, 100),
      kind: 'derivation', baseVersionId: main.headVersionId, headVersionId: main.headVersionId, ownerMembershipId: actor.membershipId ?? null, status: 'open',
    });
    const resource = { type: 'connection', id: connectionId };
    await recordEvent(db, actor, ctx.correlationId, { event: 'derivation_started', resource, detail: { branch_id: branchId } });
    // Counts only: the values were never kept.
    for (const f of overlaps) {
      await recordEvent(db, actor, ctx.correlationId, {
        event: 'overlap_computed', resource,
        detail: { object: f.object, field: f.field, object_type: f.typeApiName, property: f.property, sampled: f.sampled, shared: f.shared },
      });
    }
    const branch = (await ontologyBranchRepo.findById(db, branchId))!;
    const proposal = await openProposal(db, actor, ctx.correlationId, branch, {
      title: `Derived from ${source.connectionName}`.slice(0, 200), description: null, origin: 'derivation', decisions, sourceConnectionId: connectionId,
    });
    await recordEvent(db, actor, ctx.correlationId, {
      event: 'derivation_completed', resource,
      detail: { proposal_id: proposal.id, object_types: typeOf.size, joins: joins.length, link_types: decisions.length - typeOf.size - joins.length },
    });
    // References read from matching names and types (D75): on the map as discovered, for a person or a test to decide.
    const named: Discovered[] = source.objects.filter((o) => options.only === undefined || options.only.includes(o.name)).flatMap((o) => o.relationships
      .filter((r) => r.kind === 'reference' && typeOf.has(o.name) && typeOf.has(r.targetObject))
      .map((r): Discovered => ({
        ends: {
          cardinality: 'one_to_many',
          holder: { connectionId: source.connectionId, object: o.name, field: r.field },
          target: { connectionId: source.connectionId, object: r.targetObject, field: r.targetField },
        },
        origin: 'naming', state: 'discovered', confidence: REFERENCE_CONFIDENCE,
        statement: `${o.name}.${r.field} matches ${r.targetObject}.${r.targetField} by name and type; no key is declared`,
      })));
    return { view: await proposalView(db, proposal), named };
  });
  // C.H.A.O.S (D441): what discovery found goes on the map. Inferred where D408's rule found it credible, else
  // Discovered; neither is fact until tested against its source records.
  await recordDiscovered(deps, ctx, [
    ...across.map((f): Discovered => ({
      ends: {
        cardinality: f.oneToOne ? 'one_to_one' : 'one_to_many',
        holder: { connectionId: f.holder.connectionId, object: f.holder.object, field: f.holder.field },
        target: { connectionId: f.target.connectionId, object: f.target.object, field: f.target.field },
      },
      origin: 'value_overlap', state: f.confidence >= AUTO_CONFIDENT ? 'inferred' : 'discovered', confidence: f.confidence,
      statement: (f.rows !== undefined ? `${f.rows.contained} of ${f.rows.total} ${f.holder.object} records read hold ${f.target.object}.${f.target.field} keys in ${f.holder.field} (${f.contained} of ${f.distinct} distinct values; the rest name no record)`
        : f.extra === undefined ? `${f.contained} of ${f.distinct} distinct ${f.holder.object}.${f.holder.field} values are ${f.target.object}.${f.target.field} keys`
        : `${f.contained} of ${f.distinct} distinct (${[f.holder.field, ...f.extra.map((e) => e.holderField)].join(', ')}) pairs in ${f.holder.object} are (${[f.target.field, ...f.extra.map((e) => e.targetField)].join(', ')}) keys of ${f.target.object}`)
        + (f.transform === undefined ? '' : `, once converted (${transformShape(f.transform)})`)
        + (f.asOf === undefined ? '' : `, one record each per period, at each record's ${f.asOf.holderTime}`)
        + (f.observedFingerprints === undefined ? '' : ' (found by the fingerprint index)')
        + (f.chosen === undefined ? '' : `; whole numbers fit ${f.chosen.among} kinds of record, and Silo's AI read ${f.holder.field} as naming this one (${f.chosen.reasons})`),
      values: f.observed,
      ...(f.observedFingerprints === undefined ? {} : { fingerprints: { keyVersionId: f.fingerprintKeyVersionId!, observed: f.observedFingerprints } }),
      ...(f.transform === undefined ? {} : { transform: f.transform }),
      ...(f.extra === undefined ? {} : { extraKeyFields: f.extra.map((e) => ({ foreignKeyField: e.holderField, referencedField: e.targetField })) }),
      ...(f.asOf === undefined ? {} : { asOf: f.asOf }),
      ...(f.chosen === undefined ? {} : { chosen: f.chosen }),
    })),
    ...derived.named,
  ]);
  // Stage 7: the vendor schema packs this connection's tables are in.
  await applySchemaPacks(deps, ctx, connectionId);
  // Tested in the background once the system's types are applied (versioning.service.ts, mergeProposal; CH-23).
  return derived.view;
}

type DecisionInput =
  | { decisionId: string; action: 'accept' }
  | { decisionId: string; action: 'reject' }
  | { decisionId: string; action: 'correct'; objectType?: ObjectTypeProposal | undefined; linkType?: LinkTypeProposal | undefined };

export async function confirmDecisions(deps: OntologyDeps, ctx: Context, proposalId: string, inputs: DecisionInput[], personal = false)
  : Promise<{ proposal: ProposalView; version: VersionView | null; followUpProposalId: string | null }> {
  const actor = person(ctx, 'confirming');
  if (!personal) await demand(deps, ctx, 'ontology.confirm');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = await ontologyProposalRepo.lock(db, proposalId);
    if (!p) throw new AppError('not_found', 'no such proposal', { code: 'ontology.proposal_not_found' });
    if (p.origin !== 'derivation') throw new AppError('conflict', 'only a derivation proposal has decisions', { code: 'ontology.not_derivation' });
    if (p.status !== 'in_review') throw new AppError('conflict', `the proposal is ${p.status}`, { code: 'ontology.proposal_not_open' });
    // D375 (spec 25.4 as amended): the person who asked for it may confirm it, unless its system asks for a second person.
    // A person's own file is seen by them alone: theirs to confirm.
    if (!personal) await demandSecondReviewer(db, p, actor.membershipId);
    const stored = (p.changes as unknown as { decisions?: DecisionView[] }).decisions ?? [];
    const byId = new Map(stored.map((d) => [d.id, d]));
    const seen = new Set<string>();
    for (const input of inputs) {
      const d = byId.get(input.decisionId);
      if (!d) throw new AppError('validation', 'no such decision on this proposal', { code: 'ontology.decision_unknown', details: { decisionId: input.decisionId } });
      if (d.status !== 'undecided' || seen.has(d.id)) throw new AppError('conflict', 'that decision is decided', { code: 'ontology.decision_decided' });
      seen.add(d.id);
      if (input.action === 'correct' && (d.kind === 'object_type' ? input.objectType === undefined : input.linkType === undefined)) {
        throw new AppError('validation', `a correction of a ${d.kind} gives its corrected definition`, { code: 'ontology.correction_missing' });
      }
    }

    let branch = (await ontologyBranchRepo.lock(db, p.branchId))!;
    if (branch.status !== 'open') throw new AppError('conflict', 'the branch is closed', { code: 'ontology.branch_closed' });
    // ENG-779: a follow-up holding only decisions (no change of its own yet) began at main as it was, before the types its
    // links join were merged on their own: it begins again at main's head, losing nothing, so a link between types now
    // live is accepted as it is from setup's questions (which rebase first).
    const live = await ontologyBranchRepo.findMain(db);
    if (live?.headVersionId != null && branch.headVersionId === branch.baseVersionId && branch.baseVersionId !== live.headVersionId) {
      branch = (await ontologyBranchRepo.update(db, branch.id, {
        baseVersionId: live.headVersionId, headVersionId: live.headVersionId, rowVersion: branch.rowVersion + 1,
      }))!;
    }
    const head = await readContent(db, actor.organisationId, branch.headVersionId!);
    const sources = createSourceSchemas(db);
    const now = new Date().toISOString();
    const decided = stored.map((d): DecisionView => {
      const input = inputs.find((i) => i.decisionId === d.id);
      if (!input) return d;
      if (input.action === 'reject') return { ...d, status: 'rejected' };
      if (input.action === 'accept') return { ...d, status: 'accepted' };
      return d.kind === 'object_type' ? { ...d, status: 'corrected', definition: input.objectType! } : { ...d, status: 'corrected', definition: input.linkType! };
    });

    // Types first, then the links between them, each resolved against what is accepted so far.
    let content: Content = head;
    const writes: Write[] = [];
    const retired: { type: ObjectTypeEntry; by: string }[] = [];
    for (const kind of ['object_type', 'link_type'] as const) {
      for (const d of decided.filter((x) => x.kind === kind && (x.status === 'accepted' || x.status === 'corrected'))) {
        const authoring = {
          content, sources, confirmer: actor.membershipId, now,
          // A mapping accepted as derived keeps the derivation's confidence in a declared field
          // mapped by its own name; a corrected one is the person's.
          confidence: () => (d.status === 'accepted' ? DECLARED_FIELD_CONFIDENCE : 1),
        };
        let entry: AnyEntry;
        try {
          entry = d.kind === 'object_type' ? await resolveObjectType(d.definition, d.apiName, authoring) : await resolveLinkType(d.definition, d.apiName, authoring);
        } catch (error) {
          if (d.kind === 'link_type' && error instanceof AppError && error.code === 'ontology.object_type_unknown') {
            throw new AppError('validation', 'a link is accepted only with both of its object types', {
              code: 'ontology.decision_depends_on_rejected', details: { decisionId: d.id },
            });
          }
          // The decision it was refused for, named: the automatic route leaves that one for a person (D407).
          if (error instanceof AppError && error.category === 'validation') {
            throw new AppError('validation', error.message, { code: error.code, details: { ...error.details, decisionId: d.id }, cause: error });
          }
          throw error;
        }
        const before = findById(content, d.kind, entry.id);
        // ENG-665: a join bringing in records that fed a type of their own in the meantime (a join held back for a person,
        // ENG-659) retires that type in this same version, so each record feeds one type. A type those records feed beside
        // other systems' keeps them until a person takes them out of it.
        const joined = d.kind === 'object_type' && before !== undefined
          ? replacedByJoin(content, entry.id, (before as ObjectTypeEntry).contributingObjects, (entry as ObjectTypeEntry).contributingObjects)
          : { replaced: [], shared: [] };
        if (joined.shared.length > 0) {
          throw new AppError('validation', `${joined.shared[0]!.displayName} is fed by these records and by other systems too: take them out of it before joining them here`, {
            code: 'ontology.join_feeds_twice', details: { decisionId: d.id, objectTypeId: joined.shared[0]!.id },
          });
        }
        writes.push({
          kind: d.kind, entry, operation: before ? 'change' : 'create', changeClass: classify(d.kind, before as never, entry as never).changeClass,
          // The template that named a type it creates (spec 22.7), kept with the type.
          ...(d.kind === 'object_type' && d.templateId !== undefined && !before ? { templateId: d.templateId } : {}),
        });
        content = withEntries(content, [{ kind: d.kind, entry }]);
        for (const type of joined.replaced) {
          writes.push({ kind: 'object_type', entry: type, operation: 'retire', changeClass: 'breaking', lifecycle: 'retired' });
          content = withEntries(content, [{ kind: 'object_type', entry: { ...type, status: 'retired' } }]);
          retired.push({ type, by: entry.id });
        }
      }
    }

    let version: VersionView | null = null;
    if (writes.length > 0) {
      const result = await commit(db, {
        organisationId: actor.organisationId, branch, parentVersionId: branch.headVersionId!, parentContent: head, kind: 'change', actor, writes,
      });
      version = versionToView(result.version, branch);
    }
    for (const { type, by } of retired) {
      const dependants = new Set((await ontologyDependencyRepo.liveForElements(db, [type.id, ...type.properties.map((property) => property.identityId)]))
        .map((r) => r.dependantRef)).size;
      await recordEvent(db, actor, ctx.correlationId, {
        event: 'element_retired', resource: { type: 'object_type', id: type.id },
        detail: { version_id: version!.id, replaced_by: by, dependants, proposal_id: p.id },
      });
    }
    for (const d of decided.filter((x) => seen.has(x.id))) {
      const resource = { type: 'ontology_proposal', id: p.id };
      if (d.status === 'accepted') await recordEvent(db, actor, ctx.correlationId, { event: 'proposal_decision_confirmed', resource, detail: { decision_id: d.id, kind: d.kind } });
      if (d.status === 'corrected') await recordEvent(db, actor, ctx.correlationId, { event: 'proposal_decision_corrected', resource, detail: { decision_id: d.id, kind: d.kind } });
      if (d.status === 'rejected' && d.kind === 'object_type') {
        await recordEvent(db, actor, ctx.correlationId, { event: 'object_type_rejected', resource, detail: { decision_id: d.id } });
      }
    }

    // What waits moves to its own proposal, so this one can merge.
    const waiting = decided.filter((d) => d.status === 'undecided');
    let followUpProposalId: string | null = null;
    if (waiting.length > 0) {
      const main = (await ontologyBranchRepo.findMain(db))!;
      const followBranchId = uuidv7();
      await ontologyBranchRepo.insert(db, {
        id: followBranchId, organisationId: actor.organisationId, name: `${branch.name.slice(0, 80)} rest ${followBranchId.slice(-6)}`,
        kind: 'derivation', baseVersionId: main.headVersionId, headVersionId: main.headVersionId, ownerMembershipId: branch.ownerMembershipId, status: 'open',
      });
      const follow = await openProposal(db, actor, ctx.correlationId, (await ontologyBranchRepo.findById(db, followBranchId))!, {
        title: p.title, description: p.description, origin: 'derivation', decisions: waiting, ...sourceOf(p),
        author: { organisationId: actor.organisationId, membershipId: p.authorMembershipId ?? undefined, servicePrincipalId: p.authorServicePrincipalId ?? undefined },
      });
      followUpProposalId = follow.id;
    }

    const kept = decided.filter((d) => d.status !== 'undecided');
    const moved = (await ontologyBranchRepo.findById(db, branch.id))!;
    if (writes.length === 0) {
      // Everything was rejected or moved on: nothing here to merge.
      const closed = (await ontologyProposalRepo.update(db, p.id, {
        changes: { changes: [], decisions: kept, ...sourceOf(p) } as never, status: 'rejected', decidedAt: now, rowVersion: p.rowVersion + 1,
      }))!;
      await ontologyBranchRepo.update(db, branch.id, { status: 'abandoned', closedAt: now, rowVersion: moved.rowVersion + 1 });
      await recordEvent(db, actor, ctx.correlationId, { event: 'proposal_rejected', resource: { type: 'ontology_proposal', id: p.id } });
      return { proposal: await proposalView(db, closed), version, followUpProposalId };
    }
    const [base, headNow] = await Promise.all([readContent(db, actor.organisationId, moved.baseVersionId!), readContent(db, actor.organisationId, moved.headVersionId!)]);
    const changes = diff(base, headNow);
    const main = (await ontologyBranchRepo.findMain(db))!;
    const updated = (await ontologyProposalRepo.update(db, p.id, {
      changes: { changes, decisions: kept, ...sourceOf(p) } as never, highestChangeClass: highest(changes.map((c) => c.changeClass)) ?? 'additive',
      impact: (await computeImpact(db, changes, base, headNow, main.headVersionId!)) as never, impactComputedAt: now, rowVersion: p.rowVersion + 1,
    }))!;
    const approved = await recordApproval(db, actor, ctx.correlationId, updated, 'ontology.confirm');
    return { proposal: await proposalView(db, approved), version, followUpProposalId };
  });
}

export type { ObjectTypeEntry };

/** Links and joins taken without a person at or above this confidence (the review page's "confident", D379). */
const AUTO_CONFIDENT = 0.85;

export type AutoOutcome =
  | { outcome: 'applied'; proposal: ProposalView; version: VersionView; followUpProposalId: string | null }
  | { outcome: 'nothing_new' }
  /** Drafted and left for a person: a second reviewer is required, the asker may not decide or apply, or it changes what exists. */
  | { outcome: 'awaiting_review'; proposal: ProposalView; reason: 'second_reviewer' | 'not_permitted' | 'needs_manage' };

/**
 * D379, the ontology made automatically: the source objects of a connection that no object type reads yet are drafted as
 * types (with the links and joins the derivation finds at or above "confident"), decided, approved and applied, as the
 * person who asked, in one step. Never where the connection asks for a second person (D375), where the person may not
 * decide and apply, or where it changes what exists (breaking): then the draft waits for review, and says why.
 */
/** A person's choice for one source object when types are made of a connection's objects (deriveAndApply). */
export interface TypeChoice {
  object: string; accept: boolean; displayName?: string | undefined; identifier?: string[] | undefined;
  /** A field holding the Silo id of the record each row was read from (a table kept from text, D401): it points at that type's objects. */
  readFrom?: { field: string; objectTypeId: string } | undefined;
}

/** A name's plural, as people write most: a box, boxes; a company, companies; an email, emails; a person, people; equipment. */
export function pluralOf(name: string): string {
  return lastWord(name, (w) => {
    const lower = w.toLowerCase();
    if (UNCOUNTED.has(lower)) return w;
    if (IRREGULAR[lower] !== undefined) return likeCase(w, IRREGULAR[lower]!);
    if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
    if (/(s|x|z|ch|sh)$/i.test(w)) return `${w}es`;
    return `${w}s`;
  });
}

/** For tests: a name's singular as a type is named from a system's object. */
export const singularOf = singular;

/**
 * ENG-751: a connection's types are made by one derivation at a time. A connection is now modelled in the background the
 * moment it goes live, and a caller may model it at once too (Connect several, a pipeline's table, a person's own
 * source): in this process the two are serialised, and a caller waits for a background modelling of the same connection
 * still queued or running anywhere (at most TYPES_WAIT_MS), then finds what it made rather than making it twice.
 */
const deriving = new Map<string, Promise<unknown>>();
const TYPES_WAIT_MS = 120_000;

async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = deriving.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(work);
  const held = mine.catch(() => undefined);
  deriving.set(key, held);
  try {
    return await mine;
  } finally {
    if (deriving.get(key) === held) deriving.delete(key);
  }
}

export async function deriveAndApply(deps: OntologyDeps, ctx: Context, connectionId: string, choices: readonly TypeChoice[] = [],
  options: { inTypesJob?: boolean } = {}): Promise<AutoOutcome> {
  await demand(deps, ctx, 'ontology.propose');
  if (options.inTypesJob !== true) {
    for (const until = Date.now() + TYPES_WAIT_MS; Date.now() < until;) {
      const running = await inTransaction(deps.databases.pool('control'), ctx.request,
        (db) => backgroundJobRepo.activeFor(db, [TYPES_JOB], 'connectionId', connectionId), { readOnly: true });
      if (!running) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  return oneAtATime(`${ctx.request.organisationId}/${connectionId}`, () => deriveAndApplyNow(deps, ctx, connectionId, choices));
}

async function deriveAndApplyNow(deps: OntologyDeps, ctx: Context, connectionId: string, choices: readonly TypeChoice[]): Promise<AutoOutcome> {
  const chosen = new Map(choices.map((c) => [c.object, c]));
  // ENG-814: the types other systems feed as this derivation begins, so those made meanwhile are compared once it is in.
  const before = await typesFedByOthers(deps, ctx, connectionId);
  const fresh = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const mapped = new Set(await contributingObjectRepo.sourceObjectsOf(db, connectionId));
    // An object the person left out is not made a type.
    return (await createSourceSchemas(db).of(connectionId)).objects.map((o) => o.name).filter((name) => !mapped.has(name) && chosen.get(name)?.accept !== false);
  }, { readOnly: true });
  if (fresh.length === 0) return { outcome: 'nothing_new' };
  const proposal = await startDerivation(deps, ctx, connectionId, { only: fresh });
  if (proposal.secondReviewer.required) return { outcome: 'awaiting_review', proposal, reason: 'second_reviewer' };
  if (!(await allowed(deps, ctx, 'ontology.confirm')) || !(await allowed(deps, ctx, 'ontology.merge'))) {
    return { outcome: 'awaiting_review', proposal, reason: 'not_permitted' };
  }
  // Each new object: joined to a type that exists where the overlap is confident (and not drafted as a type of its own);
  // otherwise a type of its own, a weaker join left for a person. Links only where no join changed what they join.
  const isJoin = (d: DecisionView) => d.kind === 'object_type' && d.evidence.some((e) => e.source === 'overlap');
  const sourcesOf = (d: DecisionView) => (d.kind === 'object_type' ? d.definition.contributingObjects.map((c) => c.sourceObject) : []);
  const inputs: DecisionInput[] = [];
  let joinedAny = false;
  // ENG-659: a join that would change an existing type in a way only a person may approve (breaking) is not taken here: the
  // object gets its own type now and the join waits for that person, so one join never costs the system its types (D407).
  const breaking = await breakingJoins(deps, ctx, proposal.decisions.filter((d) => isJoin(d) && d.confidence >= AUTO_CONFIDENT));
  for (const object of fresh) {
    const join = proposal.decisions.filter((d) => isJoin(d) && sourcesOf(d).includes(object) && d.confidence >= AUTO_CONFIDENT && !breaking.has(d.id))
      .sort((a, b) => b.confidence - a.confidence)[0];
    const own = proposal.decisions.find((d) => d.kind === 'object_type' && !isJoin(d) && sourcesOf(d).includes(object));
    if (join !== undefined) {
      joinedAny = true;
      inputs.push({ decisionId: join.id, action: 'accept' });
      if (own !== undefined) inputs.push({ decisionId: own.id, action: 'reject' });
    } else if (own !== undefined && own.kind === 'object_type') {
      // Called and told apart as the person said, where they said.
      const choice = chosen.get(object);
      // ENG-806: the same name in another case or number (the connector's "Po Approvals" for Silo's "PO approval", as a
      // person or Connect several accepts what was offered) is not a new name: Silo's, sentence case with acronyms kept, stands.
      const named = choice?.displayName !== undefined && choice.displayName !== own.definition.displayName
        && sentence(singular(choice.displayName)).toLowerCase() !== own.definition.displayName.toLowerCase();
      const keyed = choice?.identifier?.length === 1 && own.definition.contributingObjects.some((c) => c.sourceObject === object && c.identifierFieldPath !== choice.identifier![0]);
      const readFrom = choice?.readFrom;
      const points = readFrom !== undefined && own.definition.properties.some((p) => p.mappings.some((m) => m.sourceObject === object && m.fieldPath === readFrom.field));
      inputs.push(named || keyed || points ? {
        decisionId: own.id, action: 'correct', objectType: {
          ...own.definition,
          ...(named ? { displayName: choice.displayName!, pluralName: pluralOf(singular(choice.displayName!)) } : {}),
          contributingObjects: own.definition.contributingObjects.map((c) => (keyed && c.sourceObject === object ? { ...c, identifierFieldPath: choice!.identifier![0]! } : c)),
          // D401: the record each row was read from, opened from the row.
          properties: own.definition.properties.map((p) => (points && p.mappings.some((m) => m.sourceObject === object && m.fieldPath === readFrom!.field)
            ? { ...p, displayName: 'Read from', typeParams: { ...p.typeParams, readFrom: readFrom!.objectTypeId } } : p)),
        },
      } : { decisionId: own.id, action: 'accept' });
    }
  }
  if (!joinedAny) {
    for (const d of proposal.decisions) if (d.kind === 'link_type' && d.status === 'undecided' && d.confidence >= AUTO_CONFIDENT) inputs.push({ decisionId: d.id, action: 'accept' });
  }
  // A decision Silo cannot make as proposed (refused when resolved) is left for a person, with the rest applied: one
  // table's problem never costs the system all its types (D407). Each retry drops the decision named.
  let decided: Awaited<ReturnType<typeof confirmDecisions>> | undefined;
  for (let attempt = 0; decided === undefined; attempt++) {
    try {
      decided = await confirmDecisions(deps, ctx, proposal.id, inputs);
    } catch (error) {
      const refused = error instanceof AppError && error.category === 'validation' ? error.details['decisionId'] : undefined;
      const at = typeof refused === 'string' ? inputs.findIndex((i) => i.decisionId === refused) : -1;
      if (at < 0 || attempt >= 50) throw error;
      deps.logger.warn('a derived decision was refused and is left for a person', { event: 'ontology.derived_decision_refused', resourceType: 'ontology_proposal', resourceId: proposal.id });
      inputs.splice(at, 1);
    }
  }
  if (decided.proposal.status !== 'approved') return { outcome: 'awaiting_review', proposal: decided.proposal, reason: 'needs_manage' };
  const merged = await mergeMoving(deps, ctx, decided.proposal);
  // Best effort: a late join not found waits for the next system connected; this one's types stand either way.
  // One at a time for the organisation, so two systems finishing together see each other's question and ask it once.
  await oneAtATime(`${ctx.request.organisationId}/late-joins`, () => lateJoins(deps, ctx, connectionId, fresh, before)).catch((error: unknown) => {
    deps.logger.warn('records made meanwhile could not be compared with a system\'s new types', {
      event: 'ontology.late_joins_failed', resourceType: 'connection', resourceId: connectionId, ...(error instanceof AppError ? { errorCode: error.code } : {}),
    });
  });
  return { outcome: 'applied', proposal: merged.proposal, version: merged.version, followUpProposalId: decided.followUpProposalId };
}

/**
 * ENG-814: merged, where main moved meanwhile (another system's types merged as this one's were made, as Connect several
 * makes them side by side), after bringing the branch up to date: a few times, and refused as before where the two
 * changed the same thing (a conflict a person resolves).
 */
async function mergeMoving(deps: OntologyDeps, ctx: Context, proposal: ProposalView): Promise<Awaited<ReturnType<typeof mergeProposal>>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await mergeProposal(deps, ctx, proposal.id);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'ontology.rebase_required' || attempt >= 4) throw error;
      const rebased = await rebaseBranch(deps, ctx, proposal.branchId, {});
      if (rebased.conflicts.length > 0) throw error;
    }
  }
}

/** ENG-814: the active types fed by systems other than this one, now. */
async function typesFedByOthers(deps: OntologyDeps, ctx: Context, connectionId: string): Promise<Set<string>> {
  const actor = acting(ctx);
  const main = await mainBranch(deps, actor);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => new Set((await readContent(db, actor.organisationId, main.headVersionId!)).objectTypes
    .filter((t) => t.status === 'active' && t.contributingObjects.some((c) => c.connectionId !== connectionId)).map((t) => t.id)), { readOnly: true });
}

/**
 * ENG-814: systems connected together are made into types side by side (Connect several), so one may be compared with
 * the others before their types exist and find nothing to join: an acquired company's accounts beside the group's
 * customers, connected in one go. Once this system's types are in, its new objects are compared again with the types
 * other systems made meanwhile, by the same value overlap and the same rules; a join found is left for a person, asked
 * once on the system's page, never made unasked. A pair already waiting the other way round is not asked twice.
 */
async function lateJoins(deps: OntologyDeps, ctx: Context, connectionId: string, objects: readonly string[], before: ReadonlySet<string>): Promise<void> {
  if (objects.length === 0) return;
  const actor = acting(ctx);
  const main = await mainBranch(deps, actor);
  const read = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const content = await readContent(db, actor.organisationId, main.headVersionId!);
    const profiles = new Map<string, Map<string, ProfileView>>();
    for (const p of (await fieldProfileRepo.latestForConnection(db, connectionId)).map(profileView)) {
      if (!profiles.has(p.sourceObject)) profiles.set(p.sourceObject, new Map());
      profiles.get(p.sourceObject)!.set(p.fieldPath, p);
    }
    const waiting = (await ontologyProposalRepo.list(db, true, 200)).filter((x) => x.origin === 'derivation' && x.status === 'in_review')
      .flatMap((x) => (x.changes as unknown as { decisions?: DecisionView[] }).decisions ?? [])
      .filter((d): d is DecisionView & { kind: 'object_type' } => d.kind === 'object_type' && d.status === 'undecided' && d.evidence.some((e) => e.source === 'overlap'));
    return { content, source: await createSourceSchemas(db).of(connectionId), profiles, waiting };
  }, { readOnly: true });
  const newer = read.content.objectTypes.filter((t) => t.status === 'active' && !before.has(t.id)
    && t.contributingObjects.some((c) => c.connectionId !== connectionId) && !t.contributingObjects.some((c) => c.connectionId === connectionId));
  if (newer.length === 0) return;
  const source = { ...read.source, objects: read.source.objects.filter((o) => objects.includes(o.name)) };
  const findings = await findOverlaps(deps, ctx, source, { ...read.content, objectTypes: newer });
  // The rules a derivation keeps: a field whose values repeat refers to records rather than being them, and one holding
  // the other type's own keys refers to those records.
  const repeats = (f: OverlapFinding) => {
    const p = read.profiles.get(f.object)?.get(f.field);
    return p !== undefined && p.distinctCount !== null && p.distinctCount < p.rowCount - p.nullCount;
  };
  const keysOf = (f: OverlapFinding) => {
    const type = newer.find((t) => t.apiName === f.typeApiName);
    const property = type?.properties.find((x) => x.apiName === f.property);
    return type !== undefined && property !== undefined && property.identityId === type.primaryKeyPropertyIdentityId;
  };
  // Already asked, either way round: this object into that type, or that type's records into this object's type.
  const asked = (f: OverlapFinding) => read.waiting.some((d) => {
    const into = d.definition.contributingObjects;
    if (d.apiName === f.typeApiName && into.some((c) => c.connectionId === connectionId && c.sourceObject === f.object)) return true;
    const other = newer.find((t) => t.apiName === f.typeApiName);
    return other !== undefined && other.contributingObjects.some((o) => into.some((c) => c.connectionId === o.connectionId && c.sourceObject === o.sourceObject))
      && into.some((c) => c.connectionId === connectionId && c.sourceObject === f.object);
  });
  const joins = overlapDecisions(findings.filter((f) => !repeats(f) && !keysOf(f) && !asked(f)), source, read.content);
  if (joins.length === 0) return;
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const branchId = uuidv7();
    await ontologyBranchRepo.insert(db, {
      id: branchId, organisationId: actor.organisationId, name: `derivation ${source.connectionName} same ${branchId.slice(-8)}`.slice(0, 100),
      kind: 'derivation', baseVersionId: main.headVersionId, headVersionId: main.headVersionId, ownerMembershipId: actor.membershipId ?? null, status: 'open',
    });
    for (const f of findings) {
      await recordEvent(db, actor, ctx.correlationId, {
        event: 'overlap_computed', resource: { type: 'connection', id: connectionId },
        detail: { object: f.object, field: f.field, object_type: f.typeApiName, property: f.property, sampled: f.sampled, shared: f.shared },
      });
    }
    await openProposal(db, actor, ctx.correlationId, (await ontologyBranchRepo.findById(db, branchId))!, {
      title: `Derived from ${source.connectionName}: the same kind as another system's`.slice(0, 200), description: null, origin: 'derivation', decisions: joins, sourceConnectionId: connectionId,
    });
  });
}

/** ENG-657: the background job that makes a connection's types, run by the ontology service as whoever asked. */
export const TYPES_JOB = 'ontology_types';

/**
 * ENG-657 (background work, 4 Dec 2026): deriveAndApply as a job the person follows, as making types takes tens of seconds
 * with many systems connected. Their job already making the connection's types is returned; someone else's is said.
 */
export async function startDeriveAndApply(deps: OntologyDeps, ctx: Context, connectionId: string, automatic = false): Promise<{ job: JobView }> {
  await demand(deps, ctx, 'ontology.propose');
  const actor = person(ctx, 'making object types');
  const job = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    // The connection is read now, so one the person cannot see is said at once rather than when the job runs.
    await createSourceSchemas(db).of(connectionId);
    if (await backgroundJobRepo.activeFor(db, [TYPES_JOB], 'connectionId', connectionId)) {
      const mine = (await backgroundJobRepo.listForMember(db, actor.membershipId, new Date().toISOString(), 50))
        .find((j) => j.kind === TYPES_JOB && (j.subject as Record<string, unknown>)['connectionId'] === connectionId);
      if (mine !== undefined) return mine;
      throw new AppError('conflict', 'someone is already making this connection\'s object types', { code: 'ontology.types_job_running' });
    }
    return enqueueJob(db, ctx.request, { kind: TYPES_JOB, service: 'ontology', subject: { connectionId, ...(automatic ? { automatic: true } : {}) } });
  });
  deps.wakeJobs?.();
  return { job: jobView(job) };
}

/** The job's work: deriveAndApply as the person who asked, its outcome kept as references (ids and words, never values). */
export function typesJob(deps: OntologyDeps): JobHandler {
  return {
    kind: TYPES_JOB,
    // ENG-751: modelling Silo started as a connection went live is followed on its page; only one a person asked for is told.
    notify: (job) => (job.subject as { automatic?: unknown } | null)?.automatic !== true,
    async run(run) {
      const connectionId = String((run.job.subject as { connectionId?: string } | null)?.connectionId);
      const ctx: Context = { request: run.ctx.request, correlationId: run.ctx.correlationId, caller: 'ontology' };
      const out = await deriveAndApply(deps, ctx, connectionId, [], { inTypesJob: true });
      if (out.outcome === 'nothing_new') return { connectionId, outcome: out.outcome };
      if (out.outcome === 'applied') {
        const scanning = await lookForProblems(deps, ctx);
        return { connectionId, outcome: out.outcome, proposalId: out.proposal.id, versionId: out.version.id, followUpProposalId: out.followUpProposalId, scanning };
      }
      return { connectionId, outcome: out.outcome, proposalId: out.proposal.id, reason: out.reason };
    },
  };
}

/**
 * ENG-778: once a system's types are applied, Silo sets up the checks it understands on them (late against plan, price
 * creep, overdue and open, a single source, failure rates) and runs them, as whoever modelled it, when they may configure
 * and run checks, so Findings is not empty by default. Someone who may not is left to whoever may: Findings says so.
 */
async function lookForProblems(deps: OntologyDeps, ctx: Context): Promise<boolean> {
  if (!(await allowed(deps, ctx, 'recognition.configure')) || !(await allowed(deps, ctx, 'recognition.run'))) return false;
  try {
    await deps.services.call(startScan, {}, { request: ctx.request, correlationId: ctx.correlationId });
    return true;
  } catch (error) {
    deps.logger.warn('the checks could not be started after modelling', { event: 'ontology.scan_not_started', resourceType: 'connection' });
    void error;
    return false;
  }
}

/**
 * ENG-659: of the joins given, those that would change the existing type they join in a way only a person who may
 * manage the model approves (breaking: a match key added, a primary key or identifier changed), as confirming them would
 * classify them. Resolved against the model as it stands; a join refused when resolved is left to the caller, as before.
 */
async function breakingJoins(deps: OntologyDeps, ctx: Context, joins: readonly DecisionView[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (joins.length === 0) return out;
  const actor = person(ctx, 'confirming');
  const main = await mainBranch(deps, actor);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const content = await readContent(db, actor.organisationId, main.headVersionId!);
    const authoring = { content, sources: createSourceSchemas(db), confirmer: actor.membershipId, now: new Date().toISOString(), confidence: () => DECLARED_FIELD_CONFIDENCE };
    for (const d of joins) {
      if (d.kind !== 'object_type') continue;
      try {
        const entry = await resolveObjectType(d.definition, d.apiName, authoring);
        const before = findById(content, 'object_type', entry.id);
        if (before !== undefined && classify('object_type', before as ObjectTypeEntry, entry).changeClass === 'breaking') out.add(d.id);
      } catch {
        // Refused when resolved: confirming it is refused too, and deriveAndApply leaves it for a person (D407).
      }
    }
    return out;
  }, { readOnly: true });
}

/**
 * Their own model, stage 5: a person's own file, kept in an Import Silo of theirs (or a connection of theirs they made
 * their own), made kinds of thing as them, under
 * member.own_data rather than the organisation-model permissions: what it makes is hidden from everyone without its
 * owner's marking, so it is theirs to confirm. Never joined to a type that exists and never linked to one (that would
 * put the organisation's behind their marking), so no other system is read for it. Each source object is its own type,
 * called as they named it.
 */
export async function derivePersonal(deps: OntologyDeps, ctx: Context, connectionId: string, displayName: string): Promise<AutoOutcome> {
  const actor = person(ctx, 'adding their own data');
  // A Silo of theirs (a file), or a connection of theirs they made their own (a system): kept to them by their marking.
  const theirs = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
    (await siloRepo.findImportBySourceConnection(db, connectionId))?.ownerMembershipId === actor.membershipId
    || (await personalSourceRepo.mine(db, actor.membershipId)).some((r) => r.kind === 'connection' && r.connectionId === connectionId), { readOnly: true });
  if (!theirs) {
    throw new AppError('forbidden', 'only your own data is made kinds of thing this way', { code: 'ontology.not_own_data' });
  }
  await demand(deps, ctx, 'member.own_data');
  const fresh = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const mapped = new Set(await contributingObjectRepo.sourceObjectsOf(db, connectionId));
    return (await createSourceSchemas(db).of(connectionId)).objects.map((o) => o.name).filter((name) => !mapped.has(name));
  }, { readOnly: true });
  if (fresh.length === 0) return { outcome: 'nothing_new' };
  const proposal = await startDerivation(deps, ctx, connectionId, { only: fresh, overlap: false, personal: true });
  const inputs: DecisionInput[] = proposal.decisions.flatMap((d): DecisionInput[] => {
    if (d.kind !== 'object_type' || d.evidence.some((e) => e.source === 'overlap')) return [];
    const named = fresh.length === 1 && d.definition.displayName !== displayName;
    return [named
      ? { decisionId: d.id, action: 'correct', objectType: { ...d.definition, displayName, pluralName: pluralOf(singular(displayName)) } }
      : { decisionId: d.id, action: 'accept' }];
  });
  const decided = await confirmDecisions(deps, ctx, proposal.id, inputs, true);
  if (decided.proposal.status !== 'approved') return { outcome: 'awaiting_review', proposal: decided.proposal, reason: 'needs_manage' };
  const merged = await mergeProposal(deps, ctx, decided.proposal.id, true);
  return { outcome: 'applied', proposal: merged.proposal, version: merged.version, followUpProposalId: decided.followUpProposalId };
}

/**
 * A change to one type a person made while setting up its system (D409: their answer to a setup question), applied as a
 * derivation is: a proposal with the one decision, confirmed by them and merged, so it is audited, undoable, and waits
 * for a second person where the system asks for one (D375).
 */
export async function applyTypeChange(deps: OntologyDeps, ctx: Context, connectionId: string, apiName: string, definition: ObjectTypeProposal, detail: string)
  : Promise<{ outcome: 'applied' | 'awaiting_review'; proposalId: string }> {
  await demand(deps, ctx, 'ontology.propose');
  const actor = acting(ctx);
  const main = await mainBranch(deps, actor);
  const decisionId = uuidv7();
  const proposal = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const source = await createSourceSchemas(db).of(connectionId);
    const branchId = uuidv7();
    await ontologyBranchRepo.insert(db, {
      id: branchId, organisationId: actor.organisationId, name: `setup ${source.connectionName} ${branchId.slice(-8)}`.slice(0, 100),
      kind: 'derivation', baseVersionId: main.headVersionId, headVersionId: main.headVersionId, ownerMembershipId: actor.membershipId ?? null, status: 'open',
    });
    return openProposal(db, actor, ctx.correlationId, (await ontologyBranchRepo.findById(db, branchId))!, {
      title: `Answered while setting up ${source.connectionName}`.slice(0, 200), description: null, origin: 'derivation', sourceConnectionId: connectionId,
      decisions: [{ id: decisionId, kind: 'object_type', apiName, confidence: 1, evidence: [{ source: 'naming', detail }], status: 'undecided', definition }],
    });
  });
  try {
    const decided = await confirmDecisions(deps, ctx, proposal.id, [{ decisionId, action: 'accept' }]);
    let status = decided.proposal.status;
    // A change that breaks what exists (a column read as text becoming an enum) also needs a manager's approval: the
    // person's, where they hold it.
    if (status !== 'approved' && decided.proposal.requires.manage && await allowed(deps, ctx, 'ontology.manage')) {
      status = (await approveProposal(deps, ctx, decided.proposal.id, 'ontology.manage')).status;
    }
    if (status !== 'approved') return { outcome: 'awaiting_review', proposalId: decided.proposal.id };
    const merged = await mergeProposal(deps, ctx, decided.proposal.id);
    return { outcome: 'applied', proposalId: merged.proposal.id };
  } catch (error) {
    // A system whose super admin asked for a second person: the answer waits for them, proposed.
    if (error instanceof AppError && error.code === 'ontology.author_cannot_approve') return { outcome: 'awaiting_review', proposalId: proposal.id };
    throw error;
  }
}

