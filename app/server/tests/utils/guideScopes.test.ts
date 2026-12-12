// A connect guide's scopes as {silo.scopes}, filled in where it is shown with those the connection asks for now: a guide
// whose writer spelled them out has them put back, whatever the system, so a correction or a scope left out (D434) is
// never contradicted by the text.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopesAsPlaceholder, SCOPES_PLACEHOLDER, stepsWithScopesPlaceholder } from '../../src/utils/guideScopes.util.ts';

const CRM = ['crm.objects.contacts.read', 'crm.objects.companies.read', 'tickets', 'crm.objects.emails.read'];

test('a list of scopes, however it is written, is put back as the placeholder', () => {
  assert.equal(scopesAsPlaceholder('Tick crm.objects.contacts.read, crm.objects.companies.read, tickets and crm.objects.emails.read.', CRM),
    `Tick ${SCOPES_PLACEHOLDER}.`);
  assert.equal(scopesAsPlaceholder('Under "Scopes", add "crm.objects.contacts.read", "tickets".', CRM), `Under "Scopes", add ${SCOPES_PLACEHOLDER}.`);
  assert.equal(scopesAsPlaceholder('Add `crm.objects.contacts.read` and `crm.objects.emails.read` then save', CRM), `Add ${SCOPES_PLACEHOLDER} then save`);
  assert.equal(scopesAsPlaceholder('Choose these:\n- crm.objects.contacts.read\n- tickets\nThen save.', CRM), `Choose these:\n- ${SCOPES_PLACEHOLDER}\nThen save.`);
  assert.equal(scopesAsPlaceholder('Add the scopes openid, email and profile.', ['openid', 'email', 'profile']), `Add the scopes ${SCOPES_PLACEHOLDER}.`);
  const google = ['https://www.googleapis.com/auth/gmail.readonly'];
  assert.equal(scopesAsPlaceholder('Add https://www.googleapis.com/auth/gmail.readonly to the consent screen.', google), `Add ${SCOPES_PLACEHOLDER} to the consent screen.`);
  assert.equal(scopesAsPlaceholder('Grant channels:read.', ['channels:read']), `Grant ${SCOPES_PLACEHOLDER}.`, 'the one scope it asks, plainly a scope');
  // HubSpot's guide, written before its retired "tickets" was corrected: the list it interrupts is one list.
  const now = ['oauth', 'crm.objects.contacts.read', 'crm.objects.companies.read', 'crm.objects.deals.read', 'crm.objects.tickets.read', 'crm.objects.emails.read'];
  const written = 'allow the read scopes for the records you want: crm.objects.contacts.read, crm.objects.companies.read, crm.objects.deals.read, tickets, crm.objects.emails.read and crm.objects.users.read.';
  assert.equal(scopesAsPlaceholder(written, now), `allow the read scopes for the records you want: ${SCOPES_PLACEHOLDER} and crm.objects.users.read.`,
    'past the retired name, a scope it asks is of the same list; one it does not ask is left');
  assert.equal(scopesAsPlaceholder(written, [...now, 'crm.objects.users.read']), `allow the read scopes for the records you want: ${SCOPES_PLACEHOLDER}.`);
  assert.equal(scopesAsPlaceholder(written, now, ['tickets', 'crm.objects.users.read']), `allow the read scopes for the records you want: ${SCOPES_PLACEHOLDER}.`, 'those asked before, given');
});

test('words of the sentence, longer names and other scopes are left alone', () => {
  assert.equal(scopesAsPlaceholder('Enter your email address.', ['openid', 'email', 'profile']), 'Enter your email address.', 'an everyday word alone');
  assert.equal(scopesAsPlaceholder('Open the tickets page.', CRM), 'Open the tickets page.');
  assert.equal(scopesAsPlaceholder('Tick "tickets".', CRM), 'Tick "tickets".', 'a word quoted alone may be a setting\'s value');
  assert.equal(scopesAsPlaceholder('In the app\'s settings, set "type" to "oauth" and "distribution" to "private".', ['oauth', 'crm.objects.contacts.read']),
    'In the app\'s settings, set "type" to "oauth" and "distribution" to "private".', 'HubSpot\'s "oauth" scope is also the auth type\'s value');
  assert.equal(scopesAsPlaceholder('The crm.objects.emails.read scope needs HubSpot\'s approval.', CRM), 'The crm.objects.emails.read scope needs HubSpot\'s approval.',
    'one scope of several, named in a sentence about it');
  assert.equal(scopesAsPlaceholder('You can read or write records.', ['read', 'write']), 'You can read or write records.', 'everyday words, not written as a list');
  assert.equal(scopesAsPlaceholder('crm.objects.contacts.read.all is another scope', CRM), 'crm.objects.contacts.read.all is another scope');
  assert.equal(scopesAsPlaceholder('Paste {silo.redirectUri} as the redirect.', CRM), 'Paste {silo.redirectUri} as the redirect.');
  assert.equal(scopesAsPlaceholder('Tick crm.objects.contacts.read.', []), 'Tick crm.objects.contacts.read.', 'no scopes, nothing put back');
});

test('a guide\'s steps, each within its bound', () => {
  const steps = [{ title: 'Allow tickets, crm.objects.contacts.read', detail: 'Tick crm.objects.contacts.read and tickets.', url: 'https://x.example' }];
  assert.deepEqual(stepsWithScopesPlaceholder(steps, CRM), [{ title: `Allow ${SCOPES_PLACEHOLDER}`, detail: `Tick ${SCOPES_PLACEHOLDER}.`, url: 'https://x.example' }]);
  const tight = [{ title: 'Scopes', detail: `${'x'.repeat(1_988)} a.b, c.d` }];
  assert.deepEqual(stepsWithScopesPlaceholder(tight, ['a.b', 'c.d']), tight, 'a step that would grow past 2,000 characters kept as it was');
});
