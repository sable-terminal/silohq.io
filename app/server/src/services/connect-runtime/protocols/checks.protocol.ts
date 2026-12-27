// What only a protocol engine can say about a manifest: which auth strategies it runs, and
// the checks of its own grammar (an SQL dialect is known to the SQL engine alone). Pure;
// the registry runs these at save, beside the schema and the expression checks.

import type { AuthStrategy, Manifest } from '../../../contracts/connect/manifest.contract.ts';
import { browserChecks } from './browser/checks.protocol.ts';
import { graphqlChecks } from './graphql/checks.protocol.ts';
import { odataChecks } from './odata/checks.protocol.ts';
import { soapChecks } from './soap/checks.protocol.ts';
import { sqlChecks } from './sql/checks.protocol.ts';

export interface ProtocolIssue {
  path: string;
  code: string;
  message: string;
}

// A strategy is listed once its placement is built (services/credential, or the agent for
// agent custody).
// Over HTTP, placed by the credential service: keys, tokens, OAuth, a signed token (jwt_bearer: a
// key-pair token, or an assertion exchanged for an access token) and the manifest's own signing.
const HTTP_STRATEGIES: readonly AuthStrategy[] = [
  'none', 'api_key', 'bearer', 'basic', 'oauth2_code', 'oauth2_code_pkce', 'oauth2_client_credentials', 'oauth2_refresh', 'jwt_bearer', 'expression',
];

const STRATEGIES: Readonly<Record<Manifest['protocol']['kind'], readonly AuthStrategy[]>> = {
  rest: HTTP_STRATEGIES,
  // The agent holds a database's login (custody agent, spec 10.7); a cloud warehouse's statement API
  // takes a token placed as over HTTP (which the SQL engine's own checks hold to its transport).
  sql: ['none', 'username_password', 'bearer', 'oauth2_code', 'oauth2_code_pkce', 'oauth2_client_credentials', 'oauth2_refresh', 'jwt_bearer'],
  graphql: HTTP_STRATEGIES,
  // HTTP-level credentials, placed as for REST, and WS-Security's UsernameToken in the envelope's header.
  soap: [...HTTP_STRATEGIES, 'ws_security'],
  // Nothing is sent to the source: the cell's relay posts what it forwards.
  email: ['none'],
  // Over HTTP, placed as for REST (SAP Gateway: basic or OAuth).
  odata: HTTP_STRATEGIES,
  // An SSH login, opened by the credential service, which runs the SFTP session.
  sftp: ['username_password', 'ssh_key'],
  // No login: the agent's host reads the share with its own permissions, beneath its owner's roots.
  file_share: ['none'],
  // MLLP carries no login (D308): the hospital's network, TLS and the agent's owner's targets and senders decide.
  hl7v2: ['none'],
  // A series Silo is Silo's own store, read with the cell's credentials (D311).
  series: ['none'],
  // The broker's login, sealed by the credential service to the agent for one piece of work.
  mqtt: ['none', 'username_password'],
  // The server's user login, sealed to the agent for one piece of work; anonymous otherwise.
  opc_ua: ['none', 'username_password'],
  // D327: the system's own sign-in, a username and a password sealed to the agent and typed there; or none.
  browser: ['none', 'username_password'],
  // D-1: the broker's SASL login (PLAIN or SCRAM), opened by the credential service, which runs the Kafka client; or none.
  kafka: ['none', 'username_password'],
};

export function protocolIssues(manifest: Manifest): ProtocolIssue[] {
  const issues: ProtocolIssue[] = [];
  if (!STRATEGIES[manifest.protocol.kind].includes(manifest.auth.strategy)) {
    issues.push({
      path: 'auth.strategy', code: 'manifest.strategy_unsupported',
      message: `the ${manifest.protocol.kind} engine does not run the ${manifest.auth.strategy} strategy in this release`,
    });
  }
  // D430: every way of signing in a person may choose is one the engine runs.
  (manifest.authOptions ?? []).forEach((o, i) => {
    if (i > 0 && !STRATEGIES[manifest.protocol.kind].includes(o.auth.strategy)) {
      issues.push({
        path: `authOptions.${i}.auth.strategy`, code: 'manifest.strategy_unsupported',
        message: `the ${manifest.protocol.kind} engine does not run the ${o.auth.strategy} strategy in this release`,
      });
    }
  });
  // ENG-783: a key worked out from several columns is the SQL engine's alone.
  if (manifest.protocol.kind !== 'sql') {
    manifest.objects.forEach((o, i) => o.fields.forEach((f, j) => {
      if (f.key !== undefined) issues.push({ path: `objects.${i}.fields.${j}.key`, code: 'manifest.key_unsupported', message: 'only a SQL table\'s key is worked out from several columns' });
    }));
  }
  if (manifest.protocol.kind === 'sql') issues.push(...sqlChecks(manifest));
  if (manifest.protocol.kind === 'graphql') issues.push(...graphqlChecks(manifest));
  if (manifest.protocol.kind === 'soap') issues.push(...soapChecks(manifest));
  if (manifest.protocol.kind === 'odata') issues.push(...odataChecks(manifest));
  if (manifest.protocol.kind === 'browser') issues.push(...browserChecks(manifest));
  return issues;
}
