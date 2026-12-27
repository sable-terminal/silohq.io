// The build routes in the product (spec 16.3, 16.4, 16.6): the AI builder, the visual builder
// with its YAML view, and probing a connection's structure.
//
// Each route asks connector.build, which every member holds by default (spec 16.6). The
// services then apply the finer rules themselves: the registry's connector.edit and
// connection.create, and the sandbox's owner (or connection.manage where it is owned) for
// probing, previewing and confirming. Verifying a build needs connector.verify, decided by the
// registry when the person confirms.

import {
  confirmBuild as confirm, draftConnector as draft, getBuild as get, getConnectorDraft as readDraft, previewBuild as preview, probeBuild as probe,
  getSetupEnvironment as setupEnvironment, provisionConnection as provisioning, rebuildConnection as rebuild, repairSignIn,
  startConnectorDraft as startDraft,
} from '../connector-builder/build.contract.ts';
import {
  changeConnectorBatchItem as changeBatchItem, getConnectorBatch as readBatch, listConnectorBatches as listBatches,
  startConnectorBatch as startBatch, testConnectorBatch as testBatch,
} from '../connector-builder/batch.contract.ts';
import { getOwnManifestDocument as ownDocument, listManifestVersions as versions } from '../connect-registry/connector.contract.ts';
import { inferConnection as infer, startConnectionInference as startInfer, readConnectionInference as readInfer } from '../schema-inference/inference.contract.ts';
import {
  convertDraft as convert, importDraft as importing, publishDraft as publish, setBuildSecrets as secrets, tryDraft as attempt, validateDraft as validate,
} from '../visual-builder/builder.contract.ts';
import { z } from 'zod';
import { definePublicRoute } from './publicRoute.contract.ts';
import * as db from '../connector-builder/database.contract.ts';

const build = { permission: 'connector.build' } as const;

// ENG-768: a database, connected from its own tables through the Silo Agent; on every plan.
export const connectDatabase = definePublicRoute({
  name: 'connectDatabase', method: 'POST', path: '/connect/databases', session: 'complete', permission: build,
  body: db.connectDatabase.body, response: db.connectDatabase.response, status: 201,
  forwards: db.connectDatabase, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const readDatabaseTables = definePublicRoute({
  name: 'readDatabaseTables', method: 'POST', path: '/connect/databases/:connectionId/tables', session: 'complete', permission: build,
  params: db.readDatabaseTables.params, body: db.readDatabaseTables.body, response: db.readDatabaseTables.response,
  forwards: db.readDatabaseTables, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const draftConnector = definePublicRoute({
  name: 'draftConnector', method: 'POST', path: '/connect/builds', session: 'complete', permission: build,
  body: draft.body, response: draft.response, status: 201,
  forwards: draft, call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** D368: a draft from documentation, written in the background; followed by getConnectorDraft. */
export const startConnectorDraft = definePublicRoute({
  name: 'startConnectorDraft', method: 'POST', path: '/connect/drafts', session: 'complete', permission: build,
  body: startDraft.body, response: startDraft.response, status: 202,
  forwards: startDraft, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const getConnectorDraft = definePublicRoute({
  name: 'getConnectorDraft', method: 'GET', path: '/connect/drafts/:draftId', session: 'complete', permission: build,
  params: readDraft.params, response: readDraft.response,
  forwards: readDraft, call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** D431: what the provider's sign-in page said when it refused, as the person saw it (a provider that never returns to Silo). */
export const reportSignInRefusal = definePublicRoute({
  name: 'reportSignInRefusal', method: 'POST', path: '/connect/builds/:connectionId/sign-in-repairs', session: 'complete', permission: build,
  params: repairSignIn.params, body: z.strictObject({ said: z.string().trim().min(1).max(2_000) }), response: repairSignIn.response, status: 202,
  forwards: repairSignIn, call: (input) => ({ params: input.params, body: { said: input.body.said, source: 'person' as const } }), reply: (output) => output,
});

/**
 * D433: "Set it up for me". The values are a person's credential for the provider's own tool: sealed at once by the
 * builder, never kept. Whoever may build the connection asks (its owner, or connection.manage where it is owned).
 */
export const provisionConnection = definePublicRoute({
  name: 'provisionConnection', method: 'POST', path: '/connect/builds/:connectionId/provisions', session: 'complete',
  decidedByService: 'connector-builder: the connection\'s owner, or connection.manage where it is owned (D433)',
  params: provisioning.params, body: provisioning.body, response: provisioning.response, status: 202,
  forwards: provisioning, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const getSetupEnvironment = definePublicRoute({
  name: 'getSetupEnvironment', method: 'GET', path: '/connect/setup-environment', session: 'complete',
  decidedByService: 'connector-builder: whether this Silo runs providers\' own tools, to anyone signed in (D432)',
  response: setupEnvironment.response, forwards: setupEnvironment, call: () => ({}), reply: (output) => output,
});

/** D378: "Read it again" on a connection in use. */
export const rebuildConnection = definePublicRoute({
  name: 'rebuildConnection', method: 'POST', path: '/connect/builds/:connectionId/rebuilds', session: 'complete', permission: build,
  params: rebuild.params, response: rebuild.response, status: 202,
  forwards: rebuild, call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const probeBuild = definePublicRoute({
  name: 'probeBuild', method: 'POST', path: '/connect/builds/:connectionId/probes', session: 'complete', permission: build,
  params: probe.params, response: probe.response, status: 202,
  forwards: probe, call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const getBuild = definePublicRoute({
  name: 'getBuild', method: 'GET', path: '/connect/builds/:connectionId', session: 'complete', permission: build,
  params: get.params, response: get.response,
  forwards: get, call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const previewBuild = definePublicRoute({
  name: 'previewBuild', reads: true, method: 'POST', path: '/connect/builds/:connectionId/previews', session: 'complete', permission: build,
  params: preview.params, body: preview.body, response: preview.response,
  forwards: preview, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const confirmBuild = definePublicRoute({
  name: 'confirmBuild', method: 'POST', path: '/connect/builds/:connectionId/confirmations', session: 'complete', permission: build,
  params: confirm.params, body: confirm.body, response: confirm.response,
  forwards: confirm, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const validateDraft = definePublicRoute({
  name: 'validateDraft', reads: true, method: 'POST', path: '/connect/builder/validations', session: 'complete', permission: build,
  body: validate.body, response: validate.response,
  forwards: validate, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const convertDraft = definePublicRoute({
  name: 'convertDraft', reads: true, method: 'POST', path: '/connect/builder/conversions', session: 'complete', permission: build,
  body: convert.body, response: convert.response,
  forwards: convert, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const importDraft = definePublicRoute({
  name: 'importDraft', reads: true, method: 'POST', path: '/connect/builder/imports', session: 'complete', permission: build,
  body: importing.body, response: importing.response,
  forwards: importing, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const tryDraft = definePublicRoute({
  name: 'tryDraft', method: 'POST', path: '/connect/builder/tries', session: 'complete', permission: build,
  body: attempt.body, response: attempt.response,
  forwards: attempt, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const publishDraft = definePublicRoute({
  name: 'publishDraft', method: 'POST', path: '/connect/builder/publications', session: 'complete', permission: build,
  body: publish.body, response: publish.response, status: 202,
  forwards: publish, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const setBuildSecrets = definePublicRoute({
  name: 'setBuildSecrets', method: 'POST', path: '/connect/builder/connections/:connectionId/secrets', session: 'complete', permission: build,
  params: secrets.params, body: secrets.body, response: secrets.response,
  forwards: secrets, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

const inferBody = infer.body.omit({ connectionId: true });

export const inferConnection = definePublicRoute({
  name: 'inferConnection', method: 'POST', path: '/connect/connections/:connectionId/inferences', session: 'complete', permission: build,
  params: z.strictObject({ connectionId: z.uuid() }), body: inferBody, response: infer.response,
  forwards: infer, call: (input) => ({ body: { ...input.body, connectionId: input.params.connectionId } }), reply: (output) => output,
});

// Background work (4 Dec 2026): asked for, followed as a job, and read once done.
export const startConnectionInference = definePublicRoute({
  name: 'startConnectionInference', method: 'POST', path: '/connect/connections/:connectionId/inference-jobs', session: 'complete', permission: build,
  params: z.strictObject({ connectionId: z.uuid() }), body: startInfer.body.omit({ connectionId: true }), response: startInfer.response, status: 202,
  forwards: startInfer, call: (input) => ({ body: { ...input.body, connectionId: input.params.connectionId } }), reply: (output) => output,
});

export const readConnectionInference = definePublicRoute({
  name: 'readConnectionInference', method: 'GET', path: '/connect/inferences/:probeRunId', session: 'complete', permission: build,
  params: readInfer.params, response: readInfer.response, forwards: readInfer, call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** A connector's versions, newest first: releases and the drafts tried on the way. */
export const listConnectorVersions = definePublicRoute({
  name: 'listConnectorVersions', method: 'GET', path: '/connect/connectors/:connectorId/versions', session: 'complete', permission: build,
  params: versions.params, response: versions.response, forwards: versions, call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** A version's document, of the organisation's own connector only, for the visual builder to open (D262). */
export const getConnectorDocument = definePublicRoute({
  name: 'getConnectorDocument', method: 'GET', path: '/connect/connectors/:connectorId/versions/:versionId/document', session: 'complete', permission: build,
  params: ownDocument.params, response: ownDocument.response, forwards: ownDocument, call: (input) => ({ params: input.params }), reply: (output) => output,
});

// D428: several systems at once. The list is its typer's own; the registry decides each connection as for one.

export const startConnectorBatch = definePublicRoute({
  name: 'startConnectorBatch', method: 'POST', path: '/connect/batches', session: 'complete', permission: build,
  body: startBatch.body, response: startBatch.response, status: 202,
  forwards: startBatch, call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const listConnectorBatches = definePublicRoute({
  name: 'listConnectorBatches', method: 'GET', path: '/connect/batches', session: 'complete', permission: build,
  query: listBatches.query, response: listBatches.response,
  forwards: listBatches, call: (input) => ({ query: input.query }), reply: (output) => output,
});

export const getConnectorBatch = definePublicRoute({
  name: 'getConnectorBatch', method: 'GET', path: '/connect/batches/:batchId', session: 'complete', permission: build,
  params: readBatch.params, response: readBatch.response,
  forwards: readBatch, call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const changeConnectorBatchItem = definePublicRoute({
  name: 'changeConnectorBatchItem', method: 'POST', path: '/connect/batches/:batchId/items/:itemId/changes', session: 'complete', permission: build,
  params: changeBatchItem.params, body: changeBatchItem.body, response: changeBatchItem.response,
  forwards: changeBatchItem, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const testConnectorBatch = definePublicRoute({
  name: 'testConnectorBatch', method: 'POST', path: '/connect/batches/:batchId/tests', session: 'complete', permission: build,
  params: testBatch.params, body: testBatch.body, response: testBatch.response, status: 202,
  forwards: testBatch, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const BUILDER_ROUTES = [
  connectDatabase, readDatabaseTables,
  draftConnector, startConnectorDraft, getConnectorDraft, probeBuild, rebuildConnection, reportSignInRefusal, provisionConnection, getSetupEnvironment, getBuild, previewBuild, confirmBuild, validateDraft, convertDraft, importDraft, tryDraft, publishDraft, setBuildSecrets,
  inferConnection, startConnectionInference, readConnectionInference, listConnectorVersions, getConnectorDocument,
  startConnectorBatch, listConnectorBatches, getConnectorBatch, changeConnectorBatchItem, testConnectorBatch,
] as const;
