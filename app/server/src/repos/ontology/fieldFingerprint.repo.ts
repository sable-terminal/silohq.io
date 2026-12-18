// Data access for ontology.field_fingerprints, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fieldFingerprintTable,
  type FieldFingerprint,
  type FieldFingerprintPrimaryKey,
  type NewFieldFingerprint,
} from '../../models/ontology/fieldFingerprint.model.ts';

export const fieldFingerprintRepo = {
  insert(db: Queryable, row: NewFieldFingerprint): Promise<FieldFingerprint> {
    return insertRow(db, fieldFingerprintTable, row);
  },

  findByKey(db: Queryable, key: FieldFingerprintPrimaryKey): Promise<FieldFingerprint | undefined> {
    return findRow(db, fieldFingerprintTable, key);
  },

  remove(db: Queryable, key: FieldFingerprintPrimaryKey): Promise<boolean> {
    return deleteRow(db, fieldFingerprintTable, key);
  },

  /** One field's fingerprints, in one statement (signed 64-bit integers, written as text). */
  async insertMany(db: Queryable, row: Omit<NewFieldFingerprint, 'fingerprint'>, fingerprints: readonly string[]): Promise<void> {
    if (fingerprints.length === 0) return;
    await db.query(
      `insert into ontology.field_fingerprints (organisation_id, connection_id, source_object, field, is_key, fingerprint)
       select $1, $2, $3, $4, $5, f from unnest($6::bigint[]) as f on conflict do nothing`,
      [row.organisationId, row.connectionId, row.sourceObject, row.field, row.isKey, fingerprints]);
  },

  /**
   * C.H.A.O.S stage 7: how many of each field's fingerprints are a key's, for every field and key where either is this
   * connection's, under one key version; never a field against a key of its own object. Counts only.
   */
  async containment(db: Queryable, connectionId: string, hmacKeyVersionId: string): Promise<{
    holderConnectionId: string; holderObject: string; holderField: string; targetConnectionId: string; targetObject: string; targetField: string; contained: number;
  }[]> {
    const { rows } = await db.query(
      `select h.connection_id as "holderConnectionId", h.source_object as "holderObject", h.field as "holderField",
              k.connection_id as "targetConnectionId", k.source_object as "targetObject", k.field as "targetField", count(*)::int as contained
         from ontology.field_fingerprints h
         join ontology.field_fingerprint_sets hs on hs.connection_id = h.connection_id and hs.source_object = h.source_object and hs.field = h.field
         join ontology.field_fingerprints k on k.fingerprint = h.fingerprint and k.is_key
         join ontology.field_fingerprint_sets ks on ks.connection_id = k.connection_id and ks.source_object = k.source_object and ks.field = k.field
        where (h.connection_id = $1 or k.connection_id = $1) and hs.hmac_key_version_id = $2 and ks.hmac_key_version_id = $2
          and not (h.connection_id = k.connection_id and h.source_object = k.source_object)
        group by 1, 2, 3, 4, 5, 6`, [connectionId, hmacKeyVersionId]);
    return rows as { holderConnectionId: string; holderObject: string; holderField: string; targetConnectionId: string; targetObject: string; targetField: string; contained: number }[];
  },

  /**
   * C.H.A.O.S stage 9 (ENG-645): a digest of each indexed field's fingerprints under its key version. Two fields with the
   * same digest hold the same distinct values: one is a copy of the other, or both of a third.
   */
  async digests(db: Queryable, fields: readonly { connectionId: string; object: string; field: string }[])
    : Promise<{ connectionId: string; object: string; field: string; digest: string }[]> {
    if (fields.length === 0) return [];
    const { rows } = await db.query(
      `select s.connection_id as "connectionId", s.source_object as "object", s.field,
              encode(sha256(convert_to(s.hmac_key_version_id::text || ':' || string_agg(f.fingerprint::text, ',' order by f.fingerprint), 'UTF8')), 'hex') as digest
         from ontology.field_fingerprint_sets s
         join ontology.field_fingerprints f
           on f.organisation_id = s.organisation_id and f.connection_id = s.connection_id and f.source_object = s.source_object and f.field = s.field
        where (s.connection_id, s.source_object, s.field) in (select * from unnest($1::uuid[], $2::text[], $3::text[]))
        group by s.connection_id, s.source_object, s.field, s.hmac_key_version_id`,
      [fields.map((f) => f.connectionId), fields.map((f) => f.object), fields.map((f) => f.field)]);
    return rows as { connectionId: string; object: string; field: string; digest: string }[];
  },

  /** The fingerprints of one field that are another's key, as hex: what a finding from the index fingerprints as evidence. */
  async matching(db: Queryable, holder: { connectionId: string; object: string; field: string }, target: { connectionId: string; object: string; field: string })
    : Promise<{ fingerprint: string; held: boolean }[]> {
    const { rows } = await db.query(
      `select lpad(to_hex(h.fingerprint), 16, '0') as fingerprint, (k.fingerprint is not null) as held
         from ontology.field_fingerprints h
         left join ontology.field_fingerprints k on k.fingerprint = h.fingerprint and k.connection_id = $4 and k.source_object = $5 and k.field = $6
        where h.connection_id = $1 and h.source_object = $2 and h.field = $3`,
      [holder.connectionId, holder.object, holder.field, target.connectionId, target.object, target.field]);
    return rows as { fingerprint: string; held: boolean }[];
  },
};
