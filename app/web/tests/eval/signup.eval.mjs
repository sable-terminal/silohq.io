// ENG-804: a company signs up, chooses a two-user pilot paid by card, and pays on the local Silo's stand-in checkout.
// node signup.eval.mjs <company> "<Organisation name>"
import { start, linkFor, settle, ORGS, saveOrgs, origin } from './lib.eval.mjs';
const [company, name] = process.argv.slice(2);
const stamp = Date.now().toString(36).slice(-5);
const slug = `${company}-${stamp}`;
const email = `founder.${stamp}@${company}.example`;
const password = `${company} ${stamp} founder lantern`;
ORGS[company] = { name, slug, email, password, who: `${company}-founder` };
saveOrgs();
const w = await start(ORGS[company].who);
const { page, shot, text } = w;
await page.goto(`${origin}/sign-up/`);
await settle(page);
await page.getByLabel('Your work email', { exact: true }).fill(email);
await page.getByRole('button', { name: 'Next' }).click();
await page.getByLabel('First name').fill('Alex');
await page.getByLabel('Last name').fill('Hale');
await page.getByRole('button', { name: 'Next' }).click();
await page.getByLabel('Organisation name').fill(name);
await page.getByLabel('Short name').fill(slug);
await page.getByRole('button', { name: 'Next' }).click();
await page.getByRole('heading', { name: 'Choose a plan' }).waitFor();
await page.getByRole('radio', { name: 'Pilot', exact: true }).check();
await page.getByLabel('Users').fill('2');
await page.getByRole('button', { name: 'Send confirmation link' }).click();
await page.getByRole('heading', { name: 'Check your email' }).waitFor();
await page.waitForTimeout(1500);
await page.goto(linkFor(email, 'sign-up'));
await settle(page);
await page.getByLabel('Password', { exact: true }).fill(password);
await page.getByRole('button', { name: 'Create organisation' }).click();
// The pilot by card goes to the provider's checkout: here the stand-in's page.
await page.waitForURL((u) => u.pathname.startsWith('/pay/') || !u.pathname.startsWith('/sign-up'), { timeout: 60_000 }).catch(() => undefined);
await settle(page);
await shot('01-after-create');
if (page.url().includes('/pay/')) {
  console.log('checkout page:', (await text('body')).slice(0, 400));
  await page.getByRole('button', { name: 'Pay' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/pay/'), { timeout: 60_000 });
  await settle(page, 3000);
} else {
  console.log('no checkout page; at', page.url(), (await text('body')).slice(0, 600));
}
await page.goto(`${origin}/`);
await settle(page, 3000);
await shot('02-home');
console.log('home:', (await text()).slice(0, 800));
console.log('failed', w.failed.slice(0, 10), w.problems.slice(0, 5));
await w.done();
