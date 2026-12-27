// The connector manifest (spec 14.1, 14.3): the boundary between anything a model or a
// person produced and anything the engine executes. A connection to a named system is
// this document, never code (docs/siloServiceCatalogue.doc.md).
//
// Closed sets: the protocol (an engine Silo writes) and the auth strategy (how a secret is
// placed). Everything a provider varies above that is data or a bounded expression:
// - records: a JSONata expression from the response body to the records;
// - fields: a path into the record, or a JSONata expression over it;
// - paging: a CEL expression from the last request and response to the next request
//   patch, or null to stop, with a mandatory page bound;
// - pushdown: per field and operator, a CEL expression giving the request patch (REST, and
//   GraphQL's variables), or a declaration the SQL engine compiles (SQL);
// - errors: CEL conditions over the response, each mapped to a meaning from a closed set;
// - writes: request templates whose bodies are JSONata over the values;
// - change streams: the sources of change per object (a closed set, spec 18.1), with the
//   webhook's signature check as CEL and its decoding as JSONata.
// The manifest never holds a secret: it names the fields a connection needs and where
// each belongs in a request.
//
// The SQL dialect is a string here and is checked by the SQL engine itself, the only code
// that may tell dialects apart (tests/architecture/providers.test.ts).
//
// Expressions are validated at save, by the expression evaluator, against the inputs of
// the block they sit in (services/expression-evaluator); a manifest with an expression
// that fails is refused, never repaired (spec 14.2).

import { browserProtocol, browserSource, browserSteps } from './browserSteps.contract.ts';
import { z } from 'zod';
import { stepsWithScopesPlaceholder } from '../../utils/guideScopes.util.ts';
import { JWT_ALGORITHMS } from '../../utils/jwt.util.ts';

export const MANIFEST_SCHEMA_VERSION = '1';

/** Protocols with an engine. Each has its own module under services/connect-runtime/protocols. */
export const PROTOCOLS = ['rest', 'graphql', 'soap', 'sql', 'odata', 'sap_rfc', 'sftp', 'file_share', 'email', 'mqtt', 'opc_ua', 'bigquery', 'hl7v2', 'series', 'browser', 'kafka'] as const;
export type Protocol = (typeof PROTOCOLS)[number];

/** How a secret reaches a request (spec 15.1). Named canonicalisations are expressions here. */
export const AUTH_STRATEGIES = [
  'none', 'api_key', 'bearer', 'basic', 'oauth2_code', 'oauth2_code_pkce', 'oauth2_client_credentials', 'oauth2_refresh',
  'jwt_bearer', 'mtls', 'session_cookie', 'username_password', 'x509', 'expression',
  // SOAP's WS-Security UsernameToken (OASIS), placed in the envelope's header by the credential service.
  'ws_security',
  // SFTP's public key authentication (RFC 4252 7): a username and a private key, opened by the credential service.
  'ssh_key',
] as const;
export type AuthStrategy = (typeof AUTH_STRATEGIES)[number];
export const OAUTH_STRATEGIES = ['oauth2_code', 'oauth2_code_pkce', 'oauth2_client_credentials', 'oauth2_refresh'] as const;

/** What an error means to Silo (spec 14.5). Self-heal fires on these, so they are a closed set. */
export const ERROR_MEANINGS = ['auth', 'rate_limit', 'not_found', 'upstream', 'bounds', 'conflict', 'validation'] as const;
export type ErrorMeaning = (typeof ERROR_MEANINGS)[number];

/** Filter operators a plan step may ask a source to apply (spec 14.5). */
export const FILTER_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'in', 'contains', 'starts_with', 'is_null', 'is_not_null',
  // D310: where things are (utils/spatialFilter.util.ts).
  'within_distance', 'within', 'intersects', 'in_bbox',
  // D380: words searched for by the system's own search (Gmail's q, a search= parameter): the records the system finds, in
  // whatever text it searches. Answered only by the source (never applied after a read: it is not exact there).
  'search'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const AGGREGATE_FUNCTIONS = ['count', 'sum', 'min', 'max', 'avg'] as const;
export type AggregateFunction = (typeof AGGREGATE_FUNCTIONS)[number];

/** The type lattice fields are inferred on (spec 14.6), plus the detected string formats. */
/** geometry (D310): a SQL column of a spatial type, read as GeoJSON or WKT in its dialect. */
export const FIELD_TYPES = ['string', 'integer', 'number', 'boolean', 'date', 'date-time', 'json', 'geometry'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** OData's primitive types an OData object's fields have (spec 14.4): what a filter's literal and a key are written as. */
export const EDM_TYPES = [
  'Edm.String', 'Edm.Guid', 'Edm.Boolean', 'Edm.Byte', 'Edm.SByte', 'Edm.Int16', 'Edm.Int32', 'Edm.Int64', 'Edm.Decimal', 'Edm.Double', 'Edm.Single',
  'Edm.Date', 'Edm.DateTime', 'Edm.DateTimeOffset',
] as const;
export type EdmType = (typeof EDM_TYPES)[number];

// ----------------------------------------------------------------------------- pieces

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'lower snake case, at most 63 characters');
/** A dot path into a record: a.b.c, each segment any key without dots. */
const fieldPath = z.string().min(1).max(500).regex(/^[^.\s][^.]*(\.[^.\s][^.]*)*$/, 'a dot path');
const label = z.string().trim().min(1).max(200);
const headerName = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, 'an HTTP header name');
const semver = z.string().regex(
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/,
  'semver',
);

export const celExpression = z.strictObject({ cel: z.string().trim().min(1).max(4_000) });
export const jsonataExpression = z.strictObject({ jsonata: z.string().trim().min(1).max(8_000) });
export type CelExpression = z.infer<typeof celExpression>;
export type JsonataExpression = z.infer<typeof jsonataExpression>;

/**
 * A path on the connection's base URL. {params.<name>} is replaced by a connection
 * parameter, encoded as one segment. Never absolute: the host comes from the manifest's
 * base URL only, so no value can send a request elsewhere.
 */
export const pathTemplate = z.string().max(2_048)
  .regex(/^\/[^\s]*$/, 'a path starting with /')
  .refine((p) => !p.includes('//') && !/(^|\/)\.\.?(\/|$)/.test(p), 'no empty or dot segments');

const queryValue = z.union([z.string().max(4_096), z.number(), z.boolean()]);

/** A GraphQL name (spec: Name). */
export const graphqlName = z.string().regex(/^[_A-Za-z][_0-9A-Za-z]{0,127}$/, 'a GraphQL name');

/** A change to a request: from paging, pushdown or a write. null removes a query parameter or header. */
export const requestPatch = z.strictObject({
  path: pathTemplate.optional(),
  query: z.record(z.string().min(1).max(200), z.union([queryValue, z.null()])).optional(),
  headers: z.record(headerName, z.union([z.string().max(4_096), z.null()])).optional(),
  /** Merged key by key into a JSON object body. */
  body: z.record(z.string().max(200), z.json()).optional(),
  /**
   * GraphQL: values for the query's declared variables; SOAP: for the operation's declared
   * parameters. null removes one. Values travel as variables or element text, never in the
   * query's or the envelope's structure.
   */
  variables: z.record(graphqlName, z.json()).optional(),
});
export type RequestPatch = z.infer<typeof requestPatch>;

export const requestTemplate = z.strictObject({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: pathTemplate,
  query: z.record(z.string().min(1).max(200), queryValue).default({}),
  headers: z.record(headerName, z.string().max(4_096)).default({}),
  body: z.json().optional(),
});
export type RequestTemplate = z.infer<typeof requestTemplate>;

// ----------------------------------------------------------------------------- blocks

const identity = z.strictObject({
  name: label,
  /** The vendor or product the connector speaks to. Display and catalogue only; no code reads it. */
  provider: label,
  version: semver,
  languageVersions: z.strictObject({ cel: z.string().max(20), jsonata: z.string().max(20) }).optional(),
});

const transport = z.strictObject({
  /** True for systems behind the customer's firewall: the Silo Agent runs the protocol (spec 10). */
  viaAgent: z.boolean(),
  /**
   * The origin requests go to, with an optional base path. {params.<name>} may name a host
   * part (a tenant subdomain). Absent for protocols without a URL (SQL).
   */
  baseUrl: z.string().max(500).regex(/^(?:(https?|sftp):\/\/[^\s/?#]+(\/[^\s?#]*)?|file:\/\/\/[^\s?#]+|mllps?:\/\/[^\s/?#]+)$/,
    'an http(s) origin, or an sftp host, and optional path; a file share\'s file:/// root; or an HL7 receiver\'s mllp(s)://host:port').optional(),
  tls: z.strictObject({ minVersion: z.enum(['1.2', '1.3']) }).optional(),
  /** Per request; the engine's own bound applies when absent. */
  timeoutMs: z.int().min(100).max(120_000).optional(),
  /**
   * Held in Silo's own store, not a customer system (spec 66.5): an Import Silo's rows, read
   * by the cell with its own credentials, never through an agent, never written. D326: a Silo
   * kept in one of the customer's own databases or warehouses names that connection: its rows
   * are read there, through the connection's own agent or statement API and login.
   */
  store: z.strictObject({
    kind: z.literal('silo'), siloId: z.uuid(), connectionId: z.uuid().optional(),
    /** D326, stage 3: the Silo's rows are Parquet files in its files store (the customer's lake), read back by Silo itself. */
    lake: z.literal(true).optional(),
  }).optional(),
});

const restProtocol = z.strictObject({
  kind: z.literal('rest'),
  format: z.literal('json').default('json'),
});
const sqlProtocol = z.strictObject({
  kind: z.literal('sql'),
  /** A grammar of the SQL engine. Checked by the engine, which alone tells dialects apart. */
  dialect: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
});
const graphqlProtocol = z.strictObject({ kind: z.literal('graphql') });
/** SOAP over HTTP: the envelope version decides its namespace, content type and where the action goes. */
const soapProtocol = z.strictObject({ kind: z.literal('soap'), version: z.enum(['1.1', '1.2']).default('1.1') });
/**
 * Email fallback (spec 14.4), for a system with no API: its notifications are forwarded to an
 * address minted for the connection, and records arrive only as they do (changeStream.email).
 */
const emailProtocol = z.strictObject({ kind: z.literal('email') });
/** OData (SAP S/4HANA and ECC, spec 14.4): its version decides the payload shape, paging and literals. */
const odataProtocol = z.strictObject({ kind: z.literal('odata'), version: z.enum(['4.0', '2.0']).default('4.0') });
/**
 * SFTP (spec 14.4: "SFTP and file share", discovered from the file header): files in a
 * directory on an SSH server, read by the credential service, which holds the login, and
 * parsed by the cell. The server is pinned by its host key (the connection's host_key_sha256).
 */
const sftpProtocol = z.strictObject({ kind: z.literal('sftp') });
/**
 * A file share (spec 14.4 "SFTP and file share", 10.4): files in a directory on the Silo
 * Agent's host (a share mounted there), read by the agent beneath the roots its owner allows
 * and parsed by the cell as SFTP's are. The root is the manifest's file:/// base; there is no
 * login: the host's own permissions and its owner's roots decide.
 */
const fileShareProtocol = z.strictObject({ kind: z.literal('file_share') });
/**
 * MQTT (spec 20.2), the Silo Agent's plugin: the broker is the connection's industrial endpoint,
 * reached by the agent on the customer's network. Topics, decoding and fields are the manifest's.
 */
const mqttProtocol = z.strictObject({ kind: z.literal('mqtt'), version: z.enum(['3.1.1', '5.0']).default('3.1.1') });
/**
 * OPC UA (spec 20.3), the Silo Agent's plugin: the server is the connection's industrial
 * endpoint; nodes are named by namespace URI and identifier, never by namespace index.
 */
const opcUaProtocol = z.strictObject({ kind: z.literal('opc_ua') });
/** The HL7 version 2 releases a message may name in MSH-12. */
export const HL7_VERSIONS = ['2.3', '2.3.1', '2.4', '2.5', '2.5.1', '2.6', '2.7', '2.7.1', '2.8', '2.8.1', '2.8.2'] as const;
/**
 * HL7 version 2 (D308), spoken inside a hospital's network by the Silo Agent: messages received
 * from its systems' feeds (ADT, SIU, ORU...) where the agent's owner configured a listener, and
 * written messages sent over MLLP to the receiver at the manifest's mllp(s):// base, each
 * acknowledged. version is MSH-12 of what Silo writes.
 */
const hl7v2Protocol = z.strictObject({ kind: z.literal('hl7v2'), version: z.enum(HL7_VERSIONS).default('2.5.1') });
/**
 * A series Silo's store (D311): Silo's own files of points by series and time, with roll-ups,
 * read by the cell. Only Silo writes such a manifest, for a series Silo it holds.
 */
const seriesProtocol = z.strictObject({ kind: z.literal('series') });
/**
 * Kafka (ENG-688; Tommy, 22 December 2026, D-1): a topic's messages, read by Silo from the cell (never by the Data Silo's
 * engine): the brokers, whether they speak TLS, and how the login is sent (SASL PLAIN or SCRAM), the login held by the
 * credential service, which alone connects, every broker socket under the cell's egress rules. A topic is an object (its
 * latest messages, decoded as MQTT's are); a Data Silo stream loads one batch by batch, its offsets kept by Silo.
 */
const kafkaBroker = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:\d{1,5}$/, 'a broker is host:port');
const kafkaProtocol = z.strictObject({
  kind: z.literal('kafka'),
  brokers: z.array(kafkaBroker).min(1).max(20),
  tls: z.boolean().default(true),
  sasl: z.enum(['none', 'plain', 'scram-sha-256', 'scram-sha-512']).default('plain'),
});
/** Protocols with an engine in this release. The others are refused at save until theirs exists. */
const protocol = z.discriminatedUnion('kind', [
  restProtocol, sqlProtocol, graphqlProtocol, soapProtocol, odataProtocol, emailProtocol, sftpProtocol, fileShareProtocol, mqttProtocol, opcUaProtocol,
  hl7v2Protocol, seriesProtocol,
  // D327, screen scraping: a recorded browser session the Silo Agent runs (browserSteps.contract.ts).
  browserProtocol,
  // ENG-688 (D-1): Kafka, read from the cell.
  kafkaProtocol,
]);

/** The connection parameter pinning an SFTP server: its host key's SHA-256, as OpenSSH prints it ("SHA256:" and base64). */
export const SFTP_HOST_KEY_PARAMETER = 'host_key_sha256';

/** A public, non-secret connection parameter: a tenant subdomain, a region, a database name. */
const parameter = z.strictObject({
  name,
  label,
  required: z.boolean().default(true),
  pattern: z.string().max(200).optional(),
});

const FIELD_ROLES = ['username', 'password', 'token', 'api_key', 'client_id', 'client_secret', 'private_key', 'passphrase',
  // D327: an authenticator's secret (its base32 seed, or the otpauth:// URI it is set up from), for a browser login's one-time codes.
  'otp_secret', 'other'] as const;

const authField = z.strictObject({
  name,
  kind: z.enum(['secret', 'public']),
  label,
  /** What the strategy uses it for: basic takes username and password, bearer a token. */
  role: z.enum(FIELD_ROLES).default('other'),
  /** Where api_key places it; none for a value only an expression or the strategy reads. */
  location: z.enum(['header', 'query', 'none']).default('none'),
  /** The header or query parameter name. */
  key: z.string().min(1).max(100).optional(),
  /** Written before the value, such as "Token ". */
  prefix: z.string().max(40).optional(),
});

const oauthEndpoints = z.strictObject({
  authorise: z.url({ protocol: /^https?$/ }).optional(),
  token: z.url({ protocol: /^https?$/ }).optional(),
  revoke: z.url({ protocol: /^https?$/ }).optional(),
  metadata: z.url({ protocol: /^https?$/ }).optional(),
});

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A place in a step's printed JSON: a dot path (data.app.clientId, apps.0.id). */
const printedPath = z.string().regex(/^[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+){0,9}$/);

/**
 * D433: how Silo makes what this way of signing in needs at the provider, for the person, with the provider's own
 * command-line tool, in a throwaway environment (D432): the tool (from npm, its version pinned), what the person gives it
 * to act for them, the provider's hosts it reaches, its steps (the tool's arguments, never a shell, or a file written for
 * it), what Silo keeps from what they print, and what the tool cannot give back, asked of the person last. In arguments
 * and files, {silo.redirectUri}, {silo.scopes} (space separated), {silo.scopesJson} (a JSON list) and {silo.name} (the
 * connection's name, in lower case with hyphens) are filled in. The person's own values reach the tool as environment
 * variables, never in an argument or a file.
 */
const provision = z.strictObject({
  tool: z.strictObject({
    package: z.string().regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,213}$/),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'a pinned version (1.2.3)'),
    bin: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  }),
  /** What the person gives the tool so it acts for them (its own sign-in), each passed to it as an environment variable. */
  signIn: z.array(z.strictObject({
    name, label, env: z.string().regex(ENV_NAME),
    /** Where the person makes it, in a sentence. */
    hint: z.string().trim().min(1).max(500).optional(),
  })).max(4).default([]),
  /** The provider's hosts the tool reaches (npm's registry is added). */
  hosts: z.array(z.string().regex(HOST_NAME)).min(1).max(10),
  steps: z.array(z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('run'), argv: z.array(z.string().max(1_000)).min(1).max(40),
      /** A folder within the run's folder that the step runs in (one an earlier step made). */
      cwd: z.string().max(200).optional(),
    }),
    z.strictObject({ kind: z.literal('file'), path: z.string().min(1).max(200), text: z.string().max(64_000) }),
  ])).min(1).max(12),
  /** What Silo keeps: a value from a step's printed JSON, into one of this way's fields or the app's client ID or secret. */
  results: z.array(z.strictObject({
    into: z.enum(['field', 'client_id', 'client_secret']), field: name.optional(),
    from: z.strictObject({ step: z.int().min(0).max(11), path: printedPath }),
  })).max(6).default([]),
  /** What the tool cannot give back (a secret it never prints), asked of the person last, with where they find it. */
  ask: z.array(z.strictObject({
    into: z.enum(['field', 'client_id', 'client_secret']), field: name.optional(), where: z.string().trim().min(1).max(500),
  })).max(4).default([]),
});
export type Provision = z.infer<typeof provision>;

const auth = z.strictObject({
  strategy: z.enum(AUTH_STRATEGIES),
  fields: z.array(authField).max(20).default([]),
  endpoints: oauthEndpoints.optional(),
  scopes: z.array(z.string().min(1).max(200)).max(100).default([]),
  /**
   * D440: the scopes only writing needs (creating, changing or removing records), asked for only by a connection allowed
   * to write (connect.connections.write_access): a connection that reads asks for the read scopes alone.
   */
  writeScopes: z.array(z.string().min(1).max(200)).max(50).default([]),
  scopeSeparator: z.enum([' ', ',']).default(' '),
  /** How the client authenticates at the token endpoint (RFC 6749 2.3.1). */
  clientAuthentication: z.enum(['client_secret_basic', 'client_secret_post']).default('client_secret_basic'),
  refresh: z.strictObject({
    mode: z.enum(['none', 'refresh_token', 'reauthenticate']),
    /** The provider issues a new refresh token on each use; the old one stops working. */
    rotatesRefreshToken: z.boolean().default(false),
    /** Refresh this long before expiry. */
    leadSeconds: z.int().min(0).max(3_600).default(60),
  }).optional(),
  /** strategy expression only: CEL over request, now, public and secret, giving { headers, query }. */
  sign: celExpression.optional(),
  /**
   * strategy ws_security only: the UsernameToken's password as text (over TLS) or as the
   * profile's digest of a nonce, the creation time and the password.
   */
  wsSecurity: z.strictObject({ password: z.enum(['text', 'digest']).default('text') }).optional(),
  /**
   * strategy jwt_bearer only: a token signed with the connection's private key (its private_key
   * field; a passphrase field when the key is encrypted). assertion: the token is the bearer
   * itself (a key-pair token), signed afresh for each request; grant: it is exchanged at the token
   * endpoint for an access token (RFC 7523), kept and renewed as an OAuth token is. claims is CEL
   * over public (the connection's public fields), key (key.spki_sha256: the public key's
   * fingerprint), issued and expires (seconds since the epoch: now, and now plus lifetimeSeconds),
   * giving the token's claims. No secret is in scope.
   */
  jwt: z.strictObject({
    use: z.enum(['assertion', 'grant']),
    algorithm: z.enum(JWT_ALGORITHMS).default('RS256'),
    claims: celExpression,
    lifetimeSeconds: z.int().min(30).max(3_600).default(3_000),
    /** Headers sent beside an assertion (a provider's statement of which kind of token it is). */
    headers: z.record(headerName, z.string().min(1).max(200)).default({}),
  }).optional(),
  /** D433: how Silo makes what this way needs at the provider, with its own tool, for the person who asks it to. */
  provision: provision.optional(),
  /**
   * Why Silo cannot make what this way needs with the provider's tool, where it can for another of the system's ways or
   * the tool's pages were read and gave no steps for this one: shown beside the way, so a way without "Set it up for me"
   * says why. Never beside steps.
   */
  cannotSetUp: z.string().trim().min(1).max(300).optional(),
}).superRefine((a, ctx) => {
  if (a.provision !== undefined && a.cannotSetUp !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['cannotSetUp'], message: 'a way Silo can set up has no reason it cannot' });
  }
  a.writeScopes.forEach((s, i) => {
    if (a.scopes.includes(s)) ctx.addIssue({ code: 'custom', path: ['writeScopes', i], message: 'a scope reading asks for already: write scopes are those only writing needs' });
  });
  if (a.provision !== undefined) {
    const fields = new Set(a.fields.map((f) => f.name));
    const app = a.strategy === 'oauth2_code' || a.strategy === 'oauth2_code_pkce' || a.strategy === 'oauth2_client_credentials';
    [...a.provision.results.map((r) => ['results', r] as const), ...a.provision.ask.map((r) => ['ask', r] as const)].forEach(([list, r], i) => {
      if (r.into === 'field' && (r.field === undefined || !fields.has(r.field))) {
        ctx.addIssue({ code: 'custom', path: ['provision', list, i, 'field'], message: 'names one of this way\'s fields' });
      }
      if (r.into !== 'field' && !app) ctx.addIssue({ code: 'custom', path: ['provision', list, i, 'into'], message: 'a client ID or secret is an app\'s: an OAuth way\'s' });
    });
    a.provision.results.forEach((r, i) => {
      if (r.from.step >= a.provision!.steps.length) ctx.addIssue({ code: 'custom', path: ['provision', 'results', i, 'from', 'step'], message: 'one of its steps' });
    });
    for (const step of a.provision.steps) {
      const where = step.kind === 'file' ? step.path : step.cwd ?? '.';
      if (where.startsWith('/') || where.split('/').includes('..')) ctx.addIssue({ code: 'custom', path: ['provision', 'steps'], message: 'within the run\'s folder' });
    }
    const envs = a.provision.signIn.map((f) => f.env);
    if (new Set(envs).size !== envs.length || envs.some((e) => e.startsWith('SILO_') || /PROXY|^PATH$|^HOME$|^NODE_|^NPM_CONFIG/.test(e))) {
      ctx.addIssue({ code: 'custom', path: ['provision', 'signIn'], message: 'each its own variable, none of the environment\'s own' });
    }
  }
  if ((a.strategy === 'jwt_bearer') !== (a.jwt !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['jwt'], message: 'jwt is given exactly when the strategy is jwt_bearer' });
  }
  if (a.strategy === 'jwt_bearer' && !a.fields.some((f) => f.role === 'private_key' && f.kind === 'secret')) {
    ctx.addIssue({ code: 'custom', path: ['fields'], message: 'a signed token needs a secret field with the role private_key' });
  }
  if (a.jwt?.use === 'grant' && a.endpoints?.token === undefined) {
    ctx.addIssue({ code: 'custom', path: ['endpoints', 'token'], message: 'a token exchanged for an access token needs the token endpoint' });
  }
  if (a.strategy === 'ws_security' && !(['username', 'password'] as const).every((role) => a.fields.some((f) => f.role === role))) {
    ctx.addIssue({ code: 'custom', path: ['fields'], message: 'a WS-Security UsernameToken needs a username field and a password field' });
  }
  if ((a.strategy === 'expression') !== (a.sign !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['sign'], message: 'sign is given exactly when the strategy is expression' });
  }
  if ((OAUTH_STRATEGIES as readonly string[]).includes(a.strategy) && a.endpoints?.token === undefined) {
    ctx.addIssue({ code: 'custom', path: ['endpoints', 'token'], message: 'an OAuth strategy needs a token endpoint' });
  }
  if ((a.strategy === 'oauth2_code' || a.strategy === 'oauth2_code_pkce') && a.endpoints?.authorise === undefined) {
    ctx.addIssue({ code: 'custom', path: ['endpoints', 'authorise'], message: 'an authorisation code strategy needs an authorise endpoint' });
  }
  const names = new Set<string>();
  a.fields.forEach((f, i) => {
    if (names.has(f.name)) ctx.addIssue({ code: 'custom', path: ['fields', i, 'name'], message: 'field names are unique' });
    names.add(f.name);
    if (f.location !== 'none' && f.key === undefined) {
      ctx.addIssue({ code: 'custom', path: ['fields', i, 'key'], message: 'a placed field names its header or query parameter' });
    }
  });
});

const field = z.strictObject({
  name,
  type: z.enum(FIELD_TYPES),
  nullable: z.boolean().default(true),
  /** REST: a dot path into the record (default: the name). OPC UA: a browse path, names split by /, or $browseName or $nodeId. */
  path: fieldPath.optional(),
  /** REST: computed from the record, $ being the record. */
  value: jsonataExpression.optional(),
  /** SQL: the column (default: the name). An identifier, quoted by the dialect. */
  column: z.string().min(1).max(128).optional(),
  /**
   * SQL (ENG-783): a table's primary key of several columns as one identifier: these fields' values joined with "|",
   * worked out once the row is read. Never a column, never filtered, sorted or grouped in the database.
   */
  key: z.array(name).min(2).max(8).optional(),
  format: z.string().max(40).optional(),
  provenance: z.enum(['observed', 'documented', 'both']).default('documented'),
}).refine((f) => f.path === undefined || f.value === undefined, 'a field has a path or a value, not both')
  .refine((f) => f.key === undefined || (f.column === undefined && f.path === undefined && f.value === undefined && f.type === 'string'),
    'a key worked out from other fields is text, and has no column, path or value of its own');

/**
 * D362: a request path's placeholders other than a connection parameter: {vars.x} (a value a
 * setup step gave, a dot path into it) and {record.x} (a dot path into the record an each step
 * asks about). Each is replaced by one encoded segment.
 */
export function chainPlaceholders(path: string): { scope: 'vars' | 'record'; path: string }[] {
  return [...path.matchAll(/\{(vars|record)\.([^{}]+)\}/g)].map((m) => ({ scope: m[1] as 'vars' | 'record', path: m[2]! }));
}

/**
 * D362: a value a REST read gets before its records, for the requests after it: who the
 * connection signs in as, the tenant or instance it reads, or an export the source prepares in
 * its own time. Its path may carry {params.x} and an earlier step's {vars.x}; patch (CEL over
 * params and vars) gives any other change. until asks again, waiting between, until the source
 * says it is ready.
 */
export const setupStep = z.strictObject({
  /** Later requests and expressions read it as vars.<name>. */
  name,
  request: requestTemplate,
  patch: celExpression.optional(),
  /** From the response to the value: $ the body, with $headers, $params and $vars. */
  value: jsonataExpression,
  until: z.strictObject({
    /** CEL over response, attempt, params and vars: true once the source is ready. */
    ready: celExpression,
    intervalSeconds: z.int().min(1).max(300),
    maxAttempts: z.int().min(1).max(1_000),
  }).optional(),
});
export type SetupStep = z.infer<typeof setupStep>;

/**
 * D362: a request for each record a page gave: its details (a list that gives only
 * identifiers), or its children (a parent's own list, over pages of its own). The path may
 * carry {record.x}, {params.x} and {vars.x}; patch (CEL over record, params and vars) gives
 * any other change. merge gives the record (an object), its records (an array: children, each
 * a record of the object), or null (dropped).
 */
export const eachStep = z.strictObject({
  request: requestTemplate.refine((r) => r.method === 'GET' || r.method === 'POST', 'a read is a GET or a POST'),
  patch: celExpression.optional(),
  paging: z.strictObject({ next: celExpression, maxPages: z.int().min(1).max(1_000) }).optional(),
  /** $ the response body, with $record, $headers, $params and $vars. */
  merge: jsonataExpression,
  /** A record the source answers not found for (gone since the list): dropped, or the read fails. */
  onMissing: z.enum(['drop', 'fail']).default('drop'),
});
export type EachStep = z.infer<typeof eachStep>;

/**
 * D363: the last resort, for what declarations and chains cannot say: sandboxed code (D323:
 * TypeScript or Python in WebAssembly, no network, file, secret or clock but the read's) that
 * turns a page's records into the object's records, asking for further requests if it needs
 * them. main(input) is given { round, page: { request, response, records }, responses, state,
 * params, vars } and returns { records?, requests?, state? }. The engine sends the requests it
 * asks for, through the credential service, on the manifest's host, within its limits, and
 * calls it again with their responses (status, headers, body; a refusal the source gave is
 * passed back, not thrown) until it asks for none; the records of every round are the page's.
 * state is kept across rounds and pages.
 */
export const sourceCode = z.strictObject({
  language: z.enum(['typescript', 'python']),
  source: z.string().min(1).max(100_000),
  /** Rounds of requests a page may take. */
  maxRounds: z.int().min(1).max(100).default(10),
  /** Requests one round may ask for. */
  maxRequests: z.int().min(1).max(500).default(100),
});
export type SourceCode = z.infer<typeof sourceCode>;

/** D363: a request the code asks for: a path on the manifest's host, never a host of its own. */
export const codeRequest = z.strictObject({
  method: z.enum(['GET', 'POST']),
  path: pathTemplate,
  query: z.record(z.string().min(1).max(200), queryValue).default({}),
  headers: z.record(headerName, z.string().max(4_096)).default({}),
  body: z.json().optional(),
});

/** D363: what the code returns each round. */
export const codeOutput = z.strictObject({
  records: z.array(z.record(z.string(), z.json())).max(100_000).default([]),
  requests: z.array(codeRequest).default([]),
  state: z.json().optional(),
});

/** REST: how one object is read. */
export const restSource = z.strictObject({
  kind: z.literal('rest'),
  request: requestTemplate.refine((r) => r.method === 'GET' || r.method === 'POST', 'a read is a GET or a POST'),
  /** From the response body to the records: an array, or one object. For a file (D306), from its decoded rows or tree. */
  records: jsonataExpression,
  /** Absent: one page. */
  paging: z.strictObject({ next: celExpression, maxPages: z.int().min(1).max(10_000) }).optional(),
  /** D362: values read first, in order, each for the requests after it. */
  setup: z.array(setupStep).max(10).default([]),
  /** D362: CEL over params and vars (record null) giving a change to the first request: a header carrying a tenant a setup step found, say. */
  patch: celExpression.optional(),
  /** D362: requests made for each record, in order, after the records expression. */
  each: z.array(eachStep).max(5).default([]),
  /** D363: sandboxed code after the records expression (and any each steps), for what neither says. */
  code: sourceCode.optional(),
  /**
   * D306: the body is JSON from an API (the default), or a published file: NDJSON, CSV (or any
   * delimiter), XML, or fixed-width text (feed.protocol.ts decodes it for the records expression);
   * or (D352) an X12 or EDIFACT interchange, decoded as utils/edi.util.ts's tree.
   */
  format: z.enum(['json', 'ndjson', 'csv', 'xml', 'fixed_width', 'x12', 'edifact']).default('json'),
  /** D306: the text's encoding. */
  encoding: z.enum(['utf-8', 'latin1', 'utf-16le']).default('utf-8'),
  /** D306, csv: the delimiter, lines to skip before the header (a title above it), and whether there is a header (else c1, c2…). */
  csv: z.strictObject({
    delimiter: z.enum([',', '\t', ';', '|']).default(','), skipRows: z.int().min(0).max(100).default(0), header: z.boolean().default(true),
  }).optional(),
  /** D306, fixed_width: each column by its first character (from 1) and its width. */
  columns: z.array(z.strictObject({ name: z.string().min(1).max(100), start: z.int().min(1).max(100_000), width: z.int().min(1).max(100_000) })).min(1).max(500).optional(),
  /** D306: the body is compressed: gzip, or a zip holding the file (member: its name pattern; default its only file). */
  archive: z.strictObject({
    kind: z.enum(['gzip', 'zip']), member: z.string().min(1).max(200).regex(/^[A-Za-z0-9._*?-]+$/).optional(),
  }).refine((a) => a.kind === 'zip' || a.member === undefined, 'only a zip names a member').optional(),
}).refine((s) => s.format === 'csv' || s.csv === undefined, { path: ['csv'], message: 'csv options go with format csv' })
  .refine((s) => (s.format === 'fixed_width') === (s.columns !== undefined), { path: ['columns'], message: 'fixed_width names its columns, and nothing else does' })
  .superRefine((s, ctx) => {
    // D362: a value is read before it is used, and a record is named only where there is one.
    const known = new Set<string>();
    const check = (path: string, at: (string | number)[], record: boolean) => {
      for (const p of chainPlaceholders(path)) {
        if (p.scope === 'record' && !record) ctx.addIssue({ code: 'custom', path: at, message: `{record.${p.path}} is only in an each step's path` });
        if (p.scope === 'vars' && !known.has(p.path.split('.')[0]!)) {
          ctx.addIssue({ code: 'custom', path: at, message: `{vars.${p.path}} names no earlier setup step` });
        }
      }
    };
    s.setup.forEach((step, i) => {
      check(step.request.path, ['setup', i, 'request', 'path'], false);
      if (known.has(step.name)) ctx.addIssue({ code: 'custom', path: ['setup', i, 'name'], message: `two setup steps are named ${step.name}` });
      known.add(step.name);
    });
    check(s.request.path, ['request', 'path'], false);
    s.each.forEach((step, i) => check(step.request.path, ['each', i, 'request', 'path'], true));
    if (s.each.length > 0 && s.format !== 'json') ctx.addIssue({ code: 'custom', path: ['each'], message: 'each step follows a JSON API\'s records, not a file\'s' });
    if (s.code !== undefined && s.format !== 'json') ctx.addIssue({ code: 'custom', path: ['code'], message: 'code follows a JSON API\'s records, not a file\'s' });
  });
export type RestSource = z.infer<typeof restSource>;

/** SQL: a table or view in the customer's database. The engine generates every statement. */
export const sqlSource = z.strictObject({
  kind: z.literal('sql'),
  schema: z.string().min(1).max(128).optional(),
  table: z.string().min(1).max(128),
  /** A column every read must filter, for a table that refuses an unfiltered scan: read from the start of time. */
  partitionColumn: z.string().min(1).max(128).optional(),
  /**
   * Where the table is a copy loaded from another system (D349: a warehouse fed by a pipeline),
   * that system's name: a write here may be overwritten by the next load, and the undo statement
   * says so.
   */
  loadedFrom: z.string().trim().min(1).max(200).optional(),
});
export type SqlSource = z.infer<typeof sqlSource>;

/** A dot path of GraphQL names: where something sits in a selection. */
const graphqlPath = z.string().max(500).regex(/^[_A-Za-z][_0-9A-Za-z]*(\.[_A-Za-z][_0-9A-Za-z]*)*$/, 'a dot path of GraphQL names');

/**
 * GraphQL: one root query field read with a query the engine builds from the plan. The
 * selection is the fields asked for (their paths under recordPath) and the extra paths
 * paging reads; every value a plan, a pushdown or paging supplies goes in a declared,
 * typed variable, passed as the same-named argument of the root field.
 */
export const graphqlSource = z.strictObject({
  kind: z.literal('graphql'),
  /** The endpoint, on the connection's base URL. */
  path: pathTemplate.default('/graphql'),
  /** The root Query field that lists the object. */
  root: graphqlName,
  /** The root field's arguments, as typed variables (a GraphQL type reference such as Int, String! or ContactFilter). */
  variables: z.array(z.strictObject({ name: graphqlName, type: z.string().min(1).max(200) })).max(20).default([]),
  /** Values always sent for declared variables, such as a page size. */
  constants: z.record(graphqlName, z.json()).default({}),
  /** Where the records sit in the root field's result: a dot path, mapped over lists (edges.node, nodes); empty for the result itself. */
  recordPath: graphqlPath.optional(),
  /** Paths under the root field the paging expression reads, such as pageInfo.endCursor. */
  select: z.array(graphqlPath).max(20).default([]),
  /** CEL from the last response (and the variables sent) to the next variables, or stop(). */
  paging: z.strictObject({ next: celExpression, maxPages: z.int().min(1).max(10_000) }).optional(),
});
export type GraphqlSource = z.infer<typeof graphqlSource>;

/** An XML element's local name (an NCName without dots, so a dot path can name a nesting). */
const xmlName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/, 'an XML element name');
const xmlPath = z.string().max(500).regex(/^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$/, 'a dot path of XML element names');

/**
 * SOAP (spec 14.4, discovered from a WSDL): one operation read with an envelope the engine
 * builds. Its parameters are child elements of the operation's request element, in the
 * order declared; every value a plan, a pushdown or paging supplies goes in a declared
 * parameter's text, escaped, never in an element name. Records sit at a path of element
 * local names under the Body, read with namespace prefixes removed; an element repeated or
 * not, a record is a record.
 */
export const soapSource = z.strictObject({
  kind: z.literal('soap'),
  /** The endpoint, on the connection's base URL. */
  path: pathTemplate.default('/'),
  /** The SOAPAction: a header for 1.1, the content type's action parameter for 1.2. */
  action: z.string().max(500).regex(/^[^"\r\n\\]*$/, 'no quotes, backslashes or line breaks').optional(),
  /** The operation's request element and its namespace. */
  operation: xmlName,
  namespace: z.string().max(500).regex(/^[A-Za-z][A-Za-z0-9+.-]*:[^\s"<>&']+$/, 'a namespace URI'),
  /** Whether the parameters are in the operation's namespace (elementFormDefault qualified) or unqualified. */
  qualified: z.boolean().default(true),
  /** The operation's parameters, as child elements in this order. */
  parameters: z.array(z.strictObject({ name: graphqlName })).max(30).default([]),
  /** Values always sent for declared parameters, such as a page size. */
  constants: z.record(graphqlName, z.union([z.string().max(4_096), z.number(), z.boolean()])).default({}),
  /** Where the records sit under the Body, such as GetContactsResponse.contacts.contact. */
  recordPath: xmlPath,
  paging: z.strictObject({ next: celExpression, maxPages: z.int().min(1).max(10_000) }).optional(),
});
export type SoapSource = z.infer<typeof soapSource>;

/** An OData identifier: an entity set or property name. */
const odataName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'an OData name');

/**
 * OData (spec 14.4, discovered from $metadata): one entity set read with a query the engine
 * writes. Filters, sort and limit compile natively ($filter, $orderby, $top), every value a
 * typed literal of its property's EDM type; records and paging follow the protocol's version.
 */
export const odataSource = z.strictObject({
  kind: z.literal('odata'),
  /** The service root under the connection's base URL (often the base itself: "/"). */
  servicePath: pathTemplate.default('/'),
  entitySet: odataName,
  /** Each property's EDM type, by property name; a property not named is a string. */
  types: z.record(odataName, z.enum(EDM_TYPES)).default({}),
  /** Pages one read follows at most; more is refused, never truncated. */
  maxPages: z.int().min(1).max(10_000).default(100),
});
export type OdataSource = z.infer<typeof odataSource>;

/** Email fallback: an object whose records arrive only in notifications; it is never read on demand. */
export const emailSource = z.strictObject({ kind: z.literal('email') });

/** An HL7 message type and trigger event, as MSH-9 names them: ADT^A01, SIU^S12. */
export const hl7Event = z.string().regex(/^[A-Z][A-Z0-9]{2}\^[A-Z0-9]{3}$/, 'an HL7 message type and trigger event, as ADT^A01');

/**
 * HL7 v2 (D308): an object whose records arrive in a feed's messages; it is never read on demand
 * (a Capture Silo keeps their state to read). A message of one of events is decoded by decode,
 * JSONata over the message's view (services/connect-runtime/protocols/hl7v2/view.protocol.ts:
 * type, event, structure, controlId, version, sentAt, receivedAt, sending and receiving
 * applications and facilities; fields, every value by its HL7 path as `PID-5.1` or
 * `PID-3[2].1`; segments, each with its own fields by relative path, for repeating groups),
 * giving a record, or a list of records (an ORU's results, one an OBX). A message of one of
 * deletes says the record its identifier names is gone (a cancelled appointment, SIU^S15).
 */
export const hl7v2Source = z.strictObject({
  kind: z.literal('hl7v2'),
  events: z.array(hl7Event).min(1).max(100),
  decode: jsonataExpression,
  deletes: z.array(hl7Event).max(50).default([]),
});
export type Hl7v2Source = z.infer<typeof hl7v2Source>;

/**
 * SFTP: the object's records are the rows of the files in a directory whose names match a
 * pattern (* and ? only), read in name order. CSV (a header row names the columns, which the
 * fields' paths name) or JSON Lines (one record per line, read by the fields' paths). More
 * files or bytes than declared are refused, never truncated.
 */
export const sftpSource = z.strictObject({
  kind: z.literal('sftp'),
  /** Under the connection's base path: relative segments, never "..". */
  directory: z.string().min(1).max(500).regex(/^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+)*$/, 'relative path segments, never ".."'),
  pattern: z.string().min(1).max(200).regex(/^[A-Za-z0-9._*?-]+$/, 'a file name pattern of letters, digits, ., _, -, * and ?'),
  /** CSV, JSON Lines, or (D352) an X12 or EDIFACT interchange a file. */
  format: z.enum(['csv', 'jsonl', 'x12', 'edifact']),
  /** CSV only. */
  delimiter: z.enum([',', '\t', ';', '|']).default(','),
  /**
   * EDI only (D352): the segment that starts each record, a line such as PO1 or LIN, with the
   * transaction's fields beside it; absent, a record a transaction. Fields by position: BEG03,
   * N1[ST]02 for a qualified segment, PO107-1 a component.
   */
  line: z.string().regex(/^[A-Z][A-Z0-9]{1,2}$/).optional(),
  maxFiles: z.int().min(1).max(1_000).default(100),
  maxFileBytes: z.int().min(1).max(100 * 1024 * 1024).default(10 * 1024 * 1024),
});
export type SftpSource = z.infer<typeof sftpSource>;
/** A file share's object: SFTP's shape, read by the agent on its host. */
export const fileShareSource = sftpSource.extend({ kind: z.literal('file_share') });
export type FileShareSource = z.infer<typeof fileShareSource>;

/** An MQTT topic filter: levels split by /, + one whole level, # the last level alone. */
const topicFilter = z.string().min(1).max(1_024).refine((f) => !f.includes('\u0000') && f.split('/').every((level, i, all) =>
  (!level.includes('#') || (level === '#' && i === all.length - 1)) && (!level.includes('+') || level === '+')), 'an MQTT topic filter (+ a whole level, # the last)');

/**
 * MQTT (spec 20.2): an object's records are the messages on a topic filter. decode is JSONata
 * over { topic: [its levels], payload, receivedAt } giving the record, whose fields are read by
 * their paths; site/+/line/+/temp gives a line by topic[1] and topic[3]. A read is the
 * broker's retained messages, gathered for snapshotMs (the backfill of 18.5); live telemetry
 * arrives through the change stream. Payloads: JSON, text, or Sparkplug B (D211): decode then
 * reads { messageType, groupId, edgeNodeId, deviceId, timestamp, seq, metrics, values }, each
 * metric named by its birth where a message gives only its alias, on a spBv1.0/... topic.
 */
export const mqttSource = z.strictObject({
  kind: z.literal('mqtt'),
  topic: topicFilter,
  payload: z.enum(['json', 'text', 'sparkplug_b']).default('json'),
  decode: jsonataExpression,
  qos: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(1),
  snapshotMs: z.int().min(100).max(10_000).default(2_000),
});
export type MqttSource = z.infer<typeof mqttSource>;

/**
 * Kafka (ENG-688, D-1): a topic's messages. A read is the latest messages of each partition (latest of each), each
 * decoded with decode from { key, value, partition, offset, timestamp }, value parsed as JSON or kept as text; decode
 * gives the record, or null to skip a message. A Data Silo stream loads the topic itself, batch by batch.
 */
export const kafkaSource = z.strictObject({
  kind: z.literal('kafka'),
  topic: z.string().regex(/^[A-Za-z0-9._-]{1,249}$/, 'a topic is letters, digits, dots, underscores and hyphens'),
  payload: z.enum(['json', 'text']).default('json'),
  decode: jsonataExpression,
  latest: z.int().min(1).max(10_000).default(100),
});
export type KafkaSource = z.infer<typeof kafkaSource>;

/** An OPC UA node by namespace URI and identifier: "nsu=<uri>;i=|s=|g=|b=<id>". Never a namespace index, which can change on restart. */
export const opcUaNode = z.string().max(1_300).regex(/^nsu=[^;\s]{1,500};((i=\d{1,10})|(s=\S{1,500})|(g=[0-9a-fA-F-]{36})|(b=[A-Za-z0-9+/=]{1,700}))$/,
  'an OPC UA node by namespace URI and identifier (nsu=...;i=|s=|g=|b=...)');

/**
 * OPC UA (spec 20.3): an object's records are the root node's child objects (of typeDefinition
 * where one is named). Each field's path is a browse path under the instance, browse names split
 * by / ("Temperature", "Motor/Speed"), or $browseName or $nodeId for the instance itself. A read
 * is the values now; subscriptions with sampling, queue and deadband feed the change stream.
 */
export const opcUaSource = z.strictObject({
  kind: z.literal('opc_ua'),
  root: opcUaNode,
  typeDefinition: opcUaNode.optional(),
  maxInstances: z.int().min(1).max(10_000).default(1_000),
});
export type OpcUaSource = z.infer<typeof opcUaSource>;

/**
 * OPC UA history (D311): the raw values a server's historian keeps for variable nodes, read by
 * the agent with HistoryRead. Each record is one value: its node's address (the field at $node:
 * the series), its source time ($time) and its value ($value, null where its quality is not
 * good). A read names its nodes (the node field equal to one, or in a list of at most 100) and
 * bounds its time (from: gte or gt; to: lt or lte; without a start, the day before its end;
 * without an end, now), which the engine sends; a read naming no node is refused, since a
 * server's whole history is never read. More than maxValues is refused, never cut.
 */
export const opcUaHistorySource = z.strictObject({
  kind: z.literal('opc_ua_history'),
  maxValues: z.int().min(1).max(1_000_000).default(100_000),
});
export type OpcUaHistorySource = z.infer<typeof opcUaHistorySource>;
export const OPC_UA_HISTORY_PATHS = ['$node', '$time', '$value'] as const;

/**
 * A series Silo's points (D311): each record a point of one series, its name (the field at
 * $series), its time ($time) and its value ($value). A read names its series (eq, or in at most
 * 1,000) and bounds its time; windows and summaries come from the roll-ups where whole.
 */
export const seriesSource = z.strictObject({ kind: z.literal('series') });
export const SERIES_PATHS = ['$series', '$time', '$value'] as const;

const pushdown = z.strictObject({
  filters: z.array(z.strictObject({
    field: name,
    ops: z.array(z.enum(FILTER_OPS)).min(1),
    /** REST: CEL over field, op, value and params giving the request patch. SQL compiles natively. */
    patch: celExpression.optional(),
  })).default([]),
  sort: z.array(z.strictObject({
    field: name,
    /** REST: CEL over field and direction giving the request patch. */
    patch: celExpression.optional(),
    /**
     * The directions the source sorts in; absent, both. A source that lists newest first and cannot list oldest first
     * (a mailbox, a message channel) declares ['desc']: the other direction is sorted after the source.
     */
    directions: z.array(z.enum(['asc', 'desc'])).min(1).max(2).optional(),
  })).default([]),
  /** REST: CEL over limit giving the request patch (a page size). */
  limit: z.strictObject({ patch: celExpression.optional() }).optional(),
  /** SQL only: aggregates the source computes. */
  aggregates: z.strictObject({
    functions: z.array(z.enum(AGGREGATE_FUNCTIONS)).min(1),
    groupBy: z.boolean().default(false),
    /** D311: grouping by time window (seconds to weeks) on a timestamp field, verified by conformance. */
    windows: z.boolean().default(false),
  }).optional(),
});

/**
 * One write operation an object declares (spec 42.5: an Action may use only operations the
 * manifest declares). REST: the request, {identifier} in its path standing for the record's
 * identifier, encoded as one segment. SQL: the declaration alone; the SQL engine generates
 * the statement (decision 2026-11-01), so no request, body or result is given.
 */
/**
 * A GraphQL write (spec 14.4, 42.5): the root Mutation field it calls, the field's typed
 * arguments (each sent as a declared variable, never as text in the document), and the paths
 * under its result to select back, such as the written record's identifier.
 */
const graphqlMutation = z.strictObject({
  field: z.string().regex(/^[_A-Za-z][_0-9A-Za-z]{0,127}$/, 'a GraphQL name'),
  variables: z.array(z.strictObject({ name: z.string().regex(/^[_A-Za-z][_0-9A-Za-z]{0,127}$/), type: z.string().min(1).max(200) })).min(1).max(30),
  select: z.array(z.string().max(500).regex(/^[_A-Za-z][_0-9A-Za-z]*(\.[_A-Za-z][_0-9A-Za-z]*)*$/)).max(20).default([]),
});

/** A SOAP write (spec 14.4, 42.5): the operation it calls, as a read names its own. */
const soapWrite = z.strictObject({
  action: z.string().max(500).regex(/^[^"\r\n\\]*$/, 'no quotes, backslashes or line breaks').optional(),
  operation: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/, 'an XML name'),
  namespace: z.string().max(500).regex(/^[A-Za-z][A-Za-z0-9+.-]*:[^\s"<>&']+$/, 'a namespace URI'),
  qualified: z.boolean().default(true),
  parameters: z.array(z.strictObject({ name: z.string().regex(/^[_A-Za-z][_0-9A-Za-z]{0,127}$/) })).min(1).max(30),
});

const restWrite = z.strictObject({
  request: requestTemplate.optional(),
  /** GraphQL: the mutation this write calls (the protocol's write, as request is REST's). */
  mutation: graphqlMutation.optional(),
  /** SOAP: the operation this write calls, its namespace and declared parameters. */
  soap: z.lazy(() => soapWrite).optional(),
  /**
   * D327, a browser connection: the steps that make the change in the system's own forms ({values.x}
   * the record's new values, {identifier} its own), with at least one expect seeing the system's
   * confirmation; a read step may take the identifier the system gave a record it made.
   */
  browser: browserSteps.min(1).optional(),
  /** From the values (and identifier for update and delete) to the body. */
  body: jsonataExpression.optional(),
  /** From the response to the written record's identifier. */
  result: jsonataExpression.optional(),
});

/** An OPC UA browse path under an instance: browse names split by /, each level named ("Motor/Start"). */
const browsePath = z.string().min(1).max(1_000).refine((p) => !p.startsWith('$') && p.split('/').every((segment) => segment !== ''),
  'a browse path: browse names split by /, no empty level');

/** An MQTT command topic (47.1): no wildcard, no system topic; {identifier} as one whole level stands for the record's identifier. */
export const commandTopic = z.string().min(1).max(1_024).refine((t) => !t.includes('\u0000') && !t.startsWith('$')
  && t.split('/').every((level) => !level.includes('+') && !level.includes('#') && ((!level.includes('{') && !level.includes('}')) || level === '{identifier}')),
'an MQTT topic with no wildcard: {identifier} a whole level');

/** An MQTT command's declared payload schema (47.1): each key a JSON payload carries, its type, and whether it must be there. */
const payloadKey = z.strictObject({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'a payload key'),
  type: z.enum(['string', 'number', 'integer', 'boolean']),
  required: z.boolean().default(true),
});

/**
 * An MQTT command (47.1): published to the topic ({identifier} the record's), at its QoS. A
 * retained publish persists on the broker, so it is declared per topic (20.2). The payload is
 * the body's result (default: the inputs): a JSON object of exactly the schema's keys and
 * types, or text.
 */
const mqttCommand = z.strictObject({
  topic: commandTopic,
  qos: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(1),
  retained: z.boolean().default(false),
  payload: z.enum(['json', 'text']).default('json'),
  schema: z.array(payloadKey).max(50).default([]),
});
export type MqttCommand = z.infer<typeof mqttCommand>;

/** An application or facility as MSH carries it (HD): a namespace, or namespace^universal id^type. */
const hl7Designator = z.string().max(227).regex(/^[^|~\\&\r\n]*$/, 'an HL7 application or facility: namespace, or namespace^universal id^type');

/**
 * An HL7 v2 message (D308): its header from here (MSH-3 to MSH-6, MSH-9; MSH-12 the protocol's
 * version; MSH-10 a control id unique to the operation, kept when it is sent again; MSH-11 P,
 * or T while a connection is verified), and its fields the body's: JSONata over the inputs
 * ($identifier the record's) giving an object of HL7 path to value ({"PID-3.1": nhs_number}) or
 * a list of {path, value}. segments are the segments after MSH in the order the message carries them; a
 * path names only those, and a segment repeated (OBX[2]) follows its declared place. Every value
 * is escaped. original asks the receiving application's AA, AE or AR; enhanced, the receiver's
 * commit acknowledgement (MSH-15 AL, MSH-16 NE).
 */
const hl7Message = z.strictObject({
  messageType: z.string().regex(/^[A-Z][A-Z0-9]{2}\^[A-Z0-9]{3}(\^[A-Z][A-Z0-9_]{2,9})?$/, 'an HL7 message type, trigger event and structure, as SIU^S12^SIU_S12'),
  segments: z.array(z.string().regex(/^[A-Z][A-Z0-9]{2}$/, 'a segment id, as PID')).min(1).max(100),
  sendingApplication: hl7Designator.default('SILO'),
  sendingFacility: hl7Designator.default(''),
  receivingApplication: hl7Designator.default(''),
  receivingFacility: hl7Designator.default(''),
  acknowledgement: z.enum(['original', 'enhanced']).default('original'),
});
export type Hl7Message = z.infer<typeof hl7Message>;

/**
 * An email connection's message (D351): sent through the cell's mail relay to the addresses named
 * here, and only these: never an address a record or a person supplies, so a write takes values
 * nowhere the connection's owner did not name. The subject is this one unless the body gives its
 * own; the body gives the text (a string) or { subject, text }.
 */
const emailMessage = z.strictObject({
  to: z.array(z.email().max(320)).min(1).max(20),
  cc: z.array(z.email().max(320)).max(20).default([]),
  subject: z.string().trim().min(1).max(200),
});
export type EmailMessage = z.infer<typeof emailMessage>;

/**
 * A custom action endpoint (spec 42.5): an operation that is not create, read, update or
 * delete ("convert lead", "close case"). A REST custom action names its request and declares
 * the fields it changes (its readable effect), which Silo reads as prior state and back
 * after; without them it cannot be bound to an Action type. A physical command (47.1) is an
 * OPC UA method call or an MQTT publish: it has no state, so it changes no field and is
 * verified by acknowledgement (47.6). `compensatedBy` names the custom action that undoes it,
 * for a compensating revert (42.8): a command's inverse.
 */
/** The OPC UA built-in types a method's input argument may take (D245). */
export const METHOD_ARGUMENT_TYPES = ['Boolean', 'SByte', 'Byte', 'Int16', 'UInt16', 'Int32', 'UInt32', 'Int64', 'Float', 'Double', 'String'] as const;
export type MethodArgumentType = (typeof METHOD_ARGUMENT_TYPES)[number];

const customAction = z.strictObject({
  name,
  label: label.optional(),
  /** REST: the endpoint's request. */
  request: requestTemplate.optional(),
  /**
   * OPC UA: the method called, its browse path under the instance ("Motor/Start"), and the input
   * arguments it takes, in the order it declares them, each by its name and built-in type (D245)
   * and, where there is no body, the custom action's input its value is taken from (default: its
   * name, where that is an input's name).
   */
  opcua: z.strictObject({
    method: browsePath,
    arguments: z.array(z.strictObject({ name: z.string().trim().min(1).max(128), type: z.enum(METHOD_ARGUMENT_TYPES), input: name.optional() }))
      .max(10).default([]),
  }).optional(),
  /** MQTT: the command published. */
  mqtt: mqttCommand.optional(),
  /** HL7 v2 (D308): the message sent, its fields the body's, by path. */
  hl7: hl7Message.optional(),
  /** Email (D351): the message sent, to the addresses named here alone; its text the body's. */
  email: emailMessage.optional(),
  /** D327, a browser connection: the steps that do it ({values.x} its inputs, {identifier} the record's). */
  browser: browserSteps.min(1).optional(),
  /**
   * From the inputs (and identifier) to the body (REST), the payload (MQTT) or the method's input
   * arguments by name (OPC UA). Default: the inputs themselves.
   */
  body: jsonataExpression.optional(),
  changes: z.array(name).max(100).default([]),
  compensatedBy: name.optional(),
});
export type CustomAction = z.infer<typeof customAction>;

/**
 * D437 (docs/siloMigrationProgramme.doc.md): records written many at a time, through the system's own bulk interface, for
 * a load of thousands or millions (D438). REST only; a SQL object loads through its ordinary writes, a transaction of up
 * to a thousand rows at a time. Records are given with a reference of Silo's (ref), so each one's outcome is known.
 * - batch: many records in one request. body is JSONata over $records ([{ref, identifier, values}], in order), $operation
 *   and $params; result is JSONata over the response ($, with $headers and $records) giving each record's outcome,
 *   [{ref, id, error}] (error null where it was written), or one entry a record in the order sent.
 * - job: an import job the system runs: created (its id read with id), the records uploaded as CSV or lines of JSON with
 *   a column for Silo's reference, closed, waited on (done, failed: CEL over the response's status and body), then each
 *   outcome read from the results requests (JSONata over the parsed rows giving [{ref, id, error}]). {job} in a path or
 *   a body stands for the job's id.
 */
export const BULK_OPERATIONS = ['create', 'upsert', 'update'] as const;
const bulkRequest = z.strictObject({ request: requestTemplate, body: jsonataExpression.optional() });
export const bulkWrite = z.strictObject({
  operations: z.array(z.enum(BULK_OPERATIONS)).min(1).max(3),
  /** At most this many records in one request (batch) or one job. */
  size: z.int().min(2).max(150_000),
  batch: z.strictObject({ request: requestTemplate, body: jsonataExpression, result: jsonataExpression }).optional(),
  job: z.strictObject({
    create: bulkRequest.extend({ id: jsonataExpression }),
    upload: z.strictObject({
      request: requestTemplate,
      format: z.enum(['csv', 'ndjson']),
      /** The column (CSV) or key (lines of JSON) holding Silo's reference for each record. */
      ref: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/).default('silo_ref'),
      /** csv: the columns, in order, each a field of the object's values (default: every field given). */
      columns: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/)).max(500).optional(),
      /** D439: a field's column (CSV) or key (lines of JSON) as the system names it, where it is not the field's own name. */
      names: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/), z.string().min(1).max(200)).optional(),
    }),
    close: bulkRequest.optional(),
    wait: z.strictObject({
      request: requestTemplate,
      /** CEL over status and body: true once the job has finished, well or not. */
      done: celExpression,
      /** CEL over status and body: true where the job as a whole failed (none of its outcomes can be trusted). */
      failed: celExpression.optional(),
      intervalSeconds: z.int().min(1).max(300).default(5),
      maxAttempts: z.int().min(1).max(5_000).default(720),
    }),
    results: z.array(z.strictObject({
      request: requestTemplate,
      format: z.enum(['csv', 'json']),
      /** JSONata over the parsed results ($: CSV rows as objects by header, or the JSON body): [{ref, id, error}]. */
      records: jsonataExpression,
    })).min(1).max(4),
  }).optional(),
}).refine((b) => (b.batch === undefined) !== (b.job === undefined), 'a bulk write is a batch or a job, exactly one');
export type BulkWrite = z.infer<typeof bulkWrite>;

const writes = z.strictObject({
  create: restWrite.optional(),
  /** A partial update: only the fields written are sent. */
  update: restWrite.optional(),
  /** A full update (42.5): the source replaces the record, so every field but the identifier is sent. */
  updateFull: restWrite.optional(),
  delete: restWrite.optional(),
  /** Creates the record its identifier names, or updates it (48.1: MERGE on SQL). */
  upsert: restWrite.optional(),
  custom: z.array(customAction).max(20).default([]),
  /**
   * SFTP and file share (D350): the file a write drops in the source's directory, in its format,
   * holding the records created; its name from a template whose {date} (YYYYMMDD), {time}
   * (HHMMSS, UTC) and {key} (the write's own, the same on a retry) are filled in. A delete
   * withdraws that file while it still holds exactly what was written.
   */
  file: z.strictObject({
    name: z.string().min(1).max(200).regex(/^(?:[A-Za-z0-9._-]|\{(?:date|time|key)\})+$/, 'letters, digits, ., _ and -, with {date}, {time} and {key}'),
  }).optional(),
  /**
   * D352: a dropped file in X12 or EDIFACT: the interchange's parties, the transaction or message
   * type and version (X12's functional group too), and segments, JSONata over each created record
   * giving its transaction's segments ([id, element, ...]); the envelope and its control numbers
   * are Silo's.
   */
  edi: z.strictObject({
    sender: z.strictObject({ qualifier: z.string().regex(/^[A-Z0-9]{1,4}$/).default('ZZ'), id: z.string().min(1).max(35) }),
    receiver: z.strictObject({ qualifier: z.string().regex(/^[A-Z0-9]{1,4}$/).default('ZZ'), id: z.string().min(1).max(35) }),
    type: z.string().regex(/^[A-Z0-9]{3,6}$/),
    version: z.string().min(3).max(20).regex(/^[A-Z0-9:]+$/),
    functional: z.string().regex(/^[A-Z]{2}$/).optional(),
    syntax: z.string().regex(/^UNO[A-Z]:[1-4]$/).optional(),
    usage: z.enum(['P', 'T']).default('P'),
    segments: jsonataExpression,
  }).optional(),
  /** D437: records written many at a time through the system's bulk interface (REST). */
  bulk: bulkWrite.optional(),
  /** physical: a write that moves something in the world (spec 47.7). */
  risk: z.enum(['standard', 'physical']).default('standard'),
  bounds: z.strictObject({
    maxRows: z.int().min(1).max(100_000),
    /** CEL over values and prior: false refuses the write. */
    valueCheck: celExpression.optional(),
  }),
});

const object = z.strictObject({
  name,
  label: label.optional(),
  /** The fields that identify a record. */
  identifier: z.array(name).min(1).max(8),
  /**
   * Other field sets the source declares unique (a unique constraint, say): candidates for
   * matching records across systems in resolution (spec 19.4, 23).
   */
  uniqueKeys: z.array(z.array(name).min(1).max(16)).max(50).optional(),
  fields: z.array(field).min(1).max(2_000),
  source: z.discriminatedUnion('kind', [restSource, sqlSource, graphqlSource, soapSource, odataSource, emailSource, sftpSource, fileShareSource, mqttSource, opcUaSource, opcUaHistorySource, seriesSource,
    hl7v2Source, browserSource, kafkaSource]),
  pushdown: pushdown.default({ filters: [], sort: [] }),
  writes: writes.optional(),
  /**
   * D312, REST: the object's records are files (a cloud drive's folder, a bucket's objects): the
   * fields giving a file's name, size, time and the provider's checksum, and the request fetching
   * one file's bytes ({identifier} its identifier, one encoded segment). A media set sync reads it
   * as it reads a folder.
   */
  files: z.strictObject({
    name, size: name, modifiedAt: name, checksum: name.optional(),
    content: requestTemplate.refine((r) => r.method === 'GET' && r.body === undefined, 'a file is fetched with a GET'),
    /**
     * D326: a Silo's files may be kept here. The request writing one file whole at {identifier} (a
     * bucket's PUT, an upload endpoint), its bytes the body; {identifier} may also stand in a query
     * value (an upload naming the object). Over any file of that name. In put, remove and content,
     * {path} is the file's name with its slashes kept, each part encoded (S3's and Azure's paths).
     */
    put: requestTemplate.refine((r) => (r.method === 'PUT' || r.method === 'POST') && r.body === undefined, 'a file is put with a PUT or POST, its bytes the body').optional(),
    /** D326: the request removing one file. */
    remove: requestTemplate.refine((r) => r.method === 'DELETE' && r.body === undefined, 'a file is removed with a DELETE').optional(),
    /** D326: the content request honours a Range header (bytes=start-end), so a large file is read in parts. */
    ranges: z.boolean().optional(),
    /**
     * D326: a short-lived link to read one file, signed in its query (S3's presigned URL, an Azure SAS):
     * the content request's URL with the query this expression gives. Evaluated by the credential
     * service alone, as auth.sign is, with request.seconds how long the link lasts (at most maxSeconds).
     */
    link: z.strictObject({ sign: celExpression, maxSeconds: z.int().min(60).max(604_800).default(3_600) }).optional(),
    /**
     * D326: a large file written in parts (S3's multipart upload, which Google Cloud Storage's XML API
     * shares; Azure's blocks). start begins one, its upload id read from the reply by an expression
     * (absent where none is needed); each part is a request whose body is the part's bytes, with
     * {upload}, {part} (from 1) and {block} (a fixed-width id, base64) in its path or query, its receipt
     * read from a header (S3's ETag); finish sends a body an expression writes from the parts
     * ($parts: part, block, receipt; $upload), and abort abandons one.
     */
    parts: z.strictObject({
      /** Bytes in every part but the last (S3 takes 5 MiB at the least). */
      size: z.int().min(1024 * 1024).max(32 * 1024 * 1024).default(16 * 1024 * 1024),
      start: z.strictObject({ request: requestTemplate, upload: jsonataExpression }).optional(),
      part: z.strictObject({ request: requestTemplate, receipt: z.strictObject({ header: z.string().regex(/^[A-Za-z0-9-]{1,100}$/) }).optional() }),
      finish: z.strictObject({ request: requestTemplate, body: jsonataExpression, contentType: z.enum(['application/xml', 'text/plain; charset=utf-8']) }),
      abort: requestTemplate.optional(),
    }).optional(),
  }).optional(),
  relationships: z.array(z.strictObject({
    field: name,
    targetObject: name,
    targetField: name,
    kind: z.enum(['foreign_key', 'reference', 'parent']),
    /** What the source does to this record when the one it references is deleted (spec 43.7: cascades are reported). */
    onDelete: z.enum(['cascade', 'restrict', 'set_null', 'no_action']).optional(),
  })).max(100).default([]),
});

const errors = z.strictObject({
  /** In order, before the protocol's own standard classification. */
  classify: z.array(z.strictObject({
    /** CEL over status, headers, body and sqlstate. */
    when: celExpression,
    meaning: z.enum(ERROR_MEANINGS),
    /** CEL giving seconds to wait before a retry. */
    retryAfter: celExpression.optional(),
  })).max(50).default([]),
});

const limits = z.strictObject({
  requestsPerSecond: z.number().positive().max(10_000).optional(),
  maxConcurrent: z.int().min(1).max(64).optional(),
  /** Attempts for a rate-limited or upstream failure, including the first. */
  maxAttempts: z.int().min(1).max(5).default(3),
});

const mapping = z.strictObject({
  object: name,
  field: name,
  objectType: z.string().min(1).max(200),
  property: z.string().min(1).max(200),
  confidence: z.number().min(0).max(1),
});

// ----------------------------------------------------------------------------- change streams

/**
 * Where a source's changes come from (spec 18.1). A closed set: each has a decoder Silo
 * runs. Database change data capture, MQTT telemetry and OPC UA subscriptions run in the Silo
 * Agent; provider event APIs join when their engine exists.
 */
export const CHANGE_SOURCE_KINDS = ['webhook', 'cdc', 'poll', 'email', 'mqtt', 'opcua', 'hl7v2'] as const;
export type ChangeSourceKind = (typeof CHANGE_SOURCE_KINDS)[number];

/** How a delta changes the entity it names (spec 18.2). */
export const CHANGE_OPERATIONS = ['insert', 'update', 'delete'] as const;

/**
 * The connection's inbound webhook (spec 18.8): one endpoint per connection, whatever
 * objects it carries. verify is CEL over the raw body, the lower-cased headers, the
 * connection parameters, now and secret.webhook (the connection's sealed signing secret),
 * evaluated inside the credential service only; it gives the signature the provider should
 * have sent and the one it did send, compared in constant time there, and the time the
 * provider signed, for replay protection. decode is JSONata from the body (parsed when it
 * is JSON) to the deltas.
 */
const changeWebhook = z.strictObject({
  verify: celExpression,
  decode: jsonataExpression,
  /** No delivery for this long marks the stream delayed and falls back to polling where declared (spec 18.7). */
  heartbeatSeconds: z.int().min(60).max(7 * 24 * 3_600).optional(),
});

/** A line of text a rule looks for: plain text, never a pattern. */
const emailText = z.string().min(1).max(200).regex(/^[^\r\n]+$/, 'one line of text');

/**
 * Email fallback's rules (spec 14.4): which senders are taken, and how each kind of
 * notification becomes one record. Templates, never regular expressions: a rule matches when
 * every condition's text is in the sender, subject or text; a field is the text after its
 * label, to the line's end, the next word, or a closing text.
 */
const changeEmail = z.strictObject({
  /** Only messages from these senders are read: an address, or @domain. */
  senders: z.array(z.string().max(254).regex(/^([^\s@]+@[^\s@]+\.[^\s@]+|@[^\s@]+\.[^\s@]+)$/, 'an address or @domain')).min(1).max(20),
  rules: z.array(z.strictObject({
    object: name,
    when: z.array(z.strictObject({ on: z.enum(['from', 'subject', 'body']), contains: emailText })).min(1).max(5),
    fields: z.array(z.strictObject({
      field: name,
      on: z.enum(['subject', 'body']),
      after: emailText,
      until: z.union([z.enum(['line', 'word']), emailText]).default('line'),
    })).min(1).max(100),
    /** delete: the notification says the record is gone (a cancellation). */
    op: z.enum(['upsert', 'delete']).default('upsert'),
  })).min(1).max(50),
  heartbeatSeconds: z.int().min(60).max(30 * 24 * 3_600).optional(),
});
export type ChangeEmailBlock = z.output<typeof changeEmail>;

const changeSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('webhook') }),
  /** Notifications forwarded to the connection's minted address (email fallback, spec 14.4). */
  z.strictObject({ kind: z.literal('email') }),
  /**
   * Read records modified after a stored watermark (spec 18.1): a field the source filters with
   * gt. A watermark read cannot see a record removed outright; where the source keeps removed
   * records with a marker (a deleted flag or time) and returns them past the watermark,
   * deletedField names it, and a record whose marker is set is a delete (decision 2026-11-15).
   */
  z.strictObject({ kind: z.literal('poll'), intervalSeconds: z.int().min(60).max(86_400), watermarkField: name, deletedField: name.optional() }),
  /** Change data capture, read by the Silo Agent (spec 10, 18.1). */
  z.strictObject({ kind: z.literal('cdc'), method: z.enum(['logical_replication', 'binlog', 'change_tracking']) }),
  /** MQTT telemetry (spec 20.2, 20.6): the agent's subscription to the object's topic filter, live, never spooled. */
  z.strictObject({ kind: z.literal('mqtt') }),
  /**
   * OPC UA subscriptions (spec 20.3): a monitored item per instance and field, sampled at
   * samplingMs (0: as fast as the server samples) with a queue of queueSize, changes smaller than
   * the deadband (absolute, or percent of the variable's range) filtered out by the server; the
   * server's timestamp is the delta's source_at. Live, never spooled.
   */
  z.strictObject({
    kind: z.literal('opcua'),
    samplingMs: z.number().min(0).max(3_600_000).default(1_000),
    queueSize: z.int().min(1).max(1_000).default(10),
    deadband: z.strictObject({ type: z.enum(['absolute', 'percent']), value: z.number().min(0).max(1e12) }).optional(),
  }),
  /**
   * An HL7 v2 feed (D308): received by the Silo Agent holding the capture, where its owner
   * configured the connection's listener; each message spooled before it is acknowledged.
   */
  z.strictObject({ kind: z.literal('hl7v2') }),
]);

const changeStreamObject = z.strictObject({
  object: name,
  /** In order of preference; the first healthy one is used (spec 18.1). */
  sources: z.array(changeSource).min(1).max(3),
  /** source_sequence where the source supplies a monotonic sequence, else observed_at (spec 18.6). */
  ordering: z.enum(['source_sequence', 'observed_at']).default('observed_at'),
  /** CEL over the delta giving its de-duplication key; default connection, entity and sequence. */
  dedupKey: celExpression.optional(),
});

const changeStream = z.strictObject({
  webhook: changeWebhook.optional(),
  email: changeEmail.optional(),
  objects: z.array(changeStreamObject).min(1).max(500),
});
export type ChangeStreamBlock = z.output<typeof changeStream>;
export type ChangeStreamObject = ChangeStreamBlock['objects'][number];

const conformance = z.strictObject({
  suiteVersion: z.string().max(40),
  runId: z.uuid(),
  passed: z.array(z.string().max(100)),
  failed: z.array(z.string().max(100)),
  notApplicable: z.array(z.string().max(100)),
});

/**
 * D350: an SFTP or file share object writes by dropping a file: create (the file) and delete
 * (withdrawing it), with the file's name; nothing else, since a file once dropped is not edited.
 */
function fileWriteIssues(o: {
  source: { kind: string; format?: string; line?: string | undefined };
  writes?: { file?: unknown; edi?: { functional?: string | undefined } | undefined; create?: unknown; delete?: unknown; update?: unknown; updateFull?: unknown; upsert?: unknown; custom: unknown[] } | undefined;
}, i: number, ctx: z.RefinementCtx): void {
  // D352: an EDI file's records start at a line segment; only EDI names one.
  const edi = o.source.format === 'x12' || o.source.format === 'edifact';
  if (o.source.line !== undefined && !edi) ctx.addIssue({ code: 'custom', path: ['objects', i, 'source', 'line'], message: 'only an EDI file names a line segment' });
  const w = o.writes;
  if (w === undefined) return;
  const at = ['objects', i, 'writes'];
  if (edi && w.edi === undefined) ctx.addIssue({ code: 'custom', path: [...at, 'edi'], message: 'an EDI file write names its interchange: parties, type, version and segments' });
  if (!edi && w.edi !== undefined) ctx.addIssue({ code: 'custom', path: [...at, 'edi'], message: 'only an X12 or EDIFACT file writes EDI' });
  if (o.source.format === 'x12' && w.edi !== undefined && w.edi.functional === undefined) {
    ctx.addIssue({ code: 'custom', path: [...at, 'edi', 'functional'], message: 'an X12 interchange names its functional group (PO for an 850)' });
  }
  if (w.file === undefined) ctx.addIssue({ code: 'custom', path: [...at, 'file'], message: 'a file write names its file (writes.file.name)' });
  if (w.create === undefined || w.delete === undefined) {
    ctx.addIssue({ code: 'custom', path: at, message: 'a file write declares create (the file dropped) and delete (withdrawing it)' });
  }
  if (w.update !== undefined || w.updateFull !== undefined || w.upsert !== undefined || w.custom.length > 0) {
    ctx.addIssue({ code: 'custom', path: at, message: 'a dropped file is not edited: only create and delete' });
  }
}

/** D367: the values only Silo knows, which a connect guide names rather than guesses. */
export const GUIDE_PLACEHOLDERS = ['{silo.redirectUri}', '{silo.scopes}'] as const;

/**
 * D367: what a person does outside Silo before connecting, written from the system's
 * documentation (by the builder, or by hand): where to register an application and what to
 * enter, which API to enable, where to find a key. {silo.redirectUri} and {silo.scopes} stand for
 * the cell's sign-in return address and the manifest's scopes, filled in where it is shown.
 */
export const connectGuide = z.strictObject({
  steps: z.array(z.strictObject({
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().min(1).max(2_000),
    /** Where it is done: the provider's console or settings page. */
    url: z.url({ protocol: /^https$/ }).max(2_000).optional(),
  })).min(1).max(12),
  /** The documentation page that says so. */
  source: z.url({ protocol: /^https?$/ }).max(2_000).optional(),
});
export type ConnectGuide = z.infer<typeof connectGuide>;

/**
 * D430: one of the ways a system offers to sign in (an app signed in to with OAuth, a token pasted, a service account).
 * A connector lists every way its documentation gives, and the person connecting chooses one for each connection: none
 * is chosen for them. Each says in a sentence what it takes, and has its own steps outside Silo.
 */
export const authOption = z.strictObject({
  name,
  label,
  /** What it takes, read before choosing: "Make an app in HubSpot once; each person then signs in with their account." */
  about: z.string().trim().min(1).max(300),
  auth,
  connectGuide: connectGuide.optional(),
});
export type AuthOption = z.infer<typeof authOption>;

/** D430: the protocols a connection may choose its way of signing in for: those reached over HTTP. */
export const AUTH_OPTION_PROTOCOLS: readonly Protocol[] = ['rest', 'graphql', 'soap', 'odata'];

export const manifestSchema = z.strictObject({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  identity,
  transport,
  protocol,
  params: z.array(parameter).max(20).default([]),
  auth,
  objects: z.array(object).min(1).max(500),
  errors: errors.default({ classify: [] }),
  limits: limits.default({ maxAttempts: 3 }),
  mapping: z.array(mapping).max(10_000).default([]),
  conformance: conformance.optional(),
  changeStream: changeStream.optional(),
  /** D367: what the person does outside Silo before connecting. */
  connectGuide: connectGuide.optional(),
  /**
   * D430: every way the system offers to sign in, where it offers more than one. A connection runs the one its person
   * chose (connect.connections.auth_option; manifestForConnection). auth and connectGuide above are the first way's, so
   * whatever reads a manifest without a connection reads a whole one.
   */
  authOptions: z.array(authOption).min(2).max(6).optional(),
}).superRefine((m, ctx) => {
  if (m.authOptions !== undefined) {
    if (!AUTH_OPTION_PROTOCOLS.includes(m.protocol.kind) || m.transport.viaAgent) {
      ctx.addIssue({ code: 'custom', path: ['authOptions'], message: 'a choice of sign-in is for a system reached over HTTP from the cell' });
    }
    const names = new Set<string>();
    m.authOptions.forEach((o, i) => {
      if (names.has(o.name)) ctx.addIssue({ code: 'custom', path: ['authOptions', i, 'name'], message: 'ways of signing in have names of their own' });
      names.add(o.name);
    });
    const first = m.authOptions[0]!;
    if (JSON.stringify(first.auth) !== JSON.stringify(m.auth)) {
      ctx.addIssue({ code: 'custom', path: ['auth'], message: 'auth is the first way of signing in\'s' });
    }
    if (JSON.stringify(first.connectGuide ?? null) !== JSON.stringify(m.connectGuide ?? null)) {
      ctx.addIssue({ code: 'custom', path: ['connectGuide'], message: 'connectGuide is the first way of signing in\'s' });
    }
  }
  // SFTP: an sftp host, a pinned host key, a username with a password or a private key; files read, and (D350) dropped.
  const sftp = m.protocol.kind === 'sftp';
  if (m.transport.baseUrl !== undefined && m.transport.baseUrl.startsWith('sftp://') !== sftp) {
    ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: sftp ? 'an SFTP connection names an sftp:// host' : 'only an SFTP connection names an sftp:// host' });
  }
  if (sftp) {
    if (m.transport.baseUrl === undefined) ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'an SFTP connection names its host' });
    if (!m.params.some((p) => p.name === SFTP_HOST_KEY_PARAMETER && p.required)) {
      ctx.addIssue({ code: 'custom', path: ['params'], message: `an SFTP connection pins its server: declare the required parameter ${SFTP_HOST_KEY_PARAMETER}` });
    }
    const roles = new Set(m.auth.fields.map((f) => f.role));
    const login = m.auth.strategy === 'username_password' ? roles.has('username') && roles.has('password')
      : m.auth.strategy === 'ssh_key' ? roles.has('username') && roles.has('private_key') : false;
    if (!login) ctx.addIssue({ code: 'custom', path: ['auth'], message: 'SFTP logs in with a username and a password (username_password) or a private key (ssh_key)' });
    m.objects.forEach((o, i) => {
      fileWriteIssues(o, i, ctx);
      if (o.pushdown.filters.length > 0 || o.pushdown.sort.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown'], message: 'files are read whole: filters and sorts are applied after the source' });
      }
    });
  } else if (m.auth.strategy === 'ssh_key') {
    ctx.addIssue({ code: 'custom', path: ['auth', 'strategy'], message: 'a private key logs in to SFTP only' });
  }
  // A file share: the agent's host, a file:/// root, no login; files read, and (D350) dropped.
  const share = m.protocol.kind === 'file_share';
  if (m.transport.baseUrl !== undefined && m.transport.baseUrl.startsWith('file:///') !== share) {
    ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: share ? 'a file share names its root as file:///' : 'only a file share names a file:/// root' });
  }
  if (share) {
    if (m.transport.baseUrl === undefined) ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'a file share names its root on the agent\'s host' });
    if (!m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'a file share is read by the Silo Agent on its host' });
    if (m.auth.strategy !== 'none') ctx.addIssue({ code: 'custom', path: ['auth', 'strategy'], message: 'a file share has no login: the agent\'s host and its owner\'s roots decide' });
    m.objects.forEach((o, i) => {
      fileWriteIssues(o, i, ctx);
      if (o.pushdown.filters.length > 0 || o.pushdown.sort.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown'], message: 'files are read whole: filters and sorts are applied after the source' });
      }
    });
  }
  if (m.auth.strategy === 'ws_security' && m.protocol.kind !== 'soap') {
    ctx.addIssue({ code: 'custom', path: ['auth', 'strategy'], message: 'WS-Security is SOAP\'s: it travels in the envelope' });
  }
  // D437: bulk writes are REST requests; a SQL object loads through its ordinary writes, a transaction at a time.
  m.objects.forEach((o, i) => {
    if (o.writes?.bulk !== undefined && m.protocol.kind !== 'rest') {
      ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes', 'bulk'], message: 'bulk writes are a REST system\'s: other systems load through their ordinary writes' });
    }
  });
  // OPC UA (20.3): the agent's plugin; each field a browse path or the instance's own name or node; reads only until physical writes.
  if (m.protocol.kind === 'opc_ua') {
    if (!m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'OPC UA runs in the Silo Agent' });
    if (m.transport.baseUrl !== undefined) ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'the server is the connection\'s industrial endpoint, not the manifest\'s' });
    if (m.auth.strategy === 'username_password' && !(['username', 'password'] as const).every((role) => m.auth.fields.some((f) => f.role === role))) {
      ctx.addIssue({ code: 'custom', path: ['auth', 'fields'], message: 'an OPC UA login is a username and a password' });
    }
    m.objects.forEach((o, i) => {
      // Setpoints and commands (47.1): an update writes each field's variable, the declaration alone; a custom action calls a
      // method; every OPC UA write is physical.
      if (o.writes !== undefined) {
        const w = o.writes;
        const at = (...p: (string | number)[]) => ['objects', i, 'writes', ...p];
        if (w.risk !== 'physical') ctx.addIssue({ code: 'custom', path: at('risk'), message: 'every OPC UA write is physical (47.1)' });
        if (w.create !== undefined || w.updateFull !== undefined || w.delete !== undefined || w.upsert !== undefined) {
          ctx.addIssue({ code: 'custom', path: at(), message: 'an OPC UA object takes setpoint updates and method calls' });
        }
        if (w.update !== undefined && Object.keys(w.update).length > 0) {
          ctx.addIssue({ code: 'custom', path: at('update'), message: 'an OPC UA update is the declaration alone: the agent writes each field\'s variable' });
        }
        const id = o.fields.find((f) => f.name === o.identifier[0]);
        if (o.identifier.length !== 1 || (id?.path ?? id?.name) !== '$browseName') {
          ctx.addIssue({ code: 'custom', path: ['objects', i, 'identifier'], message: 'a written OPC UA object is identified by its instances\' browse names ($browseName)' });
        }
      }
      // History (D311): a value's node, time and value; the read names its nodes and range, which the engine sends.
      if (o.source.kind === 'opc_ua_history') {
        const byPath = new Map(o.fields.map((f) => [f.path ?? f.name, f]));
        if (o.fields.length !== 3 || !OPC_UA_HISTORY_PATHS.every((p) => byPath.has(p))) {
          ctx.addIssue({ code: 'custom', path: ['objects', i, 'fields'], message: 'an OPC UA history object has three fields: $node, $time and $value' });
        } else {
          if (byPath.get('$node')!.type !== 'string') ctx.addIssue({ code: 'custom', path: ['objects', i, 'fields'], message: 'a history value\'s node is text, its address' });
          if (byPath.get('$time')!.type !== 'date-time') ctx.addIssue({ code: 'custom', path: ['objects', i, 'fields'], message: 'a history value\'s time is a date-time' });
          const allowed: Record<string, readonly string[]> = { [byPath.get('$node')!.name]: ['eq', 'in'], [byPath.get('$time')!.name]: ['gte', 'gt', 'lt', 'lte'] };
          o.pushdown.filters.forEach((f, j) => {
            if (f.ops.some((op) => !(allowed[f.field] ?? []).includes(op))) {
              ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown', 'filters', j], message: 'a history read takes its nodes (eq, in) and its range (gte, gt, lt, lte)' });
            }
          });
        }
        if (o.pushdown.sort.length > 0) ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown', 'sort'], message: 'history is sorted after the source' });
        if (o.writes !== undefined) ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes'], message: 'history is read, never written' });
        return;
      }
      if (o.pushdown.filters.length > 0 || o.pushdown.sort.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown'], message: 'nodes are read whole: filters and sorts are applied after the source' });
      }
      o.fields.forEach((f, j) => {
        if (f.value !== undefined) ctx.addIssue({ code: 'custom', path: ['objects', i, 'fields', j, 'value'], message: 'an OPC UA field reads a browse path; compute in a derived property' });
        const path = f.path ?? f.name;
        if (path !== '$browseName' && path !== '$nodeId' && path.split('/').some((segment) => segment === '')) {
          ctx.addIssue({ code: 'custom', path: ['objects', i, 'fields', j, 'path'], message: 'a browse path names each level: no empty segment' });
        }
      });
    });
  }
  // A series Silo (D311): Silo's own store, read in the cell; each object a series' points.
  if (m.protocol.kind === 'series') {
    if (m.transport.store === undefined || m.transport.viaAgent || m.transport.baseUrl !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['transport'], message: 'a series store is a Silo\'s own, read in the cell' });
    }
    m.objects.forEach((o, i) => {
      const byPath = new Map(o.fields.map((f) => [f.path ?? f.name, f]));
      if (o.fields.length !== 3 || !SERIES_PATHS.every((p) => byPath.has(p))) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'fields'], message: 'a series object has three fields: $series, $time and $value' });
      }
      if (o.writes !== undefined) ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes'], message: 'a series Silo is written by Silo, never through a connection' });
    });
  }
  // ENG-688 (D-1): Kafka, from the cell; its login a SASL username and password, or none where the brokers take none.
  if (m.protocol.kind === 'kafka') {
    const kafka = m.protocol;
    if (m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'Kafka is read from the cell, through the organisation\'s private link where it has one' });
    if (m.transport.baseUrl !== undefined) ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'a Kafka connection names its brokers, not a URL' });
    if ((kafka.sasl === 'none') !== (m.auth.strategy === 'none')) {
      ctx.addIssue({ code: 'custom', path: ['auth', 'strategy'], message: 'a SASL login is a username and a password; without SASL, no login' });
    }
    if (m.auth.strategy !== 'none' && (m.auth.strategy !== 'username_password' || !(['username', 'password'] as const).every((role) => m.auth.fields.some((f) => f.role === role)))) {
      ctx.addIssue({ code: 'custom', path: ['auth'], message: 'a Kafka login is a username and a password' });
    }
    m.objects.forEach((o, i) => {
      if (o.source.kind !== 'kafka') ctx.addIssue({ code: 'custom', path: ['objects', i, 'source'], message: 'a Kafka connection\'s objects are its topics' });
      if (o.writes !== undefined) ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes'], message: 'Silo reads a Kafka topic; it does not write to one' });
      if (o.pushdown.filters.length > 0 || o.pushdown.sort.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown'], message: 'messages are read whole: filters and sorts are applied after the source' });
      }
    });
  }
  m.objects.forEach((o, i) => {
    if (o.source.kind === 'kafka' && m.protocol.kind !== 'kafka') ctx.addIssue({ code: 'custom', path: ['objects', i, 'source'], message: 'a topic is read through a Kafka connection' });
  });
  // Industrial (spec 20.1): the agent's plugin, its broker the connection's endpoint; a write publishes a command (47.1).
  if (m.protocol.kind === 'mqtt') {
    if (!m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'MQTT runs in the Silo Agent' });
    if (m.transport.baseUrl !== undefined) ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'the broker is the connection\'s industrial endpoint, not the manifest\'s' });
    if (m.auth.strategy === 'username_password' && !(['username', 'password'] as const).every((role) => m.auth.fields.some((f) => f.role === role))) {
      ctx.addIssue({ code: 'custom', path: ['auth', 'fields'], message: 'an MQTT login is a username and a password' });
    }
    m.objects.forEach((o, i) => {
      if (o.writes !== undefined) {
        const w = o.writes;
        if (w.risk !== 'physical') ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes', 'risk'], message: 'every MQTT publish is physical (47.1)' });
        if (w.create !== undefined || w.update !== undefined || w.updateFull !== undefined || w.delete !== undefined || w.upsert !== undefined) {
          ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes'], message: 'an MQTT object publishes commands: its custom actions' });
        }
        if (o.identifier.length !== 1) {
          ctx.addIssue({ code: 'custom', path: ['objects', i, 'identifier'], message: 'a commanded MQTT object has one identifier, its topic\'s {identifier}' });
        }
      }
      if (o.pushdown.filters.length > 0 || o.pushdown.sort.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown'], message: 'messages are read whole: filters and sorts are applied after the source' });
      }
    });
  }
  // HL7 v2 (D308): inside the hospital's network, by the agent; a feed is received, a message sent to the receiver at the base.
  if (m.protocol.kind === 'hl7v2') {
    if (!m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'HL7 v2 is spoken inside the hospital\'s network, by the Silo Agent' });
    if (m.auth.strategy !== 'none') ctx.addIssue({ code: 'custom', path: ['auth', 'strategy'], message: 'MLLP carries no login: the network, TLS and the agent\'s targets decide' });
    if (m.transport.baseUrl !== undefined && !/^mllps?:\/\//.test(m.transport.baseUrl)) {
      ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'an HL7 receiver is mllp://host:port, or mllps:// over TLS' });
    }
    m.objects.forEach((o, i) => {
      if (o.writes !== undefined) {
        const w = o.writes;
        if (w.create !== undefined || w.update !== undefined || w.updateFull !== undefined || w.delete !== undefined || w.upsert !== undefined) {
          ctx.addIssue({ code: 'custom', path: ['objects', i, 'writes'], message: 'an HL7 object sends messages: its custom actions' });
        }
        if (m.transport.baseUrl === undefined) ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'an HL7 connection that sends names its receiver: mllp://host:port' });
      }
      if (o.pushdown.filters.length > 0 || o.pushdown.sort.length > 0 || o.pushdown.limit !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['objects', i, 'pushdown'], message: 'messages arrive whole: an HL7 feed is never queried' });
      }
      if (o.source.kind === 'hl7v2') {
        const events = new Set(o.source.events);
        o.source.deletes.forEach((e, j) => {
          if (!events.has(e)) ctx.addIssue({ code: 'custom', path: ['objects', i, 'source', 'deletes', j], message: `${e} is decoded as the other events are: list it in events` });
        });
      }
    });
  }
  // D327: a browser session runs in the Silo Agent, against the system's own web pages.
  if (m.protocol.kind === 'browser') {
    if (!m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'a browser session runs in the Silo Agent, inside the customer\'s network' });
    if (m.transport.baseUrl === undefined || !/^https?:\/\//.test(m.transport.baseUrl)) {
      ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'a browser connection names its system\'s web address: http(s)://host, and an optional path' });
    }
  }
  if (m.protocol.kind === 'email' && m.changeStream?.email === undefined) {
    ctx.addIssue({ code: 'custom', path: ['changeStream', 'email'], message: 'an email connection declares how its notifications are read' });
  }
  m.changeStream?.email?.rules.forEach((r, i) => {
    const at = ['changeStream', 'email', 'rules', i];
    const object = m.objects.find((o) => o.name === r.object);
    const streamed = m.changeStream?.objects.find((x) => x.object === r.object);
    if (object === undefined || streamed === undefined || !streamed.sources.some((src) => src.kind === 'email')) {
      ctx.addIssue({ code: 'custom', path: [...at, 'object'], message: `${r.object} is not an object streamed from email` });
      return;
    }
    const fields = new Set(object.fields.map((f) => f.name));
    r.fields.forEach((f, j) => {
      if (!fields.has(f.field)) ctx.addIssue({ code: 'custom', path: [...at, 'fields', j, 'field'], message: `${f.field} is not a field of ${r.object}` });
    });
    const extracted = new Set(r.fields.map((f) => f.field));
    for (const id of object.identifier) {
      if (!extracted.has(id)) ctx.addIssue({ code: 'custom', path: [...at, 'fields'], message: `the rule extracts no ${id}: a record is known by its identifier` });
    }
  });
  const objects = new Set<string>();
  m.objects.forEach((o, i) => {
    const at = (...path: (string | number)[]) => ['objects', i, ...path];
    if (objects.has(o.name)) ctx.addIssue({ code: 'custom', path: at('name'), message: 'object names are unique' });
    objects.add(o.name);
    // Sparkplug B lives in its own namespace (D211): spBv1.0/<group>/<message type>/<edge node>[/<device>].
    if (o.source.kind === 'mqtt' && o.source.payload === 'sparkplug_b' && !o.source.topic.startsWith('spBv1.0/')) {
      ctx.addIssue({ code: 'custom', path: at('source', 'topic'), message: 'a Sparkplug B object reads a spBv1.0/... topic' });
    }
    // An OPC UA server's history (D311) is read over the same protocol as its nodes.
    if (o.source.kind !== m.protocol.kind && !(o.source.kind === 'opc_ua_history' && m.protocol.kind === 'opc_ua')) {
      ctx.addIssue({ code: 'custom', path: at('source', 'kind'), message: `the source must be a ${m.protocol.kind} source` });
    }
    const fields = new Set(o.fields.map((f) => f.name));
    if (fields.size !== o.fields.length) ctx.addIssue({ code: 'custom', path: at('fields'), message: 'field names are unique' });
    for (const id of o.identifier) {
      if (!fields.has(id)) ctx.addIssue({ code: 'custom', path: at('identifier'), message: `identifier ${id} is not a field` });
    }
    (o.uniqueKeys ?? []).forEach((key, j) => key.forEach((f) => {
      if (!fields.has(f)) ctx.addIssue({ code: 'custom', path: at('uniqueKeys', j), message: `${f} is not a field` });
    }));
    if (o.writes?.edi !== undefined && m.protocol.kind !== 'sftp' && m.protocol.kind !== 'file_share') {
      ctx.addIssue({ code: 'custom', path: at('writes', 'edi'), message: 'only an SFTP or file share connection drops EDI files' });
    }
    if (o.writes?.file !== undefined && m.protocol.kind !== 'sftp' && m.protocol.kind !== 'file_share') {
      ctx.addIssue({ code: 'custom', path: at('writes', 'file'), message: 'only an SFTP or file share connection drops files' });
    }
    // D351: an email connection writes by sending its messages, custom actions alone.
    if (m.protocol.kind === 'email' && o.writes !== undefined
      && (o.writes.create !== undefined || o.writes.update !== undefined || o.writes.updateFull !== undefined || o.writes.delete !== undefined
        || o.writes.upsert !== undefined || o.writes.custom.length === 0)) {
      ctx.addIssue({ code: 'custom', path: at('writes'), message: 'an email connection writes only by sending its messages (custom actions with email)' });
    }
    // A write speaks its protocol: a request for REST, a mutation for GraphQL; custom actions are REST's.
    if (o.writes !== undefined && (m.protocol.kind === 'rest' || m.protocol.kind === 'graphql' || m.protocol.kind === 'soap')) {
      for (const op of ['create', 'update', 'updateFull', 'delete', 'upsert'] as const) {
        const w = o.writes[op];
        if (w === undefined) continue;
        if (m.protocol.kind === 'graphql' && (w.mutation === undefined || w.request !== undefined)) {
          ctx.addIssue({ code: 'custom', path: at('writes', op), message: 'a GraphQL write names its mutation, not a request' });
        }
        if (m.protocol.kind === 'rest' && (w.mutation !== undefined || w.soap !== undefined)) {
          ctx.addIssue({ code: 'custom', path: at('writes', op), message: 'a REST write names its request' });
        }
        if (m.protocol.kind === 'graphql' && w.soap !== undefined) {
          ctx.addIssue({ code: 'custom', path: at('writes', op, 'soap'), message: 'a GraphQL write names its mutation' });
        }
        if (m.protocol.kind === 'soap' && (w.soap === undefined || w.request !== undefined || w.mutation !== undefined)) {
          ctx.addIssue({ code: 'custom', path: at('writes', op), message: 'a SOAP write names its operation' });
        }
      }
      if (m.protocol.kind !== 'rest' && o.writes.custom.length > 0) {
        ctx.addIssue({ code: 'custom', path: at('writes', 'custom'), message: 'custom actions are REST endpoints' });
      }
    }
    const declared = (path: (string | number)[], fieldName: string) => {
      if (!fields.has(fieldName)) ctx.addIssue({ code: 'custom', path: at(...path), message: `${fieldName} is not a field` });
    };
    const patched = m.protocol.kind === 'rest' || m.protocol.kind === 'graphql' || m.protocol.kind === 'soap';
    o.pushdown.filters.forEach((f, j) => {
      declared(['pushdown', 'filters', j, 'field'], f.field);
      if (patched && f.patch === undefined) {
        ctx.addIssue({ code: 'custom', path: at('pushdown', 'filters', j, 'patch'), message: `a ${m.protocol.kind} filter says how it changes the request` });
      }
    });
    o.pushdown.sort.forEach((s, j) => {
      declared(['pushdown', 'sort', j, 'field'], s.field);
      if (patched && s.patch === undefined) {
        ctx.addIssue({ code: 'custom', path: at('pushdown', 'sort', j, 'patch'), message: `a ${m.protocol.kind} sort says how it changes the request` });
      }
    });
    if (patched && o.pushdown.limit !== undefined && o.pushdown.limit.patch === undefined) {
      ctx.addIssue({ code: 'custom', path: at('pushdown', 'limit', 'patch'), message: `a ${m.protocol.kind} limit says how it changes the request` });
    }
    if (o.files !== undefined) {
      if (m.protocol.kind !== 'rest') ctx.addIssue({ code: 'custom', path: at('files'), message: 'a REST object lists files' });
      for (const [key, value] of Object.entries(o.files)) if (key !== 'content' && key !== 'put' && key !== 'remove' && typeof value === 'string') declared(['files', key], value);
      // D326: a store of a Silo's files lists them by a prefix of their names, and puts and removes them.
      if ((o.files.put === undefined) !== (o.files.remove === undefined)) {
        ctx.addIssue({ code: 'custom', path: at('files'), message: 'a place a Silo\'s files are kept both puts and removes them' });
      }
      if (o.files.parts !== undefined && o.files.put === undefined) {
        ctx.addIssue({ code: 'custom', path: at('files', 'parts'), message: 'a file is written in parts where it is also put whole' });
      }
      if (o.files.link !== undefined && m.auth.strategy !== 'expression') {
        ctx.addIssue({ code: 'custom', path: at('files', 'link'), message: 'a read link is signed by an expression, with the expression strategy\'s fields' });
      }
      if (o.identifier.length !== 1) ctx.addIssue({ code: 'custom', path: at('identifier'), message: 'a file is fetched by one identifier' });
    }
    if (m.protocol.kind !== 'sql' && m.protocol.kind !== 'series' && o.pushdown.aggregates !== undefined) {
      ctx.addIssue({ code: 'custom', path: at('pushdown', 'aggregates'), message: 'only the SQL and series engines push aggregates down' });
    }
    o.relationships.forEach((r, j) => declared(['relationships', j, 'field'], r.field));
    const customs = new Set<string>();
    o.writes?.custom.forEach((c, j) => {
      const here = (...p: (string | number)[]) => at('writes', 'custom', j, ...p);
      const kind = m.protocol.kind;
      if (kind !== 'rest' && kind !== 'opc_ua' && kind !== 'mqtt' && kind !== 'hl7v2' && kind !== 'email' && kind !== 'browser') {
        ctx.addIssue({ code: 'custom', path: here(), message: 'custom actions are REST endpoints, OPC UA methods, MQTT commands, HL7 messages, emails or a browser connection\'s steps' });
      }
      // D327: a browser custom action declares what it changes, read back after (42.5), as a REST one does.
      if (kind === 'browser' && c.changes.length === 0) {
        ctx.addIssue({ code: 'custom', path: here('changes'), message: 'a browser custom action declares the fields it changes: its readable effect (42.5)' });
      }
      if (kind === 'email') {
        if (c.email === undefined || c.request !== undefined || c.opcua !== undefined || c.mqtt !== undefined || c.hl7 !== undefined) {
          ctx.addIssue({ code: 'custom', path: here('email'), message: 'an email custom action names the message it sends' });
        }
        if (c.changes.length > 0) {
          ctx.addIssue({ code: 'custom', path: here('changes'), message: 'a message changes no field read here: it is verified by the relay taking it' });
        }
      } else if (c.email !== undefined) {
        ctx.addIssue({ code: 'custom', path: here('email'), message: 'only an email connection sends email' });
      }
      if (kind === 'hl7v2') {
        if (c.hl7 === undefined || c.request !== undefined || c.opcua !== undefined || c.mqtt !== undefined) {
          ctx.addIssue({ code: 'custom', path: here('hl7'), message: 'an HL7 custom action names the message it sends' });
        }
        if (c.body === undefined) ctx.addIssue({ code: 'custom', path: here('body'), message: 'an HL7 message\'s fields are the body\'s, by path' });
        if (c.changes.length > 0) {
          ctx.addIssue({ code: 'custom', path: here('changes'), message: 'a message changes no field read here: it is verified by its acknowledgement' });
        }
        if (c.hl7?.segments.includes('MSH')) ctx.addIssue({ code: 'custom', path: here('hl7', 'segments'), message: 'MSH is the header, written from the message\'s settings' });
      } else if (c.hl7 !== undefined) {
        ctx.addIssue({ code: 'custom', path: here('hl7'), message: 'only an HL7 connection sends HL7 messages' });
      }
      if (kind === 'rest' && (c.request === undefined || c.opcua !== undefined || c.mqtt !== undefined)) {
        ctx.addIssue({ code: 'custom', path: here('request'), message: 'a REST custom action names its request' });
      }
      if (kind === 'rest' && c.changes.length === 0) {
        ctx.addIssue({ code: 'custom', path: here('changes'), message: 'a REST custom action declares the fields it changes: its readable effect (42.5)' });
      }
      if (kind === 'opc_ua' && (c.opcua === undefined || c.request !== undefined || c.mqtt !== undefined)) {
        ctx.addIssue({ code: 'custom', path: here('opcua'), message: 'an OPC UA custom action names the method it calls' });
      }
      if (kind === 'opc_ua' && c.body !== undefined && (c.opcua?.arguments.length ?? 0) === 0) {
        ctx.addIssue({ code: 'custom', path: here('body'), message: 'a method that takes no input arguments has no body' });
      }
      if (c.opcua !== undefined && new Set(c.opcua.arguments.map((a) => a.name)).size !== c.opcua.arguments.length) {
        ctx.addIssue({ code: 'custom', path: here('opcua', 'arguments'), message: 'a method names each input argument once' });
      }
      c.opcua?.arguments.forEach((a, k) => {
        if (c.body === undefined && a.input === undefined && !name.safeParse(a.name).success) {
          ctx.addIssue({ code: 'custom', path: here('opcua', 'arguments', k, 'input'), message: `name the input ${a.name} is taken from: an input's name is lower snake case` });
        }
      });
      if (c.opcua !== undefined && new Set(c.opcua.arguments.map((a) => a.input ?? a.name)).size !== c.opcua.arguments.length) {
        ctx.addIssue({ code: 'custom', path: here('opcua', 'arguments'), message: 'each input argument is taken from an input of its own' });
      }
      if (kind === 'mqtt' && (c.mqtt === undefined || c.request !== undefined || c.opcua !== undefined)) {
        ctx.addIssue({ code: 'custom', path: here('mqtt'), message: 'an MQTT custom action names the command it publishes' });
      }
      if ((kind === 'opc_ua' || kind === 'mqtt') && c.changes.length > 0) {
        ctx.addIssue({ code: 'custom', path: here('changes'), message: 'a command has no state: it changes no field, and is verified by acknowledgement (47.6)' });
      }
      if (c.mqtt !== undefined) {
        if (c.mqtt.payload === 'text' && c.mqtt.schema.length > 0) ctx.addIssue({ code: 'custom', path: here('mqtt', 'schema'), message: 'a text payload has no keys' });
        if (new Set(c.mqtt.schema.map((k) => k.name)).size !== c.mqtt.schema.length) {
          ctx.addIssue({ code: 'custom', path: here('mqtt', 'schema'), message: 'payload keys are unique' });
        }
        if (c.mqtt.topic.split('/').filter((level) => level === '{identifier}').length > 1) {
          ctx.addIssue({ code: 'custom', path: here('mqtt', 'topic'), message: 'the topic names the record once' });
        }
      }
      if (customs.has(c.name)) ctx.addIssue({ code: 'custom', path: here('name'), message: 'custom action names are unique' });
      customs.add(c.name);
      c.changes.forEach((f, k) => declared(['writes', 'custom', j, 'changes', k], f));
    });
    o.writes?.custom.forEach((c, j) => {
      if (c.compensatedBy !== undefined && (!customs.has(c.compensatedBy) || c.compensatedBy === c.name)) {
        ctx.addIssue({ code: 'custom', path: at('writes', 'custom', j, 'compensatedBy'), message: 'compensatedBy names another custom action of the object' });
      }
      // An inverse is sent with no inputs: there is no prior state to send (47.6).
      if ((o.writes?.custom.find((x) => x.name === c.compensatedBy)?.opcua?.arguments.length ?? 0) > 0) {
        ctx.addIssue({ code: 'custom', path: at('writes', 'custom', j, 'compensatedBy'), message: 'an inverse method takes no input arguments: it is called with none' });
      }
    });
    for (const op of ['create', 'update', 'updateFull', 'delete', 'upsert'] as const) {
      const w = o.writes?.[op];
      if (w === undefined) continue;
      if (m.protocol.kind === 'rest' && w.request === undefined) {
        ctx.addIssue({ code: 'custom', path: at('writes', op, 'request'), message: 'a REST write names its request' });
      }
      if (m.protocol.kind === 'odata' && (w.request !== undefined || w.mutation !== undefined || w.soap !== undefined)) {
        ctx.addIssue({ code: 'custom', path: at('writes', op), message: 'an OData write is written by the engine: it names no request, mutation or operation' });
      }
      if (m.protocol.kind === 'sql' && (w.request !== undefined || w.body !== undefined || w.result !== undefined)) {
        ctx.addIssue({ code: 'custom', path: at('writes', op), message: 'an SQL write is generated by the engine: it declares the operation only' });
      }
      // D327: a browser connection writes by its steps, and only it has steps.
      if ((m.protocol.kind === 'browser') !== (w.browser !== undefined)
        || (m.protocol.kind === 'browser' && (w.request !== undefined || w.mutation !== undefined || w.soap !== undefined || w.body !== undefined || w.result !== undefined))) {
        ctx.addIssue({ code: 'custom', path: at('writes', op, 'browser'), message: 'a browser connection\'s write is its steps, and only a browser connection\'s is' });
      }
    }
    o.writes?.custom.forEach((c, j) => {
      if ((m.protocol.kind === 'browser') !== (c.browser !== undefined)
        || (m.protocol.kind === 'browser' && (c.request !== undefined || c.opcua !== undefined || c.mqtt !== undefined || c.hl7 !== undefined || c.email !== undefined || c.body !== undefined))) {
        ctx.addIssue({ code: 'custom', path: at('writes', 'custom', j, 'browser'), message: 'a browser connection\'s custom action is its steps, and only a browser connection\'s is' });
      }
    });
  });
  if ((m.protocol.kind === 'rest' || m.protocol.kind === 'graphql' || m.protocol.kind === 'soap') && m.transport.baseUrl === undefined) {
    ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: `a ${m.protocol.kind} connector names its base URL` });
  }
  // A SQL connection run from the cell (a cloud warehouse's statement API) names its origin (the egress
  // allows https only, outside development); which
  // dialects may be, and which go through the Silo Agent, is the SQL engine's to say (protocols/sql/checks.protocol.ts).
  if (m.protocol.kind === 'sql' && !m.transport.viaAgent && m.transport.store === undefined && m.transport.baseUrl === undefined) {
    ctx.addIssue({ code: 'custom', path: ['transport', 'baseUrl'], message: 'a SQL connection reached from the cell names its origin; a customer\'s database is reached through the Silo Agent' });
  }
  if (m.transport.store !== undefined) {
    // An Import Silo's rows are read with SQL; a series Silo's files with the series engine (D311).
    if (m.protocol.kind !== 'sql' && m.protocol.kind !== 'series') ctx.addIssue({ code: 'custom', path: ['protocol'], message: 'a Silo store is read with SQL, or a series Silo\'s by the series engine' });
    if (m.transport.store.connectionId !== undefined && m.protocol.kind !== 'sql') {
      ctx.addIssue({ code: 'custom', path: ['transport', 'store', 'connectionId'], message: 'a Silo kept in a customer\'s connection is read with SQL' });
    }
    if (m.transport.viaAgent) ctx.addIssue({ code: 'custom', path: ['transport', 'viaAgent'], message: 'a Silo store is read in the cell, never through an agent' });
    if (m.auth.strategy !== 'none') ctx.addIssue({ code: 'custom', path: ['auth', 'strategy'], message: 'a Silo store is read with the cell\'s own credentials' });
    if (m.objects.some((o) => o.writes !== undefined)) ctx.addIssue({ code: 'custom', path: ['objects'], message: 'a Silo holds a copy: nothing is written to it' });
  }
  if (m.changeStream !== undefined) {
    const streamed = new Set<string>();
    m.changeStream.objects.forEach((s, i) => {
      const at = (...path: (string | number)[]) => ['changeStream', 'objects', i, ...path];
      const object = m.objects.find((o) => o.name === s.object);
      if (object === undefined) {
        ctx.addIssue({ code: 'custom', path: at('object'), message: `${s.object} is not an object` });
        return;
      }
      if (streamed.has(s.object)) ctx.addIssue({ code: 'custom', path: at('object'), message: 'an object has one change stream entry' });
      streamed.add(s.object);
      const kinds = s.sources.map((source) => source.kind);
      if (new Set(kinds).size !== kinds.length) ctx.addIssue({ code: 'custom', path: at('sources'), message: 'each source kind once' });
      s.sources.forEach((source, j) => {
        if (source.kind === 'webhook' && m.changeStream!.webhook === undefined) {
          ctx.addIssue({ code: 'custom', path: at('sources', j), message: 'a webhook source needs the change stream webhook block' });
        }
        if (source.kind === 'mqtt' && object.source.kind !== 'mqtt') {
          ctx.addIssue({ code: 'custom', path: at('sources', j), message: 'only an MQTT object streams by MQTT' });
        }
        if ((source.kind === 'hl7v2') !== (object.source.kind === 'hl7v2')) {
          ctx.addIssue({ code: 'custom', path: at('sources', j), message: 'an HL7 object streams from its feed, and only an HL7 object does' });
        }
        if (source.kind === 'opcua') {
          if (object.source.kind !== 'opc_ua') ctx.addIssue({ code: 'custom', path: at('sources', j), message: 'only an OPC UA object streams by subscription' });
          // Each sample names its instance, so the record is known without a read: identified by the instance itself.
          const unnamed = object.identifier.filter((name) => {
            const path = object.fields.find((f) => f.name === name)?.path ?? name;
            return path !== '$browseName' && path !== '$nodeId';
          });
          if (unnamed.length > 0) {
            ctx.addIssue({ code: 'custom', path: at('sources', j), message: 'a subscribed OPC UA object is identified by its instance: $browseName or $nodeId' });
          }
          if (source.deadband?.type === 'percent' && source.deadband.value > 100) {
            ctx.addIssue({ code: 'custom', path: at('sources', j, 'deadband', 'value'), message: 'a percent deadband is at most 100' });
          }
        }
        if (source.kind === 'cdc' && !m.transport.viaAgent) {
          ctx.addIssue({ code: 'custom', path: at('sources', j), message: 'change data capture runs in the Silo Agent' });
        }
        if (source.kind === 'poll') {
          const pushable = object.pushdown.filters.some((f) => f.field === source.watermarkField && f.ops.includes('gt'));
          if (!object.fields.some((f) => f.name === source.watermarkField)) {
            ctx.addIssue({ code: 'custom', path: at('sources', j, 'watermarkField'), message: `${source.watermarkField} is not a field` });
          } else if (!pushable) {
            ctx.addIssue({ code: 'custom', path: at('sources', j, 'watermarkField'), message: 'the source must filter the watermark field with gt' });
          }
          if (source.deletedField !== undefined && !object.fields.some((f) => f.name === source.deletedField)) {
            ctx.addIssue({ code: 'custom', path: at('sources', j, 'deletedField'), message: `${source.deletedField} is not a field` });
          }
        }
      });
    });
  }
  const params = new Set(m.params.map((p) => p.name));
  for (const [path, text] of [['transport', m.transport.baseUrl ?? ''], ...m.objects.map((o, i) =>
    o.source.kind === 'graphql' || o.source.kind === 'soap' ? [`objects.${i}.source.path`, o.source.path] as const
      : [`objects.${i}.source.request.path`, o.source.kind === 'rest' ? o.source.request.path : ''] as const)] as const) {
    for (const match of text.matchAll(/\{params\.([a-z][a-z0-9_]*)\}/g)) {
      if (!params.has(match[1]!)) ctx.addIssue({ code: 'custom', path: path.split('.'), message: `params.${match[1]} is not a declared parameter` });
    }
  }
});

export type Manifest = z.output<typeof manifestSchema>;
export type ManifestInput = z.input<typeof manifestSchema>;

/**
 * D430: the manifest a connection runs, given the way of signing in its person chose (connect.connections.auth_option):
 * that way's auth and steps in place of the first's; and (D434) asking for none of the scopes it connects without. Every service that signs in, reads, writes or tests a connection
 * reads its manifest through this (tests/architecture/authOptions.test.ts). A manifest offering one way, or a connection
 * that has not chosen, is the manifest as written; so is one naming a way the version no longer has, which
 * chosenAuthOption reports as not chosen, so the person is asked again.
 */
export function manifestForConnection(m: Manifest, connection: ConnectionChoices | null): Manifest {
  const kept = withoutScopes(connection?.writeAccess === true ? withWriteScopes(m) : m, connection?.scopesLeftOut ?? []);
  const chosen = chosenAuthOption(kept, connection?.authOption ?? null);
  if (chosen === undefined) return kept;
  const { connectGuide: _first, ...rest } = kept;
  return chosen.connectGuide === undefined ? { ...rest, auth: chosen.auth } : { ...rest, auth: chosen.auth, connectGuide: chosen.connectGuide };
}

/**
 * What a connection's person chose of how it signs in (connect.connections): the way (D430), the scopes it connects
 * without, which its system withholds (D434), and whether it is allowed to write, so asks for the write scopes too (D440).
 */
export interface ConnectionChoices { readonly authOption: string | null; readonly scopesLeftOut: readonly string[]; readonly writeAccess: boolean }

/** D440: a manifest each of whose ways of signing in asks for its write scopes as well as its read ones. */
export function withWriteScopes(m: Manifest): Manifest {
  const asks = (a: Manifest['auth']): Manifest['auth'] => (a.writeScopes.length === 0 ? a
    : { ...a, scopes: [...a.scopes, ...a.writeScopes.filter((s) => !a.scopes.includes(s))], writeScopes: [] });
  return { ...m, auth: asks(m.auth), ...(m.authOptions === undefined ? {} : { authOptions: m.authOptions.map((o) => ({ ...o, auth: asks(o.auth) })) }) };
}

/** D434: a manifest none of whose ways of signing in asks for these scopes. */
export function withoutScopes(m: Manifest, leftOut: readonly string[]): Manifest {
  if (leftOut.length === 0) return m;
  const out = new Set(leftOut);
  const keep = (a: Manifest['auth']): Manifest['auth'] => (a.scopes.some((s) => out.has(s)) ? { ...a, scopes: a.scopes.filter((s) => !out.has(s)) } : a);
  return {
    ...m, auth: keep(m.auth),
    ...(m.authOptions === undefined ? {} : { authOptions: m.authOptions.map((o) => ({ ...o, auth: keep(o.auth) })) }),
  };
}

/**
 * D433: the scopes allowed at the provider for a way of signing in: its own, or, where it asks none (a token made in the
 * provider's settings is given its permissions there), those the other ways ask for.
 */
export function scopesToMake(manifest: Manifest, way: Manifest['auth']): string[] {
  if (way.scopes.length > 0) return way.scopes;
  return [...new Set((manifest.authOptions ?? []).flatMap((o) => o.auth.scopes))];
}

/** D440: the scopes a way allows at the provider only for writing: its own, or, where it asks none at all, the other ways'. */
export function writeScopesToMake(manifest: Manifest, way: Manifest['auth']): string[] {
  if (way.scopes.length > 0 || way.writeScopes.length > 0) return way.writeScopes;
  const reads = new Set(scopesToMake(manifest, way));
  return [...new Set((manifest.authOptions ?? []).flatMap((o) => o.auth.writeScopes))].filter((s) => !reads.has(s));
}

/**
 * Each way's connect guide with the scopes it spells out put back as {silo.scopes} (guideScopes.util), so what it tells
 * a person to allow follows the scopes as they are now, for every connector. also: scopes a guide may still name that
 * the manifest no longer asks for (those a correction replaced).
 */
export function withGuideScopes(m: Manifest, also: readonly string[] = []): Manifest {
  // D440: a guide naming write scopes too has them put back as the placeholder, which a connection allowed to write fills with them.
  const fixed = (guide: ConnectGuide, auth: Manifest['auth']): ConnectGuide => ({
    ...guide, steps: stepsWithScopesPlaceholder(guide.steps, scopesToMake(m, auth), [...also, ...auth.writeScopes]),
  });
  return {
    ...m,
    ...(m.connectGuide === undefined ? {} : { connectGuide: fixed(m.connectGuide, m.auth) }),
    ...(m.authOptions === undefined ? {} : { authOptions: m.authOptions.map((o) => (o.connectGuide === undefined ? o : { ...o, connectGuide: fixed(o.connectGuide, o.auth) })) }),
  };
}

/** D430: the way of signing in a connection chose, where its manifest offers that way; otherwise undefined. */
export function chosenAuthOption(m: Manifest, authOption: string | null): AuthOption | undefined {
  return authOption === null ? undefined : m.authOptions?.find((o) => o.name === authOption);
}

/** D430: whether a connection must still choose how to sign in: its manifest offers ways and it has none of them. */
export function needsAuthOption(m: Manifest, authOption: string | null): boolean {
  return m.authOptions !== undefined && chosenAuthOption(m, authOption) === undefined;
}

/**
 * The tables a manifest streams by change data capture: each such object's SQL table, its
 * schema as the manifest names it (undefined where unqualified). A binary log carries every
 * table of the server, so a binlog capture reads these, and only these, by schema and name.
 */
export function cdcTables(manifest: Manifest): { object: string; schema: string | undefined; table: string }[] {
  const objects = new Map(manifest.objects.map((o) => [o.name, o]));
  const tables: { object: string; schema: string | undefined; table: string }[] = [];
  for (const stream of manifest.changeStream?.objects ?? []) {
    if (!stream.sources.some((s) => s.kind === 'cdc')) continue;
    const source = objects.get(stream.object)?.source;
    if (source?.kind === 'sql') tables.push({ object: stream.object, schema: source.schema, table: source.table });
  }
  return tables;
}
export type ManifestObject = Manifest['objects'][number];
export type ManifestField = ManifestObject['fields'][number];
export type ManifestAuth = Manifest['auth'];
export type AuthField = ManifestAuth['fields'][number];

/** Every expression in a manifest, with the block it is evaluated in and where it sits. */
export interface ManifestExpression {
  block: ExpressionBlock;
  language: 'cel' | 'jsonata';
  source: string;
  path: string;
}

/** The places an expression can sit; each has its own inputs (services/expression-evaluator). */
export const EXPRESSION_BLOCKS = [
  'records', 'field', 'paging.next', 'pushdown.filter', 'pushdown.sort', 'pushdown.limit', 'errors.when', 'errors.retryAfter',
  'auth.sign', 'auth.jwt', 'write.body', 'write.result', 'write.valueCheck', 'change.verify', 'change.decode', 'change.dedupKey', 'webhook.payload',
  // An MQTT message to its record (20.2): { topic: [levels], payload, receivedAt }.
  'source.decode',
  // An HL7 v2 message's view to its record or records (D308).
  'source.hl7',
  // D362: a chained request's change, a setup step's value and readiness, and a record's merge.
  'chain.patch', 'chain.value', 'chain.until', 'chain.merge',
  // D437: a bulk write's request body, what is read from a response (outcomes, a job's id), and whether a job is done.
  'bulk.body', 'bulk.result', 'bulk.wait',
  // D326: a file written in parts: its upload's id from the reply that began it, and the body that finishes it.
  'files.upload', 'files.finish',
] as const;
export type ExpressionBlock = (typeof EXPRESSION_BLOCKS)[number];

export function manifestExpressions(m: Manifest): ManifestExpression[] {
  const out: ManifestExpression[] = [];
  const cel = (block: ExpressionBlock, e: CelExpression | undefined, path: string) => {
    if (e) out.push({ block, language: 'cel', source: e.cel, path });
  };
  const jsonata = (block: ExpressionBlock, e: JsonataExpression | undefined, path: string) => {
    if (e) out.push({ block, language: 'jsonata', source: e.jsonata, path });
  };
  cel('auth.sign', m.auth.sign, 'auth.sign');
  cel('auth.jwt', m.auth.jwt?.claims, 'auth.jwt.claims');
  // D430: the other ways of signing in (the first is auth itself).
  (m.authOptions ?? []).forEach((o, i) => {
    if (i === 0) return;
    cel('auth.sign', o.auth.sign, `authOptions.${i}.auth.sign`);
    cel('auth.jwt', o.auth.jwt?.claims, `authOptions.${i}.auth.jwt.claims`);
  });
  m.errors.classify.forEach((rule, i) => {
    cel('errors.when', rule.when, `errors.classify.${i}.when`);
    cel('errors.retryAfter', rule.retryAfter, `errors.classify.${i}.retryAfter`);
  });
  m.objects.forEach((o, i) => {
    const at = `objects.${i}`;
    o.fields.forEach((f, j) => jsonata('field', f.value, `${at}.fields.${j}.value`));
    if (o.source.kind === 'rest') {
      jsonata('records', o.source.records, `${at}.source.records`);
      cel('paging.next', o.source.paging?.next, `${at}.source.paging.next`);
      cel('chain.patch', o.source.patch, `${at}.source.patch`);
      o.source.setup.forEach((s, j) => {
        cel('chain.patch', s.patch, `${at}.source.setup.${j}.patch`);
        jsonata('chain.value', s.value, `${at}.source.setup.${j}.value`);
        cel('chain.until', s.until?.ready, `${at}.source.setup.${j}.until.ready`);
      });
      o.source.each.forEach((e, j) => {
        cel('chain.patch', e.patch, `${at}.source.each.${j}.patch`);
        cel('paging.next', e.paging?.next, `${at}.source.each.${j}.paging.next`);
        jsonata('chain.merge', e.merge, `${at}.source.each.${j}.merge`);
      });
    }
    if (o.source.kind === 'graphql' || o.source.kind === 'soap') cel('paging.next', o.source.paging?.next, `${at}.source.paging.next`);
    if (o.source.kind === 'mqtt') jsonata('source.decode', o.source.decode, `${at}.source.decode`);
    if (o.source.kind === 'hl7v2') jsonata('source.hl7', o.source.decode, `${at}.source.decode`);
    o.writes?.custom.forEach((c, j) => jsonata('write.body', c.body, `${at}.writes.custom.${j}.body`));
    // D326: a read link is signed as a request is, by the credential service alone; a file in parts, read and written.
    cel('auth.sign', o.files?.link?.sign, `${at}.files.link.sign`);
    jsonata('files.upload', o.files?.parts?.start?.upload, `${at}.files.parts.start.upload`);
    jsonata('files.finish', o.files?.parts?.finish.body, `${at}.files.parts.finish.body`);
    o.pushdown.filters.forEach((f, j) => cel('pushdown.filter', f.patch, `${at}.pushdown.filters.${j}.patch`));
    o.pushdown.sort.forEach((s, j) => cel('pushdown.sort', s.patch, `${at}.pushdown.sort.${j}.patch`));
    cel('pushdown.limit', o.pushdown.limit?.patch, `${at}.pushdown.limit.patch`);
    for (const op of ['create', 'update', 'updateFull', 'delete', 'upsert'] as const) {
      const w = o.writes?.[op];
      jsonata('write.body', w?.body, `${at}.writes.${op}.body`);
      jsonata('write.result', w?.result, `${at}.writes.${op}.result`);
    }
    cel('write.valueCheck', o.writes?.bounds.valueCheck, `${at}.writes.bounds.valueCheck`);
    const bulk = o.writes?.bulk;
    if (bulk?.batch !== undefined) {
      jsonata('bulk.body', bulk.batch.body, `${at}.writes.bulk.batch.body`);
      jsonata('bulk.result', bulk.batch.result, `${at}.writes.bulk.batch.result`);
    }
    if (bulk?.job !== undefined) {
      jsonata('bulk.body', bulk.job.create.body, `${at}.writes.bulk.job.create.body`);
      jsonata('bulk.result', bulk.job.create.id, `${at}.writes.bulk.job.create.id`);
      jsonata('bulk.body', bulk.job.close?.body, `${at}.writes.bulk.job.close.body`);
      cel('bulk.wait', bulk.job.wait.done, `${at}.writes.bulk.job.wait.done`);
      cel('bulk.wait', bulk.job.wait.failed, `${at}.writes.bulk.job.wait.failed`);
      bulk.job.results.forEach((r, j) => jsonata('bulk.result', r.records, `${at}.writes.bulk.job.results.${j}.records`));
    }
  });
  if (m.changeStream !== undefined) {
    cel('change.verify', m.changeStream.webhook?.verify, 'changeStream.webhook.verify');
    jsonata('change.decode', m.changeStream.webhook?.decode, 'changeStream.webhook.decode');
    m.changeStream.objects.forEach((s, i) => cel('change.dedupKey', s.dedupKey, `changeStream.objects.${i}.dedupKey`));
  }
  return out;
}
