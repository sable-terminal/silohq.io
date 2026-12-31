// ENG-702 (Tommy, 22 December 2026, with D-20): the four ways customers have Silo, as configuration. Shared cloud is a
// commercial cell of many organisations; dedicated cloud a dedicated cell for one customer; VPC-to-VPC either of those
// privately linked to the customer's VPC (a link per organisation, not a kind of cell); on site a self-managed install
// on the customer's premises, possibly with no route to the internet. Each loads as itself; an air-gapped install
// carries nothing that needs the internet and refuses what would, saying why; and its egress refuses any public
// address at once rather than waiting.
//
// D-24 (Tommy, 23 December 2026, ENG-709): an on-site install's operator names the customer's networks, and the install
// reaches systems and identity providers inside them directly; every other private address stays refused, its own
// networks included. Only a self-managed install may name them.
//
// D-25 (ENG-710): a dedicated cell may be reached only over its customer's private link; a shared cell never. Such a cell
// carries nothing that needs a service on the internet to call into it (Stripe's webhooks), so billing is answered as not
// part of it, its plan set under its agreement.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { INTERNET_CAPABILITIES } from '../../src/config/cell.config.ts';
import { ConfigError, loadConfig, type Env } from '../../src/config/index.config.ts';
import { createEgress, createTcpEgress, oidcFetch } from '../../src/infra/egress.infra.ts';
import { leftOutOf } from '../../src/services/gateway/forwarding.service.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'silo-deployments-'));
const file = (name: string, content: string): string => {
  const target = path.join(dir, name);
  writeFileSync(target, content);
  return target;
};
const KEY = Buffer.alloc(32, 1).toString('base64');

const base: Env = {
  SILO_ENV: 'development', SILO_SERVICE: 'credential', SILO_RESIDENCY: 'uk', SILO_BUILD_TARGET: 'commercial',
  PG_CONTROL_URL: 'postgres://svc_credential:pw@127.0.0.1:55432/silo_cell', KMS_PROVIDER: 'local', KMS_LOCAL_KEY: KEY,
};

/** The four deployments, as their cells are configured. */
const DEPLOYMENTS: Record<string, Env> = {
  'shared cloud': { ...base, SILO_CELL_ID: 'uk-lon-1', SILO_CELL_KIND: 'commercial', SILO_HOSTING: 'gke' },
  'dedicated cloud': { ...base, SILO_CELL_ID: 'uk-acme-1', SILO_CELL_KIND: 'dedicated', SILO_HOSTING: 'gke' },
  'on site': { ...base, SILO_CELL_ID: 'acme-site-1', SILO_CELL_KIND: 'self_managed', SILO_HOSTING: 'customer_premises', SILO_DOMAIN: 'silo.acme.example' },
  'on site, air-gapped': {
    ...base, SILO_CELL_ID: 'acme-site-2', SILO_CELL_KIND: 'self_managed', SILO_HOSTING: 'customer_premises', SILO_DOMAIN: 'silo.acme.example',
    SILO_AIR_GAPPED: 'true',
  },
};

const problemsOf = (env: Env): string[] => {
  try {
    loadConfig(env);
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigError, String(error));
    return [...error.problems];
  }
};

describe('the four deployments (ENG-702)', () => {
  test('each deployment loads as itself, its hosts under its own domain', () => {
    for (const [name, env] of Object.entries(DEPLOYMENTS)) {
      const config = loadConfig(env);
      assert.equal(config.cell.kind, env['SILO_CELL_KIND'], name);
      assert.equal(config.cell.hosts.app, `app.${env['SILO_CELL_ID']}.${env['SILO_DOMAIN'] ?? 'silohq.io'}`, name);
    }
    // VPC-to-VPC is a link per organisation into a cell of either cloud kind, never its own kind of cell.
    assert.deepEqual(new Set(Object.values(DEPLOYMENTS).map((e) => e['SILO_CELL_KIND'])), new Set(['commercial', 'dedicated', 'self_managed']));
  });

  test('ENG-852: its links go where people open it: app.<cell>.<domain>, or its own address in SILO_APP_ORIGIN, https in production', () => {
    for (const [name, env] of Object.entries(DEPLOYMENTS)) {
      assert.equal(loadConfig(env).cell.appOrigin, `https://app.${env['SILO_CELL_ID']}.${env['SILO_DOMAIN'] ?? 'silohq.io'}`, name);
    }
    const onSite = DEPLOYMENTS['on site']!;
    assert.equal(loadConfig({ ...onSite, SILO_APP_ORIGIN: 'https://silo.acme.example' }).cell.appOrigin, 'https://silo.acme.example');
    assert.equal(loadConfig({ ...onSite, SILO_APP_ORIGIN: 'http://localhost:4000' }).cell.appOrigin, 'http://localhost:4000', 'npm run try');
    assert.ok(problemsOf({ ...onSite, SILO_APP_ORIGIN: 'https://silo.acme.example/app/' }).some((p) => p.startsWith('SILO_APP_ORIGIN:')), 'an origin, no path');
    const production = (origin?: string) => problemsOf({ ...onSite, SILO_ENV: 'production', ...(origin === undefined ? {} : { SILO_APP_ORIGIN: origin }) })
      .filter((p) => p.startsWith('SILO_APP_ORIGIN:'));
    assert.deepEqual(production('http://silo.acme.example'), ['SILO_APP_ORIGIN: production uses https']);
    assert.deepEqual(production('https://silo.acme.example'), []);
    assert.deepEqual(production(), []);
  });

  test('only a self-managed install can be air-gapped', () => {
    for (const name of ['shared cloud', 'dedicated cloud']) {
      assert.ok(problemsOf({ ...DEPLOYMENTS[name], SILO_AIR_GAPPED: 'true' }).some((p) => p.startsWith('SILO_AIR_GAPPED:')), name);
    }
  });

  test('the cloud and connected installs carry the whole commercial build; an air-gapped one nothing that needs the internet', () => {
    for (const name of ['shared cloud', 'dedicated cloud', 'on site']) {
      const capabilities = loadConfig(DEPLOYMENTS[name]!).cell.capabilities;
      for (const capability of INTERNET_CAPABILITIES) assert.ok(capabilities.has(capability), `${name}: ${capability}`);
    }
    const offline = loadConfig(DEPLOYMENTS['on site, air-gapped']!).cell.capabilities;
    for (const capability of INTERNET_CAPABILITIES) assert.equal(offline.has(capability), false, capability);
    assert.ok(offline.has('data_silo') && offline.has('warehouse') && offline.has('siloes_capture'), 'what runs on site stays');
    assert.ok(problemsOf({ ...DEPLOYMENTS['on site, air-gapped'], SILO_APPROVED_CAPABILITIES: 'warehouse,bigquery' })
      .includes('SILO_APPROVED_CAPABILITIES: bigquery needs the internet, which an air-gapped install has no route to'));
  });

  test('an air-gapped install refuses what needs the internet, saying why', () => {
    const offline = DEPLOYMENTS['on site, air-gapped']!;
    const routes = file('routes.json', JSON.stringify([
      { role: 'compile', provider: 'vertex_ai', endpoint: 'https://europe-west2-aiplatform.googleapis.com', model: 'm', region: 'europe-west2', zeroRetention: true },
      { role: 'resolution', provider: 'self_hosted', endpoint: 'https://models.acme.example', model: 'm', region: 'site', zeroRetention: true },
    ]));
    const problems = problemsOf({
      ...offline, SILO_SERVICE: 'model-gateway', REDIS_DATA_URL: 'redis://127.0.0.1:6379', MODEL_ROUTES_FILE: routes,
      DURABLE_BUS: 'pubsub', PUBSUB_PROJECT_ID: 'acme-site-1', OBJECT_STORE: 'gcs',
    });
    for (const expected of [
      'MODEL_ROUTES_FILE (compile): an air-gapped install runs its own models (self_hosted)', 'MODEL_ROUTES_FILE (compile): Vertex AI is not in this build',
      'DURABLE_BUS: Google Pub/Sub is out of reach', 'OBJECT_STORE: GCS is not in this build',
    ]) assert.ok(problems.some((p) => p.startsWith(expected)), `${expected}\n${problems.join('\n')}`);
    assert.equal(problems.some((p) => p.startsWith('MODEL_ROUTES_FILE (resolution)')), false, 'its own models are its own');
    // The same settings are a cloud cell's to choose.
    assert.equal(problemsOf({ ...DEPLOYMENTS['shared cloud'], DURABLE_BUS: 'pubsub', PUBSUB_PROJECT_ID: 'silo-uk-lon-1', OBJECT_STORE: 'gcs' })
      .some((p) => p.startsWith('DURABLE_BUS') || p.startsWith('OBJECT_STORE')), false);
  });

  test('an air-gapped install\'s egress refuses a public address at once, in words; its own network through a link as any cell\'s', async () => {
    const egress = createEgress({ egressAllowPrivate: false, egressAllowHttp: false, egressTimeoutMs: 30_000, egressMaxResponseBytes: 1024, cellNetworks: [], airGapped: true });
    const started = Date.now();
    await assert.rejects(egress.send({ method: 'GET', url: new URL('https://8.8.8.8/'), headers: {} }),
      (error: { code?: string; message?: string }) => error.code === 'egress.no_internet' && /installed without internet access/.test(error.message ?? ''));
    assert.ok(Date.now() - started < 1_000, 'refused, not waited for');
    // A private address outside a link is refused as in any cell, and so said.
    await assert.rejects(egress.send({ method: 'GET', url: new URL('https://10.1.2.3/'), headers: {} }), { code: 'egress.private_address' });
    // A connected cell's egress lets a public address through to be tried.
    const connected = createEgress({ egressAllowPrivate: false, egressAllowHttp: false, egressTimeoutMs: 1, egressMaxResponseBytes: 1024, cellNetworks: [] });
    await assert.rejects(connected.send({ method: 'GET', url: new URL('https://192.0.2.10/'), headers: {} }), (error: { code?: string }) => error.code !== 'egress.no_internet');
  });
});

describe('an on-site install reaches the networks its operator names (D-24, ENG-709)', () => {
  const onSite = { ...DEPLOYMENTS['on site']!, CONNECT_SITE_NETWORKS: '10.20.0.0/16,fd12:3456::/48' };

  test('only a self-managed install names them, private ranges only, none holding its own networks', () => {
    assert.deepEqual(loadConfig(onSite).connect.siteNetworks, ['10.20.0.0/16', 'fd12:3456::/48']);
    assert.deepEqual(loadConfig(DEPLOYMENTS['on site']!).connect.siteNetworks, [], 'none unless named');
    for (const name of ['shared cloud', 'dedicated cloud']) {
      assert.ok(problemsOf({ ...DEPLOYMENTS[name], CONNECT_SITE_NETWORKS: '10.20.0.0/16' })
        .some((p) => p.startsWith('CONNECT_SITE_NETWORKS: only an install on the customer\'s own premises')), name);
    }
    for (const outside of ['8.8.8.0/24', '169.254.0.0/16', '127.0.0.0/8', 'not-a-network']) {
      assert.ok(problemsOf({ ...onSite, CONNECT_SITE_NETWORKS: outside }).some((p) => p.startsWith('CONNECT_SITE_NETWORKS')), outside);
    }
    assert.ok(problemsOf({ ...onSite, CONNECT_CELL_NETWORKS: '10.20.5.0/24' })
      .includes('CONNECT_SITE_NETWORKS: 10.20.0.0/16 overlaps the install\'s own network 10.20.5.0/24 (CONNECT_CELL_NETWORKS), which is never reached'));
  });

  test('its egress reaches inside them, for HTTPS, TCP and sign-in alike, and refuses every other private address in words', async () => {
    const config = { egressAllowPrivate: false, egressAllowHttp: false, egressTimeoutMs: 300, egressMaxResponseBytes: 1024,
      cellNetworks: ['10.30.0.0/16'], siteNetworks: ['10.20.0.0/16'] };
    const egress = createEgress(config);
    const tcp = createTcpEgress(config);
    const refusedOnSite = (error: { code?: string; message?: string }) => error.code === 'egress.private_address'
      && /inside the networks its operator named; ask them to add this one, or use the Silo Agent/.test(error.message ?? '');
    const triedAndUnanswered = (error: { code?: string }) => error.code !== 'egress.private_address' && error.code !== 'egress.no_internet';
    // Inside a named network the request goes out with no link; nothing answers there, so it is unreachable or times out.
    await assert.rejects(egress.send({ method: 'GET', url: new URL('https://10.20.1.2:9/'), headers: {} }), triedAndUnanswered);
    await assert.rejects(tcp.connect({ host: '10.20.1.2', port: 9, timeoutMs: 300 }), triedAndUnanswered);
    // An identity provider's discovery goes the same way (OpenID Connect against the customer's own provider).
    const fetch = oidcFetch(egress);
    await assert.rejects(fetch('https://10.20.1.2:9/.well-known/openid-configuration', { method: 'GET', headers: {} } as never), triedAndUnanswered);
    // Outside them, or inside the install's own networks, or anywhere a link may never reach, refused.
    for (const address of ['10.21.0.1', '192.168.1.5']) {
      await assert.rejects(egress.send({ method: 'GET', url: new URL(`https://${address}/`), headers: {} }), refusedOnSite, address);
      await assert.rejects(tcp.connect({ host: address, port: 22 }), refusedOnSite, address);
    }
    await assert.rejects(fetch('https://10.21.0.1/.well-known/openid-configuration', { method: 'GET', headers: {} } as never), refusedOnSite);
    for (const address of ['10.30.0.9', '169.254.169.254', '127.0.0.1']) {
      await assert.rejects(egress.send({ method: 'GET', url: new URL(`https://${address}/`), headers: {} }), { code: 'egress.private_address' }, address);
    }
    // A cell that names none says, as before, to use the Silo Agent or a private link.
    const cloud = createEgress({ ...config, siteNetworks: [] });
    await assert.rejects(cloud.send({ method: 'GET', url: new URL('https://10.20.1.2/'), headers: {} }),
      (error: { code?: string; message?: string }) => error.code === 'egress.private_address' && /outside a private link; use the Silo Agent/.test(error.message ?? ''));
  });
});

describe('a dedicated cell reached only over its customer\'s private link (D-25, ENG-710)', () => {
  test('only a dedicated cell; a shared cell keeps its public way in, and an on-site install is on its network already', () => {
    const privately = loadConfig({ ...DEPLOYMENTS['dedicated cloud']!, SILO_PRIVATE_INGRESS: 'true' });
    assert.equal(privately.cell.privateIngress, true);
    assert.equal(loadConfig(DEPLOYMENTS['dedicated cloud']!).cell.privateIngress, false, 'public unless set');
    assert.ok(problemsOf({ ...DEPLOYMENTS['shared cloud'], SILO_PRIVATE_INGRESS: 'true' })
      .some((p) => p.startsWith('SILO_PRIVATE_INGRESS: only a dedicated cell is reached over its customer\'s private link alone')));
    assert.ok(problemsOf({ ...DEPLOYMENTS['on site'], SILO_PRIVATE_INGRESS: 'true' })
      .some((p) => p.startsWith('SILO_PRIVATE_INGRESS: an install on the customer\'s premises is on their network already')));
  });

  test('it carries nothing a service on the internet must call into, and billing is answered as not part of it', () => {
    const capabilities = loadConfig({ ...DEPLOYMENTS['dedicated cloud']!, SILO_PRIVATE_INGRESS: 'true' }).cell.capabilities;
    assert.equal(capabilities.has('stripe'), false);
    for (const kept of ['bigquery', 'vertex_ai', 'data_silo', 'warehouse'] as const) assert.ok(capabilities.has(kept), kept);
    assert.ok(leftOutOf(capabilities).has('billing'));
    assert.equal(leftOutOf(loadConfig(DEPLOYMENTS['dedicated cloud']!).cell.capabilities).has('billing'), false, 'a public dedicated cell bills as before');
    assert.ok(problemsOf({ ...DEPLOYMENTS['dedicated cloud'], SILO_PRIVATE_INGRESS: 'true', SILO_APPROVED_CAPABILITIES: 'warehouse,stripe' })
      .some((p) => p.startsWith('SILO_APPROVED_CAPABILITIES: stripe needs its service on the internet to call into the cell')));
  });
});
