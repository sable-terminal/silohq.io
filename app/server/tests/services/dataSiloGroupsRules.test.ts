// Where an organisation's Data Silo runs, on its own (ENG-692; Tommy, 22 December 2026, D-20): its plan from its
// entitlement, its plan's shared group in a shared cell, its own elsewhere or where staff gave it one.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { groupFor, isOwnGroup, planGroupOf, planOf } from '../../src/services/warehouse-schema/dataSiloStore.service.ts';

describe('the workload group an organisation runs in (ENG-692, D-20)', () => {
  test('its plan, from the source of the entitlement in force; none reads as a pilot', () => {
    assert.deepEqual(['pilot', 'subscription', 'contract', 'sovereign_terms', undefined].map(planOf), ['pilot', 'business', 'enterprise', 'enterprise', 'pilot']);
    assert.deepEqual((['pilot', 'business', 'enterprise'] as const).map(planGroupOf), ['ds_plan_pilot', 'ds_plan_business', 'ds_plan_enterprise']);
  });

  test('a shared cell: its plan\'s group, unless staff gave it its own; any other cell: its own', () => {
    const org = { database: 'ds_0123456789abcdef0123', ownGroup: false, plan: 'business' as const };
    assert.equal(groupFor({ shared: true }, org), 'ds_plan_business');
    assert.equal(groupFor({ shared: true }, { ...org, ownGroup: true }), org.database);
    assert.equal(groupFor({ shared: false }, org), org.database, 'a dedicated cell, VPC-linked or not, or on site');
    assert.deepEqual([isOwnGroup(org.database), isOwnGroup('ds_plan_pilot')], [true, false]);
  });
});
