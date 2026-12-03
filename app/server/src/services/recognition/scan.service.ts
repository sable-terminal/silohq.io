// The scan (D414; Tommy, 2026-12-02: "plug in, highlight those inefficiencies, and fix them from a single place"): Silo
// finds what is going wrong without being asked, from general patterns over what it understood of the systems (dates,
// money, codes, the links to suppliers and parts), never from a feature per industry. Each pattern is a detector of
// the family "scan", configured automatically (scanSetup.service.ts) and run like any other (runs.service.ts): arithmetic
// over a population read through the executor, a fact, never a judgement; no model takes part.
//
//   late_against_plan  a planned date and an actual one on the same records (promised and received): for each party or
//                      item the records name, how late they have been lately, against before and against the rest;
//   price_creep        an amount per unit over time, for each item: how far it has risen from what it was;
//   failure_rate       an outcome some of whose values mean failure (rejected, failed): for each party, the share that
//                      failed against everyone's;
//   overdue_open       records still open (a status meaning open) past their planned date: for each party, how many
//                      and what they hold;
//   single_source      the items only one party has ever supplied: what depends on that one source;
//   problem_reach      an open, critical problem (a non-conformance) traced through the lot it names to everything the
//                      lot reached (reach.service.ts; it reads other types, so runs.service runs it).
//
// A finding names the records it rests on by Silo object id and carries figures (days late, a rise in per cent, an
// amount at stake), never a record value; the group it is about is named by the property that groups it and one of its
// records, so who it is is read, as the reader may see it, when the finding is shown.

import type { PopulationObject, RawFinding } from './detectors.service.ts';

import { SCAN_DETECTORS } from '../../contracts/recognition/detector.contract.ts';

export { SCAN_DETECTORS };
export type ScanDetector = (typeof SCAN_DETECTORS)[number];
export const isScan = (key: string): key is ScanDetector => (SCAN_DETECTORS as readonly string[]).includes(key);

/** The roles a scan detector reads, by property API name (resolved from the configuration's identities at run time). */
export interface ScanRoles {
  /** late_against_plan, overdue_open: when it was due. */
  planned?: string | undefined;
  /** late_against_plan: when it happened; price_creep: when the price was paid. */
  actual?: string | undefined;
  /** What to group by: the keys the records hold of a party or an item (supplier, part). */
  by: string[];
  /** price_creep: the amount per unit; failure_rate: the outcome; overdue_open: the status. */
  measure?: string | undefined;
  /** failure_rate: the outcome's values meaning failure; overdue_open: the status's values meaning open. */
  values?: string[] | undefined;
  /** An amount the records hold, for what is at stake (a line's value). */
  value?: string | undefined;
  /** price_creep: how many were bought at each price, for what the rise cost. */
  quantity?: string | undefined;
  /** single_source: the item; the party is by[0]. */
  item?: string | undefined;
  /** The property naming the currency of the amounts at stake (D401), where they are money in one beside them. */
  currency?: string | undefined;
  /** problem_reach: the severity, and its values meaning critical. */
  severity?: string | undefined;
  severe?: string[] | undefined;
}

const DAY = 86_400_000;
const days = (v: unknown): number | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? Math.floor(Date.parse(v.slice(0, 10)) / DAY) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const round = (n: number, places = 2): number => Math.round(n * 10 ** places) / 10 ** places;
const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const keyOf = (o: PopulationObject, property: string): string | undefined => {
  const v = o.values[property];
  return v === null || v === undefined || v === '' ? undefined : JSON.stringify(v);
};
/** The groups a property makes of the objects holding a value of it. */
function groups(objects: readonly PopulationObject[], property: string): PopulationObject[][] {
  const by = new Map<string, PopulationObject[]>();
  for (const o of objects) {
    const k = keyOf(o, property);
    if (k !== undefined) by.set(k, [...(by.get(k) ?? []), o]);
  }
  return [...by.values()];
}
const sumOf = (objects: readonly PopulationObject[], property: string | undefined): number | undefined =>
  property === undefined ? undefined : round(objects.reduce((a, o) => a + (num(o.values[property]) ?? 0), 0));

export interface ScanThresholds {
  /** late_against_plan: days late on average, lately, at least. */
  lateDays: number;
  /** price_creep: a rise in per cent, at least. */
  risePercent: number;
  /** failure_rate: times everyone's share, at least. */
  failureTimes: number;
  /** late_against_plan: how far a subject's recent lateness stands above everyone's, in standard errors, at least; */
  standsOut: number;
  /** or this far, where it carries at least this share of everyone's recent lateness. */
  standsOutCarrying: number;
  carriesShare: number;
}
export const SCAN_THRESHOLDS: ScanThresholds = { lateDays: 5, risePercent: 5, failureTimes: 2, standsOut: 3.5, standsOutCarrying: 2, carriesShare: 0.2 };
/** "Lately": the last quarter of the span the records cover, and at least 60 days. */
const RECENT_SHARE = 0.25;

/** One scan detector over its population (pure): the findings, most at stake first. */
export function runScan(detector: ScanDetector, objects: readonly PopulationObject[], roles: ScanRoles, today: string, t: ScanThresholds = SCAN_THRESHOLDS): RawFinding[] {
  const out: RawFinding[] = [];
  const properties = [roles.planned, roles.actual, roles.measure, roles.value, roles.quantity, roles.item, ...roles.by].filter((p): p is string => p !== undefined);
  switch (detector) {
    case 'late_against_plan': {
      const dated = objects.flatMap((o) => {
        const due = days(o.values[roles.planned!]);
        const at = days(o.values[roles.actual!]);
        return due === undefined || at === undefined ? [] : [{ o, at, late: at - due }];
      });
      if (dated.length === 0) return out;
      const first = Math.min(...dated.map((d) => d.at));
      const last = Math.max(...dated.map((d) => d.at));
      const since = last - Math.max(60, Math.round((last - first) * RECENT_SHARE));
      const recentAll = dated.filter((d) => d.at > since).map((d) => Math.max(0, d.late));
      const all = mean(recentAll);
      // How much lateness varies among everyone's recent records: a subject is raised only where its own stands out beyond
      // chance for the records it rests on (a few late work orders on one asset, when a contractor is late everywhere, do not).
      const spread = Math.sqrt(mean(recentAll.map((x) => (x - all) ** 2)));
      const lateness = recentAll.reduce((a, b) => a + b, 0);
      for (const by of roles.by) {
        for (const group of groups(dated.map((d) => d.o), by)) {
          const mine = dated.filter((d) => group.includes(d.o));
          const recent = mine.filter((d) => d.at > since);
          const before = mine.filter((d) => d.at <= since);
          if (recent.length < 3) continue;
          const lately = mean(recent.map((d) => Math.max(0, d.late)));
          const earlier = before.length === 0 ? null : mean(before.map((d) => Math.max(0, d.late)));
          if (lately < t.lateDays || (earlier !== null && lately <= earlier) || lately < all * 1.5) continue;
          // Or, standing out less on few records, it carries a large share of everyone's recent lateness: one supplier's four
          // late deliveries among thirty-nine are a third of it; one asset's few, under a contractor late everywhere, are not.
          if (spread > 0) {
            const t2 = (lately - all) / (spread / Math.sqrt(recent.length));
            const share = lateness === 0 ? 0 : recent.reduce((a, d) => a + Math.max(0, d.late), 0) / lateness;
            if (t2 < t.standsOut && !(t2 >= t.standsOutCarrying && share >= t.carriesShare)) continue;
          }
          const late = recent.filter((d) => d.late > 0).map((d) => d.o);
          const atStake = sumOf(late, roles.value);
          out.push({
            objectIds: late.map((o) => o.id), properties, statistic: 'days_late_lately', value: round(lately), threshold: t.lateDays, thresholdProperty: null,
            sampleSize: recent.length, score: round((atStake ?? lately * recent.length)),
            extra: { scan: { pattern: detector, groupBy: by, example: group[0]!.id, figures: { lately: round(lately), earlier: earlier === null ? null : round(earlier), everyone: round(all), records: recent.length, late: late.length, atStake } } },
          });
        }
      }
      break;
    }
    case 'price_creep': {
      const priced = objects.flatMap((o) => {
        const at = days(o.values[roles.actual!]);
        const price = num(o.values[roles.measure!]);
        return at === undefined || price === undefined ? [] : [{ o, at, price, quantity: roles.quantity === undefined ? 1 : num(o.values[roles.quantity]) ?? 1 }];
      });
      for (const by of roles.by) {
        for (const group of groups(priced.map((d) => d.o), by)) {
          const mine = priced.filter((d) => group.includes(d.o)).sort((a, b) => a.at - b.at);
          if (mine.length < 4) continue;
          const quarter = Math.max(1, Math.floor(mine.length / 4));
          const was = mean(mine.slice(0, quarter).map((d) => d.price));
          const now = mean(mine.slice(-quarter).map((d) => d.price));
          if (was <= 0) continue;
          const rise = ((now - was) / was) * 100;
          if (rise < t.risePercent) continue;
          // What the rise cost: everything bought above the first price, at its quantity.
          const cost = round(mine.slice(quarter).reduce((a, d) => a + Math.max(0, d.price - was) * d.quantity, 0));
          out.push({
            objectIds: mine.slice(-quarter).map((d) => d.o.id), properties, statistic: 'price_rise_percent', value: round(rise), threshold: t.risePercent, thresholdProperty: null,
            sampleSize: mine.length, score: cost,
            extra: { scan: { pattern: detector, groupBy: by, example: group[0]!.id, figures: { was: round(was), now: round(now), records: mine.length, atStake: cost } } },
          });
        }
      }
      break;
    }
    case 'failure_rate': {
      const failing = new Set(roles.values ?? []);
      const judged = objects.filter((o) => typeof o.values[roles.measure!] === 'string');
      const overall = judged.length === 0 ? 0 : judged.filter((o) => failing.has(o.values[roles.measure!] as string)).length / judged.length;
      for (const by of roles.by) {
        for (const group of groups(judged, by)) {
          const failed = group.filter((o) => failing.has(o.values[roles.measure!] as string));
          if (failed.length < 2) continue;
          const share = failed.length / group.length;
          if (share < overall * t.failureTimes) continue;
          const atStake = sumOf(failed, roles.value);
          out.push({
            objectIds: failed.map((o) => o.id), properties, statistic: 'failure_share_percent', value: round(share * 100), threshold: round(overall * t.failureTimes * 100), thresholdProperty: null,
            sampleSize: group.length, score: atStake ?? failed.length,
            extra: { scan: { pattern: detector, groupBy: by, example: group[0]!.id, figures: { failed: failed.length, records: group.length, everyone: round(overall * 100), atStake } } },
          });
        }
      }
      break;
    }
    case 'overdue_open': {
      const open = new Set(roles.values ?? []);
      const now = days(today)!;
      const overdue = objects.filter((o) => open.has(String(o.values[roles.measure!])) && (days(o.values[roles.planned!]) ?? Infinity) < now);
      for (const by of roles.by) {
        const subjects = groups(overdue, by);
        // A key that spreads the overdue records thinly (one each over many assets) is not what they have in common: it
        // is used only where they gather, at least two to a subject on average, and a subject is raised with two or more.
        if (subjects.length === 0 || overdue.length / subjects.length < 2) continue;
        for (const group of subjects) {
          if (group.length < 2) continue;
          const most = Math.max(...group.map((o) => now - days(o.values[roles.planned!])!));
          const atStake = sumOf(group, roles.value);
          out.push({
            objectIds: group.map((o) => o.id), properties, statistic: 'overdue_records', value: group.length, threshold: 1, thresholdProperty: null,
            sampleSize: group.length, score: atStake ?? group.length,
            extra: { scan: { pattern: detector, groupBy: by, example: group[0]!.id, figures: { overdue: group.length, mostDaysOverdue: most, atStake } } },
          });
        }
      }
      break;
    }
    case 'single_source': {
      const party = roles.by[0]!;
      for (const group of groups(objects, roles.item!)) {
        const parties = new Set(group.map((o) => keyOf(o, party)).filter((k) => k !== undefined));
        if (parties.size !== 1) continue;
        const atStake = sumOf(group, roles.value);
        out.push({
          objectIds: group.map((o) => o.id), properties, statistic: 'sources', value: 1, threshold: 1, thresholdProperty: null,
          sampleSize: group.length, score: atStake ?? group.length,
          extra: { scan: { pattern: detector, groupBy: roles.item!, party, example: group[0]!.id, figures: { records: group.length, atStake } } },
        });
      }
      break;
    }
  }
  // The currency of what is at stake, where every record a finding rests on names the same one: a unit, like days.
  if (roles.currency !== undefined) {
    const byId = new Map(objects.map((o) => [o.id, o]));
    for (const f of out) {
      const codes = new Set(f.objectIds.map((id) => byId.get(id)?.values[roles.currency!]).filter((v): v is string => typeof v === 'string' && /^[A-Za-z]{3}$/.test(v.trim()))
        .map((v) => v.trim().toUpperCase()));
      const scan = (f.extra as { scan?: Record<string, unknown> } | undefined)?.scan;
      if (codes.size === 1 && scan !== undefined) scan['currency'] = [...codes][0];
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
