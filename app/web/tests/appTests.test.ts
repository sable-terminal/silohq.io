// ENG-628: generated apps operated in the cell's browser before delivery. Three apps over a CRM's contacts, each a
// list, the picked contact's view and one Action: one that works; one whose button was generated but never wired (a
// custom piece's plain button); one whose form proposes an Action that writes back what is there, so nothing entered
// is written. Each is operated as a test identity holding the roles under test, in a browser that reaches only this
// cell, through the same runner, identities and checks the assurance FDE uses. The working app passes, with its
// proposal kept a preview; the broken button is caught; the form that writes nothing is caught; an identity that should
// be refused sees the refusal. Afterwards the identities are gone and nothing they did can run.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startTestMembers } from '../../server/src/contracts/auth/testMembers.contract.ts';
import { proposeActionType, publishActionTypeVersion } from '../../server/src/contracts/actions/actionType.contract.ts';
import type { AppTest } from '../../server/src/contracts/fde-orchestrator/appTest.contract.ts';
import { getManifest } from '../../server/src/contracts/ontology/manifest.contract.ts';
import { grantConnection } from '../../server/src/contracts/policy/governance.contract.ts';
import { createApp, saveDraft } from '../../server/src/contracts/studio/app.contract.ts';
import { createBrowserRunner, type BrowserRunner } from '../../server/src/infra/browserRunner.infra.ts';
import type { ServiceClient } from '../../server/src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { service as executorService } from '../../server/src/routes/executor/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { service as plannerService } from '../../server/src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../server/src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../server/src/routes/resolution/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as studioService } from '../../server/src/routes/studio/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { runAppTests, type AppTestResult } from '../../server/src/services/fde-orchestrator/appTests.service.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from '../../server/tests/services/writeback.helper.ts';
import { buildExport, gatewayAt, launch, open, signIn, skip } from './browser.helper.ts';

const CHROME = process.env['CHROME_PATH'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

let wb: WritebackCell;
let runner: BrowserRunner;
let fde: ServiceClient;
const apps: Record<'working' | 'broken' | 'nothing' | 'failing', { appId: string; version: number }> = {} as never;
const types = { setScore: '', recordScore: '' };
const roles = { member: '', reader: '', superAdmin: '' };

/** A person's way through an app: pick a contact, press the app's button, enter a score, propose. */
const operate = (button: string, actionTypeId: string): AppTest => ({
  as: { label: 'planner', roleIds: [roles.member] },
  steps: [
    { do: 'click', target: { text: 'Person 2' } },
    { do: 'click', target: { role: 'button', name: button } },
    { do: 'fill', target: { label: 'score' }, value: '42' },
    { do: 'click', target: { role: 'button', name: 'Propose' } },
  ],
  expect: { kind: 'proposal', actionTypeId },
});

const run = async (app: { appId: string; version: number }, tests: AppTest[]) =>
  runAppTests(fde, runner, { organisationId: wb.cell.org, startedBy: wb.root.membershipId, runId: uuidv7(), app, tests, correlationId: uuidv7(), minutes: 10 });

/** With SCREENSHOTS_DIR set, a run's evidence kept there: its screenshots and trace, under the test's name. */
const keep = (name: string, r: AppTestResult): void => {
  const dir = process.env['SCREENSHOTS_DIR'];
  if (dir === undefined) return;
  const into = path.join(dir, 'app-tests', name);
  mkdirSync(into, { recursive: true });
  for (const shot of r.screenshots) writeFileSync(path.join(into, shot.name), shot.bytes);
  if (r.trace !== null) writeFileSync(path.join(into, 'trace.zip'), r.trace);
};

const says = (r: AppTestResult) => `${r.outcome} ${r.failureClass ?? ''}: ${r.statement}\n${r.steps.map((s) => `  ${s.outcome} ${s.did}${s.detail === null ? '' : ` (${s.detail})`}`).join('\n')}`
  + (r.consoleErrors.length === 0 ? '' : `\n  console: ${r.consoleErrors.slice(0, 5).join(' | ')}`);

describe('generated apps operated in the cell\'s browser (ENG-628)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    wb = await createWritebackCell({
      start: async (cell) => {
        const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
        await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
        await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort) });
        await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
        await cell.start(resolutionService, 'resolution', 'test_app');
        await cell.start(plannerService, 'planner', 'test_app');
        await cell.start(executorService, 'executor', 'test_app');
        await cell.start(compileService, 'compile', 'test_app');
        await cell.start(studioService, 'studio', 'test_app');
        await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
          { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
        await cell.start(createWorkspaceService(), 'workspace', 'test_app');
        await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
      },
    });
    fde = wb.cell.client('fde-orchestrator');
    runner = createBrowserRunner({ kind: 'local', origin: gateway.origin, chromePath: CHROME, proxyHost: '127.0.0.1', proxyPort: 0, timeoutSeconds: 600, memoryMib: 2048, cpus: 2 });
    const found = await wb.cell.migrate.query<{ id: string; name: string }>('select id, name from iam.roles where organisation_id = $1', [wb.cell.org]);
    roles.member = found.rows.find((r) => r.name === 'Member')!.id;
    roles.superAdmin = found.rows.find((r) => r.name === 'Super admin')!.id;
    // Readers see the contacts and may not propose a change.
    roles.reader = uuidv7();
    await wb.cell.migrate.query(`insert into iam.roles (id, organisation_id, name) values ($1, $2, 'Reader')`, [roles.reader, wb.cell.org]);
    await wb.cell.migrate.query(`insert into iam.role_permissions (organisation_id, role_id, permission_id) select $1, $2, unnest(array['ontology.view', 'query.compile'])`,
      [wb.cell.org, roles.reader]);

    // Members may write to the CRM, as an organisation grants it: to the role, so whoever holds it may.
    await wb.enableWrites(wb.restConnection);
    await wb.gateway.call(grantConnection, { body: { connectionId: wb.restConnection, grantee: { kind: 'role', id: roles.member }, access: 'write' } }, wb.cell.as(wb.root));
    await wb.gateway.call(grantConnection, { body: { connectionId: wb.restConnection, grantee: { kind: 'role', id: roles.reader }, access: 'read' } }, wb.cell.as(wb.root));
    const keyed = () => ({ ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });
    const actionType = async (apiName: string, displayName: string, value: object) => {
      const type = await wb.gateway.call(proposeActionType, { body: { apiName, displayName, owningScopeId: wb.cell.scopes['engineering']! } }, keyed());
      await wb.gateway.call(publishActionTypeVersion, {
        params: { actionTypeId: type.id },
        body: {
          ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.contactTypeId, properties: ['score'],
          parameters: [{ name: 'score', type: 'integer', required: true }], rules: [{ kind: 'set_property', property: 'score', value: value as never }],
          permittedConnections: [wb.restConnection],
        },
      }, keyed());
      return type.id;
    };
    types.setScore = await actionType('set_score', 'Set score', { parameter: 'score' });
    // Generated with the wrong rule: it writes back the score already there, whatever is entered.
    types.recordScore = await actionType('record_score', 'Record score', { cel: 'current.score' });

    const manifest = await wb.gateway.call(getManifest, { query: {} }, wb.cell.as(wb.root));
    const contact = manifest.objectTypes.find((t) => t.id === wb.contactTypeId)!;
    const prop = (api: string) => contact.properties.find((p) => p.apiName === api)!.identityId;
    const make = async (name: string, actionTypeId: string, change: (widgets: Record<string, unknown>[]) => void) => {
      const made = await wb.gateway.call(createApp, {
        body: { name, template: { name: 'inbox_detail', bindings: { objectTypeId: wb.contactTypeId, actionTypeId, properties: [prop('name'), prop('score')] } } },
      }, keyed());
      const definition = structuredClone(made.draft.definition) as { pages: { widgets: Record<string, unknown>[] }[] };
      change(definition.pages[0]!.widgets);
      const saved = await wb.gateway.call(saveDraft, { params: { appId: made.app.id }, body: { definition: definition as never, lockVersion: made.draft.lockVersion } }, wb.cell.as(wb.root));
      assert.deepEqual(saved.findings, [], `${name} validates`);
      return { appId: made.app.id, version: saved.version };
    };
    const label = (text: string) => (widgets: Record<string, unknown>[]) => {
      widgets.find((w) => w['kind'] === 'actionButton')!['label'] = text;
    };
    apps.working = await make('Contact scores', types.setScore, label('Update score'));
    apps.nothing = await make('Contact score review', types.recordScore, label('Review score'));
    // Generated with a button drawn in a custom piece and never wired to the Action.
    apps.broken = await make('Contact scores (generated)', types.setScore, (widgets) => {
      const at = widgets.findIndex((w) => w['kind'] === 'actionButton');
      widgets[at] = {
        id: 'act', kind: 'custom', grid: widgets[at]!['grid'], sources: [{ variable: 'items', properties: [prop('score')] }], actions: [],
        code: 'function main(data: any) { return { html: \'<button>Update score</button>\', css: \'\' }; }',
      };
    });
    // ENG-634: a piece whose code cannot run (a piece defines main; it exports nothing).
    apps.failing = await make('Contact scores (failing piece)', types.setScore, (widgets) => {
      const at = widgets.findIndex((w) => w['kind'] === 'actionButton');
      widgets[at] = {
        id: 'act', kind: 'custom', grid: widgets[at]!['grid'], sources: [{ variable: 'items', properties: [prop('score')] }], actions: [],
        code: 'export function main(data: unknown) { return { html: \'<p>never drawn</p>\', css: \'\' }; }',
      };
    });
  });

  after(async () => {
    await runner?.close();
    await wb?.close();
  });

  test('a working generated app passes: its form proposes the Action with what was entered, kept a preview', async () => {
    const { results, runner: kind } = await run(apps.working, [operate('Update score', types.setScore)]);
    const r = results[0]!;
    keep('working', r);
    assert.equal(r.outcome, 'passed', says(r));
    assert.equal(kind, 'local');
    assert.equal(r.mutationIds.length, 1);
    const kept = await wb.cell.migrate.query<{ status: string }>('select status from action.mutations where id = $1', [r.mutationIds[0]]);
    assert.equal(kept.rows[0]!.status, 'previewed', 'a test identity\'s proposal is never sent for approval');
    // Whatever a service does: the database keeps it a preview.
    await assert.rejects(wb.cell.migrate.query(`update action.mutations set status = 'awaiting_approval' where id = $1`, [r.mutationIds[0]]),
      /a test identity's proposal is never carried out/);
    // The evidence: a screenshot at each step, and the trace.
    assert.equal(r.screenshots.length, r.steps.length);
    assert.ok(r.trace !== null && r.trace.length > 1_000);
  });

  test('a generated app with a broken button is caught', async () => {
    const r = (await run(apps.broken, [operate('Update score', types.setScore)])).results[0]!;
    keep('broken', r);
    assert.equal(r.outcome, 'failed', says(r));
    assert.equal(r.failureClass, 'not_found', says(r));
    assert.match(r.statement, /Pressed the button "Update score", before it, changed nothing on the page/);
    assert.deepEqual(r.mutationIds, []);
  });

  test('an app whose form submits but writes nothing is caught', async () => {
    const r = (await run(apps.nothing, [operate('Review score', types.recordScore)])).results[0]!;
    keep('writes-nothing', r);
    assert.equal(r.outcome, 'failed', says(r));
    assert.equal(r.failureClass, 'wrong_effect', says(r));
    assert.match(r.statement, /writes nothing of what was entered/);
  });

  test('an identity that should be refused sees the refusal', async () => {
    const refused: AppTest = { ...operate('Update score', types.setScore), as: { label: 'reader', roleIds: [roles.reader] }, expect: { kind: 'refused' } };
    const r = (await run(apps.working, [refused])).results[0]!;
    keep('refused', r);
    assert.equal(r.outcome, 'passed', says(r));
    assert.match(r.statement, /^Refused, as it should be/);
    // It saw the contacts, so the refusal is the Action's, not a page it could not see.
    assert.equal(r.steps.find((s) => s.did === 'Pressed "Person 2"')?.outcome, 'done', says(r));
  });

  test('a custom piece that fails to draw is asked for once, not again and again (ENG-634)', async () => {
    const browser = await launch();
    try {
      const page = await open(browser, []);
      let renders = 0;
      page.on('request', (request) => {
        if (request.url().includes(`/apps/${apps.failing.appId}/pieces/act`)) renders++;
      });
      await page.goto(`${runner.origin}/studio/apps/?app=${apps.failing.appId}&version=${apps.failing.version}`);
      await page.waitForURL(/\/sign-in\//);
      await signIn(page, 'root@acme.example');
      await page.getByText('This piece could not be drawn').waitFor();
      await page.waitForTimeout(3_000);
      assert.equal(renders, 1, `the failing piece was asked for ${renders} times`);
    } finally {
      await browser.close();
    }
  });

  test('test identities never hold a role that authorises, and are gone with their run', async () => {
    await assert.rejects(fde.call(startTestMembers, {
      body: { runId: uuidv7(), startedBy: wb.root.membershipId, minutes: 5, identities: [{ label: 'approver', roleIds: [roles.superAdmin] }] },
    }, { request: { organisationId: wb.cell.org, membershipId: wb.root.membershipId } }), (e: Error & { code?: string }) => e.code === 'auth.test_role_authorises');
    const left = await wb.cell.migrate.query<{ live: number; members: number; sessions: number; roles: number }>(
      `select (select count(*)::int from iam.test_members t where t.organisation_id = $1 and t.ended_at is null) as live,
              (select count(*)::int from iam.memberships m join iam.test_members t on t.membership_id = m.id where m.status <> 'removed') as members,
              (select count(*)::int from iam.sessions s join iam.test_members t on t.membership_id = s.active_membership_id
                 where s.revoked_at is null and s.expires_at > now()) as sessions,
              (select count(*)::int from iam.role_assignments a join iam.test_members t on t.membership_id = a.membership_id where a.revoked_at is null) as roles`, [wb.cell.org]);
    assert.deepEqual(left.rows[0], { live: 0, members: 0, sessions: 0, roles: 0 });
  });
});
