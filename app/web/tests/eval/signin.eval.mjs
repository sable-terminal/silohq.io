// ENG-804: the founder signs in again (an expired session), keeping the session for ask.mjs. node signin.eval.mjs <company>
import { start, settle, origin, ORGS } from './lib.eval.mjs';
const [company] = process.argv.slice(2);
const o = ORGS[company];
const w = await start(o.who);
const { page, text } = w;
await page.context().clearCookies();
await page.goto(`${origin}/sign-in/`);
await settle(page);
await page.getByLabel(/^(Work )?email/i).first().fill(o.email);
const pwd = page.getByLabel(/^Password/).first();
if (!(await pwd.isVisible().catch(() => false))) { await page.getByRole('button', { name: /^(Continue|Next)/ }).first().click(); await settle(page); }
await page.getByLabel(/^Password/).first().fill(o.password);
await page.getByRole('button', { name: /^Sign in/ }).first().click();
await page.waitForTimeout(4000);
await settle(page);
console.log('at', page.url().replace(origin, ''), (await text('main')).slice(0, 200).replace(/\n/g, ' | '));
await w.done();
