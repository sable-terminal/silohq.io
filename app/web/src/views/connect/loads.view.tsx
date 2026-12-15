'use client';

// Bulk loads (D438; docs/siloMigrationProgramme.doc.md): one system's records into another's. A person names where the
// records come from and go, how each field of the new record is filled, sees the first few as they would be written,
// and asks for it; Silo counts it and it waits for approval as one write of all its records; approved, they start it,
// and it runs in the background a page at a time, keeping where it got, the records it could not write, and the
// migration check it names. ENG-558: a load of only what a check found missing, asked for from the check's report.
// ENG-557: what a load created, withdrawn (deleted from the new system) by a load of its own, approved and started as any.

import Link from 'next/link';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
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
import { formatNumber } from '../../utils/format.util.ts';
import { approvalHref } from '../../navigation/links.navigation.ts';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './connect.view.module.css';
import own from './migration.view.module.css';

type Load = Output<'getBulkLoad'>;
type Definition = Input<'createBulkLoad'>['body']['definition'];
type Outcome = Output<'listBulkLoadOutcomes'>['outcomes'][number];

const HREF = '/connect/loads/';

const STATE: Record<Load['status'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral' }> = {
  counting: { label: 'Counting', tone: 'info' }, awaiting_approval: { label: 'Waiting for approval', tone: 'warn' }, approved: { label: 'Approved: ready to start', tone: 'info' },
  running: { label: 'Loading', tone: 'info' }, completed: { label: 'Done', tone: 'ok' }, failed: { label: 'Stopped', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' }, rejected: { label: 'Rejected', tone: 'neutral' },
};

const VIA: Record<Load['via'], string> = {
  batch: 'many records to a request, through its bulk interface', job: 'by import jobs it runs itself', writes: 'one record at a time, through its ordinary writes',
};

/** Why a load stopped, in plain words, and whether carrying on helps. */
function stoppedWhy(code: string | null): string {
  if (code === 'jobs.session_ended') return 'Your session ended while it ran. Carry on: it continues from where it got, sending nothing twice.';
  if (code === 'jobs.interrupted' || code === 'jobs.lost') return 'Silo stopped while it ran. Carry on: it continues from where it got.';
  if (code === 'write.not_enabled') return 'The new system no longer takes writes from Silo: its write test must pass again before the load carries on.';
  if (code === 'load.job_timed_out') return 'The new system\'s import job did not finish in time. Its records are listed as unknown: check them in the new system.';
  if (code === 'load.key_shared_too_widely') return 'Too many records share one key to read them in order: choose a key that tells them apart.';
  return `It stopped before it finished (${code ?? 'unknown'}). Carry on to try again from where it got; if it stops again, raise a ticket with this code.`;
}

const isWorking = (l: Load) => l.status === 'counting' || l.status === 'running' || l.status === 'awaiting_approval' || l.status === 'approved';

// ----------------------------------------------------------------------------- the form

type Fill = 'empty' | 'from' | 'value' | 'template';
interface FieldFill { fill: Fill; from: string; value: string; template: string; map: string }
interface Draft {
  name: string;
  from: { label: string; connectionId: string; object: string; key: string };
  to: { label: string; connectionId: string; object: string };
  operation: 'create' | 'upsert';
  fills: Record<string, FieldFill>;
  checkId: string;
  /** ENG-558: only what this check run found in the source and not the target. */
  missingRun: string;
  /** ENG-559: a record already in the new system as the same thing (through the organisation model): updated, left, or created anyway. */
  match: '' | 'update' | 'skip';
}

const emptyFill = (): FieldFill => ({ fill: 'empty', from: '', value: '', template: '', map: '' });
const mapOf = (text: string): Record<string, string> => Object.fromEntries(text.split('\n').map((l) => l.split('=')).filter((p) => p.length === 2 && p[0]!.trim() !== '')
  .map(([k, v]) => [k!.trim(), v!.trim()]));

function definitionOf(d: Draft): Definition {
  return {
    from: { label: d.from.label.trim(), connectionId: d.from.connectionId, object: d.from.object, key: d.from.key, ...(d.missingRun === '' ? {} : { missing: { checkRunId: d.missingRun } }) },
    to: { label: d.to.label.trim(), connectionId: d.to.connectionId, object: d.to.object },
    operation: d.operation,
    ...(d.match !== '' && d.operation === 'create' ? { match: { found: d.match } } : {}),
    mapping: Object.entries(d.fills).filter(([, f]) => f.fill !== 'empty').map(([to, f]) => ({
      to, ...(f.fill === 'from' ? { from: f.from } : f.fill === 'template' ? { template: f.template } : { value: f.value }),
      ...(f.fill === 'from' || f.fill === 'template' ? { map: mapOf(f.map) } : {}),
    })),
    ...(d.checkId === '' ? {} : { checkId: d.checkId }),
  };
}

/** A connection's objects and an object's fields, as its connector's setup lists them. */
function useObjects(connectionId: string, object: string) {
  const connections = useQuery('listConnections', { query: { limit: 500 } }, { staleMs: 60_000 });
  const connection = connections.data?.connections.find((c) => c.id === connectionId);
  const setup = useQuery('getConnectorSetup', connection === undefined ? null : { params: { connectorId: connection.connectorId }, query: { manifestId: connection.manifestId } },
    { staleMs: 60_000 });
  const objects = setup.data?.objects ?? [];
  const chosen = objects.find((o) => o.name === object);
  return {
    connections: (connections.data?.connections ?? []).filter((c) => c.status === 'active'), connection, objects, fields: chosen?.fields ?? [], identifier: chosen?.identifier ?? [],
  };
}

function LoadEditor({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const [params, set] = useParams();
  const create = useMutation('createBulkLoad', { invalidates: ['listBulkLoads'] });
  const preview = useMutation('previewBulkLoad');
  const checks = useQuery('listMigrationChecks', {}, { staleMs: 60_000 });
  const [d, setD] = useState<Draft>({
    name: '', from: { label: 'Old system', connectionId: '', object: '', key: '' }, to: { label: 'New system', connectionId: '', object: '' }, operation: 'create', fills: {}, checkId: '',
    missingRun: '', match: '',
  });
  // ENG-558: asked from a check's report, the load takes what its run found missing: from that system, into the new one.
  const missingRun = params.get('missingRun');
  const side = Number(params.get('side') ?? '0');
  const run = useQuery('getMigrationCheckRun', missingRun === null ? null : { params: { runId: missingRun } });
  const check = useQuery('getMigrationCheck', run.data === undefined ? null : { params: { checkId: run.data.checkId } });
  useEffect(() => {
    const c = check.data;
    const old = c?.definition.from[side];
    if (c === undefined || old === undefined || missingRun === null) return;
    setD((x) => (x.missingRun !== '' ? x : {
      ...x, name: x.name || `What ${c.name} found missing from ${old.label}`,
      from: { label: old.label, connectionId: old.connectionId, object: old.object, key: old.key },
      to: { label: c.definition.to.label, connectionId: c.definition.to.connectionId, object: c.definition.to.object }, checkId: c.id, missingRun,
    }));
  }, [check.data, side, missingRun]);
  const from = useObjects(d.from.connectionId, d.from.object);
  const to = useObjects(d.to.connectionId, d.to.object);
  const sourceFields = from.fields.map((f) => ({ value: f.name, label: f.name }));
  const fillOf = (field: string) => d.fills[field] ?? emptyFill();
  const setFill = (field: string, f: Partial<FieldFill>) => setD({ ...d, fills: { ...d.fills, [field]: { ...fillOf(field), ...f } } });
  const filled = Object.values(d.fills).filter((f) => f.fill !== 'empty' && (f.fill !== 'from' || f.from !== '') && (f.fill !== 'template' || f.template.trim() !== ''));
  const ready = d.name.trim() !== '' && d.from.object !== '' && d.from.key !== '' && d.to.object !== '' && filled.length > 0;

  /** The fields of the new record filled from the old one's of the same name, where both have one: a start the person changes. */
  const matchByName = () => {
    const names = new Set(from.fields.map((f) => f.name));
    const fills = { ...d.fills };
    for (const f of to.fields) if (names.has(f.name) && !to.identifier.includes(f.name) && (fills[f.name]?.fill ?? 'empty') === 'empty') fills[f.name] = { ...emptyFill(), fill: 'from', from: f.name };
    setD({ ...d, fills });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await create.run({ body: { name: d.name.trim(), definition: definitionOf(d) } });
    if (r.ok) {
      say('Asked for. Silo counts it, then it waits for approval: you are told on its page.');
      // One change of the address: the form closes (new) as its load opens; closing it separately would undo the load.
      set({ load: r.data.id, new: undefined, missingRun: undefined, side: undefined });
    }
  };

  return (
    <Dialog open onClose={onClose} title="New bulk load" size="xl" busy={create.pending}
      description="Name where the records come from and go, and how each field of the new record is filled. Silo counts them, then the load waits for approval as one write of all of them.">
      <form onSubmit={submit} className={styles.form}>
        <TextField label="Name" required maxLength={200} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Customers into the new ERP" />
        {d.missingRun !== '' && check.data !== undefined ? (
          <Banner tone="info" title="Only what the check found missing"
            action={<Button size="sm" variant="ghost" onClick={() => setD({ ...d, missingRun: '' })}>Load every record instead</Button>}>
            The records {check.data.name} found in {d.from.label} and not in {d.to.label}{run.data?.finishedAt ? <>, on its run <Time value={run.data.finishedAt} /></> : null}.
            They are read by their identifiers, within any filters, and the check runs again when the load ends.
            {run.data !== undefined && run.data.differencesFound > run.data.differencesKept ? ' The check kept only some of what it found: run it again after this load to find the rest.' : ''}
          </Banner>
        ) : null}
        {missingRun !== null && (run.status === 'error' || check.status === 'error') ? <ErrorMessage error={run.error ?? check.error} /> : null}
        <Section title="From" description="The system the records are read from, in order of a key, a page at a time.">
          <Panel>
            <div className={styles.form}>
              <div className={styles.split}>
                <SelectField label="Connection" required value={d.from.connectionId} placeholder="Choose a connection"
                  options={from.connections.map((c) => ({ value: c.id, label: `${c.name} (${c.provider})` }))}
                  onChange={(e) => setD({ ...d, missingRun: '', from: { ...d.from, connectionId: e.target.value, object: '', key: '', label: from.connections.find((c) => c.id === e.target.value)?.name ?? d.from.label } })} />
                <SelectField label="Records" required value={d.from.object} placeholder={d.from.connectionId === '' ? 'Choose a connection first' : 'Choose what to load'}
                  options={from.objects.map((o) => ({ value: o.name, label: o.label ?? o.name }))} onChange={(e) => setD({ ...d, missingRun: '', from: { ...d.from, object: e.target.value, key: '' } })} />
              </div>
              <SelectField label="Read in order of" required value={d.from.key} placeholder="Choose a field" options={sourceFields}
                hint="A field every record has, such as its number: the load keeps the last one it sent, so it can carry on from there." onChange={(e) => setD({ ...d, from: { ...d.from, key: e.target.value } })} />
            </div>
          </Panel>
        </Section>
        <Section title="Into" description="The system the records are written to. It must have passed its write test.">
          <Panel>
            <div className={styles.form}>
              <div className={styles.split}>
                <SelectField label="Connection" required value={d.to.connectionId} placeholder="Choose a connection"
                  options={to.connections.filter((c) => c.id !== d.from.connectionId).map((c) => ({ value: c.id, label: `${c.name} (${c.provider})${c.writesEnabled ? '' : ', not taking writes yet'}` }))}
                  onChange={(e) => setD({ ...d, to: { ...d.to, connectionId: e.target.value, object: '', label: to.connections.find((c) => c.id === e.target.value)?.name ?? d.to.label }, fills: {} })} />
                <SelectField label="Records" required value={d.to.object} placeholder={d.to.connectionId === '' ? 'Choose a connection first' : 'Choose what to write'}
                  options={to.objects.filter((o) => o.writes.includes('create')).map((o) => ({ value: o.name, label: o.label ?? o.name }))}
                  onChange={(e) => setD({ ...d, to: { ...d.to, object: e.target.value }, fills: {} })} />
              </div>
              <SelectField label="Each record is" value={d.operation} onChange={(e) => setD({ ...d, operation: e.target.value as Draft['operation'] })}
                options={[{ value: 'create', label: 'Created as new' }, { value: 'upsert', label: 'Created, or updated where its identifier is already there' }]} />
              {d.operation === 'create' ? (
                <SelectField label="If it is already in the new system" value={d.match} onChange={(e) => setD({ ...d, match: e.target.value as Draft['match'] })}
                  hint="Silo finds the same thing through your organisation model (an object type that holds both systems' records, by its match keys), as Explore does."
                  options={[{ value: '', label: 'Created anyway' }, { value: 'update', label: 'Updated there' }, { value: 'skip', label: 'Left as it is' }]} />
              ) : null}
            </div>
          </Panel>
        </Section>
        {to.fields.length > 0 ? (
          <Section title="Each field of the new record" description="From a field of the old record, a fixed value, or a pattern of the old record's fields in braces, such as A-{cust_no}."
            actions={from.fields.length > 0 ? <Button size="sm" onClick={matchByName}>Fill those with the same name</Button> : undefined}>
            <div className={styles.stack}>
              {to.fields.map((f) => {
                const fill = fillOf(f.name);
                return (
                  <div key={f.name} className={own.perSide}>
                    <SelectField label={f.name} value={fill.fill} onChange={(e) => setFill(f.name, { fill: e.target.value as Fill })}
                      options={[{ value: 'empty', label: 'Left empty' }, { value: 'from', label: 'From a field' }, { value: 'value', label: 'A fixed value' }, { value: 'template', label: 'A pattern' }]} />
                    {fill.fill === 'from' ? <SelectField label="Field" value={fill.from} placeholder="Choose a field" options={sourceFields} onChange={(e) => setFill(f.name, { from: e.target.value })} /> : null}
                    {fill.fill === 'value' ? <TextField label="Value" value={fill.value} onChange={(e) => setFill(f.name, { value: e.target.value })} /> : null}
                    {fill.fill === 'template' ? <TextField label="Pattern" value={fill.template} spellCheck={false} placeholder="A-{cust_no}" onChange={(e) => setFill(f.name, { template: e.target.value })} /> : null}
                    {fill.fill === 'from' || fill.fill === 'template' ? (
                      <TextArea label="Old codes as the new system writes them (optional)" rows={2} spellCheck={false} placeholder="O = Open" value={fill.map}
                        onChange={(e) => setFill(f.name, { map: e.target.value })} />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Section>
        ) : null}
        <SelectField label="Then check it with (optional)" value={d.checkId} onChange={(e) => setD({ ...d, checkId: e.target.value })} placeholder="No check"
          options={(checks.data?.checks ?? []).map((c) => ({ value: c.id, label: c.name }))} hint="A migration check run when the load ends, to show what arrived." />
        {preview.data !== undefined ? (
          <Section title="The first records, as they would be written" description={`Nothing is written. It writes ${VIA[preview.data.via]}.`}>
            <DataTable label="Preview" rows={preview.data.records} rowKey={(r) => r.identifier} dense columns={[
              { id: 'id', header: 'From record', primary: true, cell: (r) => <span className={styles.mono}>{r.identifier}</span> },
              ...Object.keys(preview.data.records[0]?.values ?? {}).map((k) => ({ id: k, header: k, cell: (r: { values: Record<string, unknown> }) => String(r.values[k] ?? '') })),
            ]} />
          </Section>
        ) : null}
        {preview.error !== undefined ? <ErrorMessage error={preview.error} /> : null}
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={create.pending}>Cancel</Button>
          <Button disabled={!ready} pending={preview.pending} onClick={() => void preview.run({ body: { definition: definitionOf(d) } })}>Preview the first records</Button>
          <Button type="submit" variant="primary" pending={create.pending} blocked={create.blocked} disabled={!ready}>Ask for the load</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------- a load

function Outcomes({ load }: { load: Load }) {
  const [kind, setKind] = useState<'' | 'failed' | 'unknown'>('');
  const [after, setAfter] = useState<number[]>([-1]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<unknown>();
  const { api } = useData();
  const page = useQuery('listBulkLoadOutcomes', { params: { loadId: load.id }, query: { after: after[after.length - 1]!, limit: 100, ...(kind === '' ? {} : { outcome: kind }) } },
    { keepPrevious: true });

  async function download() {
    setSaving(true);
    setFailed(undefined);
    try {
      const rows: Outcome[] = [];
      for (let at = -1; ;) {
        const r = await api.call('listBulkLoadOutcomes', { params: { loadId: load.id }, query: { after: at, limit: 1000 } });
        rows.push(...r.outcomes);
        if (r.next === null) break;
        at = r.next;
      }
      const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
      const csv = [['Outcome', 'Record', 'Reason'].join(','), ...rows.map((o) => [o.outcome === 'failed' ? 'Failed' : 'Unknown', o.identifier, o.reason ?? ''].map(cell).join(','))].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${load.name.replace(/[^\w -]+/g, '').trim() || 'bulk-load'} not written.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setFailed(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title={load.withdraws !== null ? 'Records not deleted for certain' : 'Records not written for certain'}
      description={`Failed with the new system's reason, or unknown where it never said. ${load.outcomesKept < load.progress.failed + load.progress.unknown ? `The first ${formatNumber(load.outcomesKept)} are kept.` : ''}`}
      actions={<Button size="sm" icon="download" pending={saving} onClick={() => void download()}>Download as CSV</Button>}>
      {failed !== undefined ? <ErrorMessage error={failed} /> : null}
      <Toolbar>
        <SelectField label="Show" hideLabel value={kind} onChange={(e) => { setKind(e.target.value as '' | 'failed' | 'unknown'); setAfter([-1]); }}
          options={[{ value: '', label: 'Both' }, { value: 'failed', label: 'Failed' }, { value: 'unknown', label: 'Unknown' }]} />
      </Toolbar>
      <QueryView query={page} what="The records" isEmpty={(p) => p.outcomes.length === 0} empty={<EmptyState icon="success" title="None">Every record of this kind was written.</EmptyState>}>
        {(p) => (
          <>
            <DataTable label="Records not written" rows={p.outcomes} rowKey={(o) => String(o.seq)} columns={[
              { id: 'record', header: `Record in ${load.withdraws !== null ? load.definition.to.label : load.definition.from.label}`, primary: true, cell: (o) => <span className={styles.mono}>{o.identifier}</span> },
              { id: 'outcome', header: 'Outcome', width: 'sm', cell: (o) => (o.outcome === 'failed' ? <Badge tone="danger">Failed</Badge> : <Badge tone="warn">Unknown</Badge>) },
              { id: 'reason', header: 'Why', cell: (o) => o.reason ?? (o.outcome === 'unknown' ? 'The new system did not say whether it was written' : '—') },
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
    </Section>
  );
}

function LoadPage({ loadId }: { loadId: string }) {
  const say = useToast();
  const [, set] = useParams();
  const me = useWorkspace().session.membershipId;
  const load = useQuery('getBulkLoad', { params: { loadId } });
  const start = useMutation('startBulkLoad', { invalidates: ['getBulkLoad', 'listBulkLoads'] });
  const cancel = useMutation('cancelBulkLoad', { invalidates: ['getBulkLoad', 'listBulkLoads'] });
  const withdraw = useMutation('withdrawBulkLoad', { invalidates: ['getBulkLoad', 'listBulkLoads'] });
  const [stopping, setStopping] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  useRefreshWhile(load.data !== undefined && isWorking(load.data), load.refetch, 2000);
  if (load.status !== 'success') return <QueryView query={load} what="The bulk load">{() => null}</QueryView>;
  const l = load.data!;
  const mine = l.requestedBy === me;
  const p = l.progress;
  const total = l.recordsCounted;
  // ENG-557: a withdrawal deletes what its load created; said in its own words throughout.
  const out = l.withdraws !== null;
  const written = out ? 'Deleted' : 'Written';
  const withdrawable = !out && l.definition.operation === 'create' && l.created > 0 && l.withdrawal === null && ['completed', 'cancelled', 'failed'].includes(l.status);
  return (
    <Page title={l.name} crumbs={[{ label: 'Connections' }, { label: 'Bulk loads', href: HREF }]}
      description={out ? <>Deletes from {l.definition.to.label} what <Link href={hrefWith(HREF, { load: l.withdraws! }) as never}>its load</Link> created there</> : `${l.definition.from.label} into ${l.definition.to.label}`}
      actions={(
        <span className={styles.row}>
          {mine && ['counting', 'awaiting_approval', 'approved', 'running'].includes(l.status) ? <Button variant="ghost" onClick={() => setStopping(true)}>Stop</Button> : null}
          {withdrawable ? <Button variant="ghost" icon="undo" onClick={() => setWithdrawing(true)}>Withdraw what it created</Button> : null}
          {(l.status === 'approved' || (l.status === 'failed' && l.approvalChainId !== null)) && l.withdrawal === null ? (
            <Button variant="primary" icon="play" pending={start.pending} blocked={start.blocked} onClick={async () => {
              const r = await start.run({ params: { loadId } });
              if (r.ok) say('Started: it runs in the background, and you can leave this page.');
            }}>{l.status === 'failed' ? 'Carry on' : out ? 'Start the withdrawal' : 'Start the load'}</Button>
          ) : null}
        </span>
      )}>
      {l.withdrawal !== null ? (
        <Banner tone={l.withdrawal.status === 'completed' ? 'ok' : 'info'} title={l.withdrawal.status === 'completed' ? 'Withdrawn' : 'Being withdrawn'}>
          {l.withdrawal.status === 'completed' ? `What it created was deleted from ${l.definition.to.label}.` : `What it created is being deleted from ${l.definition.to.label}, once approved.`}{' '}
          <Link href={hrefWith(HREF, { load: l.withdrawal.id }) as never}>Open the withdrawal</Link>
        </Banner>
      ) : null}
      {withdraw.error !== undefined ? <ErrorMessage error={withdraw.error} /> : null}
      {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
      {l.status === 'counting' ? <Loading label="Counting the records" /> : null}
      {l.status === 'awaiting_approval' ? (
        <Banner tone="info" title="Waiting for approval">
          {formatNumber(total)} records, approved as one write. {l.approvalChainId !== null ? <Link href={approvalHref(l.approvalChainId)}>Open its approval</Link> : null}
        </Banner>
      ) : null}
      {l.status === 'approved' ? <Banner tone="info" title="Approved">Start it when you are ready: it runs in the background, a page of records at a time.</Banner> : null}
      {l.status === 'failed' ? <Banner tone="danger" title="It stopped">{stoppedWhy(l.failureCode)}</Banner> : null}
      {l.status === 'rejected' ? <Banner tone="info" title="Rejected">Its approvers rejected it, or its approval expired. Nothing was written.</Banner> : null}
      {l.status === 'cancelled' ? <Banner tone="info" title="Cancelled">{p.sent > 0 ? `What it ${out ? 'deleted' : 'wrote'} before it stopped stays ${out ? 'deleted' : 'written'}: ${formatNumber(p.applied)} records.` : out ? 'Nothing was deleted.' : 'Nothing was written.'}</Banner> : null}
      {l.status === 'completed' ? (
        <Banner tone={p.failed + p.unknown === 0 ? 'ok' : 'warn'}
          title={p.failed + p.unknown === 0 ? (out ? 'Every record was withdrawn' : 'Every record was written') : (out ? 'Done, with records not deleted' : 'Done, with records not written')}>
          {formatNumber(p.applied)} {written.toLowerCase()}{p.failed > 0 ? `, ${formatNumber(p.failed)} failed` : ''}{p.unknown > 0 ? `, ${formatNumber(p.unknown)} unknown` : ''}.
          {l.matched !== null && l.matched.updated > 0 ? ` ${formatNumber(l.matched.updated)} of them were already there, and updated.` : ''}
          {l.matched !== null && l.matched.skipped > 0 ? ` ${formatNumber(l.matched.skipped)} were already there, and left as they were.` : ''}
          {l.checkRunId !== null && l.definition.checkId !== undefined ? <> <Link href={hrefWith('/connect/migration/', { check: l.definition.checkId, run: l.checkRunId })}>See what arrived</Link></> : null}
        </Banner>
      ) : null}
      <Figures label="Where it has got" items={[
        ['Records', total === null ? '—' : formatNumber(total)], [written, formatNumber(p.applied)], ['Failed', formatNumber(p.failed)], ['Unknown', formatNumber(p.unknown)],
        ...(l.missing !== null && l.missing.gone > 0 ? [['No longer there', formatNumber(l.missing.gone)] as [string, string]] : []),
        ...(l.matched !== null ? [[l.definition.match?.found === 'skip' ? 'Already there, left' : 'Already there, updated',
          formatNumber(l.definition.match?.found === 'skip' ? l.matched.skipped : l.matched.updated)] as [string, string]] : []),
      ]} />
      {l.missing !== null && l.missing.gone > 0 ? (
        <p className={styles.muted}>{formatNumber(l.missing.gone)} of the records the check found missing are no longer in {l.definition.from.label}, or its filters leave them out: they were not loaded.</p>
      ) : null}
      {l.missing?.partial === true ? <Banner tone="warn" title="Some missing records were not listed">The check kept only some of what it found. Run it again after this load to find the rest.</Banner> : null}
      {l.status === 'running' ? <Loading label={out ? `Withdrawing: ${formatNumber(p.sent)} of ${formatNumber(total)} deleted`
        : l.stage === 'matching' ? `Reading what is already in ${l.definition.to.label}, to find the same things there` : `Loading: ${formatNumber(p.sent)} of ${formatNumber(total)} sent`} /> : null}
      <Panel>
        <Properties items={[
          ...(out ? [['From', `${l.definition.to.label}: each record its load created there`] as [string, string]] : [
            ['From', l.definition.from.missing !== undefined ? `${l.definition.from.label}: only the records its check found missing` : `${l.definition.from.label}, in order of ${l.definition.from.key}`] as [string, string],
            ['Into', `${l.definition.to.label}, ${VIA[l.via]}`] as [string, string],
          ]),
          ['Each record', out ? `Deleted from ${l.definition.to.label}, one at a time through its own delete` : l.definition.operation === 'upsert' ? 'Created, or updated where it is already there' : 'Created as new'],
          ...(l.definition.match !== undefined && !out ? [['Already in the new system', `Found through the organisation model, and ${l.definition.match.found === 'update' ? 'updated there' : 'left as it is'}`] as [string, string]] : []),
          ['Asked for', <Time key="c" value={l.createdAt} exact />], l.finishedAt !== null ? ['Finished', <Time key="f" value={l.finishedAt} exact />] : null,
        ]} />
      </Panel>
      {p.failed + p.unknown > 0 ? <Outcomes load={l} /> : null}
      <ConfirmDialog open={withdrawing} onClose={() => setWithdrawing(false)} title={`Withdraw what ${l.name} created?`} confirmLabel="Ask to withdraw it" tone="danger"
        onConfirm={async () => {
          const r = await withdraw.run({ params: { loadId } });
          if (r.ok) {
            say('Asked for. Silo counts what it created, then the withdrawal waits for approval.');
            set({ load: r.data.id });
          }
          return r;
        }}>
        <p>
          Each of the {formatNumber(l.created)} records it created in {l.definition.to.label} is deleted there, however it has changed since, through{' '}
          {l.definition.to.label}&apos;s own delete. It is approved as one write, as the load was, and started by a person; nothing is deleted before then.
          {l.matched !== null && l.matched.updated > 0 ? ` The ${formatNumber(l.matched.updated)} it found already there and updated are not deleted, and stay as updated.` : ''}
        </p>
      </ConfirmDialog>
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} title={`Stop ${l.name}?`} confirmLabel="Stop it" tone="danger" onConfirm={async () => {
        const r = await cancel.run({ params: { loadId } });
        if (r.ok) say(r.data.status === 'cancelled' ? 'Stopped' : 'Stopping at the end of the page it is writing');
        return r;
      }}>
        <p>{l.status === 'running' ? 'It stops at the end of the page it is writing. What it wrote stays in the new system.' : 'Nothing has been written; it will not be.'}</p>
      </ConfirmDialog>
    </Page>
  );
}

export function BulkLoads() {
  const [params, set] = useParams();
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: 'Bulk loads' });
  const list = useQuery('listBulkLoads', {});
  const working = useMemo(() => (list.data?.loads ?? []).some(isWorking), [list.data]);
  useRefreshWhile(working, list.refetch, 5000);
  const loadId = params.get('load');
  if (loadId !== null) return <LoadPage key={loadId} loadId={loadId} />;
  return (
    <Page title="Bulk loads" crumbs={[{ label: 'Connections' }]}
      description="Move one system's records into another's, thousands or millions at a time: approved once, run in the background, every record not written kept."
      actions={<Button variant="primary" icon="plus" onClick={() => set({ new: '1' })}>New bulk load</Button>}>
      <QueryView query={list} what="Bulk loads" isEmpty={(d) => d.loads.length === 0}
        empty={(
          <EmptyState icon="upload" title="No bulk loads yet" action={<Button variant="primary" onClick={() => set({ new: '1' })}>New bulk load</Button>}>
            Moving records into a new system, after a merger or a change of system? Name where they come from and go, and how each field is filled.
          </EmptyState>
        )}>
        {(d) => (
          <DataTable label="Bulk loads" rows={d.loads} rowKey={(l) => l.id} rowHref={(l) => hrefWith(HREF, { load: l.id })} columns={[
            { id: 'name', header: 'Load', primary: true, sortValue: (l) => l.name, cell: (l) => l.name },
            { id: 'systems', header: 'From and into', cell: (l) => `${l.definition.from.label} into ${l.definition.to.label}` },
            { id: 'state', header: 'Where it is', width: 'md', cell: (l) => <Badge tone={STATE[l.status].tone}>{STATE[l.status].label}</Badge> },
            { id: 'done', header: 'Written', width: 'sm', align: 'end', cell: (l) => (l.recordsCounted === null ? '—' : `${formatNumber(l.progress.applied)} of ${formatNumber(l.recordsCounted)}`) },
            { id: 'when', header: 'Asked for', width: 'sm', sortValue: (l) => l.createdAt, cell: (l) => <Time value={l.createdAt} /> },
          ]} />
        )}
      </QueryView>
      {params.get('new') === '1' ? <LoadEditor onClose={() => set({ new: undefined, missingRun: undefined, side: undefined })} /> : null}
    </Page>
  );
}

