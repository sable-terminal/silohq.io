// Every page in each of the four deployments (ENG-702, D-20: "some users will be on a shared cloud, some on a dedicated
// cloud, some VPC to VPC and some on site, so we need to make sure the whole app honours this"). The same cell is started
// as each deployment: a shared cloud cell; a dedicated cell reached only over its customer's private link (D-25); an
// install on the customer's premises; and one with no route to the internet. VPC-to-VPC is a private link per
// organisation to a shared or dedicated cell, not a kind of cell, so it is walked as those. In each, every page opens with
// its heading, with no script error and nothing failing to load; every page shows what it shows on a shared cloud, unless
// it says the part is not in this Silo; and the billing page says so exactly where the cell carries no payments.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { PLACES } from '../src/navigation/places.navigation.ts';
import { buildExport, gatewayAt, launch, open, signIn, skip } from './browser.helper.ts';

const ON_SITE = { SILO_CELL_KIND: 'self_managed', SILO_HOSTING: 'customer_premises', SILO_DOMAIN: 'silo.acme.example' };
const DEPLOYMENTS: { name: string; env: Record<string, string>; payments: boolean }[] = [
  { name: 'shared cloud', env: {}, payments: true },
  { name: 'dedicated cloud, reached over its private link', env: { SILO_CELL_KIND: 'dedicated', SILO_PRIVATE_INGRESS: 'true' }, payments: false },
  { name: 'on site', env: ON_SITE, payments: true },
  { name: 'on site, air-gapped', env: { ...ON_SITE, SILO_AIR_GAPPED: 'true' }, payments: false },
];
const LEFT_OUT = 'Not part of this Silo';
/** The titles a page's states are said in (states.component.tsx), so two walks can be compared page by page. */
const STATES = [
  LEFT_OUT, 'A system could not be reached', 'Something went wrong on Silo\'s side', 'Something went wrong', 'Not found', 'You do not have access',
  'Silo did not answer in time', 'Refused', 'It could not be done', 'Ask is not set up in this Silo',
];
const PAGES = ['/', ...PLACES.map((w) => w.place.href)];

interface Seen { heading: string | null; states: string[]; problems: string[] }

let browser: Browser;
const walks = new Map<string, Map<string, Seen>>();

async function walk(deployment: (typeof DEPLOYMENTS)[number]): Promise<Map<string, Seen>> {
  const gateway = await gatewayAt();
  const origin = gateway.origin;
  let cell: ConnectCell | undefined;
  const problems: string[] = [];
  let page: Page | undefined;
  try {
    cell = await createConnectCell({ deployment: deployment.env });
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    // Every page in a few minutes: the per-session limit is raised here (the gateway's own suite tests it).
    await cell.start(createGatewayService(), 'gateway', 'test_app', { ...gateway.env, GATEWAY_REQUESTS_PER_SESSION: '100000' });
    page = await open(browser, problems);
    await page.goto(`${origin}/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/`);
    const seen = new Map<string, Seen>();
    for (const href of PAGES) {
      problems.length = 0;
      await page.goto(`${origin}${href}`);
      await page.locator('main h1').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
      await page.waitForFunction(() => ![...document.querySelectorAll('main [role=status]')].some((e) => /^(Loading|Running|Reading|Opening)/.test(e.textContent?.trim() ?? '')),
        undefined, { timeout: 10_000 }).catch(() => undefined);
      const read = await page.evaluate((titles) => {
        const visible = (e: Element) => (e as HTMLElement).getBoundingClientRect().height > 0;
        const h1 = [...document.querySelectorAll('main h1')].find(visible);
        const states = [...document.querySelectorAll('main h2, main h3, main p, main strong, main span')]
          .filter((e) => visible(e) && titles.includes(e.textContent?.trim() ?? '')).map((e) => e.textContent!.trim());
        return { heading: h1?.textContent?.trim() ?? null, states: [...new Set(states)].sort() };
      }, STATES);
      seen.set(href, { ...read, problems: [...problems] });
    }
    return seen;
  } finally {
    await page?.context().close();
    await cell?.close();
  }
}

describe('Every page in each of the four deployments (ENG-702)', { skip }, () => {
  before(async () => {
    await buildExport();
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
  });

  for (const deployment of DEPLOYMENTS) {
    test(`${deployment.name}: every page opens, and shows what it shows on a shared cloud unless it says the part is not in this Silo`, async () => {
      const seen = await walk(deployment);
      walks.set(deployment.name, seen);
      const shared = walks.get('shared cloud')!;
      const failures: string[] = [];
      for (const href of PAGES) {
        const here = seen.get(href)!;
        if (here.heading === null) failures.push(`${href}: no page heading`);
        if (here.problems.length > 0) failures.push(`${href}: ${here.problems.join('; ')}`);
        const there = shared.get(href)!;
        const added = here.states.filter((s) => !there.states.includes(s) && s !== LEFT_OUT);
        if (added.length > 0) failures.push(`${href}: shows ${added.join(', ')}, which it does not on a shared cloud`);
      }
      const billing = seen.get('/settings/billing/')!;
      assert.equal(billing.states.includes(LEFT_OUT), !deployment.payments,
        deployment.payments ? 'billing is part of a Silo that carries payments' : 'billing says it is not part of a Silo with no payments');
      assert.deepEqual(failures, [], `pages that do not honour ${deployment.name}:\n${failures.join('\n')}`);
    });
  }
});
