'use client';

// The Warehouse (spec 69.10 to 69.16): a copy of the whole business as Silo maps it (ENG-680: it
// follows the C.H.A.O.S map as systems are connected and Silo learns), kept in step with its systems,
// for analysis in the tools people already use. Made with only a purpose, a retention and where it is
// kept; set up step by step (a failed step resumed); synced;
// opened to named Google identities for SQL (each grant revocable, ended for anyone whose marked
// data it would show); exported with its schema and lineage; reconciled against its systems;
// handed over to the organisation's own project, which ends Silo's part; and holding the Action
// ledger on request. D326: kept instead in a schema of the organisation's own database or
// warehouse, chosen when it is made; then SQL access, export and hand-over are theirs, in their store.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { isApiError } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, RadioGroup, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, ErrorState, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import styles from './siloes.view.module.css';
import { StoreChooser, type StoreChoice } from './store.view.tsx';
import { Tutorial } from '../tutorial.view.tsx';
import { ExportButton, Exports } from './dataSiloExport.view.tsx';

type Warehouse = Output<'getWarehouse'>;
type Mode = 'off' | 'references' | 'values';
const STATUS: Record<Warehouse['status'], { label: string; tone: 'ok' | 'info' | 'danger' | 'neutral' | 'warn' }> = {
  provisioning: { label: 'Being set up', tone: 'info' }, backfilling: { label: 'Copying', tone: 'info' }, active: { label: 'In step', tone: 'ok' },
  failed: { label: 'Stopped', tone: 'danger' }, handed_over: { label: 'Handed over', tone: 'neutral' }, purged: { label: 'Wiped', tone: 'neutral' },
};

/** Where this cell lets a Warehouse be kept, in words (ENG-670): a Data Silo, Silo-managed BigQuery, the organisation's own. */
function whereWords(stores: { onSiteOnly: boolean; siloWarehouse: boolean; dataSilo: boolean } | undefined): string {
  if (stores === undefined) return 'where you choose';
  const own = stores.onSiteOnly ? 'your own database on site' : 'your own database or warehouse';
  const silo = [...(stores.dataSilo ? ['a Data Silo'] : []), ...(stores.siloWarehouse ? ['Silo-managed BigQuery'] : [])];
  return silo.length === 0 ? `in ${own}` : `in ${silo.join(', ')} or ${own}`;
}

export function WarehousePage() {
  const read = useQuery('getWarehouse', {});
  // ENG-593: where this cell keeps a Warehouse (the sovereign build: only the organisation's own store, on site).
  const stores = useQuery('getSiloesSetting', {}, { staleMs: 60_000 }).data?.stores;
  useRefreshWhile(read.data?.status === 'provisioning' || read.data?.status === 'backfilling', read.refetch, 5000);
  usePageContext({ scope: { kind: 'page', page: 'siloes' }, scopeLabel: 'Warehouse' });
  const absent = read.error !== undefined && isApiError(read.error) && read.error.code === 'warehouse.not_found';
  return (
    <Page title="Warehouse" description={`Your whole business as Silo maps it, kept in step with its systems, ${whereWords(stores)}, for analysis in the tools you already use.`}
      crumbs={[{ label: 'Siloes', href: '/siloes/overview/' }]}>
      {absent ? <CreateWarehouse /> : read.data === undefined ? (read.status === 'error' ? <ErrorState error={read.error} what="The Warehouse" onRetry={read.refetch} /> : <Loading label="Reading the Warehouse" />)
        : <WarehouseBody w={read.data} />}
    </Page>
  );
}

function CreateWarehouse() {
  const say = useToast();
  const create = useMutation('createWarehouse', { invalidates: ['getWarehouse', 'listSiloes'] });
  const [purpose, setPurpose] = useState('');
  const [retention, setRetention] = useState('365');
  const [store, setStore] = useState<StoreChoice>({ keptIn: undefined, storeAcknowledged: undefined, ready: true });
  // D326: kept in a schema of the organisation's own database or warehouse, or in Silo's BigQuery.
  const keptRows = store.keptIn?.rows !== undefined && !('lake' in store.keptIn.rows) ? store.keptIn.rows : undefined;
  return (
    <div className={styles.stack} data-grow-host="">
      <Tutorial of="siloes.warehouse" icon="table" title="No Warehouse yet">It keeps your whole business as Silo maps it, and follows as you connect systems.</Tutorial>
      <form className={styles.form} aria-label="Create the Warehouse" data-setup-keep="" onSubmit={async (e) => {
        e.preventDefault();
        const r = await create.run({ body: {
          purpose: purpose.trim(), retentionDays: Math.max(1, Math.min(3650, Number(retention) || 365)),
          ...(keptRows === undefined ? {} : { keptIn: keptRows, storeAcknowledged: store.storeAcknowledged }),
          ...(store.dataSilo === true ? { dataSilo: true as const } : {}),
        } });
        if (r.ok) say('Being set up: each step shows here as it completes');
      }}>
        <TextArea label="What it is for" required rows={2} maxLength={500} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
        <TextField label="Keep for (days)" type="number" min={1} max={3650} value={retention} onChange={(e) => setRetention(e.target.value)} />
        <p className={styles.muted}>
          It copies every kind of record Silo has mapped from your systems, with all its details, and the links Silo has proven
          between them. When you connect a system or Silo learns more, it follows. Who may see what stays as it is.
        </p>
        <StoreChooser needs="warehouse" onChange={setStore} />
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button type="submit" variant="primary" pending={create.pending} blocked={create.blocked} disabled={purpose.trim() === '' || !store.ready}>Create the Warehouse</Button>
        </FormActions>
      </form>
    </div>
  );
}

const SOURCE: Record<Warehouse['sources'][number]['state'], { label: string; tone: 'ok' | 'info' | 'warn' | 'danger' | 'neutral'; words: string }> = {
  kept: { label: 'Kept', tone: 'ok', words: 'copied' },
  pending: { label: 'Pending', tone: 'info', words: 'not copied yet: the Warehouse has still to take it' },
  awaiting_approval: { label: 'Awaiting approval', tone: 'warn', words: 'not copied until someone who may add data to the Warehouse approves it' },
  declined: { label: 'Declined', tone: 'neutral', words: 'not copied: declined' },
  failed: { label: 'Not kept', tone: 'danger', words: 'not copied: it was not added in time, so someone who may add data to the Warehouse keeps it here' },
};

/**
 * The systems the Warehouse copies from (ENG-685, ENG-686): connecting a system gives a person access, and copying it
 * into the Warehouse needs someone who may add data to it. Anything not kept means the copy is incomplete, and says so.
 */
function Sources({ w }: { w: Warehouse }) {
  const say = useToast();
  const people = useDirectory();
  const connectionName = useConnectionNames();
  const decide = useMutation('decideWarehouseSource', { invalidates: ['getWarehouse'] });
  const missing = w.sources.filter((x) => x.state === 'pending' || x.state === 'awaiting_approval' || x.state === 'failed');
  const run = (connectionId: string, approve: boolean) => void decide.run({ params: { connectionId }, body: { approve } })
    .then((r) => r.ok && say(approve ? `${connectionName(connectionId)} is kept: its records are copied as Silo maps them` : `${connectionName(connectionId)} is not copied`));
  return (
    <Section title="Systems it copies">
      {missing.length > 0 ? (
        <Banner tone="warn" title="The copy is incomplete">
          {plural(missing.length, 'system is', 'systems are')} not copied yet: {missing.map((x) => connectionName(x.connectionId)).join(', ')}.
          What the Warehouse holds does not include {missing.length === 1 ? 'it' : 'them'} until {missing.length === 1 ? 'it is' : 'they are'} kept.
        </Banner>
      ) : null}
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
      {w.sources.length === 0 ? <EmptyNote>No systems yet: they are added as you connect them.</EmptyNote> : (
        <DataTable label="Systems the Warehouse copies" rows={w.sources} rowKey={(x) => x.connectionId} columns={[
          { id: 'system', header: 'System', primary: true, cell: (x) => connectionName(x.connectionId) },
          { id: 'state', header: 'State', width: 'sm', cell: (x) => <Badge tone={SOURCE[x.state].tone}>{SOURCE[x.state].label}</Badge> },
          { id: 'what', header: 'What it means', cell: (x) => SOURCE[x.state].words },
          { id: 'by', header: 'By', width: 'sm', cell: (x) => (x.by === null ? '—' : people.nameOf(x.by)) },
          { id: 'since', header: 'Since', width: 'sm', cell: (x) => <Time value={x.since} /> },
          { id: 'act', header: '', width: 'sm', cell: (x) => (x.state === 'awaiting_approval' ? (
            <div className={styles.row}>
              <Button size="sm" variant="primary" pending={decide.pending} onClick={() => run(x.connectionId, true)}>Approve</Button>
              <Button size="sm" pending={decide.pending} onClick={() => run(x.connectionId, false)}>Decline</Button>
            </div>
          ) : x.state === 'pending' || x.state === 'failed' || x.state === 'declined' ? (
            <Button size="sm" pending={decide.pending} onClick={() => run(x.connectionId, true)}>Keep it</Button>
          ) : null) },
        ]} />
      )}
      <p className={styles.muted}>Approving copies the system into the Warehouse for: {w.purpose}. Kept for {plural(w.retentionDays, 'day')}.</p>
    </Section>
  );
}

/** What it copies, in words: the kinds of record, the first few by name, and that it follows Silo's map. */
function copiesWords(w: Warehouse, name: (objectTypeId: string) => string): string {
  if (w.nominations.length === 0) return 'Nothing yet: it follows Silo\'s map as your systems are mapped';
  const names = w.nominations.slice(0, 6).map((n) => name(n.objectTypeId));
  const more = w.nominations.length - names.length;
  const followed = w.nominations.some((n) => n.origin === 'map') ? ', following Silo\'s map' : '';
  return `${plural(w.nominations.length, 'kind of record', 'kinds of record')}: ${names.join(', ')}${more > 0 ? ` and ${formatNumber(more)} more` : ''}${followed}`;
}

/** A provisioning step in plain words: a Data Silo's own steps by what they do. */
function stepWords(step: string): string {
  return ({ vault_created: 'its storage set up', database_created: 'its database made' } as Record<string, string>)[step] ?? humanise(step).toLowerCase();
}

function WarehouseBody({ w }: { w: Warehouse }) {
  const say = useToast();
  const { lookup } = useVocabulary();
  const retry = useMutation('retryWarehouseProvisioning', { invalidates: ['getWarehouse'] });
  const sync = useMutation('syncWarehouse', { invalidates: ['getWarehouse'] });
  const exportIt = useMutation('exportWarehouse');
  const reconcile = useMutation('reconcileWarehouse', { invalidates: ['getWarehouse'] });
  const [dialog, setDialog] = useState<'handover' | 'ledger' | undefined>();
  const live = w.status !== 'handed_over' && w.status !== 'purged';
  const error = retry.error ?? sync.error ?? exportIt.error ?? reconcile.error;
  return (
    <div className={styles.stack} data-grow-host="">
      <Panel>
        <Properties items={[
          ['State', <Badge key="s" tone={STATUS[w.status].tone}>{STATUS[w.status].label}</Badge>],
          ['For', w.purpose],
          ['Where', w.keptOn === 'data_silo' ? `Data Silo, in ${w.location}`
            : w.keptIn === null ? `Silo-managed BigQuery, ${w.location}; project ${w.projectId ?? '—'}, dataset ${w.dataset}` : `Your own warehouse, schema ${w.keptIn.schema}`],
          ['Kept for', plural(w.retentionDays, 'day')],
          ['Copies', copiesWords(w, (id) => lookup?.typeName(id, true) ?? 'a type')],
          ['Made', <Time key="m" value={w.createdAt} exact />],
        ]} />
      </Panel>
      {w.status === 'provisioning' || w.status === 'backfilling' ? <Banner tone="info" title="Being set up">Done so far: {stepWords(w.provisioningStep)}.</Banner> : null}
      {w.status === 'failed' ? (
        <Banner tone="danger" title={`Stopped at ${stepWords(w.failedStep ?? 'a step')}`}
          action={<Button pending={retry.pending} blocked={retry.blocked} onClick={() => void retry.run({ params: { warehouseId: w.id } }).then((r) => r.ok && say('Resuming from the step that stopped'))}>Resume</Button>}>
          Resuming starts again from that step; nothing done is redone.
        </Banner>
      ) : null}
      {error !== undefined ? <ErrorMessage error={error} /> : null}
      {live ? (
        <div className={styles.row}>
          <Button icon="refresh" pending={sync.pending} blocked={sync.blocked} onClick={() => void sync.run({ params: { warehouseId: w.id }, body: { mode: 'scheduled' } }).then((r) => r.ok && say('Syncing'))}>Sync now</Button>
          <Button pending={reconcile.pending} blocked={reconcile.blocked} onClick={() => void reconcile.run({ params: { warehouseId: w.id } })}>Check it against its systems</Button>
          {w.keptOn === 'bigquery' ? <Button icon="download" pending={exportIt.pending} blocked={exportIt.blocked} onClick={() => void exportIt.run({ params: { warehouseId: w.id } }).then((r) => r.ok && say('Exported, with its schema and lineage'))}>Export</Button> : null}
          <Button onClick={() => setDialog('ledger')}>Action ledger</Button>
          {w.keptOn === 'bigquery' ? <Button variant="danger" onClick={() => setDialog('handover')}>Hand over…</Button> : null}
        </div>
      ) : null}
      {reconcile.data !== undefined ? (
        <DataTable label="Checked against its systems" rows={reconcile.data.tables} rowKey={(t) => t.tableId} columns={[
          { id: 'type', header: 'Type', primary: true, cell: (t) => lookup?.typeName(t.objectTypeId, true) ?? '…' },
          { id: 'source', header: 'In its systems', align: 'end', cell: (t) => formatNumber(t.sourceCount) },
          { id: 'table', header: 'In the Warehouse', align: 'end', cell: (t) => formatNumber(t.tableCount) },
          { id: 'missing', header: 'Missing of those sampled', align: 'end', cell: (t) => `${formatNumber(t.missing)} of ${formatNumber(t.sampled)}` },
          { id: 'outcome', header: 'Outcome', cell: (t) => (t.outcome === 'in_step' ? <Badge tone="ok">In step</Badge> : t.outcome === 'resynced' ? <Badge tone="warn">Resynced</Badge> : <Badge tone="danger">Its system did not answer</Badge>) },
        ]} />
      ) : null}
      {exportIt.data !== undefined ? (
        <Panel>
          <div className={styles.stackTight}>
            <strong>Exported</strong>
            <ul className={styles.plainList}>{exportIt.data.tables.map((t) => <li key={t.table}><span className={styles.mono}>{t.uri}</span> ({t.kind})</li>)}</ul>
          </div>
        </Panel>
      ) : null}
      {live ? <Sources w={w} /> : null}
      <Section title="Tables">
        {w.tables.length === 0 ? <EmptyNote>No tables yet.</EmptyNote> : (
          <DataTable label="Warehouse tables" rows={w.tables} rowKey={(t) => t.id} columns={[
            { id: 'table', header: 'Table', primary: true, cell: (t) => <span className={styles.mono}>{t.tableName}</span> },
            { id: 'kind', header: 'Holds', width: 'sm', cell: (t) => humanise(t.kind) },
            { id: 'rows', header: 'Rows', width: 'sm', align: 'end', cell: (t) => formatNumber(t.rowCount) },
            { id: 'fresh', header: 'Freshness', width: 'sm', cell: (t) => (t.freshness === 'current' ? <Badge tone="ok">Current</Badge> : t.freshness === 'stale' ? <Badge tone="warn">Stale</Badge> : <Badge>Never synced</Badge>) },
            // ENG-680: a link is written only while Silo has proven it; otherwise its rows are kept and not used.
            { id: 'link', header: 'Link', width: 'sm', cell: (t) => (t.kind !== 'link' || t.linkStanding === null ? '—'
              : t.linkStanding === 'stands' ? <Badge tone="ok">Proven</Badge> : t.linkStanding === 'unproven' ? <Badge tone="warn">Not proven now</Badge> : <Badge tone="danger">Did not hold</Badge>) },
            { id: 'synced', header: 'Last synced', width: 'sm', cell: (t) => (t.lastSyncedAt === null ? '—' : <Time value={t.lastSyncedAt} />) },
          ]} />
        )}
      </Section>
      {live && w.keptOn === 'bigquery' ? <SqlAccess warehouseId={w.id} /> : null}
      {live && w.keptOn === 'data_silo' ? (
        <>
          {/* ENG-703: exported as Parquet, never stopped by the compute allowance. */}
          <div className={styles.row}><ExportButton label="Export the Warehouse" /></div>
          <Exports />
          <EmptyNote>A Data Silo is read through Silo. Handing it over and direct SQL access are not available for a Data Silo yet.</EmptyNote>
        </>
      ) : null}
      {dialog === 'ledger' ? <LedgerDialog w={w} onClose={() => setDialog(undefined)} /> : null}
      {dialog === 'handover' ? <HandOver w={w} onClose={() => setDialog(undefined)} /> : null}
    </div>
  );
}

function SqlAccess({ warehouseId }: { warehouseId: string }) {
  const say = useToast();
  const people = useDirectory();
  const grants = useQuery('listWarehouseSqlGrants', { params: { warehouseId } });
  const grant = useMutation('grantWarehouseSqlAccess', { invalidates: ['listWarehouseSqlGrants'] });
  const revoke = useMutation('revokeWarehouseSqlAccess', { invalidates: ['listWarehouseSqlGrants'] });
  const [identity, setIdentity] = useState('');
  const [revoking, setRevoking] = useState<string | undefined>();
  return (
    <Section title="SQL access" description="Named Google identities that query the dataset directly. A grant ends by itself for anyone whose marked data it would show.">
      <div className={styles.stack} data-grow-host="">
        <QueryView query={grants} what="SQL access" isEmpty={(d) => d.grants.length === 0} empty={<EmptyNote>No one queries it directly yet.</EmptyNote>}>
          {(d) => (
            <DataTable label="SQL access" rows={d.grants} rowKey={(g) => g.id} columns={[
              { id: 'who', header: 'Google identity', primary: true, cell: (g) => <span className={styles.mono}>{g.googleIdentity}</span> },
              { id: 'by', header: 'Granted by', cell: (g) => people.nameOf(g.grantedBy) },
              { id: 'when', header: 'Since', width: 'sm', cell: (g) => <Time value={g.grantedAt} /> },
              { id: 'state', header: 'State', cell: (g) => (g.revokedAt === null ? <Badge tone="ok">Open</Badge> : <Badge>{g.revokedReason === null ? 'Ended' : `Ended: ${humanise(g.revokedReason).toLowerCase()}`}</Badge>) },
              { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (g) => (g.revokedAt === null ? <Button size="sm" variant="ghost" blocked={revoke.blocked} onClick={() => setRevoking(g.id)}>End it</Button> : null) },
            ]} />
          )}
        </QueryView>
        <form className={styles.rowEnd} aria-label="Grant SQL access" onSubmit={async (e) => {
          e.preventDefault();
          const r = await grant.run({ params: { warehouseId }, body: { googleIdentity: identity.trim() } });
          if (r.ok) {
            setIdentity('');
            say('Granted');
          }
        }}>
          <TextField label="Google identity" type="email" value={identity} onChange={(e) => setIdentity(e.target.value)} hint="A person's or group's Google account." />
          <Button type="submit" pending={grant.pending} blocked={grant.blocked} disabled={identity.trim() === ''}>Grant</Button>
        </form>
        {grant.error !== undefined ? <ErrorMessage error={grant.error} /> : null}
      </div>
      <ConfirmDialog open={revoking !== undefined} onClose={() => setRevoking(undefined)} title="End this SQL access?" confirmLabel="End it" tone="danger"
        onConfirm={() => revoke.run({ params: { warehouseId, grantId: revoking! } }).then((r) => {
          if (r.ok) say('Ended');
          return r;
        })}><p>They can no longer query the dataset.</p></ConfirmDialog>
    </Section>
  );
}

function LedgerDialog({ w, onClose }: { w: Warehouse; onClose: () => void }) {
  const say = useToast();
  const set = useMutation('setActionLedger', { invalidates: ['getWarehouse'] });
  const [mode, setMode] = useState<Mode>(w.actionLedger);
  const [acknowledged, setAcknowledged] = useState(false);
  return (
    <Dialog open onClose={onClose} title="The Action ledger in the Warehouse" size="md" busy={set.pending}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await set.run({ params: { warehouseId: w.id }, body: { mode, ...(mode === 'values' ? { disclosureAcknowledged: acknowledged } : {}) } });
        if (r.ok) {
          say(mode === 'off' ? 'The ledger is not copied now' : 'The ledger is copied from now on');
          onClose();
        }
      }}>
        <RadioGroup label="Copy it" name="wledger" value={mode} onChange={(v) => setMode(v as Mode)} options={[
          { value: 'off', label: 'Off' }, { value: 'references', label: 'References only', hint: 'What changed, by whom and when' }, { value: 'values', label: 'With values', hint: 'Each change with its values before and after' },
        ]} />
        {mode === 'values' ? <Checkbox label="I understand values are copied into the Warehouse, where SQL access reads them" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> : null}
        {set.error !== undefined ? <ErrorMessage error={set.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={set.pending} blocked={set.blocked} disabled={mode === 'values' && !acknowledged}>Save</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function HandOver({ w, onClose }: { w: Warehouse; onClose: () => void }) {
  const say = useToast();
  const hand = useMutation('handOverWarehouse', { invalidates: ['getWarehouse', 'listSiloes'] });
  const [destination, setDestination] = useState('');
  return (
    <ConfirmDialog open onClose={onClose} title="Hand the Warehouse over?" confirmLabel="Hand it over" tone="danger" typeToConfirm="hand over"
      onConfirm={async () => {
        if (destination.trim() === '') return { ok: false, error: new Error('name the project it goes to') };
        const r = await hand.run({ params: { warehouseId: w.id }, body: { destination: destination.trim() } });
        if (r.ok) say(`Handed over; ${plural(r.data.grantsRevoked, 'SQL grant')} ended`);
        return r;
      }}>
      <div className={styles.stack} data-grow-host="">
        <p>Its dataset <span className={styles.mono}>{w.dataset}</span> moves to your own project and Silo stops keeping it in step. Every SQL grant Silo made ends. This cannot be undone here.</p>
        <TextField label="Your Google Cloud project" required value={destination} onChange={(e) => setDestination(e.target.value)} />
      </div>
    </ConfirmDialog>
  );
}
