// The second company's questions (D417), in the words a person at Brackenridge Water would use: an operations manager,
// a buyer, someone in customer service. Each right answer is computed from the company (brackenridgeCompany.benchmark.ts),
// never written by hand; the same questions for both renderings. A question that names a time is anchored to dates in
// the data ("raised before November"), never to today, so the answer does not move with the day it is asked.

import { BAD_METER_LOT, HIGH_BILL, type Water } from './brackenridgeCompany.benchmark.ts';
import type { Expectation, Question } from './questions.benchmark.ts';
import type { Ref } from './renderings.benchmark.ts';

const round2 = (n: number): number => Math.round(n * 100) / 100;
const sum = (xs: number[]): number => round2(xs.reduce((a, b) => a + b, 0));
const by = <T>(xs: T[], key: (x: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
};
const largest = (m: Map<string, number>): string => [...m.entries()].sort((a, b) => b[1] - a[1])[0]![0];
const supplier = (id: string): Ref => ({ kind: 'supplier', id });
const in2026 = (d: string | null): boolean => d !== null && d.startsWith('2026');
const days = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const months = (from: string, to: string) => {
  const out: string[] = [];
  for (let m = Number(from.slice(5, 7)); m <= Number(to.slice(5, 7)); m++) out.push(`2026-${String(m).padStart(2, '0')}`);
  return out;
};
const badMeters = (c: Water) => c.meters.filter((m) => m.lot === BAD_METER_LOT);
const accountOfPremise = (c: Water) => new Map(c.premises.map((p) => [p.id, p.account]));

export const BRACKENRIDGE_QUESTIONS: Question<Water>[] = [
  {
    id: 'B01', kind: 'lookup', across: false, ask: 'Show me the complaints about high bills.',
    expect: (c) => {
      const rs = c.complaints.filter((x) => x.category === HIGH_BILL);
      return { items: rs.map((x) => ({ kind: 'x-complaint', id: x.number })), count: rs.length };
    },
  },
  {
    id: 'B02', kind: 'lookup', across: false, ask: `Did batch ${BAD_METER_LOT} pass goods-in inspection?`,
    expect: (c) => ({ items: [{ kind: 'result', id: c.inspections.find((i) => i.lot === BAD_METER_LOT)!.result }] }),
  },
  {
    id: 'B03', kind: 'lookup', across: false, ask: 'Which purchase orders are still open?',
    expect: (c) => {
      const open = c.purchaseOrders.filter((p) => p.open);
      return { items: open.map((p) => ({ kind: 'po', id: p.po })), count: open.length };
    },
  },
  {
    id: 'B04', kind: 'lookup', across: false, ask: 'Which work orders raised before November are still open?',
    expect: (c) => ({ count: c.workOrders.filter((w) => w.completedOn === null && w.raisedOn < '2026-11-01').length }),
  },
  {
    id: 'B05', kind: 'lookup', across: false, ask: 'Who supplies the PRV-150 pressure reducing valve?',
    expect: (c) => ({ items: [supplier(c.items.find((i) => i.name.startsWith('PRV-150'))!.supplier)] }),
  },
  {
    id: 'B06', kind: 'aggregate', across: false, ask: 'How many assets are at Hollin Moor Treatment Works?',
    expect: (c) => ({ numbers: [c.assets.filter((a) => a.site === 'HMT').length] }),
  },
  {
    id: 'B07', kind: 'aggregate', across: false, ask: 'How much did we spend with each supplier in 2026?',
    // Spend as what was received, or as what was ordered: either reading passes.
    expect: (c) => [
      (() => {
        const m = new Map([...by(c.receipts.filter((x) => in2026(x.receivedOn)), (x) => x.supplier)].map(([s, xs]) => [s, sum(xs.map((x) => x.value))]));
        return { numbers: [...m.values()], top: supplier(largest(m)) };
      })(),
      (() => {
        const m = new Map([...by(c.purchaseOrders.filter((p) => in2026(p.orderedOn)), (p) => p.supplier)].map(([s, ps]) => [s, sum(ps.map((p) => p.orderValue))]));
        return { numbers: [...m.values()], top: supplier(largest(m)) };
      })(),
    ],
  },
  {
    id: 'B08', kind: 'aggregate', across: false, ask: 'How many jobs did each contractor complete in 2026?',
    expect: (c) => {
      const m = new Map([...by(c.jobs.filter((j) => in2026(j.completedOn)), (j) => j.contractor)].map(([s, js]) => [s, js.length]));
      return { numbers: [...m.values()], top: supplier(largest(m)) };
    },
  },
  {
    id: 'B09', kind: 'depth', across: false, ask: 'On average, how many days after the target date did each contractor complete its jobs?',
    expect: (c) => {
      const m = new Map([...by(c.jobs.filter((j) => j.completedOn !== null), (j) => j.contractor)]
        .map(([s, js]) => [s, js.reduce((n, j) => n + days(j.targetOn, j.completedOn!), 0) / js.length]));
      return { top: supplier(largest(m)) };
    },
  },
  {
    id: 'B10', kind: 'aggregate', across: false, ask: 'Whose goods fail goods-in inspection most often?',
    expect: (c) => {
      const fails = new Map([...by(c.inspections, (i) => i.supplier)].map(([s, is]) => [s, is.filter((i) => i.result === 'fail').length]));
      const share = new Map([...by(c.inspections, (i) => i.supplier)].map(([s, is]) => [s, is.filter((i) => i.result === 'fail').length / is.length]));
      return [{ top: supplier(largest(fails)) }, { top: supplier(largest(share)) }];
    },
  },
  {
    id: 'B11', kind: 'aggregate', across: false, ask: 'How many customers do we have of each type?',
    expect: (c) => ({ numbers: [...by(c.customers, (x) => x.kind).values()].map((xs) => xs.length) }),
  },
  {
    id: 'B12', kind: 'aggregate', across: false, ask: 'How much compensation have we paid on complaints this year?',
    expect: (c) => ({ numbers: [sum(c.complaints.filter((x) => in2026(x.raisedOn)).map((x) => x.compensation))] }),
  },
  {
    id: 'B13', kind: 'trend', across: false, ask: 'How has the price we pay for ferric sulphate changed month by month this year?',
    expect: (c) => {
      const prices = c.receipts.filter((x) => x.item === 'IT-401').sort((a, b) => a.receivedOn.localeCompare(b.receivedOn)).map((x) => x.unitPrice);
      const ordered = c.purchaseOrders.filter((p) => p.item === 'IT-401').sort((a, b) => a.orderedOn.localeCompare(b.orderedOn)).map((p) => p.unitPrice);
      return [{ numbers: [prices[0]!, prices.at(-1)!] }, { numbers: [ordered[0]!, ordered.at(-1)!] }];
    },
  },
  {
    id: 'B14', kind: 'trend', across: false, ask: 'How many high bill complaints did we get each month this year?',
    expect: (c) => {
      const m = by(c.complaints.filter((x) => x.category === HIGH_BILL && in2026(x.raisedOn)), (x) => x.raisedOn.slice(0, 7));
      return { numbers: months('2026-08', '2026-11').map((k) => m.get(k)?.length ?? 0).filter((n) => n > 0) };
    },
  },
  {
    id: 'B15', kind: 'trend', across: false, ask: 'How many jobs did Ryedale Civils complete each month this year?',
    expect: (c) => {
      const m = by(c.jobs.filter((j) => j.contractor === 'SUP-07' && in2026(j.completedOn)), (j) => j.completedOn!.slice(0, 7));
      return { numbers: months('2026-07', '2026-11').map((k) => m.get(k)?.length ?? 0) };
    },
  },
  {
    id: 'B16', kind: 'trace', across: false, ask: `Which customers have a meter from batch ${BAD_METER_LOT}?`,
    expect: (c) => {
      const account = accountOfPremise(c);
      return { count: new Set(badMeters(c).map((m) => account.get(m.premise)!)).size };
    },
  },
  {
    id: 'B17', kind: 'trace', across: false, ask: `How many meters from batch ${BAD_METER_LOT} have been installed?`,
    expect: (c) => ({ numbers: [badMeters(c).length] }),
  },
  {
    id: 'B18', kind: 'trace', across: false, ask: `How many complaints have there been about meters from batch ${BAD_METER_LOT}?`,
    expect: (c) => {
      const serials = new Set(badMeters(c).map((m) => m.serial));
      return { numbers: [c.complaints.filter((x) => serials.has(x.meter)).length] };
    },
  },
  {
    id: 'B19', kind: 'trace', across: true, ask: 'Which sites have assets made by Corrin Valves?',
    expect: (c) => {
      const sites = [...new Set(c.assets.filter((a) => a.manufacturer === 'SUP-03').map((a) => a.site))];
      return { items: sites.map((s) => ({ kind: 'x-site', id: s })) };
    },
  },
  {
    id: 'B20', kind: 'trace', across: true, ask: 'What did we pay Ryedale Civils for jobs on work orders at Hollin Moor Treatment Works?',
    expect: (c) => {
      const atSite = new Set(c.workOrders.filter((w) => w.site === 'HMT').map((w) => w.number));
      return { numbers: [sum(c.jobs.filter((j) => j.contractor === 'SUP-07' && atSite.has(j.workOrder)).map((j) => j.cost))] };
    },
  },
  {
    id: 'B21', kind: 'lookup', across: false, ask: 'Which suppliers have an open defect notice?',
    expect: (c) => {
      const open = [...new Set(c.notices.filter((n) => n.open).map((n) => n.supplier))];
      return { items: open.map(supplier), excludes: c.suppliers.filter((s) => !open.includes(s.code) && c.notices.some((n) => n.supplier === s.code)).map((s) => supplier(s.code)) };
    },
  },
  {
    id: 'B22', kind: 'wording', across: false, ask: 'Show me the Ryedale jobs raised before November that are still open.',
    expect: (c) => {
      const open = c.jobs.filter((j) => j.contractor === 'SUP-07' && j.completedOn === null && j.raisedOn < '2026-11-01');
      return { items: open.map((j) => ({ kind: 'x-job', id: j.number })), count: open.length };
    },
  },
  {
    id: 'B23', kind: 'wording', across: false, ask: 'Which business customers complained in November?',
    expect: (c) => {
      const business = new Set(c.customers.filter((x) => x.kind === 'business').map((x) => x.account));
      const who = [...new Set(c.complaints.filter((x) => x.raisedOn.startsWith('2026-11') && business.has(x.account)).map((x) => x.account))];
      return { items: who.map((id) => ({ kind: 'customer', id })) };
    },
  },
  {
    id: 'B24', kind: 'depth', across: false, ask: 'For each meter model, what share of its meters has had a high bill complaint?',
    expect: (c) => {
      const complained = new Set(c.complaints.filter((x) => x.category === HIGH_BILL).map((x) => x.meter));
      const share = new Map([...by(c.meters, (m) => m.item)].map(([item, ms]) => [item, ms.filter((m) => complained.has(m.serial)).length / ms.length]));
      return { top: { kind: 'part', id: largest(share) } };
    },
  },
  {
    id: 'B25', kind: 'aggregate', across: false, ask: 'What is the total value of open purchase orders for each supplier?',
    expect: (c) => {
      const m = new Map([...by(c.purchaseOrders.filter((p) => p.open), (p) => p.supplier)].map(([s, ps]) => [s, sum(ps.map((p) => p.orderValue))]));
      return { numbers: [...m.values()], top: supplier(largest(m)) } as Expectation;
    },
  },
];
