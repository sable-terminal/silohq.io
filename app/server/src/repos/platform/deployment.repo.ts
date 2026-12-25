// Data access for platform.deployments, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  deploymentTable,
  type Deployment,
  type DeploymentChanges,
  type NewDeployment,
} from '../../models/platform/deployment.model.ts';

export const deploymentRepo = {
  /** The organisation's deployments, newest first. */
  async list(db: Queryable): Promise<Deployment[]> {
    const { rows } = await db.query(`select ${deploymentTable.select} from platform.deployments order by created_at desc`, []);
    return rows as Deployment[];
  },

  async lockById(db: Queryable, id: string): Promise<Deployment | undefined> {
    const { rows } = await db.query(`select ${deploymentTable.select} from platform.deployments where id = $1 for update`, [id]);
    return rows[0] as Deployment | undefined;
  },

  insert(db: Queryable, row: NewDeployment): Promise<Deployment> {
    return insertRow(db, deploymentTable, row);
  },

  findById(db: Queryable, id: Deployment['id']): Promise<Deployment | undefined> {
    return findRow(db, deploymentTable, { id });
  },

  update(db: Queryable, id: Deployment['id'], changes: DeploymentChanges): Promise<Deployment | undefined> {
    return updateRow(db, deploymentTable, { id }, changes);
  },
};
