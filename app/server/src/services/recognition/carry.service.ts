// Lenses fold into each person's own model (docs/siloPersonalModel.doc.md, stage 3, 4 Dec 2026). The first time a person
// reads their findings or their own model, each Lens of theirs not yet carried over is carried, once:
// - its decisions on findings become theirs (recognition.personal_dispositions), the latest decision on each finding
//   winning, so a Lens carried later never undoes something they decided since;
// - its saved sets become sets in their model (ontology.personal_sets), where the set is still theirs or shared with them;
// - its other lists (findings, objects gathered by hand) stay with the Lens, which Your model lists as kept.
// The Lens itself is kept (its shares, its history); carried_at records when it was carried.

import type { Queryable } from '../../infra/postgres.infra.ts';
import { objectSetRepo, personalSetRepo } from '../../repos/ontology/index.repo.ts';
import { lensDispositionRepo, lensRepo, personalDispositionRepo } from '../../repos/recognition/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';

export interface Carried { lenses: number; decisions: number; sets: number }

type WorkingSet = { kind: 'object_set'; objectSetId: string } | { kind: 'findings' | 'objects' };

export async function carryLenses(db: Queryable, organisationId: string, membershipId: string): Promise<Carried> {
  const lenses = await lensRepo.uncarried(db, membershipId);
  const carried: Carried = { lenses: 0, decisions: 0, sets: 0 };
  for (const lens of lenses) {
    for (const d of await lensDispositionRepo.listFor(db, lens.id)) {
      const kept = await personalDispositionRepo.record(db, {
        organisationId, membershipId, findingId: d.findingId, disposition: d.disposition, recordedAt: d.recordedAt,
      }, true);
      if (kept !== undefined) carried.decisions += 1;
    }
    for (const set of (lens.workingSets as WorkingSet[]).filter((s): s is Extract<WorkingSet, { kind: 'object_set' }> => s.kind === 'object_set')) {
      const found = await objectSetRepo.findById(db, set.objectSetId);
      // Only a set they may still use: theirs, or shared with them, and not removed.
      if (found === undefined || found.archivedAt !== null || (found.ownerMembershipId !== membershipId && found.visibility !== 'shared')) continue;
      if (await personalSetRepo.addOnce(db, { id: uuidv7(), organisationId, membershipId, objectSetId: found.id })) carried.sets += 1;
    }
    await lensRepo.update(db, lens.id, { carriedAt: new Date().toISOString() });
    carried.lenses += 1;
  }
  return carried;
}
