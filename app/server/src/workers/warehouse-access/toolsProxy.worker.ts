// Silo's proxy for people's own tools (ENG-693; Tommy, 22 December 2026, D-19 2A): a MySQL-protocol server
// (infra/mysqlServer.infra.ts) whose sign-ins and statements are the warehouse-access service's
// (services/warehouse-access/dataSiloTools.service.ts). It listens where the cell says (DATA_SILO_PROXY_PORT) for as long
// as the service runs.
//
// - It proves itself with the cell's certificate; without one (never in production), with a certificate it makes at
//   start for this machine alone, which a tool must be told to trust, or not to check.
// - Drivers asking for session settings are told the engine's own (time zone, SQL mode, names' case), read at start.
// - Each person may hold at most a set number of connections at once (DATA_SILO_PROXY_MAX_PER_PERSON), the proxy as a
//   whole another (DATA_SILO_PROXY_MAX_CONNECTIONS).

import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import { isIP } from 'node:net';
import { randomBytes, webcrypto } from 'node:crypto';
import { startMysqlServer, type MysqlServer } from '../../infra/mysqlServer.infra.ts';
import type { Worker } from '../../infra/service.infra.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import { runToolStatement, signInTool, useToolDatabase, type ToolSession } from '../../services/warehouse-access/dataSiloTools.service.ts';
import { engineSessionSettings } from '../../services/warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf } from '../../services/warehouse-schema/warehouse.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

type LibraryKeys = Parameters<typeof x509.X509CertificateGenerator.createSelfSigned>[0]['keys'];

export interface ToolsProxyOptions {
  port: number;
  bind: string;
  tls: { cert: string; key: string } | undefined;
  maxConnections: number;
  maxPerPerson: number;
  /** Told the port once it listens (a test's port 0). */
  onListening?: ((port: number) => void) | undefined;
}

/** What the proxy calls itself: a MySQL 8 server, so drivers use their current ways. */
export const PROXY_SERVER_VERSION = '8.0.33-Silo Data Silo';

/** A certificate for this machine alone, for a Silo without the cell's (never production). */
export async function certificateForThisMachine(): Promise<{ cert: string; key: string }> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
  const keys = await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']) as webcrypto.CryptoKeyPair;
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f;
  const hosts = ['localhost', '127.0.0.1', '::1'];
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial.toString('hex'),
    name: 'CN=Silo Data Silo proxy (this machine only), O=Silo',
    notBefore: new Date(Date.now() - 5 * 60_000), notAfter: new Date(Date.now() + 365 * 86_400_000),
    keys: keys as unknown as LibraryKeys, signingAlgorithm: algorithm,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
      new x509.SubjectAlternativeNameExtension(hosts.map((h) => ({ type: isIP(h) === 0 ? 'dns' as const : 'ip' as const, value: h })), false),
    ],
  });
  const pkcs8 = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
  return { cert: certificate.toString('pem'), key: x509.PemConverter.encode(pkcs8, 'PRIVATE KEY') };
}

/** The session settings drivers ask for: the engine's own where it has them, the proxy's otherwise. */
async function sessionVariables(deps: AccessDeps): Promise<Record<string, string>> {
  const own: Record<string, string> = {
    version_comment: 'Silo Data Silo', protocol_version: '10', autocommit: '1', auto_increment_increment: '1',
    character_set_client: 'utf8mb4', character_set_connection: 'utf8mb4', character_set_results: 'utf8mb4', character_set_server: 'utf8mb4',
    character_set_database: 'utf8mb4', character_set_system: 'utf8mb3', character_set_filesystem: 'binary',
    collation_server: 'utf8mb4_general_ci', collation_connection: 'utf8mb4_general_ci', collation_database: 'utf8mb4_general_ci',
    init_connect: '', interactive_timeout: '3600', wait_timeout: '3600', net_write_timeout: '60', net_buffer_length: '16384',
    // A statement is at most 1 MB here, so drivers split what they send to that.
    max_allowed_packet: '1048576', license: 'Silo', performance_schema: '0', query_cache_size: '0', query_cache_type: 'OFF',
    have_ssl: 'YES', have_openssl: 'YES', default_authentication_plugin: 'caching_sha2_password', require_secure_transport: 'ON',
    transaction_isolation: 'REPEATABLE-READ', tx_isolation: 'REPEATABLE-READ', transaction_read_only: '0', tx_read_only: '0',
    lower_case_table_names: '0', sql_mode: '', time_zone: 'SYSTEM', system_time_zone: 'UTC', hostname: 'silo',
  };
  try {
    const row = (await dataSiloOf(deps).admin.run(engineSessionSettings())).rows[0] ?? {};
    for (const name of ['time_zone', 'system_time_zone', 'sql_mode', 'lower_case_table_names', 'transaction_isolation']) {
      const value = row[name];
      if (value !== null && value !== undefined) own[name] = String(value);
    }
    own['tx_isolation'] = own['transaction_isolation']!;
  } catch (error) {
    deps.logger.failure('the Data Silo engine\'s session settings could not be read; the proxy tells drivers its own', error, { event: 'data_silo.tools_settings_unread' });
  }
  return own;
}

export function toolsProxyWorker(deps: AccessDeps, options: ToolsProxyOptions): Worker {
  return {
    name: 'warehouse-access-data-silo-tools',
    async run(signal) {
      const tls = options.tls ?? await certificateForThisMachine();
      const variables = await sessionVariables(deps);
      const perPerson = new Map<string, number>();
      let server: MysqlServer;
      try {
        server = await startMysqlServer<ToolSession>({
          host: options.bind, port: options.port, tls, serverVersion: PROXY_SERVER_VERSION, variables, maxConnections: options.maxConnections,
        }, {
          async signIn(input) {
            const outcome = await signInTool(deps, input, uuidv7());
            if (!outcome.ok) return outcome;
            const held = perPerson.get(outcome.session.membershipId) ?? 0;
            if (held >= options.maxPerPerson) {
              return { ok: false, message: `You have ${options.maxPerPerson} tools connected to the Data Silo already: close one first.` };
            }
            perPerson.set(outcome.session.membershipId, held + 1);
            return outcome;
          },
          useDatabase: (session, database) => useToolDatabase(deps, session, database, uuidv7()),
          statement: (session, sql, statementSignal) => runToolStatement(deps, session, sql, statementSignal, uuidv7()),
          // ENG-716: a tool's prepared statement, run the same way with its values bound.
          execute: (session, sql, values, statementSignal) => runToolStatement(deps, session, sql, statementSignal, uuidv7(), values),
          closed(session) {
            const held = (perPerson.get(session.membershipId) ?? 1) - 1;
            if (held <= 0) perPerson.delete(session.membershipId);
            else perPerson.set(session.membershipId, held);
          },
          failed(error) {
            deps.logger.failure('a tool\'s statement or sign-in in the Data Silo failed in Silo', error, { event: 'data_silo.tools_failed' });
          },
        });
      } catch (error) {
        deps.logger.failure(`the Data Silo proxy for tools could not listen on port ${options.port}`, error, { event: 'data_silo.tools_listen_failed' });
        return;
      }
      options.onListening?.(server.port);
      deps.logger.info(`the Data Silo proxy for tools is listening on port ${server.port}${options.tls === undefined ? ', with a certificate for this machine only' : ''}`,
        { event: 'data_silo.tools_listening' });
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      await server.close();
    },
  };
}
