'use client';

// The Data Silo (ENG-687; Data Silo 13.1): the organisation's own databases beside its Warehouse, and SQL in them.
// - SQL first: choose the default database, write, run (Ctrl or ⌘ + Enter), cancel. A script runs statement by
//   statement and stops at the first that fails. The result, or what went wrong in plain words, with the engine's own
//   words beneath where they help. Results are kept a day; only the person who ran them sees them.
// - The tables of the chosen database, as the reader's own access shows them; with write access, a file loaded into
//   one (ENG-688), and the reader's own loads; and a Kafka topic streamed into one (ENG-688, D-1), with the streams.
// - Databases: each with the full name SQL uses, and the reader's access. Managers make them, share them (a person,
//   a team or everyone; read or write) and drop them, typing the name to confirm.
// - History: the reader's own recent statements; opening one puts its SQL back, with its result if still kept.
// - Without a Data Silo, the page says why and where to choose one.

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField, Segmented } from '../../components/field.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ShareDialog, type Grantee } from '../../components/share.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { splitStatements } from '../../utils/sqlScript.util.ts';
import { ExportButton, Exports } from './dataSiloExport.view.tsx';
import { Functions } from './dataSiloFunctions.view.tsx';
import { LoadButton, Loads } from './dataSiloLoad.view.tsx';
import { StreamButton, Streams } from './dataSiloStream.view.tsx';
import { AcceptShareButton, ShareDatabaseDialog, Shares } from './dataSiloShare.view.tsx';
import { Tools } from './dataSiloTools.view.tsx';
import styles from './siloes.view.module.css';

type Overview = Output<'readDataSilo'>;
type Database = Overview['databases'][number];
type Statement = Output<'runDataSiloStatement'>;
type Level = 'read' | 'write';

const ACCESS: readonly { value: Level; label: string; hint: string }[] = [
  { value: 'read', label: 'Read', hint: 'Query its tables and views.' },
  { value: 'write', label: 'Write', hint: 'Also load, change, make and drop its tables.' },
];

const UNAVAILABLE: Record<NonNullable<Overview['unavailableReason']>, string> = {
  no_warehouse: 'Your organisation has no Warehouse yet. Your own databases sit beside it in a Data Silo.',
  not_in_data_silo: 'Your organisation\'s Warehouse is not kept in a Data Silo, so there is nowhere for databases of your own.',
  provisioning: 'Your organisation\'s Data Silo is still being set up. This page opens once it is ready.',
  failed: 'Setting up your organisation\'s Data Silo stopped. Retry it from the Warehouse page.',
  cell_without_data_silo: 'This Silo offers no Data Silo.',
};

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
const STATE: Record<Statement['status'], { label: string; tone: 'ok' | 'info' | 'danger' | 'neutral' }> = {
  queued: { label: 'Waiting', tone: 'info' }, running: { label: 'Running', tone: 'info' }, succeeded: { label: 'Done', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};

const seconds = (s: Statement): string | undefined => {
  if (s.startedAt === null || s.finishedAt === null) return undefined;
  const ms = Date.parse(s.finishedAt) - Date.parse(s.startedAt);
  return ms < 1000 ? `${Math.max(ms, 1)} ms` : `${(ms / 1000).toFixed(1)} s`;
};

export function DataSiloPage() {
  const read = useQuery('readDataSilo', {});
  usePageContext({ scope: { kind: 'page', page: 'siloes' }, scopeLabel: 'Data Silo' });
  return (
    <Page title="Data Silo" description="Your organisation's own databases, beside its Warehouse, and SQL in them.">
      <QueryView query={read} what="the Data Silo">
        {(d) => (d.available ? <Available overview={d} /> : (
          <EmptyState title="No Data Silo for databases of your own" action={<LinkButton href="/siloes/warehouse/" variant="primary">Go to the Warehouse</LinkButton>}>
            {UNAVAILABLE[d.unavailableReason ?? 'no_warehouse']}
          </EmptyState>
        ))}
      </QueryView>
    </Page>
  );
}

function Available({ overview }: { overview: Overview }) {
  const usable = overview.databases.filter((d) => d.myAccess !== null);
  const [databaseId, setDatabaseId] = useState<string>(usable[0]?.id ?? '');
  // The first database the person may use is chosen for them until they choose (one made on this page included).
  const [chosen, setChosen] = useState(false);
  const [opened, setOpened] = useState<{ sql: string; statementId: string } | undefined>(undefined);
  useEffect(() => {
    if (databaseId !== '' && !usable.some((d) => d.id === databaseId)) setDatabaseId(usable[0]?.id ?? '');
    else if (databaseId === '' && !chosen && usable.length > 0) setDatabaseId(usable[0]!.id);
  }, [usable, databaseId, chosen]);
  const choose = (id: string) => {
    setChosen(true);
    setDatabaseId(id);
  };
  // The next step first: with no database yet, making one; without access, asking for it.
  if (usable.length === 0) {
    return (
      <div className={styles.stack}>
        {overview.canManage ? (
          <Banner title="Make a database to start">Once it is made, you can run SQL in it here and give others access to it.</Banner>
        ) : (
          <Banner title="You have not been given access to any of these databases yet">
            Someone who manages the Data Silo can give you access to read or write one.
          </Banner>
        )}
        <Databases overview={overview} />
      </div>
    );
  }
  return (
    <div className={styles.stack}>
      <Worksheet databases={usable} databaseId={databaseId} onDatabase={choose} opened={opened} />
      {databaseId !== '' ? <Tables database={usable.find((d) => d.id === databaseId)!} canManage={overview.canManage} /> : null}
      <Databases overview={overview} />
      {overview.warehouseViews !== null ? (
        <Section title="The Warehouse in SQL" description="Your organisation's Warehouse, as Silo's policy lets you see it: only the types and properties you may see, masked where Silo masks them.">
          <p className={styles.rowEnd}>Read it as <span className={styles.mono}>{overview.warehouseViews}</span><CopyButton value={overview.warehouseViews} label="Copy name" /></p>
          <p className={styles.muted}>A view for each object type, its changes (<span className={styles.mono}>…__history</span>) and its links. They are your own, and brought up to date before each statement you run, so a change to what you may see takes effect at once.</p>
        </Section>
      ) : null}
      {overview.canQuery ? <Tools address={overview.toolsAddress} /> : null}
      {overview.canQuery ? <History onOpen={(s) => { setOpened({ sql: s.sql, statementId: s.id }); if (s.databaseId !== null) choose(s.databaseId); }} /> : null}
      {overview.canQuery ? <Loads /> : null}
      {overview.canQuery ? <Streams names={new Map(overview.databases.map((db) => [db.id, db.name]))} /> : null}
      {overview.canShare || overview.canManage ? <Shares names={new Map(overview.databases.map((db) => [db.id, db.name]))} /> : null}
      {overview.canQuery ? <Exports names={new Map(overview.databases.map((db) => [db.id, db.name]))} /> : null}
    </div>
  );
}

// ----------------------------------------------------------------------------- SQL

function Worksheet({ databases, databaseId, onDatabase, opened }: {
  databases: readonly Database[]; databaseId: string; onDatabase: (id: string) => void; opened: { sql: string; statementId: string } | undefined;
}) {
  const data = useData();
  const [sql, setSql] = useState('');
  const [current, setCurrent] = useState<string | undefined>(undefined);
  const [progress, setProgress] = useState<{ at: number; of: number } | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  const [stop, setStop] = useState(false);
  const shown = useQuery('readDataSiloStatement', current === undefined ? null : { params: { statementId: current } });
  const working = shown.data !== undefined && !FINISHED.has(shown.data.statement.status);
  useRefreshWhile(working, shown.refetch, 700);
  const cancel = useMutation('cancelDataSiloStatement');

  useEffect(() => {
    if (opened === undefined) return;
    setSql(opened.sql);
    setCurrent(opened.statementId);
    setProgress(undefined);
  }, [opened]);

  const run = async () => {
    const statements = splitStatements(sql);
    if (statements.length === 0) return;
    setBusy(true);
    setStop(false);
    setError(undefined);
    try {
      for (let i = 0; i < statements.length; i += 1) {
        setProgress(statements.length > 1 ? { at: i + 1, of: statements.length } : undefined);
        const started = await data.api.call('runDataSiloStatement', { body: { sql: statements[i]!, ...(databaseId === '' ? {} : { databaseId }) } });
        setCurrent(started.id);
        let s: Statement = started;
        while (!FINISHED.has(s.status)) {
          await new Promise((r) => setTimeout(r, 500));
          s = (await data.api.call('readDataSiloStatement', { params: { statementId: started.id } })).statement;
        }
        await shown.refetch();
        if (s.status !== 'succeeded') break;
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      data.cache.invalidateAfter('runDataSiloStatement', ['listDataSiloStatements', 'readDataSiloDatabase']);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!busy && sql.trim() !== '') void run();
    }
  };

  return (
    <Section title="SQL" description="Run SQL in your organisation's own databases. Ctrl or ⌘ + Enter runs it; a script runs statement by statement and stops at the first that fails.">
      <div className={styles.stack}>
        <div className={styles.rowEnd}>
          <SelectField label="Database" value={databaseId} onChange={(e) => onDatabase(e.target.value)}
            options={[{ value: '', label: 'None (name each table in full)' }, ...databases.map((d) => ({ value: d.id, label: `${d.name} (${d.myAccess === 'write' ? 'read and write' : 'read only'})` }))]}
            hint="Table names without a database are looked for here." />
        </div>
        <TextArea label="Statement" className={styles.sqlEditor} value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={onKey}
          rows={9} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="select * from orders limit 100" />
        <FormActions>
          <Button variant="primary" pending={busy} disabled={sql.trim() === ''} onClick={() => void run()}>Run</Button>
          {working && shown.data !== undefined ? (
            <Button variant="ghost" pending={cancel.pending} onClick={async () => {
              setStop(true);
              const r = await cancel.run({ params: { statementId: shown.data!.statement.id } });
              if (!r.ok) setStop(false);
            }}>
              {stop ? 'Cancelling…' : 'Cancel'}
            </Button>
          ) : null}
        </FormActions>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        {cancel.error !== undefined ? <ErrorMessage error={cancel.error} /> : null}
        {shown.data !== undefined ? <Outcome statement={shown.data.statement} result={shown.data.result} progress={progress} /> : null}
      </div>
    </Section>
  );
}

function Outcome({ statement: s, result, progress }: { statement: Statement; result: Output<'readDataSiloStatement'>['result']; progress: { at: number; of: number } | undefined }) {
  const step = progress === undefined ? '' : `Statement ${progress.at} of ${progress.of}: `;
  if (!FINISHED.has(s.status)) return <p className={styles.muted} role="status">{step}{s.status === 'queued' ? 'Waiting to start…' : 'Running…'}</p>;
  if (s.status === 'cancelled') return <p className={styles.muted} role="status">{step}Cancelled.</p>;
  if (s.status === 'failed') {
    return (
      <Banner tone="danger" title={`${step}${s.failureMessage ?? 'It failed.'}`}>
        {result?.engineMessage ? <pre className={styles.code}>{result.engineMessage}</pre> : null}
      </Banner>
    );
  }
  const took = seconds(s);
  if (result === null) return <p className={styles.muted} role="status">{step}Done{took === undefined ? '' : ` in ${took}`}. The result is no longer kept: run it again to see it.</p>;
  if (result.columns.length === 0) {
    return <p role="status">{step}Done{took === undefined ? '' : ` in ${took}`}.{s.rowsAffected === null ? '' : ` ${plural(s.rowsAffected, 'row')} changed.`}</p>;
  }
  const rows = result.rows.map((values, i) => ({ i, values }));
  return (
    <div className={styles.stackTight}>
      <p role="status">{step}Done{took === undefined ? '' : ` in ${took}`}: {plural(result.rows.length, 'row')}
        {s.truncated ? `, the first ${formatNumber(result.rows.length)} kept. Narrow the query to see the rest.` : '.'}</p>
      <div className={styles.resultGrid}>
        <DataTable label="Result" dense rows={rows} rowKey={(r) => String(r.i)}
          columns={result.columns.map((c, j) => ({
            id: `c${j}`, header: <span title={c.type}>{c.name}</span>,
            cell: (r: { values: (string | null)[] }) => (r.values[j] === null ? <span className={styles.muted}>null</span> : <span className={styles.mono}>{r.values[j]}</span>),
          }))} />
      </div>
    </div>
  );
}

type Refresh = NonNullable<Output<'readDataSiloDatabase'>['tables'][number]['refresh']>;
const KIND: Record<Output<'readDataSiloDatabase'>['tables'][number]['kind'], string> = { table: 'Table', view: 'View', materialized_view: 'Materialised view' };

/** How a materialised view keeps up to date (ENG-689), and how its last refresh went. */
function RefreshWords({ refresh }: { refresh: Refresh }) {
  const when = refresh.when === 'on_change' ? 'When its tables change' : refresh.when === 'schedule' ? `Every ${(refresh.every ?? '').toLowerCase()}` : 'When you refresh it';
  const last = refresh.last === 'failed' ? <Badge tone="danger">Last refresh failed</Badge> : refresh.last === 'running' ? <Badge tone="info">Refreshing</Badge> : null;
  return <span className={styles.rowEnd}>{refresh.paused ? `${when} (paused)` : when}{last}</span>;
}

function Tables({ database, canManage }: { database: Database; canManage: boolean }) {
  const read = useQuery('readDataSiloDatabase', { params: { databaseId: database.id } });
  // ENG-708 (D-27): an Iceberg table keeps deleted rows in its earlier versions for seven days; a manager may remove them now.
  const iceberg = database.format === 'iceberg' && database.sharedBy === null;
  const [removing, setRemoving] = useState<string | undefined>(undefined);
  const remove = useMutation('removeDataSiloDeletedRows');
  return (
    <>
      <Section title="Tables"
        description={iceberg
          ? 'In the chosen database, as your access shows them. Rows deleted from these tables stay in their earlier versions for seven days, then leave storage overnight, unless a branch or tag still holds them.'
          : 'In the chosen database, as your access shows them.'}
        actions={<>{database.myAccess === 'write' ? <><LoadButton databaseId={database.id} databaseName={database.name} /><StreamButton databaseId={database.id} databaseName={database.name} /></> : null}{database.myAccess !== null ? <ExportButton databaseId={database.id} /> : null}</>}>
        <QueryView query={read} what="the tables" isEmpty={(d) => d.tables.length === 0}
          empty={<EmptyNote>No tables yet. Load a file, or make one with create table.</EmptyNote>}>
          {(d) => (
            <DataTable label="Tables" dense rows={d.tables} rowKey={(t) => t.name} columns={[
              { id: 'name', header: 'Table', primary: true, cell: (t) => <span className={styles.mono}>{t.name}</span> },
              { id: 'kind', header: 'Kind', width: 'sm', cell: (t) => KIND[t.kind] },
              { id: 'columns', header: 'Columns', cell: (t) => <span className={styles.mono}>{t.columns.map((c) => `${c.name} ${c.type}`).join(', ')}</span> },
              { id: 'refresh', header: 'Kept up to date', cell: (t) => (t.refresh === null ? null : <RefreshWords refresh={t.refresh} />) },
              ...(iceberg && canManage ? [{
                id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end' as const,
                cell: (t: Output<'readDataSiloDatabase'>['tables'][number]) => (t.kind === 'table'
                  ? <Button size="sm" variant="ghost" onClick={() => setRemoving(t.name)}>Remove deleted rows now</Button> : null),
              }] : []),
            ]} />
          )}
        </QueryView>
      </Section>
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)}
        title={`Remove deleted rows from ${removing ?? ''} now?`} confirmLabel="Remove them now" tone="danger"
        done="Started: Silo will tell you when the deleted rows have left storage"
        onConfirm={() => remove.run({ params: { databaseId: database.id, table: removing! } })}>
        <p>Rows already deleted from this table leave storage now, rather than after seven days. Use this for a request to erase someone&apos;s data.</p>
        <p>Every earlier version of the table goes with them, so it can no longer be read as it was at an earlier time. Its rows as they are now stay. Rows a branch or tag of the table still holds stay until that branch or tag is removed. This cannot be undone.</p>
      </ConfirmDialog>
      {read.data !== undefined ? <Functions detail={read.data} /> : null}
    </>
  );
}

// ----------------------------------------------------------------------------- databases

function Databases({ overview }: { overview: Overview }) {
  const [creating, setCreating] = useState(false);
  const [sharing, setSharing] = useState<Database | undefined>(undefined);
  const [offering, setOffering] = useState<Database | undefined>(undefined);
  const [dropping, setDropping] = useState<Database | undefined>(undefined);
  const drop = useMutation('dropDataSiloDatabase', { invalidates: ['readDataSilo', 'readDataSiloDatabase'] });
  return (
    <Section title="Databases" description={overview.canManage ? 'Your organisation\'s own databases. Each keeps its tables in your organisation\'s storage.' : 'The databases you have been given access to.'}
      actions={overview.canManage || overview.canShare ? <>
        {overview.canShare ? <AcceptShareButton /> : null}
        {overview.canManage ? <Button variant="primary" onClick={() => setCreating(true)}>New database</Button> : null}
      </> : null}>
      {overview.databases.length === 0 ? (
        <EmptyNote>{overview.canManage ? 'No databases yet. Make one, then give people access to it.' : 'None yet.'}</EmptyNote>
      ) : (
        <DataTable label="Databases" rows={overview.databases} rowKey={(d) => d.id} columns={[
          { id: 'name', header: 'Database', primary: true, cell: (d) => (d.sharedBy === null && d.format === 'engine' ? d.name : (
            <span className={styles.rowEnd}>{d.name}{d.format === 'iceberg' ? <Badge tone="accent">Iceberg</Badge> : null}{d.sharedBy !== null ? <Badge tone="info">Shared by {d.sharedBy}</Badge> : null}</span>
          )) },
          { id: 'full', header: 'Name in SQL', cell: (d) => <span className={styles.rowEnd}><span className={styles.mono}>{d.engineName}</span><CopyButton value={d.engineName} label="Copy name" /></span> },
          { id: 'about', header: 'About', cell: (d) => d.description ?? <span className={styles.muted}>—</span> },
          { id: 'mine', header: 'Your access', cell: (d) => (d.myAccess === null ? <Badge>None</Badge> : <Badge tone="ok">{d.myAccess === 'write' ? 'Read and write' : 'Read'}</Badge>) },
          { id: 'made', header: 'Made', width: 'sm', cell: (d) => <Time value={d.createdAt} /> },
          ...(overview.canManage || overview.canShare ? [{
            id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end' as const, cell: (d: Database) => (
              <span className={styles.rowEnd}>
                {overview.canShare && d.sharedBy === null ? <Button size="sm" variant="ghost" onClick={() => setOffering(d)}>Share</Button> : null}
                {overview.canManage ? <Button size="sm" variant="ghost" onClick={() => setSharing(d)}>Access</Button> : null}
                {overview.canManage ? <Button size="sm" variant="ghost" onClick={() => setDropping(d)}>{d.sharedBy === null ? 'Drop' : 'End the share'}</Button> : null}
              </span>
            ),
          }] : []),
        ]} />
      )}
      {creating ? <NewDatabase prefix={overview.prefix ?? ''} iceberg={overview.iceberg} onClose={() => setCreating(false)} /> : null}
      {sharing !== undefined ? <Access database={sharing} onClose={() => setSharing(undefined)} /> : null}
      {offering !== undefined ? <ShareDatabaseDialog databaseId={offering.id} databaseName={offering.name} onClose={() => setOffering(undefined)} /> : null}
      <ConfirmDialog open={dropping !== undefined} onClose={() => setDropping(undefined)}
        title={dropping?.sharedBy == null ? `Drop ${dropping?.name ?? ''}?` : `End the share ${dropping.name}?`}
        confirmLabel={dropping?.sharedBy == null ? 'Drop it' : 'End it'} tone="danger"
        typeToConfirm={dropping?.name} done={dropping?.sharedBy == null ? 'Dropped' : 'Ended'}
        onConfirm={() => drop.run({ params: { databaseId: dropping!.id }, body: { confirmName: dropping!.name } })}>
        <p>{dropping?.sharedBy == null
          ? 'Every table in it is removed, with its data, and everyone loses access. Anything shared from it with other organisations ends. This cannot be undone.'
          : `Nobody here reads what ${dropping.sharedBy} shares from now. Copies your people made stay. ${dropping.sharedBy} would have to offer it again.`}</p>
      </ConfirmDialog>
    </Section>
  );
}

function NewDatabase({ prefix, iceberg, onClose }: { prefix: string; iceberg: boolean; onClose: () => void }) {
  const say = useToast();
  const create = useMutation('createDataSiloDatabase', { invalidates: ['readDataSilo'] });
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [format, setFormat] = useState<'engine' | 'iceberg'>('engine');
  const clean = name.trim().toLowerCase();
  const valid = /^[a-z][a-z0-9_]{0,39}$/.test(clean);
  return (
    <Dialog open onClose={onClose} title="New database" busy={create.pending}
      description="A database of your organisation's own, kept in its storage. You can read and write it; give others access once it is made.">
      <form className={styles.stack} onSubmit={async (e) => {
        e.preventDefault();
        const r = await create.run({ body: { name: clean, ...(about.trim() === '' ? {} : { description: about.trim() }), ...(format === 'iceberg' ? { format } : {}) } });
        if (r.ok) {
          say(`Made ${r.data.engineName}`);
          onClose();
        }
      }}>
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus
          hint={clean === '' ? 'A letter, then letters, digits and underscores.' : valid ? `In SQL: ${format === 'iceberg' ? `ice_${prefix}.${clean}` : `${prefix}_${clean}`}` : 'Use a letter first, then letters, digits and underscores (40 at most).'} />
        <TextField label="About it" value={about} onChange={(e) => setAbout(e.target.value)} hint="Optional: what it holds, for the people you share it with." />
        {iceberg ? (
          <>
            <Segmented label="Keep its tables as" name="database-format" value={format} onChange={setFormat}
              options={[{ value: 'engine', label: 'The Data Silo\'s own tables' }, { value: 'iceberg', label: 'Iceberg tables' }]} />
            <p className={styles.muted}>{format === 'engine'
              ? 'The fastest, and the default. Every feature on this page works with them.'
              : 'Open Iceberg tables in your organisation\'s own catalog: read them as they were at an earlier time (ice_… FOR TIME AS OF …), and clone them as branches and tags. Loading files, streams, functions and sharing are not available for them yet.'}</p>
          </>
        ) : null}
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button type="submit" variant="primary" pending={create.pending} blocked={create.blocked} disabled={!valid}>Make it</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function Access({ database, onClose }: { database: Database; onClose: () => void }) {
  const read = useQuery('readDataSiloDatabase', { params: { databaseId: database.id } });
  const grant = useMutation('grantDataSiloAccess', { invalidates: ['readDataSiloDatabase', 'readDataSilo'] });
  const revoke = useMutation('revokeDataSiloAccess', { invalidates: ['readDataSiloDatabase', 'readDataSilo'] });
  const shares = useMemo(() => read.data?.access.map((a) => ({ id: a.id, grantee: a.grantee as Grantee, access: a.level as Level, createdAt: a.grantedAt, revokedAt: a.revokedAt })), [read.data]);
  return (
    <ShareDialog open onClose={onClose} title={`Access to ${database.name}`} what="this database" access={database.sharedBy === null ? ACCESS : ACCESS.filter((a) => a.value === 'read')} shares={shares}
      shareBlocked={grant.blocked} revokeBlocked={revoke.blocked}
      onShare={(grantee, level) => grant.run({ params: { databaseId: database.id }, body: { grantee, level } })}
      onRevoke={(accessId) => revoke.run({ params: { databaseId: database.id, accessId } })} />
  );
}

// ----------------------------------------------------------------------------- history

function History({ onOpen }: { onOpen: (s: Statement) => void }) {
  const list = useQuery('listDataSiloStatements', { query: { limit: 25 } });
  return (
    <Section title="Your recent statements" description="Only you see these. Results are kept for a day; statements for 30 days.">
      <QueryView query={list} what="your statements" isEmpty={(d) => d.statements.length === 0} empty={<EmptyNote>None yet.</EmptyNote>}>
        {(d) => (
          <DataTable label="Your recent statements" dense rows={d.statements} rowKey={(s) => s.id} columns={[
            { id: 'when', header: 'When', width: 'sm', cell: (s) => <Time value={s.queuedAt} /> },
            { id: 'sql', header: 'Statement', primary: true, cell: (s) => (
              <span className={styles.rowEnd}><span className={styles.mono}>{s.sql.trim().split('\n')[0]!.slice(0, 120)}</span>{s.automationRunId !== null ? <Badge>Run by a Cron</Badge> : null}{s.toolCredentialId !== null ? <Badge>From a tool</Badge> : null}</span>
            ) },
            { id: 'state', header: 'State', cell: (s) => <Badge tone={STATE[s.status].tone}>{STATE[s.status].label}</Badge> },
            { id: 'rows', header: 'Rows', align: 'end', cell: (s) => formatNumber(s.rowsReturned ?? s.rowsAffected ?? 0) },
            { id: 'took', header: 'Took', align: 'end', cell: (s) => seconds(s) ?? '' },
            { id: 'open', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (s) => <Button size="sm" variant="ghost" onClick={() => onOpen(s)}>Open</Button> },
          ]} />
        )}
      </QueryView>
    </Section>
  );
}
