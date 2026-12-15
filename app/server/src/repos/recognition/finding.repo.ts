// Data access for recognition.findings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  findingTable,
  type Finding,
  type FindingChanges,
  type NewFinding,
} from '../../models/recognition/finding.model.ts';

export const findingRepo = {
  insert(db: Queryable, row: NewFinding): Promise<Finding> {
    return insertRow(db, findingTable, row);
  },

  findById(db: Queryable, id: Finding['id']): Promise<Finding | undefined> {
    return findRow(db, findingTable, { id });
  },

  update(db: Queryable, id: Finding['id'], changes: FindingChanges): Promise<Finding | undefined> {
    return updateRow(db, findingTable, { id }, changes);
  },

  /** Marks a detector's current findings on a type superseded: a later run states the facts afresh. */
  async supersedeCurrent(db: Queryable, detectorId: string, objectTypeId: string, at: string): Promise<number> {
    const { rowCount } = await db.query(
      `update recognition.findings set superseded_at = $3, version = version + 1
        where detector_id = $1 and object_type_id = $2 and superseded_at is null`, [detectorId, objectTypeId, at]);
    return rowCount ?? 0;
  },

  async list(db: Queryable, filter: {
    objectTypeId?: string; objectTypeIds?: readonly string[]; detectorId?: string; includeSuperseded: boolean; ids?: readonly string[];
    /** Raised after this moment (Home's "new findings", spec 33.7). */
    raisedSince?: string; limit: number;
    /** Their own model: findings on these types first, in this order (the types the reader uses most), newest first within each. */
    firstTypeIds?: readonly string[];
  }): Promise<Finding[]> {
    const params: unknown[] = [];
    const terms: string[] = [];
    const add = (sql: (n: number) => string, value: unknown): void => { params.push(value); terms.push(sql(params.length)); };
    if (filter.objectTypeId !== undefined) add((n) => `object_type_id = $${n}`, filter.objectTypeId);
    if (filter.detectorId !== undefined) add((n) => `detector_id = $${n}`, filter.detectorId);
    if (filter.ids !== undefined) add((n) => `id = any($${n}::uuid[])`, filter.ids);
    if (filter.objectTypeIds !== undefined) add((n) => `object_type_id = any($${n}::uuid[])`, filter.objectTypeIds);
    if (filter.raisedSince !== undefined) add((n) => `raised_at > $${n}`, filter.raisedSince);
    if (!filter.includeSuperseded) terms.push('superseded_at is null');
    let first = '';
    if (filter.firstTypeIds !== undefined && filter.firstTypeIds.length > 0) {
      params.push(filter.firstTypeIds);
      first = `coalesce(array_position($${params.length}::uuid[], object_type_id), 2147483647), `;
    }
    params.push(filter.limit);
    const { rows } = await db.query(
      `select ${findingTable.select} from recognition.findings ${terms.length > 0 ? `where ${terms.join(' and ')}` : ''}
       order by ${first}raised_at desc, id limit $${params.length}`, params);
    return rows as Finding[];
  },

  /** The property names each detector's current findings examine, per type (38.6, 38.11). */
  async currentPropertiesBy(db: Queryable, objectTypeIds: readonly string[]): Promise<{ objectTypeId: string; detectorId: string; properties: string[] }[]> {
    if (objectTypeIds.length === 0) return [];
    const { rows } = await db.query(
      `select f.object_type_id as "objectTypeId", f.detector_id as "detectorId", array_agg(distinct p order by p) as properties
         from recognition.findings f, unnest(f.properties) as p
        where f.superseded_at is null and f.object_type_id = any($1::uuid[])
        group by 1, 2`, [objectTypeIds]);
    return rows as { objectTypeId: string; detectorId: string; properties: string[] }[];
  },

  /** Optimistic: undefined when the finding moved since it was read. */
  async dispositionAtVersion(db: Queryable, id: string, version: number, change: {
    disposition: NonNullable<Finding['orgDisposition']>; by: string; at: string;
    /** ENG-609: what was at stake when decided, and when one put off comes back. */
    score: number; deferUntil?: string | undefined; orWorse?: boolean | undefined;
  }): Promise<Finding | undefined> {
    const deferred = change.disposition === 'deferred';
    const { rows } = await db.query(
      `update recognition.findings set org_disposition = $3, org_disposition_by = $4, org_disposition_at = $5, org_disposition_score = $6,
              org_defer_until = $7, org_defer_or_worse = $8, org_disposition_carried_from = null, version = version + 1
        where id = $1 and version = $2 returning ${findingTable.select}`,
      [id, version, change.disposition, change.by, change.at, change.score, deferred ? change.deferUntil ?? null : null, deferred ? change.orWorse === true : null]);
    return rows[0] as Finding | undefined;
  },

  /**
   * ENG-609: the latest finding of a detector on a type about the same thing, raised before a moment (the run raising it
   * again): the one whose decisions the new finding may carry.
   */
  async latestWithSubject(db: Queryable, detectorId: string, objectTypeId: string, subject: string, before: string): Promise<Finding | undefined> {
    const { rows } = await db.query(
      `select ${findingTable.select} from recognition.findings
        where detector_id = $1 and object_type_id = $2 and subject = $3 and raised_at < $4
        order by raised_at desc limit 1`, [detectorId, objectTypeId, subject, before]);
    return rows[0] as Finding | undefined;
  },

  /**
   * Organisation dispositions on a detector's findings for a type (and a property, when the
   * threshold is per property) recorded after a moment: the evidence for tuning (spec 38.5).
   */
  /**
   * Name screening's decided findings on a type (D307): each one's grades and whether the
   * organisation confirmed or dismissed it, newest first, for the model to learn from. Grades
   * only: the computation holds no value.
   */
  async screeningDecisions(db: Queryable, detectorId: string, objectTypeId: string, limit: number)
    : Promise<{ levels: Record<string, string>; confirmed: boolean }[]> {
    const { rows } = await db.query(
      `select computation -> 'screening' -> 'levels' as levels, org_disposition = 'confirmed' as confirmed
         from recognition.findings
        where detector_id = $1 and object_type_id = $2 and org_disposition in ('confirmed', 'dismissed')
          and org_disposition_carried_from is null
          and computation -> 'screening' -> 'levels' is not null
        order by org_disposition_at desc limit $3`, [detectorId, objectTypeId, limit]);
    return rows as { levels: Record<string, string>; confirmed: boolean }[];
  },

  /** Name screening's dismissed pairs on a type (D307): the subject, the list entry and the grades it was dismissed at. Identifiers and grades. */
  async screeningDismissed(db: Queryable, detectorId: string, objectTypeId: string): Promise<{ subject: string; listObjectId: string; levels: string }[]> {
    const { rows } = await db.query(
      `select o.object_key as subject, f.computation -> 'screening' ->> 'listObjectId' as "listObjectId",
              (f.computation -> 'screening' -> 'levels')::text as levels
         from recognition.findings f
         join recognition.finding_objects o on o.organisation_id = f.organisation_id and o.finding_id = f.id
        where f.detector_id = $1 and f.object_type_id = $2 and f.org_disposition = 'dismissed' and f.computation -> 'screening' is not null`,
      [detectorId, objectTypeId]);
    return rows as { subject: string; listObjectId: string; levels: string }[];
  },

  /** Each decision once: a decision carried to a later run's finding (ENG-609) is not counted again. */
  async dispositionsSince(db: Queryable, detectorId: string, objectTypeId: string, property: string | null, since: string)
    : Promise<{ confirmed: number; dismissed: number; deferred: number }> {
    const { rows } = await db.query(
      `select count(*) filter (where org_disposition = 'confirmed')::int as confirmed,
              count(*) filter (where org_disposition = 'dismissed')::int as dismissed,
              count(*) filter (where org_disposition = 'deferred')::int as deferred
         from recognition.findings
        where detector_id = $1 and object_type_id = $2 and org_disposition_at > $4 and org_disposition_carried_from is null
          and ($3::text is null or $3 = any(properties))`, [detectorId, objectTypeId, property, since]);
    return rows[0] as { confirmed: number; dismissed: number; deferred: number };
  },
};
