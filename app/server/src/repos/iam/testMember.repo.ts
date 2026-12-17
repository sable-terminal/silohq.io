// Data access for iam.test_members, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// ENG-628: a browser run's test identities. Granted and ended through definer functions (the migration says why).

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  testMemberTable,
  type NewTestMember,
  type TestMember,
  type TestMemberChanges,
} from '../../models/iam/testMember.model.ts';

export const testMemberRepo = {
  insert(db: Queryable, row: NewTestMember): Promise<TestMember> {
    return insertRow(db, testMemberTable, row);
  },

  findById(db: Queryable, id: TestMember['id']): Promise<TestMember | undefined> {
    return findRow(db, testMemberTable, { id });
  },

  findByMembershipId(
    db: Queryable,
    key: Pick<TestMember, 'organisationId' | 'membershipId'>,
  ): Promise<TestMember | undefined> {
    return findRow(db, testMemberTable, key);
  },

  findByRunIdAndLabel(
    db: Queryable,
    key: Pick<TestMember, 'organisationId' | 'runId' | 'label'>,
  ): Promise<TestMember | undefined> {
    return findRow(db, testMemberTable, key);
  },

  update(db: Queryable, id: TestMember['id'], changes: TestMemberChanges): Promise<TestMember | undefined> {
    return updateRow(db, testMemberTable, { id }, changes);
  },

  /** Its roles, once, for the run alone (iam.grant_test_member_roles): one that authorises is refused at commit. */
  async grantRoles(db: Queryable, organisationId: string, membershipId: string, roleIds: readonly string[]): Promise<void> {
    await db.query('select iam.grant_test_member_roles($1, $2, $3::uuid[])', [organisationId, membershipId, [...roleIds]]);
  },

  /** Ends it (iam.end_test_member): roles revoked, membership removed; false if it had ended already. */
  async end(db: Queryable, organisationId: string, membershipId: string): Promise<boolean> {
    const { rows } = await db.query('select iam.end_test_member($1, $2) as ended', [organisationId, membershipId]);
    return (rows[0] as { ended: boolean }).ended;
  },

  async listForRun(db: Queryable, runId: string): Promise<TestMember[]> {
    const { rows } = await db.query(`select ${testMemberTable.select} from iam.test_members where run_id = $1 order by label`, [runId]);
    return rows as TestMember[];
  },

  /** The organisation's test identities past their expiry and not yet ended (a run cut short), oldest first. */
  async expired(db: Queryable, limit: number): Promise<TestMember[]> {
    const { rows } = await db.query(
      `select ${testMemberTable.select} from iam.test_members where ended_at is null and expires_at <= now() order by expires_at limit $1`, [limit]);
    return rows as TestMember[];
  },

  /** The organisation's live roles, each with whether it authorises (so a test identity may never hold it), by name. */
  async rolesForTests(db: Queryable): Promise<{ id: string; name: string; authorises: boolean }[]> {
    const { rows } = await db.query(
      `select r.id, r.name, exists (select 1 from iam.role_permissions rp join iam.permissions p on p.id = rp.permission_id
                                     where rp.organisation_id = r.organisation_id and rp.role_id = r.id and p.category <> 'standard') as authorises
         from iam.roles r where r.retired_at is null order by r.name`);
    return rows as { id: string; name: string; authorises: boolean }[];
  },

  /** Of these roles, those that hold a permission that authorises or is Silo staff's, by name: never a test identity's. */
  async authorisingRoles(db: Queryable, roleIds: readonly string[]): Promise<string[]> {
    if (roleIds.length === 0) return [];
    const { rows } = await db.query(
      `select distinct r.name from iam.roles r
         join iam.role_permissions rp on rp.organisation_id = r.organisation_id and rp.role_id = r.id
         join iam.permissions p on p.id = rp.permission_id
        where r.id = any ($1::uuid[]) and p.category <> 'standard' order by r.name`, [[...roleIds]]);
    return rows.map((r) => (r as { name: string }).name);
  },

  /** Whether a membership is a browser run's test identity (iam.is_test_member, for any service). */
  async isTestMember(db: Queryable, organisationId: string, membershipId: string): Promise<boolean> {
    const { rows } = await db.query('select iam.is_test_member($1, $2) as yes', [organisationId, membershipId]);
    return (rows[0] as { yes: boolean }).yes;
  },

  /** The app version a live test identity may open, if this membership is one (Studio's check). */
  async subjectOf(db: Queryable, membershipId: string): Promise<{ appId: string; appVersion: number } | undefined> {
    const { rows } = await db.query(
      `select app_id as "appId", app_version as "appVersion" from iam.test_members
        where membership_id = $1 and ended_at is null and expires_at > now() and app_id is not null`, [membershipId]);
    return rows[0] as { appId: string; appVersion: number } | undefined;
  },
};
