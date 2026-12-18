// The candidate scorer's base (C.H.A.O.S stage 7, ENG-643; v1.2 item 5): fitted offline on synthetic companies only, never
// on a customer's data. Discovery's own rule (D408's judgement, exact keys) runs over each company's tables as Silo reads
// them; every candidate it would put on the map is labelled against the joins a person would draw (a link between two
// holders of one key is neither, and left out). Harrowgate and Brackenridge, both renderings, and generated training
// companies are fitted; Tarnwick, the
// trap company, is held out, and the fit's calibration on it is compared with D408's own confidence read as a probability.
// The benchmark companies hold almost no wrong candidates, so generated training companies (trainingCompanies.benchmark.ts)
// add the kinds that fool discovery.
//
// Writes app/server/src/services/ontology/linkScorerBase.service.ts (weights, precision, what it was fitted on and how it
// did on the held-out company). Run again only when the features or the companies change.
//
//   node tests/benchmark/trainScorer.benchmark.ts

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchmarkOf } from './benchmarks.benchmark.ts';
import { trainingCompanies } from './trainingCompanies.benchmark.ts';

/** How many generated training companies the base is fitted on. */
const TRAINING_COMPANIES = 40;
import { fieldName, type Rendering, type Table } from './renderings.benchmark.ts';
import { judgeAcross } from '../../../server/src/services/ontology/linksAcross.service.ts';
import { affinity, meaningOf, namesKey } from '../../../server/src/utils/linkMeaning.util.ts';
import { calibration, featuresOf, FEATURES, fit, predict, type Candidate } from '../../../server/src/utils/linkScorer.util.ts';

const READ_ROWS = 5_000;
const KEYABLE = new Set(['string', 'integer']);
const text = (v: unknown) => (v === null || v === undefined ? null : String(v).trim() || null);

export interface Example { company: string; label: 0 | 1; candidate: Candidate; d408: number; holder: string; target: string }

/** Every candidate discovery would put on the map for one rendering, labelled (pure over the generated tables). */
export function examplesOf(company: string, rendering: Rendering): Example[] {
  const at = (system: string, table: string, column: string) => `${system}.${table.toLowerCase()}.${fieldName(column)}`;
  const truth = new Set(rendering.understanding.joins.map((j) => `${at(...j.from)}|${at(...j.to)}`));
  const keyOf = new Map<string, string>();
  for (const j of rendering.understanding.joins) { keyOf.set(at(...j.from), at(...j.to)); keyOf.set(at(...j.to), at(...j.to)); }
  const valuesOf = (t: Table, column: string) => [...new Set(t.rows.slice(0, READ_ROWS).map((r) => text(r[column])).filter((v): v is string => v !== null))];
  const keysOf = (t: Table) => t.columns.filter(([c, type]) => KEYABLE.has(type) && (c === t.key || (t.unique ?? []).includes(c)
    || (t.rows.length >= 2 && t.rows.every((r) => text(r[c]) !== null) && new Set(t.rows.map((r) => text(r[c]))).size === t.rows.length))).map(([c]) => c);
  const out: Example[] = [];
  for (const h of rendering.tables) {
    const declared = new Set((h.declares ?? []).map(([f]) => f));
    for (const [column, type] of h.columns) {
      if (!KEYABLE.has(type) || column === h.key || declared.has(column)) continue;
      const values = valuesOf(h, column);
      for (const t of rendering.tables) {
        if (t === h) continue;
        for (const key of keysOf(t)) {
          if (h.columns.find(([c]) => c === column)?.[1] !== t.columns.find(([c]) => c === key)?.[1]) continue;
          const named = affinity(fieldName(column), t.table, fieldName(key));
          const judged = judgeAcross(values, new Set(valuesOf(t, key)), named);
          if (judged === undefined) continue;
          const holder = at(h.system, h.table, column);
          const target = at(t.system, t.table, key);
          const isTrue = truth.has(`${holder}|${target}`);
          const shortcut = !isTrue && keyOf.get(holder) !== undefined && keyOf.get(holder) === keyOf.get(target);
          if (shortcut) continue;
          const meaning = meaningOf({ holder: { connectionId: h.system, object: h.table, field: fieldName(column) }, target: { connectionId: t.system, object: t.table, field: fieldName(key) } }, 'value_overlap', false);
          out.push({
            company, label: isTrue ? 1 : 0, d408: judged.confidence, holder, target,
            candidate: { tested: judged.distinct, matched: judged.contained, named, namesKey: namesKey(fieldName(column), fieldName(key)), role: meaning.says === 'role', sameSystem: h.system === t.system },
          });
        }
      }
    }
  }
  return out;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const train: Example[] = [];
  for (const company of ['harrowgate', 'brackenridge']) {
    const renderings = benchmarkOf(company).renderings();
    for (const name of ['clean', 'legacy'] as const) train.push(...examplesOf(`${company} ${name}`, renderings[name]));
  }
  // The generated training companies: wrong candidates of the kinds that fool discovery, which the benchmark companies lack.
  for (const [i, rendering] of trainingCompanies(TRAINING_COMPANIES).entries()) train.push(...examplesOf(`training ${i + 1}`, rendering));
  const heldOut = examplesOf('tarnwick', benchmarkOf('tarnwick').renderings().clean);
  const n = FEATURES.length;
  // A weak ridge (precision 0.01 on each weight) keeps the fit finite where a feature never varies in the training data.
  const ridge = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0.01 : 0)));
  const fitted = fit(train.map((e) => featuresOf(e.candidate)), train.map((e) => e.label), train.map(() => 1), Array(n).fill(0), ridge);
  const scored = heldOut.map((e) => predict(fitted.weights, featuresOf(e.candidate)));
  const summary = {
    version: 'base-v1',
    fittedOn: train.reduce<Record<string, { true: number; wrong: number }>>((acc, e) => {
      const key = e.company.startsWith('training ') ? `${TRAINING_COMPANIES} generated training companies` : e.company;
      acc[key] ??= { true: 0, wrong: 0 };
      acc[key]![e.label === 1 ? 'true' : 'wrong'] += 1;
      return acc;
    }, {}),
    heldOut: {
      company: 'tarnwick clean', true: heldOut.filter((e) => e.label === 1).length, wrong: heldOut.filter((e) => e.label === 0).length,
      scorer: calibration(scored, heldOut.map((e) => e.label)),
      d408: calibration(heldOut.map((e) => e.d408), heldOut.map((e) => e.label)),
    },
  };
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'server', 'src', 'services', 'ontology', 'linkScorerBase.service.ts');
  writeFileSync(out, `// The candidate scorer's base (C.H.A.O.S stage 7, ENG-643): fitted offline on synthetic companies only, by
// app/web/tests/benchmark/trainScorer.benchmark.ts. Generated: do not edit by hand; run the script again.

import type { Feature } from '../../utils/linkScorer.util.ts';

export const BASE_SCORER = {
  version: '${summary.version}',
  features: ${JSON.stringify(FEATURES)} as readonly Feature[],
  weights: ${JSON.stringify(fitted.weights.map(round))},
  /** The Hessian at the fit: how firmly the synthetic companies hold each weight, the prior an organisation's labels move. */
  precision: ${JSON.stringify(fitted.precision.map((r) => r.map(round)))},
  fittedOn: ${JSON.stringify(summary.fittedOn)},
  heldOut: ${JSON.stringify({ ...summary.heldOut, scorer: { ...summary.heldOut.scorer, brier: round(summary.heldOut.scorer.brier), logLoss: round(summary.heldOut.scorer.logLoss) }, d408: { ...summary.heldOut.d408, brier: round(summary.heldOut.d408.brier), logLoss: round(summary.heldOut.d408.logLoss) } })},
} as const;
`);
  console.log(JSON.stringify({ weights: Object.fromEntries(FEATURES.map((f, i) => [f, round(fitted.weights[i]!)])), fittedOn: summary.fittedOn,
    heldOut: { true: summary.heldOut.true, wrong: summary.heldOut.wrong, scorer: { brier: summary.heldOut.scorer.brier, logLoss: summary.heldOut.scorer.logLoss }, d408: { brier: summary.heldOut.d408.brier, logLoss: summary.heldOut.d408.logLoss } } }, null, 1));
}
