// HL7 v2 end to end (D308): a hospital's systems on the customer's network, reached through the
// connection's Silo Agent. A feed: the agent listens where its owner configured the connection's
// listener, takes messages only from the senders listed, spools each before acknowledging it,
// and sends it up the capture stream, where change-stream decodes it with the manifest's decode
// and publishes the deltas; the position is acknowledged and the spool lets it go. Messages sent:
// built by the cell from the custom action's body, sent by the agent to the receiver on the
// grant actions signed for exactly them, each acknowledged; the write class verifies the
// connection with a training message (MSH-11 T) before writes are enabled.
// Real processes: credential, policy, auth, connect-registry, change-stream, connect-runtime,
// approvals, actions, conformance, and the Go agent built from agent/.

import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect as tcp, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loadConfig } from '../../src/config/index.config.ts';
import { setChangeCapture } from '../../src/contracts/change-stream/capture.contract.ts';
import { sourceChange, type SourceChange } from '../../src/contracts/change-stream/delta.contract.ts';
import { getStreamStatus } from '../../src/contracts/change-stream/stream.contract.ts';
import { getWriteClassStatus, runWriteClass, setConnectionWrites } from '../../src/contracts/conformance/writeClass.contract.ts';
import { createAgentPool, issueAgentEnrolmentToken } from '../../src/contracts/connect-registry/agent.contract.ts';
import { changeConnectionStatus, createConnection } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { prepareWrites, writeRecords } from '../../src/contracts/connect-runtime/write.contract.ts';
import { connectLiveBus, type LiveBus } from '../../src/infra/bus.infra.ts';
import { registerChangeInterest } from '../../src/infra/keyspaces.infra.ts';
import { connectRedis, type RedisStore } from '../../src/infra/redis.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createChangeStreamService } from '../../src/routes/change-stream/index.route.ts';
import { service as conformanceService } from '../../src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as evaluatorService } from '../../src/routes/expression-evaluator/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { createGrantSigner } from '../../src/services/actions/grants.service.ts';
import type { AgentTunnels } from '../../src/services/connect-runtime/agentTunnels.service.ts';
import { frame, get, parseMessage, readAck, unframe } from '../../src/utils/hl7.util.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { testAgentCa, testEndpointTls } from './agent.helper.ts';
import { hasGo, run } from './agentSource.helper.ts';
import { createConnectCell, doc, TEST_GRANT_KEYS, type ConnectCell, type Signed } from './connect.helper.ts';

const AGENT_DIR = path.resolve(import.meta.dirname, '../../../../agent');
const HOSTNAME = `agent.${CELL_ID}.silohq.io`;

const freePort = (): Promise<number> => new Promise((resolve) => {
  const server = createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

/** Sends one message over MLLP and reads the acknowledgement. */
async function mllp(port: number, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer: Buffer = Buffer.alloc(0);
    const socket = tcp({ host: '127.0.0.1', port }, () => socket.write(frame(message)));
    socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error('no acknowledgement')); });
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { messages } = unframe(buffer);
      if (messages.length > 0) {
        socket.end();
        resolve(messages[0]!);
      }
    });
    socket.on('error', reject);
  });
}

/** The theatre system's receiver: acknowledges each message, AE for a patient it does not know. */
interface Receiver { server: Server; port: number; received: string[] }
async function receiver(): Promise<Receiver> {
  const received: string[] = [];
  const server = createServer((socket: Socket) => {
    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { messages, rest } = unframe(buffer);
      buffer = rest;
      for (const text of messages) {
        received.push(text);
        const m = parseMessage(text);
        const code = get(m, 'PID-3.1') === 'UNKNOWN' ? 'AE' : 'AA';
        const err = code === 'AE' ? '\rERR|||204^Unknown key identifier^HL70357' : '';
        socket.write(frame(`MSH|^~\\&|THEATRES|RXH|SILO|RXH|20261127||ACK^S12^ACK|R${get(m, 'MSH-10')}|${get(m, 'MSH-11')}|2.5.1\rMSA|${code}|${get(m, 'MSH-10')}${err}`));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return { server, port: (server.address() as { port: number }).port, received };
}

const live = hasGo;
let cell: ConnectCell;
let root: Signed;
let tunnels: AgentTunnels | undefined;
let agent: ChildProcess | undefined;
let dir = '';
let connectionId = '';
let listenPort = 0;
let theatres: Receiver | undefined;
const logs: string[] = [];
const received: SourceChange[] = [];
let bus: LiveBus | undefined;
let state: RedisStore | undefined;

const manifest = (receiverPort: number) => doc({
  schemaVersion: '1', identity: { name: 'Theatres', provider: 'Royal Example Hospital', version: '1.0.0' },
  transport: { viaAgent: true, baseUrl: `mllp://127.0.0.1:${receiverPort}` }, protocol: { kind: 'hl7v2', version: '2.5.1' }, auth: { strategy: 'none' },
  objects: [{
    name: 'patients', identifier: ['nhs_number'],
    fields: [{ name: 'nhs_number', type: 'string' }, { name: 'family_name', type: 'string', nullable: true }, { name: 'ward', type: 'string', nullable: true }],
    source: {
      kind: 'hl7v2', events: ['ADT^A01', 'ADT^A08'],
      decode: { jsonata: '{ "nhs_number": fields.`PID-3.1`, "family_name": fields.`PID-5.1`, "ward": fields.`PV1-3.1` }' },
    },
  }, {
    name: 'bookings', identifier: ['appointment_id'], fields: [{ name: 'appointment_id', type: 'string' }],
    source: { kind: 'hl7v2', events: ['SIU^S12'], decode: { jsonata: '{ "appointment_id": fields.`SCH-1.1` }' } },
    writes: {
      bounds: { maxRows: 10 },
      custom: [{
        name: 'book', hl7: { messageType: 'SIU^S12^SIU_S12', segments: ['SCH', 'PID', 'AIL'], receivingApplication: 'THEATRES', receivingFacility: 'RXH' },
        body: { jsonata: '{ "SCH-1.1": $identifier, "SCH-11.4": starts, "PID-3.1": nhs_number, "PID-3.4": "NHS", "AIL-3.1": theatre }' },
      }],
    },
  }],
  changeStream: { objects: [{ object: 'patients', sources: [{ kind: 'hl7v2' }] }] },
});

const adt = (control: string, nhs: string, ward: string) =>
  `MSH|^~\\&|PAS|RXH|SILO|RXH|20261127090000+0000||ADT^A08^ADT_A01|${control}|P|2.5.1\rPID|1||${nhs}^^^NHS^NH||SMITH^JOHN\rPV1|1|I|${ward}^^^RXH`;

before(async () => {
  if (!live) return;
  dir = await mkdtemp(path.join(tmpdir(), 'silo-agent-hl7-'));
  const binary = path.join(dir, 'silo-agent');
  execFileSync('go', ['build', '-trimpath', '-o', binary, './cmd/silo-agent'], { cwd: AGENT_DIR, env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'pipe' });
  cell = await createConnectCell();
  root = await cell.signIn('root@acme.example');
  const ca = await testAgentCa();
  const tls = await testEndpointTls(HOSTNAME);
  await writeFile(path.join(dir, 'ca.pem'), ca.certificatePem);
  await writeFile(path.join(dir, 'endpoint.pem'), tls.cert);
  let port = 0;
  const liveEnv = { REDIS_STATE_URL: `${LOCAL.redisUrl}/2`, NATS_LIVE_URL: LOCAL.natsUrl };
  await cell.start(createChangeStreamService({ tickMs: 150 }), 'change-stream', 'test_app', liveEnv);
  await cell.start(createConnectRuntimeService({
    onAgentEndpoint: (p) => { port = p; }, onAgentTunnels: (t) => { tunnels = t; }, agentHeartbeatMs: 200, agentCaptureLeaseMs: 3_000, agentCaptureRetryMs: 300,
  }), 'connect-runtime', 'test_app', {
    AGENT_ENDPOINT_PORT: '0', AGENT_ENDPOINT_TLS_CERT_FILE: path.join(dir, 'endpoint.pem'), AGENT_ENDPOINT_TLS_KEY: tls.key,
    AGENT_CA_CERT_FILE: path.join(dir, 'ca.pem'), AGENT_CA_KEY: ca.keyPem,
  });
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(evaluatorService, 'expression-evaluator', 'test_app');
  await cell.start(approvalsService, 'approvals', 'test_app');
  await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
  await cell.start(conformanceService, 'conformance', 'test_app');
  const gateway = cell.client('gateway');
  const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
  const poolId = (await gateway.call(createAgentPool, { body: { name: 'Hospital', environment: 'production' } }, cell.as(root))).id;
  theatres = await receiver();
  const connector = await gateway.call(createConnector, { body: { slug: `hl7-${uuidv7().slice(-12)}`, name: 'Theatres', provider: 'Royal Example Hospital', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: manifest(theatres.port) } }, keyed());
  connectionId = (await gateway.call(createConnection, {
    body: { connectorId: connector.id, name: 'Theatres', owningScopeId: cell.scopes['engineering']!, agentPoolId: poolId },
  }, keyed())).id;
  let version = (await cell.migrate.query('select version from connect.connections where id = $1', [connectionId])).rows[0].version as number;
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    version = (await gateway.call(changeConnectionStatus, { params: { connectionId }, body: { move, version } }, cell.as(root))).version;
  }
  // The agent's owner configures where the feed is received, and from whom.
  listenPort = await freePort();
  const config = path.join(dir, 'agent.json');
  await writeFile(config, JSON.stringify({
    endpoint: `127.0.0.1:${port}`, serverName: HOSTNAME, endpointCaFile: path.join(dir, 'endpoint.pem'), stateDir: path.join(dir, 'state'),
    name: 'hospital-a', healthListen: `127.0.0.1:${await freePort()}`, targets: ['127.0.0.1'],
    connections: { [connectionId]: { hl7: { listen: `127.0.0.1:${listenPort}`, senders: ['127.0.0.1/32'] } } },
  }));
  await chmod(config, 0o600);
  const { token } = await gateway.call(issueAgentEnrolmentToken, { params: { poolId } }, cell.as(root));
  await run(binary, ['enrol', '-config', config, '-token', token]);
  agent = spawn(binary, ['run', '-config', config, '-heartbeat', '200ms'], { stdio: ['ignore', 'pipe', 'pipe'] });
  agent.stdout!.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  agent.stderr!.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  const deadline = Date.now() + 30_000;
  while ((tunnels?.connected(cell.org, poolId).filter((a) => a.healthy).length ?? 0) !== 1) {
    if (Date.now() > deadline) assert.fail(`the agent did not connect\n${logs.slice(-10).join('')}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const busConfig = loadConfig({
    SILO_ENV: 'test', SILO_SERVICE: 'change-stream', SILO_CELL_ID: CELL_ID, SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk',
    SILO_HOSTING: 'gke', SILO_BUILD_TARGET: 'commercial', PG_CONTROL_URL: cell.h.url('test_app'), REDIS_DATA_URL: `${LOCAL.redisUrl}/1`, ...liveEnv,
  });
  bus = await connectLiveBus(busConfig.bus, 'test');
  bus.subscribe(sourceChange, 'chg.>', (delta) => {
    if (delta.organisationId === cell.org) received.push(delta);
  });
  await bus.flush();
  state = await connectRedis('state', busConfig.redis);
});

after(async () => {
  agent?.kill('SIGTERM');
  theatres?.server.close();
  await bus?.close();
  await state?.close();
  await cell?.close();
  if (dir !== '') await rm(dir, { recursive: true, force: true });
});

describe('HL7 v2 through the agent (D308)', { skip: !live && 'needs Go' }, () => {
  test('a feed: received where the owner configured it, spooled, acknowledged, decoded and published; never read on demand', async () => {
    const gateway = cell.client('gateway');
    await assert.rejects(cell.client('executor').call(readObject, { body: { connectionId, reason: 'query', step: { object: 'patients' } } }, cell.as(root)),
      { code: 'hl7.not_readable' });
    await registerChangeInterest(state!, CELL_ID, cell.org, connectionId, ['patients']);
    await gateway.call(setChangeCapture, { params: { connectionId }, body: { slotName: `adt_${Date.now()}`, confirmed: true } }, cell.as(root));
    const deadline = Date.now() + 30_000;
    const status = async () => (await gateway.call(getStreamStatus, { params: { connectionId } }, cell.as(root))).objects[0];
    while ((await status())?.status !== 'live' || (await status())?.inUse !== 'hl7v2') {
      if (Date.now() > deadline) assert.fail(`the listener did not start: ${JSON.stringify(await status())}\n${logs.slice(-8).join('')}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const ack = readAck(await mllp(listenPort, adt('ADT0001', '9434765919', 'THEATRE1')));
    assert.deepEqual([ack.code, ack.controlId], ['AA', 'ADT0001'], logs.slice(-6).join(''));
    // Not an HL7 message: rejected, so its sender knows.
    assert.equal(readAck(await mllp(listenPort, 'PID|1')).code, 'AR');
    const until = Date.now() + 15_000;
    const arrived = () => received.filter((d) => d.connectionId === connectionId && d.entityRef === '9434765919');
    while (arrived().length === 0) {
      if (Date.now() > until) assert.fail(`no delta arrived: ${JSON.stringify(received.slice(-3))}\n${logs.slice(-8).join('')}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const [delta] = arrived();
    assert.deepEqual([delta!.source, delta!.object, delta!.changed], ['hl7v2', 'patients', { nhs_number: '9434765919', family_name: 'SMITH', ward: 'THEATRE1' }]);
    assert.equal(delta!.sourceAt, '2026-11-27T09:00:00.000Z');
    const { rows } = await cell.migrate.query('select method, acknowledged_position from connect.cdc_slots where connection_id = $1', [connectionId]);
    assert.equal(rows[0].method, 'hl7v2');
    assert.ok(rows[0].acknowledged_position !== null, 'the position was acknowledged once change-stream had the message');
  });

  test('messages sent: verified by a training message, then sent on their grant and acknowledged; a rejection is the outcome', async () => {
    const gateway = cell.client('gateway');
    await assert.rejects(gateway.call(setConnectionWrites, { params: { connectionId }, body: { enabled: true } }, cell.as(root)), { code: 'connection.write_class_not_passed' });
    const verified = await gateway.call(runWriteClass, {
      params: { connectionId }, body: { object: 'bookings', message: { customAction: 'book', identifier: 'TEST-1', values: { starts: '202611271400', nhs_number: '9999999999', theatre: 'THEATRE9' } } },
    }, cell.as(root));
    assert.deepEqual([verified.passed, verified.tests.map((t) => `${t.id}:${t.outcome}`)], [true, ['write_verify_undo.message.bookings:passed']], logs.slice(-6).join(''));
    const training = parseMessage(theatres!.received.at(-1)!);
    assert.deepEqual([get(training, 'MSH-11'), get(training, 'SCH-1.1')], ['T', 'TEST-1']);
    assert.equal((await gateway.call(getWriteClassStatus, { params: { connectionId } }, cell.as(root))).run?.passed, true);
    await gateway.call(setConnectionWrites, { params: { connectionId }, body: { enabled: true } }, cell.as(root));

    const actions = cell.client('actions');
    const signer = createGrantSigner(createPrivateKey(TEST_GRANT_KEYS.privateKey));
    const send = async (appointment: string, nhs: string, sign = true) => {
      const plan = {
        connectionId, object: 'bookings', at: new Date().toISOString(),
        operations: [{ key: uuidv7(), operation: 'custom' as const, identifier: appointment, customAction: 'book', values: { starts: '202611271400', nhs_number: nhs, theatre: 'THEATRE1' } }],
      };
      const prepared = await actions.call(prepareWrites, { body: plan }, cell.as(root));
      assert.equal(prepared.grantRequired, true);
      const grant = sign ? signer.sign({
        organisationId: cell.org, actionId: uuidv7(), actionKind: 'mutation', connectionId, object: 'bookings',
        statements: prepared.statements!, payloadSha256: prepared.payloadSha256!,
      }) : undefined;
      return (await actions.call(writeRecords, { body: { ...plan, ...(grant === undefined ? {} : { grant }) } }, cell.as(root))).results[0]!;
    };
    const booked = await send('APPT-77', '9434765919');
    assert.deepEqual([booked.outcome, booked.acknowledgement], ['applied', { code: 'AA' }], logs.slice(-6).join(''));
    const sent = parseMessage(theatres!.received.at(-1)!);
    assert.deepEqual([get(sent, 'MSH-9.2'), get(sent, 'MSH-11'), get(sent, 'SCH-1.1'), get(sent, 'PID-3.1'), get(sent, 'AIL-3.1')], ['S12', 'P', 'APPT-77', '9434765919', 'THEATRE1']);
    const rejected = await send('APPT-78', 'UNKNOWN');
    assert.deepEqual([rejected.outcome, rejected.error?.code, rejected.acknowledgement], ['failed', 'hl7.rejected', { code: 'AE', errorCode: '204' }]);
    // Without its grant, nothing leaves the cell.
    const count = theatres!.received.length;
    await assert.rejects(send('APPT-79', '9434765919', false), { code: 'write.grant_refused' });
    assert.equal(theatres!.received.length, count);
  });
});
