// ENG-804: a person connects a company's systems with Connect several, as the page asks: types the names, then gives each
// what Silo asks for (which one, its documentation, its key), until every one is live.
// node several.eval.mjs <company> <batchFile> "<Name>=<system>" ...
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { start, settle, origin, ORGS, DIR } from './lib.eval.mjs';
import { TOKENS, PORT } from './systems.eval.mjs';
const [company, batchName, ...pairs] = process.argv.slice(2);
const systems = Object.fromEntries(pairs.map((p) => p.split('=')));
const names = Object.keys(systems);
const w = await start(ORGS[company].who);
const { page, shot, text } = w;
const log = (...a) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${a.join(' ')}`; console.log(line); appendFileSync(`${DIR}/${batchName}.log`, `${line}\n`); };
const batchFile = `${DIR}/${batchName}.url`;
const t0 = Date.now();
if (!existsSync(batchFile)) {
  await page.goto(`${origin}/connect/connections/?several=1`);
  await settle(page);
  await page.getByLabel('The systems, one a line').fill(names.join('\n'));
  await shot(`${batchName}-00-list`);
  await page.getByRole('button', { name: /^Connect (these \d+|it)$/ }).click();
  await page.waitForURL((u) => u.search.includes('batch='), { timeout: 60_000 });
  writeFileSync(batchFile, page.url());
  log('list started', page.url().replace(origin, ''));
}
const url = readFileSync(batchFile, 'utf8').trim();
const done = new Set(); const gave = {};
let n = 0; let last = '';
const until = Date.now() + Number(process.env.MINUTES ?? 60) * 60_000;
while (Date.now() < until) {
  await page.goto(url); await settle(page, 2500);
  const items = page.locator('li', { has: page.locator('h3, strong, header') });
  const rows = page.locator('ul[aria-label] > li');
  const count = await rows.count();
  let acted = false; const states = [];
  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    const body = await row.innerText();
    const name = names.find((x) => body.includes(x)) ?? body.split('\n')[0];
    const system = systems[name];
    states.push(`${name}: ${body.split('\n').slice(1, 2).join(' ')}`);
    const key = `${name}|${body.slice(0, 80)}`;
    const docField = row.getByLabel('Its API documentation');
    const none = row.getByRole('button', { name: 'None of these: give its documentation' });
    const instead = row.getByRole('button', { name: /^Give its (documentation|API description) instead$/ });
    if (await none.count() && !(await docField.count())) { await none.click(); await page.waitForTimeout(500); }
    if (await instead.count() && !(await docField.count()) && (gave[name] ?? 0) < 2) { await instead.click(); await page.waitForTimeout(500); }
    // ENG-804 run 2: where Silo found nothing and no site answered, the documentation fields sit behind "Have its API documentation…?".
    const more = row.locator('summary', { hasText: 'Have its API documentation' });
    if (await more.count() && !(await docField.first().isVisible().catch(() => false)) && (gave[name] ?? 0) < 2) { await more.click(); await page.waitForTimeout(500); }
    if (await docField.count() && await docField.first().isVisible()) {
      if ((gave[name] ?? 0) < 2) {
        gave[name] = (gave[name] ?? 0) + 1;
        await docField.first().fill(`http://127.0.0.1:${PORT}/${system}/openapi.json`);
        await row.getByRole('button', { name: 'Read it' }).first().click();
        log(name, 'gave its API description address');
        acted = true; await page.waitForTimeout(3000); break;
      }
    }
    const pwd = row.locator('input[type=password]');
    if (await pwd.count() && await pwd.first().isVisible()) {
      await pwd.first().fill(TOKENS[system]);
      const save = row.getByRole('button', { name: /^(Save and test|Save credentials|Save|Connect)/ }).first();
      await save.click();
      log(name, 'gave its key');
      acted = true; await page.waitForTimeout(4000); break;
    }
    const test = row.getByRole('button', { name: 'Test it' });
    if (await test.count() && !done.has(`test|${key}`)) { done.add(`test|${key}`); await test.click(); log(name, 'Test it'); acted = true; await page.waitForTimeout(3000); break; }
    const retry = row.getByRole('button', { name: 'Try again' });
    if (await retry.count() && (gave[name] ?? 0) >= 2 && (gave[`retry|${name}`] ?? 0) < 2) { gave[`retry|${name}`] = (gave[`retry|${name}`] ?? 0) + 1; log(name, 'FAILED STEP:', body.replace(/\n/g, ' | ').slice(0, 400)); await retry.click(); acted = true; await page.waitForTimeout(3000); break; }
  }
  const summary = states.join(' ;; ');
  if (summary !== last) { log(`[${Math.round((Date.now() - t0) / 1000)}s]`, summary.slice(0, 1500)); last = summary; await shot(`${batchName}-${String(n++).padStart(2, '0')}`); }
  const all = await text('body');
  if (count > 0 && states.every((s) => /Connected|Live|Done|Finished|Ready/i.test(s))) { log('all connected after', Math.round((Date.now() - t0) / 1000), 's'); break; }
  if (!acted) await page.waitForTimeout(15_000);
}
await shot(`${batchName}-final`);
log('final', (await text()).slice(0, 3000).replace(/\n/g, ' | '));
log('failed', JSON.stringify(w.failed.slice(0, 10)), JSON.stringify(w.problems.slice(0, 5)));
await w.done();
