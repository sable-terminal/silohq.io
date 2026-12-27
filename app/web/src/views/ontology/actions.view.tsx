'use client';

// Action types (spec 42): the changes people may propose on objects, each a governed write with
// its parameters, rules, risk class, how it is reverted, the connections it writes through and
// its side effects. A type is proposed, then a version is published (confirmed by someone who
// may), rejected or retired; nothing runs that is not confirmed. The organisation's write
// settings sit beside them: the canary sample, generic edits and dry runs for physical Actions.

import { useMemo, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, fieldError, FormActions, SelectField, Switch, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useMutation, usePermits, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { apiNameOf } from './words.view.ts';
import styles from './ontology.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type ActionType = Output<'getActionType'>;
type Status = ActionType['status'];
type Publish = Input<'publishActionTypeVersion'>['body'];
type Parameter = NonNullable<Publish['parameters']>[number];

const STATUS: Record<Status, { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' }> = {
  proposed: { label: 'Proposed', tone: 'info' }, confirmed: { label: 'Confirmed', tone: 'ok' }, blocked: { label: 'Blocked', tone: 'warn' },
  rejected: { label: 'Rejected', tone: 'danger' }, retired: { label: 'Retired', tone: 'neutral' },
};
const RISK: Record<'data' | 'external' | 'physical', string> = { data: 'Data: changes records', external: 'External: tells another system', physical: 'Physical: drives equipment' };
const REVERT: Record<'three_way' | 'compensating' | 'state_only' | 'not_revertible', string> = {
  three_way: 'Undone by putting back what it changed, if nothing changed since', compensating: 'Undone by another Action', state_only: 'Only Silo\'s record is undone', not_revertible: 'Cannot be undone',
};
const PARAM_TYPES: readonly Parameter['type'][] = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp', 'enumeration', 'object_reference', 'object_set_reference', 'attachment_reference'];

type Rule = NonNullable<ActionType['current']>['rules'][number];
type VocabularyType = NonNullable<ReturnType<typeof useVocabulary>['data']>['objectTypes'][number];

/**
 * Walkthrough, 6 Dec 2026: a change written in words, as a person picks it: set a property to what the person gives or to
 * a fixed value, or clear it. Anything else (links, new records, functions, CEL) is written as JSON.
 */
interface PlainRule { kind: 'set' | 'clear'; property: string; from: 'parameter' | 'fixed'; parameter: string; fixed: string }
const NEW_RULE: PlainRule = { kind: 'set', property: '', from: 'parameter', parameter: '', fixed: '' };

/** A fixed value as the CEL literal of the property's type: text quoted, a number or true/false as it is. */
function literalOf(value: string, dataType: string | undefined): string {
  if ((dataType === 'integer' || dataType === 'long' || dataType === 'decimal' || dataType === 'double' || dataType === 'float') && Number.isFinite(Number(value))) return String(Number(value));
  if (dataType === 'boolean' && /^(true|false)$/i.test(value.trim())) return value.trim().toLowerCase();
  return JSON.stringify(value);
}

/** The rules in words, where every one is a plain change; undefined where any needs JSON. */
function plainOf(rules: readonly Rule[]): PlainRule[] | undefined {
  const out: PlainRule[] = [];
  for (const r of rules) {
    if (r.kind === 'clear_property') out.push({ ...NEW_RULE, kind: 'clear', property: r.property });
    else if (r.kind === 'set_property' && 'parameter' in r.value) out.push({ ...NEW_RULE, property: r.property, parameter: r.value.parameter });
    else if (r.kind === 'set_property' && 'cel' in r.value && /^"(?:[^"\\]|\\.)*"$|^-?\d+(\.\d+)?$|^(true|false)$/.test(r.value.cel)) {
      let fixed = r.value.cel;
      try { fixed = String(JSON.parse(r.value.cel)); } catch { /* kept as written */ }
      out.push({ ...NEW_RULE, property: r.property, from: 'fixed', fixed });
    } else return undefined;
  }
  return out;
}

function rulesOf(plain: readonly PlainRule[], type: VocabularyType | undefined): Rule[] {
  return plain.filter((r) => r.property !== '').map((r) => (r.kind === 'clear' ? { kind: 'clear_property' as const, property: r.property }
    : { kind: 'set_property' as const, property: r.property, value: r.from === 'parameter' ? { parameter: r.parameter }
      : { cel: literalOf(r.fixed, type?.properties.find((p) => p.apiName === r.property)?.dataType) } }));
}

/** The properties an Action's rules change: what its version lists as the ones it may change. */
function changedBy(rules: readonly Rule[]): string[] {
  return [...new Set(rules.flatMap((r) => (r.kind === 'set_property' || r.kind === 'clear_property' ? [r.property] : r.kind === 'create_object' ? Object.keys(r.values) : [])))];
}

/** A rule in words, each property by its name (walkthrough, 6 Dec 2026: it said "Set status to …" by the API name). */
function ruleText(r: NonNullable<ActionType['current']>['rules'][number], named: (apiName: string) => string = (x) => x): string {
  const value = (v: { parameter: string } | { cel: string } | { function: string }) => ('parameter' in v ? `the ${v.parameter} given` : 'function' in v ? `what the function ${v.function.replaceAll('_', ' ')} gives` : v.cel);
  switch (r.kind) {
    case 'set_property': return `Set ${named(r.property)} to ${value(r.value)}`;
    case 'clear_property': return `Clear ${named(r.property)}`;
    case 'create_object': return `Create an object with ${Object.keys(r.values).map(named).join(', ')}`;
    case 'delete_object': return 'Delete the object';
    case 'add_link': return `Link it by ${r.linkType} to the ${r.object.parameter} given`;
    case 'remove_link': return `Remove its ${r.linkType} link`;
    case 'invoke_custom': return `Call ${r.customAction}`;
  }
}

function ProposeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const say = useToast();
  const [, set] = useParams();
  const scopes = useQuery('listMyPermittedScopes', { query: { permission: 'action.define' } });
  const propose = useMutation('proposeActionType', { invalidates: ['listActionTypes'] });
  const [name, setName] = useState('');
  const [scopeId, setScopeId] = useState('');
  const scope = scopeId || (scopes.data?.scopes.length === 1 ? scopes.data.scopes[0]!.id : '');
  return (
    <Dialog open={open} onClose={onClose} title="Propose an Action type" size="sm" busy={propose.pending}
      description="Name it first; its first version says what it does, and someone who may confirms it.">
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        const r = await propose.run({ body: { apiName: apiNameOf(name), displayName: name.trim(), owningScopeId: scope } });
        if (r.ok) {
          say('Proposed: write its first version');
          set({ new: undefined, action: r.data.id, publish: '1' });
        }
      }}>
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Escalate a ticket" data-autofocus error={fieldError(propose.error, 'displayName')} />
        <SelectField label="Owned by" required value={scope} onChange={(e) => setScopeId(e.target.value)} placeholder="Choose a scope" options={(scopes.data?.scopes ?? []).map((s) => ({ value: s.id, label: s.name }))} />
        {propose.error !== undefined && fieldError(propose.error, 'displayName') === undefined ? <ErrorMessage error={propose.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={propose.pending} blocked={propose.blocked} disabled={name.trim() === '' || scope === ''}>Propose</Button></FormActions>
      </form>
    </Dialog>
  );
}

function PublishDialog({ action, open, onClose }: { action: ActionType; open: boolean; onClose: () => void }) {
  const say = useToast();
  const { data: vocabulary } = useVocabulary();
  const connections = useQuery('listConnections', { query: { limit: 500 } });
  const publish = useMutation('publishActionTypeVersion', { invalidates: ['listActionTypes', 'getActionType'] });
  const c = action.current;
  const [typeId, setTypeId] = useState(c?.objectTypeId ?? '');
  const [params, setParams] = useState<Parameter[]>(() => (c?.parameters ?? []) as Parameter[]);
  const [rules, setRules] = useState(() => JSON.stringify(c?.rules ?? [], null, 2));
  const [plain, setPlain] = useState<PlainRule[] | undefined>(() => (c === null || c === undefined ? [{ ...NEW_RULE }] : plainOf(c.rules)));
  const [risk, setRisk] = useState<'data' | 'external' | 'physical'>(c?.riskClass ?? 'data');
  const [revert, setRevert] = useState<'three_way' | 'compensating' | 'state_only' | 'not_revertible'>(c?.revertBehaviour ?? 'three_way');
  const [criteria, setCriteria] = useState(c?.submissionCriteria ?? '');
  const [permitted, setPermitted] = useState<Set<string>>(new Set(c?.permittedConnections ?? []));
  const [description, setDescription] = useState(c?.description ?? '');
  const type = vocabulary?.objectTypes.find((t) => t.id === typeId);
  let parsedRules: unknown;
  let rulesProblem: string | undefined;
  if (plain !== undefined) {
    parsedRules = rulesOf(plain, type);
    const unfinished = plain.find((r) => r.property === '' || (r.kind === 'set' && (r.from === 'parameter' ? r.parameter === '' : r.fixed.trim() === '')));
    if ((parsedRules as Rule[]).length === 0) rulesProblem = 'Say what it changes.';
    else if (unfinished !== undefined) rulesProblem = 'Finish each change: the property, and what it is set to.';
  } else {
    try {
      parsedRules = JSON.parse(rules);
      if (!Array.isArray(parsedRules)) rulesProblem = 'Write a list of rules: [ { "kind": … } ]';
    } catch (e) {
      rulesProblem = (e as Error).message;
    }
  }
  // The connections that may write this type: those it reads from with writes enabled. One alone is ticked for the person.
  const writable = (connections.data?.connections ?? []).filter((x) => x.status !== 'revoked' && x.writesEnabled && (type?.connections.includes(x.id) ?? false));
  const through = permitted.size === 0 && writable.length === 1 ? new Set([writable[0]!.id]) : permitted;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (rulesProblem !== undefined || vocabulary === undefined) return;
    const r = await publish.run({ params: { actionTypeId: action.id }, body: {
      ontologyVersionId: vocabulary.ontologyVersionId, objectTypeId: typeId, parameters: params, rules: parsedRules as never, permittedConnections: [...through],
      properties: changedBy(parsedRules as Rule[]),
      riskClass: risk, revertBehaviour: revert, ...(criteria.trim() !== '' ? { submissionCriteria: criteria.trim() } : {}), ...(description.trim() !== '' ? { description: description.trim() } : {}),
    } });
    if (r.ok) {
      say(`Version ${r.data.current?.version ?? ''} confirmed`);
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title={`A new version of ${action.displayName}`} size="xl" busy={publish.pending}
      description="What it changes, what a person gives it, where it writes and how it is undone. Publishing confirms it: you need to be allowed to confirm Action types.">
      <form className={styles.form} onSubmit={submit}>
        <div className={styles.split}>
          <SelectField label="On objects of" required value={typeId} onChange={(e) => setTypeId(e.target.value)} placeholder="Choose a type"
            options={(vocabulary?.objectTypes ?? []).map((t) => ({ value: t.id, label: t.displayName }))} />
          <SelectField label="Risk" value={risk} onChange={(e) => setRisk(e.target.value as typeof risk)} options={(Object.keys(RISK) as (keyof typeof RISK)[]).map((k) => ({ value: k, label: RISK[k] }))} />
          <SelectField label="Undone" value={revert} onChange={(e) => setRevert(e.target.value as typeof revert)} options={(Object.keys(REVERT) as (keyof typeof REVERT)[]).map((k) => ({ value: k, label: REVERT[k] }))} />
        </div>
        <TextArea label="What it is for" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        <Section title="What a person gives it">
          <div className={styles.stack} data-grow-host="">
            {params.map((p, i) => (
              <div key={i} className={styles.split}>
                <TextField label="Parameter" value={p.name} onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <SelectField label="Type" value={p.type} onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, type: e.target.value as Parameter['type'] } : x)))} options={PARAM_TYPES.map((t) => ({ value: t, label: t.replaceAll('_', ' ') }))} />
                {p.type === 'enumeration' ? <TextField label="Values" value={(p.enumValues ?? []).join(', ')} onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, enumValues: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) } : x)))} /> : null}
                {p.type === 'object_reference' || p.type === 'object_set_reference' ? (
                  <SelectField label="Of type" value={p.objectTypeId ?? ''} onChange={(e) => setParams(params.map((x, j) => (j === i ? { ...x, objectTypeId: e.target.value } : x)))} placeholder="Choose a type"
                    options={(vocabulary?.objectTypes ?? []).map((t) => ({ value: t.id, label: t.displayName }))} />
                ) : null}
                <Checkbox label="Required" checked={p.required ?? false} onChange={() => setParams(params.map((x, j) => (j === i ? { ...x, required: !(x.required ?? false) } : x)))} />
                <Button size="sm" variant="ghost" onClick={() => setParams(params.filter((_, j) => j !== i))}>Remove</Button>
              </div>
            ))}
            <Button size="sm" icon="plus" onClick={() => setParams([...params, { name: '', type: 'string', required: true }])}>Add a parameter</Button>
          </div>
        </Section>
        {plain !== undefined ? (
          <Section title="What it changes" description={type === undefined ? 'Choose the type it acts on first.' : `Each change to the ${type.displayName.toLowerCase()} it is run on.`}>
            <div className={styles.stack} data-grow-host="">
              {plain.map((r, i) => {
                const change = (next: Partial<PlainRule>) => setPlain(plain.map((x, j) => (j === i ? { ...x, ...next } : x)));
                return (
                  <div key={i} className={styles.split}>
                    <SelectField label="Change" value={r.kind} onChange={(e) => change({ kind: e.target.value as PlainRule['kind'] })}
                      options={[{ value: 'set', label: 'Set' }, { value: 'clear', label: 'Clear' }]} />
                    <SelectField label="Property" value={r.property} onChange={(e) => change({ property: e.target.value })} placeholder="Choose one"
                      options={(type?.properties ?? []).filter((p) => p.yours !== true && p.inSet === undefined).map((p) => ({ value: p.apiName, label: p.displayName }))} />
                    {r.kind === 'set' ? (
                      <SelectField label="To" value={r.from} onChange={(e) => change({ from: e.target.value as PlainRule['from'] })}
                        options={[{ value: 'parameter', label: 'What the person gives' }, { value: 'fixed', label: 'A fixed value' }]} />
                    ) : null}
                    {r.kind === 'set' && r.from === 'parameter' ? (
                      <SelectField label="Given as" value={r.parameter} onChange={(e) => change({ parameter: e.target.value })} placeholder={params.length === 0 ? 'Add what a person gives above' : 'Choose one'}
                        options={params.filter((p) => p.name.trim() !== '').map((p) => ({ value: p.name, label: p.name }))} />
                    ) : null}
                    {r.kind === 'set' && r.from === 'fixed' ? <TextField label="Value" value={r.fixed} onChange={(e) => change({ fixed: e.target.value })} /> : null}
                    <Button size="sm" variant="ghost" onClick={() => setPlain(plain.filter((_, j) => j !== i))}>Remove</Button>
                  </div>
                );
              })}
              <div className={styles.row}>
                <Button size="sm" icon="plus" onClick={() => setPlain([...plain, { ...NEW_RULE }])}>Add a change</Button>
                <Button size="sm" variant="ghost" onClick={() => {
                  setRules(JSON.stringify(rulesOf(plain, type), null, 2));
                  setPlain(undefined);
                }}>Write the rules as JSON instead</Button>
              </div>
              {rulesProblem !== undefined && plain.length > 0 ? <p className={styles.muted}>{rulesProblem}</p> : null}
            </div>
          </Section>
        ) : (
          <TextArea label="Rules (JSON)" required rows={8} spellCheck={false} className={styles.code} value={rules} onChange={(e) => setRules(e.target.value)} error={rulesProblem}
            hint={`Each a change to the object: set_property, clear_property, create_object, delete_object, add_link, remove_link or invoke_custom. A value is a parameter, CEL over params, current (the record as it is now) and row (what the question or set that chose it read, computed properties included), or { "function": "name" }: a code function, given every record at once, or an AI function, reading each record's text (shown in the preview before anyone approves).${type !== undefined ? ` ${type.displayName} has ${type.properties.map((p) => p.apiName).slice(0, 12).join(', ')}.` : ''}`} />
        )}
        <TextField label="Submission criteria (CEL, optional)" value={criteria} onChange={(e) => setCriteria(e.target.value)} spellCheck={false} hint="When it may be proposed at all, over the object and its parameters." />
        <fieldset className={styles.choices}>
          <legend>Connections it writes through</legend>
          {type !== undefined && writable.length === 0 ? (
            <p className={styles.muted}>None of the systems {type.pluralName.toLowerCase()} come from may be written to yet: on the connection's Tests and writes tab, pass the write test and enable writes.</p>
          ) : null}
          {(connections.data?.connections ?? []).filter((x) => x.status !== 'revoked' && (type === undefined || type.connections.includes(x.id))).map((x) => (
            <Checkbox key={x.id} label={x.name} hint={x.writesEnabled ? 'Writes enabled' : 'Read only: enable writes on the connection first'} checked={through.has(x.id)} onChange={() => {
              const next = new Set(through);
              if (next.has(x.id)) next.delete(x.id);
              else next.add(x.id);
              setPermitted(next);
            }} />
          ))}
        </fieldset>
        {publish.error !== undefined ? <ErrorMessage error={publish.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={publish.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={publish.pending} blocked={publish.blocked}
            disabled={typeId === '' || rulesProblem !== undefined || params.some((p) => p.name.trim() === '') || through.size === 0}>Publish this version</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function ActionDetail({ actionId, onClose }: { actionId: string; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const { lookup, data: vocabulary } = useVocabulary();
  const [params, set] = useParams();
  const read = useQuery('getActionType', { params: { actionTypeId: actionId } });
  const reject = useMutation('rejectActionType', { invalidates: ['listActionTypes'] });
  const retire = useMutation('retireActionType', { invalidates: ['listActionTypes'] });
  const [rejecting, setRejecting] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const a = read.data;
  if (a === undefined) return <Dialog open onClose={onClose} drawer title="Action type">{read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading the Action type" />}</Dialog>;
  const c = a.current;
  return (
    <Dialog open onClose={onClose} drawer title={a.displayName} description={<span className={styles.row}><Badge tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Badge><span className={styles.mono}>{a.apiName}</span></span>}>
      <div className={styles.stack} data-grow-host="">
        {a.isSystem ? <Banner tone="info">A system Action type: Silo maintains it.</Banner> : null}
        <div className={styles.row}>
          {a.status !== 'retired' && !a.isSystem ? <Button variant="primary" onClick={() => set({ publish: '1' })}>{c === null ? 'Write its first version' : 'Publish a new version'}</Button> : null}
          {a.status === 'proposed' ? <Button variant="ghost" blocked={reject.blocked} onClick={() => setRejecting(true)}>Reject</Button> : null}
          {a.status === 'confirmed' && !a.isSystem ? <Button variant="ghost" blocked={retire.blocked} onClick={() => setRetiring(true)}>Retire</Button> : null}
        </div>
        {c === null ? <EmptyNote>No version yet: it does nothing until one is published.</EmptyNote> : (
          <>
            <Properties columns={1} items={[
              ['On', lookup?.typeName(c.objectTypeId, true) ?? 'objects'],
              ['Version', `${c.version}, confirmed by ${people.nameOf(c.confirmedBy)}, ${new Date(c.confirmedAt).toLocaleDateString('en-GB')}`],
              ['Risk', RISK[c.riskClass]],
              ['Undone', REVERT[c.revertBehaviour]],
              ['Writes through', plural(c.permittedConnections.length, 'connection')],
              c.submissionCriteria !== null ? ['Only when', <span key="s" className={styles.mono}>{c.submissionCriteria}</span>] : null,
              ['Side effects', c.sideEffects.length === 0 ? 'None' : c.sideEffects.map((s) => (s.kind === 'notification' ? `tells ${(s.recipients ?? []).join(', ')}` : 'calls a webhook')).join('; ')],
            ]} />
            {c.description !== null ? <p>{c.description}</p> : null}
            <Section title="What a person gives it">
              {c.parameters.length === 0 ? <EmptyNote>Nothing.</EmptyNote> : (
                <DataTable label="Parameters" rows={c.parameters} rowKey={(p) => p.name} dense columns={[
                  { id: 'name', header: 'Parameter', primary: true, cell: (p) => p.name },
                  { id: 'type', header: 'Type', width: 'md', cell: (p) => `${p.type.replaceAll('_', ' ')}${p.enumValues !== undefined ? `: ${p.enumValues.join(', ')}` : ''}` },
                  { id: 'req', header: 'Required', width: 'sm', cell: (p) => (p.required ? 'Yes' : 'No') },
                ]} />
              )}
            </Section>
            <Section title="What it does"><ol className={styles.plainList}>{c.rules.map((r, i) => <li key={i}>{ruleText(r, (apiName) => vocabulary?.objectTypes.find((t) => t.id === c.objectTypeId)?.properties.find((p) => p.apiName === apiName)?.displayName ?? apiName)}</li>)}</ol></Section>
          </>
        )}
        <p className={styles.muted}>Created <Time value={a.createdAt} />.</p>
      </div>
      {params.get('publish') !== null ? <PublishDialog action={a} open onClose={() => set({ publish: undefined })} /> : null}
      <ConfirmDialog open={rejecting} onClose={() => setRejecting(false)} title={`Reject ${a.displayName}?`} confirmLabel="Reject" tone="danger"
        onConfirm={async () => {
          const r = await reject.run({ params: { actionTypeId: a.id }, body: { version: a.version, reason: 'not_needed' } });
          if (r.ok) say('Rejected');
          return r;
        }}><p>It is closed and never runs.</p></ConfirmDialog>
      <ConfirmDialog open={retiring} onClose={() => setRetiring(false)} title={`Retire ${a.displayName}?`} confirmLabel="Retire" tone="danger"
        onConfirm={async () => {
          const r = await retire.run({ params: { actionTypeId: a.id }, body: { version: a.version } });
          if (r.ok) say('Retired: it can no longer be proposed');
          return r;
        }}><p>It can no longer be proposed. Changes already made keep their receipts and can still be reverted as they could before.</p></ConfirmDialog>
    </Dialog>
  );
}

function Settings() {
  const say = useToast();
  const read = useQuery('getActionSettings', {});
  const canary = useMutation('setCanarySample', { invalidates: ['getActionSettings'] });
  const generic = useMutation('setGenericEdit', { invalidates: ['getActionSettings'] });
  const dryRun = useMutation('setPhysicalDryRun', { invalidates: ['getActionSettings'] });
  const [rows, setRows] = useState<string | undefined>(undefined);
  return (
    <Section title="How writes behave here" description="For every Action type in the organisation.">
      <QueryView query={read} what="Write settings">
        {(s) => (
          <Panel>
            <div className={styles.stack} data-grow-host="">
              <form className={styles.next} onSubmit={async (event) => {
                event.preventDefault();
                const value = (rows ?? String(s.canarySampleRows)).trim();
                const r = await canary.run({ body: { sampleRows: value === '' ? null : Number(value) } });
                if (r.ok) say('Canary sample saved');
              }}>
                <TextField label="Canary sample (rows)" type="number" min={1} max={9999} value={rows ?? String(s.canarySampleRows)} onChange={(e) => setRows(e.target.value)}
                  hint={`A change over ${s.canaryThresholdRows} rows is first applied to this many, checked, then confirmed by a person before the rest. Empty for the default.`} />
                <Button type="submit" pending={canary.pending} blocked={canary.blocked}>Save</Button>
              </form>
              <Switch label="Generic edits" checked={s.genericEdit.enabled} blocked={generic.blocked?.message}
                hint="Lets people with write access change a property directly, as a governed Action with its own receipt."
                onChange={async (enabled) => {
                  const r = await generic.run({ body: { enabled } });
                  if (r.ok) say(enabled ? 'Generic edits on' : 'Generic edits off');
                }} />
              <Switch label="Dry runs for physical Actions" checked={s.physicalDryRunRequired} blocked={dryRun.blocked?.message}
                hint="Every physical Action is first run against its simulator node before it may touch equipment."
                onChange={async (required) => {
                  const r = await dryRun.run({ body: { required } });
                  if (r.ok) say(required ? 'Dry runs required' : 'Dry runs no longer required');
                }} />
              {canary.error ?? generic.error ?? dryRun.error ? <ErrorMessage error={canary.error ?? generic.error ?? dryRun.error} /> : null}
            </div>
          </Panel>
        )}
      </QueryView>
    </Section>
  );
}

export function ActionTypes() {
  const permits = usePermits();
  const { lookup } = useVocabulary();
  const [params, set] = useParams();
  const status = params.get('status') ?? '';
  const list = useQuery('listActionTypes', { query: { limit: 500, ...(status !== '' ? { status: status as Status } : {}) } });
  const blocked = useBlocked('proposeActionType');
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'Action types' });
  const actionId = params.get('action');
  const rows = useMemo(() => list.data?.actionTypes ?? [], [list.data]);
  return (
    <Page title="Action types" description="The changes people may propose on objects: each governed, with its parameters, rules, risk and how it is undone."
      crumbs={[{ label: 'Organisation model' }]} actions={<Button variant="primary" icon="plus" blocked={blocked} onClick={() => set({ new: '1' })}>Propose an Action type</Button>}>
      <Toolbar>
        <SelectField label="State" hideLabel value={status} onChange={(e) => set({ status: e.target.value })} placeholder="Every state"
          options={(Object.keys(STATUS) as Status[]).map((s) => ({ value: s, label: STATUS[s].label }))} />
      </Toolbar>
      <QueryView query={list} what="Action types" isEmpty={() => rows.length === 0}
        empty={<Tutorial of="ontology.actions" icon="play" title="No Action type yet" action={<Button variant="primary" blocked={blocked} onClick={() => set({ new: '1' })}>Propose one</Button>}>The AI engineer proposes them too.</Tutorial>}>
        {() => (
          <DataTable label="Action types" rows={rows} rowKey={(a) => a.id} rowHref={(a) => hrefWith('/ontology/actions/', { action: a.id, status: status || undefined })} columns={[
            { id: 'name', header: 'Action type', primary: true, sortValue: (a) => a.displayName, cell: (a) => a.displayName },
            { id: 'on', header: 'On', width: 'md', cell: (a) => (a.current === null ? '—' : lookup?.typeName(a.current.objectTypeId, true) ?? '') },
            { id: 'risk', header: 'Risk', width: 'sm', cell: (a) => (a.current === null ? '—' : a.current.riskClass) },
            { id: 'state', header: 'State', width: 'md', cell: (a) => <Badge tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Badge> },
            { id: 'version', header: 'Version', width: 'xs', align: 'end', cell: (a) => (a.current === null ? '—' : String(a.current.version)) },
          ]} />
        )}
      </QueryView>
      {permits('getActionSettings') === undefined ? <Settings /> : null}
      {params.get('new') !== null ? <ProposeDialog open onClose={() => set({ new: undefined })} /> : null}
      {actionId !== null ? <ActionDetail key={actionId} actionId={actionId} onClose={() => set({ action: undefined, publish: undefined })} /> : null}
    </Page>
  );
}
