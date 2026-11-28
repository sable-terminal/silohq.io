// Name screening's run (D307): the configured object type (customers, owners, suppliers)
// screened against its list type (a sanctions list) by screening.util.ts, each match at the
// floor's probability or more raised as a finding on the screened object.
//
// - Both populations are read once through the executor under the runner's own access, as any
//   detector's is: the list's properties must be visible and clear to the runner, or the run is
//   not configured for them; a bound or an unreachable system is the run's state.
// - Names come from the side's name properties (each value a name, or a list of names; a value
//   with semicolons is several names, as lists write aliases), or from its given and family names
//   apart. Dates of birth, countries and identifiers from theirs. Where an object's systems
//   disagree on one of them, every system's value counts (MAX_DISPUTED_READS objects a run, read
//   one by one; past that the run is bounded, never screened in part).
// - The model learns from the organisation's decisions on earlier screening findings on the
//   type: each confirmed or dismissed finding's grades are a labelled pair. A pair dismissed
//   before is not raised again while its grades are the same; new information (a date of birth
//   filled in, a country changed) raises it for review again.
// - A finding names the screened object; its computation names the list entry (its type and Silo
//   object id), each field's grade and contribution, and the probability. Never a name or a date:
//   the explanation an analyst reads is worked out again from the values when asked
//   (explainScreening), under their own access, and kept nowhere.

import type { OntologyManifest, ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import { screeningSettings, type RunView, type ScreeningFields } from '../../contracts/recognition/detector.contract.ts';
import { readObjectView } from '../../contracts/executor/objectView.contract.ts';
import type { screeningExplanation } from '../../contracts/recognition/finding.contract.ts';
import type { z } from 'zod';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { detectorConfigurationRepo, detectorRepo, findingRepo, type DetectorConfiguration } from '../../repos/recognition/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { parseName, type ParsedName } from '../../utils/nameMatch.util.ts';
import { bestNames, levelsOf, screen, scorePair, PRIOR, type Labelled, type Levels, type Party } from '../../utils/screening.util.ts';
import { screeningProperties } from './configuration.service.ts';
import { access, actor, readManifest, typeOf, type Actor, type Context, type RecognitionDeps } from './deps.service.ts';
import { getFinding } from './findings.service.ts';
import type { PopulationObject } from './detectors.service.ts';
import { readPopulation } from './population.service.ts';
import { connectionsOf, coverageOf, persistFindingsRun, recordStateRun, type Plan } from './runs.service.ts';

/** Decisions the model learns from, newest first, at most. */
const DECISIONS = 2_000;

const apiNameOf = (type: ObjectTypeView, id: string | undefined): string | undefined =>
  id === undefined ? undefined : type.properties.find((p) => p.identityId === id)?.apiName;

/** A value as the strings it holds: an array's items, a text split at semicolons. */
function strings(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  return items.flatMap((v) => (typeof v === 'string' ? v.split(';') : typeof v === 'number' ? [String(v)] : [])).map((v) => v.trim()).filter((v) => v !== '');
}

/** One object as a party to screening: its names, date of birth, countries and identifiers. */
export function partyOf(id: string, values: Record<string, unknown>, type: ObjectTypeView, f: ScreeningFields): Party {
  const value = (identity: string | undefined) => {
    const name = apiNameOf(type, identity);
    return name === undefined ? undefined : values[name];
  };
  const names: ParsedName[] = f.names.flatMap((n) => strings(value(n))).map((text) => parseName(text, f.kind));
  if (f.family !== undefined) {
    const family = strings(value(f.family)).join(' ');
    if (family !== '') names.push(parseName({ given: strings(value(f.given)).join(' '), family }, 'person'));
  }
  return {
    id, names: names.filter((n) => n.parts.length > 0), dob: value(f.dateOfBirth),
    countries: f.countries.flatMap((c) => strings(value(c))), identifiers: f.identifiers.flatMap((i) => strings(value(i))),
  };
}

const valuesOf = (o: PopulationObject): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o.values).filter(([name]) => !o.disputed.includes(name)));

/** Objects with a disputed screening property read one by one for each system's value, at most. */
export const MAX_DISPUTED_READS = 1_000;

/**
 * An object's values for screening. Where systems disagree on a property it screens on, every
 * system's value counts (each name an alias, each date a possibility), read from its object view
 * under the runner's access: a sanctioned party does not escape because two systems spell it
 * differently.
 */
async function screeningValues(deps: RecognitionDeps, ctx: Context, type: ObjectTypeView, objects: readonly PopulationObject[], properties: readonly string[])
  : Promise<{ values: Map<string, Record<string, unknown>> } | { bounded: number }> {
  const names = new Set(properties.map((id) => apiNameOf(type, id)).filter((n): n is string => n !== undefined));
  const disputed = objects.filter((o) => o.disputed.some((d) => names.has(d)));
  if (disputed.length > MAX_DISPUTED_READS) return { bounded: disputed.length };
  const values = new Map(objects.map((o) => [o.id, valuesOf(o)]));
  for (const o of disputed) {
    const out = await deps.services.call(readObjectView, { body: { objectTypeId: type.id, object: { objectId: o.id } } }, { request: ctx.request, correlationId: ctx.correlationId });
    if (out.outcome !== 'object') continue;
    const own = values.get(o.id)!;
    for (const p of out.view.properties) {
      if (!names.has(p.apiName) || !o.disputed.includes(p.apiName) || p.effect !== 'allow') continue;
      own[p.apiName] = [...new Set(p.readings.map((r) => r.value).filter((v) => v !== null && v !== undefined).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))))];
    }
  }
  return { values };
}

/** The run (see the header). */
export async function runScreening(deps: RecognitionDeps, ctx: Context, who: Actor, plan: Plan, type: ObjectTypeView, config: DetectorConfiguration,
  manifest: OntologyManifest, startedAt: string): Promise<RunView> {
  const settings = screeningSettings.parse(config.settings);
  const list = manifest.objectTypes.find((t) => t.id === settings.listObjectTypeId && t.status === 'active');
  if (list === undefined) return recordStateRun(deps, who, ctx.correlationId, plan, type, { state: 'not_configured', detail: { missing: 'list_type' } }, startedAt);
  const listIds = screeningProperties(settings.list);
  const decision = await access(deps, ctx, { objectTypes: [list.id], properties: listIds, connections: list.contributingObjects.map((c) => c.connectionId) });
  if (!decision.typeVisible(list.id) || listIds.some((id) => !decision.propertyClear(id))) {
    return recordStateRun(deps, who, ctx.correlationId, plan, type, { state: 'not_configured', detail: { missing: 'list_access' } }, startedAt);
  }
  const subjects = await readPopulation(deps, ctx, manifest, type.id, plan.examinedIds);
  if (subjects.kind !== 'read') return recordStateRun(deps, who, ctx.correlationId, plan, type, { state: subjects.kind, detail: subjects.detail }, startedAt);
  const entries = await readPopulation(deps, ctx, manifest, list.id, listIds);
  if (entries.kind !== 'read') return recordStateRun(deps, who, ctx.correlationId, plan, type, { state: entries.kind, detail: entries.detail }, startedAt);

  const { decisions, dismissed } = await inTransaction(deps.databases.pool('control'), who.request, async (db) => ({
    decisions: await findingRepo.screeningDecisions(db, plan.detector.id, type.id, DECISIONS),
    dismissed: await findingRepo.screeningDismissed(db, plan.detector.id, type.id),
  }), { readOnly: true });
  const labelled: Labelled[] = decisions.map((d) => ({ levels: d.levels as unknown as Levels, match: d.confirmed }));
  // Grades compared field by field: the database orders a stored object's keys its own way.
  const gradesOf = (levels: Record<string, string>) => ['name', 'dob', 'country', 'identifier'].map((k) => levels[k] ?? '').join('|');
  const dismissedKey = new Set(dismissed.map((d) => `${d.subject}/${d.listObjectId}/${gradesOf(JSON.parse(d.levels) as Record<string, string>)}`));

  const subjectValues = await screeningValues(deps, ctx, type, subjects.objects, plan.examinedIds);
  const listValues = await screeningValues(deps, ctx, list, entries.objects, listIds);
  if ('bounded' in subjectValues || 'bounded' in listValues) {
    const observed = 'bounded' in subjectValues ? subjectValues.bounded : (listValues as { bounded: number }).bounded;
    return recordStateRun(deps, who, ctx.correlationId, plan, type, { state: 'bounded', detail: { bound: 'screening_disputed_reads', limit: MAX_DISPUTED_READS, observed } }, startedAt);
  }
  const parties = subjects.objects.map((o) => partyOf(o.id, subjectValues.values.get(o.id)!, type, settings.subject)).filter((p) => p.names.length > 0);
  const listed = entries.objects.map((o) => partyOf(o.id, listValues.values.get(o.id)!, list, settings.list)).filter((p) => p.names.length > 0);
  const outcome = screen(parties, listed, labelled);
  const raised = outcome.pairs.filter((p) => p.probability >= settings.floor
    && !dismissedKey.has(`${p.subjectId}/${p.listId}/${gradesOf(p.levels as unknown as Record<string, string>)}`));
  const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000;
  const listNames = listIds.map((id) => apiNameOf(list, id)!).filter((n) => n !== undefined);

  return persistFindingsRun(deps, who, ctx.correlationId, plan, type, startedAt, {
    population: subjects.objects.length,
    raise: () => raised.map((p) => ({
      objectIds: [p.subjectId], properties: plan.examined.map((e) => e.apiName), statistic: 'match_probability', value: round(p.probability),
      threshold: settings.floor, thresholdProperty: null, sampleSize: outcome.compared, score: round(p.probability),
      extra: { screening: { listObjectTypeId: list.id, listObjectId: p.listId, levels: p.levels, nameScore: p.nameScore, contributions: p.contributions } },
    })),
    coverage: (properties) => coverageOf(subjects, properties),
    perProperty: false, derive: () => settings.floor,
    // The list read is an input too: its type and connections, so the finding inherits their markings (58.6).
    inputs: [
      { node: { kind: 'object_type_version', refId: list.id, version: list.typeVersionId }, relation: 'derives' },
      ...connectionsOf(list, listNames).map((c) => ({ node: { kind: 'connection' as const, refId: c.connectionId, version: c.connectorVersion }, relation: 'read_via' as const })),
    ],
  });
}

// ----------------------------------------------------------------------------- explaining a match

/** Why a screening finding was raised, as the contract carries it. */
export type ScreeningExplanation = z.output<typeof screeningExplanation>;

/**
 * Why a screening finding was raised, from both objects' values read now as the reader (their
 * access decides what they see; an object they may not read is not found). Kept nowhere.
 */
export async function explainScreening(deps: RecognitionDeps, ctx: Context, findingId: string): Promise<ScreeningExplanation> {
  const who = actor(ctx);
  const notFound = () => new AppError('not_found', 'no such screening finding', { code: 'recognition.finding_not_found' });
  // The finding as any read of it is gated: its type, properties and markings (38.11).
  const view = await getFinding(deps, ctx, findingId, undefined);
  const screening = view.computation.screening;
  const subjectId = view.objectIds[0];
  if (view.detector !== 'name_screening' || screening === undefined || subjectId === undefined) throw notFound();
  const manifest = await readManifest(deps, ctx);
  const type = typeOf(manifest, view.objectTypeId);
  const list = typeOf(manifest, screening.listObjectTypeId);
  const config = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    const detector = await detectorRepo.findByKey(db, 'name_screening');
    return detector === undefined ? undefined : detectorConfigurationRepo.find(db, detector.id, type.id);
  }, { readOnly: true });
  if (config === undefined || config.settings === null) throw notFound();
  const settings = screeningSettings.parse(config.settings);
  const read = async (objectTypeId: string, objectId: string, of: ObjectTypeView) => {
    const out = await deps.services.call(readObjectView, { body: { objectTypeId, object: { objectId } } }, { request: ctx.request, correlationId: ctx.correlationId });
    if (out.outcome !== 'object') throw notFound();
    // As the run reads them: where the systems disagree, each system's value.
    return Object.fromEntries(out.view.properties.filter((p) => p.effect === 'allow' && of.properties.some((q) => q.identityId === p.identityId))
      .map((p) => [p.apiName, p.state === 'disputed' ? [...new Set(p.readings.map((r) => r.value).filter((v) => v !== null && v !== undefined))] : p.value]));
  };
  const subjectValues = await read(type.id, subjectId, type);
  const listValues = await read(list.id, screening.listObjectId, list);
  const subject = partyOf(subjectId, subjectValues, type, settings.subject);
  const entry = partyOf(screening.listObjectId, listValues, list, settings.list);
  const { levels } = levelsOf(subject, entry);
  const best = bestNames(subject, entry);
  const named = (p: Party, i: number) => p.names[i];
  const sn = named(subject, best.aIndex);
  const en = named(entry, best.bIndex);
  const text = (n: ParsedName | undefined, idx: readonly number[]) => idx.map((i) => n?.parts[i]?.text ?? '').join(' ');
  const display = (n: ParsedName | undefined) => (n?.parts ?? []).map((p) => p.text).join(' ');
  const side = (p: Party, objectTypeId: string, objectId: string) => ({
    objectTypeId, objectId, names: p.names.map(display), dateOfBirth: (p.dob ?? null) as ScreeningExplanation['subject']['dateOfBirth'],
    countries: strings(p.countries), identifiers: strings(p.identifiers),
  });
  return {
    findingId, probability: view.computation.value, levels, contributions: screening.contributions ?? scorePair(PRIOR, levels).contributions,
    subject: side(subject, type.id, subjectId), listEntry: side(entry, list.id, screening.listObjectId),
    names: {
      subject: display(sn), listEntry: display(en), score: best.score,
      matches: best.matches.map((m) => ({ subject: text(sn, m.a), listEntry: text(en, m.b), how: m.how })),
      unmatchedSubject: best.unmatchedA.map((i) => sn?.parts[i]?.text ?? ''), unmatchedListEntry: best.unmatchedB.map((i) => en?.parts[i]?.text ?? ''),
    },
  };
}
