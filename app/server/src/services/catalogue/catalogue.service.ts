// catalogue (catalogue: catalogue; spec 16.2, 17.5): browsing connectors (Silo's prebuilt
// ones, certified, and the organisation's own private ones), and installing Silo's prebuilt
// connectors from a signed catalogue release. The marketplace (spec 16.5: promotion of a
// private connector to community, the Silo review, tiers above it and the authors' revenue
// share) was dropped on 2026-11-23: a connector an organisation builds stays its own.
//
// Two pools. Browsing runs on the control pool under the organisation's row-level
// security. The release path writes global rows (organisation_id null), which only the
// migration role may (connect.connectors RLS); it runs on the catalogue's own migration
// login, acting as silo_migrate inside each transaction.

import { planGates } from '../billing/planGates.service.ts';
import type { CELL_KINDS } from '../../config/cell.config.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { NOT_SHARED_REASONS } from '../../contracts/catalogue/catalogue.contract.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { sharedConnectorRepo } from '../../repos/connect/index.repo.ts';
import { recordConnectEvent } from '../connect-registry/connectEvents.service.ts';
import { verify, type KeyObject } from 'node:crypto';
import type { CatalogueEntry, CatalogueRelease } from '../../contracts/catalogue/catalogue.contract.ts';
import { manifestSchema, type Manifest } from '../../contracts/connect/manifest.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases, type Queryable } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { Connector } from '../../models/connect/connector.model.ts';
import { connectorManifestRepo, connectorRepo, oauthClientRepo } from '../../repos/connect/index.repo.ts';
import { maintenanceRepo, outboxRepo } from '../../repos/platform/index.repo.ts';
import { canonicalJsonBytes } from '../../utils/canonicalJson.util.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { validateManifest } from '../connect-registry/registry.service.ts';
import { inlineClientCredentials } from '../connect-registry/inlineClients.service.ts';
import { protocolIssues } from '../connect-runtime/protocols/checks.protocol.ts';
import { keyIdOf, trustedKey, verifyDocument } from '../fleet-control/signing.service.ts';
import type { ConceptTemplateSet } from '../../contracts/fleet-control/conceptTemplates.contract.ts';
import type { SignatureRecord } from '../../contracts/fleet-control/release.contract.ts';
import { auditEventMessage } from '../../contracts/audit/auditEvent.contract.ts';
import { conceptTemplateRepo as cellTemplateRepo, schemaPackRepo as cellPackRepo } from '../../repos/ontology/index.repo.ts';
import type { SchemaPackSet } from '../../contracts/fleet-control/schemaPacks.contract.ts';

export interface CatalogueDeps {
  databases: Databases;
  /** The migration login's pool, for global rows and trust tiers. Undefined: the staff and release paths refuse. */
  migrate: ReturnType<Databases['pool']> | undefined;
  services: ServiceClient;
  logger: Logger;
  releasePublicKey: KeyObject | undefined;
  /** D406: connectors organisations build join the catalogue in a commercial cell only. */
  cellKind: (typeof CELL_KINDS)[number];
}

type NotShared = (typeof NOT_SHARED_REASONS)[number];

/** D406: the protocols of a product's public API, whose manifest describes the product, not the organisation's own estate. */
const PUBLIC_API_PROTOCOLS: ReadonlySet<string> = new Set(['rest', 'graphql', 'soap', 'odata']);
/** Hosts no other organisation could reach, or that name a network rather than a product. */
const PRIVATE_HOST = /(^localhost$|\.local$|\.internal$|\.lan$|\.corp$|\.home$|\.intranet$|^\d{1,3}(\.\d{1,3}){3}$|^\[|:)/i;

/** The hosts a manifest sends requests and sign-in to: its base URL's and its OAuth endpoints'. */
export function hostsOf(manifest: Manifest): string[] {
  const host = (url: string | undefined) => {
    if (url === undefined) return undefined;
    const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(url);
    return m?.[1]?.toLowerCase();
  };
  const endpoints = (manifest.auth as { endpoints?: { authorise?: string; token?: string } }).endpoints;
  return [...new Set([host(manifest.transport.baseUrl), host(endpoints?.authorise), host(endpoints?.token)].filter((h): h is string => h !== undefined))];
}

/**
 * D406: why a manifest an organisation built may not join the catalogue, or undefined where it may: a product's public
 * API over https, reached directly (not through an agent), at hosts that name neither a private network nor the
 * organisation itself (its slug, or a word of its name), nor held in Silo.
 */
export function notShareable(manifest: Manifest, organisation: { slug: string; name: string }): NotShared | undefined {
  if (!PUBLIC_API_PROTOCOLS.has(manifest.protocol.kind) || manifest.transport.store !== undefined) return 'not_a_public_api';
  if (manifest.transport.viaAgent) return 'through_an_agent';
  const base = manifest.transport.baseUrl;
  if (base === undefined || !base.startsWith('https://')) return 'private_address';
  // A tenant's part of a host is a parameter ({params.subdomain}); what is written is the product's.
  const hosts = hostsOf(manifest).map((h) => h.replace(/\{params\.[a-z0-9_]+\}/gi, ''));
  if (hosts.some((h) => PRIVATE_HOST.test(h) || !h.includes('.'))) return 'private_address';
  const words = [organisation.slug, ...organisation.name.toLowerCase().split(/[^a-z0-9]+/)].map((w) => w.toLowerCase()).filter((w) => w.length >= 4);
  if (hosts.some((h) => words.some((w) => h.split(/[.-]/).includes(w) || h.startsWith(`${w}.`)))) return 'names_the_organisation';
  return undefined;
}

/** D406: one system once: its provider and where it is reached. */
export const systemKeyOf = (provider: string, manifest: Manifest): string =>
  `${provider.trim().toLowerCase()}|${(manifest.transport.baseUrl ?? '').toLowerCase().replace(/\/+$/, '')}`.slice(0, 300);

/**
 * Whether the document carries a client ID or secret, the organisation's own registered ones (live or revoked) searched
 * for by value: none is ever shared (Tommy, 2026-12-02). They are kept under OAuth apps and the connections' sign-in
 * fields, never in what joins the catalogue.
 */
async function carriesClientId(db: Queryable, document: unknown): Promise<boolean> {
  const clientIds = (await oauthClientRepo.listForOrganisation(db, true, 5_000)).map((c) => c.clientId);
  return inlineClientCredentials(document, 'share', clientIds).length > 0;
}

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** Domain separation: a catalogue signature never passes as a release, channel or bundle one. */
export const CATALOGUE_SIGNATURE_PREFIX = 'silo.catalogue.v1\u0000';
export const catalogueMessage = (release: CatalogueRelease): Buffer =>
  Buffer.concat([Buffer.from(CATALOGUE_SIGNATURE_PREFIX, 'utf8'), canonicalJsonBytes(release)]);

const hashOf = (document: unknown): Buffer => sha256(canonicalJsonBytes(document));
const documentOf = (manifest: Manifest): Record<string, unknown> => JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;

export function createCatalogue(deps: CatalogueDeps) {
  const control = deps.databases.pool('control');


  /** A transaction as the migration role: global rows, trust tiers, every organisation. */
  async function asMigrate<T>(work: (db: Queryable) => Promise<T>): Promise<T> {
    if (deps.migrate === undefined) {
      throw new AppError('unavailable', 'the catalogue has no migration login here (CATALOGUE_DATABASE_URL)', { code: 'catalogue.migrate_unconfigured' });
    }
    return inTransaction(deps.migrate, {}, async (db) => {
      await maintenanceRepo.actAsMigrate(db);
      return work(db);
    });
  }

  /** A super admin's decision: connection.policy_authority, held organisation-wide. */
  async function demandSuperAdmin(ctx: Context, why: string): Promise<void> {
    const decision = await deps.services.call(authorise, { body: { permission: 'connection.policy_authority', organisationWide: true } },
      { request: ctx.request, correlationId: ctx.correlationId });
    if (decision.decision !== 'allow') throw new AppError('forbidden', why, { code: 'catalogue.not_permitted', details: { permission: 'connection.policy_authority' } });
  }

  async function entryOf(db: Queryable, connector: Connector, organisationId: string): Promise<CatalogueEntry> {
    const current = await connectorManifestRepo.current(db, connector.id);
    const protocol = current === undefined ? undefined : manifestSchema.safeParse(current.document);
    return {
      id: connector.id, kind: connector.kind, slug: connector.slug, name: connector.name, provider: connector.provider,
      description: connector.description, trustTier: connector.trustTier, sourceRoute: connector.sourceRoute, status: connector.status,
      authoredHere: connector.organisationId === organisationId,
      hosts: protocol?.success ? hostsOf(protocol.data) : [],
      current: current === undefined ? null : { manifestId: current.id, version: current.version, protocol: protocol?.success ? protocol.data.protocol.kind : 'unknown' },
    };
  }


  return {
    /**
     * Fleet's signed concept template set (22.7; D210): Silo's signature verified before any row
     * is written; each newly reviewed template installed and each withdrawn one withdrawn, every
     * organisation told. A set seen before changes nothing.
     */
    async installConceptTemplates(set: ConceptTemplateSet, signatures: SignatureRecord[], correlationId: string) {
      if (deps.releasePublicKey === undefined) {
        throw new AppError('configuration', 'the catalogue has no release key to verify Fleet\'s set (CATALOGUE_RELEASE_PUBLIC_KEY_FILE)', { code: 'catalogue.release_key_missing' });
      }
      verifyDocument('templates', set, signatures, [trustedKey(deps.releasePublicKey, 'release')], ['release']);
      return asMigrate(async (db) => {
        let installed = 0;
        let withdrawn = 0;
        let unchanged = 0;
        const tell = (event: 'template_reviewed' | 'template_withdrawn', t: ConceptTemplateSet['templates'][number]) => outboxRepo.insertForEveryOrganisation(db, {
          topic: auditEventMessage.topic, event: auditEventMessage.name, schemaVersion: auditEventMessage.version, correlationId,
          payload: auditEventMessage.schema.parse({
            event, actor: { kind: 'service', service: 'catalogue' }, subjectMembershipId: null, scopeId: null, resource: { type: 'concept_template', id: t.id },
            purposeSessionId: null, operatorAccessSessionId: null, ipHash: null,
            detail: { name: t.name.slice(0, 200), fields: t.fieldNames.length, revision: t.revision },
          }),
        });
        for (const t of set.templates) {
          const here = await cellTemplateRepo.findById(db, t.id);
          if (here === undefined) {
            await cellTemplateRepo.install(db, {
              id: t.id, name: t.name, fieldNames: t.fieldNames, revision: t.revision, authoredBy: t.authoredBy, reviewedBy: t.reviewedBy, reviewedAt: t.reviewedAt, status: t.status,
            });
            if (t.status === 'reviewed') {
              installed += 1;
              await tell('template_reviewed', t);
            } else {
              unchanged += 1;
            }
          } else if (t.status === 'withdrawn' && here.status !== 'withdrawn') {
            await cellTemplateRepo.withdraw(db, t.id);
            withdrawn += 1;
            await tell('template_withdrawn', t);
          } else {
            unchanged += 1;
          }
        }
        return { installed, withdrawn, unchanged };
      });
    },

    /**
     * Fleet's signed vendor schema pack set (C.H.A.O.S stage 7): Silo's signature verified before any row is written;
     * each newly reviewed pack installed and each withdrawn one withdrawn. A set seen before changes nothing.
     */
    async installSchemaPacks(set: SchemaPackSet, signatures: SignatureRecord[]) {
      if (deps.releasePublicKey === undefined) {
        throw new AppError('configuration', 'the catalogue has no release key to verify Fleet\'s set (CATALOGUE_RELEASE_PUBLIC_KEY_FILE)', { code: 'catalogue.release_key_missing' });
      }
      verifyDocument('schema_packs', set, signatures, [trustedKey(deps.releasePublicKey, 'release')], ['release']);
      return asMigrate(async (db) => {
        let installed = 0;
        let withdrawn = 0;
        let unchanged = 0;
        for (const p of set.packs) {
          const here = await cellPackRepo.findById(db, p.id);
          if (here === undefined) {
            await cellPackRepo.install(db, {
              id: p.id, vendor: p.vendor, product: p.product, source: p.source, links: p.links, revision: p.revision,
              authoredBy: p.authoredBy, reviewedBy: p.reviewedBy, reviewedAt: p.reviewedAt, status: p.status,
            });
            if (p.status === 'reviewed') installed += 1; else unchanged += 1;
          } else if (p.status === 'withdrawn' && here.status !== 'withdrawn') {
            await cellPackRepo.withdraw(db, p.id);
            withdrawn += 1;
          } else {
            unchanged += 1;
          }
        }
        return { installed, withdrawn, unchanged };
      });
    },

    async browse(ctx: Context, filter: { tier?: string | undefined; kind?: string | undefined; q?: string | undefined; limit: number }) {
      const organisationId = ctx.request.organisationId!;
      return inTransaction(control, ctx.request, async (db) => {
        // A self-serve plan lists certified prebuilt connectors only (D76).
        // D406: and the connectors shared in a commercial cell, which are catalogue connectors, not built by the organisation.
        const prebuiltOnly = (await planGates(db, organisationId)).prebuiltOnly;
        if (prebuiltOnly && filter.tier !== undefined && filter.tier !== 'certified' && filter.tier !== 'shared') return [];
        const rows = (await connectorRepo.browse(db, { tier: filter.tier, kind: filter.kind, search: filter.q, limit: filter.limit }))
          .filter((row) => !prebuiltOnly || row.organisationId === null)
          .filter((row) => row.kind !== 'shared' || deps.cellKind === 'commercial');
        const entries: CatalogueEntry[] = [];
        for (const row of rows) entries.push(await entryOf(db, row, organisationId));
        return entries;
      }, { readOnly: true });
    },

    // ------------------------------------------------------------------------- D406: shared connectors

    /**
     * A connector the organisation built, offered to the cell's catalogue once a connection of it is live: in a commercial
     * cell, with the organisation's switch on, its current manifest copied as a catalogue connector of kind shared (no
     * author named, no credential, no record), once per system; a newer version from the same connector updates it. Said
     * to the organisation as connector_shared, by reference.
     */
    async share(ctx: Context, connectorId: string): Promise<{ outcome: 'shared' | 'updated' | 'unchanged' | 'not_shared'; reason: NotShared | null; sharedConnectorId: string | null }> {
      const organisationId = ctx.request.organisationId!;
      const no = (reason: NotShared, sharedConnectorId: string | null = null) => ({ outcome: 'not_shared' as const, reason, sharedConnectorId });
      if (deps.cellKind !== 'commercial') return no('not_commercial');
      const read = await inTransaction(control, ctx.request, async (db) => {
        const current = await connectorManifestRepo.current(db, connectorId);
        const parsed = current === undefined ? undefined : manifestSchema.safeParse(current.document);
        return {
          connector: await connectorRepo.findById(db, connectorId),
          current,
          organisation: await organisationRepo.findById(db, organisationId),
          // The document as it would join the catalogue, searched under the organisation's own row-level security.
          clientInside: parsed?.success === true && await carriesClientId(db, documentOf(parsed.data)),
        };
      }, { readOnly: true });
      const { connector, current, organisation } = read;
      if (connector === undefined || current === undefined || organisation === undefined || connector.organisationId !== organisationId || connector.kind !== 'private'
        || (connector.sourceRoute !== 'ai' && connector.sourceRoute !== 'visual')) return no('not_built_here');
      if (!organisation.connectorsShared) return no('sharing_off');
      const parsed = manifestSchema.safeParse(current.document);
      if (!parsed.success) return no('not_a_public_api');
      const manifest = parsed.data;
      const why = notShareable(manifest, organisation);
      if (why !== undefined) return no(why);
      if (read.clientInside) return no('carries_a_client_id');
      const key = systemKeyOf(connector.provider, manifest);
      const document = documentOf(manifest);
      const hash = hashOf(document);
      const done = await asMigrate(async (db) => {
        const mine = await sharedConnectorRepo.liveFromSource(db, connector.id);
        const listed = mine ?? await sharedConnectorRepo.liveForSystem(db, key);
        if (listed !== undefined && listed.sourceConnectorId !== connector.id) return no('already_listed', listed.connectorId);
        if (listed === undefined) {
          // A connector withdrawn by this organisation is not shared again on its own.
          if (await sharedConnectorRepo.withdrawnFromSource(db, connector.id)) return no('withdrawn_here');
        }
        let target = listed === undefined ? undefined : await connectorRepo.findById(db, listed.connectorId);
        if (target === undefined) {
          let slug = connector.slug;
          for (let n = 2; await connectorRepo.findGlobalBySlug(db, slug) !== undefined; n++) slug = `${connector.slug}-${n}`.slice(0, 63);
          target = await connectorRepo.insert(db, {
            id: uuidv7(), organisationId: null, kind: 'shared', slug, name: manifest.identity.name, provider: connector.provider,
            description: null, trustTier: 'shared', sourceRoute: connector.sourceRoute, status: 'active',
          });
        }
        const existing = await connectorManifestRepo.findByConnectorIdAndVersion(db, { connectorId: target.id, version: manifest.identity.version });
        if (listed !== undefined && existing !== undefined) return { outcome: 'unchanged' as const, reason: null, sharedConnectorId: target.id };
        if (existing === undefined) {
          await connectorManifestRepo.supersedeCurrent(db, target.id);
          await connectorManifestRepo.insert(db, {
            id: uuidv7(), organisationId: null, connectorId: target.id, version: manifest.identity.version, document: document as never,
            documentHash: hash, schemaVersion: manifest.schemaVersion, sourceRoute: connector.sourceRoute,
          });
        }
        if (listed === undefined) {
          await sharedConnectorRepo.insert(db, { connectorId: target.id, systemKey: key, sourceOrganisationId: organisationId, sourceConnectorId: connector.id, sourceManifestId: current.id });
        } else {
          await sharedConnectorRepo.setSourceManifest(db, target.id, current.id);
        }
        return { outcome: listed === undefined ? 'shared' as const : 'updated' as const, reason: null, sharedConnectorId: target.id };
      });
      if (done.outcome === 'shared' || done.outcome === 'updated') {
        await inTransaction(control, ctx.request, (db) => recordConnectEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'connector_shared', service: 'catalogue', resourceType: 'connector', resourceId: connector.id,
          detail: { shared_connector_id: done.sharedConnectorId, outcome: done.outcome, version: manifest.identity.version },
        }));
        deps.logger.info('a connector joined the catalogue', { event: 'catalogue.connector_shared', organisationId, resourceId: done.sharedConnectorId ?? undefined });
      }
      return done;
    },

    /** Whether one of the organisation's connectors is shared (its own share, by row-level security). */
    async shareOf(ctx: Context, connectorId: string) {
      const organisationId = ctx.request.organisationId!;
      const available = deps.cellKind === 'commercial';
      return inTransaction(control, ctx.request, async (db) => {
        const connector = await connectorRepo.findById(db, connectorId);
        if (connector === undefined || connector.organisationId !== organisationId) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
        const live = await sharedConnectorRepo.liveFromSource(db, connectorId);
        if (live !== undefined) return { available, shared: true, sharedConnectorId: live.connectorId, sharedAt: live.sharedAt, reason: null };
        const organisation = await organisationRepo.findById(db, organisationId);
        const current = await connectorManifestRepo.current(db, connectorId);
        const parsed = current === undefined ? undefined : manifestSchema.safeParse(current.document);
        const reason: NotShared | null = !available ? 'not_commercial' : organisation?.connectorsShared === false ? 'sharing_off'
          : parsed?.success === true && organisation !== undefined
            ? notShareable(parsed.data, organisation) ?? (await carriesClientId(db, documentOf(parsed.data)) ? 'carries_a_client_id' : null)
            : null;
        return { available, shared: false, sharedConnectorId: null, sharedAt: null, reason };
      }, { readOnly: true });
    },

    /** Stops offering one of the organisation's connectors: none is made from it again; those made keep working. A super admin's. */
    async withdrawShare(ctx: Context, connectorId: string) {
      const organisationId = ctx.request.organisationId!;
      await demandSuperAdmin(ctx, 'whether a connector stays in the catalogue is a super admin\'s to decide');
      const live = await inTransaction(control, ctx.request, (db) => sharedConnectorRepo.liveFromSource(db, connectorId), { readOnly: true });
      if (live === undefined) return { withdrawn: false };
      await asMigrate(async (db) => {
        await sharedConnectorRepo.withdraw(db, live.connectorId, new Date().toISOString());
        await connectorRepo.withdrawShared(db, live.connectorId);
      });
      await inTransaction(control, ctx.request, (db) => recordConnectEvent(db, {
        organisationId, correlationId: ctx.correlationId, event: 'connector_share_withdrawn', membershipId: ctx.request.membershipId ?? null,
        resourceType: 'connector', resourceId: connectorId, detail: { shared_connector_id: live.connectorId },
      }));
      return { withdrawn: true };
    },

    async sharing(ctx: Context) {
      const organisation = await inTransaction(control, ctx.request, (db) => organisationRepo.findById(db, ctx.request.organisationId!), { readOnly: true });
      return { available: deps.cellKind === 'commercial', enabled: deps.cellKind === 'commercial' && organisation?.connectorsShared !== false };
    },

    /** The organisation's switch: a super admin's. Off stops future shares; what is shared stays until withdrawn. */
    async setSharing(ctx: Context, enabled: boolean) {
      const organisationId = ctx.request.organisationId!;
      await demandSuperAdmin(ctx, 'whether the connectors your organisation builds join the catalogue is a super admin\'s to set');
      if (deps.cellKind !== 'commercial') {
        throw new AppError('conflict', 'connectors are shared in Silo\'s commercial cells only, never in this one', { code: 'catalogue.sharing_unavailable' });
      }
      await inTransaction(control, ctx.request, async (db) => {
        const organisation = await organisationRepo.findById(db, organisationId);
        if (organisation === undefined || organisation.connectorsShared === enabled) return;
        await organisationRepo.update(db, organisationId, { connectorsShared: enabled });
        await recordConnectEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'connector_sharing_changed', membershipId: ctx.request.membershipId ?? null,
          resourceType: 'connector', resourceId: organisationId, detail: { from: enabled ? 'off' : 'on', to: enabled ? 'on' : 'off' },
        });
      });
      return { available: true, enabled };
    },

    // ------------------------------------------------------------------------- releases

    /**
     * A signed catalogue release: verified, then every manifest validated exactly as any
     * manifest is, then installed in one transaction, or refused whole. A version already
     * installed with the same document is left alone; a different document under an
     * installed version is refused, because versions never change.
     */
    async install(release: CatalogueRelease, signature: string, keyId: string): Promise<{ installed: number; unchanged: number }> {
      const key = deps.releasePublicKey;
      if (key === undefined) throw new AppError('unavailable', 'no catalogue release key is configured', { code: 'catalogue.release_key_unconfigured' });
      if (keyId !== keyIdOf(key) || !verify(null, catalogueMessage(release), key, Buffer.from(signature, 'base64url'))) {
        throw new AppError('integrity', 'the catalogue release signature does not verify', { code: 'catalogue.signature_invalid' });
      }
      const prepared = release.connectors.map((entry, i) => {
        let manifest: Manifest;
        try {
          const { manifest: parsed, expressionIssues } = validateManifest(entry.document);
          if (expressionIssues.length > 0 || protocolIssues(parsed).length > 0) throw new Error('refused');
          manifest = parsed;
        } catch {
          throw new AppError('integrity', 'a manifest in the release is refused; nothing was installed', {
            code: 'catalogue.release_manifest_invalid', details: { index: i, slug: entry.slug },
          });
        }
        const document = documentOf(manifest);
        return { entry, manifest, document, hash: hashOf(document) };
      });
      return asMigrate(async (db) => {
        let installed = 0;
        let unchanged = 0;
        for (const { entry, manifest, document, hash } of prepared) {
          let connector = await connectorRepo.findGlobalBySlug(db, entry.slug);
          if (connector !== undefined && connector.kind !== 'prebuilt') {
            throw new AppError('conflict', 'a community connector holds a slug the release uses', { code: 'catalogue.slug_taken', details: { slug: entry.slug } });
          }
          connector ??= await connectorRepo.insert(db, {
            id: uuidv7(), organisationId: null, kind: 'prebuilt', slug: entry.slug, name: entry.name, provider: entry.provider,
            description: entry.description ?? null, trustTier: 'certified', sourceRoute: 'catalogue', status: 'active',
          });
          const existing = await connectorManifestRepo.findByConnectorIdAndVersion(db, { connectorId: connector.id, version: manifest.identity.version });
          if (existing !== undefined) {
            if (!existing.documentHash.equals(hash)) {
              throw new AppError('integrity', 'the release changes an installed version; versions never change', {
                code: 'catalogue.version_changed', details: { slug: entry.slug, version: manifest.identity.version },
              });
            }
            unchanged += 1;
            continue;
          }
          await connectorManifestRepo.supersedeCurrent(db, connector.id);
          await connectorManifestRepo.insert(db, {
            id: uuidv7(), organisationId: null, connectorId: connector.id, version: manifest.identity.version, document: document as never,
            documentHash: hash, schemaVersion: manifest.schemaVersion, sourceRoute: 'catalogue',
          });
          installed += 1;
        }
        deps.logger.info('catalogue release installed', { event: 'catalogue.release_installed', count: installed });
        return { installed, unchanged };
      });
    },
  };
}

export type Catalogue = ReturnType<typeof createCatalogue>;
