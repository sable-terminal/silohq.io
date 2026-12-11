// D431: what a system said when it refused a sign-in, kept safely, and whose it is to put right.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerWords, scopesNamed, signInFault, withheldFix } from '../../src/utils/signInFault.util.ts';

test('the words kept: an OAuth description, a message, a list of errors; short, and nothing that could be a secret or a value', () => {
  assert.equal(providerWords({ error: 'invalid_scope', error_description: 'The scope tickets has been replaced by more specific scopes.' }),
    'The scope tickets has been replaced by more specific scopes.');
  assert.equal(providerWords({ status: 'error', message: 'This app hasn\'t been granted all required scopes to make this call.', category: 'MISSING_SCOPES',
    requiredGranularScopes: ['crm.objects.contacts.read'] }), 'This app hasn\'t been granted all required scopes to make this call. (scopes: crm.objects.contacts.read)');
  assert.equal(providerWords({ errors: [{ message: 'Bad token' }] }), 'Bad token');
  assert.equal(providerWords({ error: { message: 'Nope' } }), 'Nope');
  assert.equal(providerWords('<html><body><h1>Unauthorized</h1></body></html>'), 'Unauthorized');
  assert.equal(providerWords({ message: 'Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123 is invalid' }), 'Token … is invalid');
  assert.equal(providerWords({ message: 'No account for ada@example.com' }), 'No account for ‹email›');
  assert.equal(providerWords({ message: 'x'.repeat(10) + ' '.repeat(3) + 'y'.repeat(1000) })!.length <= 400, true);
  assert.equal(providerWords({ status: 401 }), undefined);
  assert.equal(providerWords(null), undefined);
});

test('whose it is: a scope the system no longer has, or one it needed and was not asked, is the connector\'s; the rest the person\'s', () => {
  assert.deepEqual(signInFault({ error: 'invalid_scope' }), { whose: 'connector', why: 'scope' });
  assert.deepEqual(signInFault({ said: 'The scope tickets has been replaced by more specific scopes and is no longer available.' }), { whose: 'connector', why: 'scope' });
  assert.deepEqual(signInFault({ said: 'The scope tasks.read is no longer available.' }), { whose: 'connector', why: 'scope' }, 'a scope named with dots');
  assert.deepEqual(signInFault({ said: 'Authorization failed because there is a mismatch between the scopes in the install URL and the app\'s configured scopes.' }),
    { whose: 'connector', why: 'scope' });
  const missing = 'This app hasn\'t been granted all required scopes to make this call. (scopes: crm.objects.contacts.read)';
  assert.deepEqual(signInFault({ status: 403, said: missing, asked: ['crm.objects.deals.read'] }), { whose: 'connector', why: 'scope' }, 'not asked for: the connector adds it');
  assert.deepEqual(signInFault({ status: 403, said: missing, asked: ['crm.objects.contacts.read'] }), { whose: 'person', why: 'app' }, 'asked for already: the app or what was allowed');
  assert.deepEqual(signInFault({ error: 'unsupported_response_type' }), { whose: 'connector', why: 'authorise' });
  assert.deepEqual(signInFault({ error: 'access_denied' }), { whose: 'person', why: 'declined' });
  assert.deepEqual(signInFault({ said: 'The user denied the request.' }), { whose: 'person', why: 'declined' }, 'as a person pastes it');
  assert.deepEqual(signInFault({ error: 'invalid_client' }), { whose: 'person', why: 'app' });
  assert.deepEqual(signInFault({ error: 'invalid_request', said: 'redirect_uri does not match the registered value' }), { whose: 'person', why: 'redirect' });
  assert.deepEqual(signInFault({ error: 'invalid_grant' }), { whose: 'person', why: 'grant' });
  assert.deepEqual(signInFault({ status: 401, said: 'Bad token' }), { whose: 'person', why: 'keys' });
  assert.deepEqual(signInFault({ said: 'ERROR The scope crm.objects.emails.read isn\'t available to this app. If your app needs it, contact support to request access.' }),
    { whose: 'person', why: 'restricted' }, 'there, but not for this app until the system allows it: the person asks, never a correction');
  assert.deepEqual(signInFault({ said: 'The scope reports.read isn\'t valid.' }), { whose: 'connector', why: 'scope' });
  // D433: a provider's tool signing in with keys the system did not take, as the tool says it.
  assert.deepEqual(signInFault({ said: 'ERROR The request was unauthorized. Generate a new refresh token and try again.' }), { whose: 'person', why: 'keys' });
  assert.deepEqual(signInFault({ said: 'The API key is invalid.' }), { whose: 'person', why: 'keys' });
  assert.deepEqual(signInFault({ said: 'Error: invalid token' }), { whose: 'person', why: 'keys' });
  assert.deepEqual(signInFault({ said: 'Failed to establish tunnel to templates.example:443: HTTP/1.1 403 Forbidden' }), { whose: 'person', why: 'unknown' },
    'nothing of signing in');
  assert.deepEqual(signInFault({}), { whose: 'person', why: 'unknown' });
});

test('D434: the scopes asked for that a refusal names, as whole names; what the person is told of ones withheld', () => {
  const asked = ['crm.objects.emails', 'crm.objects.emails.read', 'crm.objects.contacts.read'];
  assert.deepEqual(scopesNamed('✖ ERROR The scope crm.objects.emails.read isn\'t available to this app.', asked), ['crm.objects.emails.read'],
    'its full stop is not part of it, and a shorter name inside it is not named');
  assert.deepEqual(scopesNamed('This app hasn\'t been granted all required scopes to make this call. (scopes: crm.objects.contacts.read)', asked), ['crm.objects.contacts.read']);
  assert.deepEqual(scopesNamed('The scope "crm.objects.emails" requires approval', asked), ['crm.objects.emails']);
  assert.deepEqual(scopesNamed('This scope requires approval', asked), [], 'not named');
  assert.equal(withheldFix('HubSpot', ['crm.objects.emails.read'], 'set it up'),
    'HubSpot does not let this app have crm.objects.emails.read until it allows it. Ask HubSpot for access to it, or set it up without it: Silo then leaves out the records that need it, and its test names them.');
  assert.match(withheldFix('HubSpot', ['a.read', 'b.read'], 'sign in'), /a\.read, b\.read until it allows them\. Ask HubSpot for access to them, or sign in without them/);
});
