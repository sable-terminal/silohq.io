// Value overlap (spec 22.4): whether a field of a newly derived connection identifies the same
// things as a property of an existing object type that another system already feeds. A
// bounded set of distinct values is read from the new side, the other side is asked which of
// them it holds (a bounded semi-join: an `in` filter, chunked), and only the count is kept.
// The values live in this process's memory for the derivation and are discarded with it
// (as for inferred links, D75); they never reach the control plane, a proposal or a model.
//
// Candidates are bounded and chosen by structure, never decided by names: the existing type's
// match keys, and its properties named as identities (an email, a registration, a code), each
// mapped plainly from another connection, paired with fields of the new object of the same
// type whose names point at the same thing. The overlap decides: a pair counts where at least
// MIN_SHARED values are shared and the chance that at least MIN_SHARE of the sampled values are
// held on the other side is at least CREDIBILITY (a uniform prior). Below that it proposes
// nothing.
//
// ENG-814: identifiers are compared as written and, where that finds too few, compacted (case, spaces, hyphens, dots and
// slashes set aside: "GB123 4567 89" is "GB123456789"), the other side read in a bounded sample, as the source cannot be
// asked for a compacted value. And a field of distinctive identifiers (long, with digits: VAT and company numbers, IBANs)
// counts from MIN_SHARED_DISTINCT shared values, whatever their share: a company acquired shares only some of its
// customers, and five registration numbers in common do not happen by chance. The join then matches on the compacted value.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import type { ObjectTypeDefinition } from '../../contracts/ontology/element.contract.ts';
import { probabilityAbove } from '../../utils/bayes.util.ts';
import type { Content, ObjectTypeEntry } from './content.service.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { PROPOSED_TYPE, type SourceObject, type SourceSchema } from './sourceSchema.service.ts';
import { isAppError } from '../../utils/errors.util.ts';

export const SAMPLE_ROWS = 5_000;
export const MAX_VALUES = 1_000;
export const CHUNK = 200;
export const MAX_PAIRS = 20;
export const MIN_SHARED = 10;
export const MIN_SHARE = 0.2;
export const CREDIBILITY = 0.9;
/** ENG-814: distinctive identifiers shared in at least this number say the two fields hold the same things. */
export const MIN_SHARED_DISTINCT = 5;
/** ENG-814: the confidence a distinctive identifiers' overlap is given: above AUTO_CONFIDENT, as chance cannot make it. */
export const DISTINCT_CONFIDENCE = 0.95;
/** ENG-814: how a compared value is compacted, in JavaScript and as the match key's CEL normalisation, the same. */
export const COMPACT_CEL = "value.lowerAscii().split(' ').join('').split('-').join('').split('.').join('').split('/').join('')";
export const compact = (value: string): string => value.toLowerCase().split(' ').join('').split('-').join('').split('.').join('').split('/').join('');
/** ENG-814: values that identify one thing among millions: at least 8 characters compacted, digits among them. */
export function distinctive(values: readonly string[]): boolean {
  if (values.length === 0) return false;
  const long = values.filter((v) => { const c = compact(v); return c.length >= 8 && /\d/.test(c); }).length;
  return long / values.length >= 0.9;
}

/** ENG-814: identity names that pick out one company, person or product among millions, tested before generic codes. */
const STRONG: ReadonlySet<string> = new Set(['email', 'reg_no', 'company_number', 'vat', 'vat_number', 'tax_id', 'tin', 'duns', 'lei', 'iban', 'ean', 'gtin', 'isbn']);
/** Names that say a field identifies something outside the system that holds it. */
const IDENTITY = /(^|_)(email|e_mail|registration|reg_no|reg_number|company_number|vat|vat_number|tax_id|tin|duns|lei|iban|sku|ean|gtin|isbn|external_id|code)($|_)/;
const snake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const token = (name: string): string | undefined => IDENTITY.exec(snake(name))?.[2]?.replace(/^(reg_number|registration)$/, 'reg_no').replace(/^e_mail$/, 'email');

export interface OverlapFinding {
  /** The new connection's object and field. */
  object: string;
  field: string;
  /** The existing type, the property, and where it is mapped. */
  typeApiName: string;
  property: string;
  connectionId: string;
  sourceObject: string;
  fieldPath: string;
  sampled: number;
  shared: number;
  probability: number;
  /** ENG-814: matched compacted (the match key's normalisation), where written alike they were too few. */
  normalisation?: string | undefined;
}

interface Pair { object: SourceObject; field: string; type: ObjectTypeEntry; property: string; connectionId: string; sourceObject: string; fieldPath: string }

/** The candidate pairs, bounded: the type's match keys and identity-named properties against same-typed fields named alike. */
export function candidatePairs(source: SourceSchema, content: Content): Pair[] {
  const pairs: Pair[] = [];
  for (const type of content.objectTypes.filter((t) => t.status === 'active')) {
    if (type.contributingObjects.every((c) => c.connectionId === source.connectionId)) continue;
    const keys = new Set(type.matchKeys.map((k) => k.propertyIdentityId));
    for (const p of type.properties.filter((x) => x.status !== 'retired' && x.computedFunctionVersionId === null)) {
      const named = token(p.apiName);
      if (!keys.has(p.identityId) && named === undefined) continue;
      const mapping = p.mappings.find((m) => m.connectionId !== source.connectionId && m.valueMap === null && m.sourceTimeZone === null);
      if (mapping === undefined) continue;
      for (const object of source.objects) {
        if (type.contributingObjects.some((c) => c.connectionId === source.connectionId && c.sourceObject === object.name)) continue;
        for (const f of object.fields) {
          if (PROPOSED_TYPE[f.type] !== p.dataType) continue;
          const alike = snake(f.name) === p.apiName || snake(f.name) === snake(mapping.fieldPath) || (named !== undefined && token(f.name) === named);
          if (alike) pairs.push({ object, field: f.name, type, property: p.apiName, connectionId: mapping.connectionId, sourceObject: mapping.sourceObject, fieldPath: mapping.fieldPath });
        }
      }
    }
  }
  // ENG-814: the identifiers most telling first (a VAT or company number, an email), then match keys, then codes: in a
  // large estate generic codes (site_code, acct_code) filled the bound before the VAT numbers an acquisition shares.
  const rank = (p: Pair): number => {
    const t = token(p.property) ?? token(p.field);
    if (t !== undefined && STRONG.has(t)) return 0;
    if (p.type.matchKeys.some((k) => p.type.properties.find((x) => x.identityId === k.propertyIdentityId)?.apiName === p.property)) return 1;
    return 2;
  };
  return pairs.map((p, i) => ({ p, i, r: rank(p) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.p).slice(0, MAX_PAIRS);
}

/**
 * The judgement on one pair (pure): its probability, or undefined where it proposes nothing. ENG-814: distinctive
 * identifiers count from MIN_SHARED_DISTINCT shared, whatever their share.
 */
export function judgeOverlap(sampled: number, shared: number, isDistinctive = false): number | undefined {
  if (isDistinctive && shared >= MIN_SHARED_DISTINCT && sampled > 0) return Math.max(DISTINCT_CONFIDENCE, judgeOverlap(sampled, shared) ?? 0);
  if (shared < MIN_SHARED || sampled === 0) return undefined;
  const probability = probabilityAbove(MIN_SHARE, shared, sampled);
  return probability >= CREDIBILITY ? Math.round(probability * 10_000) / 10_000 : undefined;
}

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null);

/** The overlaps that count, for one connection being derived. Best effort: a side that cannot be read gives nothing. */
export async function findOverlaps(deps: OntologyDeps, ctx: Context, source: SourceSchema, content: Content): Promise<OverlapFinding[]> {
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const read = async (connectionId: string, object: string, field: string, values?: string[]): Promise<(string | null)[] | undefined> => {
    const step = values === undefined
      ? { object, fields: [field], limit: SAMPLE_ROWS }
      : { object, fields: [field], filters: [{ field, op: 'in' as const, value: values }] };
    const call = (reason: 'query' | 'probe') => deps.services.call(readObject, { body: { connectionId, reason, step } }, options);
    try {
      let out: Awaited<ReturnType<typeof call>>;
      try {
        out = await call('query');
      } catch (error) {
        // ENG-814: a system's types are made when it is confirmed, before it goes live (a build, Connect several), and a
        // query of a system not live is refused, so its records were never compared with any other system's. The system
        // being derived is read as it is being built, a probe, as link discovery (linksAcross) and profiling read it; and so
        // is another confirmed alongside it (Connect several confirms several together), tested and confirmed but not live yet.
        const confirmed = isAppError(error) && error.code === 'connection.not_active'
          && (connectionId === source.connectionId || error.details['status'] === 'verified');
        if (!confirmed) throw error;
        out = await call('probe');
      }
      return out.rows.map((r) => text(r[field]));
    } catch {
      deps.logger.warn('a side of a value overlap could not be read', { event: 'ontology.overlap_unread', resourceType: 'connection', resourceId: connectionId });
      return undefined;
    }
  };
  const samples = new Map<string, string[] | undefined>();
  // ENG-814: the other side's values compacted, read once per field.
  const others = new Map<string, Set<string> | undefined>();
  const out: OverlapFinding[] = [];
  for (const pair of candidatePairs(source, content)) {
    const sampleKey = `${pair.object.name}/${pair.field}`;
    if (!samples.has(sampleKey)) {
      const values = await read(source.connectionId, pair.object.name, pair.field);
      samples.set(sampleKey, values === undefined ? undefined : [...new Set(values.filter((v): v is string => v !== null))].slice(0, MAX_VALUES));
    }
    const sample = samples.get(sampleKey);
    if (sample === undefined || sample.length === 0) continue;
    const held = new Set<string>();
    let unread = false;
    for (let i = 0; i < sample.length && !unread; i += CHUNK) {
      const chunk = sample.slice(i, i + CHUNK);
      const found = await read(pair.connectionId, pair.sourceObject, pair.fieldPath, chunk);
      if (found === undefined) unread = true;
      else for (const v of found) if (v !== null && chunk.includes(v)) held.add(v);
    }
    const isDistinctive = distinctive(sample);
    // A side that could not be asked by value: nothing proposed, unless its values are distinctive and can be read
    // compacted below (ENG-814: a source that cannot filter on the field is still read in a bounded sample).
    if (unread && !isDistinctive) continue;
    if (unread) held.clear();
    let shared = held.size;
    let probability = judgeOverlap(sample.length, shared, isDistinctive);
    let normalisation: string | undefined;
    if (probability === undefined && isDistinctive) {
      // ENG-814: written differently on each side: compared compacted, the other side read in a bounded sample.
      const otherKey = `${pair.connectionId}/${pair.sourceObject}/${pair.fieldPath}`;
      if (!others.has(otherKey)) {
        const values = await read(pair.connectionId, pair.sourceObject, pair.fieldPath);
        others.set(otherKey, values === undefined ? undefined : new Set(values.filter((v): v is string => v !== null).map(compact)));
      }
      const other = others.get(otherKey);
      if (other !== undefined) {
        const compacted = new Set(sample.map(compact).filter((v) => other.has(v)));
        if (compacted.size > shared) {
          shared = compacted.size;
          probability = judgeOverlap(sample.length, shared, true);
          normalisation = COMPACT_CEL;
        }
      }
    }
    if (probability === undefined) continue;
    out.push({
      object: pair.object.name, field: pair.field, typeApiName: pair.type.apiName, property: pair.property,
      connectionId: pair.connectionId, sourceObject: pair.sourceObject, fieldPath: pair.fieldPath, sampled: sample.length, shared, probability,
      ...(normalisation === undefined ? {} : { normalisation }),
    });
  }
  return out;
}

type ObjectTypeProposal = Omit<ObjectTypeDefinition, 'expectedHeadVersionId'>;

/** An object type as a definition a decision can carry: what resolveObjectType reads back. */
export function definitionOf(type: ObjectTypeEntry, content: Content): ObjectTypeProposal {
  const live = type.properties.filter((p) => p.status !== 'retired');
  const nameOf = (id: string | null) => live.find((p) => p.identityId === id)?.apiName;
  return {
    displayName: type.displayName, pluralName: type.pluralName, description: type.description ?? undefined,
    contributingObjects: type.contributingObjects.map((c) => ({ connectionId: c.connectionId, sourceObject: c.sourceObject, identifierFieldPath: c.identifierFieldPath })),
    properties: live.map((p) => ({
      apiName: p.apiName, displayName: p.displayName, description: p.description ?? undefined, dataType: p.dataType, typeParams: p.typeParams,
      nullable: p.nullable,
      ...(p.sharedPropertyId === null ? {} : { sharedProperty: content.sharedProperties.find((s) => s.id === p.sharedPropertyId)?.apiName }),
      ...(p.computedFunctionVersionId === null ? {} : { computedFunctionVersionId: p.computedFunctionVersionId }),
      mappings: p.mappings.map((m) => ({
        connectionId: m.connectionId, sourceObject: m.sourceObject, fieldPath: m.fieldPath,
        ...(m.valueMap === null ? {} : { valueMap: m.valueMap }), ...(m.sourceTimeZone === null ? {} : { sourceTimeZone: m.sourceTimeZone }),
      })),
    })) as ObjectTypeProposal['properties'],
    ...(nameOf(type.primaryKeyPropertyIdentityId) === undefined ? {} : { primaryKey: nameOf(type.primaryKeyPropertyIdentityId) }),
    title: nameOf(type.titlePropertyIdentityId)!,
    matchKeys: type.matchKeys.flatMap((k) => (nameOf(k.propertyIdentityId) === undefined ? [] : [{
      property: nameOf(k.propertyIdentityId)!, ...(k.normalisation === null ? {} : { normalisation: k.normalisation }),
    }])),
    timeFields: type.timeFields.flatMap((t) => (nameOf(t.propertyIdentityId) === undefined ? [] : [{ property: nameOf(t.propertyIdentityId)!, meaning: t.meaning, isDefault: t.isDefault }])),
    implements: type.implements.flatMap((i) => {
      const iface = content.interfaces.find((x) => x.id === i.interfaceId);
      if (iface === undefined) return [];
      return [{
        interface: iface.apiName,
        propertyBindings: Object.fromEntries(Object.entries(i.propertyBindings).flatMap(([sharedId, propertyId]) => {
          const shared = content.sharedProperties.find((s) => s.id === sharedId)?.apiName;
          return shared === undefined || nameOf(propertyId) === undefined ? [] : [[shared, nameOf(propertyId)!]];
        })),
        linkBindings: Object.fromEntries(Object.entries(i.linkBindings).flatMap(([name, linkId]) => {
          const link = content.linkTypes.find((l) => l.id === linkId)?.apiName;
          return link === undefined ? [] : [[name, link]];
        })),
      }];
    }),
    visual: type.visual,
  } as ObjectTypeProposal;
}

/**
 * The existing type with the new object contributing to it: matched on the overlapping
 * property (its match key from then on), each of the type's properties mapped from a field of
 * the new object of the same name and type, and no primary key (it becomes resolvable, spec
 * 22.6). A person confirms, corrects or rejects it.
 */
export function joined(type: ObjectTypeEntry, content: Content, source: SourceSchema, finding: OverlapFinding): ObjectTypeProposal {
  // Two systems make it resolvable: its objects are named by the entity graph, not by one system's key.
  const { primaryKey: _single, ...definition } = definitionOf(type, content);
  const object = source.objects.find((o) => o.name === finding.object)!;
  // ENG-814: a field named as the property is, written with or without its underscores (post_code, postcode); the new
  // object's own name (account_name on accounts) gives the type's title where nothing else does.
  const squash = (name: string) => snake(name).replace(/_/g, '');
  const used = new Set<string>([finding.field]);
  const fieldFor = (apiName: string, dataType: string): string | undefined => {
    if (apiName === finding.property) return finding.field;
    const f = object.fields.find((x) => !used.has(x.name) && PROPOSED_TYPE[x.type] === dataType && (snake(x.name) === apiName || squash(x.name) === squash(apiName)));
    if (f !== undefined) used.add(f.name);
    return f?.name;
  };
  const owned = squash(object.name).replace(/s$/, '');
  const titleField = object.fields.find((x) => PROPOSED_TYPE[x.type] === 'string' && /(^|_)(name|title)$/.test(snake(x.name))
    && (/^(name|title)$/.test(snake(x.name)) || owned.startsWith(squash(snake(x.name).replace(/_(name|title)$/, '')))));
  const mapped = definition.properties.map((p) => {
    let field = p.computedFunctionVersionId === undefined ? fieldFor(p.apiName, p.dataType) : undefined;
    if (field === undefined && p.apiName === definition.title && titleField !== undefined && !used.has(titleField.name)) {
      field = titleField.name;
      used.add(field);
    }
    return field === undefined ? p : { ...p, mappings: [...p.mappings, { connectionId: source.connectionId, sourceObject: object.name, fieldPath: field }] };
  });
  // ENG-814: and every other field of the new object kept, as a property of its own read from it alone: a join never
  // drops what the new system holds (an account's payment terms, its owner, its own code).
  const names = new Set(mapped.map((p) => p.apiName));
  const added = object.fields.filter((f) => !used.has(f.name) && PROPOSED_TYPE[f.type] !== undefined).map((f) => {
    let apiName = snake(f.name).slice(0, 60) || 'field';
    for (let n = 2; names.has(apiName); n += 1) apiName = `${snake(f.name).slice(0, 56)}_${n}`;
    names.add(apiName);
    return {
      apiName, displayName: f.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase()),
      dataType: PROPOSED_TYPE[f.type], nullable: true, mappings: [{ connectionId: source.connectionId, sourceObject: object.name, fieldPath: f.name }],
    };
  });
  return {
    ...definition,
    contributingObjects: [...definition.contributingObjects, { connectionId: source.connectionId, sourceObject: object.name, identifierFieldPath: object.identifier[0]! }],
    properties: [...mapped, ...added] as ObjectTypeProposal['properties'],
    // ENG-814: matched as compared: compacted where the two sides write it differently.
    matchKeys: definition.matchKeys.some((k) => k.property === finding.property) ? definition.matchKeys
      : [...definition.matchKeys, { property: finding.property, ...(finding.normalisation === undefined ? {} : { normalisation: finding.normalisation }) }].slice(0, 8),
  };
}
