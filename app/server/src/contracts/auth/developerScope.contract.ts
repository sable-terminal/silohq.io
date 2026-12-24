// Developer Mode's scopes (ENG-722, docs/siloDeveloperMode.doc.md 2.3): an area of Silo, to read or to write. Each public
// route belongs to one (gateway/developerScopes.contract.ts); credentials, applications, grants and the organisation's
// policy (developerPolicy.contract.ts) name them.

import { z } from 'zod';

/** The areas of Silo a credential's scopes name: each public route belongs to one (gateway/developerScopes.contract.ts). */
export const DEVELOPER_AREAS = [
  'model', 'query', 'actions', 'connections', 'data_silo', 'siloes', 'files', 'apps', 'workspace', 'simulations', 'fde',
  'admin', 'billing',
] as const;
export type DeveloperArea = typeof DEVELOPER_AREAS[number];

/** Every scope: an area, to read or to write. Writing does not include reading; a credential is given both to do both. */
export const DEVELOPER_SCOPES = DEVELOPER_AREAS.flatMap((area) => [`${area}:read`, `${area}:write`] as const) as
  readonly `${DeveloperArea}:${'read' | 'write'}`[];
export type DeveloperScope = typeof DEVELOPER_SCOPES[number];
export const developerScope = z.enum(DEVELOPER_SCOPES as unknown as [DeveloperScope, ...DeveloperScope[]]);
export const developerScopes = z.array(developerScope).min(1).max(DEVELOPER_SCOPES.length)
  .refine((s) => new Set(s).size === s.length, 'each scope once');
