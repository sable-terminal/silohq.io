// Whether a write can be undone (D347): the statement worked out before it runs, by the rules
// revert follows. Pure: no cell.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import { undoNow, undoOf, type UndoInput, type UndoTarget } from '../../src/services/actions/undo.service.ts';

const W = { request: { method: 'POST', path: '/x' } };
const manifestOf = (kind: string, writes: Record<string, unknown>, name = 'orders'): Manifest => ({
  protocol: { kind }, transport: { viaAgent: true }, objects: [{ name, label: 'Orders', writes: { custom: [], ...writes } }],
} as never);
const input = (targets: UndoTarget[], manifest: Manifest, extra: Partial<UndoInput> = {}): UndoInput => ({
  revertBehaviour: 'three_way', compensatingAction: null, dryRun: false, targets, manifests: new Map([['c1', manifest]]),
  notRestored: [], physicalSetpoints: false, sideEffects: [], retentionUntil: null, ...extra,
});
const t = (operation: UndoTarget['operation'], extra: Partial<UndoTarget> = {}): UndoTarget => ({
  connectionId: 'c1', sourceObject: 'orders', operation, prior: operation === 'create' ? null : { status: 'open' }, ...extra,
});

describe('undo statement (D347)', () => {
  test('an update on an object that declares update can be undone, with nothing to confirm', () => {
    const u = undoOf(input([t('update_partial')], manifestOf('rest', { update: W })));
    assert.deepEqual(u, { status: 'possible', confirm: false, reasons: [], until: null });
  });

  test('not revertible: nothing can be undone, and a person confirms', () => {
    const u = undoOf(input([t('update_partial')], manifestOf('rest', { update: W }), { revertBehaviour: 'not_revertible' }));
    assert.equal(u.status, 'impossible');
    assert.equal(u.confirm, true);
    assert.deepEqual(u.reasons.map((r) => r.code), ['not_revertible']);
  });

  test('a create where the object declares no delete cannot be undone; with one it can', () => {
    const none = undoOf(input([t('create')], manifestOf('rest', { create: W })));
    assert.equal(none.status, 'impossible');
    assert.match(none.reasons[0]!.text, /1 record it creates in Orders cannot be removed: the connection declares no delete for Orders/);
    assert.equal(undoOf(input([t('create')], manifestOf('rest', { create: W, delete: W }))).status, 'possible');
  });

  test('a delete is recreated by a create under a new identifier (partly), by an upsert as it was, by neither not at all', () => {
    const byCreate = undoOf(input([t('delete')], manifestOf('sql', { create: W, delete: W })));
    assert.equal(byCreate.status, 'partial');
    assert.equal(byCreate.confirm, false);
    assert.equal(byCreate.reasons[0]!.code, 'recreated_new_identifier');
    assert.equal(undoOf(input([t('delete')], manifestOf('sql', { upsert: W, delete: W }))).status, 'possible');
    const neither = undoOf(input([t('delete')], manifestOf('sql', { delete: W })));
    assert.equal(neither.status, 'impossible');
    assert.equal(neither.reasons[0]!.code, 'no_create');
  });

  test('part of a write that cannot be undone makes it partial, names how many records, and still asks for confirmation', () => {
    const u = undoOf(input([t('create'), t('update_partial', { prior: { status: 'open' } })], manifestOf('rest', { create: W, update: W })));
    assert.equal(u.status, 'partial');
    assert.equal(u.confirm, true);
    assert.deepEqual(u.reasons.map((r) => [r.code, r.level, r.records]), [['no_delete', 'impossible', 1]]);
  });

  test('an HL7 v2 message cannot be recalled; with an inverse message named, only partly', () => {
    const custom = [{ name: 'admit', changes: [] }, { name: 'cancel_admit', label: 'Cancel admission', changes: [] }];
    const sent = undoOf(input([t('custom', { customAction: 'admit' })], manifestOf('hl7v2', { custom })));
    assert.equal(sent.status, 'impossible');
    assert.equal(sent.reasons[0]!.code, 'message_sent');
    const inverse = undoOf(input([t('custom', { customAction: 'admit' })], manifestOf('hl7v2', { custom }),
      { revertBehaviour: 'compensating', compensatingAction: 'cancel_admit' }));
    assert.equal(inverse.status, 'partial');
    assert.equal(inverse.confirm, false);
    assert.match(inverse.reasons[0]!.text, /Undo sends Cancel admission for 1 message; the original still stands/);
  });

  test('a command without an inverse cannot be taken back; a setpoint\'s physical effect is said', () => {
    const custom = [{ name: 'start', changes: [] }];
    assert.equal(undoOf(input([t('custom', { customAction: 'start' })], manifestOf('opc_ua', { custom }))).reasons[0]!.code, 'command_no_inverse');
    const setpoint = undoOf(input([t('update_partial')], manifestOf('opc_ua', { update: W }), { physicalSetpoints: true }));
    assert.equal(setpoint.status, 'partial');
    assert.deepEqual(setpoint.reasons.map((r) => r.code), ['physical_effect']);
  });

  test('fields not restored and notifications sent are said, partly', () => {
    const u = undoOf(input([t('update_partial')], manifestOf('rest', { update: W }), {
      notRestored: [{ connectionId: 'c1', field: 'updated_at' }], sideEffects: [{ kind: 'notification' }],
    }));
    assert.equal(u.status, 'partial');
    assert.deepEqual(u.reasons.map((r) => r.code), ['fields_not_restored', 'side_effects']);
    assert.match(u.reasons[0]!.text, /updated_at/);
  });

  test('a cloud warehouse: each record on its own is said, and a table loaded from elsewhere warns of the next load (D349)', () => {
    const warehouse = (loadedFrom?: string): Manifest => ({
      protocol: { kind: 'sql', dialect: 'snowflake' }, transport: { viaAgent: false }, identity: { name: 'Finance warehouse' },
      objects: [{ name: 'orders', label: 'Orders', source: { kind: 'sql', table: 'orders', ...(loadedFrom === undefined ? {} : { loadedFrom }) }, writes: { update: W, custom: [] } }],
    } as never);
    const one = undoOf(input([t('update_partial')], warehouse()));
    assert.equal(one.status, 'possible', 'one record: nothing to say');
    const two = undoOf(input([t('update_partial'), t('update_partial')], warehouse('the ERP')));
    assert.equal(two.status, 'partial');
    assert.equal(two.confirm, false);
    assert.deepEqual(two.reasons.map((r) => r.code), ['warehouse_not_atomic', 'warehouse_copy']);
    assert.match(two.reasons[0]!.text, /^Finance warehouse takes each record as its own statement/);
    assert.match(two.reasons[1]!.text, /Orders in Finance warehouse is a copy loaded from the ERP: the next load may overwrite/);
  });

  test('a file dropped on SFTP or a file share can be withdrawn only while it is still there unchanged (D350)', () => {
    const u = undoOf(input([t('create')], manifestOf('sftp', { create: W, delete: W })));
    assert.equal(u.status, 'partial');
    assert.equal(u.confirm, false);
    assert.deepEqual(u.reasons.map((r) => r.code), ['file_taken']);
    assert.match(u.reasons[0]!.text, /only while that file is still there unchanged/);
  });

  test('a dry run writes nothing, so there is nothing to undo', () => {
    assert.equal(undoOf(input([t('create')], manifestOf('opc_ua', {}), { dryRun: true })).status, 'possible');
  });

  test('until when is given unless nothing can be undone; a purged receipt can no longer be undone', () => {
    assert.equal(undoOf(input([t('update_partial')], manifestOf('rest', { update: W }), { retentionUntil: '2028-01-01T00:00:00Z' })).until, '2028-01-01T00:00:00Z');
    const said = undoOf(input([t('update_partial')], manifestOf('rest', { update: W })));
    assert.equal(undoNow(said, false), said);
    assert.deepEqual(undoNow(said, true)!.reasons.map((r) => r.code), ['past_retention']);
  });
});
