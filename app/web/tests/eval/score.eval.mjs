// ENG-838: the regression set's figures, from one pass of ask.mjs or two. For each scored question (one whose right answer
// is a list of records): answered in full, in part, refused or asked back, and, given a second pass, whether asking again gave
// the same result. A result whose model could not be reached is no result. These are the figures reported for Ask.
// node score.eval.mjs <results folder> [<second pass folder>]   (folders under the eval folder; JSON=1 prints them as JSON; RESCORE=1
// scores kept results again as scoring.mjs scores now)
import { existsSync, readFileSync } from 'node:fs';
import { DIR } from './paths.eval.mjs';
import { ITEMS } from './items.eval.mjs';
import { score } from './scoring.eval.mjs';

const [first, second] = process.argv.slice(2);
if (first === undefined) {
  console.error('node score.eval.mjs <results folder> [<second pass folder>]');
  process.exit(2);
}
const read = (folder, id) => {
  const f = `${DIR}/${folder}/${id}.json`;
  if (!existsSync(f)) return undefined;
  const r = JSON.parse(readFileSync(f, 'utf8'));
  if (/could not be reached, so nothing was asked/.test(r.text ?? '') || r.outcome === 'error' || r.outcome === 'timed out') return undefined;
  // RESCORE=1: scored again as scoring.mjs scores now (results kept before it read names as well as identifiers).
  if (process.env.RESCORE === '1') r.score = score(ITEMS.find((i) => i.id === id), `${r.text ?? ''}\n${r.beside ?? ''}`);
  return r;
};
/** How much of the truth a result named: 0 where refused or asked back. */
const value = (r) => (r.outcome === 'not answered' || r.outcome === 'clarification' ? 0 : r.score.found / r.score.total);

const scored = ITEMS.filter((i) => i.how !== 'app' && (i.expect ?? []).length > 0);
const rows = [];
for (const i of scored) {
  const a = read(first, i.id);
  if (a === undefined) continue;
  const b = second === undefined ? undefined : read(second, i.id);
  rows.push({ id: i.id, title: i.title, first: value(a), again: b === undefined ? undefined : value(b), outcome: a.outcome });
}
const pct = (xs) => (xs.length === 0 ? 0 : Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 100));
const both = rows.filter((r) => r.again !== undefined);
const figures = {
  scored: rows.length,
  full: rows.filter((r) => r.first === 1).length,
  partly: rows.filter((r) => r.first > 0 && r.first < 1).length,
  none: rows.filter((r) => r.first === 0 && r.outcome !== 'not answered' && r.outcome !== 'clarification').length,
  refused: rows.filter((r) => r.outcome === 'not answered').length,
  askedBack: rows.filter((r) => r.outcome === 'clarification').length,
  recordsNamed: pct(rows.map((r) => r.first)),
  ...(second === undefined ? {} : {
    askedTwice: both.length,
    sameAgain: both.filter((r) => r.first === r.again).length,
    changed: both.filter((r) => r.first !== r.again).map((r) => `${r.id} ${r.first.toFixed(2)}→${r.again.toFixed(2)}`),
  }),
};
if (process.env.JSON === '1') {
  console.log(JSON.stringify({ figures, rows }, null, 1));
} else {
  console.log(`${figures.scored} scored questions: ${figures.full} answered in full, ${figures.partly} in part, ${figures.none} naming none of the right records, `
    + `${figures.refused} refused, ${figures.askedBack} asked back; ${figures.recordsNamed}% of the right records named on average.`);
  if (second !== undefined) {
    console.log(`Asked again: ${figures.sameAgain} of ${figures.askedTwice} gave the same result${figures.changed.length ? `; changed: ${figures.changed.join(', ')}` : ''}.`);
  }
}
