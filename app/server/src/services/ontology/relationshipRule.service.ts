// A relationship pattern's rule, read (C.H.A.O.S): how its key compares (as written, converted, or of several fields),
// the groups of its records keyed in another field, its hierarchy, and the dates it is held at. Pure; shared by the map
// (relationshipMap.service.ts) and by who may see it (relationshipAccess.service.ts).

import { keyConditions, type KeyConditions, type PatternView } from '../../contracts/ontology/relationshipMap.contract.ts';
import { asOfSchema, extraKeyFieldsSchema, keyTransformSchema, type AsOf } from '../../contracts/ontology/manifest.contract.ts';
import type { KeyTransform } from '../../utils/keyFormat.util.ts';

export type ExtraKeyFields = { foreignKeyField: string; referencedField: string }[];
export type HierarchyRule = NonNullable<PatternView['hierarchy']>;

/** A pattern's key fields beyond the first, from its rule (ENG-641); undefined where the key is one field. */
export function extraKeyFieldsOf(rule: unknown): ExtraKeyFields | undefined {
  const r = (rule ?? {}) as { compare?: string; extraKeyFields?: unknown };
  if (r.compare !== 'composite') return undefined;
  const parsed = extraKeyFieldsSchema.safeParse(r.extraKeyFields);
  return parsed.success ? parsed.data : undefined;
}

/** A pattern's groups keyed in another field, from its rule (ENG-641); undefined where it has none. */
export function conditionsOf(rule: unknown): KeyConditions | undefined {
  const parsed = keyConditions.safeParse(((rule ?? {}) as { conditions?: unknown }).conditions);
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

/** A pattern's hierarchy, from its rule (ENG-641); undefined where it is not one. */
export function hierarchyRuleOf(rule: unknown): HierarchyRule | undefined {
  const h = ((rule ?? {}) as { hierarchy?: HierarchyRule }).hierarchy;
  return h === undefined || h === null || typeof h !== 'object' ? undefined : h;
}

/** Stage 6: a key held once per period on the target, from the pattern's rule; undefined where it is held once. */
export function asOfOf(rule: unknown): AsOf | undefined {
  const parsed = asOfSchema.safeParse(((rule ?? {}) as { asOf?: unknown }).asOf);
  return parsed.success ? parsed.data : undefined;
}

/** A pattern's key transform, from its rule (CH-78); undefined where the key is compared as written. */
export function transformOf(rule: unknown): KeyTransform | undefined {
  const r = (rule ?? {}) as { compare?: string; transform?: unknown };
  if (r.compare !== 'transform') return undefined;
  const parsed = keyTransformSchema.safeParse(r.transform);
  return parsed.success ? parsed.data : undefined;
}
