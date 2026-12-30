// ENG-838: how an answer is scored against the truth: each record the right answer holds counts as named where the answer
// shows its identifier or its name (an answer may list customers by name, not number).
import { readFileSync } from 'node:fs';
import { DIR } from './paths.eval.mjs';

const norm = (s) => s.toLowerCase().replace(/[\s_]+/g, '');
let names;
/** Each record's name by its identifier, from the estate's own records. */
function namesOf() {
  if (names !== undefined) return names;
  names = new Map();
  for (const rows of Object.values(JSON.parse(readFileSync(`${DIR}/quellbrook.json`, 'utf8')))) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const name = Object.entries(row).find(([k, v]) => /(^|_)name$|^title$/.test(k) && typeof v === 'string' && v.length > 3)?.[1];
      if (name === undefined) continue;
      const id = Object.entries(row).find(([k, v]) => typeof v === 'string' && /(_id|_no|_code|_ref)$|^id$/.test(k) && /^[A-Z]/.test(v))?.[1];
      if (id !== undefined && !names.has(id)) names.set(id, name);
    }
  }
  return names;
}

/** found/total of the records the item's right answer holds, in the text; null where the truth is not a list. */
export function score(item, text) {
  if (!item.expect?.length) return null;
  const hay = norm(text);
  const n = namesOf();
  const found = item.expect.filter((e) => hay.includes(norm(e)) || (n.has(e) && hay.includes(norm(n.get(e)))));
  return { found: found.length, total: item.expect.length, missing: item.expect.filter((e) => !found.includes(e)) };
}
