// Governance in a real browser (spec 33.2, 43, 44, 46; W6), on the write-back cell: Contacts in a
// CRM that takes writes. One admin proposes a change; another finds it waiting, sees each field
// before and after, and approves exactly that diff; the change runs and is verified; its receipt
// opens and a revert is proposed as a change of its own. The audit log lists each use of a
// stored credential and walks the hash chain. No script or style is blocked anywhere.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { proposeActionType, publishActionTypeVersion } from '../../server/src/contracts/actions/actionType.contract.ts';
import { getMutation, proposeMutation } from '../../server/src/contracts/actions/mutation.contract.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { createAuditService } from '../../server/src/routes/audit/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { service as revertService } from '../../server/src/routes/revert/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { LOCAL } from '../../server/tests/infra/services.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from '../../server/tests/services/writeback.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let wb: WritebackCell;
let browser: Browser;
let origin: string;
let page: Page;
let mutationId: string;
let irreversibleId: string;
const problems: string[] = [];

describe('Governance in a browser (spec 33.2)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    wb = await createWritebackCell({
      // D347: the CRM deletes but cannot create, so a deleted contact cannot be recreated.
      noCreate: true,
      start: async (cell) => {
        const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
        await cell.start(createActionsService(), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
        await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort) });
        await cell.start(revertService, 'revert', 'test_app');
        await cell.start(createAuditService({ consumer: `governance-${uuidv7().slice(-8)}` }), 'audit', 'test_audit_service' as never,
          { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl });
        // The shell's rail and preferences; the rail asks whether a Silo is enabled.
        await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
          { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
        await cell.start(createWorkspaceService(), 'workspace', 'test_app');
        // The vocabulary an Action type's version is written over (walkthrough, 6 Dec 2026).
        await cell.start(compileService, 'compile', 'test_app');
        await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
      },
    });
    const approver = await wb.cell.member('approver@acme.example', 'Super admin');
    await wb.grant(approver.membershipId, wb.restConnection, 'write');
    await wb.enableWrites(wb.restConnection);
    const keyed = () => ({ ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });
    const type = await wb.gateway.call(proposeActionType, { body: { apiName: 'set_score', displayName: 'Set score', owningScopeId: wb.cell.scopes['engineering']! } }, keyed());
    await wb.gateway.call(publishActionTypeVersion, {
      params: { actionTypeId: type.id },
      body: {
        ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.contactTypeId, properties: ['score'],
        parameters: [{ name: 'score', type: 'integer', required: true }], rules: [{ kind: 'set_property', property: 'score', value: { parameter: 'score' } }],
        permittedConnections: [wb.restConnection],
      },
    }, keyed());
    const proposed = await wb.gateway.call(proposeMutation, {
      body: { actionTypeId: type.id, parameters: { score: 77 }, objects: [{ connectionId: wb.restConnection, reference: 'c2' }] } as never,
    }, keyed());
    assert.equal(proposed.status, 'awaiting_approval');
    mutationId = proposed.id;
    // A second, behind it in the queue (the production UI, 4 Dec): it opens once the first is decided, and is rejected.
    const second = await wb.gateway.call(proposeMutation, {
      body: { actionTypeId: type.id, parameters: { score: 88 }, objects: [{ connectionId: wb.restConnection, reference: 'c3' }] } as never,
    }, keyed());
    assert.equal(second.status, 'awaiting_approval');
    const remove = await wb.gateway.call(proposeActionType, { body: { apiName: 'remove_contact', displayName: 'Remove contact', owningScopeId: wb.cell.scopes['engineering']! } }, keyed());
    await wb.gateway.call(publishActionTypeVersion, {
      params: { actionTypeId: remove.id },
      body: { ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.contactTypeId, rules: [{ kind: 'delete_object' }], permittedConnections: [wb.restConnection] },
    }, keyed());
    // Proposed by the person signed in: it cannot be undone, so it waits for them (D347).
    const forever = await wb.gateway.call(proposeMutation, {
      body: { actionTypeId: remove.id, objects: [{ connectionId: wb.restConnection, reference: 'c4' }] },
    }, { ...wb.cell.as(approver), idempotencyKey: uuidv7() });
    assert.equal(forever.status, 'previewed');
    irreversibleId = forever.id;

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/governance/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'approver@acme.example');
    await page.waitForURL(`${origin}/governance/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await wb?.close();
  });

  test('approvals are a queue: the first open, each field before and after; approving approves exactly what was read, and the next opens', async () => {
    await page.waitForURL(`${origin}/governance/approvals/`);
    const queue = page.getByRole('list', { name: 'Waiting, soonest to expire first' });
    const items = queue.getByRole('link');
    await items.nth(1).waitFor();
    assert.equal(await items.count(), 2);
    // UI polish, 8 Dec 2026: a change to one record names it by its reference, not "1 record of Contacts".
    await queue.getByText(/^Set score: /).first().waitFor();
    assert.equal(await queue.getByText(/^Set score: 1 record of /).count(), 0, 'one record is named, not counted');
    await queue.getByText('Score 20 → 77').waitFor();
    assert.match(await items.first().innerText(), /0 of 1 approvals/);
    assert.equal(await page.getByRole('tab', { name: /^For you/ }).getAttribute('aria-selected'), 'true');
    // The soonest to expire is open already, beside the list.
    const pane = page.getByRole('article', { name: 'Approval' });
    const diff = pane.getByRole('table', { name: 'What it writes' });
    await diff.waitFor();
    const row = diff.getByRole('row').filter({ hasText: 'c2' });
    // The field is named from the vocabulary, which may still be reading as the pane opens.
    await row.getByRole('cell', { name: 'Score', exact: true }).waitFor();
    const cells = await row.getByRole('cell').allInnerTexts();
    // Walkthrough, 6 Dec 2026: the change and the field in words, not "update partial" and "score".
    assert.deepEqual(cells.slice(-4), ['Change', 'Score', '20', '77'], cells.join(' | '));
    await shot(page, 'governance-approval');
    if (process.env['SCREENSHOTS_DIR'] !== undefined) {
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 760, height: 900 });
      await page.waitForTimeout(1000);
      await shot(page, 'governance-approval-narrow');
      await page.setViewportSize(size);
      await page.waitForTimeout(500);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(500);
      await shot(page, 'governance-approval-1440');
      await page.setViewportSize(size);
      await page.waitForTimeout(500);
    }
    await pane.getByRole('button', { name: 'Approve what you read' }).click();
    await page.getByText(/^Approved/).first().waitFor();
    // The next opens on its own; it is rejected, with a comment, and nothing waits.
    await pane.getByRole('table', { name: 'What it writes' }).getByRole('row').filter({ hasText: 'c3' }).waitFor();
    assert.equal(await items.count(), 1, 'the one decided has left the queue');
    await queue.getByText('Score 30 → 88').waitFor();
    await shot(page, 'governance-approval-next');
    await pane.getByLabel('Comment (optional)').fill('Not this quarter');
    await pane.getByRole('button', { name: 'Reject', exact: true }).click();
    await page.getByRole('dialog', { name: 'Reject it?' }).getByRole('button', { name: 'Reject', exact: true }).click();
    await page.getByText('Nothing else waits for you').waitFor();
    await page.getByText('Nothing waits for you.').waitFor();
    await shot(page, 'governance-approval-clear');
    for (let i = 0; i < 100; i++) {
      const m = await wb.gateway.call(getMutation, { params: { mutationId } }, wb.cell.as(wb.root));
      if (m.completedAt !== null) { assert.equal(m.status, 'completed'); break; }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(wb.contacts.get('c2')!.properties.score, 77, 'the CRM holds the approved value');
    assert.equal(wb.contacts.get('c3')!.properties.score, 30, 'the rejected change wrote nothing');
    assert.deepEqual(problems, []);
  });

  test('the change, verified, with its receipt; a revert is prepared as its own change', async () => {
    // Approvals is an area of its own (the production UI, 3 Dec): back to Governance from the sidebar.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Governance', exact: true }).click();
    await page.waitForURL(/\/governance\/changes\//);
    const done = page.getByRole('table', { name: 'Changes' }).getByRole('row').filter({ hasText: 'Done and verified' });
    await done.waitFor();
    await done.getByRole('link').first().click();
    const change = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /1 record of/ }) });
    await change.getByText(/1 the same, 0 different, 0 failed/).waitFor();
    await change.getByRole('button', { name: 'Open its receipt' }).click();
    const receipt = page.getByRole('dialog', { name: 'Receipt' });
    await receipt.getByText('Document hash').waitFor();
    await receipt.getByText('It can still be undone').waitFor();
    // Walkthrough, 6 Dec 2026: its summary in words, not JSON; the JSON stays folded under the whole receipt.
    await receipt.getByText(/1 record: 1 read back the same/).waitFor();
    assert.equal(await receipt.locator('pre:visible').count(), 0, 'no JSON in its summary: the whole receipt is folded');
    await receipt.getByRole('button', { name: 'Revert it' }).click();
    await page.getByRole('dialog', { name: 'Revert this change' }).getByRole('button', { name: 'Prepare the revert' }).click();
    await page.getByText(/^Revert prepared/).first().waitFor();
    await receipt.getByRole('link', { name: 'The revert\'s own change' }).waitFor();
    await shot(page, 'governance-revert');
    // Walkthrough, 6 Dec 2026: in Approvals a revert reads as an undo, not as the Action it undoes.
    await page.goto(`${origin}/governance/approvals/?view=asked`);
    await page.getByText(/^Undo .*: \S/).first().waitFor();
    assert.deepEqual(problems, []);
  });

  test('a change that cannot be undone says why, and is proposed only once its proposer ticks that they understand (D347)', async () => {
    await page.goto(`${origin}/governance/changes/?change=${irreversibleId}`);
    const change = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /1 record of/ }) });
    await change.getByText('It cannot be undone', { exact: true }).waitFor();
    await change.getByText(/cannot be recreated: the connection declares no create/).waitFor();
    const propose = change.getByRole('button', { name: 'Propose it' });
    assert.equal(await propose.isDisabled(), true, 'not until they tick');
    await change.getByLabel('I understand this cannot be undone, and I want to propose it').check();
    await shot(page, 'governance-undo');
    await propose.click();
    await page.getByText('Proposed: it waits for approval').first().waitFor();
    const m = await wb.gateway.call(getMutation, { params: { mutationId: irreversibleId } }, wb.cell.as(wb.root));
    assert.equal(m.status, 'awaiting_approval');
    assert.deepEqual(m.undo, { status: 'impossible', confirmRequired: true, confirmed: true });
    assert.ok(wb.contacts.has('c4'), 'nothing is written until it is approved');
    assert.deepEqual(problems, []);
  });

  test('the audit log: each use of a stored secret, never the secret; the hash chain walked and stated', async () => {
    await page.goto(`${origin}/governance/audit/?tab=secrets`);
    const unwraps = page.getByRole('table', { name: 'Secrets opened' });
    await unwraps.waitFor();
    assert.ok(await unwraps.getByRole('row').filter({ hasText: 'Connection credential' }).count() >= 1);
    await page.getByRole('tab', { name: 'Integrity' }).click();
    await page.getByText('Intact', { exact: true }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('an old address lands on the section that holds it now', async () => {
    await page.goto(`${origin}/governance/?tab=crons`);
    await page.waitForURL(`${origin}/governance/crons/`);
    await page.getByRole('navigation', { name: 'Governance sections' }).getByRole('link', { name: 'Crons', exact: true }).waitFor();
    assert.equal(await page.getByRole('navigation', { name: 'Governance sections' }).getByRole('link', { name: 'Crons', exact: true }).getAttribute('aria-current'), 'page');
    await page.goto(`${origin}/governance/?tab=not-a-tab`);
    await page.waitForURL(`${origin}/governance/approvals/`);
    // Approvals is an area of its own (the production UI): marked in the sidebar.
    assert.equal(await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Approvals', exact: true }).getAttribute('aria-current'), 'page');
    assert.deepEqual(problems, []);
  });

  test('an Action type written in words: its owner offered, its changes picked, the one connection that writes ticked (walkthrough, 6 Dec 2026)', async () => {
    await page.goto(`${origin}/ontology/actions/?new=1`);
    const naming = page.getByRole('dialog', { name: 'Propose an Action type' });
    await naming.getByLabel('Name').fill('Flag a contact');
    // It offered no scope at all: it asked where the person held a permission that does not exist.
    await naming.getByLabel('Owned by').selectOption({ label: 'engineering' });
    await naming.getByRole('button', { name: 'Propose' }).click();
    const version = page.getByRole('dialog', { name: 'A new version of Flag a contact' });
    await version.getByLabel('On objects of').selectOption({ label: 'Contact' });
    await version.getByRole('button', { name: 'Add a parameter' }).click();
    await version.getByLabel('Parameter', { exact: true }).fill('address');
    await version.getByLabel('Property').first().selectOption({ label: 'Score' });
    await version.getByLabel('To', { exact: true }).first().selectOption('fixed');
    await version.getByLabel('Value', { exact: true }).fill('5');
    await version.getByRole('button', { name: 'Add a change' }).click();
    await version.getByLabel('Property').nth(1).selectOption({ label: 'Email' });
    await version.getByLabel('Given as').selectOption('address');
    assert.equal(await version.getByLabel('Rules (JSON)').count(), 0, 'no JSON unless asked for');
    assert.equal(await version.getByRole('checkbox', { name: 'Source' }).first().isChecked(), true, 'the one connection that writes contacts, ticked');
    await version.getByRole('button', { name: 'Publish this version' }).click();
    await page.getByText('Version 1 confirmed').waitFor();
    const detail = page.getByRole('dialog', { name: 'Flag a contact' });
    await detail.getByText('Set Score to 5').waitFor();
    await detail.getByText('Set Email to the address given').waitFor();
    assert.deepEqual(problems, []);
  });
});
