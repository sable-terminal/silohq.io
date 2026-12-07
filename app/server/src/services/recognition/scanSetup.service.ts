// The scan set up and run (D414): Silo configures its scan detectors (scan.service.ts) on every type from what it
// understood of it, then runs them, as the person who asked. No person names a role: the roles are found from the
// types' own names (as written, or as a person named them while setting the system up), their types (dates, money,
// enums), the links the records hold (D408) and, for an outcome or a status held as text, the few values it holds.
//
//   planned and actual dates   a date named for when it was due (promised, due, expected, planned, delivery date) and
//                              one for when it happened (received, actual, arrived, completed);
//   a price                    money named for a price or rate per unit;
//   an outcome                 an enum or a short text whose values include a failure (failed, rejected, defective);
//   a status                   one whose values include open (open, pending, outstanding, awaiting);
//   a severity                 one whose values include critical (critical, severe, urgent, high), for a problem's reach;
//   a batch                    a key naming a lot, batch, heat, goods receipt or delivery;
//   the keys                   the fields a record holds of another type's records (a supplier, a part): what a
//                              finding is about; for single_source, one named for an item and one for a party;
//   what is at stake           money named for a value or total, else any money.
// A role not found leaves that detector unconfigured on that type. Set up again, Silo's roles replace the scan detectors'
// settings; one a person switched off stays off.

import type { ObjectTypeView, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { ScanSettings } from '../../contracts/recognition/detector.contract.ts';
import { configureDetector, listConfigurations } from './configuration.service.ts';
import { demand, readManifest, type Context, type RecognitionDeps } from './deps.service.ts';
import { readPopulation } from './population.service.ts';
import { runDetectorsOn } from './runs.service.ts';
import { SCAN_DETECTORS, type ScanDetector } from './scan.service.ts';

type Property = ObjectTypeView['properties'][number];

const words = (p: Property): string => `${p.apiName.replace(/_/g, ' ')} ${p.displayName}`.toLowerCase();
const PLANNED = /\b(promised|due|expected|planned|plan|target|scheduled|deadline|required|requested|delivery date|dlv)\b/;
const ACTUAL = /\b(received|rcv|recv|actual|arrived|completed|done|delivered|ret|returned)\b/;
const PRICE = /\b(price|prc|rate|unit cost)\b/;
const VALUE = /\b(value|val|total|amount|line)\b/;
const QUANTITY = /\b(qty|quantity|units)\b/;
const OUTCOME = /\b(result|outcome|decision|ud|verdict|status|stat|state|disposition)\b/;
const FAILURE = /\b(fail|failed|failure|reject|rejected|defect|defective|non.?conform\w*|scrap|nok)\b/i;
/**
 * A status still open: the word alone or starting what a system says (7 Dec 2026: "awaiting parts", "pending approval" were
 * not open, so a work order overdue while waiting for its part was never raised).
 */
const OPEN = /^(open|opened|pending|outstanding|in progress|awaiting|wip|not received|unfilled)\b/i;
/** Whether a status value means the record is still open. */
export const isOpenValue = (value: string): boolean => OPEN.test(value.trim());
const PARTY = /\b(supplier|vendor|vend|carrier|customer|cust|seller|manufacturer|contractor)\b/;
const SEVERITY = /\b(sev|severity|priority|criticality|grade|impact)\b/;
const SEVERE = /^(critical|crit|severe|urgent|high|very high|blocker|p1|sev ?1)$/i;
/** A key naming a batch: a lot, a batch, a heat, a goods receipt or delivery. */
const BATCH = /\b(lot|batch|heat|charge|grn|receipt|delivery|consignment)\b/;
/** A sourcing list: which parties are approved for which items. */
const SOURCING = /\b(approved|approval|sources?|src|sourcing|source list|supplier parts?|vendor materials?|info records?)\b/;
const ITEM = /\b(part|material|matl|item|product|sku|component|article)\b/;

const money = (p: Property) => typeof p.typeParams?.['currencyProperty'] === 'string' || typeof p.typeParams?.['currency'] === 'string';
const live = (t: ObjectTypeView) => t.properties.filter((p) => p.status === 'active' && p.computedFunctionVersionId === null);

/** The keys a type's records hold of other types' records, and what each names where it is that type's identifier. */
function keysOf(manifest: OntologyManifest, t: ObjectTypeView): { property: Property; about?: NonNullable<ScanSettings['about']>[number] | undefined; target: ObjectTypeView }[] {
  const out: { property: Property; about?: NonNullable<ScanSettings['about']>[number] | undefined; target: ObjectTypeView }[] = [];
  for (const l of manifest.linkTypes.filter((x) => x.status === 'active')) {
    for (const r of l.routes) {
      if (!t.contributingObjects.some((c) => c.connectionId === r.connectionId && c.sourceObject === r.sourceObject)) continue;
      const property = live(t).find((p) => p.mappings.some((m) => m.connectionId === r.connectionId && m.sourceObject === r.sourceObject && m.fieldPath === r.foreignKeyField));
      const targetId = l.fromTypeId === t.id ? l.toTypeId : l.fromTypeId;
      const target = manifest.objectTypes.find((x) => x.id === targetId && x.status === 'active');
      if (property === undefined || target === undefined || target.id === t.id || property.identityId === t.primaryKeyPropertyIdentityId) continue;
      if (out.some((k) => k.property.identityId === property.identityId)) continue;
      const refConnection = r.referencedConnectionId ?? r.connectionId;
      const refObject = r.referencedObject ?? target.contributingObjects.find((c) => c.connectionId === refConnection)?.sourceObject;
      const identifies = target.contributingObjects.find((c) => c.connectionId === refConnection && c.sourceObject === refObject && c.identifierFieldPath === r.referencedField);
      out.push({ property, target, ...(identifies === undefined ? {} : { about: { by: property.identityId, objectTypeId: target.id, connectionId: identifies.connectionId, sourceObject: identifies.sourceObject } }) });
    }
  }
  return out;
}

const named = (k: { property: Property; target: ObjectTypeView }, re: RegExp) => re.test(words(k.property)) || re.test(`${k.target.apiName.replace(/_/g, ' ')} ${k.target.displayName}`.toLowerCase());

/** The roles of each scan detector on one type, where found (the text values sampled where needed). */
export function rolesOf(manifest: OntologyManifest, t: ObjectTypeView, textValues: ReadonlyMap<string, readonly string[]>): Partial<Record<ScanDetector, ScanSettings>> {
  const props = live(t);
  // The keys naming a party or an item first (a supplier, a part): what a finding is best about; at most three.
  const keys = keysOf(manifest, t).sort((a, b) => Number(named(b, PARTY) || named(b, ITEM)) - Number(named(a, PARTY) || named(a, ITEM))).slice(0, 3);
  if (keys.length === 0) return {};
  const by = keys.map((k) => k.property.identityId);
  const about = keys.flatMap((k) => (k.about === undefined ? [] : [k.about]));
  const dates = props.filter((p) => p.dataType === 'date' || p.dataType === 'timestamp');
  const planned = dates.find((p) => PLANNED.test(words(p)));
  const actual = dates.find((p) => p !== planned && ACTUAL.test(words(p)));
  const monies = props.filter((p) => money(p) || p.dataType === 'decimal');
  const price = monies.find((p) => PRICE.test(words(p)) && !VALUE.test(words(p)));
  const value = props.filter(money).find((p) => VALUE.test(words(p))) ?? props.find(money);
  const quantity = props.find((p) => (p.dataType === 'integer' || p.dataType === 'decimal') && QUANTITY.test(words(p)));
  const valuesOf = (p: Property): string[] => (p.dataType === 'enum'
    ? [...new Set(p.mappings.flatMap((m) => Object.values(m.valueMap ?? {})))] : [...(textValues.get(p.identityId) ?? [])]);
  const outcome = props.find((p) => (p.dataType === 'enum' || p.dataType === 'string') && OUTCOME.test(words(p)) && valuesOf(p).some((v) => FAILURE.test(v)));
  const status = props.find((p) => (p.dataType === 'enum' || p.dataType === 'string') && OUTCOME.test(words(p)) && valuesOf(p).some(isOpenValue));
  // The currency the amounts at stake are in, where they name one beside them (D401).
  const currencyName = value?.typeParams?.['currencyProperty'];
  const currency = typeof currencyName === 'string' ? props.find((p) => p.apiName === currencyName) : undefined;
  const base = { by, ...(about.length === 0 ? {} : { about }), ...(value === undefined ? {} : { value: value.identityId }), ...(currency === undefined ? {} : { currency: currency.identityId }) };
  const out: Partial<Record<ScanDetector, ScanSettings>> = {};
  if (planned !== undefined && actual !== undefined) out.late_against_plan = { ...base, planned: planned.identityId, actual: actual.identityId };
  const when = actual ?? dates.find((p) => p.identityId === t.timeFields.find((f) => f.isDefault)?.propertyIdentityId);
  const items = keys.filter((k) => named(k, ITEM));
  if (price !== undefined && when !== undefined) {
    out.price_creep = { by: (items.length > 0 ? items : keys).map((k) => k.property.identityId), ...(about.length === 0 ? {} : { about }), measure: price.identityId, actual: when.identityId,
      ...(quantity === undefined ? {} : { quantity: quantity.identityId }), ...(currency === undefined ? {} : { currency: currency.identityId }) };
  }
  if (outcome !== undefined) out.failure_rate = { ...base, measure: outcome.identityId, values: valuesOf(outcome).filter((v) => FAILURE.test(v)) };
  if (status !== undefined && planned !== undefined) out.overdue_open = { ...base, measure: status.identityId, planned: planned.identityId, values: valuesOf(status).filter(isOpenValue) };
  // problem_reach: open records of a critical severity naming a batch: what that batch reached.
  const severity = props.find((p) => (p.dataType === 'enum' || p.dataType === 'string') && SEVERITY.test(words(p)) && valuesOf(p).some((v) => SEVERE.test(v.trim())));
  const batch = keys.find((k) => named(k, BATCH));
  if (status !== undefined && severity !== undefined && batch !== undefined) {
    out.problem_reach = {
      by: [batch.property.identityId], measure: status.identityId, values: valuesOf(status).filter(isOpenValue),
      severity: severity.identityId, severe: valuesOf(severity).filter((v) => SEVERE.test(v.trim())),
    };
  }
  const item = items[0];
  const party = keys.find((k) => named(k, PARTY) && k !== item);
  // Single source is read from a sourcing list (approved suppliers, a source list), where one party per item means only
  // one is approved; on orders or deliveries it would say the same thing again for every kind of record.
  if (item !== undefined && party !== undefined && SOURCING.test(`${t.apiName.replace(/_/g, ' ')} ${t.displayName} ${t.pluralName}`.toLowerCase())) {
    out.single_source = { by: [party.property.identityId], item: item.property.identityId, ...(about.length === 0 ? {} : { about }), ...(value === undefined ? {} : { value: value.identityId }) };
  }
  return out;
}

export async function setUpScan(deps: RecognitionDeps, ctx: Context): Promise<{ configured: { objectTypeId: string; detector: ScanDetector }[] }> {
  await demand(deps, ctx, 'recognition.configure');
  const manifest = await readManifest(deps, ctx);
  const configured: { objectTypeId: string; detector: ScanDetector }[] = [];
  for (const t of manifest.objectTypes.filter((x) => x.status === 'active')) {
    // An outcome or status held as text: its few values, read once.
    const texts = live(t).filter((p) => p.dataType === 'string' && (OUTCOME.test(words(p)) || SEVERITY.test(words(p))));
    const textValues = new Map<string, string[]>();
    if (texts.length > 0) {
      const read = await readPopulation(deps, ctx, manifest, t.id, texts.map((p) => p.identityId));
      if (read.kind === 'read') {
        for (const p of texts) {
          const values = [...new Set(read.objects.map((o) => o.values[p.apiName]).filter((v): v is string => typeof v === 'string'))];
          if (values.length <= 12) textValues.set(p.identityId, values);
        }
      }
    }
    const roles = rolesOf(manifest, t, textValues);
    const existing = await listConfigurations(deps, ctx, t.id);
    for (const [detector, scan] of Object.entries(roles) as [ScanDetector, ScanSettings][]) {
      const kept = existing.find((c) => c.detector === detector);
      await configureDetector(deps, ctx, t.id, detector, { properties: [], timeField: null, enabled: kept?.enabled ?? true, scan, ...(kept === undefined ? {} : { version: kept.version }) });
      configured.push({ objectTypeId: t.id, detector });
    }
    // A scan detector whose roles are no longer found on the type is switched off, its settings kept.
    for (const c of existing.filter((x) => SCAN_DETECTORS.includes(x.detector as ScanDetector) && x.enabled && !(x.detector in roles))) {
      await configureDetector(deps, ctx, t.id, c.detector, { properties: [], timeField: null, enabled: false, version: c.version });
    }
  }
  return { configured };
}

/** The scan: set up, then every type it configured run, as the person who asked. */
export async function runTheScan(deps: RecognitionDeps, ctx: Context): Promise<{ configured: number; runs: Awaited<ReturnType<typeof runDetectorsOn>>['runs'] }> {
  const { configured } = await setUpScan(deps, ctx);
  const runs: Awaited<ReturnType<typeof runDetectorsOn>>['runs'] = [];
  for (const typeId of [...new Set(configured.map((c) => c.objectTypeId))]) {
    const detectors = configured.filter((c) => c.objectTypeId === typeId).map((c) => c.detector);
    runs.push(...(await runDetectorsOn(deps, ctx, { objectTypeId: typeId, detectors: SCAN_DETECTORS.filter((d) => detectors.includes(d)) })).runs);
  }
  return { configured: configured.length, runs };
}
