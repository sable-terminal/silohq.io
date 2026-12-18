// catalogue: the connector catalogue (docs/siloServiceCatalogue.doc.md; spec 16.2, 17.5).
//
// - Browse: Silo's prebuilt connectors (certified) and the organisation's own private ones.
// - Prebuilt connectors arrive as a catalogue release from Fleet, signed, installed whole
//   or not at all; the release path is called by fleet-control.
// The marketplace of spec 16.5 (community promotion, its review, the tiers above it and the
// authors' revenue share) was dropped on 2026-11-23. D406, the connector network effect: in a
// commercial cell only, a connector an organisation builds joins the cell's catalogue once a
// connection of it is live (kind shared), naming no author; never in a sovereign, dedicated or
// self-managed cell.

import { z } from 'zod';
import { conceptTemplateSet } from '../fleet-control/conceptTemplates.contract.ts';
import { schemaPackSet } from '../fleet-control/schemaPacks.contract.ts';
import { signatureRecord } from '../fleet-control/release.contract.ts';
import { connectorSchema } from '../../schemas/connect/connector.schema.ts';
import { defineContract } from '../endpoint.contract.ts';

const TENANT_CALLERS = ['gateway', 'connector-builder', 'visual-builder'] as const;

export const catalogueEntry = connectorSchema.pick({
  id: true, kind: true, slug: true, name: true, provider: true, description: true, trustTier: true, sourceRoute: true, status: true,
}).extend({
  /** True when this organisation wrote it: its private connectors. */
  authoredHere: z.boolean(),
  /** D406: where a connection of it sends its requests and sign-in: the hosts its manifest names. */
  hosts: z.array(z.string()),
  current: z.object({ manifestId: z.uuid(), version: z.string(), protocol: z.string() }).nullable(),
});
export type CatalogueEntry = z.infer<typeof catalogueEntry>;

export const browseCatalogue = defineContract({
  service: 'catalogue', name: 'browseCatalogue', method: 'GET', path: '/v1/catalogue/connectors', callers: TENANT_CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    tier: z.enum(['private', 'certified', 'shared']).optional(),
    kind: z.enum(['prebuilt', 'private', 'shared']).optional(),
    /** A plain substring of the name. */
    q: z.string().trim().min(2).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }),
  response: z.object({ connectors: z.array(catalogueEntry) }),
});

// ----------------------------------------------------------------------------- D406: shared connectors

/** Why a connector was not shared: said to the organisation that built it. */
export const NOT_SHARED_REASONS = [
  'not_commercial', 'sharing_off', 'not_built_here', 'not_a_public_api', 'through_an_agent', 'private_address', 'names_the_organisation',
  'already_listed', 'withdrawn_here', 'carries_a_client_id',
] as const;

const shareView = z.object({
  /** shared: joined the catalogue now; updated: a newer version of one already shared; unchanged: as shared already. */
  outcome: z.enum(['shared', 'updated', 'unchanged', 'not_shared']),
  reason: z.enum(NOT_SHARED_REASONS).nullable(),
  /** The catalogue connector it is, where shared. */
  sharedConnectorId: z.uuid().nullable(),
});

/** A connector the organisation built, offered to the cell's catalogue once a connection of it is live (connect-registry asks). */
export const shareConnector = defineContract({
  service: 'catalogue', name: 'shareConnector', method: 'POST', path: '/v1/catalogue/shares', callers: ['connect-registry'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ connectorId: z.uuid() }),
  response: shareView,
});

/** Whether one of the organisation's connectors is shared, for its page. */
export const getConnectorShare = defineContract({
  service: 'catalogue', name: 'getConnectorShare', method: 'GET', path: '/v1/catalogue/shares/:connectorId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid() }),
  response: z.object({
    available: z.boolean(),
    shared: z.boolean(),
    sharedConnectorId: z.uuid().nullable(),
    sharedAt: z.string().nullable(),
    /** Why it is not, where it could be and is not. */
    reason: z.enum(NOT_SHARED_REASONS).nullable(),
  }),
});

/** Stops offering one of the organisation's connectors: no new connection is made from it; those made keep working. */
export const withdrawConnectorShare = defineContract({
  service: 'catalogue', name: 'withdrawConnectorShare', method: 'POST', path: '/v1/catalogue/shares/:connectorId/withdrawal', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid() }),
  response: z.object({ withdrawn: z.boolean() }),
});

/** The organisation's switch: whether the connectors it builds join the catalogue (on by default; commercial cells only). */
export const getConnectorSharing = defineContract({
  service: 'catalogue', name: 'getConnectorSharing', method: 'GET', path: '/v1/catalogue/sharing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ available: z.boolean(), enabled: z.boolean() }),
});

export const setConnectorSharing = defineContract({
  service: 'catalogue', name: 'setConnectorSharing', method: 'PUT', path: '/v1/catalogue/sharing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ enabled: z.boolean() }),
  response: z.object({ available: z.boolean(), enabled: z.boolean() }),
});

export const catalogueRelease = z.strictObject({
  /** The release identifier Fleet gives the catalogue. */
  version: z.string().regex(/^[A-Za-z0-9._+-]{1,64}$/),
  connectors: z.array(z.strictObject({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    name: z.string().trim().min(1).max(200),
    provider: z.string().trim().min(1).max(200),
    description: z.string().max(2_000).optional(),
    /** A manifest document: validated exactly as any manifest is before anything is installed. */
    document: z.record(z.string(), z.json()),
  })).min(1).max(1_000),
});
export type CatalogueRelease = z.infer<typeof catalogueRelease>;

export const installCatalogueRelease = defineContract({
  service: 'catalogue', name: 'installCatalogueRelease', method: 'POST', path: '/v1/catalogue/releases', callers: ['fleet-control'],
  // Installing a release again installs nothing new.
  context: 'none', idempotency: 'none',
  // Callers wait this long for it (the UI walkthrough: a route's listener otherwise cuts it off at 30 seconds).
  timeoutMs: 120_000,
  body: z.strictObject({
    release: catalogueRelease,
    /** Ed25519 over "silo.catalogue.v1\0" and the release's canonical JSON. */
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
    keyId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  response: z.object({ installed: z.number().int(), unchanged: z.number().int() }),
  maxBodyBytes: 16 * 1024 * 1024,
});

/**
 * Concept templates (spec 22.7; D210): the cell's Fleet agent hands the catalogue Fleet's signed
 * set; the catalogue verifies Silo's signature, then installs each newly reviewed template and
 * withdraws each one Fleet withdrew, telling every organisation (template_reviewed,
 * template_withdrawn): it is the one thing every tenant of the cell shares.
 */
/**
 * Vendor schema packs (C.H.A.O.S stage 7): the cell's Fleet agent hands the catalogue Fleet's signed set; the catalogue
 * verifies Silo's signature, then installs each newly reviewed pack and withdraws each one Fleet withdrew.
 */
export const installSchemaPacks = defineContract({
  service: 'catalogue', name: 'installSchemaPacks', method: 'POST', path: '/v1/schema-packs', callers: ['fleet-control'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({ set: schemaPackSet, signatures: z.array(signatureRecord).min(1).max(4) }),
  response: z.object({ installed: z.int().min(0), withdrawn: z.int().min(0), unchanged: z.int().min(0) }),
  maxBodyBytes: 8 * 1024 * 1024,
});

export const installConceptTemplates = defineContract({
  service: 'catalogue', name: 'installConceptTemplates', method: 'POST', path: '/v1/concept-templates', callers: ['fleet-control'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({ set: conceptTemplateSet, signatures: z.array(signatureRecord).min(1).max(4) }),
  response: z.object({ installed: z.int().min(0), withdrawn: z.int().min(0), unchanged: z.int().min(0) }),
  maxBodyBytes: 4 * 1024 * 1024,
});
