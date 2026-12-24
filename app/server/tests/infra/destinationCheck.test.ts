// Where a webhook may be pointed (ENG-736; infra/egress.infra.ts createDestinationCheck): by the egress's own rules,
// checked when its address is set, so that changing it never points it anywhere a new one could not send. Public
// addresses only, never the cell's own networks, never link-local or the cloud's metadata service, a name judged by every
// address it resolves to; inside an on-site install's own networks where it names them; nothing public when air-gapped.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDestinationCheck } from '../../src/infra/egress.infra.ts';

const names: Record<string, string[]> = {
  'hooks.example': ['93.184.216.34'],
  'inside.example': ['10.0.0.7'],
  'both.example': ['93.184.216.34', '192.168.1.4'],
  'localhost': ['127.0.0.1', '::1'],
  'metadata.example': ['169.254.169.254'],
};
const resolve = async (host: string) => {
  const found = names[host];
  if (found === undefined) throw new Error('ENOTFOUND');
  return found;
};
const check = (config: Parameters<typeof createDestinationCheck>[0]) => {
  const run = createDestinationCheck(config, resolve);
  return async (url: string) => (await run(new URL(url)))?.reason ?? 'allowed';
};

test('a cell sends a webhook to public addresses only, judging a name by every address it resolves to', async () => {
  const at = check({ egressAllowPrivate: false, cellNetworks: [] });
  assert.equal(await at('https://hooks.example/hook'), 'allowed');
  assert.equal(await at('https://93.184.216.34/hook'), 'allowed');
  for (const url of ['https://10.1.2.3/hook', 'https://127.0.0.1/hook', 'https://[::1]/hook', 'https://[fd00::1]/hook', 'https://localhost/hook',
    'https://inside.example/hook', 'https://both.example/hook', 'https://169.254.169.254/latest', 'https://[fe80::1]/hook', 'https://[::ffff:10.0.0.1]/hook']) {
    assert.equal(await at(url), 'private', url);
  }
  // A name that does not resolve now is left to the check each send makes as it connects.
  assert.equal(await at('https://not-yet.example/hook'), 'allowed');
});

test('development\'s private addresses are allowed, but never link-local or the metadata service, nor the cell\'s own networks', async () => {
  const at = check({ egressAllowPrivate: true, cellNetworks: ['10.8.0.0/16'] });
  assert.equal(await at('https://127.0.0.1/hook'), 'allowed');
  assert.equal(await at('https://169.254.169.254/latest'), 'private');
  assert.equal(await at('https://metadata.example/latest'), 'private');
  assert.equal(await at('https://[fe80::1]/hook'), 'private');
  assert.equal(await at('https://10.8.3.4/hook'), 'private');
});

test('on site, inside the networks its operator named; air-gapped, nothing public', async () => {
  const onSite = check({ egressAllowPrivate: false, cellNetworks: [], siteNetworks: ['10.0.0.0/16'] });
  assert.equal(await onSite('https://inside.example/hook'), 'allowed');
  assert.equal(await onSite('https://192.168.1.4/hook'), 'private');
  const airGapped = check({ egressAllowPrivate: false, cellNetworks: [], siteNetworks: ['10.0.0.0/16'], airGapped: true });
  assert.equal(await airGapped('https://hooks.example/hook'), 'no_internet');
  assert.equal(await airGapped('https://inside.example/hook'), 'allowed');
});
