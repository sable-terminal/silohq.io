// Which scope each public route belongs to (Developer Mode, ENG-722, docs/siloDeveloperMode.doc.md 2.3).
//
// A route's area is the area of the service it forwards to; it is read or write by whether it writes in the
// organisation (PublicRoute.writes: not a GET, and not a POST that only reads). A developer credential's session reaches
// a route only when the credential holds that route's scope, and then only as the person may: scopes narrow, never
// widen. tests/architecture/developerScopes.test.ts fails on a service with no area, so a new service is placed
// deliberately.

import type { DeveloperArea, DeveloperScope } from '../auth/developerCredential.contract.ts';
import type { PublicRoute } from './publicRoute.contract.ts';

/** Each service a public route forwards to, and the area of Silo it is. */
export const SERVICE_AREA: Readonly<Record<string, DeveloperArea>> = {
  // The organisational model and C.H.A.O.S.: types, links, matching, recognition, lineage.
  ontology: 'model', resolution: 'model', recognition: 'model', 'schema-inference': 'model', 'index-builder': 'model', lineage: 'model',
  conformance: 'model',
  // Querying, investigation and reasoning.
  compile: 'query', ask: 'query', search: 'query', render: 'query',
  // Governed actions.
  actions: 'actions', approvals: 'actions', revert: 'actions', executor: 'actions',
  // Connections and the systems behind them.
  'connect-registry': 'connections', 'connector-builder': 'connections', 'connector-maintenance': 'connections', catalogue: 'connections',
  discovery: 'connections', oauth: 'connections', 'change-stream': 'connections',
  // The Data Silo.
  'warehouse-access': 'data_silo', 'warehouse-provisioner': 'data_silo', 'warehouse-reconcile': 'data_silo', 'warehouse-schema': 'data_silo',
  'warehouse-sync': 'data_silo',
  // Siloes: capture and import.
  'siloes-capture': 'siloes', 'siloes-import': 'siloes',
  files: 'files',
  // Applications, workflows and Crons.
  studio: 'apps', 'visual-builder': 'apps', 'canvas-layout': 'apps', scheduler: 'apps',
  // The workspace: skills, work, notebooks, pipelines, reports, a person's own model, background jobs, notifications.
  workspace: 'workspace', notify: 'workspace',
  simulation: 'simulations',
  'fde-orchestrator': 'fde',
  // The organisation: people, roles, scopes, sign-in, governance, audit, export, Silo staff access.
  auth: 'admin', policy: 'admin', audit: 'admin', 'org-export': 'admin', 'tenant-migrations': 'admin', 'admin-portal': 'admin',
  billing: 'billing', metering: 'billing',
};

/** A route the gateway answers itself reads the person's own session: the workspace's. */
const ANSWERED: DeveloperArea = 'workspace';

/** Routes any developer token may call, whatever its scopes: a token asking who it is (ENG-729). */
export const EVERY_TOKEN_ROUTES: ReadonlySet<string> = new Set(['readDeveloperIdentity']);

/** The scope a route belongs to, or undefined for a service with no area (which the architecture test refuses). */
export function routeScope(route: Pick<PublicRoute, 'forwards' | 'writes'>): DeveloperScope | undefined {
  const area = route.forwards === undefined ? ANSWERED : SERVICE_AREA[route.forwards.service];
  if (area === undefined) return undefined;
  return `${area}:${route.writes ? 'write' : 'read'}`;
}

/** Each area as people read it: the same words as Developer › Credentials and tools (app/web views/developer/developer.view.tsx). */
export const DEVELOPER_AREA_LABELS: Readonly<Record<DeveloperArea, { label: string; what: string }>> = {
  model: { label: 'Organisational model', what: 'object types, links, matching and lineage' },
  query: { label: 'Query and Ask', what: 'questions, plans and their answers' },
  actions: { label: 'Actions', what: 'proposing, approving and undoing changes' },
  connections: { label: 'Connections', what: 'connected systems, connectors and discovery' },
  data_silo: { label: 'Data Silo', what: 'databases, SQL, loads and exports' },
  siloes: { label: 'Siloes', what: 'captured and imported data' },
  files: { label: 'Files', what: 'files and their exports' },
  apps: { label: 'Apps and workflows', what: 'apps, workflows, canvases and Crons' },
  workspace: { label: 'Workspace', what: 'skills, work, notebooks, pipelines, reports, background jobs and notifications' },
  simulations: { label: 'Simulations', what: 'scenarios and their runs' },
  fde: { label: 'AI FDE', what: 'engagements and their work' },
  admin: { label: 'Organisation', what: 'people, roles, scopes, governance and audit' },
  billing: { label: 'Billing and usage', what: 'plan, tokens and usage' },
};
