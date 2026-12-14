// D327, limit 8: pages outlined through a browser connection's agent, for connector-builder to write
// the connector from (contracts/connect-runtime/browserOutline.contract.ts). The connection is a
// build's sandbox, drafted as a browser connection reached through an agent; the sign-in given is
// filled in as a read's is, and the connection's login sealed to the agent only where a step types it.

import { manifestForConnection, manifestSchema } from '../../contracts/connect/manifest.contract.ts';
import { outlineBrowserPages as outlineBrowserPagesContract } from '../../contracts/connect-runtime/browserOutline.contract.ts';
import type { BrowserStep } from '../../contracts/connect/browserSteps.contract.ts';
import { parametersOf } from '../../contracts/connect/parameters.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { withLogin } from './agent.service.ts';
import { filledSteps, originsOf } from './protocols/browser/browser.protocol.ts';
import type { Caller, RuntimeDeps } from './read.service.ts';

const OUTLINE_MS = 240_000;

export async function outlineBrowserPages(deps: RuntimeDeps, caller: Caller, connectionId: string,
  input: { signIn: BrowserStep[]; urls: string[]; sampleRows: number }) {
  const { connection, manifest } = await inTransaction(deps.databases.pool('control'), caller.request, async (db) => {
    const connection = await connectionRepo.findById(db, connectionId);
    if (connection === undefined) throw new AppError('not_found', 'no such connection', { code: 'connection.not_found' });
    const row = await connectorManifestRepo.findById(db, connection.manifestId);
    const parsed = row === undefined ? undefined : manifestSchema.safeParse(row.document);
    if (parsed?.success !== true) throw new AppError('integrity', 'the connection runs a manifest that does not read', { code: 'connection.manifest_unreadable' });
    return { connection, manifest: manifestForConnection(parsed.data, connection) };
  }, { readOnly: true });
  if (connection.status === 'revoked' || connection.status === 'halted') {
    throw new AppError('forbidden', `a ${connection.status} connection serves nothing`, { code: `connection.${connection.status}` });
  }
  if (manifest.protocol.kind !== 'browser' || manifest.transport.baseUrl === undefined) {
    throw new AppError('validation', 'pages are outlined for a browser connection', { code: 'browser.not_browser' });
  }
  const channel = withLogin(deps.agent, { reason: 'probe', request: caller.request, correlationId: caller.correlationId });
  if (connection.agentPoolId === null || channel.browserOutline === undefined) {
    throw new AppError('source_unreachable', 'a browser connection is reached through its Silo Agent, and none is set', { code: 'agent.unavailable' });
  }
  const params = parametersOf(connection.parameters);
  const base = manifest.transport.baseUrl;
  const urls = input.urls.map((u) => filledSteps([{ do: 'goto', url: u }], { params }, base)[0]!['url'] as string);
  const typesLogin = input.signIn.some((s) => s.do === 'fill' && s.login !== undefined);
  const pages = await channel.browserOutline({
    organisationId: connection.organisationId, connectionId: connection.id, agentPoolId: connection.agentPoolId,
    origins: originsOf(manifest), signIn: filledSteps(input.signIn, { params }, base), urls, sampleRows: input.sampleRows,
    timeoutMs: OUTLINE_MS, signal: AbortSignal.any([caller.signal, AbortSignal.timeout(OUTLINE_MS + 5_000)]), sealLogin: typesLogin && manifest.auth.strategy !== 'none',
  });
  // What the agent answered is held to the outline's shape; one that is not is said, never passed on.
  const shaped = outlineBrowserPagesContract.response.shape.pages.element.shape.outline.unwrap();
  return {
    pages: pages.map((p) => {
      const outline = p.outline === null ? null : shaped.safeParse(p.outline);
      return outline === null || outline.success
        ? { url: p.url, outline: outline === null ? null : outline.data, failure: p.failure }
        : { url: p.url, outline: null, failure: { reason: 'outline_unreadable' } };
    }),
  };
}
