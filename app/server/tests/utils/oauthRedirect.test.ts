// Where an OAuth client may send a person back (ENG-723): https, loopback (any port), or an app's own scheme; nothing else.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { redirectKind, redirectMatches, redirectPlace, redirectWith } from '../../src/utils/oauthRedirect.util.ts';

describe('OAuth redirects (ENG-723)', () => {
  test('https, loopback and private-use schemes are the only kinds', () => {
    assert.equal(redirectKind('https://tool.example.com/callback'), 'https');
    assert.equal(redirectKind('http://127.0.0.1:53121/callback'), 'loopback');
    assert.equal(redirectKind('http://localhost/cb'), 'loopback');
    assert.equal(redirectKind('http://[::1]:8080/cb'), 'loopback');
    assert.equal(redirectKind('com.example.tool:/oauth'), 'private_use');
    for (const refused of [
      'http://tool.example.com/callback', 'javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'myapp:/cb',
      'https://tool.example.com/cb#frag', 'https://user:pass@tool.example.com/cb', 'https://tool.example.com/ cb', '',
      `https://tool.example.com/${'a'.repeat(2001)}`, 'not a url', 'http://127.0.0.1.evil.example/cb',
    ]) {
      assert.equal(redirectKind(refused), undefined, refused);
    }
  });

  test('matching is exact, but for a loopback address\'s port', () => {
    const registered = ['https://tool.example.com/callback', 'http://127.0.0.1/cb'];
    assert.ok(redirectMatches(registered, 'https://tool.example.com/callback'));
    assert.ok(!redirectMatches(registered, 'https://tool.example.com/callback/'));
    assert.ok(!redirectMatches(registered, 'https://tool.example.com/callback?x=1'));
    assert.ok(!redirectMatches(registered, 'https://tool.example.com:8443/callback'));
    assert.ok(redirectMatches(registered, 'http://127.0.0.1:61000/cb'));
    assert.ok(!redirectMatches(registered, 'http://127.0.0.1:61000/other'));
    assert.ok(!redirectMatches(registered, 'http://localhost:61000/cb'), 'a loopback host must be the registered one');
  });

  test('the answer joins the redirect\'s own query, and the place is said in words', () => {
    assert.equal(redirectWith('https://tool.example.com/cb?tenant=a', { code: 'c', state: 's&t', missing: undefined }),
      'https://tool.example.com/cb?tenant=a&code=c&state=s%26t');
    assert.equal(redirectPlace('https://tool.example.com/cb'), 'tool.example.com');
    assert.equal(redirectPlace('http://127.0.0.1:5000/cb'), 'a program on this computer');
    assert.equal(redirectPlace('com.example.tool:/cb'), 'the app that opens com.example.tool:');
  });
});
