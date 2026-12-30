// ENG-804 run 2: a person answers a system's setup questions on its page, each against the truth (where last night's
// answer.mjs said Yes to everything): a link question Yes only where the field truly holds those records; "Are fields named
// X a Y?" Yes where every field of that name does, Some of them where some do, else No; names Silo's AI suggests confirmed.
// node answer.eval.mjs <company> "<system>"
import { readFileSync } from 'node:fs';
import { start, settle, origin, ORGS, DIR } from './lib.eval.mjs';
const [company, system] = process.argv.slice(2);
const TRUE_LINKS = readFileSync(new URL('./links.eval.mjs', import.meta.url), 'utf8').match(/TRUE_LINKS = `([^`]*)`/)[1].split(/\s+/).filter(Boolean);
// The hotels' true links (Larchmere), which links.mjs does not score.
const HOTEL_LINKS = ['bookings.room_id>rooms', 'bookings.property_code>properties', 'guest_tickets.room_id>rooms', 'guest_tickets.property_code>properties',
  'hotel_work_orders.room_id>rooms', 'hotel_work_orders.property_code>properties', 'room_status.room_id>rooms', 'room_status.property_code>properties', 'rooms.property_code>properties',
  'reviews.property_code>properties'];
const truth = new Set([...TRUE_LINKS, ...HOTEL_LINKS]);
const state = JSON.parse(readFileSync(`${DIR}/quellbrook.json`, 'utf8'));
const columns = Object.entries(state).filter(([, rows]) => Array.isArray(rows) && rows.length > 0).map(([t, rows]) => [t, Object.keys(rows[0])]);
const w = await start(ORGS[company].who, { width: 1440, height: 1000 });
const { page } = w;
await page.goto(`${origin}/connect/connections/`); await settle(page, 2000);
await page.getByRole('link', { name: system, exact: true }).first().click(); await settle(page, 3000);
let n = 0; const t0 = Date.now(); const said = [];
for (let i = 0; i < 20; i++) {
  const text = (await page.locator('main').innerText()).replace(/\n+/g, ' / ');
  const q = text.match(/Question \d+ of \d+\.[\s\S]*?(?=Check what Silo understood|What Silo understands of|$)/)?.[0];
  if (q === undefined) break;
  const link = q.match(/(\w+)\.(\w+) values in [^/]*? are (\w+) identifiers/);
  if (link !== null && /Yes, link them/.test(q)) {
    const yes = truth.has(`${link[1]}.${link[2]}>${link[3]}`);
    await page.getByRole('button', { name: yes ? 'Yes, link them' : 'No', exact: true }).first().click();
    said.push(`link ${link[1]}.${link[2]} > ${link[3]}: ${yes ? 'Yes' : 'No'}`);
  } else if (/Confirm names/.test(q)) {
    await page.getByRole('button', { name: 'Confirm names' }).first().click();
    said.push(`names: confirmed (${q.match(/names this table (\w+)/)?.[1] ?? ''})`);
  } else if (/Confirm meanings|Confirm codes|Confirm what/.test(q)) {
    await page.getByRole('button', { name: /^Confirm/ }).first().click();
    said.push('codes: confirmed');
  } else {
    said.push(`skipped: ${q.slice(0, 160)}`);
    await page.getByRole('button', { name: 'Skip for now' }).first().click();
  }
  n++; await page.waitForTimeout(2500); await settle(page, 1500);
}
// The learning questions, each checked against every field of that name in the estate.
for (let i = 0; i < 12; i++) {
  const blocks = page.locator('main').locator('p, li, div').filter({ hasText: /^Are fields named/ });
  if (!(await blocks.count())) break;
  const text = (await page.locator('main').innerText());
  const m = text.match(/Are fields named (\w+)(?: the [^,?]+,)? an? [^?]+\? [^\n]*? hold (\w+)\.(\w+) from/);
  if (m === null) break;
  const [, field, target] = m;
  const holders = columns.filter(([, cols]) => cols.includes(field)).map(([t]) => t);
  const right = holders.filter((t) => truth.has(`${t}.${field}>${target}`));
  const wrong = holders.filter((t) => !truth.has(`${t}.${field}>${target}`) && !(t === target));
  const answer = wrong.length === 0 && right.length > 0 ? 'Yes' : right.length > 0 ? 'Some of them' : 'No';
  const card = page.locator('main').locator('div, li, section').filter({ hasText: new RegExp(`^Are fields named ${field}\\b`) }).last();
  const button = card.getByRole('button', { name: answer, exact: true });
  const fallback = page.getByRole('button', { name: answer === 'Some of them' ? 'No' : answer, exact: true }).first();
  await ((await button.count()) ? button.first() : fallback).click();
  said.push(`learning ${field} > ${target}: ${answer} (${right.length} right, ${wrong.length} not: ${wrong.join(', ')})`);
  n++; await page.waitForTimeout(2500); await settle(page, 1500);
}
await page.screenshot({ path: `${DIR}/shots/answer2-${system.replace(/ /g, '')}.png`, fullPage: true });
for (const s of said) console.log(s);
console.log(`${n} answers in ${Math.round((Date.now() - t0) / 1000)}s`);
const after = await page.locator('main').innerText();
console.log('after:', after.match(/Silo found \d+ links[^\n]*/)?.[0] ?? '', '|', after.match(/Nothing waits on you|\d+ questions? wait[^\n]*/)?.[0] ?? '');
await w.done();
