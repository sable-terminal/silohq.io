// ENG-838 (from the ENG-804 trial): each point that needs Silo's AI, done in the browser as a person at the company would:
// asked in Ask (and kept an eye on, where it is a monitor), asked for as a document, or described as an app in Studio. Each
// answer is screenshotted, timed, and scored against the truth where the records settle it: a record counts as named by its
// identifier or by its name. Results in <eval folder>/<RESULTS>/<id>.json, pictures in shots/.
// node ask.eval.mjs [ids…]   (RESULTS=folder, PARALLEL=n people at once (at most the plan's per-person limit), ONLY_HOW=ask,watch,doc,app)
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { start, settle, origin, ORGS, DIR } from './lib.eval.mjs';
import { ITEMS } from './items.eval.mjs';
const RESULTS = process.env.RESULTS ?? 'results';
mkdirSync(`${DIR}/${RESULTS}`, { recursive: true });
mkdirSync(`${DIR}/shots`, { recursive: true });
const only = process.argv.slice(2);
const HOW = (process.env.ONLY_HOW ?? 'ask,watch,doc,app').split(',');
const todo = ITEMS.filter((i) => HOW.includes(i.how) && (only.length === 0 || only.includes(i.id))
  && (only.length > 0 || process.env.AGAIN === '1' || !existsSync(`${DIR}/${RESULTS}/${i.id}.json`)));
import { score } from './scoring.eval.mjs';

async function untilAnswered(page, t0, limitMs = 6 * 60_000) {
  await page.waitForTimeout(4000);
  while (Date.now() - t0 < limitMs) {
    const working = await page.locator('article[aria-label="Asking"]').count();
    if (!working) return true;
    await page.waitForTimeout(3000);
  }
  return false;
}

async function ask(item) {
  const who = ORGS[item.org].who;
  const w = await start(`${who}`, { width: 1440, height: 1000 });
  const { page } = w;
  const shots = [];
  const shot = async (n) => { const f = `${process.env.SHOT_PREFIX ?? ''}item-${item.id}-${n}.png`; await page.screenshot({ path: `${DIR}/shots/${f}`, fullPage: true }); shots.push(f); };
  const t0 = Date.now();
  const out = { id: item.id, title: item.title, group: item.group, how: item.how, prompt: item.prompt, org: item.org, at: new Date().toISOString() };
  try {
    if (item.how === 'app') {
      await page.goto(`${origin}/studio/apps/?new=1`); await settle(page, 1500);
      await page.getByLabel('What should the app do?').fill(item.prompt);
      await page.getByRole('button', { name: 'Draft the app' }).click();
      // The draft opens in the editor while Silo builds it; it is finished when the drafting says so.
      let text = '';
      for (let i = 0; i < 72; i++) {
        await page.waitForTimeout(5000);
        text = await page.locator('main').innerText().catch(() => '');
        if (/could not finish the draft|could not draft|Stopped|failed/i.test(text)) break;
        if (/Silo drafted this app/.test(text) && !/Silo is drafting this app/.test(text)) break;
      }
      out.seconds = Math.round((Date.now() - t0) / 1000);
      await shot('editor');
      out.text = text.slice(0, 6000);
      out.url = page.url().replace(origin, '');
      // Studio's own words for a draft it could not make; never a word in the app's preview (a record may say "failed").
      out.outcome = /Silo could not finish the draft|could not draft/i.test(text) ? 'failed' : 'drafted';
    } else {
      await page.goto(`${origin}/ask/`); await settle(page, 1500);
      await page.getByLabel('Your question').first().fill(item.prompt);
      await page.getByLabel('Your question').first().press('Enter');
      const answered = await untilAnswered(page, t0);
      out.seconds = Math.round((Date.now() - t0) / 1000);
      await settle(page, 1500);
      await shot('answer');
      const text = await page.locator('main').innerText().catch(() => '');
      out.text = text.slice(0, 12_000);
      out.url = page.url().replace(origin, '');
      // What Silo said, after the question: a refusal, a question back, or (rarely) a page still working.
      const at = text.lastIndexOf(item.prompt.slice(0, 40));
      const said = at < 0 ? text : text.slice(at + item.prompt.length, at + item.prompt.length + 900);
      out.outcome = !answered ? 'timed out'
        : /could not turn that into a question|couldn't understand that question|Not answered|could not be reached|couldn't be read|Silo could not|Silo couldn't|No record holds a value in the question|No records match what you asked/i.test(said) ? 'not answered'
          : /^\s*Which did you mean\?/.test(said) ? 'clarification'
            : /Turning your question into a plan/.test(said) ? 'timed out' : 'answered';
      // ENG-827: a document written from its parts: written where Ask said so; how many parts it answered is counted below.
      const wrote = /beside the conversation from (\d+) questions/.exec(text);
      if (answered && wrote !== null) { out.outcome = 'written'; out.parts = Number(wrote[1]); }
      if ((out.outcome === 'answered' || out.outcome === 'written') && (item.how === 'watch' || item.how === 'doc')) {
        // Work on it beside the chat; a monitor is then kept an eye on from there.
        const work = page.getByRole('button', { name: /^Work on it$|^Open beside$/ }).last();
        if (await work.count()) {
          await work.click(); await page.waitForTimeout(6000); await settle(page, 1500);
          await shot('beside');
          if (item.how === 'watch') {
            const more = page.getByRole('button', { name: 'More ways to keep it' }).first();
            if (await more.count()) {
              await more.click(); await page.waitForTimeout(800);
              const eye = page.getByRole('menuitem', { name: /Keep an eye on it/ }).first();
              if (await eye.count()) { await eye.click(); await page.waitForTimeout(3500); out.watched = true; await shot('watched'); }
            }
          }
          out.beside = (await page.locator('main').innerText().catch(() => '')).slice(0, 8000);
        }
      }
      if (out.outcome === 'written') {
        const m = /(One part|(\d+) parts) could not be answered/.exec(said);
        out.partsUnanswered = m === null ? 0 : m[1] === 'One part' ? 1 : Number(m[2]);
      }
      out.score = score(item, `${out.text}\n${out.beside ?? ''}`);
    }
  } catch (error) {
    out.outcome = 'error'; out.error = String(error).slice(0, 500);
    await shot('error').catch(() => undefined);
  }
  out.shots = shots;
  out.failedCalls = w.failed.slice(0, 10); out.pageErrors = w.problems.slice(0, 5);
  // A question the person's plan would not take yet (too many at once) was never asked: not a result.
  if (w.failed.some((f) => /plan_concurrency_limit/.test(f))) out.outcome = 'error';
  writeFileSync(`${DIR}/${RESULTS}/${item.id}.json`, JSON.stringify(out, null, 1));
  console.log(`${item.id} ${out.outcome} ${out.seconds ?? '-'}s ${out.score ? `${out.score.found}/${out.score.total}` : ''} ${item.title}`);
  await w.done();
}

const parallel = Number(process.env.PARALLEL ?? 2);
const queue = [...todo];
await Promise.all(Array.from({ length: parallel }, async () => { while (queue.length) await ask(queue.shift()); }));
console.log(`done: ${todo.length} items`);
