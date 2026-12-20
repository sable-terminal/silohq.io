'use client';

// D326 (ENG-588): where a Silo's copy is kept, chosen when it is made. Silo's storage by default; or
// the organisation's own: rows in a schema of one of their database or warehouse connections (or,
// for an Import Silo, in their lake beside its files), files in a folder of one of their bucket or
// file connections. The store is checked step by step before anything is made, each step saying
// whether it held and, if not, what the system said; and the person choosing accepts what keeping it
// there means (whoever runs the store can read it, outside Silo's markings). Only someone who may
// switch Siloes on chooses this; the server decides, and refuses anyone else.
//
// ENG-593: the cell says where it lets a Silo be kept. In the sovereign build only on site, in a
// database, file share or SFTP server reached through the organisation's Silo Agent; and where the
// cell has no BigQuery of Silo's, a Warehouse only in the organisation's own store.
//
// ENG-670 (decision 20 December 2026): for a Warehouse the choice is called Warehousing, and offers a
// Data Silo (Silo's own warehouse) and Silo-managed BigQuery where the cell has them, and always the
// organisation's own warehouse. All of it is optional: a Warehouse is made only when someone asks.

import { useLayoutEffect, useMemo, useState } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Checkbox, RadioGroup, SelectField, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useBlocked, useMutation, useQuery } from '../../data/query.data.ts';
import styles from './siloes.view.module.css';

export type KeptInChoice = Input<'checkSiloStores'>['body'];
type Checked = Output<'checkSiloStores'>;

/** What a Silo of this kind may keep in the organisation's own store. */
export type StoreNeeds = 'import' | 'series' | 'warehouse';

/** The choice as the form sends it: nothing for Silo's storage; a Data Silo for a Warehouse kept there; ready once checked and accepted. */
export interface StoreChoice {
  keptIn: KeptInChoice | undefined;
  storeAcknowledged: true | undefined;
  /** A Warehouse kept in a Data Silo (ENG-670). */
  dataSilo?: true | undefined;
  ready: boolean;
}

const SCHEMA = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FOLDER = /^[A-Za-z0-9_.-]{1,100}(\/[A-Za-z0-9_.-]{1,100}){0,7}$/;

/** Each step of the check, in words. */
const STEP: Record<string, string> = {
  connection: 'Reach the system',
  create_table: 'Make a scratch table in the schema',
  write_row: 'Write a row',
  read_back: 'Read it back',
  remove_row: 'Remove the row',
  drop_table: 'Drop the scratch table',
  put_file: 'Put a scratch file in the folder',
  list: 'List the folder',
  remove_file: 'Remove the file',
};

export function StoreChooser({ needs, onChange }: { needs: StoreNeeds; onChange: (choice: StoreChoice) => void }) {
  const may = useBlocked('checkSiloStores') === undefined;
  const connections = useQuery('listConnections', may ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const setting = useQuery('getSiloesSetting', may ? {} : null, { staleMs: 60_000 });
  const check = useMutation('checkSiloStores');
  // 'first': whichever of Silo's own places the cell offers first, until someone chooses.
  const [where, setWhere] = useState<'first' | 'silo' | 'data_silo' | 'own'>('first');
  const [rows, setRows] = useState<'silo' | 'store' | 'lake'>(needs === 'warehouse' ? 'store' : 'silo');
  const [rowsConnection, setRowsConnection] = useState('');
  const [schema, setSchema] = useState('');
  const [files, setFiles] = useState<'silo' | 'store'>(needs === 'series' ? 'store' : 'silo');
  const [filesConnection, setFilesConnection] = useState('');
  const [folder, setFolder] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [checked, setChecked] = useState<{ key: string; result: Checked } | undefined>();
  const onSite = setting.data?.stores.onSiteOnly === true;
  // A Warehouse: a Data Silo where the cell offers one, Silo-managed BigQuery where it has it, and always the organisation's own.
  const dataSiloOffered = needs === 'warehouse' && setting.data?.stores.dataSilo === true;
  const siloOffered = needs !== 'warehouse' || setting.data?.stores.siloWarehouse !== false;
  // With neither (the sovereign build), a Warehouse is kept only in the organisation's own store.
  const ownOnly = needs === 'warehouse' && !siloOffered && !dataSiloOffered;
  const place = ownOnly ? 'own' : where === 'first' ? (dataSiloOffered ? 'data_silo' : siloOffered ? 'silo' : 'own') : where;
  // A Warehouse waits to know whether Silo's storage can hold it.
  const known = needs !== 'warehouse' || !may || setting.data !== undefined || setting.error !== undefined;

  // Only a live system whose write tests passed can keep a Silo.
  const usable = (connections.data?.connections ?? []).filter((c) => c.status === 'active' && c.writesEnabled);
  const options = usable.map((c) => ({ value: c.id, label: c.name }));

  const keptIn = useMemo((): KeptInChoice | undefined => {
    if (place !== 'own') return undefined;
    const r = rows === 'store' ? { connectionId: rowsConnection, schema: schema.trim() } : rows === 'lake' ? { lake: true as const } : undefined;
    const f = files === 'store' || rows === 'lake' ? { connectionId: filesConnection, folder: folder.trim() } : undefined;
    if (r === undefined && f === undefined) return undefined;
    return { ...(r === undefined ? {} : { rows: r }), ...(f === undefined ? {} : { files: f }) } as KeptInChoice;
  }, [place, rows, rowsConnection, schema, files, filesConnection, folder]);

  const complete = keptIn !== undefined
    && (keptIn.rows === undefined || 'lake' in keptIn.rows || (keptIn.rows.connectionId !== '' && SCHEMA.test(keptIn.rows.schema)))
    && (keptIn.files === undefined || (keptIn.files.connectionId !== '' && FOLDER.test(keptIn.files.folder)));
  const key = JSON.stringify(keptIn ?? null);
  const result = checked?.key === key ? checked.result : undefined;
  const passed = result?.ok === true;
  const ready = known && (place === 'silo' || place === 'data_silo' || (complete && passed && accepted));

  // Before the browser paints, so the form's button never offers to make a Silo the choice has not caught up with.
  useLayoutEffect(() => {
    onChange({
      keptIn: place === 'own' ? keptIn : undefined, storeAcknowledged: place === 'own' && accepted ? true : undefined,
      dataSilo: place === 'data_silo' ? true : undefined, ready,
    });
  }, [key, accepted, ready, place]);

  if (!may) return null;
  const steps = [...(result?.rows?.steps ?? []).map((s) => ({ ...s, of: 'rows' })), ...(result?.files?.steps ?? []).map((s) => ({ ...s, of: 'files' }))];
  return (
    <fieldset className={styles.fieldset}>
      <legend>{needs === 'warehouse' ? 'Warehousing' : 'Where it is kept'}</legend>
      {ownOnly ? (
        <p className={styles.muted}>This Silo keeps a Warehouse in your own store: a schema in one of your databases{onSite ? ' on site, reached through your Silo Agent' : ''}.</p>
      ) : needs === 'warehouse' ? (
        <RadioGroup name="where" label="Where the Warehouse is kept" value={place} onChange={(v) => { setWhere(v); setChecked(undefined); }}
          options={[
            ...(dataSiloOffered ? [{ value: 'data_silo' as const, label: 'Data Silo',
              hint: 'Silo\'s own warehouse, in your organisation\'s cell: in storage of its own, under Silo\'s protection and your markings.' }] : []),
            ...(siloOffered ? [{ value: 'silo' as const, label: 'Silo-managed BigQuery',
              hint: 'Google BigQuery, run by Silo for your organisation in your cell\'s region, under your markings.' }] : []),
            { value: 'own' as const, label: 'Your own warehouse', hint: onSite ? 'A schema in one of your databases on site, reached through your Silo Agent.'
              : 'A schema in one of your databases or warehouses, on site or in your cloud.' },
          ]} />
      ) : (
        <RadioGroup name="where" label="Its copy" value={place === 'own' ? 'own' : 'silo'} onChange={(v) => { setWhere(v); setChecked(undefined); }}
          options={[
            { value: 'silo', label: 'Silo\'s storage', hint: 'In your organisation\'s cell, under Silo\'s protection and your markings. The usual choice.' },
            { value: 'own', label: 'Your own store', hint: onSite
              ? 'One of your databases, file shares or SFTP servers on site, reached through your Silo Agent.'
              : 'One of your databases, warehouses, buckets or file stores, on site or in your cloud.' },
          ]} />
      )}
      {place === 'own' ? (
        <div className={styles.stack}>
          {options.length === 0 ? (
            <p className={styles.muted}>{connections.data === undefined ? 'Reading your connected systems…'
              : 'None of your connected systems can keep a Silo yet: connect your store, then run its write tests from its page.'}</p>
          ) : null}
          {needs === 'import' ? (
            <RadioGroup name="rows" label="Its rows" value={rows} onChange={(v) => { setRows(v); if (v === 'lake') setFiles('store'); }}
              options={[
                { value: 'silo', label: 'Silo\'s storage' },
                { value: 'store', label: onSite ? 'A schema in your database on site' : 'A schema in your database or warehouse' },
                { value: 'lake', label: 'Your lake, as Parquet beside its files', hint: 'Read back by Silo itself; kept in the files store you choose below.' },
              ]} />
          ) : null}
          {needs !== 'series' && rows === 'store' ? (
            <div className={styles.row}>
              <SelectField label={onSite ? 'Database' : 'Database or warehouse'} value={rowsConnection} placeholder="Choose a system" options={options}
                onChange={(e) => setRowsConnection(e.target.value)} />
              <TextField label="Schema" value={schema} placeholder="silo_copies" onChange={(e) => setSchema(e.target.value)}
                error={schema.trim() !== '' && !SCHEMA.test(schema.trim()) ? 'Letters, digits and underscores, starting with a letter' : undefined}
                hint={onSite ? 'Silo makes and owns its tables there. In MySQL, a database.' : 'Silo makes and owns its tables there. In BigQuery, a dataset; in MySQL, a database.'} />
            </div>
          ) : null}
          {needs === 'import' && rows !== 'lake' ? (
            <RadioGroup name="files" label="Its files" value={files} onChange={setFiles}
              options={[{ value: 'silo', label: 'Silo\'s storage' }, { value: 'store', label: onSite ? 'A folder on your file share or SFTP server' : 'A folder in your bucket or file store' }]} />
          ) : null}
          {needs !== 'warehouse' && (files === 'store' || rows === 'lake') ? (
            <div className={styles.row}>
              <SelectField label={onSite ? 'File share or SFTP server' : 'Bucket or file store'} value={filesConnection} placeholder="Choose a system" options={options}
                onChange={(e) => setFilesConnection(e.target.value)} />
              <TextField label="Folder" value={folder} placeholder="silo/invoices" onChange={(e) => setFolder(e.target.value)}
                error={folder.trim() !== '' && !FOLDER.test(folder.trim()) ? 'Folder names of letters, digits, dots, dashes and underscores, separated by /' : undefined}
                hint="Silo keeps its files under it, and only there." />
            </div>
          ) : null}
          <StoreGuide needs={needs} onSite={onSite} />
          <div className={styles.row}>
            <Button variant={passed ? 'secondary' : 'primary'} pending={check.pending} blocked={check.blocked} disabled={!complete}
              onClick={() => {
                if (keptIn === undefined) return;
                void check.run({ body: keptIn }).then((r) => { if (r.ok) setChecked({ key, result: r.data }); });
              }}>{passed ? 'Check again' : 'Check the store'}</Button>
            {result === undefined ? <span className={styles.muted}>Silo writes, reads back and removes a scratch table or file there, and leaves nothing behind.</span>
              : passed ? <Badge tone="ok">Every check held</Badge> : <Badge tone="danger">A check failed</Badge>}
          </div>
          {check.error !== undefined ? <ErrorMessage error={check.error} /> : null}
          {steps.length > 0 ? (
            <ol className={styles.plainList} aria-label="The store check">
              {steps.map((s) => (
                <li key={`${s.of}.${s.step}`} className={styles.row}>
                  <Badge tone={s.ok ? 'ok' : 'danger'}>{s.ok ? 'Held' : 'Failed'}</Badge>
                  <span>{s.of === 'files' && steps.some((x) => x.of === 'rows') ? 'Files: ' : ''}{STEP[s.step] ?? s.step}</span>
                  {s.problem !== null ? <span className={styles.muted}>{s.problem}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
          {passed && result !== undefined ? (
            <Checkbox label="I understand, and keep it there" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} hint={result.disclosure} />
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}

/** How to get a store ready: in the words of any system, as each names it. */
function StoreGuide({ needs, onSite }: { needs: StoreNeeds; onSite: boolean }) {
  return (
    <details className={styles.muted}>
      <summary>How to get your store ready</summary>
      <ol>
        <li>Connect the store as you connect any system, with a login of its own for Silo, and run its write tests from its page. Only a system that has passed them can keep a Silo.</li>
        {needs !== 'series' ? (
          <li>For rows: make a schema for Silo ({onSite ? 'a database in MySQL' : 'a dataset in BigQuery, a database in MySQL'}) and let Silo&apos;s login create, read, change and drop tables in it, and nothing outside it. In Postgres, for example: <code>create schema silo_copies; grant usage, create on schema silo_copies to silo_login;</code></li>
        ) : null}
        {needs !== 'warehouse' ? (
          <li>For files: choose a folder for Silo {onSite ? 'on the file share or SFTP server' : 'in the bucket or file store'}, and let the connection&apos;s login put, read, list and delete files under it.</li>
        ) : null}
        {onSite ? (
          <li>This Silo keeps copies on site only: in a database, file share or SFTP server reached through your Silo Agent, as its reads are. A cloud warehouse or bucket is refused.</li>
        ) : (
          <li>A database on site or in your own network is reached through your Silo Agent, as its reads are; Snowflake, Databricks and BigQuery over their own APIs.</li>
        )}
        <li>Then check the store here. Each step says whether it held and, if not, what your system said.</li>
      </ol>
    </details>
  );
}

/** Where a Silo is kept, in words, for its page. */
export function keptInWords(keptIn: { rows: { connectionId: string; schema: string; dialect: string | null } | null; files: { connectionId: string; folder: string } | null; rowsInLake: boolean } | null,
  nameOf: (connectionId: string) => string): string {
  if (keptIn === null) return 'Silo\'s storage';
  const parts: string[] = [];
  if (keptIn.rows !== null) parts.push(`rows in ${nameOf(keptIn.rows.connectionId)}, schema ${keptIn.rows.schema}`);
  if (keptIn.rowsInLake && keptIn.files !== null) parts.push(`rows as Parquet in ${nameOf(keptIn.files.connectionId)}, folder ${keptIn.files.folder}`);
  if (keptIn.files !== null) parts.push(`files in ${nameOf(keptIn.files.connectionId)}, folder ${keptIn.files.folder}`);
  if (keptIn.rows === null && !keptIn.rowsInLake) parts.push('rows in Silo\'s storage');
  if (keptIn.files === null) parts.push('files in Silo\'s storage');
  return `Your own store: ${parts.join('; ')}`;
}
