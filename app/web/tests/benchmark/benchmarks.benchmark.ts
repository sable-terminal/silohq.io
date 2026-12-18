// The benchmark's companies (D407, D417): each a business generated the same every run, put into systems in two
// renderings, with its questions and the problems planted in it. run.benchmark.ts and systems.benchmark.ts take one by
// its key (--company); Harrowgate, a factory, is the first; Brackenridge Water, a utility, the second, so a result is
// not one Silo was tuned to. Tarnwick Engineering (ENG-640) has no questions: it holds traps for links found from the
// values, and is measured with --links-only.

import { brackenridge, BAD_METER_LOT, type Water } from './brackenridgeCompany.benchmark.ts';
import { BRACKENRIDGE_QUESTIONS } from './brackenridgeQuestions.benchmark.ts';
import { renderBrackenridge } from './brackenridgeRenderings.benchmark.ts';
import { renderTarnwick, TARNWICK_REPORT, TARNWICK_TRAPS, type Trap } from './tarnwickCompany.benchmark.ts';
import { harrowgate, type Company } from './company.benchmark.ts';
import { QUESTIONS, type Question } from './questions.benchmark.ts';
import { render, type Ref, type Rendering, type RenderingName, type SystemKey } from './renderings.benchmark.ts';

/** A problem planted in the company, found when the scan raises one of these patterns about one of these records. */
export interface Planted {
  problem: string;
  detectors: string[];
  /** The records it may be about: the table that holds each (its key is what the scan names) and the key as the rendering writes it. */
  about: { system: SystemKey; table: RegExp; code: (rendering: Rendering) => string }[];
}

export interface Benchmark {
  key: string;
  /** The company's name, as its systems are named (Harrowgate ERP). */
  company: string;
  systems: SystemKey[];
  /** The path its systems are served under on the stand-in server ('' for Harrowgate's, as its first runs connected them). */
  prefix: string;
  renderings(): Record<RenderingName, Rendering>;
  /** The questions, each with the company it is judged against. */
  questions(): { question: Question<unknown>; truth: unknown }[];
  planted: Planted[];
  /** Links planted to fool discovery (ENG-640), each reported with where it stands on the map. */
  traps?: Trap[];
  /** Stage 7: a report's SQL the company's own work already holds, given to Silo after connecting (its joins written down). */
  written?: { name: string; statements: string[] };
}

const shown = (ref: Ref) => (r: Rendering) => r.shows(ref).at(-1)!;

const HARROWGATE: Benchmark = {
  key: 'harrowgate', company: 'Harrowgate', systems: ['erp', 'quality', 'production'], prefix: '',
  renderings: () => {
    const c = harrowgate();
    return { clean: render(c, 'clean'), legacy: render(c, 'legacy') };
  },
  questions: () => {
    const c: Company = harrowgate();
    return QUESTIONS.map((question) => ({ question: question as Question<unknown>, truth: c }));
  },
  planted: (() => {
    const openCritical = (): string => harrowgate().ncrs.find((n) => n.open && n.severity === 'critical')!.number;
    const supplier = (id: string) => ({ system: 'erp', table: /^(vendor|suppliers)$/i, code: shown({ kind: 'supplier', id }) });
    const part = (id: string) => ({ system: 'erp', table: /^(matl|components)$/i, code: shown({ kind: 'part', id }) });
    return [
      { problem: 'Bolt lot TB-2610-17 reaching customers', detectors: ['problem_reach'], about: [{ system: 'quality', table: /^(ncr|non_conformances)$/i, code: openCritical }] },
      { problem: 'Hoshida delivering later and later', detectors: ['late_against_plan', 'overdue_open'], about: [supplier('SUP-02'), part('C-1101')] },
      { problem: 'The aluminium housing price creeping up', detectors: ['price_creep'], about: [part('C-1201'), supplier('SUP-03')] },
      { problem: 'Calder failing goods-in', detectors: ['failure_rate'], about: [supplier('SUP-05'), part('C-1302')] },
    ];
  })(),
};

const BRACKENRIDGE: Benchmark = {
  key: 'brackenridge', company: 'Brackenridge Water', systems: ['finance', 'assets', 'customers'], prefix: '/brackenridge',
  renderings: () => {
    const c = brackenridge();
    return { clean: renderBrackenridge(c, 'clean'), legacy: renderBrackenridge(c, 'legacy') };
  },
  questions: () => {
    const c: Water = brackenridge();
    return BRACKENRIDGE_QUESTIONS.map((question) => ({ question: question as Question<unknown>, truth: c }));
  },
  planted: (() => {
    const supplier = (id: string) => ({ system: 'finance', table: /^(vendor|suppliers)$/i, code: shown({ kind: 'supplier', id }) });
    const item = (id: string) => ({ system: 'finance', table: /^(matl|items)$/i, code: shown({ kind: 'part', id }) });
    const notice = (r: Rendering): string => {
      const number = brackenridge().notices.find((n) => n.lot === BAD_METER_LOT && n.open)!.number;
      return r.name === 'legacy' ? number.slice(3) : number;
    };
    return [
      { problem: `Meter batch ${BAD_METER_LOT} reaching customers`, detectors: ['problem_reach'], about: [{ system: 'assets', table: /^(qnote|defect_notices)$/i, code: notice }] },
      { problem: 'Ryedale Civils finishing later and later', detectors: ['late_against_plan', 'overdue_open'], about: [supplier('SUP-07')] },
      { problem: 'The ferric sulphate price creeping up', detectors: ['price_creep'], about: [item('IT-401'), supplier('SUP-05')] },
      { problem: 'Corrin Valves failing goods-in', detectors: ['failure_rate'], about: [supplier('SUP-03'), item('IT-201')] },
    ];
  })(),
};

const TARNWICK: Benchmark = {
  key: 'tarnwick', company: 'Tarnwick', systems: ['plm', 'mes', 'purchasing'], prefix: '/tarnwick',
  renderings: () => ({ clean: renderTarnwick('clean'), legacy: renderTarnwick('legacy') }),
  questions: () => [],
  planted: [],
  traps: TARNWICK_TRAPS,
  written: TARNWICK_REPORT,
};

export const BENCHMARKS: Record<string, Benchmark> = { harrowgate: HARROWGATE, brackenridge: BRACKENRIDGE, tarnwick: TARNWICK };

export function benchmarkOf(key: string | undefined): Benchmark {
  const b = BENCHMARKS[key ?? 'harrowgate'];
  if (b === undefined) throw new Error(`--company is one of ${Object.keys(BENCHMARKS).join(', ')}`);
  return b;
}
