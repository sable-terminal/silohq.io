// ENG-630: a release carries the cell's sandbox (the sandbox runner and the two compute runners, ENG-629 and ENG-624),
// and the cell's Fleet agent rolls it with the services: the compute runners first, then the runner, then the
// services, each in its own namespace by its silo.io/component label and given no environment. A release that does not
// carry the sandbox is refused by a cell that has one; a partial sandbox is refused when registered; a failed roll goes
// back with the sandbox too; and a crash looping sandbox pod fails the release's gates as a service's would.

import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { registerRelease, type ReleaseManifest } from '../../src/contracts/fleet-control/release.contract.ts';
import { GATES, readRollout, reportVerdict } from '../../src/contracts/fleet-control/rollout.contract.ts';
import { putReleaseSbom } from '../../src/contracts/fleet-control/sbom.contract.ts';
import { createKubernetesClient } from '../../src/infra/kubernetes.infra.ts';
import { createLogger } from '../../src/infra/logger.infra.ts';
import { createCellReleases, type CellReleases } from '../../src/services/fleet-control/cellRelease.service.ts';
import { createSignalStore, DEFAULT_GATE_SETTINGS } from '../../src/services/fleet-control/cellSignals.service.ts';
import { trustedKey } from '../../src/services/fleet-control/signing.service.ts';
import { createHarness, uuidv7, type Harness } from '../db/harness.helper.ts';
import { sha, startReleaseFleet, type ReleaseFleet } from './agentRelease.helper.ts';
import { startFakeKubernetes, type FakeKubernetes } from './fakeKubernetes.helper.ts';

const REPO = 'registry.example/silo/cells';
const SANDBOX = 'silo-sandbox';
const COMPONENTS = ['compute-python', 'compute-toolchains', 'sandbox-runner'] as const;
const quiet = createLogger({ service: 'fleet-control', cell: 'test-1', release: 'test', level: 'error', write: () => undefined });

let h: Harness;
let dir: string;
let fleet: ReleaseFleet;
let kube: FakeKubernetes;
let releases: CellReleases;
const signals = createSignalStore();

const manifestOf = (releaseId: string, sandbox: readonly string[] = COMPONENTS): ReleaseManifest => ({
  schema: 'silo.release.v1', releaseId, target: 'commercial', cellTemplateVersion: '1.0.0',
  images: (['auth', 'fleet-control'] as const).map((service) => ({ service, digest: sha(`${releaseId}/${service}`), sbom: { format: 'spdx' as const, digest: sha(`${releaseId}/${service}/sbom`) } })),
  ...(sandbox.length === 0 ? {} : {
    components: sandbox.map((component) => ({ component: component as (typeof COMPONENTS)[number], digest: sha(`${releaseId}/${component}`), sbom: { format: 'spdx' as const, digest: sha(`${releaseId}/${component}/sbom`) } })),
  }),
  migrations: [], configurationDigest: sha('config'), flagsDigest: sha('flags'), modelRoutingDigest: sha('routes'),
  agentBinaries: [], capabilities: ['gcs', 'cloud_kms'], securityFix: false,
  provenance: { sourceCommit: 'e'.repeat(40), builder: 'ci' }, builtAt: '2026-12-15T09:00:00.000Z',
});

async function onDev(releaseId: string, sandbox?: readonly string[]): Promise<string> {
  await fleet.portal.call(registerRelease, { params: { releaseId }, body: { manifest: manifestOf(releaseId, sandbox), operatorId: uuidv7() } });
  return (await fleet.promote(releaseId, 'dev')).rolloutId!;
}

async function passed(rolloutId: string, releaseId: string): Promise<void> {
  await fleet.fleetAgent.call(reportVerdict, { params: { rolloutId, cellId: 'test-1' }, body: { releaseId, gates: GATES.map((gate) => ({ gate, passed: true })) } });
  for (let i = 0; (await fleet.portal.call(readRollout, { params: { rolloutId } })).status !== 'completed'; i++) {
    assert.ok(i < 200, `the ${releaseId} rollout completes`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const patched = (since: number) => kube.calls.slice(since).filter((c) => c.method === 'PATCH' && c.path.includes('/deployments/'))
  .map((c) => `${c.path.split('/')[5]}/${c.path.split('/').at(-1)}`);

before(async () => {
  h = await createHarness();
  dir = await mkdtemp(path.join(tmpdir(), 'silo-sandbox-release-'));
  fleet = await startReleaseFleet(h, dir);
  kube = await startFakeKubernetes([
    { name: 'auth-a', service: 'auth', zone: 'europe-west2-a', image: `${REPO}/auth@${sha('r0/auth')}` },
    { name: 'fleet-control-a', service: 'fleet-control', zone: 'europe-west2-a', image: `${REPO}/fleet-control@${sha('r0/fleet-control')}` },
    ...COMPONENTS.map((c) => ({ name: c, service: c, zone: 'europe-west2-a', image: `${REPO}/${c}@${sha(`r0/${c}`)}`, namespace: SANDBOX, component: true })),
  ]);
  releases = createCellReleases({
    services: fleet.fleetAgent, logger: quiet, kube: createKubernetesClient({ where: kube.url, namespace: 'silo' }),
    trusted: [trustedKey(createPublicKey(readFileSync(fleet.releasePublicFile)), 'release')],
    cell: { id: 'test-1', buildTarget: 'commercial', capabilities: new Set(['gcs', 'cloud_kms']) }, channel: 'dev',
    signals, gates: { ...DEFAULT_GATE_SETTINGS, windowMs: 0 },
    // The synthetic tests pass, so the only failing gate is the one under test.
    synthetic: async () => ({ synthetic_question: true, synthetic_subscription: true, synthetic_action: true, synthetic_revert: true }),
    settings: { imageRepository: REPO, migrationSecret: 'silo-migrate', rollTimeoutMs: 5_000, checkEveryMs: 10, sandboxNamespace: SANDBOX },
  });
});

after(async () => {
  await fleet?.close();
  await kube?.close();
  await h?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('a release carries the cell\'s sandbox, and the Fleet agent rolls it with the services (ENG-630)', () => {
  test('a release carries the whole sandbox or none of it, each component once', async () => {
    const register = (releaseId: string, manifest: ReleaseManifest) => fleet.portal.call(registerRelease, { params: { releaseId }, body: { manifest, operatorId: uuidv7() } });
    await assert.rejects(register('rp', manifestOf('rp', ['compute-python', 'sandbox-runner'])), (e: { code?: string; details?: { reason?: string } }) =>
      e.code === 'fleet.manifest_invalid' && e.details?.reason === 'sandbox_partial');
    await assert.rejects(register('rd', manifestOf('rd', ['compute-python', 'compute-python', 'sandbox-runner'])), (e: { details?: { reason?: string } }) =>
      e.details?.reason === 'component_twice');
  });

  test('the compute runners, then the sandbox runner, then the services, each by digest; the sandbox given no environment', async () => {
    const rolloutId = await onDev('r1');
    const since = kube.calls.length;
    assert.equal(await releases.apply(uuidv7()), 'applied');
    assert.deepEqual(patched(since), [
      `${SANDBOX}/compute-python`, `${SANDBOX}/compute-toolchains`, `${SANDBOX}/sandbox-runner`, 'silo/auth-a', 'silo/fleet-control-a',
    ]);
    for (const c of COMPONENTS) {
      assert.equal(kube.imageOf(c), `${REPO}/${c}@${sha(`r1/${c}`)}`);
      const d = kube.deployments.get(c)!;
      assert.equal(d['spec'].template.spec.containers[0].env, undefined, `${c} is given no environment`);
      assert.equal(d['spec'].template.metadata.annotations['silo.io/release'], 'r1', 'its pods are the release\'s, for its gates');
    }
    assert.equal(kube.deployments.get('auth-a')!['spec'].template.spec.containers[0].env[0].value, 'r1', 'the services keep SILO_RELEASE');
    await passed(rolloutId, 'r1');
  });

  test('a release that does not carry the sandbox is refused by a cell that runs one: nothing rolls', async () => {
    const rolloutId = await onDev('r2-bare', []);
    const since = kube.calls.length;
    await assert.rejects(releases.apply(uuidv7()), { code: 'fleet.release_sandbox_missing' });
    assert.deepEqual(patched(since), []);
    for (const c of COMPONENTS) assert.equal(kube.imageOf(c), `${REPO}/${c}@${sha(`r1/${c}`)}`);
    // A refused release gives no verdict; its rollout halts as one with a cell's verdict missing does.
    await fleet.fleetAgent.call(reportVerdict, { params: { rolloutId, cellId: 'test-1' }, body: { releaseId: 'r2-bare', gates: [{ gate: 'crash_loops', passed: false }] } });
    assert.equal((await fleet.portal.call(readRollout, { params: { rolloutId } })).status, 'halted');
  });

  test('a roll that stalls fails the release, and going back brings the sandbox back with the services', async () => {
    kube.stall.add('auth-a');
    await onDev('r3');
    const since = kube.calls.length;
    assert.equal(await releases.apply(uuidv7()), 'failed');
    assert.deepEqual(patched(since), [`${SANDBOX}/compute-python`, `${SANDBOX}/compute-toolchains`, `${SANDBOX}/sandbox-runner`, 'silo/auth-a']);
    assert.equal(kube.imageOf('sandbox-runner'), `${REPO}/sandbox-runner@${sha('r3/sandbox-runner')}`);
    kube.stall.delete('auth-a');
    assert.equal(await releases.apply(uuidv7()), 'rolled_back');
    for (const c of COMPONENTS) assert.equal(kube.imageOf(c), `${REPO}/${c}@${sha(`r1/${c}`)}`, `${c} back on r1`);
    assert.equal(kube.imageOf('auth-a'), `${REPO}/auth@${sha('r1/auth')}`);
  });

  test('a crash looping sandbox pod fails the release\'s crash loop gate, as a service\'s would', async () => {
    const rolloutId = await onDev('r4');
    assert.equal(await releases.apply(uuidv7()), 'applied');
    const map = kube.configMaps.get('silo-fleet-state')!;
    map['data'].state = JSON.stringify({ ...JSON.parse(map['data'].state), at: new Date(Date.now() - 2 * 3_600_000).toISOString() });
    const reported = (release: string, total: number, gauges: Record<string, number> = {}) => ({
      services: ['actions' as const], release, startedAt: new Date(Date.now() - 60_000).toISOString(), reportedAt: new Date().toISOString(),
      requests: { total, refused: 0, errors: 0, latency: [0, total, 0, 0, 0, 0, 0, 0, 0] }, gauges,
    });
    signals.receive('auth-r4', reported('r4', 200));
    signals.receive('relay-r4', reported('r4', 0, { audit_outbox_oldest_seconds: 4 }));
    kube.crash.add('sandbox-runner');
    const since = kube.calls.length;
    assert.equal(await releases.judge(uuidv7()), 'failed');
    assert.ok(kube.calls.slice(since).some((c) => c.method === 'GET' && c.path.startsWith(`/api/v1/namespaces/${SANDBOX}/pods`)), 'the sandbox\'s pods are read');
    const verdict = (await fleet.portal.call(readRollout, { params: { rolloutId } })).verdicts['test-1'];
    assert.deepEqual([verdict!.verdict, [...verdict!.failedGates]], ['fail', ['crash_loops']]);
    kube.crash.delete('sandbox-runner');
  });

  test('a sandbox image\'s SBOM is one the release names: received and checked as a service image\'s is', async () => {
    const spdx = JSON.stringify({ spdxVersion: 'SPDX-2.3', packages: [{ name: 'numpy', externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: 'pkg:pypi/numpy@2.5.5' }] }] });
    const base = manifestOf('r5');
    const manifest: ReleaseManifest = { ...base, components: base.components!.map((c) => (c.component === 'compute-python' ? { ...c, sbom: { format: 'spdx', digest: sha(spdx) } } : c)) };
    await fleet.portal.call(registerRelease, { params: { releaseId: 'r5' }, body: { manifest, operatorId: uuidv7() } });
    const received = await fleet.portal.call(putReleaseSbom, { params: { releaseId: 'r5', sha256: sha(spdx).slice('sha256:'.length) }, body: { document: spdx, operatorId: uuidv7() } });
    assert.deepEqual([received.subject, received.components], ['image:compute-python', 1]);
    await assert.rejects(fleet.portal.call(putReleaseSbom, { params: { releaseId: 'r2-bare', sha256: sha(spdx).slice('sha256:'.length) }, body: { document: spdx, operatorId: uuidv7() } }),
      { code: 'fleet.sbom_not_in_release' }, 'a release without the sandbox names no sandbox SBOM');
  });
});
