// Vendor schema packs applied (C.H.A.O.S stage 7, ENG-643; v1.2 item 3). A pack says how a vendor's product joins its own
// tables, as the vendor's public documentation does (Silo staff wrote it, a second person reviewed it, Fleet signed it,
// the catalogue verified it). Where an organisation's connected systems hold both of a link's tables and fields, the link
// is a candidate on the map (origin vendor_pack), its meaning documented by the pack. Public knowledge is never customer
// data, and documentation is never proof: the values are tested before the link is used, as for any found link.

import { inTransaction } from '../../infra/postgres.infra.ts';
import { ontologyBranchRepo, relationshipEvidenceRepo, schemaPackRepo } from '../../repos/ontology/index.repo.ts';
import type { PackLink } from '../../contracts/fleet-control/schemaPacks.contract.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { queueRelationshipTests } from './relationshipMap.service.ts';
import { insertEvidence } from './relationshipAccess.service.ts';
import { createSourceSchemas, type SourceSchema } from './sourceSchema.service.ts';
import { readContent } from './store.service.ts';
import { enterWritten, resolveColumn, type Place } from './writtenJoins.service.ts';

/** A pack's links the organisation's systems hold both ends of (pure), each resolved once; never a guess between two. */
export function packLinksHeld(links: readonly PackLink[], schemas: readonly SourceSchema[], connectionId: string)
  : { holder: Place; target: Place; link: PackLink }[] {
  const out: { holder: Place; target: Place; link: PackLink }[] = [];
  for (const link of links) {
    const holder = resolveColumn(schemas, { table: link.from.object, column: link.from.field });
    const target = resolveColumn(schemas, { table: link.to.object, column: link.to.field });
    if (holder === undefined || target === undefined) continue;
    // Only what the connection being derived takes part in.
    if (holder.connectionId !== connectionId && target.connectionId !== connectionId) continue;
    out.push({ holder, target, link });
  }
  return out;
}

/** Each reviewed pack's links a newly derived connection takes part in, entered on the map. Best effort. */
export async function applySchemaPacks(deps: OntologyDeps, ctx: Context, connectionId: string): Promise<number> {
  const organisationId = ctx.request.organisationId!;
  const membershipId = ctx.request.membershipId ?? null;
  try {
    const entered = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const packs = await schemaPackRepo.listReviewed(db);
      if (packs.length === 0) return 0;
      const main = await ontologyBranchRepo.findMain(db);
      const content = main?.headVersionId === null || main?.headVersionId === undefined ? undefined : await readContent(db, organisationId, main.headVersionId);
      const ids = new Set([connectionId, ...(content?.objectTypes.filter((t) => t.status === 'active').flatMap((t) => t.contributingObjects.map((c) => c.connectionId)) ?? [])]);
      const schemas: SourceSchema[] = [];
      for (const id of ids) {
        try {
          schemas.push(await createSourceSchemas(db).of(id));
        } catch {
          continue;
        }
      }
      let count = 0;
      for (const pack of packs) {
        for (const held of packLinksHeld(pack.links as PackLink[], schemas, connectionId)) {
          const statement = `the ${pack.vendor} ${pack.product} schema pack documents ${held.holder.object}.${held.holder.field} as ${held.link.meaning} (${pack.source})`.slice(0, 1000);
          const p = await enterWritten(db, organisationId, held.holder, held.target, statement, membershipId, 'vendor_pack',
            `${held.link.meaning} (the ${pack.vendor} ${pack.product} schema pack)`.slice(0, 300));
          await insertEvidence(db, p.pattern, {
            id: uuidv7(), organisationId, patternId: p.pattern.id, kind: 'discovery', outcome: 'supports', method: 'vendor_pack', statement,
            scope: { pack: pack.id, revision: pack.revision, read_at: new Date().toISOString() } as never, membershipId,
          });
          count += 1;
        }
      }
      return count;
    });
    if (entered > 0) await queueRelationshipTests(deps, ctx, connectionId);
    return entered;
  } catch (error) {
    deps.logger.failure('the vendor schema packs could not be applied', error, { event: 'ontology.schema_packs_unapplied', resourceType: 'connection', resourceId: connectionId });
    return 0;
  }
}
