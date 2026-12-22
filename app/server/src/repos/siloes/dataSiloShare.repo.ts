// Data access for siloes.data_silo_shares, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloShareTable,
  type DataSiloShare,
  type DataSiloShareChanges,
  type NewDataSiloShare,
} from '../../models/siloes/dataSiloShare.model.ts';

export const dataSiloShareRepo = {
  insert(db: Queryable, row: NewDataSiloShare): Promise<DataSiloShare> {
    return insertRow(db, dataSiloShareTable, row);
  },

  findById(db: Queryable, id: DataSiloShare['id']): Promise<DataSiloShare | undefined> {
    return findRow(db, dataSiloShareTable, { id });
  },

  update(
    db: Queryable,
    id: DataSiloShare['id'],
    changes: DataSiloShareChanges,
  ): Promise<DataSiloShare | undefined> {
    return updateRow(db, dataSiloShareTable, { id }, changes);
  },
  /** The organisation's shares, newest first; ended ones after the rest. */
  async list(db: Queryable, limit: number): Promise<DataSiloShare[]> {
    const { rows } = await db.query(
      `select ${dataSiloShareTable.select} from siloes.data_silo_shares order by (status = 'ended'), offered_at desc, id desc limit $1`,
      [Math.max(1, Math.min(limit, 200))]);
    return rows as DataSiloShare[];
  },

  /** The shares of one of the organisation's databases still offered or active. */
  async liveFor(db: Queryable, databaseId: string): Promise<DataSiloShare[]> {
    const { rows } = await db.query(
      `select ${dataSiloShareTable.select} from siloes.data_silo_shares where database_id = $1 and status <> 'ended'`, [databaseId]);
    return rows as DataSiloShare[];
  },

  /** An offer not yet accepted, ended by the sharer (withdrawn, or its database dropped): its code gone. */
  async withdrawOffer(db: Queryable, id: string, endedBy: string, reason: 'withdrawn' | 'database_dropped'): Promise<DataSiloShare | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_shares set status = 'ended', code_sha256 = null, ended_reason = $3, ended_by = $2, ended_at = now()
       where id = $1 and status = 'offered' returning ${dataSiloShareTable.select}`, [id, endedBy, reason]);
    return rows[0] as DataSiloShare | undefined;
  },

  /** An open offer, by its code, for the organisation that would accept it (security definer: it is another organisation's). */
  async offerByCode(db: Queryable, codeSha256: string, receivingOrganisationId: string, now: string): Promise<ShareOffer | undefined> {
    const { rows } = await db.query(
      `select organisation_id as "organisationId", id, organisation_name as "organisationName", name, description, objects,
              source_engine_name as "sourceEngineName", offer_expires_at as "offerExpiresAt"
       from siloes.data_silo_share_offer($1, $2, $3)`, [codeSha256, receivingOrganisationId, now]);
    const row = rows[0] as (Omit<ShareOffer, 'offerExpiresAt'> & { offerExpiresAt: Date | string }) | undefined;
    return row === undefined ? undefined : { ...row, offerExpiresAt: new Date(row.offerExpiresAt).toISOString() };
  },

  /** Accepted, once (security definer); false where the offer was used, withdrawn or past its expiry meanwhile. */
  async accept(db: Queryable, input: { id: string; codeSha256: string; receivingOrganisationId: string; receivingDatabaseId: string; receivingEngineName: string; now: string }): Promise<boolean> {
    const { rows } = await db.query('select siloes.accept_data_silo_share($1, $2, $3, $4, $5, $6) as accepted',
      [input.id, input.codeSha256, input.receivingOrganisationId, input.receivingDatabaseId, input.receivingEngineName, input.now]);
    return (rows[0] as { accepted: boolean }).accepted;
  },

  /**
   * An active share ended from one side (security definer): the receiver's database for it marked dropped. The other
   * organisation's id, to audit it there; undefined where nothing active was ended.
   */
  async end(db: Queryable, input: { id: string; organisationId: string; side: 'sharer' | 'receiver'; reason: 'withdrawn' | 'ended_by_receiver' | 'database_dropped'; endedBy: string | null; now: string })
    : Promise<string | undefined> {
    const { rows } = await db.query('select siloes.end_data_silo_share($1, $2, $3, $4, $5, $6) as other',
      [input.id, input.organisationId, input.side, input.reason, input.endedBy, input.now]);
    return (rows[0] as { other: string | null }).other ?? undefined;
  },
};

/** An offer as the organisation that would accept it reads it. */
export interface ShareOffer {
  organisationId: string;
  id: string;
  organisationName: string;
  name: string;
  description: string | null;
  objects: { table: string; columns: string[] | null }[];
  sourceEngineName: string;
  offerExpiresAt: string;
}
