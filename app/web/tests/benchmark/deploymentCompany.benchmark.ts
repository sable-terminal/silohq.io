// The deployment test's group (C.H.A.O.S stage 11, ENG-647; CH-107 and CH-108): Corvanne Group, fictional, with 100
// different systems, generated the same every run from its seed. Eight hold the masters (parts, suppliers, customers,
// sites, people, assets, cost centres, projects); the other 92 each keep one kind of record that refers to one to three
// of them, written as each system's builders chose: named for what it refers to, in a legacy abbreviation, or named for
// the role it plays. One referring field in ten names records that do not exist in 1% of its rows, each a different
// missing code. Six hold codes from another family that coincide with a master's (a stores bay written like a site),
// which a person would never join.
//
// Stage 14 (ENG-651): a scale multiplies every system's records (six gives 1,006,440), the group's shape unchanged.
//
// Every name and code is made up, and none is a benchmark company's.

import type { Table } from './renderings.benchmark.ts';

type Row = Table['rows'][number];
/** [system, table, field], in lower case, as the map names an end. */
export type Place = [string, string, string];

export interface DeploymentSystem { key: string; name: string; tables: Table[] }

export interface Deployment {
  company: string;
  systems: DeploymentSystem[];
  /** Every join a person would draw: a field to the key it refers to, how it is named, and how many of its values name no record. */
  joins: { from: Place; to: Place; named: 'for what it refers to' | 'in a legacy abbreviation' | 'for a role'; dangling: number }[];
  /** Fields a person would never join, though every value is one of a master's codes. */
  traps: { trap: string; from: Place; to: Place }[];
  /** The kind of key each referring or key field holds ('place' → family), so two fields holding one key are told from a wrong link. */
  familyOf: Map<string, string>;
  /**
   * ENG-793: where the task benchmark plants its faults (the stage 11 group's when absent): the system taken offline,
   * the master whose keys are rewritten, the system failing part way through a read, two hops through a system and its
   * field to the next, the master whose references drift, and the trap a person wrongly confirms.
   */
  faults?: { offline: string; rekey: string; partial: string; twoHop: { system: string; field: string }; drift: string; wronglyConfirm: string } | undefined;
}

/** The stage 11 group's fault settings. */
export const GROUP_FAULTS: NonNullable<Deployment['faults']> = {
  offline: 'estates', rekey: 'plm', partial: 'hr', twoHop: { system: 'eam', field: 'site_code' }, drift: 'crm', wronglyConfirm: 'bay',
};

/** mulberry32: the same group every run. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');
export const placeKey = (p: Place): string => p.map((x) => x.toLowerCase()).join('.');

interface Family {
  system: string; systemName: string; table: string; key: string; title: string; n: number; code: (i: number) => string;
  legacy: string[]; roles: string[];
}

const FAMILIES: Record<string, Family> = {
  part: { system: 'plm', systemName: 'Product lifecycle', table: 'parts', key: 'part_no', title: 'description', n: 1500, code: (i) => `PT-${pad(i, 5)}`, legacy: ['PRTNO', 'PART_NUM', 'ITEM_CD'], roles: ['component', 'item', 'spare'] },
  supplier: { system: 'procurement', systemName: 'Procurement', table: 'suppliers', key: 'supplier_code', title: 'supplier_name', n: 300, code: (i) => `SUP${pad(i, 4)}`, legacy: ['SUPNO', 'VEND_CD', 'VNDR'], roles: ['vendor', 'carrier', 'made_by'] },
  customer: { system: 'crm', systemName: 'Customer relationship', table: 'customers', key: 'customer_no', title: 'customer_name', n: 800, code: (i) => `C${100_000 + i}`, legacy: ['CUSTNO', 'CUST_ID', 'ACCT'], roles: ['account', 'bill_to', 'ship_to'] },
  site: { system: 'estates', systemName: 'Estates', table: 'sites', key: 'site_code', title: 'site_name', n: 40, code: (i) => `ST${pad(i, 2)}`, legacy: ['SITE_CD', 'LOCN', 'PLNT'], roles: ['location', 'delivered_to', 'based_at'] },
  employee: { system: 'hr', systemName: 'People', table: 'employees', key: 'employee_id', title: 'full_name', n: 2500, code: (i) => `E${pad(i, 6)}`, legacy: ['EMPNO', 'EMP_ID', 'STAFF_NO'], roles: ['raised_by', 'approved_by', 'owner'] },
  asset: { system: 'eam', systemName: 'Asset management', table: 'assets', key: 'asset_tag', title: 'asset_name', n: 1200, code: (i) => `AT-${pad(i, 6)}`, legacy: ['ASSET_NO', 'EQUIP_ID', 'TAG'], roles: ['equipment', 'machine', 'vehicle'] },
  costCentre: { system: 'ledger', systemName: 'General ledger', table: 'cost_centres', key: 'cost_centre', title: 'cost_centre_name', n: 120, code: (i) => `CC${1_000 + i}`, legacy: ['CC_CD', 'COSTC', 'CCTR'], roles: ['charged_to', 'recharge_to', 'booked_to'] },
  project: { system: 'projects', systemName: 'Project portfolio', table: 'projects', key: 'project_code', title: 'project_name', n: 250, code: (i) => `PRJ-${pad(i, 4)}`, legacy: ['PROJ_NO', 'PRJ_CD', 'JOB_NO'], roles: ['job', 'programme', 'work_package'] },
};

/** The 92 systems that refer to the masters, each a different kind of record keeping. */
const KINDS = [
  'Fleet telematics', 'Calibration register', 'Canteen orders', 'Training records', 'Purchase requests', 'Warranty claims', 'Field service', 'Goods receiving', 'Quality inspections', 'Returns desk',
  'Spares stores', 'Tool crib', 'Permit to work', 'Incident log', 'Energy metering', 'Waste tracking', 'Visitor management', 'Expense claims', 'Timesheets', 'Shift rota',
  'Contract register', 'Supplier audits', 'Customer surveys', 'Sales quotes', 'Order desk', 'Invoice matching', 'Credit control', 'Rebates', 'Price lists', 'Engineering changes',
  'Drawing register', 'Test bench', 'Production orders', 'Scrap reporting', 'Downtime log', 'Maintenance requests', 'Lubrication rounds', 'Vibration readings', 'Kitting', 'Packing station',
  'Despatch', 'Carrier bookings', 'Customs entries', 'Import duties', 'Stock counts', 'Cycle counts', 'Consignment stock', 'Vendor managed stock', 'Project timesheets', 'Project risks',
  'Capital requests', 'Budget planner', 'Forecasting', 'Commission', 'Service contracts', 'Installed base', 'Loan equipment', 'Demo kit', 'Trade shows', 'Marketing leads',
  'Helpdesk', 'IT assets', 'Software licences', 'Phone billing', 'Mobile devices', 'Access control', 'Key register', 'Lockers', 'Parking permits', 'Health checks',
  'First aid log', 'Fire drills', 'Environmental permits', 'Water sampling', 'Noise surveys', 'Insurance claims', 'Legal holds', 'Board papers', 'Internal audit', 'Policy attestations',
  'Recruitment', 'Onboarding', 'Leavers', 'Payroll exceptions', 'Pensions', 'Benefits', 'Learning paths', 'Mentoring', 'Suggestions scheme', 'Recognition awards',
  'Sustainability reporting', 'Carbon ledger',
] as const;

/** The planted traps: in this system, a field of codes that coincide with a master's, which a person would never join. */
const TRAPS: Record<string, { field: string; family: string; count: number; trap: string }> = {
  'Spares stores': { field: 'bay', family: 'site', count: 25, trap: 'stores bays written like site codes' },
  'Visitor management': { field: 'badge_no', family: 'employee', count: 400, trap: 'visitor badges numbered like staff' },
  Helpdesk: { field: 'ticket_ref', family: 'customer', count: 600, trap: 'ticket references numbered like customers' },
  'Packing station': { field: 'pallet_tag', family: 'asset', count: 900, trap: 'pallet tags written like asset tags' },
  'Drawing register': { field: 'sheet_ref', family: 'part', count: 1_200, trap: 'drawing sheets numbered like parts' },
  'Carrier bookings': { field: 'lane', family: 'costCentre', count: 60, trap: 'freight lanes numbered like cost centres' },
};

export const COMPANY = 'Corvanne Group';
export const SEED = 20_261_218;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * The group: its 100 systems (the first `count`, for a smaller run), the joins a person would draw, and its traps.
 * `scale` (stage 14, ENG-651) multiplies every system's records, masters and traps alike, the same draws in the same
 * order, so scale 1 is the group as it always was.
 */
export function deploymentCompany(count = 100, scale = 1): Deployment {
  if (!Number.isInteger(scale) || scale < 1) throw new Error(`scale must be a whole number of at least 1, not ${scale}`);
  const r = random(SEED);
  // The records a scale above 1 adds draw from a stream of their own, so the group's shape (its systems, joins and
  // traps) and its first records' draws are the same at every scale.
  const more = random(SEED + 1);
  const pick = <T>(xs: readonly T[], from = r) => xs[Math.floor(from() * xs.length)]!;
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  // A referring field's value: one of the master's codes, the busiest most often.
  const refer = (f: Family, from = r) => f.code(1 + Math.floor(Math.pow(from(), 1.6) * f.n * scale));
  const streamOf = (i: number, base: number) => (i < base ? r : more);

  const systems: DeploymentSystem[] = [];
  const joins: Deployment['joins'] = [];
  const traps: Deployment['traps'] = [];
  const familyOf = new Map<string, string>();
  const masterPlace = (f: Family): Place => [f.system, f.table, f.key];

  // The masters.
  for (const [family, f] of Object.entries(FAMILIES)) {
    const rows: Row[] = Array.from({ length: f.n * scale }, (_, i) => ({ [f.key]: f.code(i + 1), [f.title]: `${f.systemName} record ${i + 1}` }));
    const columns: Table['columns'] = [[f.key, 'string'], [f.title, 'string']];
    familyOf.set(placeKey(masterPlace(f)), family);
    if (family === 'asset') {
      // Each asset stands at a site.
      rows.forEach((row, i) => { row['site_code'] = refer(FAMILIES.site!, streamOf(i, f.n)); });
      columns.push(['site_code', 'string']);
      joins.push({ from: [f.system, f.table, 'site_code'], to: masterPlace(FAMILIES.site!), named: 'for what it refers to', dangling: 0 });
      familyOf.set(placeKey([f.system, f.table, 'site_code']), 'site');
    }
    if (family === 'project') {
      // Each project has a sponsor, one of the people.
      rows.forEach((row, i) => { row['sponsor'] = refer(FAMILIES.employee!, streamOf(i, f.n)); });
      columns.push(['sponsor', 'string']);
      joins.push({ from: [f.system, f.table, 'sponsor'], to: masterPlace(FAMILIES.employee!), named: 'for a role', dangling: 0 });
      familyOf.set(placeKey([f.system, f.table, 'sponsor']), 'employee');
    }
    systems.push({ key: f.system, name: `${COMPANY} ${f.systemName}`, tables: [{ system: f.system, table: f.table, key: f.key, columns, rows }] });
  }

  // The systems that refer to them.
  KINDS.forEach((kind, k) => {
    const key = slug(kind);
    const table = snake(kind);
    const legacy = r() < 0.4;
    const idColumn = legacy ? `${table.slice(0, 6).toUpperCase()}_NO` : `${table}_id`;
    const prefix = `R${pad(k + 1, 2)}`;
    const base = between(300, 3_000);
    const n = base * scale;
    const families = Object.keys(FAMILIES);
    for (let i = families.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [families[i], families[j]] = [families[j]!, families[i]!];
    }
    families.length = between(1, 3);
    const fields = families.map((family) => {
      const f = FAMILIES[family]!;
      const style = r();
      const named: Deployment['joins'][number]['named'] = style < 0.45 ? 'for what it refers to' : style < 0.75 ? 'in a legacy abbreviation' : 'for a role';
      const column = named === 'for what it refers to' ? f.key : named === 'in a legacy abbreviation' ? pick(f.legacy) : pick(f.roles);
      // One referring field in ten names records that do not exist in 1% of its rows, each a different missing code.
      const dangling = r() < 0.1 ? Math.max(1, Math.round(n * 0.01)) : 0;
      // Of them, those among the first records (as at scale 1); the rest among the records a scale adds.
      const first = dangling === 0 ? 0 : Math.max(1, Math.round(base * 0.01));
      return { family, f, column, named, dangling, first };
    });
    const trap = TRAPS[kind];
    const rows: Row[] = Array.from({ length: n }, (_, i) => {
      const row: Row = { [idColumn]: `${prefix}${pad(i + 1, 6)}` };
      const from = streamOf(i, base);
      for (const x of fields) {
        // A missing code: each one different, beyond the master's last.
        const missing = i < base ? (i < x.first ? i : -1) : (i - base < x.dangling - x.first ? x.first + i - base : -1);
        row[x.column] = missing >= 0 ? x.f.code(x.f.n * scale + 1 + missing) : refer(x.f, from);
      }
      if (trap !== undefined) row[trap.field] = FAMILIES[trap.family]!.code(1 + (i % (trap.count * scale)));
      row[legacy ? 'RAISED_DT' : 'raised_on'] = `2026-${pad(1 + (i % 12), 2)}-${pad(1 + (i % 28), 2)}`;
      row[legacy ? 'AMT' : 'amount'] = Math.round(from() * 100_000) / 100;
      row[legacy ? 'STAT' : 'status'] = legacy ? pick(['O', 'C', 'H'], from) : pick(['open', 'closed', 'held'], from);
      return row;
    });
    const columns: Table['columns'] = [
      [idColumn, 'string'],
      ...fields.map((x): [string, 'string'] => [x.column, 'string']),
      ...(trap === undefined ? [] : [[trap.field, 'string'] as [string, 'string']]),
      [legacy ? 'RAISED_DT' : 'raised_on', 'date'], [legacy ? 'AMT' : 'amount', 'number'], [legacy ? 'STAT' : 'status', 'string'],
    ];
    for (const x of fields) {
      joins.push({ from: [key, table, x.column.toLowerCase()], to: masterPlace(x.f), named: x.named, dangling: x.dangling });
      familyOf.set(placeKey([key, table, x.column]), x.family);
    }
    if (trap !== undefined) {
      traps.push({ trap: trap.trap, from: [key, table, trap.field], to: masterPlace(FAMILIES[trap.family]!) });
      familyOf.set(placeKey([key, table, trap.field]), `trap:${trap.field}`);
    }
    systems.push({ key, name: `${COMPANY} ${kind}`, tables: [{ system: key, table, key: idColumn, columns, rows }] });
  });

  if (systems.length !== 100) throw new Error(`the group has ${systems.length} systems, not 100`);
  const kept = systems.slice(0, count);
  const keptKeys = new Set(kept.map((s) => s.key));
  return {
    company: COMPANY,
    systems: kept,
    joins: joins.filter((j) => keptKeys.has(j.from[0]) && keptKeys.has(j.to[0])),
    traps: traps.filter((t) => keptKeys.has(t.from[0]) && keptKeys.has(t.to[0])),
    familyOf,
  };
}
