// Developer Mode (ENG-722, docs/siloDeveloperMode.doc.md 2.3, 2.4): every public route a developer credential could
// reach belongs to exactly one scope, the routes it never reaches are named here, so a new one is a decision someone made,
// and the scopes the code knows are the ones the database accepts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { DEVELOPER_SCOPES } from '../../src/contracts/auth/developerCredential.contract.ts';
import { routeScope, SERVICE_AREA } from '../../src/contracts/gateway/developerScopes.contract.ts';
import { PUBLIC_ROUTES } from '../../src/contracts/gateway/routeTable.contract.ts';

/** Routes for a complete session that a credential never reaches: account takeover, sign-in, and minting credentials. */
const BROWSER_ONLY = [
  // The person's own password, and how the organisation signs in.
  'changeOwnPassword', 'startSsoLink', 'configureIdentityProvider', 'setSignInRules', 'addDomain', 'verifyDomain', 'removeDomain',
  // Credentials that would outlive the credential that made them.
  'issueScimToken', 'createServicePrincipal', 'grantPrincipalRole', 'issueAgentEnrolmentToken', 'createDataSiloToolCredential',
  'rotateWebhookSecret', 'createDeveloperCredential', 'rotateDeveloperCredential',
  // ENG-727 (D-38): a webhook's signing secret is shown once, so making one and rotating it stay in the browser.
  'createWebhook', 'rotateWebhookSigningSecret', 'createActionEventSubscription',
  // ENG-723: an application is registered, and a tool allowed, only by a person in a browser.
  'createOAuthApplication', 'rotateOAuthApplicationSecret', 'readOAuthAuthorisation', 'decideOAuthAuthorisation', 'readDeviceAuthorisation',
  'decideDeviceAuthorisation',
  // ENG-725 (D-31): Developer Mode's controls, and a credential's own addresses, so a credential cannot loosen its own limits.
  'updateDeveloperPolicy', 'updateDeveloperCredential',
  // Who may see what: clearances, declassifiers, purpose eligibility.
  'grantClearance', 'approveClearance', 'setClearanceRule', 'grantDeclassifier', 'approveDeclassifier', 'grantPurposeEligibility',
  // Letting Silo's own staff in.
  'decideOperatorAccessSession', 'setOperatorAccessPolicy',
].sort();

describe('Developer Mode scopes and browser-only routes (ENG-722)', () => {
  test('every service a route forwards to has an area, so every route belongs to one scope', () => {
    const missing = [...new Set(PUBLIC_ROUTES.filter((r) => routeScope(r) === undefined).map((r) => r.forwards?.service ?? r.name))];
    assert.deepEqual(missing, [], `give these services an area in developerScopes.contract.ts: ${missing.join(', ')}`);
    for (const route of PUBLIC_ROUTES) assert.ok(DEVELOPER_SCOPES.includes(routeScope(route)!), route.name);
  });

  test('every area is used by some route, and no service is named twice', () => {
    const used = new Set(PUBLIC_ROUTES.map((r) => routeScope(r)!.split(':')[0]));
    assert.deepEqual([...new Set(Object.values(SERVICE_AREA))].filter((a) => !used.has(a)), []);
  });

  test('the routes a credential never reaches are exactly these', () => {
    const flagged = PUBLIC_ROUTES.filter((r) => r.session === 'complete' && r.browserOnly).map((r) => r.name).sort();
    assert.deepEqual(flagged, BROWSER_ONLY);
    // Every route for an MFA-pending or no session is browser-only already.
    assert.ok(PUBLIC_ROUTES.filter((r) => r.session !== 'complete').every((r) => r.browserOnly));
  });

  test('the database accepts exactly the scopes the code knows', () => {
    const sql = readFileSync(new URL('../../src/db/migrations/0001Initial.migration.sql', import.meta.url), 'utf8');
    const fn = sql.slice(sql.indexOf('create function iam.developer_scopes_valid('), sql.indexOf('grant execute on function iam.developer_scopes_valid'));
    const listed = [...fn.slice(fn.indexOf('p_scopes <@ array['), fn.indexOf(']::text[]')).matchAll(/'([a-z_]+:[a-z]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...listed].sort(), [...DEVELOPER_SCOPES].sort());
  });
});
