'use client';

// Loading a file into one of the organisation's own tables (ENG-688; Data Silo 13.2). The next step is always marked:
// choose a file (uploaded here, or from a bucket connection: a key, or a folder ending * for every file in it), see its
// first rows and each column's type, choose the table (a new one made from the file, or one that exists) and which
// column fills which, choose what happens to rows that do not fit, then start. The load runs in the background and
// says how it went: rows loaded, rows rejected and why, in the engine's own words about the person's own file.
// Nothing lands unless all of it does.

import { useEffect, useMemo, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FileField, FormActions, SelectField, Segmented, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { formatBytes, formatNumber, plural } from '../../utils/format.util.ts';
import styles from './siloes.view.module.css';

type Preview = Output<'previewDataSiloLoad'>;
type Load = Output<'startDataSiloLoad'>;
type Source = { kind: 'upload'; name: string; contentBase64: string } | { kind: 'bucket'; connectionId: string; path: string };
type ColumnType = Preview['columns'][number]['type'];

const MAX_UPLOAD = 48 * 1024 * 1024;
const TYPES: readonly { value: ColumnType; label: string }[] = [
  { value: 'string', label: 'Text' }, { value: 'integer', label: 'Whole number' }, { value: 'decimal', label: 'Decimal' }, { value: 'double', label: 'Number' },
  { value: 'boolean', label: 'True or false' }, { value: 'date', label: 'Date' }, { value: 'timestamp', label: 'Date and time' }, { value: 'json', label: 'JSON' },
];
/** The types a column identifying a row may have (D-13): the engine keys on neither floating point nor JSON. */
const KEYABLE: ReadonlySet<ColumnType> = new Set<ColumnType>(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']);
const STATUS: Record<Load['status'], { label: string; tone: 'ok' | 'info' | 'danger' | 'neutral' }> = {
  queued: { label: 'Waiting', tone: 'info' }, running: { label: 'Loading', tone: 'info' }, succeeded: { label: 'Loaded', tone: 'ok' },
  failed: { label: 'Not loaded', tone: 'danger' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};

/** A table column's name made from a file's: letters, digits and underscores, starting with a letter. */
export function columnNameOf(name: string, taken: ReadonlySet<string>): string {
  let base = name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'column';
  if (!/^[a-z_]/.test(base)) base = `c_${base}`;
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}_${n}`;
  return candidate;
}

async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function LoadButton({ databaseId, databaseName }: { databaseId: string; databaseName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Load a file</Button>
      {open ? <LoadDialog databaseId={databaseId} databaseName={databaseName} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function LoadDialog({ databaseId, databaseName, onClose }: { databaseId: string; databaseName: string; onClose: () => void }) {
  const say = useToast();
  const data = useData();
  const tables = useQuery('readDataSiloDatabase', { params: { databaseId } });
  const connectionsBlocked = useBlocked('listConnections');
  const connections = useQuery('listConnections', connectionsBlocked === undefined ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const preview = useMutation('previewDataSiloLoad');
  const start = useMutation('startDataSiloLoad', { invalidates: ['listDataSiloLoads', 'readDataSiloDatabase'] });

  const [kind, setKind] = useState<'upload' | 'bucket'>('upload');
  const [file, setFile] = useState<File | undefined>(undefined);
  const [connectionId, setConnectionId] = useState('');
  const [path, setPath] = useState('');
  const [source, setSource] = useState<Source | undefined>(undefined);
  const [seen, setSeen] = useState<Preview | undefined>(undefined);
  const [readError, setReadError] = useState<string | undefined>(undefined);
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [tableName, setTableName] = useState('');
  const [existing, setExisting] = useState('');
  const [mapping, setMapping] = useState<{ include: boolean; target: string; type: ColumnType; key?: boolean }[]>([]);
  const [badRows, setBadRows] = useState<'stop' | 'skip'>('stop');
  const [percent, setPercent] = useState('5');
  const [started, setStarted] = useState<Load | undefined>(undefined);

  const tableList = tables.data?.tables.filter((t) => t.kind === 'table') ?? [];
  const existingColumns = useMemo(() => tableList.find((t) => t.name === existing)?.columns.map((c) => c.name) ?? [], [tableList, existing]);

  const readIt = async () => {
    setReadError(undefined);
    let chosen: Source;
    if (kind === 'upload') {
      if (file === undefined) return;
      if (file.size > MAX_UPLOAD) {
        setReadError('A file uploaded here is at most 48 MiB. Put a larger one in a bucket and load it from there.');
        return;
      }
      chosen = { kind: 'upload', name: file.name, contentBase64: await base64Of(file) };
    } else {
      chosen = { kind: 'bucket', connectionId, path: path.trim() };
    }
    const r = await preview.run({ body: { source: chosen } });
    if (!r.ok) return;
    setSource(chosen);
    setSeen(r.data);
    const taken = new Set<string>();
    setMapping(r.data.columns.map((c) => { const name = columnNameOf(c.name, taken); taken.add(name); return { include: true, target: name, type: c.type }; }));
    const base = (chosen.kind === 'upload' ? chosen.name : chosen.path.replace(/\*$/, '').replace(/\/$/, '')).split('/').pop() ?? 'loaded';
    setTableName(columnNameOf(base.replace(/\.[a-z0-9]+$/i, ''), new Set(tableList.map((t) => t.name))));
  };

  // An existing table's columns are matched by name where they can be.
  const chooseExisting = (name: string) => {
    setExisting(name);
    const columns = tableList.find((t) => t.name === name)?.columns.map((c) => c.name) ?? [];
    setMapping((now) => now.map((m, i) => {
      const fromFile = seen?.columns[i]?.name.toLowerCase() ?? '';
      const match = columns.find((c) => c.toLowerCase() === fromFile || c.toLowerCase() === m.target.toLowerCase());
      return { ...m, include: match !== undefined, target: match ?? '' };
    }));
  };

  const included = seen === undefined ? [] : mapping.map((m, i) => ({ ...m, source: seen.columns[i]!.name })).filter((m) => m.include);
  // D-13: a new table's columns that identify a row, in the file's order: its unique key.
  const key = target === 'new' ? included.filter((m) => m.key === true && KEYABLE.has(m.type)).map((m) => m.target) : [];
  const ready = seen !== undefined && source !== undefined && included.length > 0 && included.every((m) => m.target !== '')
    && (target === 'new' ? /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(tableName) : existing !== '');

  const go = async () => {
    if (!ready) return;
    const r = await start.run({ body: {
      databaseId, table: target === 'new' ? { kind: 'new', name: tableName } : { kind: 'existing', name: existing },
      source: source!, format: seen!.format,
      mapping: included.map((m) => ({ source: m.source, target: m.target, ...(target === 'new' ? { type: m.type } : {}) })),
      ...(key.length > 0 ? { key } : {}),
      maxRejectedPercent: badRows === 'stop' ? 0 : Number(percent),
    } });
    if (r.ok) {
      setStarted(r.data);
      say('Loading');
      data.cache.invalidateAfter('startDataSiloLoad', ['listDataSiloLoads']);
    }
  };

  if (started !== undefined) return <Dialog open onClose={onClose} title={`Loading into ${databaseName}`}><LoadProgress load={started} onClose={onClose} /></Dialog>;

  return (
    <Dialog open onClose={onClose} title={`Load a file into ${databaseName}`} size="lg" busy={preview.pending || start.pending}
      description="Silo reads the file and loads it as you. Nothing reaches the table unless all of it does.">
      <div className={styles.stack}>
        <Segmented label="From" name="load-source" value={kind} onChange={(v) => { setKind(v); setSeen(undefined); }}
          options={[{ value: 'upload', label: 'A file on this computer' }, { value: 'bucket', label: 'A bucket' }]} />
        {kind === 'upload' ? (
          <FileField label="File" accept=".csv,.tsv,.txt,.json,.jsonl,.ndjson,.parquet" hint="CSV, JSON or Parquet, up to 48 MiB."
            onFiles={(files) => { setFile(files[0]); setSeen(undefined); }} />
        ) : (
          <div className={styles.rowEnd}>
            <SelectField label="Connection" value={connectionId} onChange={(e) => { setConnectionId(e.target.value); setSeen(undefined); }}
              placeholder="Choose a bucket connection" options={(connections.data?.connections ?? []).filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: c.name }))} />
            <TextField label="Path" value={path} onChange={(e) => { setPath(e.target.value); setSeen(undefined); }}
              hint="A file, such as exports/orders.csv, or a folder ending *, such as exports/daily/*, for every file in it." />
          </div>
        )}
        <FormActions>
          <Button variant={seen === undefined ? 'primary' : 'secondary'} pending={preview.pending}
            disabled={kind === 'upload' ? file === undefined : connectionId === '' || path.trim() === ''} onClick={() => void readIt()}>
            {seen === undefined ? 'Read the file' : 'Read it again'}
          </Button>
        </FormActions>
        {readError !== undefined ? <Banner tone="danger" title={readError} /> : null}
        {preview.error !== undefined ? <ErrorMessage error={preview.error} /> : null}

        {seen !== undefined ? (
          <>
            <p className={styles.muted}>
              {seen.format.format.toUpperCase()}{seen.format.format === 'csv' ? `, separated by ${seen.format.separator === '\t' ? 'tabs' : `"${seen.format.separator ?? ','}"`}` : ''}
              {' · '}{formatBytes(seen.bytes)}{seen.files.length > 0 ? ` in ${plural(seen.files.length, 'file')}` : ''}. Its first rows:
            </p>
            <div className={styles.resultGrid}>
              <DataTable label="First rows" dense rows={seen.rows.map((values, i) => ({ i, values }))} rowKey={(r) => String(r.i)}
                columns={seen.columns.map((c, j) => ({ id: `c${j}`, header: c.name, cell: (r: { values: (string | null)[] }) => (r.values[j] === null ? <span className={styles.muted}>null</span> : <span className={styles.mono}>{r.values[j]}</span>) }))} />
            </div>

            <Segmented label="Into" name="load-target" value={target} onChange={(v) => { setTarget(v); if (v === 'existing' && existing !== '') chooseExisting(existing); }}
              options={[{ value: 'new', label: 'A new table' }, { value: 'existing', label: 'A table that exists' }]} />
            {target === 'new' ? (
              <TextField label="New table's name" value={tableName} onChange={(e) => setTableName(e.target.value)} hint={`Made in ${databaseName}, from the columns you include below.`} />
            ) : (
              <SelectField label="Table" value={existing} onChange={(e) => chooseExisting(e.target.value)} placeholder="Choose a table"
                options={tableList.map((t) => ({ value: t.name, label: t.name }))} />
            )}

            <DataTable label="Columns" dense rows={seen.columns.map((c, i) => ({ c, i }))} rowKey={(r) => String(r.i)} columns={[
              { id: 'use', header: 'Load', width: 'sm', cell: ({ i }) => (
                <input type="checkbox" aria-label={`Load ${seen.columns[i]!.name}`} checked={mapping[i]?.include ?? false}
                  onChange={(e) => setMapping((now) => now.map((m, j) => (j === i ? { ...m, include: e.target.checked } : m)))} />
              ) },
              { id: 'from', header: 'In the file', primary: true, cell: ({ c }) => <span className={styles.mono}>{c.name}</span> },
              { id: 'to', header: target === 'new' ? 'Column' : 'Into column', cell: ({ i }) => (target === 'new' ? (
                <TextField label={`Column for ${seen.columns[i]!.name}`} hideLabel value={mapping[i]?.target ?? ''}
                  onChange={(e) => setMapping((now) => now.map((m, j) => (j === i ? { ...m, target: e.target.value } : m)))} />
              ) : (
                <SelectField label={`Column for ${seen.columns[i]!.name}`} hideLabel value={mapping[i]?.target ?? ''} placeholder="Leave it out"
                  onChange={(e) => setMapping((now) => now.map((m, j) => (j === i ? { ...m, target: e.target.value, include: e.target.value !== '' } : m)))}
                  options={existingColumns.map((name) => ({ value: name, label: name }))} />
              )) },
              ...(target === 'new' ? [{ id: 'type', header: 'Type', cell: ({ i }: { i: number }) => (
                <SelectField label={`Type of ${seen.columns[i]!.name}`} hideLabel value={mapping[i]?.type ?? 'string'}
                  onChange={(e) => setMapping((now) => now.map((m, j) => (j === i ? { ...m, type: e.target.value as ColumnType } : m)))} options={TYPES} />
              ) }, { id: 'key', header: 'Identifies a row', width: 'sm' as const, cell: ({ i }: { i: number }) => {
                const keyable = KEYABLE.has(mapping[i]?.type ?? 'string');
                return (
                  <input type="checkbox" aria-label={`${seen.columns[i]!.name} identifies a row`} disabled={!keyable || mapping[i]?.include !== true}
                    title={keyable ? undefined : 'A floating-point or JSON column cannot identify a row'} checked={keyable && mapping[i]?.key === true}
                    onChange={(e) => setMapping((now) => now.map((m, j) => (j === i ? { ...m, key: e.target.checked } : m)))} />
                );
              } }] : []),
            ]} />
            {target === 'new' ? (
              <p className={styles.muted}>{key.length > 0
                ? `${key.join(', ')} ${key.length === 1 ? 'identifies' : 'identify'} a row: the table can be updated and merged into, and a row whose ${key.length === 1 ? 'value is' : 'values are'} already there replaces it.`
                : 'Tick the columns that identify a row to make a table you can update and merge into. Without them, rows can be added and deleted, not updated.'}</p>
            ) : null}

            <Segmented label="Rows whose values do not fit their columns" name="load-bad-rows" value={badRows} onChange={setBadRows}
              options={[{ value: 'stop', label: 'Load nothing, and show why' }, { value: 'skip', label: 'Leave them out' }]} />
            {badRows === 'skip' ? (
              <SelectField label="At most" value={percent} onChange={(e) => setPercent(e.target.value)}
                options={['1', '5', '10', '25', '50'].map((p) => ({ value: p, label: `${p}% of the rows` }))}
                hint="More than this left out, and nothing is loaded. Those left out are counted, with why." />
            ) : null}
            {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
            <FormActions>
              <Button variant="primary" pending={start.pending} blocked={start.blocked} disabled={!ready} onClick={() => void go()}>Load it</Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </FormActions>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

function LoadProgress({ load, onClose }: { load: Load; onClose: () => void }) {
  const data = useData();
  const read = useQuery('readDataSiloLoad', { params: { loadId: load.id } });
  const now = read.data ?? load;
  const working = now.status === 'queued' || now.status === 'running';
  useRefreshWhile(working, read.refetch, 1000);
  // Once it ends, the tables and the loads are read again: a table it made, or rows it added, show at once.
  useEffect(() => {
    if (!working) data.cache.invalidateAfter('startDataSiloLoad', ['readDataSiloDatabase', 'listDataSiloLoads']);
  }, [working, data]);
  const cancel = useMutation('cancelDataSiloLoad', { invalidates: ['readDataSiloLoad', 'listDataSiloLoads'] });
  return (
    <div className={styles.stack}>
      <Outcome load={now} />
      {cancel.error !== undefined ? <ErrorMessage error={cancel.error} /> : null}
      <FormActions>
        {working ? <Button variant="ghost" pending={cancel.pending} onClick={() => void cancel.run({ params: { loadId: load.id } })}>Cancel the load</Button> : null}
        <Button variant={working ? 'ghost' : 'primary'} onClick={onClose}>{working ? 'Leave it running' : 'Done'}</Button>
      </FormActions>
    </div>
  );
}

function Outcome({ load }: { load: Load }) {
  if (load.status === 'queued' || load.status === 'running') {
    return <p role="status">{load.filesTotal !== null && load.filesTotal > 1 ? `Loading ${plural(load.filesTotal, 'file')} into ${load.table}…` : `Loading into ${load.table}…`}</p>;
  }
  if (load.status === 'cancelled') return <p role="status">Cancelled: nothing reached {load.table}.</p>;
  const reasons = load.reasons.length === 0 ? null : (
    <ul className={styles.code}>{load.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
  );
  if (load.status === 'failed') {
    return <Banner tone="danger" title={load.failureMessage ?? 'The load stopped: nothing reached the table.'}>{reasons}</Banner>;
  }
  return (
    <Banner tone="ok" title={`Loaded ${plural(load.rowsLoaded ?? 0, 'row')} into ${load.table}${load.filesLoaded !== null && load.filesLoaded > 1 ? ` from ${plural(load.filesLoaded, 'file')}` : ''}.`}>
      {(load.rowsRejected ?? 0) > 0 ? <><p>{plural(load.rowsRejected ?? 0, 'row')} did not fit and {load.rowsRejected === 1 ? 'was' : 'were'} left out:</p>{reasons}</> : null}
    </Banner>
  );
}

export function Loads() {
  const list = useQuery('listDataSiloLoads', { query: { limit: 25 } });
  const [open, setOpen] = useState<Load | undefined>(undefined);
  const working = (list.data?.loads ?? []).some((l) => l.status === 'queued' || l.status === 'running');
  useRefreshWhile(working, list.refetch, 2000);
  return (
    <Section title="Your loads" description="Files you loaded, and how each went. Only you see these.">
      <QueryView query={list} what="your loads" isEmpty={(d) => d.loads.length === 0} empty={<EmptyNote>None yet. Load a file from a database's tables.</EmptyNote>}>
        {(d) => (
          <DataTable label="Your loads" dense rows={d.loads} rowKey={(l) => l.id} columns={[
            { id: 'when', header: 'When', width: 'sm', cell: (l) => <Time value={l.queuedAt} /> },
            { id: 'into', header: 'Into', primary: true, cell: (l) => <span className={styles.mono}>{l.table}</span> },
            { id: 'from', header: 'From', cell: (l) => <span className={styles.mono}>{l.source.name ?? (l.source.kind === 'file' ? 'a file in Files' : '')}</span> },
            { id: 'state', header: 'State', cell: (l) => <Badge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Badge> },
            { id: 'rows', header: 'Rows', align: 'end', cell: (l) => formatNumber(l.rowsLoaded ?? 0) },
            { id: 'left', header: 'Left out', align: 'end', cell: (l) => formatNumber(l.rowsRejected ?? 0) },
            { id: 'open', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (l) => <Button size="sm" variant="ghost" onClick={() => setOpen(l)}>Open</Button> },
          ]} />
        )}
      </QueryView>
      {open !== undefined ? <Dialog open onClose={() => setOpen(undefined)} title={`Load into ${open.table}`}><LoadProgress load={open} onClose={() => setOpen(undefined)} /></Dialog> : null}
    </Section>
  );
}
