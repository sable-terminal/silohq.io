// ENG-838: the regression set's helpers (from the ENG-804 trial): headless Chrome on a local Silo, one kept session per person.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { DIR } from './paths.eval.mjs';

export { DIR };
export const origin = process.env.SILO_ORIGIN ?? 'http://localhost:4100';
/** Where the local Silo writes the emails it would send (a sign-up's or an invitation's link). */
export const EMAILS = fileURLToPath(new URL(`../tryData.local/${new URL(origin).port || '4000'}/emails.txt`, import.meta.url));
const CHROME = process.env.SILO_EVAL_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
mkdirSync(`${DIR}/shots`, { recursive: true });
export const ORGS = JSON.parse(existsSync(`${DIR}/orgs.json`) ? readFileSync(`${DIR}/orgs.json`, 'utf8') : '{}');
export const saveOrgs = () => writeFileSync(`${DIR}/orgs.json`, JSON.stringify(ORGS, null, 2));

export async function start(who, { width = 1440, height = 900 } = {}) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const stateFile = `${DIR}/state-${who}.json`;
  const context = await browser.newContext({ viewport: { width, height }, ...(existsSync(stateFile) ? { storageState: stateFile } : {}) });
  const page = await context.newPage();
  const problems = [];
  const failed = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on('response', async (r) => {
    const url = r.url().replace(origin, '');
    if (r.status() >= 400 && url.startsWith('/api/')) {
      let code = '';
      try { code = (await r.json())?.error?.code ?? ''; } catch { /* not json */ }
      failed.push(`${r.status()} ${r.request().method()} ${url.split('?')[0]} ${code}`);
    }
  });
  const shot = async (n) => { await page.screenshot({ path: `${DIR}/shots/${who}-${n}.png` }); };
  const text = async (sel = 'main') => (await page.locator(sel).first().innerText({ timeout: 3000 }).catch(() => page.locator('body').innerText())).replace(/\n{2,}/g, '\n').slice(0, 4000);
  const done = async () => { await context.storageState({ path: stateFile }); await browser.close(); };
  return { browser, context, page, shot, text, done, problems, failed, stateFile };
}

export function linkFor(to, kind) {
  const lines = readFileSync(EMAILS, 'utf8').split('\n');
  let found;
  for (let i = 0; i < lines.length; i++) if (lines[i].endsWith(`${kind} email to ${to}`)) found = lines[i + 1]?.trim();
  return found;
}

export const settle = async (page, ms = 1500) => { await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined); await page.waitForTimeout(ms); };
