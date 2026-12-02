// Data access for connect.shared_connectors, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app (the organisation that shared, by row-level security); written by the catalogue alone, acting as
// silo_migrate (D406): which organisation shared a catalogue connector, from which of its own.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import { sharedConnectorTable, type SharedConnector } from '../../models/connect/sharedConnector.model.ts';

export const sharedConnectorRepo = {
  findByConnectorId(
    db: Queryable,
    connectorId: SharedConnector['connectorId'],
  ): Promise<SharedConnector | undefined> {
    return findRow(db, sharedConnectorTable, { connectorId });
  },

  /** The live share of a system, by its key (provider and address), if any (as silo_migrate). */
  async liveForSystem(db: Queryable, systemKey: string): Promise<SharedConnector | undefined> {
    const { rows } = await db.query(
      `select ${sharedConnectorTable.select} from connect.shared_connectors where system_key = $1 and withdrawn_at is null`, [systemKey]);
    return rows[0] as SharedConnector | undefined;
  },

  /** The live share made from one of an organisation's connectors, if any. */
  async liveFromSource(db: Queryable, sourceConnectorId: string): Promise<SharedConnector | undefined> {
    const { rows } = await db.query(
      `select ${sharedConnectorTable.select} from connect.shared_connectors where source_connector_id = $1 and withdrawn_at is null`, [sourceConnectorId]);
    return rows[0] as SharedConnector | undefined;
  },

  /** Whether the organisation withdrew a share made from this connector (it is not offered again on its own). */
  async withdrawnFromSource(db: Queryable, sourceConnectorId: string): Promise<boolean> {
    const { rows } = await db.query(
      `select 1 from connect.shared_connectors where source_connector_id = $1 and withdrawn_at is not null limit 1`, [sourceConnectorId]);
    return rows.length > 0;
  },

  /** Records a share (as silo_migrate). */
  insert(db: Queryable, row: Pick<SharedConnector, 'connectorId' | 'systemKey' | 'sourceOrganisationId' | 'sourceConnectorId' | 'sourceManifestId'>)
    : Promise<SharedConnector> {
    return insertRow(db, sharedConnectorTable, row);
  },

  /** A newer proven version from the same source (as silo_migrate). */
  setSourceManifest(db: Queryable, connectorId: string, sourceManifestId: string): Promise<SharedConnector | undefined> {
    return updateRow(db, sharedConnectorTable, { connectorId }, { sourceManifestId });
  },

  /** Withdrawn: no longer offered to anyone (as silo_migrate). */
  withdraw(db: Queryable, connectorId: string, at: string): Promise<SharedConnector | undefined> {
    return updateRow(db, sharedConnectorTable, { connectorId }, { withdrawnAt: at });
  },
};
