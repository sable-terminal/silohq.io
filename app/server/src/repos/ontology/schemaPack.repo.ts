// Data access for ontology.schema_packs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by no service.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, type Queryable } from '../base.repo.ts';
import { schemaPackTable, type SchemaPack } from '../../models/ontology/schemaPack.model.ts';

export const schemaPackRepo = {
  findById(db: Queryable, id: SchemaPack['id']): Promise<SchemaPack | undefined> {
    return findRow(db, schemaPackTable, { id });
  },

  /** The reviewed packs: all a tenant may read (row-level security shows nothing else). */
  async listReviewed(db: Queryable): Promise<SchemaPack[]> {
    const { rows } = await db.query(`select ${schemaPackTable.select} from ontology.schema_packs where status = 'reviewed' order by lower(vendor), lower(product), id`);
    return rows as SchemaPack[];
  },

  /** A pack Fleet distributed, as it was reviewed or withdrawn there (migration role; stage 7). */
  async install(db: Queryable, p: {
    id: string; vendor: string; product: string; source: string; links: unknown; revision: number; authoredBy: string; reviewedBy: string | null; reviewedAt: string | null;
    status: 'reviewed' | 'withdrawn';
  }): Promise<void> {
    await db.query(
      `insert into ontology.schema_packs (id, vendor, product, source, links, revision, authored_by, reviewed_by, reviewed_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [p.id, p.vendor, p.product, p.source, JSON.stringify(p.links), p.revision, p.authoredBy, p.reviewedBy, p.reviewedAt, p.status]);
  },

  /** A reviewed pack Fleet withdrew: it proposes nothing from now on (migration role). */
  async withdraw(db: Queryable, id: string): Promise<boolean> {
    const result = await db.query(`update ontology.schema_packs set status = 'withdrawn' where id = $1 and status <> 'withdrawn'`, [id]);
    return (result.rowCount ?? 0) > 0;
  },
};
