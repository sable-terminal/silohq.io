// Synthetic training companies for the candidate scorer's base (C.H.A.O.S stage 7, ENG-643; v1.2 item 5). The benchmark
// companies hold almost no wrong candidates (Harrowgate and Brackenridge are joined as a person would draw them), so a
// scorer fitted on them alone learns that every candidate is true. These companies are generated, the same every run
// from their seed, each a handful of systems with true links (named for what they refer to, named for a role, legacy
// abbreviations) and planted wrong ones of the kinds that fool discovery: codes from another family that coincide,
// a sample that misleads, numbers named for something else. Every name and code is made up, and none is a benchmark
// company's: Tarnwick, the trap company, stays held out.

import type { Rendering, Table } from './renderings.benchmark.ts';

type Row = Table['rows'][number];

/** A small seeded generator (mulberry32): the same companies every run. */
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

/** One generated company: its tables and the joins a person would draw (the labels). */
export function trainingCompany(seed: number): Rendering {
  const r = random(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const legacy = r() < 0.5;
  const name = (clean: string, old: string) => (legacy ? old : clean);
  const sys = ['ops', 'fin', 'svc'] as const;
  // Masters: products, vendors, bins (where stock sits), each a code family of its own.
  const productPrefix = pick(['PR-', 'MT-', 'CMP-']);
  const products = Array.from({ length: between(80, 400) }, (_, i): Row => ({ [name('product_code', 'PRD_CD')]: `${productPrefix}${pad(i + 1, 4)}`, [name('title', 'PRD_TXT')]: `Product ${i + 1}` }));
  const vendors = Array.from({ length: between(15, 60) }, (_, i): Row => ({ [name('vendor_code', 'VND_NO')]: `VN${pad(i + 1, 3)}`, [name('vendor_name', 'VND_NM')]: `Vendor ${i + 1}` }));
  const binPrefix = pick(['BN-', 'LC-', 'Z']);
  const bins = Array.from({ length: between(25, 60) }, (_, i): Row => ({ [name('bin_code', 'BIN_CD')]: `${binPrefix}${pad(i + 1, 2)}`, [name('area', 'AREA')]: `Area ${i % 4}` }));
  const pc = name('product_code', 'PRD_CD');
  const vc = name('vendor_code', 'VND_NO');
  const bc = name('bin_code', 'BIN_CD');
  // Holders.
  const sample = r() < 0.5;
  // Where the misleading sample is planted, there are records past the first 5,000 discovery reads.
  const n = sample ? between(6_000, 8_000) : between(2_000, 7_000);
  const rigs = between(10, bins.length - 2);
  const movements = Array.from({ length: n }, (_, i): Row => ({
    [name('movement_id', 'MOV_ID')]: `MV${pad(i + 1, 6)}`,
    [name('product_code', 'PRD_CD')]: products[(i * 7) % products.length]![pc]!,
    // True, named for a role: where the stock was put away.
    [name('put_away_to', 'DEST')]: bins[(i * 3) % bins.length]![bc]!,
    // Wrong: a test rig's code, written in the bins' family by coincidence.
    [name('test_rig', 'RIG')]: `${binPrefix}${pad((i % rigs) + 1, 2)}`,
    // Wrong where planted: a reference that is a product code only in the first rows discovery reads.
    [name('spec_ref', 'SPEC')]: sample && i < 5_000 ? products[(i * 11) % products.length]![pc]! : `SP${pad(i, 6)}`,
  }));
  const contracts = Array.from({ length: between(200, 900) }, (_, i): Row => ({
    [name('contract_no', 'CTR_NO')]: `CT${pad(i + 1, 5)}`,
    // True, named for what it refers to.
    [name('vendor_code', 'VND_NO')]: vendors[i % vendors.length]![vc]!,
    // True, named for a role: the vendor that certified the work.
    [name('certified_by', 'CERT')]: vendors[(i * 5) % vendors.length]![vc]!,
    // Wrong: a reviewer's initials-and-number code in the vendors' family by coincidence, where planted.
    [name('reviewer', 'REV')]: r() < 0.5 ? `VN${pad((i % 9) + 1, 3)}` : `RV${pad((i % 9) + 1, 3)}`,
  }));
  const tables: Table[] = [
    { system: sys[0], table: name('products', 'PRD'), key: pc, columns: [[pc, 'string'], [name('title', 'PRD_TXT'), 'string']], rows: products },
    { system: sys[1], table: name('vendors', 'VND'), key: vc, columns: [[vc, 'string'], [name('vendor_name', 'VND_NM'), 'string']], rows: vendors },
    { system: sys[0], table: name('bins', 'BIN'), key: bc, columns: [[bc, 'string'], [name('area', 'AREA'), 'string']], rows: bins },
    {
      system: sys[2], table: name('movements', 'MOV'), key: name('movement_id', 'MOV_ID'),
      columns: Object.keys(movements[0]!).map((c) => [c, 'string'] as [string, 'string']), rows: movements,
    },
    {
      system: sys[1], table: name('contracts', 'CTR'), key: name('contract_no', 'CTR_NO'),
      columns: Object.keys(contracts[0]!).map((c) => [c, 'string'] as [string, 'string']), rows: contracts,
    },
  ];
  const t = (i: number) => tables[i]!;
  const joins: Rendering['understanding']['joins'] = [
    { from: [sys[2], t(3).table, name('product_code', 'PRD_CD')], to: [sys[0], t(0).table, pc], across: true },
    { from: [sys[2], t(3).table, name('put_away_to', 'DEST')], to: [sys[0], t(2).table, bc], across: true },
    { from: [sys[1], t(4).table, name('vendor_code', 'VND_NO')], to: [sys[1], t(1).table, vc], across: false },
    { from: [sys[1], t(4).table, name('certified_by', 'CERT')], to: [sys[1], t(1).table, vc], across: false },
  ];
  return { name: 'clean', tables, shows: () => [], understanding: { joins, titles: {}, dates: [], money: [], flags: [] } } as unknown as Rendering;
}

/** The training companies: seeds 1 to n. */
export const trainingCompanies = (n: number): Rendering[] => Array.from({ length: n }, (_, i) => trainingCompany(1_000 + i));
