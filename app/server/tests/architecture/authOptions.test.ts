// D430: a system may offer several ways of signing in (a manifest's authOptions), and each connection runs the one its
// person chose (connect.connections.auth_option). A service that reads a connection's manifest and then how it signs in
// must read it through manifestForConnection, or it signs in by the first way whatever the person chose. The build fails
// on a service that parses a manifest and reads its auth without it, unless it is named below with why it need not.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all } from './source.helper.ts';

// Each reads manifests that are not a connection's, or connections that offer no choice.
const NOT_A_CONNECTION: Readonly<Record<string, string>> = {
  // Versions being written and repaired: every way is kept whole (signInOf), none chosen.
  'services/connector-builder/builder.service.ts': 'writes connector versions',
  'services/visual-builder/draft.service.ts': 'checks a draft document',
  'services/catalogue/catalogue.service.ts': 'lists catalogue entries',
  // Through the Silo Agent, a system has one login: a choice of sign-in is for systems reached over HTTP from the cell.
  'services/connect-runtime/industrialProbe.service.ts': 'through the Silo Agent',
  'services/connect-runtime/agentScans.service.ts': 'through the Silo Agent',
  'services/connect-runtime/physicalTargets.service.ts': 'through the Silo Agent',
  'services/connect-runtime/agentCaptures.service.ts': 'through the Silo Agent',
};

const PARSES = /manifestSchema\.(?:safeParse|parse)\(/;
const READS_AUTH = /\.auth\.(?:strategy|fields|scopes|endpoints|refresh|jwt|sign|clientAuthentication)\b|\bauth: (?:m|manifest)\.auth\b/;

test('a service reading how a connection signs in reads the way its person chose', () => {
  const missing = all
    .filter(({ file }) => file.startsWith('services/') && NOT_A_CONNECTION[file] === undefined)
    .filter(({ source }) => PARSES.test(source) && READS_AUTH.test(source) && !source.includes('manifestForConnection('))
    .map(({ file }) => file);
  assert.deepEqual(missing, [], 'read the manifest through manifestForConnection, or name the file in NOT_A_CONNECTION with why');
});

// The runtime hands the manifest it loads to the engines and the credential service, which sign in by its auth: every
// runtime service loading a connection's manifest reads it so, whether or not it reads auth itself.
test('the runtime reads a connection\'s manifest with the way its person chose', () => {
  const missing = all
    .filter(({ file }) => /^services\/connect-runtime\/[^/]+\.service\.ts$/.test(file) && NOT_A_CONNECTION[file] === undefined)
    .filter(({ source }) => PARSES.test(source) && !source.includes('manifestForConnection('))
    .map(({ file }) => file);
  assert.deepEqual(missing, []);
});

test('the exceptions still exist', () => {
  const files = new Set(all.map(({ file }) => file));
  assert.deepEqual(Object.keys(NOT_A_CONNECTION).filter((f) => !files.has(f)), []);
});
