// Setup questions (D409; Tommy, 2026-12-02: "ask during the setup like how you ask mid way through writing code"): what
// Silo cannot tell about a connected system on its own, asked of the person setting it up, with its AI's suggestion.
//
// Found from the system's types and a bounded sample of its values (in memory only, as for meanings and links):
//   - a coded column: text the type does not already read through a code map, holding at most twelve distinct short
//     codes (upper case letters and digits: O and C, CRIT and MAJ, A, C and R), and not a key, the title or a currency;
//   - a type's columns still named as the system abbreviates them, where Silo's AI offers a plainer name.
// Silo's AI is asked once per system (cached for an hour per ontology version): the column names always, the code lists
// only where the connection lets it read the system's records (model-gateway nameFields). Without it, codes are still
// asked, with nothing filled in. An answer is applied as the person's own change (derivation.service applyTypeChange):
// a code map on the column's mapping (the property an enum of the meanings given), or the columns' names; answered, a
// question is not asked again.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { nameFields, type fieldNaming } from '../../contracts/model-gateway/extraction.contract.ts';
import type { SetupQuestion } from '../../contracts/ontology/setup.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { connectionRepo } from '../../repos/connect/index.repo.ts';
import { ontologyProposalRepo, relationshipPatternRepo } from '../../repos/ontology/index.repo.ts';
import type { DecisionView } from '../../contracts/ontology/proposal.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import type { z } from 'zod';
import type { Content, ObjectTypeEntry } from './content.service.ts';
import { acting, demand, mainBranch, type Context, type OntologyDeps } from './deps.service.ts';
import { applyTypeChange, confirmDecisions } from './derivation.service.ts';
import { approveProposal, mergeProposal, rebaseBranch } from './versioning.service.ts';
import { definitionOf } from './overlap.service.ts';
import { patternMeaning, tieRoutes } from './relationshipMap.service.ts';
import { createSourceSchemas } from './sourceSchema.service.ts';
import { readContent } from './store.service.ts';

/** Rows read for a coded column's codes: enough to see a code that only later records hold (work in progress). */
export const SAMPLE_ROWS = 50_000;
export const MAX_CODES = 12;
const CODE = /^[A-Z0-9][A-Z0-9_\-/]{0,5}$/;
/** Names that say a column holds codes, for one whose codes are all digits (a status 1, 2, 3). */
const CODE_NAME = /(^|_)(stat|status|code|cd|type|typ|sev|severity|cat|class|kind|grp|group|uom|unit|cntry|country|reason|ud)(_|$)/i;
const SUGGESTIONS_TTL_MS = 60 * 60 * 1000;

type Naming = z.infer<typeof fieldNaming>;
const suggestions = new Map<string, { at: number; naming: Naming | undefined }>();

const words = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim();
/** A column's name as derivation shows it when nobody named it. */
export const defaultName = (field: string): string => words(field).replace(/\b\w/g, (c) => c.toUpperCase());
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether a column's values are codes (pure): a few, short, upper case or digits. */
export function codesOf(field: string, values: readonly string[]): Map<string, number> | undefined {
  const counts = new Map<string, number>();
  for (const v of values) {
    const t = v.trim();
    if (t === '') continue;
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  if (counts.size === 0 || counts.size > MAX_CODES) return undefined;
  const keys = [...counts.keys()];
  if (!keys.every((k) => CODE.test(k))) return undefined;
  if (keys.every((k) => /^\d+$/.test(k)) && !CODE_NAME.test(field)) return undefined;
  if (counts.size === 1 && !CODE_NAME.test(field)) return undefined;
  return counts;
}

interface Coded { type: ObjectTypeEntry; sourceObject: string; property: ObjectTypeEntry['properties'][number]; field: string; counts: Map<string, number> }

async function read(deps: OntologyDeps, ctx: Context, connectionId: string) {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const actor = acting(ctx);
    const main = await mainBranch(deps, actor);
    const content = await readContent(db, actor.organisationId, main.headVersionId!);
    const source = await createSourceSchemas(db).of(connectionId);
    const connection = await connectionRepo.findById(db, connectionId);
    // D417: the links Silo left for a person (a few values, all another table's keys), still undecided, touching this system.
    const pending: { proposalId: string; branchId: string; decision: Extract<DecisionView, { kind: 'link_type' }> }[] = [];
    // ENG-814: and the joins Silo would not make on its own (they change a type in use), this system's records joining a type.
    const joins: { proposalId: string; branchId: string; decision: Extract<DecisionView, { kind: 'object_type' }> }[] = [];
    for (const p of (await ontologyProposalRepo.list(db, true, 200)).filter((x) => x.origin === 'derivation' && x.status === 'in_review')) {
      for (const d of (p.changes as unknown as { decisions?: DecisionView[] }).decisions ?? []) {
        if (d.kind === 'object_type' && d.status === 'undecided' && d.evidence.some((e) => e.source === 'overlap')
          && d.definition.contributingObjects.some((c) => c.connectionId === connectionId)) {
          joins.push({ proposalId: p.id, branchId: p.branchId, decision: d });
          continue;
        }
        if (d.kind !== 'link_type' || d.status !== 'undecided') continue;
        if (!d.definition.routes.some((r) => r.connectionId === connectionId || r.referencedConnectionId === connectionId)) continue;
        pending.push({ proposalId: p.id, branchId: p.branchId, decision: d });
      }
    }
    return { content, source, versionId: main.headVersionId!, aiReadsText: connection?.aiReadsText === true, pending, joins };
  }, { readOnly: true });
}

/** The system's types, each with its object here. */
const typesOf = (content: Content, connectionId: string) => content.objectTypes.filter((t) => t.status === 'active')
  .flatMap((t) => t.contributingObjects.filter((c) => c.connectionId === connectionId).map((c) => ({ type: t, sourceObject: c.sourceObject })));

const mappingOf = (p: ObjectTypeEntry['properties'][number], connectionId: string, sourceObject: string) =>
  p.mappings.find((m) => m.connectionId === connectionId && m.sourceObject === sourceObject);

export async function listSetupQuestions(deps: OntologyDeps, ctx: Context, connectionId: string)
  : Promise<{ questions: SetupQuestion[]; suggestions: 'suggested' | 'unavailable' | 'codes_off' }> {
  await demand(deps, ctx, 'ontology.propose');
  const { content, source, versionId, aiReadsText, pending, joins } = await read(deps, ctx, connectionId);
  const typed = typesOf(content, connectionId);
  // Keys and the fields links read (or would, once a person says so) are never codes to name.
  const routes = [...content.linkTypes.filter((l) => l.status === 'active').flatMap((l) => l.routes), ...pending.flatMap((x) => x.decision.definition.routes)];
  const keyFields = new Set(routes.flatMap((r) => [
    `${r.connectionId}/${r.sourceObject}/${r.foreignKeyField}`, `${r.referencedConnectionId ?? r.connectionId}/${r.referencedObject ?? ''}/${r.referencedField}`]));
  const coded: Coded[] = [];
  for (const { type, sourceObject } of typed) {
    const currencies = new Set(type.properties.map((p) => p.typeParams?.['currencyProperty']).filter((x): x is string => typeof x === 'string'));
    const candidates = type.properties.filter((p) => p.status !== 'retired' && p.computedFunctionVersionId === null && (p.dataType === 'string' || p.dataType === 'enum')
      && p.identityId !== type.titlePropertyIdentityId && p.identityId !== type.primaryKeyPropertyIdentityId && !currencies.has(p.apiName))
      .flatMap((p) => {
        const m = mappingOf(p, connectionId, sourceObject);
        return m === undefined || keyFields.has(`${connectionId}/${sourceObject}/${m.fieldPath}`) ? [] : [{ p, field: m.fieldPath, known: m.valueMap }];
      });
    if (candidates.length === 0) continue;
    try {
      const out = await deps.services.call(readObject, {
        body: { connectionId, reason: 'query', step: { object: sourceObject, fields: candidates.map((c) => c.field), limit: SAMPLE_ROWS } },
      }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 });
      for (const c of candidates) {
        const counts = codesOf(c.field, out.rows.map((r) => r[c.field]).filter((v) => v !== null && v !== undefined).map(String));
        if (counts === undefined) continue;
        // A column already answered is asked again only about codes that have appeared since, those alone.
        const fresh = c.known === null ? counts : new Map([...counts].filter(([code]) => !(code in c.known!)));
        if (fresh.size > 0) coded.push({ type, sourceObject, property: c.p, field: c.field, counts: fresh });
      }
    } catch {
      deps.logger.warn('an object could not be read for setup questions', { event: 'ontology.setup_unread', resourceType: 'connection', resourceId: connectionId });
    }
  }

  // Silo's AI, once per system and ontology version: names always, codes only where it may read the records.
  const key = `${acting(ctx).organisationId}/${connectionId}/${versionId}/${aiReadsText}`;
  let cached = suggestions.get(key);
  if (cached === undefined || Date.now() - cached.at > SUGGESTIONS_TTL_MS) {
    let naming: Naming | undefined;
    try {
      const objects = typed.map(({ type, sourceObject }) => ({
        name: sourceObject,
        fields: type.properties.filter((p) => p.status !== 'retired').flatMap((p) => {
          const m = mappingOf(p, connectionId, sourceObject);
          return m === undefined ? [] : [{ name: m.fieldPath, type: p.dataType }];
        }).slice(0, 300),
        codes: aiReadsText ? coded.filter((c) => c.type.id === type.id && c.sourceObject === sourceObject).map((c) => ({ field: c.field, values: [...c.counts.keys()], records: [...c.counts.values()] })) : [],
      })).filter((o) => o.fields.length > 0).slice(0, 60);
      if (objects.length > 0) naming = (await deps.services.call(nameFields, { body: { connectionId, system: source.connectionName, objects } },
        { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 120_000 })).naming;
    } catch {
      deps.logger.warn('Silo\'s AI could not suggest names for a system', { event: 'ontology.setup_unnamed', resourceType: 'connection', resourceId: connectionId });
    }
    cached = { at: Date.now(), naming };
    suggestions.set(key, cached);
  }
  const named = (object: string) => cached!.naming?.objects.find((o) => o.object === object);

  const questions: SetupQuestion[] = [];
  for (const { type, sourceObject } of typed) {
    const items = type.properties.filter((p) => p.status !== 'retired').flatMap((p) => {
      const m = mappingOf(p, connectionId, sourceObject);
      if (m === undefined || p.displayName !== defaultName(m.fieldPath)) return [];
      const suggested = named(sourceObject)?.names.find((n) => n.field === m.fieldPath)?.name;
      return suggested === undefined || plain(suggested) === plain(p.displayName) ? [] : [{ property: p.apiName, field: m.fieldPath, current: p.displayName, suggested }];
    });
    // What one of its records is called, where Silo's AI offers a plainer name than the table's.
    const offered = named(sourceObject)?.record;
    const record = offered === undefined || plain(offered.plural) === plain(type.pluralName) ? undefined
      : { current: { singular: type.displayName, plural: type.pluralName }, suggested: offered };
    if (items.length > 0 || record !== undefined) {
      questions.push({ kind: 'names', id: `names.${type.id}`, objectTypeId: type.id, typeName: type.pluralName, table: sourceObject, ...(record === undefined ? {} : { record }), items });
    }
    for (const c of coded.filter((x) => x.type.id === type.id && x.sourceObject === sourceObject)) {
      const meanings = named(sourceObject)?.codes.find((x) => x.field === c.field)?.meanings ?? [];
      questions.push({
        kind: 'codes', id: `codes.${type.id}.${c.property.identityId}`, objectTypeId: type.id, typeName: type.pluralName, property: c.property.apiName,
        propertyName: c.property.displayName, field: c.field, table: sourceObject,
        codes: [...c.counts].sort((a, b) => b[1] - a[1]).map(([code, records]) => ({ code, records, suggested: meanings.find((x) => x.code === code)?.meaning ?? null })),
      });
    }
  }
  // D417: each link left for a person, asked yes or no with why Silo thinks so.
  for (const { decision } of pending) {
    const r = decision.definition.routes.find((x) => x.connectionId === connectionId || x.referencedConnectionId === connectionId)!;
    const holder = content.objectTypes.find((t) => t.status === 'active' && t.contributingObjects.some((c) => c.connectionId === r.connectionId && c.sourceObject === r.sourceObject));
    const other = content.objectTypes.find((t) => t.status === 'active' && t.id !== holder?.id && (t.apiName === decision.definition.from || t.apiName === decision.definition.to));
    if (holder === undefined || other === undefined) continue;
    const fieldName = (t: ObjectTypeEntry, connection: string, object: string | undefined, field: string) =>
      t.properties.find((p) => p.mappings.some((m) => m.connectionId === connection && (object === undefined || m.sourceObject === object) && m.fieldPath === field))?.displayName ?? field;
    questions.push({
      kind: 'link', id: `link.${decision.id}`,
      holder: { typeName: holder.pluralName, field: fieldName(holder, r.connectionId, r.sourceObject, r.foreignKeyField), table: r.sourceObject, column: r.foreignKeyField },
      target: {
        typeName: other.pluralName, field: fieldName(other, r.referencedConnectionId ?? r.connectionId, r.referencedObject, r.referencedField),
        table: r.referencedObject ?? other.contributingObjects.find((c) => c.connectionId === (r.referencedConnectionId ?? r.connectionId))?.sourceObject ?? '', column: r.referencedField,
      },
      across: r.referencedConnectionId !== undefined && r.referencedConnectionId !== r.connectionId,
      evidence: decision.evidence.map((e) => e.detail).slice(0, 5),
    });
  }
  // ENG-814: each join Silo would not make on its own, asked: are these the same kind of record?
  const systemNames = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => new Map((await connectionRepo.list(db, 500)).map((c) => [c.id, c.name])), { readOnly: true });
  for (const { decision } of joins) {
    const existing = content.objectTypes.find((t) => t.status === 'active' && t.apiName === decision.apiName);
    // Asked on the page of the system whose records would join, not on the page of the one already feeding the type.
    const mine = decision.definition.contributingObjects.find((c) => c.connectionId === connectionId
      && !existing?.contributingObjects.some((e) => e.connectionId === c.connectionId && e.sourceObject === c.sourceObject));
    const own = mine === undefined ? undefined : content.objectTypes.find((t) => t.status === 'active' && t.id !== existing?.id
      && t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === mine.sourceObject));
    if (existing === undefined || mine === undefined) continue;
    questions.push({
      kind: 'same', id: `same.${decision.id}`,
      type: { typeName: own?.pluralName ?? mine.sourceObject, table: mine.sourceObject },
      existing: { typeName: existing.pluralName, systems: [...new Set(existing.contributingObjects.map((c) => systemNames.get(c.connectionId) ?? 'another system'))] },
      evidence: decision.evidence.map((e) => e.detail).slice(0, 5),
    });
  }
  return { questions, suggestions: cached.naming === undefined ? 'unavailable' : !aiReadsText && coded.length > 0 ? 'codes_off' : 'suggested' };
}

/** ENG-811: links just merged tied to their patterns on the map now, not at the next background pass; a failure only waits for that pass. */
async function tieNow(deps: OntologyDeps, ctx: Context): Promise<void> {
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => tieRoutes(db, ctx.request.organisationId!)).catch((error: unknown) => {
    deps.logger.warn('links just made could not be tied to the map; the next pass ties them', {
      event: 'ontology.routes_untied', reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
    });
  });
}

/** ENG-808: the confidence at which Silo itself takes a link when it makes a system's types (derivation's AUTO_CONFIDENT). */
const PROVEN = 0.85;
/** ENG-808: the fewest values tested, every one found, that proves a named key whose values are few. */
const MOST_FEW = 5;

/**
 * ENG-808: the links Silo left for a person when it made a system's types (D417), because then it had only their names to go
 * on, settled by Silo once the background tests prove them: the same route on the map validated or confirmed, its meaning
 * established (names that stand, how its records behave, a lesson), never contradicted, at the confidence derivation itself
 * accepts a link at. A person is then never asked what the records already showed (found in the ENG-804 trial: a sales
 * order's customer_id, its values all customers' keys, asked about). One the records contradict, or still unproven, waits for
 * them as before. Run in the background tests, as the person who connected the system; each settled as theirs would be
 * (confirmed, merged, audited, undoable), and waiting for a second person where the system asks for one.
 */
export async function settleProvenLinks(deps: OntologyDeps, ctx: Context, connectionId: string): Promise<number> {
  const { content, pending } = await read(deps, ctx, connectionId);
  if (pending.length === 0) return 0;
  const patterns = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => relationshipPatternRepo.listWithStatement(db, { connectionId }, 2_000), { readOnly: true });
  const sourceOf = (typeApiName: string, connection: string) => content.objectTypes.find((t) => t.apiName === typeApiName)
    ?.contributingObjects.find((c) => c.connectionId === connection)?.sourceObject;
  const proven = (d: (typeof pending)[number]['decision']) => d.definition.routes.length === 1 && d.definition.routes.every((r) => {
    const targetConnection = r.referencedConnectionId ?? r.connectionId;
    const targetObject = r.referencedObject ?? sourceOf(d.definition.from, targetConnection);
    const p = patterns.find((x) => x.holderConnectionId === r.connectionId && x.holderObject === r.sourceObject && x.holderField === r.foreignKeyField
      && x.targetConnectionId === targetConnection && x.targetObject === targetObject && x.targetField === r.referencedField);
    if (p === undefined || (p.state !== 'validated' && p.state !== 'confirmed')) return false;
    const meaning = patternMeaning(p);
    if (!meaning.established || meaning.authority === 'none') return false;
    // A key with few values (ten suppliers on the orders) is proven by every one of them found, as a person joining at a
    // glance would take it, where the names stand on their own; the AI's reading alone needs derivation's confidence.
    const allFound = p.tested >= MOST_FEW && p.matched === p.tested && meaning.authority !== 'ai';
    return Number(p.confidence) >= PROVEN || allFound;
  });
  const byProposal = new Map<string, { branchId: string; ids: string[] }>();
  for (const held of pending.filter((x) => proven(x.decision))) {
    const entry = byProposal.get(held.proposalId) ?? { branchId: held.branchId, ids: [] };
    entry.ids.push(held.decision.id);
    byProposal.set(held.proposalId, entry);
  }
  let settled = 0;
  for (const [proposalId, { branchId, ids }] of byProposal) {
    try {
      // The proposal's branch began at main as it was then: brought up to date first, as a person's answer is.
      await rebaseBranch(deps, ctx, branchId, {}).catch(() => undefined);
      const decided = await confirmDecisions(deps, ctx, proposalId, ids.map((decisionId) => ({ decisionId, action: 'accept' as const })));
      if (decided.proposal.status !== 'approved') continue;
      await mergeProposal(deps, ctx, decided.proposal.id);
      settled += ids.length;
      await tieNow(deps, ctx);
    } catch (error) {
      deps.logger.warn('links proven by their records could not be settled; they wait for a person', {
        event: 'ontology.proven_links_unsettled', resourceType: 'ontology_proposal', resourceId: proposalId,
        reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
      });
    }
  }
  return settled;
}

export async function answerSetupQuestion(deps: OntologyDeps, ctx: Context, connectionId: string, questionId: string,
  answer: { names?: { property: string; name: string }[] | undefined; record?: { singular: string; plural: string } | undefined; codes?: { code: string; meaning: string }[] | undefined; link?: boolean | undefined;
    same?: boolean | undefined })
  : Promise<{ outcome: 'applied' | 'awaiting_review'; proposalId: string }> {
  await demand(deps, ctx, 'ontology.confirm');
  const [kind, typeId, propertyId] = questionId.split('.');
  const { content, pending, joins } = await read(deps, ctx, connectionId);
  if (kind === 'same') {
    // ENG-814: the join, as the person decides it; it changes a type in use, so it also needs ontology.manage, which a
    // person answering here may give (authors approve their own model changes, D375), else it waits for one who may.
    if (answer.same === undefined) throw new AppError('validation', 'a same question is answered yes or no', { code: 'ontology.setup_answer_kind' });
    const held = joins.find((x) => x.decision.id === typeId);
    if (held === undefined) throw new AppError('not_found', 'no such question about this system', { code: 'ontology.setup_question_unknown' });
    await rebaseBranch(deps, ctx, held.branchId, {}).catch(() => undefined);
    let decided = (await confirmDecisions(deps, ctx, held.proposalId, [{ decisionId: held.decision.id, action: answer.same ? 'accept' : 'reject' }])).proposal;
    if (decided.status !== 'approved' && answer.same) decided = await approveProposal(deps, ctx, decided.id, 'ontology.manage').catch(() => decided);
    if (decided.status !== 'approved') return { outcome: 'awaiting_review', proposalId: decided.id };
    const merged = await mergeProposal(deps, ctx, decided.id);
    return { outcome: 'applied', proposalId: merged.proposal.id };
  }
  if (kind === 'link') {
    // The decision is wherever it waits now (an answer moves the rest to a follow-up proposal); confirmed or refused as the
    // person, and merged, so it is audited and undoable, and waits for a second person where the system asks for one.
    if (answer.link === undefined) throw new AppError('validation', 'a link question is answered yes or no', { code: 'ontology.setup_answer_kind' });
    const held = pending.find((x) => x.decision.id === typeId);
    if (held === undefined) throw new AppError('not_found', 'no such question about this system', { code: 'ontology.setup_question_unknown' });
    // The follow-up's branch began at main as it was, before the types it links were merged: brought up to date first.
    await rebaseBranch(deps, ctx, held.branchId, {}).catch(() => undefined);
    const decided = await confirmDecisions(deps, ctx, held.proposalId, [{ decisionId: held.decision.id, action: answer.link ? 'accept' : 'reject' }]);
    if (decided.proposal.status !== 'approved') return { outcome: 'awaiting_review', proposalId: decided.proposal.id };
    const merged = await mergeProposal(deps, ctx, decided.proposal.id);
    // ENG-811: the link the person made is the map's pattern followed at once, so the system's page stops counting it as waiting.
    await tieNow(deps, ctx);
    return { outcome: 'applied', proposalId: merged.proposal.id };
  }
  const type = content.objectTypes.find((t) => t.id === typeId && t.status === 'active');
  const sourceObject = type?.contributingObjects.find((c) => c.connectionId === connectionId)?.sourceObject;
  if (type === undefined || sourceObject === undefined || (kind !== 'names' && kind !== 'codes')) {
    throw new AppError('not_found', 'no such question about this system', { code: 'ontology.setup_question_unknown' });
  }
  const definition = definitionOf(type, content);
  if (kind === 'names') {
    if (answer.names === undefined && answer.record === undefined) throw new AppError('validation', 'a names question is answered with names', { code: 'ontology.setup_answer_kind' });
    const given = new Map((answer.names ?? []).map((n) => [n.property, n.name.slice(0, 200)]));
    definition.properties = definition.properties.map((p) => (given.has(p.apiName) ? { ...p, displayName: given.get(p.apiName)! } : p));
    if (answer.record !== undefined) {
      definition.displayName = answer.record.singular.slice(0, 200);
      definition.pluralName = answer.record.plural.slice(0, 200);
    }
    return applyTypeChange(deps, ctx, connectionId, type.apiName, definition,
      `${[...(answer.record === undefined ? [] : [`${type.apiName} as ${answer.record.plural}`]), ...given.keys()].join(', ')}: named by a person while setting the system up, from Silo's AI's suggestions`);
  }
  const property = type.properties.find((p) => p.identityId === propertyId);
  if (property === undefined || answer.codes === undefined || answer.codes.length === 0) {
    throw new AppError('validation', 'a codes question is answered with what each code means', { code: 'ontology.setup_answer_kind' });
  }
  // New codes in a column already answered join its meanings; the earlier ones stand.
  const before = property.mappings.find((m) => m.connectionId === connectionId && m.sourceObject === sourceObject)?.valueMap ?? {};
  const valueMap = { ...before, ...Object.fromEntries(answer.codes.map((c) => [c.code, c.meaning.slice(0, 200)])) };
  // A column read through a code map is an enum: its values are the meanings given.
  definition.properties = definition.properties.map((p) => (p.apiName !== property.apiName ? p : {
    ...p, dataType: 'enum' as const,
    mappings: p.mappings.map((m) => (m.connectionId === connectionId && m.sourceObject === sourceObject ? { ...m, valueMap } : m)),
  }));
  return applyTypeChange(deps, ctx, connectionId, type.apiName, definition,
    `${property.apiName}: what its codes mean (${Object.entries(valueMap).map(([c, m]) => `${c} ${m}`).join(', ')}), given by a person while setting the system up`);
}
