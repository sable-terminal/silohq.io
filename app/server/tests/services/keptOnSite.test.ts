// ENG-593: the sovereign build keeps a Silo's copies only on site, in a store reached through the
// organisation's own Silo Agent (services/connect-runtime/keptOnSite.service.ts), and its releases
// carry the Warehouse services, never BigQuery (services/fleet-control/manifest.service.ts).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import type { ReleaseManifest } from '../../src/contracts/fleet-control/release.contract.ts';
import { keptOnSite, requireOnSite } from '../../src/services/connect-runtime/keptOnSite.service.ts';
import { SOVEREIGN_EXCLUDED_SERVICES, validateManifest } from '../../src/services/fleet-control/manifest.service.ts';

/** Only what the rule reads: the protocol and whether the agent reaches it. */
const store = (protocol: Record<string, string>, viaAgent: boolean) => ({ protocol, transport: { viaAgent } }) as unknown as Manifest;

describe('where the sovereign build keeps a Silo\'s copies (ENG-593)', () => {
  test('on site is a database, file share or SFTP server reached through the Silo Agent', () => {
    for (const dialect of ['postgres', 'mysql', 'sqlserver', 'oracle']) assert.equal(keptOnSite(store({ kind: 'sql', dialect }, true)), true, dialect);
    assert.equal(keptOnSite(store({ kind: 'file_share' }, true)), true);
    assert.equal(keptOnSite(store({ kind: 'sftp' }, true)), true);
    for (const dialect of ['snowflake', 'databricks', 'bigquery']) assert.equal(keptOnSite(store({ kind: 'sql', dialect }, false)), false, dialect);
    assert.equal(keptOnSite(store({ kind: 'sftp' }, false)), false, 'an SFTP server the cell reaches itself');
    assert.equal(keptOnSite(store({ kind: 'rest' }, false)), false, 'a bucket');
  });

  test('refused only where the cell keeps copies on site only, saying what is kept where', () => {
    const cloud = store({ kind: 'sql', dialect: 'snowflake' }, false);
    assert.doesNotThrow(() => requireOnSite({ onSiteOnly: false }, cloud, 'rows'));
    assert.doesNotThrow(() => requireOnSite({}, cloud, 'rows'));
    assert.doesNotThrow(() => requireOnSite({ onSiteOnly: true }, store({ kind: 'sql', dialect: 'postgres' }, true), 'rows'));
    assert.throws(() => requireOnSite({ onSiteOnly: true }, cloud, 'rows'), { code: 'silo_store.not_on_site' });
    assert.throws(() => requireOnSite({ onSiteOnly: true }, store({ kind: 'rest' }, false), 'files'), { code: 'silo_files.not_on_site' });
  });

  test('a sovereign release carries the Warehouse services and capability, never BigQuery', () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    const image = (service: string) => ({ service, digest, sbom: digest });
    const release = (images: string[], capabilities: string[]) => ({
      schema: 'silo.release.v1', releaseId: '2026.12.14-1', target: 'sovereign', commercialRelease: '2026.12.14-0', cellTemplateVersion: '1.0.0',
      images: images.map(image), migrations: [], configurationDigest: digest, flagsDigest: digest, modelRoutingDigest: digest,
      agentBinaries: [], capabilities,
    }) as unknown as ReleaseManifest;
    const warehouse = ['warehouse-provisioner', 'warehouse-schema', 'warehouse-sync', 'warehouse-reconcile', 'warehouse-access'];
    assert.deepEqual(SOVEREIGN_EXCLUDED_SERVICES, ['discovery', 'billing']);
    assert.doesNotThrow(() => validateManifest(release(['connect-runtime', ...warehouse], ['siloes_capture', 'warehouse'])));
    assert.throws(() => validateManifest(release(['connect-runtime'], ['warehouse', 'bigquery'])),
      (error: { details?: { reason?: string } }) => error.details?.reason === 'sovereign_capability');
    assert.throws(() => validateManifest(release(['discovery'], [])), (error: { details?: { reason?: string } }) => error.details?.reason === 'sovereign_service');
  });
});
