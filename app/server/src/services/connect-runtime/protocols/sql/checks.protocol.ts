// The SQL engine's own manifest checks: the dialect is one of its grammars, it is reached the way
// its dialect is (the agent, or a statement API), and every identifier the manifest names can be
// quoted by it.

import type { Manifest } from '../../../../contracts/connect/manifest.contract.ts';
import { DIALECTS, ident, render, sql, STATEMENT_API_DIALECTS, type Dialect } from '../../../../utils/sqlBuilder.util.ts';
import type { ProtocolIssue } from '../checks.protocol.ts';

export const isDialect = (value: string): value is Dialect => (DIALECTS as readonly string[]).includes(value);

/**
 * ENG-768: the databases the Silo Agent runs statements on, which a person connects from the app by their tables; how
 * each is named to people, the port it listens on unless told otherwise, and whether its connection takes an SSL mode.
 */
/**
 * systemSchemas (ENG-783): the database's own catalogue, never a company's tables, so never offered or said as left out
 * (compared without case).
 */
export const AGENT_DIALECT_FACTS: Readonly<Partial<Record<Dialect, { label: string; port: number; sslmode: boolean; keysHidden?: string; systemSchemas: readonly string[] }>>> = {
  // ENG-783: PostgreSQL shows a login a table's constraints only where it holds more than SELECT on the table.
  postgres: { label: 'PostgreSQL', port: 5432, sslmode: true, systemSchemas: ['pg_catalog', 'information_schema', 'pg_toast'],
    keysHidden: 'PostgreSQL hides a table\'s keys from a login that may only read it. Ask your database administrator to run GRANT REFERENCES ON ALL TABLES IN SCHEMA public TO the login (it lets Silo see the keys, never change anything), then read its tables again' },
  mysql: { label: 'MySQL', port: 3306, sslmode: false, systemSchemas: ['mysql', 'information_schema', 'performance_schema', 'sys'] },
  sqlserver: { label: 'SQL Server', port: 1433, sslmode: false, systemSchemas: ['sys', 'information_schema'] },
  oracle: { label: 'Oracle', port: 1521, sslmode: false,
    systemSchemas: ['sys', 'system', 'outln', 'dbsnmp', 'appqossys', 'audsys', 'ctxsys', 'dvsys', 'gsmadmin_internal', 'lbacsys', 'mdsys', 'ojvmsys', 'olapsys', 'ordsys', 'ordplugins', 'si_informtn_schema', 'wmsys', 'xdb', 'dvf', 'gsmcatuser', 'remote_scheduler_agent', 'sysbackup', 'sysdg', 'syskm', 'sysrac'] },
};
/** Whether a person may connect a database of this dialect through the Silo Agent from the app. */
export const isAgentDialect = (value: string): value is Dialect => isDialect(value) && AGENT_DIALECT_FACTS[value] !== undefined;
/** A cloud warehouse, written and read from the cell over its statement API (D349). */
export const isStatementApiDialect = (value: string): value is Dialect => (STATEMENT_API_DIALECTS as readonly string[]).includes(value);

/**
 * Where a SQL connection runs: a customer's database through the Silo Agent, which holds its
 * login; a cloud warehouse (Snowflake, Databricks, BigQuery) from the cell over its statement API,
 * read and (D349) written.
 */
export function sqlTransportIssues(protocol: Manifest['protocol'], transport: Manifest['transport'], writes: boolean, prefix = ''): ProtocolIssue[] {
  if (protocol.kind !== 'sql' || transport.store !== undefined) return [];
  const statementApi = (STATEMENT_API_DIALECTS as readonly string[]).includes(protocol.dialect);
  const issues: ProtocolIssue[] = [];
  if (!transport.viaAgent && !statementApi) {
    issues.push({ path: `${prefix}transport.viaAgent`, code: 'manifest.sql_via_agent', message: 'customer databases are reached through the Silo Agent' });
  }
  if (transport.viaAgent && statementApi) {
    issues.push({ path: `${prefix}transport.viaAgent`, code: 'manifest.sql_statement_api', message: 'a cloud warehouse is reached from the cell over its statement API, not through an agent' });
  }
  return issues;
}

/**
 * A database's login is the agent's (a username and password, or none); a cloud warehouse's
 * statement API takes a token. By the dialect, so the builder can say so before the transport is set.
 */
function sqlAuthIssues(manifest: Manifest): ProtocolIssue[] {
  if (manifest.protocol.kind !== 'sql' || manifest.transport?.store !== undefined) return [];
  const statementApi = (STATEMENT_API_DIALECTS as readonly string[]).includes(manifest.protocol.dialect);
  const agentLogin = manifest.auth.strategy === 'none' || manifest.auth.strategy === 'username_password';
  if (!statementApi && !agentLogin) {
    return [{ path: 'auth.strategy', code: 'manifest.strategy_unsupported', message: 'a database reached through the Silo Agent logs in with a username and password' }];
  }
  if (statementApi && agentLogin) {
    return [{ path: 'auth.strategy', code: 'manifest.strategy_unsupported', message: 'a cloud warehouse\'s statement API takes a token: bearer, OAuth or a signed token (jwt_bearer)' }];
  }
  return [];
}

export function sqlChecks(manifest: Manifest): ProtocolIssue[] {
  if (manifest.protocol.kind !== 'sql') return [];
  const dialect = manifest.protocol.dialect;
  if (!isDialect(dialect)) {
    return [{ path: 'protocol.dialect', code: 'manifest.dialect_unknown', message: 'the SQL engine has no grammar of that name' }];
  }
  const issues: ProtocolIssue[] = [...sqlTransportIssues(manifest.protocol, manifest.transport, manifest.objects.some((o) => o.writes !== undefined)), ...sqlAuthIssues(manifest)];
  const quotable = (path: string, ...parts: string[]) => {
    try {
      render(sql`${ident(...parts)}`, dialect);
    } catch {
      issues.push({ path, code: 'manifest.identifier_invalid', message: 'the identifier cannot be quoted in this dialect' });
    }
  };
  manifest.objects.forEach((o, i) => {
    if (o.source.kind !== 'sql') return;
    quotable(`objects.${i}.source.table`, ...(o.source.schema === undefined ? [o.source.table] : [o.source.schema, o.source.table]));
    o.fields.forEach((f, j) => {
      if (f.key === undefined) { quotable(`objects.${i}.fields.${j}.column`, f.column ?? f.name); return; }
      // ENG-783: a key of several columns, made of the object's own column fields, and never asked of the database.
      if (!f.key.every((k) => o.fields.some((g) => g.name === k && g.key === undefined))) {
        issues.push({ path: `objects.${i}.fields.${j}.key`, code: 'manifest.key_fields_unknown', message: 'a key is made of the object\'s own column fields' });
      }
      const pushed = o.pushdown.filters.some((p) => p.field === f.name) || o.pushdown.sort.some((p) => p.field === f.name);
      if (pushed) issues.push({ path: `objects.${i}.pushdown`, code: 'manifest.key_pushdown', message: 'a key worked out once read is never filtered or sorted in the database' });
    });
    // Writes are declared by operation only; the statements are generated (protocols/sql/write.protocol.ts).
  });
  return issues;
}
