// Whether a write can be undone (D347), said before it runs, in its preview, its approval, its
// receipt and its revert screen. Pure: worked out from the plan, the Action type's revert
// behaviour and the manifests the connections run, by the same rules revert follows
// (services/revert/revert.service.ts), so what it says is what revert will do:
//
// - not_revertible: nothing it does can be undone.
// - A message (HL7 v2) or a command (OPC UA, MQTT) has no state to restore: it is undone only by
//   its inverse, the compensating custom action, which sends another; without one it cannot be.
//   With one, the original stands with whoever received it (a message) and any physical effect in
//   between stays (a command): only partly.
// - A physical setpoint is restored as a value; what it moved in the world in between is not.
// - A record it creates is undone by deleting it: impossible where the object declares no delete.
// - A record it deletes is recreated from its prior state: impossible where the object declares
//   no create or upsert; only partly by a create, which gives it a new identifier.
// - Fields it changes are restored by an update: impossible where the object declares none.
// - A custom action without an inverse is undone by restoring the fields it declares; anything
//   else it did is not.
// - Fields revert does not restore (unreadable, or managed by the source) are named.
// - The notifications and webhook calls it makes are sent: they cannot be recalled.
// - Undo needs the receipt's values, purged at retention: it is possible until then.
//
// Each reason is in words for the person deciding, naming objects and fields, never a value. A
// reason at level impossible needs a person to confirm they understand before the write runs.

import { FILE_PROTOCOLS, MESSAGE_PROTOCOLS } from '../../contracts/actions/actionType.contract.ts';
import type { Manifest } from '../../contracts/connect/manifest.contract.ts';
import type { UndoStatement } from '../../contracts/actions/mutation.contract.ts';
import type { Operation } from './store.service.ts';

type Reason = UndoStatement['reasons'][number];

/** The protocols whose custom actions are physical commands (47.1). */
const COMMAND_PROTOCOLS: readonly string[] = ['opc_ua', 'mqtt'];

export interface UndoTarget {
  connectionId: string;
  sourceObject: string;
  operation: Operation;
  customAction?: string | undefined;
  /** The prior state read: null where the record did not exist (a create, or an upsert that creates). */
  prior: Record<string, unknown> | null;
}

export interface UndoInput {
  revertBehaviour: 'three_way' | 'compensating' | 'state_only' | 'not_revertible';
  /** The Action type's compensating custom action, where it names one. */
  compensatingAction: string | null;
  dryRun: boolean;
  targets: readonly UndoTarget[];
  manifests: ReadonlyMap<string, Manifest>;
  /** Fields revert will not restore (the preview's notRestored). */
  notRestored: readonly { connectionId: string; field: string }[];
  /** Setpoints written to physical equipment (not commands). */
  physicalSetpoints: boolean;
  sideEffects: readonly { kind: string }[];
  /** When the receipt's values are purged, and undo with them; null where they are kept. */
  retentionUntil: string | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const list = (names: readonly string[]) => {
  const shown = names.slice(0, 5).join(', ');
  return names.length > 5 ? `${shown} and ${plural(names.length - 5, 'other')}` : shown;
};

export function undoOf(input: UndoInput): UndoStatement {
  // A dry run writes nothing to production: nothing to undo.
  if (input.dryRun) return { status: 'possible', confirm: false, reasons: [], until: null };
  const total = input.targets.length;
  const reasons: Reason[] = [];
  /** A reason for some of the records, or all of them. */
  const add = (code: Reason['code'], level: Reason['level'], text: string, records: number) => {
    if (records === 0) return;
    reasons.push({ code, level, text, ...(records < total ? { records } : {}) });
  };

  if (input.revertBehaviour === 'not_revertible') {
    reasons.push({ code: 'not_revertible', level: 'impossible', text: 'This Action type is set as not revertible, so nothing it does can be undone.' });
    return finish(reasons, input.retentionUntil);
  }

  // By what each record's undo needs.
  const counts = new Map<string, { code: Reason['code']; level: Reason['level']; text: (n: number) => string; n: number }>();
  const count = (key: string, code: Reason['code'], level: Reason['level'], text: (n: number) => string) => {
    const was = counts.get(key);
    if (was === undefined) counts.set(key, { code, level, text, n: 1 });
    else was.n += 1;
  };
  for (const t of input.targets) {
    const manifest = input.manifests.get(t.connectionId);
    const object = manifest?.objects.find((o) => o.name === t.sourceObject);
    const writes = object?.writes;
    const kind = manifest?.protocol.kind ?? '';
    const name = object?.label ?? t.sourceObject;
    const custom = t.operation === 'custom' ? writes?.custom.find((c) => c.name === t.customAction) : undefined;
    const inverseName = input.compensatingAction ?? custom?.compensatedBy ?? null;
    const inverse = inverseName === null ? undefined : writes?.custom.find((c) => c.name === inverseName);
    const compensating = input.revertBehaviour === 'compensating' && inverse !== undefined;

    if (t.operation === 'custom' && (MESSAGE_PROTOCOLS as readonly string[]).includes(kind)) {
      if (compensating) {
        count(`message_inverse:${inverse.name}`, 'message_inverse', 'partial',
          (n) => `Undo sends ${inverse.label ?? inverse.name} for ${plural(n, 'message')}; the original still stands with whoever received it.`);
      } else {
        count('message_sent', 'message_sent', 'impossible',
          (n) => `${plural(n, 'message')} once sent cannot be recalled, and this Action names no message that reverses ${n === 1 ? 'it' : 'them'}.`);
      }
      continue;
    }
    if (t.operation === 'custom' && COMMAND_PROTOCOLS.includes(kind)) {
      if (compensating) {
        count(`command_inverse:${inverse.name}`, 'command_inverse', 'partial',
          (n) => `Undo sends the inverse command, ${inverse.label ?? inverse.name}, for ${plural(n, 'command')}; any physical effect in between cannot be undone.`);
      } else {
        count('command_no_inverse', 'command_no_inverse', 'impossible',
          (n) => `${plural(n, 'command')} sent to equipment cannot be taken back: this Action names no inverse command.`);
      }
      continue;
    }

    const created = t.operation === 'create' || (t.operation === 'upsert' && t.prior === null);
    // A file dropped (D350): withdrawn by an undo only while it is still there, unchanged.
    if (created && (FILE_PROTOCOLS as readonly string[]).includes(kind)) {
      count(`file_taken:${t.connectionId}:${t.sourceObject}`, 'file_taken', 'partial',
        () => `Undo withdraws the file it drops for ${name} only while that file is still there unchanged; once the system that reads the folder has taken or changed it, it cannot be undone.`);
      continue;
    }
    if (created) {
      if (writes?.delete === undefined) {
        count(`no_delete:${t.connectionId}:${t.sourceObject}`, 'no_delete', 'impossible',
          (n) => `${plural(n, 'record')} it creates in ${name} cannot be removed: the connection declares no delete for ${name}.`);
      }
      continue;
    }
    if (t.operation === 'delete') {
      if (writes?.create === undefined && writes?.upsert === undefined) {
        count(`no_create:${t.connectionId}:${t.sourceObject}`, 'no_create', 'impossible',
          (n) => `${plural(n, 'record')} it deletes from ${name} cannot be recreated: the connection declares no create for ${name}.`);
      } else if (writes?.upsert === undefined) {
        count(`recreated:${t.connectionId}:${t.sourceObject}`, 'recreated_new_identifier', 'partial',
          (n) => `${plural(n, 'record')} it deletes from ${name} would be recreated with ${n === 1 ? 'its' : 'their'} values but under a new identifier; links that follow ${n === 1 ? 'it' : 'them'} are repointed where they can be, and the rest named.`);
      }
      continue;
    }
    // An update, an upsert of an existing record, or a custom action on a record.
    if (t.operation === 'custom' && input.revertBehaviour === 'compensating' && inverse === undefined) {
      count(`custom_no_inverse:${t.customAction}`, 'custom_no_inverse', 'impossible',
        (n) => `${custom?.label ?? t.customAction ?? 'The action'} on ${plural(n, 'record')} has no inverse the connection declares, so it cannot be reversed.`);
      continue;
    }
    if (t.operation === 'custom' && !compensating) {
      count(`custom_effects:${t.customAction}`, 'custom_effects', 'partial',
        (n) => `Undo restores the fields ${custom?.label ?? t.customAction ?? 'the action'} declares on ${plural(n, 'record')}; anything else it did in the system stays.`);
    }
    const restores = writes?.update !== undefined || writes?.updateFull !== undefined || writes?.upsert !== undefined;
    if (!restores && !(t.operation === 'custom' && compensating)) {
      count(`no_update:${t.connectionId}:${t.sourceObject}`, 'no_update', 'impossible',
        (n) => `Fields it changes on ${plural(n, 'record')} in ${name} cannot be restored: the connection declares no update for ${name}.`);
    }
  }
  for (const c of counts.values()) add(c.code, c.level, c.text(c.n), c.n);

  // A cloud warehouse (D349): each record written on its own; and a table that is a copy of another system.
  for (const [connectionId, manifest] of input.manifests) {
    // A SQL connection reached from the cell, not through the agent, is a cloud warehouse over its statement API.
    if (manifest.protocol.kind !== 'sql' || manifest.transport.viaAgent || manifest.transport.store !== undefined) continue;
    const here = input.targets.filter((t) => t.connectionId === connectionId);
    if (here.length === 0) continue;
    // Named as its manifest names it: the actions service never tells warehouses apart.
    const warehouse = manifest.identity.name;
    if (here.length > 1) {
      reasons.push({
        code: 'warehouse_not_atomic', level: 'partial',
        text: `${warehouse} takes each record as its own statement: if one fails, the others stay written, and an undo restores those that were.`,
      });
    }
    for (const name of new Set(here.map((t) => t.sourceObject))) {
      const object = manifest.objects.find((o) => o.name === name);
      const from = object?.source.kind === 'sql' ? object.source.loadedFrom : undefined;
      if (from === undefined) continue;
      reasons.push({
        code: 'warehouse_copy', level: 'partial',
        text: `${object?.label ?? name} in ${warehouse} is a copy loaded from ${from}: the next load may overwrite what this writes, and an undo with it.`,
      });
    }
  }

  if (input.physicalSetpoints) {
    reasons.push({ code: 'physical_effect', level: 'partial', text: 'Undo restores the setpoint values; whatever the equipment did in between cannot be undone.' });
  }
  if (input.notRestored.length > 0) {
    const fields = [...new Set(input.notRestored.map((f) => f.field))];
    reasons.push({
      code: 'fields_not_restored', level: 'partial',
      text: `${fields.length === 1 ? 'The field' : 'The fields'} ${list(fields)} would not be restored: the system manages ${fields.length === 1 ? 'it' : 'them'}, or Silo cannot read ${fields.length === 1 ? 'it' : 'them'} back.`,
    });
  }
  const sent = input.sideEffects.filter((e) => e.kind === 'notification' || e.kind === 'webhook');
  if (sent.length > 0) {
    reasons.push({ code: 'side_effects', level: 'partial', text: 'The notifications and webhook calls it makes are sent at once and cannot be recalled.' });
  }
  return finish(reasons, input.retentionUntil);
}

/**
 * The status from the reasons: impossible where something covering the whole write cannot be
 * undone; only partly where anything is said; otherwise possible. Any impossible part asks for
 * a person's confirmation.
 */
function finish(reasons: Reason[], until: string | null): UndoStatement {
  const whole = reasons.some((r) => r.level === 'impossible' && r.records === undefined);
  const status = whole ? 'impossible' : reasons.length > 0 ? 'partial' : 'possible';
  return { status, confirm: reasons.some((r) => r.level === 'impossible'), reasons, until: status === 'impossible' ? null : until };
}

/** A receipt's undo now (D347): what was said before it ran, unless its values are gone. */
export function undoNow(said: UndoStatement | undefined, purged: boolean): UndoStatement | undefined {
  if (!purged) return said;
  return {
    status: 'impossible', confirm: false, until: null,
    reasons: [{ code: 'past_retention', level: 'impossible', text: 'Its receipt\'s values were purged at retention or on request, so it can no longer be undone.' }],
  };
}
