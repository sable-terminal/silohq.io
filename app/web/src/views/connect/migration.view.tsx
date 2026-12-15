'use client';

// Migration checks (D436; docs/siloMigrationProgramme.doc.md): whether what the old systems hold arrived in the new one,
// and arrived right. A check names the old systems and the new one, the key a record keeps across the move, the totals
// to add up, how to group them, and the fields to compare. A run counts and adds up each side, then compares record by
// record; it keeps identifiers and field names, and a difference's values are read live when it is opened.

import { useMemo, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge, Status } from '../../components/badge.component.tsx';
import Link from 'next/link';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Figures, Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './connect.view.module.css';
import own from './migration.view.module.css';

type Check = Output<'getMigrationCheck'>;
type Run = Output<'getMigrationCheckRun'>;
type Definition = Input<'createMigrationCheck'>['body']['definition'];
type Difference = Output<'listMigrationCheckDifferences'>['differences'][number];
type Kind = Difference['kind'];
type As = NonNullable<NonNullable<Definition['compare']>[number]['as']>;

const HREF = '/connect/migration/';

const KIND: Record<Kind, { label: string; plain: string }> = {
  different: { label: 'Arrived different', plain: 'arrived with a different value' },
  only_old: { label: 'Not in the new system', plain: 'in an old system and not the new one' },
  only_new: { label: 'Only in the new system', plain: 'in the new system and from no old one' },
  duplicate: { label: 'Share a key', plain: 'share a key with another record of the same system' },
};

const STAGE: Record<string, string> = { counting: 'Counting and adding up each system', reading: 'Reading each system\'s records', comparing: 'Comparing them record by record' };

const AS: { value: As; label: string }[] = [
  { value: 'text', label: 'Text, any case and spacing' }, { value: 'exact', label: 'Exactly as written' }, { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' }, { value: 'datetime', label: 'Date and time' }, { value: 'boolean', label: 'Yes or no' },
];

/** Why a system could not be counted or read whole, in plain words. */
function why(code: string | null): string {
  if (code === null) return '';
  if (code === 'connect.rows_per_source_step') return 'It holds more records than Silo reads at once, and it cannot count them or list them in order of the key itself.';
  if (code === 'migration.side_too_large') return 'It holds more than 10 million records: check it in parts, with a filter.';
  if (code === 'migration.key_shared_too_widely') return 'More than a page of its records share one key, so it cannot be read in key order.';
  if (code === 'migration.key_not_orderable') return 'Its key is not text or a number, so it cannot be read in key order.';
  if (code.startsWith('connection.') || code.startsWith('credential.')) return 'Silo could not reach it: check its connection.';
  return `The system refused the read (${code}).`;
}

const runState = (r: Run): { label: string; tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral' } => {
  if (r.status === 'queued') return { label: 'Waiting to start', tone: 'info' };
  if (r.status === 'running') return { label: STAGE[r.stage ?? ''] ?? 'Running', tone: 'info' };
  if (r.status === 'failed') return { label: 'Stopped', tone: 'danger' };
  if (r.status === 'cancelled') return { label: 'Cancelled', tone: 'neutral' };
  const found = r.differencesFound;
  if (r.result?.compared === false) return { label: 'Counted; not compared record by record', tone: 'warn' };
  return found === 0 ? { label: 'Everything arrived', tone: 'ok' } : { label: plural(found, 'difference'), tone: 'warn' };
};

const systemsOf = (d: Check['definition']) => `${d.from.map((s) => s.label).join(', ')} into ${d.to.label}`;

// ----------------------------------------------------------------------------- the definition, as a form

interface SideDraft { label: string; connectionId: string; object: string; key: string; identifier: string; keyPrefix: string }
interface FieldRow { label: string; from: string[]; to: string }
interface Draft {
  name: string;
  from: SideDraft[];
  to: SideDraft;
  ignoreCase: boolean;
  totals: FieldRow[];
  group: FieldRow & { on: boolean; map: string };
  compare: (FieldRow & { as: As; places: string; map: string })[];
}

const emptySide = (label: string): SideDraft => ({ label, connectionId: '', object: '', key: '', identifier: '', keyPrefix: '' });
const mapText = (m: Readonly<Record<string, string>> | undefined) => Object.entries(m ?? {}).map(([k, v]) => `${k} = ${v}`).join('\n');
/** "OLD = NEW" a line: an old system's code and the new one's. */
const mapOf = (text: string): Record<string, string> => Object.fromEntries(text.split('\n').map((l) => l.split('=')).filter((p) => p.length === 2 && p[0]!.trim() !== '')
  .map(([k, v]) => [k!.trim(), v!.trim()]));

function draftOf(check: Check | undefined): Draft {
  if (check === undefined) {
    return {
      name: '', from: [emptySide('Old system')], to: emptySide('New system'), ignoreCase: false, totals: [],
      group: { on: false, label: '', from: [''], to: '', map: '' }, compare: [],
    };
  }
  const d = check.definition;
  const side = (s: Check['definition']['to'], prefix = ''): SideDraft => ({
    label: s.label, connectionId: s.connectionId, object: s.object, key: s.key, identifier: s.identifier ?? '', keyPrefix: prefix,
  });
  return {
    name: check.name, from: d.from.map((s) => side(s, s.keyPrefix)), to: side(d.to), ignoreCase: d.ignoreCase,
    totals: d.totals.map((t) => ({ label: t.label, from: t.from.map((f) => f ?? ''), to: t.to })),
    group: d.groupBy === undefined ? { on: false, label: '', from: d.from.map(() => ''), to: '', map: '' }
      : { on: true, label: d.groupBy.label, from: d.groupBy.from.map((f) => f ?? ''), to: d.groupBy.to, map: mapText(d.groupBy.map) },
    compare: d.compare.map((c) => ({ label: c.label, from: c.from.map((f) => f ?? ''), to: c.to, as: c.as, places: String(c.places), map: mapText(c.map) })),
  };
}

function definitionOf(d: Draft): Definition {
  const nullable = (f: string) => (f === '' ? null : f);
  const side = (s: SideDraft) => ({ label: s.label.trim(), connectionId: s.connectionId, object: s.object, key: s.key, ...(s.identifier === '' ? {} : { identifier: s.identifier }) });
  return {
    from: d.from.map((s) => ({ ...side(s), keyPrefix: s.keyPrefix })),
    to: side(d.to),
    ignoreCase: d.ignoreCase,
    totals: d.totals.map((t) => ({ label: t.label.trim(), from: t.from.map(nullable), to: t.to })),
    ...(d.group.on ? { groupBy: { label: d.group.label.trim() || 'Group', from: d.group.from.map(nullable), to: d.group.to, map: mapOf(d.group.map) } } : {}),
    compare: d.compare.map((c) => ({ label: c.label.trim(), from: c.from.map(nullable), to: c.to, as: c.as, places: Number(c.places) || 0, map: mapOf(c.map) })),
  };
}

type Fields = { name: string; type: string }[];

/** One system: which connection and object, the key a record keeps across the move, and (old systems) the prefix the new one puts before it. */
function SideEditor({ side, old, onChange, onFields, onRemove }: {
  side: SideDraft; old: boolean; onChange: (s: SideDraft) => void; onFields: (f: Fields) => void; onRemove?: (() => void) | undefined;
}) {
  const connections = useQuery('listConnections', { query: { limit: 500 } }, { staleMs: 60_000 });
  const connection = connections.data?.connections.find((c) => c.id === side.connectionId);
  const setup = useQuery('getConnectorSetup', connection === undefined ? null : { params: { connectorId: connection.connectorId }, query: { manifestId: connection.manifestId } },
    { staleMs: 60_000 });
  const objects = setup.data?.objects ?? [];
  const object = objects.find((o) => o.name === side.object);
  const fields = useMemo(() => object?.fields ?? [], [object]);
  const [told, setTold] = useState<string>('');
  const key = `${side.connectionId}/${side.object}/${fields.length}`;
  if (told !== key) {
    setTold(key);
    onFields(fields);
  }
  const options = fields.map((f) => ({ value: f.name, label: f.name }));
  return (
    <Panel>
      <div className={styles.form}>
        <div className={styles.split}>
          <TextField label={old ? 'What to call it' : 'What to call the new system'} required maxLength={100} value={side.label} onChange={(e) => onChange({ ...side, label: e.target.value })} />
          <SelectField label="Connection" required value={side.connectionId} onChange={(e) => onChange({ ...side, connectionId: e.target.value, object: '', key: '', identifier: '' })}
            placeholder={connections.status === 'loading' ? 'Loading' : 'Choose a connection'}
            options={(connections.data?.connections ?? []).filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: `${c.name} (${c.provider})` }))} />
        </div>
        <div className={styles.split}>
          <SelectField label="Records" required value={side.object} onChange={(e) => onChange({ ...side, object: e.target.value, key: '', identifier: '' })}
            placeholder={connection === undefined ? 'Choose a connection first' : 'Choose what to check'}
            options={objects.map((o) => ({ value: o.name, label: o.label ?? o.name }))} />
          <SelectField label={old ? 'Its key' : 'Where it keeps the old key'} required value={side.key} onChange={(e) => onChange({ ...side, key: e.target.value })}
            placeholder="Choose a field" options={options}
            hint={old ? 'What identifies a record across the move: usually its own number.' : 'The field the new system holds the old record\'s key in.'} />
        </div>
        {old ? (
          <TextField label="Written in the new system with this before it (optional)" maxLength={40} value={side.keyPrefix} onChange={(e) => onChange({ ...side, keyPrefix: e.target.value })}
            hint={'Where the new system tells old systems apart by a prefix, such as "A-" before 1042.'} />
        ) : null}
        {onRemove !== undefined ? <FormActions><Button size="sm" variant="ghost" onClick={onRemove}>Remove this system</Button></FormActions> : null}
      </div>
    </Panel>
  );
}

/** A figure or field named once and chosen in each system. */
function PerSide({ row, sides, fields, numeric, onChange }: {
  row: FieldRow; sides: SideDraft[]; fields: Record<string, Fields>; numeric?: boolean; onChange: (r: FieldRow) => void;
}) {
  const options = (k: string) => (fields[k] ?? []).filter((f) => !numeric || f.type === 'integer' || f.type === 'number').map((f) => ({ value: f.name, label: f.name }));
  return (
    <div className={own.perSide}>
      {sides.map((s, i) => (
        <SelectField key={i} label={s.label || `Old system ${i + 1}`} value={row.from[i] ?? ''} onChange={(e) => onChange({ ...row, from: row.from.map((f, k) => (k === i ? e.target.value : f)) })}
          placeholder="Not in this system" options={options(String(i))} />
      ))}
    </div>
  );
}

function CheckEditor({ check, onClose }: { check?: Check | undefined; onClose: () => void }) {
  const say = useToast();
  const [, set] = useParams();
  const create = useMutation('createMigrationCheck', { invalidates: ['listMigrationChecks'] });
  const update = useMutation('updateMigrationCheck', { invalidates: ['listMigrationChecks', 'getMigrationCheck'] });
  const [d, setD] = useState<Draft>(() => draftOf(check));
  const [fields, setFields] = useState<Record<string, Fields>>({});
  const saving = create.pending || update.pending;
  const error = create.error ?? update.error;
  const fieldsFor = (k: string) => (f: Fields) => setFields((all) => (all[k] === f ? all : { ...all, [k]: f }));
  const toOptions = (numeric = false) => (fields['new'] ?? []).filter((f) => !numeric || f.type === 'integer' || f.type === 'number').map((f) => ({ value: f.name, label: f.name }));
  const widen = (rows: string[]) => d.from.map((_, i) => rows[i] ?? '');
  const ready = d.name.trim() !== '' && [...d.from, d.to].every((s) => s.label.trim() !== '' && s.connectionId !== '' && s.object !== '' && s.key !== '')
    && d.totals.every((t) => t.label.trim() !== '' && t.to !== '') && d.compare.every((c) => c.label.trim() !== '' && c.to !== '') && (!d.group.on || d.group.to !== '');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const definition = definitionOf(d);
    const r = check === undefined
      ? await create.run({ body: { name: d.name.trim(), definition } })
      : await update.run({ params: { checkId: check.id }, body: { name: d.name.trim(), definition, version: check.version } });
    if (r.ok) {
      say(check === undefined ? 'Saved. Run it to see what arrived.' : 'Saved');
      set({ check: r.data.id, new: undefined, edit: undefined });
      onClose();
    }
  };

  return (
    <Dialog open onClose={onClose} title={check === undefined ? 'New migration check' : `Change ${check.name}`} size="xl" busy={saving}
      description="Name the old systems and the new one, how a record finds its match, and what to compare. Silo checks the fields exist, and that you may read them all, before it saves.">
      <form onSubmit={submit} className={styles.form}>
        <TextField label="Name" required maxLength={200} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Customers into the new ERP" />
        <Section title="The old systems" description="Where the records come from. Each keeps the key that finds it in the new system.">
          <div className={styles.stack}>
            {d.from.map((s, i) => (
              <SideEditor key={i} side={s} old onFields={fieldsFor(String(i))} onChange={(next) => setD({ ...d, from: d.from.map((x, k) => (k === i ? next : x)) })}
                onRemove={d.from.length > 1 ? () => setD({
                  ...d, from: d.from.filter((_, k) => k !== i), totals: d.totals.map((t) => ({ ...t, from: t.from.filter((_, k) => k !== i) })),
                  compare: d.compare.map((c) => ({ ...c, from: c.from.filter((_, k) => k !== i) })), group: { ...d.group, from: d.group.from.filter((_, k) => k !== i) },
                }) : undefined} />
            ))}
            {d.from.length < 10 ? (
              <div><Button size="sm" icon="plus" onClick={() => setD({
                ...d, from: [...d.from, emptySide(`Old system ${d.from.length + 1}`)], totals: d.totals.map((t) => ({ ...t, from: [...t.from, ''] })),
                compare: d.compare.map((c) => ({ ...c, from: [...c.from, ''] })), group: { ...d.group, from: [...d.group.from, ''] },
              })}>Add another old system</Button></div>
            ) : null}
          </div>
        </Section>
        <Section title="The new system" description="Where the records were moved to.">
          <SideEditor side={d.to} old={false} onFields={fieldsFor('new')} onChange={(next) => setD({ ...d, to: next })} />
          <Checkbox label="Keys match whatever their case" checked={d.ignoreCase} onChange={() => setD({ ...d, ignoreCase: !d.ignoreCase })} />
        </Section>
        <Section title="Totals to add up" description="Records are always counted. Add the figures that should add up the same on both sides, such as a balance.">
          <div className={styles.stack}>
            {d.totals.map((t, i) => (
              <Panel key={i}>
                <div className={styles.form}>
                  <div className={styles.split}>
                    <TextField label="Name" required maxLength={100} value={t.label} onChange={(e) => setD({ ...d, totals: d.totals.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
                    <SelectField label={`In ${d.to.label || 'the new system'}`} required value={t.to} placeholder="Choose a field" options={toOptions(true)}
                      onChange={(e) => setD({ ...d, totals: d.totals.map((x, k) => (k === i ? { ...x, to: e.target.value } : x)) })} />
                  </div>
                  <PerSide row={{ ...t, from: widen(t.from) }} sides={d.from} fields={fields} numeric onChange={(r) => setD({ ...d, totals: d.totals.map((x, k) => (k === i ? { ...x, ...r } : x)) })} />
                  <FormActions><Button size="sm" variant="ghost" onClick={() => setD({ ...d, totals: d.totals.filter((_, k) => k !== i) })}>Remove</Button></FormActions>
                </div>
              </Panel>
            ))}
            {d.totals.length < 10 ? <div><Button size="sm" icon="plus" onClick={() => setD({ ...d, totals: [...d.totals, { label: '', from: d.from.map(() => ''), to: '' }] })}>Add a total</Button></div> : null}
          </div>
        </Section>
        <Section title="Group the counts and totals" description="Optional: per currency, status or region, so a difference shows where it is.">
          <Checkbox label="Group them" checked={d.group.on} onChange={() => setD({ ...d, group: { ...d.group, on: !d.group.on, from: widen(d.group.from) } })} />
          {d.group.on ? (
            <Panel>
              <div className={styles.form}>
                <div className={styles.split}>
                  <TextField label="Name" maxLength={100} value={d.group.label} onChange={(e) => setD({ ...d, group: { ...d.group, label: e.target.value } })} placeholder="Currency" />
                  <SelectField label={`In ${d.to.label || 'the new system'}`} required value={d.group.to} placeholder="Choose a field" options={toOptions()}
                    onChange={(e) => setD({ ...d, group: { ...d.group, to: e.target.value } })} />
                </div>
                <PerSide row={{ ...d.group, from: widen(d.group.from) }} sides={d.from} fields={fields} onChange={(r) => setD({ ...d, group: { ...d.group, ...r } })} />
                <TextArea label="Old codes as the new system writes them (optional)" rows={3} value={d.group.map} onChange={(e) => setD({ ...d, group: { ...d.group, map: e.target.value } })}
                  placeholder={'STG = GBP'} hint="One a line: an old system's code, then the new system's." spellCheck={false} />
              </div>
            </Panel>
          ) : null}
        </Section>
        <Section title="Fields to compare, record by record" description="For each record found in both, these should hold the same. Old codes can be mapped to the new system's.">
          <div className={styles.stack}>
            {d.compare.map((c, i) => (
              <Panel key={i}>
                <div className={styles.form}>
                  <div className={styles.split}>
                    <TextField label="Name" required maxLength={100} value={c.label} onChange={(e) => setD({ ...d, compare: d.compare.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
                    <SelectField label={`In ${d.to.label || 'the new system'}`} required value={c.to} placeholder="Choose a field" options={toOptions()}
                      onChange={(e) => setD({ ...d, compare: d.compare.map((x, k) => (k === i ? { ...x, to: e.target.value } : x)) })} />
                  </div>
                  <PerSide row={{ ...c, from: widen(c.from) }} sides={d.from} fields={fields} onChange={(r) => setD({ ...d, compare: d.compare.map((x, k) => (k === i ? { ...x, ...r } : x)) })} />
                  <div className={styles.split}>
                    <SelectField label="Compared as" value={c.as} options={AS} onChange={(e) => setD({ ...d, compare: d.compare.map((x, k) => (k === i ? { ...x, as: e.target.value as As } : x)) })} />
                    {c.as === 'number' ? (
                      <TextField label="Decimal places" type="number" min={0} max={6} value={c.places} onChange={(e) => setD({ ...d, compare: d.compare.map((x, k) => (k === i ? { ...x, places: e.target.value } : x)) })} />
                    ) : null}
                  </div>
                  <TextArea label="Old codes as the new system writes them (optional)" rows={2} value={c.map} spellCheck={false} placeholder={'O = Open\nC = Closed'}
                    onChange={(e) => setD({ ...d, compare: d.compare.map((x, k) => (k === i ? { ...x, map: e.target.value } : x)) })} />
                  <FormActions><Button size="sm" variant="ghost" onClick={() => setD({ ...d, compare: d.compare.filter((_, k) => k !== i) })}>Remove</Button></FormActions>
                </div>
              </Panel>
            ))}
            {d.compare.length < 20 ? <div><Button size="sm" icon="plus" onClick={() => setD({ ...d, compare: [...d.compare, { label: '', from: d.from.map(() => ''), to: '', as: 'text', places: '2', map: '' }] })}>Add a field to compare</Button></div> : null}
          </div>
        </Section>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" variant="primary" pending={saving} blocked={check === undefined ? create.blocked : update.blocked} disabled={!ready}>Save the check</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------- a run's report

function DifferenceValues({ runId, difference, onClose }: { runId: string; difference: Difference; onClose: () => void }) {
  const values = useQuery('readMigrationCheckDifference', { params: { runId, seq: difference.seq } });
  return (
    <Dialog open onClose={onClose} title={KIND[difference.kind].label} size="lg"
      description="Read now from each system, as you: Silo keeps no values, only which records and which fields differed.">
      <QueryView query={values} what="The records">
        {(v) => (
          <DataTable label="The records side by side" rows={[{ label: 'Key', values: v.records.map((r) => r.key) },
            ...(v.records[0]?.values ?? []).map((field, i) => ({ label: field.label, values: v.records.map((r) => r.values[i]?.value ?? null) }))]}
          rowKey={(r) => r.label} columns={[
            { id: 'field', header: 'Field', primary: true, cell: (r) => (difference.fields.includes(r.label) ? <strong>{r.label}</strong> : r.label) },
            ...v.records.map((rec, i) => ({
              id: `r${i}`, header: `${rec.label}${rec.found ? '' : ' (not found)'}`,
              cell: (r: { values: (string | null)[] }) => (rec.found ? (r.values[i] ?? <span className={styles.muted}>empty</span>) : <span className={styles.muted}>—</span>),
            })),
          ]} />
        )}
      </QueryView>
    </Dialog>
  );
}

function Differences({ run, check }: { run: Run; check: Check }) {
  const [kind, setKind] = useState<Kind | ''>('');
  const [after, setAfter] = useState<number[]>([-1]);
  const [open, setOpen] = useState<Difference | undefined>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<unknown>();
  const { api } = useData();
  const page = useQuery('listMigrationCheckDifferences', { params: { runId: run.id }, query: { after: after[after.length - 1]!, limit: 100, ...(kind === '' ? {} : { kind }) } },
    { keepPrevious: true });
  const labels = [...check.definition.from.map((s) => s.label)];
  const sideLabel = (side: number) => (side === -1 ? check.definition.to.label : labels[side] ?? 'An old system');

  /** Every difference kept, as a CSV file the person keeps: identifiers and field names, as Silo holds them. */
  async function download() {
    setSaving(true);
    setFailed(undefined);
    try {
      const rows: Difference[] = [];
      for (let at = -1; ;) {
        const r = await api.call('listMigrationCheckDifferences', { params: { runId: run.id }, query: { after: at, limit: 1000 } });
        rows.push(...r.differences);
        if (r.next === null) break;
        at = r.next;
      }
      const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
      const csv = [['What', 'System', 'Identifier', 'In the new system', 'Fields that differ'].join(','),
        ...rows.map((d) => [KIND[d.kind].label, sideLabel(d.side), d.identifier, d.matched ?? '', d.fields.join('; ')].map(cell).join(','))].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${check.name.replace(/[^\w -]+/g, '').trim() || 'migration-check'} differences.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setFailed(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="The records that differ" description={run.differencesFound > run.differencesKept
      ? `${formatNumber(run.differencesFound)} found; the first ${formatNumber(run.differencesKept)} are listed, the different first.` : 'Open one to see its values in each system.'}
      actions={<Button size="sm" icon="download" pending={saving} onClick={() => void download()}>Download as CSV</Button>}>
      {failed !== undefined ? <ErrorMessage error={failed} /> : null}
      <Toolbar>
        <SelectField label="Show" hideLabel value={kind} onChange={(e) => { setKind(e.target.value as Kind | ''); setAfter([-1]); }}
          options={[{ value: '', label: 'Every kind' }, ...(Object.keys(KIND) as Kind[]).map((k) => ({ value: k, label: KIND[k].label }))]} />
      </Toolbar>
      <QueryView query={page} what="The differences" isEmpty={(p) => p.differences.length === 0}
        empty={<EmptyState icon="success" title="None of this kind">Nothing of this kind was found.</EmptyState>}>
        {(p) => (
          <>
            <DataTable label="Differences" rows={p.differences} rowKey={(x) => String(x.seq)} columns={[
              { id: 'kind', header: 'What', width: 'md', cell: (x) => KIND[x.kind].label },
              { id: 'system', header: 'System', width: 'md', cell: (x) => sideLabel(x.side) },
              { id: 'id', header: 'Record', primary: true, cell: (x) => <button type="button" className={own.link} onClick={() => setOpen(x)}><span className={styles.mono}>{x.identifier}</span></button> },
              { id: 'fields', header: 'Fields that differ', cell: (x) => x.fields.join(', ') || '—' },
            ]} />
            <Toolbar end={(
              <span className={styles.row}>
                <Button size="sm" variant="ghost" disabled={after.length === 1} onClick={() => setAfter(after.slice(0, -1))}>Previous</Button>
                <Button size="sm" variant="ghost" disabled={p.next === null} onClick={() => p.next !== null && setAfter([...after, p.next])}>Next</Button>
              </span>
            )} />
          </>
        )}
      </QueryView>
      {open !== undefined ? <DifferenceValues runId={run.id} difference={open} onClose={() => setOpen(undefined)} /> : null}
    </Section>
  );
}

function Report({ run, check }: { run: Run; check: Check }) {
  if (run.status === 'failed') {
    return <Banner tone="danger" title="The run stopped">{run.failureCode === 'migration.connection_access_required' || run.failureCode === 'migration.field_not_readable'
      ? 'You can no longer read every system or field it compares.' : `It stopped before it finished (${run.failureCode ?? 'unknown'}). Run it again; if it stops again, raise a ticket with this code.`}</Banner>;
  }
  if (run.status === 'cancelled') return <Banner tone="info" title="The run was cancelled">Run it again when you are ready.</Banner>;
  const r = run.result;
  if (r === null) return <Loading label={runState(run).label} />;
  const n = (v: number | null) => (v === null ? '—' : formatNumber(v, 2));
  const gap = (a: number | null, b: number | null) => (a === null || b === null ? '—' : Math.abs(a - b) < 1e-9 ? 'Same' : formatNumber(b - a, 2));
  const unread = r.sides.filter((s) => !s.read.whole);
  const d = r.differences;
  return (
    <div className={styles.stack}>
      {!r.compared ? (
        <Banner tone="warn" title="Counted, but not compared record by record">
          {unread.map((s) => `${s.label}: ${why(s.read.refused)}`).join(' ')} Nothing is called missing from a system Silo could not read whole. The counts and totals below stand where they are shown.
        </Banner>
      ) : run.differencesFound === 0 ? <Banner tone="ok" title="Everything arrived">Every record arrived, once, with the same values, and nothing is in the new system from nowhere.</Banner> : null}
      <Section title="Counts and totals" description="The old systems together, against the new one.">
        <DataTable label="Counts and totals" rows={[{ label: 'Records', old: r.records.old, new: r.records.new }, ...r.totals.map((t) => ({ label: t.label, old: t.old, new: t.new }))]}
          rowKey={(x) => x.label} columns={[
            { id: 'what', header: 'What', primary: true, cell: (x) => x.label },
            { id: 'old', header: 'Old systems', align: 'end', width: 'md', cell: (x) => n(x.old) },
            { id: 'new', header: check.definition.to.label, align: 'end', width: 'md', cell: (x) => n(x.new) },
            { id: 'gap', header: 'Difference', align: 'end', width: 'md', cell: (x) => gap(x.old, x.new) },
          ]} />
      </Section>
      {r.groups !== null && check.definition.groupBy !== undefined ? (
        <Section title={`By ${check.definition.groupBy.label.toLowerCase()}`}>
          <DataTable label="Per group" rows={r.groups} rowKey={(g) => g.value ?? '(none)'} columns={[
            { id: 'value', header: check.definition.groupBy.label, primary: true, cell: (g) => g.value ?? <span className={styles.muted}>none</span> },
            { id: 'old', header: 'Records, old', align: 'end', width: 'sm', cell: (g) => n(g.old.records) },
            { id: 'new', header: 'Records, new', align: 'end', width: 'sm', cell: (g) => n(g.new.records) },
            ...r.totals.map((t, i) => ({
              id: `t${i}`, header: `${t.label}, difference`, align: 'end' as const, width: 'md' as const, cell: (g: typeof r.groups extends (infer G)[] | null ? G : never) => gap(g.old.totals[i] ?? null, g.new.totals[i] ?? null),
            })),
          ]} />
        </Section>
      ) : null}
      <Section title="Each system">
        <DataTable label="Each system" rows={r.sides} rowKey={(s) => String(s.side)} columns={[
          { id: 'system', header: 'System', primary: true, cell: (s) => s.label },
          { id: 'records', header: 'Records', align: 'end', width: 'sm', cell: (s) => n(s.counted.records) },
          { id: 'by', header: 'Counted by', width: 'sm', cell: (s) => (s.counted.by === 'source' ? 'The system' : s.counted.by === 'silo' ? 'Silo' : '—') },
          { id: 'nokey', header: 'With no key', align: 'end', width: 'sm', cell: (s) => formatNumber(s.read.withoutKey) },
          { id: 'shared', header: 'Sharing a key', align: 'end', width: 'sm', cell: (s) => formatNumber(s.read.duplicates) },
          { id: 'read', header: 'Read whole', cell: (s) => (s.read.whole ? 'Yes' : <span>No. {why(s.read.refused)}</span>) },
        ]} />
        {r.sides.some((s) => s.counted.refused !== null) ? (
          <ul className={styles.plainList}>{r.sides.filter((s) => s.counted.refused !== null).map((s) => <li key={s.side}>{s.label} could not be counted: {why(s.counted.refused)}</li>)}</ul>
        ) : null}
      </Section>
      {r.compared && run.differencesFound > 0 ? (
        <>
          <Figures label="What was found" items={[
            [KIND.only_old.label, formatNumber(d.onlyOld)], [KIND.only_new.label, formatNumber(d.onlyNew)],
            [KIND.different.label, formatNumber(d.different)], [KIND.duplicate.label, formatNumber(d.duplicate)],
          ]} />
          {d.different > 0 ? (
            <p className={styles.muted}>Arrived different, by field: {check.definition.compare.map((c, i) => `${c.label} ${formatNumber(d.byField[i] ?? 0)}`).join(', ')}.</p>
          ) : null}
          {d.onlyOld > 0 ? (
            <Banner tone="info" title={`${formatNumber(d.onlyOld)} not in ${check.definition.to.label}`}>
              Once what kept them out is put right (a field the new system refused, say), load only those, from the system they are in:{' '}
              {check.definition.from.map((side, i) => (
                <span key={i}>{i > 0 ? ', ' : ''}<Link href={hrefWith('/connect/loads/', { new: 1, missingRun: run.id, side: i }) as never}>load the missing ones from {side.label}</Link></span>
              ))}.
            </Banner>
          ) : null}
          <Differences run={run} check={check} />
        </>
      ) : null}
    </div>
  );
}

// ----------------------------------------------------------------------------- the page

function CheckPage({ checkId }: { checkId: string }) {
  const say = useToast();
  const [params, set] = useParams();
  const me = useWorkspace().session.membershipId;
  const check = useQuery('getMigrationCheck', { params: { checkId } });
  const runs = useQuery('listMigrationCheckRuns', { params: { checkId } });
  const start = useMutation('runMigrationCheck', { invalidates: ['getMigrationCheck', 'listMigrationCheckRuns', 'listMigrationChecks'] });
  const remove = useMutation('deleteMigrationCheck', { invalidates: ['listMigrationChecks'] });
  const [deleting, setDeleting] = useState(false);
  const runId = params.get('run') ?? check.data?.lastRun?.id;
  const run = useQuery('getMigrationCheckRun', runId === undefined ? null : { params: { runId } });
  const working = run.data?.status === 'queued' || run.data?.status === 'running';
  useRefreshWhile(working, () => { run.refetch(); runs.refetch(); }, 2000);
  if (check.status !== 'success') return <QueryView query={check} what="The migration check">{() => null}</QueryView>;
  const c = check.data!;
  const mine = c.createdBy === me;
  return (
    <Page title={c.name} description={systemsOf(c.definition)} crumbs={[{ label: 'Connections' }, { label: 'Migration checks', href: HREF }]}
      actions={(
        <span className={styles.row}>
          {mine ? <Button onClick={() => set({ edit: '1' })}>Change</Button> : null}
          {mine ? <Button variant="ghost" onClick={() => setDeleting(true)}>Delete</Button> : null}
          <Button variant="primary" icon="play" pending={start.pending} blocked={start.blocked} disabled={working} onClick={async () => {
            const r = await start.run({ params: { checkId } });
            if (r.ok) {
              say('Running: you are told when it finishes, and can leave this page.');
              set({ run: undefined });
            }
          }}>{working ? 'Running' : 'Run it now'}</Button>
        </span>
      )}>
      {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
      {run.data === undefined ? (
        c.lastRun === null ? (
          <EmptyState icon="play" title="Not run yet" action={<Button variant="primary" onClick={() => void start.run({ params: { checkId } })}>Run it now</Button>}>
            A run counts and adds up each system, then compares them record by record. It runs in the background: you are told when it finishes.
          </EmptyState>
        ) : <Loading label="Opening the latest run" />
      ) : (
        <>
          <Panel>
            <Properties items={[
              ['This run', <Status key="s" tone={runState(run.data).tone}>{runState(run.data).label}</Status>],
              ['Asked for', <Time key="t" value={run.data.queuedAt} exact />],
              run.data.finishedAt !== null ? ['Finished', <Time key="f" value={run.data.finishedAt} exact />] : null,
              run.data.checkVersion !== c.version ? ['Note', 'Run before the check was last changed'] : null,
            ]} />
          </Panel>
          {working ? <Loading label={runState(run.data).label} /> : <Report run={run.data} check={c} />}
        </>
      )}
      {(runs.data?.runs.length ?? 0) > 1 ? (
        <Section title="Earlier runs" description="The newest five are kept.">
          <DataTable label="Runs" rows={runs.data!.runs} rowKey={(x) => x.id} rowHref={(x) => hrefWith(HREF, { check: checkId, run: x.id })} dense columns={[
            { id: 'when', header: 'Asked for', primary: true, cell: (x) => <Time value={x.queuedAt} exact /> },
            { id: 'state', header: 'Outcome', cell: (x) => <Badge tone={runState(x).tone}>{runState(x).label}</Badge> },
          ]} />
        </Section>
      ) : null}
      {params.get('edit') === '1' && mine ? <CheckEditor check={c} onClose={() => set({ edit: undefined })} /> : null}
      <ConfirmDialog open={deleting} onClose={() => setDeleting(false)} title={`Delete ${c.name}?`} confirmLabel="Delete" tone="danger" onConfirm={async () => {
        const r = await remove.run({ params: { checkId } });
        if (r.ok) {
          say('Deleted, with its runs');
          set({ check: undefined, run: undefined });
        }
        return r;
      }}>
        <p>The check and its runs are deleted. Nothing changes in any system.</p>
      </ConfirmDialog>
    </Page>
  );
}

export function MigrationChecks() {
  const [params, set] = useParams();
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: 'Migration checks' });
  const list = useQuery('listMigrationChecks', {});
  const checkId = params.get('check');
  if (checkId !== null) return <CheckPage key={checkId} checkId={checkId} />;
  return (
    <Page title="Migration checks" crumbs={[{ label: 'Connections' }]}
      description="Whether what your old systems hold arrived in the new one, and arrived right: counts and totals on both sides, then record by record."
      actions={<Button variant="primary" icon="plus" onClick={() => set({ new: '1' })}>New migration check</Button>}>
      <QueryView query={list} what="Migration checks" isEmpty={(d) => d.checks.length === 0}
        empty={(
          <EmptyState icon="success" title="No migration checks yet" action={<Button variant="primary" onClick={() => set({ new: '1' })}>New migration check</Button>}>
            Moving records from one system into another, after a merger or a change of system? Name the old systems and the new one, and Silo checks
            that every record arrived, once, with the same values.
          </EmptyState>
        )}>
        {(d) => (
          <DataTable label="Migration checks" rows={d.checks} rowKey={(c) => c.id} rowHref={(c) => hrefWith(HREF, { check: c.id })} columns={[
            { id: 'name', header: 'Check', primary: true, sortValue: (c) => c.name, cell: (c) => c.name },
            { id: 'systems', header: 'Systems', cell: (c) => systemsOf(c.definition) },
            { id: 'last', header: 'Last run', width: 'md', cell: (c) => (c.lastRun === null ? <span className={styles.muted}>Not run yet</span>
              : <Badge tone={runState(c.lastRun).tone}>{runState(c.lastRun).label}</Badge>) },
            { id: 'when', header: 'When', width: 'sm', sortValue: (c) => c.lastRun?.queuedAt ?? '', cell: (c) => (c.lastRun === null ? '—' : <Time value={c.lastRun.queuedAt} />) },
          ]} />
        )}
      </QueryView>
      {params.get('new') === '1' ? <CheckEditor onClose={() => set({ new: undefined })} /> : null}
    </Page>
  );
}
