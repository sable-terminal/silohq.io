// The staff console with Google Workspace's kind of sign-in (D-50, ENG-750), in a real browser with Chrome's virtual
// security key: the staff identity provider says nothing of how the person signed in or which groups they are in, so
// the portal reads the groups from a stand-in of Google's directory and checks the security key itself.
//
// - Someone the portal does not know is shown their identity at the provider, to copy and pass on.
// - The first member of staff enters the code from the admin portal's script, registers their key, and is in, with the
//   directory's groups; the console lists Staff and Security keys.
// - On Staff they issue a colleague's enrolment code, shown once to copy; Security keys asks them to add a spare.
// - Signing in again, their key answers and the console opens.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createAdminPortalService } from '../../server/src/routes/admin-portal/index.route.ts';
import { issueKeyEnrolmentByScript } from '../../server/src/services/admin-portal/staffKeys.service.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { startFakeOidc, type FakeOidc } from '../../server/tests/services/sso.helper.ts';
import { buildStaffExport, freePort, launch, open, shot, skip, WEB_DIR } from './browser.helper.ts';

const CLIENT_ID = 'silo-staff-console';
const CLIENT_SECRET = randomBytes(24).toString('base64url');
const DOMAIN = 'silohq.example';
const GROUPS = { 'staff-admin@silohq.example': ['staff.manage', 'staff.review'], 'finance@silohq.example': ['contracts.manage'] };

let cell: ConnectCell;
let idp: FakeOidc;
let directory: Server;
let metadata: Server;
let browser: Browser;
let origin: string;
const problems: string[] = [];
const staff: Record<'tommy' | 'chris', string> = { tommy: uuidv7(), chris: uuidv7() };

const listen = (server: Server): Promise<number> => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

describe('staff sign-in with Google Workspace and the portal\'s own key check, in a browser (D-50)', { skip }, () => {
  before(async () => {
    await buildStaffExport();
    const port = await freePort();
    origin = `http://localhost:${port}`;
    cell = await createConnectCell();
    idp = await startFakeOidc(CLIENT_ID, CLIENT_SECRET);
    metadata = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'ya29.test', expires_in: 3599 }));
    });
    directory = createServer((req, res) => {
      const email = /member_key_id == '([^']+)'/.exec(new URL(req.url ?? '/', 'http://d').searchParams.get('query') ?? '')?.[1];
      const groups = email === `tommy@${DOMAIN}` ? ['staff-admin@silohq.example', 'finance@silohq.example'] : [];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ memberships: groups.map((id) => ({ groupKey: { id } })) }));
    });
    const [metadataPort, directoryPort] = [await listen(metadata), await listen(directory)];
    for (const [name, display] of [['tommy', 'Tommy Rowe'], ['chris', 'Chris Ops']] as const) {
      await cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident) values ($1, $2, $3, 'sc', true)`,
        [staff[name], `sub-${name}`, display]);
    }
    await cell.start(createAdminPortalService({ sweep: false }), 'admin-portal', 'test_app', {
      IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'), ADMIN_PORTAL_PUBLIC_ORIGIN: origin, ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
      ADMIN_PORTAL_PUBLIC_PORT: String(port), ADMIN_PORTAL_WEB_ROOT: path.join(WEB_DIR, 'staff', 'out'),
      ADMIN_PORTAL_IDP_ISSUER: idp.issuer, ADMIN_PORTAL_IDP_CLIENT_ID: CLIENT_ID, ADMIN_PORTAL_IDP_CLIENT_SECRET: CLIENT_SECRET,
      ADMIN_PORTAL_IDP_ALLOW_INSECURE: 'true', ADMIN_PORTAL_GROUP_CAPABILITIES: JSON.stringify(GROUPS),
      ADMIN_PORTAL_KEY_CHECK: 'portal', ADMIN_PORTAL_GROUPS_FROM: 'directory',
      ADMIN_PORTAL_DIRECTORY_URL: `http://127.0.0.1:${directoryPort}`, ADMIN_PORTAL_DIRECTORY_METADATA_HOST: `127.0.0.1:${metadataPort}`,
      ADMIN_PORTAL_DEVICE_CLAIMS: JSON.stringify({ hd: DOMAIN, email_verified: true }),
    });
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await idp?.close();
    await new Promise((resolve) => directory?.close(resolve));
    await new Promise((resolve) => metadata?.close(resolve));
  });

  /** A page with a security key plugged in: Chrome's virtual authenticator, touched whenever asked. */
  async function withKey(): Promise<Page> {
    const page = await open(browser, problems);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'usb', hasResidentKey: false, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
    return page;
  }

  /** Through the stand-in provider, answering as Google would: who and their email, nothing of how or which groups. */
  async function provider(page: Page, name: string): Promise<void> {
    await page.goto(`${origin}/`);
    await page.waitForURL(/\/sign-in\/\?next=%2F$/);
    idp.next = { claims: { sub: `sub-${name}`, email: `${name}@${DOMAIN}`, email_verified: true, hd: DOMAIN } };
    await page.getByRole('button', { name: 'Sign in with the staff identity provider' }).click();
  }

  let page: Page;

  test('someone the portal does not know is shown their identity to pass on', async () => {
    const stranger = await open(browser, problems);
    await provider(stranger, 'newcomer');
    await stranger.getByText('You are not a member of staff on this Silo yet').waitFor();
    await stranger.getByText('sub-newcomer', { exact: true }).waitFor();
    await stranger.getByRole('button', { name: 'Copy your identity' }).waitFor();
    await shot(stranger, 'staff-keys-unknown');
    await stranger.context().close();
    // The refusal is the sign-in's answer, not a fault in the page.
    problems.length = 0;
  });

  test('the first member of staff registers their key with the script\'s code and is in, with the directory\'s groups', async () => {
    const issued = await issueKeyEnrolmentByScript(cell.migrate, { idpSubject: 'sub-tommy', hours: 72, now: new Date() });
    page = await withKey();
    await provider(page, 'tommy');
    await page.getByRole('heading', { name: 'Set up your security key' }).waitFor();
    await page.getByLabel('Enrolment code').fill(issued.code);
    await shot(page, 'staff-keys-enrol');
    await page.getByRole('button', { name: 'Register my security key' }).click();
    await page.waitForURL(`${origin}/`);
    await page.getByRole('heading', { name: 'Organisations', level: 1 }).waitFor();
    const nav = page.getByRole('navigation', { name: 'Staff console' });
    await nav.getByRole('link', { name: 'Staff', exact: true }).waitFor();
    await nav.getByRole('link', { name: 'Security keys' }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('on Staff a colleague\'s enrolment code is issued and shown once; Security keys asks for a spare', async () => {
    await page.getByRole('navigation', { name: 'Staff console' }).getByRole('link', { name: 'Staff', exact: true }).click();
    await page.getByRole('heading', { name: 'Staff', level: 1 }).waitFor();
    const chris = page.getByRole('row').filter({ hasText: 'Chris Ops' });
    await chris.getByText('None yet: issue a code').waitFor();
    assert.equal(await page.getByRole('row').filter({ hasText: 'Tommy Rowe' }).getByRole('button', { name: 'Issue enrolment code' }).count(), 0, 'never for yourself');
    await chris.getByRole('button', { name: 'Issue enrolment code' }).click();
    const shown = page.getByRole('dialog', { name: 'Chris Ops\'s enrolment code' });
    const code = (await shown.getByTestId('enrolment-code').innerText()).trim();
    assert.match(code, /^[A-Z2-7]{5}(-[A-Z2-7]{5}){3}$/);
    await shot(page, 'staff-keys-code');
    await shown.getByRole('button', { name: 'Done' }).click();
    const { rows } = await cell.migrate.query('select issued_by from platform.operator_key_enrolments where operator_id = $1 and used_at is null and revoked_at is null', [staff.chris]);
    assert.equal(rows[0]?.issued_by, staff.tommy, 'issued by Tommy, kept on its row');

    await page.getByRole('navigation', { name: 'Staff console' }).getByRole('link', { name: 'Security keys' }).click();
    await page.getByRole('heading', { name: 'Your security keys', level: 1 }).waitFor();
    await page.getByRole('table', { name: 'Your security keys' }).getByText('Security key', { exact: true }).waitFor();
    await page.getByText('Next: add a spare key').waitFor();
    await shot(page, 'staff-keys-yours');
    assert.deepEqual(problems, []);
  });

  test('signing in again, the key answers and the console opens', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(/\/sign-in\//);
    await provider(page, 'tommy');
    await page.getByRole('heading', { name: 'Use your security key' }).waitFor();
    await page.getByRole('button', { name: 'Use my security key' }).click();
    await page.waitForURL(`${origin}/`);
    await page.getByRole('heading', { name: 'Organisations', level: 1 }).waitFor();
    assert.deepEqual(problems, []);
  });
});
