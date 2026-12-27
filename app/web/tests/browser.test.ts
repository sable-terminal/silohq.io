// The web client in a real browser (spec 33): the static export built and served by the
// gateway at its public origin, beside the API, in a cell of real services; Chrome (headless,
// the one installed here) signs in and works the shell. Every page runs under its strict
// policy, so any script or style the policy blocks fails the test as a console error. Runs
// where the local stack (npm run db:up, infra:up in app/server) and Chrome are present.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { createAdminPortalService } from '../../server/src/routes/admin-portal/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createNotifyService } from '../../server/src/routes/notify/index.route.ts';
import { createSchedulerService } from '../../server/src/routes/scheduler/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createTenantMigrationsService } from '../../server/src/routes/tenant-migrations/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { service as ontologyService } from '../../server/src/routes/ontology/index.route.ts';
import { service as recognitionService } from '../../server/src/routes/recognition/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createMemoryStore } from '../../server/tests/services/memoryStore.helper.ts';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { link } from '../../server/src/services/notify/templates.service.ts';
import { PASSWORD } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open as openPage, shot, signIn, skip } from './browser.helper.ts';
import { createContractOrganisation, issueOrganisationClaim } from '../../server/src/contracts/auth/organisationClaim.contract.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';

let cell: ConnectCell;
let browser: Browser;
let origin: string;
const problems: string[] = [];
const open = () => openPage(browser, problems);

describe('the web client in a browser', { skip }, () => {
  beforeEach(() => {
    problems.length = 0;
  });

  before(async () => {
    await buildExport();

    cell = await createConnectCell();
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app', {
      SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02',
    });
    // What Home's briefing reads: Crons that fired, approvals waiting.
    await cell.start(createSchedulerService(), 'scheduler', 'test_app', { SCHEDULER_TICK_MS: '600000' });
    await cell.start(approvalsService, 'approvals', 'test_app');
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    // D414: what the scan found, on Home's inbox (recognition reads the ontology for what the reader may see).
    await cell.start(ontologyService, 'ontology', 'test_app');
    await cell.start(recognitionService, 'recognition', 'test_app');
    // D423: the organisation's metrics off target, on Home's inbox (compile works them out).
    await cell.start(compileService, 'compile', 'test_app');
    // Home's "Continue where you left off" reads the person's threads.
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    await cell.start(createNotifyService({ sweep: false }), 'notify', 'test_app', {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://localhost/',
    });
    await cell.start(createTenantMigrationsService({ objects: createMemoryStore() }), 'tenant-migrations', 'test_app', {
      MAINTENANCE_DATABASE_URL: cell.h.url('test_migrate'), TENANT_MIGRATIONS_TICK_SECONDS: '3600',
      // Named only: the objects live in memory here.
      OBJECT_STORE: 's3', OBJECT_BUCKET_BACKUP: 'silo-test-backup', OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1',
      S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
    });
    // Support tickets (U4) live in admin-portal; its staff listener is not used here.
    await cell.start(createAdminPortalService({ sweep: false }), 'admin-portal', 'test_app', {
      IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'), ADMIN_PORTAL_PUBLIC_ORIGIN: 'https://staff.silo.test', ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
      ADMIN_PORTAL_PUBLIC_PORT: '0', PG_REPORT_URL: cell.h.url('test_report'),
      // Contacted only when a member of staff signs in, which no test here does.
      ADMIN_PORTAL_IDP_ISSUER: 'https://idp.silo.test', ADMIN_PORTAL_IDP_CLIENT_ID: 'silo-staff-portal',
      ADMIN_PORTAL_IDP_CLIENT_SECRET: randomBytes(24).toString('base64url'), ADMIN_PORTAL_IDP_REDIRECT_URI: 'https://staff.silo.test/sso/callback',
      ADMIN_PORTAL_GROUP_CAPABILITIES: '{}',
    });
    const gateway = await gatewayAt();
    origin = gateway.origin;
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
  });

  test('a page under a strict policy: its own scripts by hash, nothing inline besides', async () => {
    const page = await open();
    const response = await page.goto(`${origin}/sign-in/`);
    const csp = response!.headers()['content-security-policy'] ?? '';
    assert.match(csp, /script-src 'self' 'sha256-/);
    assert.ok(!csp.includes('unsafe-inline') && !csp.includes("'unsafe-eval'"), csp);
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    assert.deepEqual(problems, [], 'the page ran with nothing blocked');
    await page.context().close();
  });

  test('signing in returns to the page asked for; the workspace opens on it, in the designed order', async () => {
    const page = await open();
    await page.goto(`${origin}/connect/connections/`);
    await page.waitForURL(/\/sign-in\/\?next=/);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/connect/connections/`);
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('link', { name: 'Home', exact: true }).waitFor();
    // Home first (Silo opens there), then Ask; one entry an area: its sections are tabs along the top of its pages. Developer
    // is listed for a holder of developer.use, as the Super admin is, once their permissions are known (D-45 a).
    await nav.getByRole('link', { name: 'Developer', exact: true }).waitFor();
    const areas = await nav.getByRole('link').evaluateAll((all) => all.map((el) => el.textContent?.trim() ?? '').filter((t) => t !== ''));
    assert.deepEqual(areas.filter((a) => a !== 'Silo'), ['Home', 'Ask', 'Explore', 'Findings', 'Work', 'Approvals', 'Scenarios', 'Canvas', 'Connections', 'Organisation model', 'Apps and tools', 'Governance', 'Files', 'Developer']);
    assert.equal(await nav.getByText('Siloes', { exact: true }).count(), 0, 'Siloes is absent until a Silo is enabled');
    assert.equal(await nav.getByRole('link', { name: 'Connections', exact: true }).getAttribute('aria-current'), 'page', 'the area is marked');
    assert.equal(await page.getByRole('navigation', { name: 'Connections sections' }).getByRole('link', { name: 'Connections', exact: true }).getAttribute('aria-current'), 'page', 'the section is marked');
    await nav.getByRole('button', { name: /Acme/ }).waitFor();

    // The header: search and + on the left (no Lens: each person's own model holds what it did); the split screen, Settings, Notifications, Help, Tickets, then Profile at the right edge.
    const header = page.getByRole('banner');
    const controls = await header.locator('button, a').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''));
    const at = (name: RegExp) => controls.findIndex((label) => name.test(label));
    const order = [/^Search/, /^New$/, /^Split screen/, /^Settings$/, /^Notifications/, /^Help centre$/, /^Contact support$/, /^Your account/].map(at);
    assert.ok(order.every((i) => i >= 0), `every control is there: ${JSON.stringify(controls)}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, `in order: ${JSON.stringify(controls)}`);
    assert.ok(!controls.some((label) => /Lens/.test(label)), 'the word Lens has left the interface');
    await shot(page, 'workspace');

    // "/" opens search; it finds settings by name and goes to them on Enter.
    await page.locator('main').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('/');
    const palette = page.getByRole('dialog', { name: 'Search' });
    await palette.getByRole('combobox').fill('seats');
    await palette.getByRole('option', { name: /Settings › People › Seats/ }).waitFor();
    await shot(page, 'search');
    await palette.getByRole('combobox').press('Enter');
    await page.waitForURL(`${origin}/settings/seats/`);
    assert.equal(await palette.isVisible(), false);
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Seats' }).waitFor();

    // The + menu: everything that can be made, grouped.
    await page.getByRole('button', { name: 'New', exact: true }).click();
    const create = page.getByRole('dialog', { name: 'Create' });
    for (const group of ['Connect', 'Model', 'Analyse', 'Build and operate', 'Files and storage', 'People and help']) {
      await create.getByRole('heading', { name: group }).waitFor();
    }
    await shot(page, 'create');
    await create.getByRole('link', { name: /Invitation/ }).click();
    await page.waitForURL(`${origin}/settings/people/?new=1`);

    // Notifications and help open from the header.
    await page.getByRole('button', { name: /^Notifications/ }).click();
    await page.getByRole('dialog', { name: 'Notifications' }).getByText('You are up to date').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Help centre' }).click();
    const help = page.getByRole('dialog', { name: 'Help centre' });
    await help.getByRole('heading', { name: /About this page: Settings › People › Members and invitations/ }).waitFor();
    await help.getByRole('heading', { name: 'Keyboard shortcuts' }).waitFor();
    await shot(page, 'help');
    await page.keyboard.press('Escape');

    // An old address goes to the section that holds it now.
    await page.goto(`${origin}/governance/?tab=crons`);
    await page.waitForURL(`${origin}/governance/crons/`);

    // The sidebar's collapsed state is the person's, kept across visits.
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/v1/workspace/preferences') && r.request().method() === 'PATCH'),
      page.getByRole('button', { name: 'Collapse the sidebar' }).click(),
    ]);
    await page.reload();
    await page.getByRole('button', { name: 'Expand the sidebar' }).waitFor();
    await shot(page, 'collapsed');
    await page.getByRole('button', { name: 'Expand the sidebar' }).click();

    // The profile menu names the person; signing out ends the session.
    await page.getByRole('button', { name: /Your account: Root Admin/ }).click();
    await page.getByText('root@acme.example').waitFor();
    await shot(page, 'profile');
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL(`${origin}/sign-in/`);
    await page.goto(`${origin}/`);
    await page.waitForURL(/\/sign-in\/$/);
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('Home is the briefing, five sections in fixed order; the account pages say who the person is and how they sign in', async () => {
    const page = await open();
    await page.goto(`${origin}/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.getByRole('heading', { name: /^Good (morning|afternoon|evening), Root$/ }).waitFor();
    await page.getByText(/^(Nothing waits on you|Welcome to Silo)/).first().waitFor();
    // Home, rebuilt 8 Dec 2026: a box to ask Silo (searching is the header's); what needs the person beside the organisation
    // (its setup steps until it is set up, then its measures or figures) and its systems; then where they left off.
    await page.getByRole('textbox', { name: 'Ask Silo a question' }).waitFor();
    // An organisation not yet set up, with nothing waiting: its steps are the main part, its figures beside them.
    await page.getByRole('heading', { name: /^(Needs you|Set up Silo)/ }).first().waitFor();
    await page.getByRole('heading', { name: /^(Your organisation at a glance|Measures|Set up Silo)$/ }).first().waitFor();
    assert.equal(await page.getByText(/Could not read/).count(), 0, 'every source answered');
    // Where the person left off: their recent questions, apps and dashboard (the areas are the sidebar's alone).
    const quick = page.getByRole('tablist', { name: 'Continue where you left off' });
    await quick.getByRole('tab', { name: 'Apps' }).click();
    await page.locator('#quick-panel').getByText(/No apps yet|Starred/).first().waitFor();
    await quick.getByRole('tab', { name: 'Dashboard' }).click();
    await page.locator('#quick-panel').getByText(/Nothing on your dashboard/).first().waitFor();
    await quick.getByRole('tab', { name: 'Recent' }).click();
    await page.locator('#quick-panel').getByRole('link', { name: 'Ask a question' }).waitFor();
    await shot(page, 'home');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'home-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    await page.getByRole('button', { name: /^Your account/ }).click();
    await page.getByRole('menuitem', { name: 'Security' }).click();
    await page.waitForURL(`${origin}/account/security/`);
    await page.getByRole('heading', { name: 'Second factors' }).waitFor();
    await page.getByRole('heading', { name: 'Linked identities' }).waitFor();
    await shot(page, 'account-security');
    await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Profile' }).click();
    await page.getByText('root@acme.example').waitFor();
    await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Organisations' }).click();
    const acme = page.getByRole('table', { name: 'Organisations' }).getByRole('row').filter({ hasText: 'acme' });
    assert.match(await acme.innerText(), /Signed in/);
    await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Allowance' }).click();
    // This cell runs no metering service: the page states the failure rather than showing nothing.
    await page.getByRole('heading', { name: 'Allowance', level: 1 }).waitFor();
    await page.getByText(/This period runs from|could not be loaded|could not be reached|went wrong/).first().waitFor();
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('support: a ticket raised from the header, values warned of before sending, answered and closed by its raiser', async () => {
    const page = await open();
    await page.goto(`${origin}/connect/connections/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/connect/connections/`);
    await page.getByRole('button', { name: /^Contact support/ }).click();
    const panel = page.getByRole('dialog', { name: 'Contact support' });
    await panel.getByRole('button', { name: 'New ticket' }).click();
    await panel.getByLabel('Subject').fill('The CRM connection will not test');
    const body = panel.getByLabel('What happened, and what did you expect?');
    await body.fill('It fails for jo.bloggs@example.com since this morning');
    await panel.getByText(/This looks like it holds an email address/).waitFor();
    assert.equal(await panel.getByRole('button', { name: 'Send to Silo support' }).getAttribute('aria-disabled'), 'true', 'nothing that looks like a value is sent');
    await body.fill('Testing the CRM connection fails each time since this morning; I expected it to pass as it did yesterday.');
    await panel.getByText('Say it was raised from Connections').waitFor();
    await shot(page, 'ticket-new');
    await panel.getByRole('button', { name: 'Send to Silo support' }).click();
    await panel.getByRole('heading', { name: 'The CRM connection will not test' }).waitFor();
    await panel.getByText('With Silo support').waitFor();
    await panel.getByLabel('Add to the ticket').fill('It also fails for the write class.');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await panel.getByText('It also fails for the write class.').waitFor();
    await shot(page, 'ticket-thread');
    await panel.getByRole('link', { name: 'Open full page' }).click();
    await page.waitForURL(/\/support\/\?ticket=/);
    await page.getByRole('button', { name: 'Close the ticket' }).click();
    await page.getByRole('dialog', { name: 'Close this ticket?' }).getByRole('button', { name: 'Close it' }).click();
    await page.getByText('This ticket is closed.').waitFor();
    await page.getByRole('tab', { name: 'Resolved and closed' }).click();
    await page.getByRole('button', { name: /The CRM connection will not test/ }).waitFor();
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('before sign-in: a password reset from its emailed link; an invitation accepted from its link; sign-up names the organisation', async () => {
    await cell.member('pat@acme.example', 'Member');
    const page = await open();
    const target = { baseUrl: origin, organisation: { name: 'Acme', slug: 'acme' } };

    // ENG-761: the address first, as Microsoft's sign-in; "Can't access your account?" carries it to the reset, which asks
    // for nothing else. Asking says the same whoever asks; the link it emails changes the password once.
    await page.goto(`${origin}/sign-in/`);
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await page.getByRole('button', { name: 'Sign-in options' }).waitFor();
    await shot(page, 'entry-sign-in');
    await page.getByLabel('Email').fill('pat@acme.example');
    await page.getByRole('link', { name: 'Can\'t access your account?' }).click();
    await page.waitForURL(/\/reset-password\/\?email=/);
    assert.equal(await page.getByLabel('Email').inputValue(), 'pat@acme.example', 'the address is carried over');
    assert.equal(await page.getByLabel('Organisation').count(), 0, 'no organisation asked');
    await page.getByRole('button', { name: 'Email me a link' }).click();
    await page.getByRole('heading', { name: 'Check your email' }).waitFor();
    const reset = cell.emailed.resets.findLast((r) => r.email === 'pat@acme.example');
    assert.ok(reset, 'a reset was sent');
    await page.goto(link(target, 'reset-password', reset.token));
    await page.getByRole('heading', { name: 'Choose a new password' }).waitFor();
    assert.equal(new URL(page.url()).hash, '', 'the token is cleared from the address once read');
    await page.getByLabel('New password', { exact: true }).fill('a much longer passphrase 2026');
    await page.getByLabel('The same again', { exact: true }).fill('a much longer passphrase 2026');
    await shot(page, 'entry-reset');
    await page.getByRole('button', { name: 'Change my password' }).click();
    await page.getByRole('heading', { name: 'Your password is changed' }).waitFor();
    await page.getByRole('link', { name: 'Sign in' }).first().click();
    await page.getByLabel('Email').waitFor();
    // The password step shows who is signing in, with a way back to change it.
    await page.getByLabel('Email').fill('pat@acme.example');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('heading', { name: 'Enter password' }).waitFor();
    await page.getByRole('button', { name: 'Back, to change pat@acme.example' }).waitFor();
    await shot(page, 'entry-password');
    await page.getByRole('button', { name: 'Back, to change pat@acme.example' }).click();
    await signIn(page, 'pat@acme.example', 'a much longer passphrase 2026');
    await page.getByRole('heading', { name: /^Good (morning|afternoon|evening), New$/ }).waitFor();
    await page.getByRole('button', { name: /^Your account/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL(`${origin}/sign-in/`);

    // An invitation's link: a name and a password, and the person is in.
    const token = await cell.invite('ivy@acme.example', 'Member');
    await page.goto(link(target, 'accept-invitation', token));
    // ENG-781: the page says what the invitation is: the organisation by name, who invited them and as what.
    await page.getByRole('heading', { name: /^Join .+ on Silo$/ }).waitFor();
    await page.getByText(/invited (you )?to join .+ as .*Member/).first().waitFor();
    await page.getByLabel('First name').fill('Ivy');
    await page.getByLabel('Last name').fill('Invited');
    await page.getByLabel('Password').fill(PASSWORD);
    await shot(page, 'entry-invitation');
    await page.getByRole('button', { name: 'Join' }).click();
    await page.getByRole('heading', { name: /^Good (morning|afternoon|evening), Ivy$/ }).waitFor();
    await page.getByRole('button', { name: /^Your account/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL(`${origin}/sign-in/`);

    // A link without its token says so, rather than failing later.
    await page.goto(`${origin}/accept-invitation/?organisation=acme`);
    await page.getByRole('heading', { name: 'This invitation link is incomplete' }).waitFor();

    // ENG-761: creating an organisation in the sign-in's cards, one thing a card as Microsoft's account creation: the work
    // email; the person's name, the address at the top with a way back; the organisation's names, the short name following
    // the name until the person edits it; then the plan, the earlier answers to change, keeping everything else entered.
    await page.goto(`${origin}/sign-up/`);
    await page.getByRole('heading', { name: 'Create your Silo organisation' }).waitFor();
    await shot(page, 'entry-sign-up');
    await page.getByLabel('Your work email', { exact: true }).fill('founder@northwind.example');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('heading', { name: 'What\'s your name?' }).waitFor();
    await page.getByRole('button', { name: 'Back, to change founder@northwind.example' }).waitFor();
    await page.getByLabel('First name').fill('Fay');
    await page.getByLabel('Last name').fill('Founder');
    await page.getByLabel('Job title (optional)').fill('Head of Operations');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('heading', { name: 'Name your organisation' }).waitFor();
    await page.getByLabel('Organisation name').fill('Northwind Water Ltd');
    assert.equal(await page.getByLabel('Short name').inputValue(), 'northwind-water-ltd');
    assert.equal(await page.getByLabel('Time zone').count(), 0, 'the time zone is the browser\'s; Settings › Calendar sets the rest');
    await page.getByText('…?organisation=northwind-water-ltd').waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('heading', { name: 'Choose a plan' }).waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Professional', exact: true }).isChecked(), true, 'the recommended plan to start from');
    assert.equal(await page.getByLabel('Users').inputValue(), '1', 'one user to start (ENG-771)');
    // ENG-771: the walkthrough is offered only where this build has the video.
    const hasWalkthrough = existsSync(new URL('../public/walkthrough/silo-walkthrough.webm', import.meta.url));
    assert.equal(await page.getByRole('button', { name: 'Watch a video walkthrough' }).count(), hasWalkthrough ? 1 : 0);
    // Plans are priced per user a month and paid yearly (ENG-744): Business for eight users, £350 × 12 × 8.
    await page.getByRole('radio', { name: 'Business', exact: true }).check();
    await page.getByLabel('Users').fill('8');
    await page.getByText('Total a year').waitFor();
    await page.getByRole('cell', { name: '£33,600.00 + VAT' }).waitFor();
    await page.getByText('Pay £33,600.00 + VAT for the year by card at checkout.').waitFor();
    const answer = (text: string) => page.locator('dd').filter({ hasText: new RegExp(`^${text}$`) });
    await answer('Fay Founder, Head of Operations').waitFor();
    await answer('founder@northwind.example').waitFor();
    await answer('northwind-water-ltd').waitFor();
    await shot(page, 'entry-sign-up-plan');
    await page.getByRole('button', { name: 'Change your organisation' }).click();
    assert.equal(await page.getByLabel('Organisation name').inputValue(), 'Northwind Water Ltd', 'what was entered is kept');
    await page.getByLabel('Short name').fill('northwind');
    await page.getByRole('button', { name: 'Next' }).click();
    await answer('northwind').waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Business', exact: true }).isChecked(), true, 'the plan chosen is kept');
    assert.equal(await page.getByLabel('Users').inputValue(), '8', 'and its users');
    await page.getByRole('button', { name: 'Send confirmation link' }).waitFor();

    // A pilot instead (ENG-772): two months at £200 per user a month for the users chosen, paid by invoice with a purchase order.
    await page.getByRole('radio', { name: 'Pilot', exact: true }).check();
    assert.equal(await page.getByLabel('Users').inputValue(), '8', 'a pilot is for the users chosen');
    await page.getByText('After it ends').waitFor();
    await page.locator('dd').filter({ hasText: '£3,200 + VAT for 8 users, paid up front' }).waitFor();
    await page.getByLabel('Invoice', { exact: true }).check();
    await page.getByLabel('Purchase order (optional)').fill('PO-4471');
    await page.getByText('Your pilot starts at once and runs 2 months. Its invoice, £3,200 + VAT, is emailed to you with 30 days to pay.').waitFor();
    await shot(page, 'entry-sign-up-pilot');

    // ENG-771: a pilot arranged with Silo is asked for, at its fixed price, never presented as free.
    await page.getByRole('button', { name: 'Request a pilot' }).click();
    await page.getByRole('heading', { name: 'Request a pilot' }).waitFor();
    await page.locator('dd').filter({ hasText: '£7,500 + VAT, fixed' }).waitFor();
    await page.getByLabel('What would you like the pilot to show? (optional)').fill('Our pump stations and work orders.');
    await page.getByRole('button', { name: 'Send pilot request' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send confirmation link' }).count(), 0);
    await shot(page, 'entry-sign-up-pilot-request');
    await page.getByRole('button', { name: 'Back to the plans' }).click();
    await page.getByRole('heading', { name: 'Choose a plan' }).waitFor();

    // Enterprise is an enquiry, not a purchase: the same card asks what they need and sends it to Silo.
    await page.getByRole('radio', { name: 'Enterprise', exact: true }).check();
    await page.getByLabel('People who would use Silo (optional)').fill('40');
    await page.getByLabel('UK sovereign hosting').check();
    await page.getByRole('button', { name: 'Send enquiry' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send confirmation link' }).count(), 0);
    await shot(page, 'entry-sign-up-enterprise');
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('a plan sent to the person who approves the purchase: confirmed, approved with a change, the one who asked invited (ENG-771)', async () => {
    const page = await open();
    await page.goto(`${origin}/sign-up/`);
    await page.getByLabel('Your work email', { exact: true }).fill('eli@juniper.example');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('First name').fill('Eli');
    await page.getByLabel('Last name').fill('Engineer');
    await page.getByLabel('Job title (optional)').fill('Data engineer');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('Organisation name').fill('Juniper Labs');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('heading', { name: 'Choose a plan' }).waitFor();
    await page.getByLabel('Users').fill('2');
    await page.getByLabel('Someone else', { exact: true }).check();
    await page.getByLabel('Their first name').fill('Dana');
    await page.getByLabel('Their last name').fill('Approver');
    await page.getByLabel('Their work email').fill('eli@juniper.example');
    await page.getByText('Name someone other than yourself', { exact: false }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send for approval' }).isDisabled(), true);
    await page.getByLabel('Their work email').fill('dana@juniper.example');
    await page.getByLabel('A note to them (optional)').fill('Two of us want to try it on the plant data.');
    await page.getByText('Opening it sends the plan to Dana Approver, who has 7 days to approve or decline it', { exact: false }).waitFor();
    await shot(page, 'entry-sign-up-approver');
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await page.getByText('Nothing goes to Dana Approver until you open it.').waitFor();

    // The one who asked confirms their address, which sends it.
    const asked = cell.emailed.signups.findLast((l) => l.email === 'eli@juniper.example')!;
    await page.goto(`${origin}/sign-up/complete/#token=${encodeURIComponent(asked.token)}`);
    await page.getByRole('heading', { name: 'Send to Dana Approver for approval' }).waitFor();
    await page.locator('dd').filter({ hasText: 'dana@juniper.example' }).waitFor();
    await shot(page, 'entry-sign-up-send-for-approval');
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await page.getByRole('heading', { name: 'Sent to Dana Approver' }).waitFor();

    // The approver: who asked and why, the plan changed to Business for four, then approved with a new password.
    const theirs = cell.emailed.signups.findLast((l) => l.email === 'dana@juniper.example')!;
    assert.equal(theirs.purpose, 'approve');
    // Their own email, so a page of its own (the same page with only another #token would not load again).
    await page.goto('about:blank');
    await page.goto(`${origin}/sign-up/complete/#token=${encodeURIComponent(theirs.token)}`);
    await page.getByRole('heading', { name: 'Approve Silo for Juniper Labs' }).waitFor();
    await page.getByText('Eli Engineer (Data engineer, eli@juniper.example) asks you to approve this purchase.', { exact: false }).waitFor();
    await page.locator('dd').filter({ hasText: 'Two of us want to try it on the plant data.' }).waitFor();
    await page.getByRole('button', { name: 'Decline' }).click();
    await page.getByLabel('Why are you declining? (optional)').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Change the plan' }).click();
    assert.equal(await page.getByRole('radio', { name: 'Enterprise', exact: true }).count(), 0, 'an approver buys a plan or a pilot here');
    await page.getByRole('radio', { name: 'Business', exact: true }).check();
    await page.getByLabel('Users').fill('4');
    await page.getByText('You pay £16,800.00 + VAT for the year by card at checkout.').waitFor();
    assert.equal(await page.getByLabel('Your first name').inputValue(), 'Dana', 'their name as the one who asked gave it');
    await page.getByLabel('Choose a password').fill('a long passphrase for Juniper 2027');
    await shot(page, 'entry-sign-up-approve');
    await page.getByRole('button', { name: 'Approve and create organisation' }).click();
    await page.waitForURL(`${origin}/`);
    const { rows: [org] } = await cell.migrate.query(`select id, plan from iam.organisations where slug = 'juniper-labs'`);
    assert.equal(org.plan, 'business', 'on the plan the approver chose');
    const { rows: [invited] } = await cell.migrate.query(
      `select i.email, r.name from iam.invitations i join iam.roles r on r.id = i.role_id where i.organisation_id = $1`, [org.id]);
    assert.deepEqual([invited.email, invited.name], ['eli@juniper.example', 'Admin']);
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('a contract organisation\'s first administrator sets it up from the link Silo sent (ENG-747)', async () => {
    // As the staff console makes it: an organisation with no members, and its link.
    const operator = uuidv7();
    await cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, 'Sam Staff', 'sc', true, false, 'active')`, [operator, `sub-${operator}`]);
    const staffClient = cell.client('admin-portal');
    const made = await staffClient.call(createContractOrganisation, { body: { name: 'Harbour Freight', slug: 'harbour-freight', timeZone: 'Europe/London' } },
      { request: { operatorId: operator }, correlationId: uuidv7() });
    const issued = await staffClient.call(issueOrganisationClaim, {}, { request: { organisationId: made.id, operatorId: operator }, correlationId: uuidv7() });
    const token = new URLSearchParams(new URL(issued.url).hash.slice(1)).get('token')!;

    const page = await open();
    await page.goto(`${origin}/claim/#token=${token}`);
    await page.getByRole('heading', { name: 'Set up your organisation' }).waitFor();
    await page.getByText('You are setting up Harbour Freight on Silo, as its first administrator.', { exact: false }).waitFor();
    assert.equal(await page.getByLabel('Organisation name').inputValue(), 'Harbour Freight');
    assert.equal(page.url(), `${origin}/claim/`, 'the token is taken out of the address');
    await page.getByLabel('Organisation name').fill('Harbour Freight Ltd');
    await page.getByLabel('First name').fill('Hana');
    await page.getByLabel('Last name').fill('Admin');
    await page.getByLabel('Your work email').fill('hana@harbour.example');
    await page.getByLabel('Password').fill('a long passphrase for Harbour 2027');
    await shot(page, 'entry-claim');
    await page.getByRole('button', { name: 'Set up and sign in' }).click();
    await page.waitForURL(`${origin}/`);
    const { rows: [org] } = await cell.migrate.query(
      `select o.name, (select count(*)::int from iam.memberships m where m.organisation_id = o.id and m.status = 'active') as members from iam.organisations o where o.id = $1`, [made.id]);
    assert.deepEqual([org.name, org.members], ['Harbour Freight Ltd', 1]);

    // Used, the link says so.
    await page.context().clearCookies();
    await page.goto(`${origin}/claim/#token=${token}`);
    await page.getByRole('heading', { name: 'This link cannot be used' }).waitFor();
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('shortcuts down the right, kept with the account; Ask from anywhere, floating or docked (D345); a page beside (D346)', async () => {
    await cell.member('sam@acme.example', 'Member');
    const page = await open();
    await page.goto(`${origin}/notifications/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'sam@acme.example');
    await page.waitForURL(`${origin}/notifications/`);
    // Neither the window nor the frame ever scrolls, however long the page: only its column does. What a screen reader
    // reads but the eye does not, far down a long page, once made the window taller than the frame (the whole frame
    // scrolled away past its foot); then made the frame scrollable (focusing a hidden file input slid it all up).
    await page.locator('main').getByRole('heading', { level: 1 }).waitFor();
    const past = await page.evaluate(() => {
      const main = document.getElementById('main')!;
      const around: Element[] = [];
      for (let a = main.parentElement; a !== null; a = a.parentElement) around.push(a);
      // A long block (its own height: the column is a flex column, where it would otherwise shrink to fit), with a
      // hidden label and a hidden file input at its foot, as they sit in the last row of a long list.
      const long = document.createElement('div');
      long.style.flex = 'none';
      const rows = document.createElement('div');
      rows.style.height = '4000px';
      const label = document.createElement('span');
      label.className = 'visually-hidden';
      label.textContent = 'Far down';
      const input = document.createElement('input');
      input.type = 'file';
      input.className = 'visually-hidden';
      input.setAttribute('aria-label', 'A file far down');
      long.append(rows, label, input);
      main.append(long);
      const root = document.scrollingElement!;
      const over = {
        down: root.scrollHeight - root.clientHeight, across: root.scrollWidth - root.clientWidth,
        column: main.scrollHeight > main.clientHeight,
        // What holds the column (the frame and its rows) is never a scroller, not even a hidden one.
        scrollersAround: around.filter((a) => a !== document.documentElement && /(auto|scroll|hidden)/.test(getComputedStyle(a).overflowY)).length,
        focused: { aroundScrolled: 0, column: false },
      };
      input.focus();
      over.focused = { aroundScrolled: around.filter((a) => a.scrollTop !== 0).length, column: main.scrollTop > 0 };
      long.remove();
      main.scrollTop = 0;
      return over;
    });
    assert.deepEqual(past, { down: 0, across: 0, column: true, scrollersAround: 0, focused: { aroundScrolled: 0, column: true } },
      'the column scrolls, to a hidden field focused far down it too; the window and the frame never do');
    const rail = page.getByRole('navigation', { name: 'Your shortcuts' });
    await rail.getByRole('button', { name: 'Keep this page as a shortcut' }).click();
    const keep = page.getByRole('dialog', { name: 'Keep this page as a shortcut' });
    await keep.getByLabel('Name').fill('My notices');
    await keep.getByRole('button', { name: 'Keep it' }).click();
    await rail.getByRole('link', { name: 'My notices' }).waitFor();
    await rail.getByRole('button', { name: 'Open the shortcuts' }).click();
    await rail.getByRole('link', { name: 'My notices' }).waitFor();
    await shot(page, 'shortcuts');

    // Ask: the floating button opens an island; docked, it sits beside the page; floated again, an island.
    await page.getByRole('button', { name: 'Ask (Ctrl J)' }).click();
    const ask = page.getByRole('complementary', { name: 'Ask' });
    await ask.getByLabel('Your question').waitFor();
    await shot(page, 'ask-island');
    await ask.getByRole('button', { name: 'Dock to the side' }).click();
    await page.getByRole('complementary', { name: 'Ask' }).getByRole('button', { name: 'Float as an island' }).waitFor();
    await page.getByRole('complementary', { name: 'Ask' }).getByRole('button', { name: 'Float as an island' }).click();
    await page.getByRole('complementary', { name: 'Ask' }).getByRole('button', { name: 'Dock to the side' }).waitFor();
    await page.getByRole('complementary', { name: 'Ask' }).getByRole('button', { name: /^Close Ask/ }).click();
    await page.getByRole('button', { name: 'Ask (Ctrl J)' }).waitFor();

    // Split screen (D346): a shortcut opened beside the page, shown alone (no sidebar, header or
    // rail of its own), then closed; then an area opened beside from the header.
    await rail.getByRole('link', { name: 'My notices' }).hover();
    await rail.getByRole('button', { name: 'Open My notices beside this page' }).click();
    const beside = page.getByRole('region', { name: /^Beside: / });
    await beside.waitFor();
    const pane = page.frameLocator('iframe[title^="Beside"]');
    await pane.locator('main h1').first().waitFor();
    assert.equal(await pane.getByRole('navigation', { name: 'Main' }).count(), 0, 'the page beside has no sidebar');
    assert.equal(await pane.getByRole('navigation', { name: 'Your shortcuts' }).count(), 0, 'nor shortcuts');
    await page.getByRole('separator', { name: 'Share the width between the two pages' }).waitFor();
    await shot(page, 'split');
    await page.getByRole('banner').getByRole('button', { name: /^Split screen is on/ }).click();
    await beside.waitFor({ state: 'detached' });
    await page.getByRole('banner').getByRole('button', { name: /^Split screen: open a page/ }).click();
    await page.getByRole('dialog', { name: 'Open a page beside this one' }).getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('region', { name: /^Beside: / }).waitFor();
    await page.getByRole('region', { name: /^Beside: / }).getByRole('button', { name: 'Close the page beside' }).click();
    await page.getByRole('region', { name: /^Beside: / }).waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  test('what the person may not use is not listed; reached directly, it says so once, in words, never a code (ENG-780)', async () => {
    await cell.member('mia@acme.example', 'Member');
    const page = await open();
    await page.goto(`${origin}/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'mia@acme.example');
    await page.getByRole('heading', { name: /^Good (morning|afternoon|evening), New$/ }).waitFor({ timeout: 10_000 }).catch(async (error: unknown) => {
      await shot(page, 'member-failed');
      throw new Error(`${String(error)}\n${problems.join('\n')}\n${(await page.locator('main').textContent()) ?? ''}`);
    });
    const nav = page.getByRole('navigation', { name: 'Main' });
    await shot(page, 'member-sidebar');
    assert.equal(await nav.getByText('Scenarios', { exact: true }).count(), 0, 'an area the person may not use is not listed');
    await page.getByRole('button', { name: 'New', exact: true }).click();
    const create = page.getByRole('dialog', { name: 'Create' });
    await create.getByRole('heading').first().waitFor();
    assert.equal(await create.getByText('Invitation', { exact: true }).count(), 0, 'nor is what they may not make');
    await shot(page, 'member-create');
    await page.keyboard.press('Escape');
    await page.goto(`${origin}/scenarios/list/`);
    const refused = page.locator('[data-page-refused]');
    await refused.getByRole('heading', { name: 'Scenarios is not part of your role' }).waitFor();
    const said = (await refused.textContent()) ?? '';
    assert.doesNotMatch(said, /\b[a-z_]+\.[a-z_]+(\.[a-z_]+)?\b/, 'no permission code');
    assert.match(said, /Ask .+/, 'it says whom to ask');
    assert.deepEqual(problems, []);
    await page.context().close();
  });
});
