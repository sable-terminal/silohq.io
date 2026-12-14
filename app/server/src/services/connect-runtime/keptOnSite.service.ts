// ENG-593: whether a store a Silo's copy is kept in is on site, reached through the organisation's
// own Silo Agent: a database (Postgres, MySQL, SQL Server, Oracle), a file share, or an SFTP server
// the agent reaches. Never a warehouse reached over its statement API (Snowflake, Databricks,
// BigQuery), a bucket, or an SFTP server the cell reaches itself.
//
// The sovereign build keeps a Silo's copies nowhere else (amending spec 6.5 and 69.18): what adds to
// a store is refused unless it is on site. Reading or removing what is there never is, so a purge
// always reaches it.

import type { Manifest } from '../../contracts/connect/manifest.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { isStatementApiDialect } from './protocols/sql/checks.protocol.ts';

export function keptOnSite(manifest: Manifest): boolean {
  switch (manifest.protocol.kind) {
    case 'sql': return manifest.transport.viaAgent && !isStatementApiDialect(manifest.protocol.dialect);
    case 'file_share': return true;
    case 'sftp': return manifest.transport.viaAgent;
    default: return false;
  }
}

/** Refused where the cell keeps copies only on site (the sovereign build) and this store is not. */
export function requireOnSite(deps: { onSiteOnly?: boolean | undefined }, manifest: Manifest, kept: 'rows' | 'files'): void {
  if (deps.onSiteOnly !== true || keptOnSite(manifest)) return;
  throw kept === 'rows'
    ? new AppError('forbidden', 'this Silo keeps copies on site only: in a database reached through your Silo Agent, not a cloud warehouse', {
      code: 'silo_store.not_on_site',
    })
    : new AppError('forbidden', 'this Silo keeps copies on site only: on a file share or SFTP server reached through your Silo Agent, not a cloud bucket', {
      code: 'silo_files.not_on_site',
    });
}
