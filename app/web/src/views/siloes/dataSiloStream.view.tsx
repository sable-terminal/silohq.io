'use client';

// Streaming a Kafka topic into one of the organisation's own tables (ENG-688; Tommy, 22 December 2026, D-1). The next
// step is always marked: choose a Kafka connection, then its topic, and see the messages it holds and its latest records;
// choose the table (a new one made from the topic's fields, or one that exists, its columns matched by name), where to
// start (the topic's first message, or from now on) and what happens to rows that do not fit; then start. Silo reads the
// topic through the connection and loads it batch by batch, as the person who made the stream, each batch whole or not
// at all. "Streams" lists each with how it is going; its owner, or someone who manages the Data Silo, pauses, resumes
// and stops it. A batch that cannot be loaded pauses it and says why: it is tried again, or the stream goes on past it.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, Segmented, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { columnNameOf } from './dataSiloLoad.view.tsx';
import styles from './siloes.view.module.css';

type Preview = Output<'previewDataSiloStream'>;
type Stream = Output<'createDataSiloStream'>;
type ColumnType = Preview['topics'][number]['fields'][number]['type'];

const KEYABLE: ReadonlySet<ColumnType> = new Set<ColumnType>(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']);
const TYPE_WORDS: Record<ColumnType, string> = {
  string: 'Text', integer: 'Whole number', decimal: 'Decimal', double: 'Number', boolean: 'True or false', date: 'Date', timestamp: 'Date and time', json: 'JSON',
};

/** A stream's state in words, with why it is paused. */
function stateOf(s: Stream): { label: string; tone: 'ok' | 'info' | 'warn' | 'danger' | 'neutral' } {
  if (s.status === 'stopped') return { label: 'Stopped', tone: 'neutral' };
  if (s.status === 'running') return s.failureCode !== null ? { label: 'Retrying', tone: 'warn' } : { label: 'Running', tone: 'ok' };
  if (s.pausedBy === 'compute') return { label: 'Paused: compute used', tone: 'warn' };
  if (s.pausedBy === 'failure') return { label: 'Paused: a batch failed', tone: 'danger' };
  return { label: 'Paused', tone: 'info' };
}

export function StreamButton({ databaseId, databaseName }: { databaseId: string; databaseName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Stream from Kafka</Button>
      {open ? <StreamDialog databaseId={databaseId} databaseName={databaseName} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function StreamDialog({ databaseId, databaseName, onClose }: { databaseId: string; databaseName: string; onClose: () => void }) {
  const say = useToast();
  const tables = useQuery('readDataSiloDatabase', { params: { databaseId } });
  const connectionsBlocked = useBlocked('listConnections');
  const connections = useQuery('listConnections', connectionsBlocked === undefined ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const topics = useMutation('previewDataSiloStream');
  const sample = useMutation('previewDataSiloStream');
  const create = useMutation('createDataSiloStream', { invalidates: ['listDataSiloStreams', 'readDataSiloDatabase'] });

  const [connectionId, setConnectionId] = useState('');
  const [found, setFound] = useState<Preview['topics'] | undefined>(undefined);
  const [object, setObject] = useState('');
  const [seen, setSeen] = useState<Preview['sample'] | undefined>(undefined);
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [tableName, setTableName] = useState('');
  const [existing, setExisting] = useState('');
  const [columns, setColumns] = useState<{ include: boolean; column: string; key: boolean }[]>([]);
  const [startFrom, setStartFrom] = useState<'earliest' | 'latest'>('earliest');
  const [badRows, setBadRows] = useState<'stop' | 'skip'>('stop');
  const [percent, setPercent] = useState('5');
  const [made, setMade] = useState<Stream | undefined>(undefined);

  const tableList = tables.data?.tables.filter((t) => t.kind === 'table') ?? [];
  const topic = found?.find((t) => t.object === object);

  const findTopics = async () => {
    setSeen(undefined);
    const r = await topics.run({ body: { connectionId } });
    if (!r.ok) return;
    setFound(r.data.topics);
    if (r.data.topics.length === 1) await readTopic(r.data.topics[0]!.object, r.data.topics);
  };

  const readTopic = async (name: string, list = found) => {
    setObject(name);
    const chosen = list?.find((t) => t.object === name);
    if (chosen === undefined) return;
    const r = await sample.run({ body: { connectionId, object: name } });
    if (!r.ok) return;
    setSeen(r.data.sample);
    setColumns(chosen.fields.map((f) => ({ include: true, column: f.name, key: false })));
    setTableName(columnNameOf(name, new Set(tableList.map((t) => t.name))));
  };

  // A table that exists: each field into the column of its name, where it has one.
  const chooseExisting = (name: string) => {
    setExisting(name);
    const there = tableList.find((t) => t.name === name)?.columns.map((c) => c.name) ?? [];
    setColumns(topic?.fields.map((f) => {
      const match = there.find((c) => c.toLowerCase() === f.name.toLowerCase());
      return { include: match !== undefined, column: match ?? '', key: false };
    }) ?? []);
  };
  const existingColumns = tableList.find((t) => t.name === existing)?.columns.map((c) => c.name) ?? [];

  const included = topic === undefined ? [] : columns.map((c, i) => ({ ...c, field: topic.fields[i]!.name, type: topic.fields[i]!.type })).filter((c) => c.include);
  const key = target === 'new' ? included.filter((c) => c.key && KEYABLE.has(c.type)).map((c) => c.column) : [];
  const ready = topic !== undefined && seen !== undefined && included.length > 0 && included.every((c) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(c.column))
    && (target === 'new' ? /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(tableName) : existing !== '');

  const go = async () => {
    if (!ready) return;
    const r = await create.run({ body: {
      databaseId, connectionId, object, startFrom,
      table: target === 'new' ? { kind: 'new', name: tableName } : { kind: 'existing', name: existing },
      mapping: included.map((c) => ({ field: c.field, column: c.column })),
      ...(key.length > 0 ? { key } : {}),
      maxRejectedPercent: badRows === 'stop' ? 0 : Number(percent),
    } });
    if (r.ok) {
      setMade(r.data);
      say(`Streaming into ${r.data.table}`);
    }
  };

  if (made !== undefined) {
    return (
      <Dialog open onClose={onClose} title={`Streaming into ${made.table}`}>
        <div className={styles.stack}>
          <Banner tone="ok" title={`The stream is running. New messages are loaded into ${made.table} every ${made.everySeconds} seconds.`}>
            <p>{made.startFrom === 'earliest' ? 'It starts with the topic\'s first message.' : 'It loads the messages that arrive from now on.'} You can follow it, pause it and stop it under Streams.</p>
          </Banner>
          <FormActions><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} title={`Stream from Kafka into ${databaseName}`} size="lg" busy={topics.pending || sample.pending || create.pending}
      description="Silo reads the topic through the connection and loads it batch by batch, as you. Each batch reaches the table whole or not at all.">
      <div className={styles.stack}>
        <div className={styles.rowEnd}>
          <SelectField label="Kafka connection" value={connectionId} onChange={(e) => { setConnectionId(e.target.value); setFound(undefined); setSeen(undefined); setObject(''); }}
            placeholder="Choose a connection" options={(connections.data?.connections ?? []).filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: c.name }))} />
        </div>
        <FormActions>
          <Button variant={found === undefined ? 'primary' : 'secondary'} pending={topics.pending} disabled={connectionId === ''} onClick={() => void findTopics()}>
            {found === undefined ? 'Find its topics' : 'Find them again'}
          </Button>
        </FormActions>
        {topics.error !== undefined ? <ErrorMessage error={topics.error} /> : null}
        {found !== undefined && found.length > 1 ? (
          <SelectField label="Topic" value={object} onChange={(e) => void readTopic(e.target.value)} placeholder="Choose a topic"
            options={found.map((t) => ({ value: t.object, label: `${t.label} (${t.topic})` }))} />
        ) : null}
        {sample.error !== undefined ? <ErrorMessage error={sample.error} /> : null}

        {topic !== undefined && seen !== undefined && seen !== null ? (
          <>
            <p className={styles.muted}>
              {topic.label}, the topic <span className={styles.mono}>{topic.topic}</span>: {plural(seen.messagesHeld, 'message')} held in {plural(seen.partitions, 'partition')}.
              {seen.rows.length > 0 ? ' Its latest records:' : ' It holds no records yet.'}
            </p>
            {seen.rows.length > 0 ? (
              <div className={styles.resultGrid}>
                <DataTable label="Latest records" dense rows={seen.rows.map((values, i) => ({ i, values }))} rowKey={(r) => String(r.i)}
                  columns={seen.columns.map((c, j) => ({ id: `c${j}`, header: c, cell: (r: { values: (string | null)[] }) => (r.values[j] === null ? <span className={styles.muted}>null</span> : <span className={styles.mono}>{r.values[j]}</span>) }))} />
              </div>
            ) : null}
            {seen.rejected.length > 0 ? (
              <Banner tone="warn" title="Some of its latest messages could not be made records">
                <ul className={styles.code}>{seen.rejected.map((r, i) => <li key={i}>{r}</li>)}</ul>
              </Banner>
            ) : null}

            <Segmented label="Into" name="stream-target" value={target} onChange={(v) => { setTarget(v); if (v === 'existing' && existing !== '') chooseExisting(existing); if (v === 'new') setColumns(topic.fields.map((f) => ({ include: true, column: f.name, key: false }))); }}
              options={[{ value: 'new', label: 'A new table' }, { value: 'existing', label: 'A table that exists' }]} />
            {target === 'new' ? (
              <TextField label="New table's name" value={tableName} onChange={(e) => setTableName(e.target.value)} hint={`Made in ${databaseName} now, from the fields you include below.`} />
            ) : (
              <SelectField label="Table" value={existing} onChange={(e) => chooseExisting(e.target.value)} placeholder="Choose a table"
                options={tableList.map((t) => ({ value: t.name, label: t.name }))} />
            )}

            <DataTable label="Fields" dense rows={topic.fields.map((f, i) => ({ f, i }))} rowKey={(r) => String(r.i)} columns={[
              { id: 'use', header: 'Load', width: 'sm', cell: ({ f, i }) => (
                <input type="checkbox" aria-label={`Load ${f.name}`} checked={columns[i]?.include ?? false}
                  onChange={(e) => setColumns((now) => now.map((c, j) => (j === i ? { ...c, include: e.target.checked } : c)))} />
              ) },
              { id: 'field', header: 'In the topic', primary: true, cell: ({ f }) => <span className={styles.mono}>{f.name}</span> },
              { id: 'to', header: target === 'new' ? 'Column' : 'Into column', cell: ({ f, i }) => (target === 'new' ? (
                <TextField label={`Column for ${f.name}`} hideLabel value={columns[i]?.column ?? ''}
                  onChange={(e) => setColumns((now) => now.map((c, j) => (j === i ? { ...c, column: e.target.value } : c)))} />
              ) : (
                <SelectField label={`Column for ${f.name}`} hideLabel value={columns[i]?.column ?? ''} placeholder="Leave it out"
                  onChange={(e) => setColumns((now) => now.map((c, j) => (j === i ? { ...c, column: e.target.value, include: e.target.value !== '' } : c)))}
                  options={existingColumns.map((name) => ({ value: name, label: name }))} />
              )) },
              ...(target === 'new' ? [
                { id: 'type', header: 'Type', cell: ({ f }: { f: { type: ColumnType } }) => TYPE_WORDS[f.type] },
                { id: 'key', header: 'Identifies a row', width: 'sm' as const, cell: ({ f, i }: { f: { name: string; type: ColumnType }; i: number }) => (
                  <input type="checkbox" aria-label={`${f.name} identifies a row`} disabled={!KEYABLE.has(f.type) || columns[i]?.include !== true}
                    title={KEYABLE.has(f.type) ? undefined : 'A floating-point or JSON column cannot identify a row'} checked={KEYABLE.has(f.type) && columns[i]?.key === true}
                    onChange={(e) => setColumns((now) => now.map((c, j) => (j === i ? { ...c, key: e.target.checked } : c)))} />
                ) },
              ] : []),
            ]} />
            {target === 'new' ? (
              <p className={styles.muted}>{key.length > 0
                ? `${key.join(', ')} ${key.length === 1 ? 'identifies' : 'identify'} a row: a message whose ${key.length === 1 ? 'value is' : 'values are'} already there replaces its row, so the table keeps the latest of each.`
                : 'Tick the fields that identify a row to keep only the latest of each. Without them, every message is a new row.'}</p>
            ) : null}

            <Segmented label="Start with" name="stream-start" value={startFrom} onChange={setStartFrom}
              options={[{ value: 'earliest', label: 'The topic\'s first message' }, { value: 'latest', label: 'Messages from now on' }]} />
            <Segmented label="Rows whose values do not fit their columns" name="stream-bad-rows" value={badRows} onChange={setBadRows}
              options={[{ value: 'stop', label: 'Pause the stream, and show why' }, { value: 'skip', label: 'Leave them out' }]} />
            {badRows === 'skip' ? (
              <SelectField label="At most" value={percent} onChange={(e) => setPercent(e.target.value)}
                options={['1', '5', '10', '25', '50'].map((p) => ({ value: p, label: `${p}% of a batch's rows` }))}
                hint="More than this in a batch, and the batch is not loaded: the stream pauses and says why. Those left out are counted." />
            ) : null}
            {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
            <FormActions>
              <Button variant="primary" pending={create.pending} blocked={create.blocked} disabled={!ready} onClick={() => void go()}>Start the stream</Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </FormActions>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

export function Streams({ names }: { names: ReadonlyMap<string, string> }) {
  const list = useQuery('listDataSiloStreams', { query: { limit: 100 } });
  const [open, setOpen] = useState<Stream | undefined>(undefined);
  const live = (list.data?.streams ?? []).some((s) => s.status === 'running');
  useRefreshWhile(live, list.refetch, 5000);
  return (
    <Section title="Streams" description={list.data?.mayManage === true
      ? 'Kafka topics streamed into the organisation\'s databases, and how each is going.'
      : 'Kafka topics you stream into databases, and how each is going. Only you see these.'}>
      <QueryView query={list} what="streams" isEmpty={(d) => d.streams.length === 0}
        empty={<EmptyNote>None yet. Stream a Kafka topic into a table from a database's tables.</EmptyNote>}>
        {(d) => (
          <DataTable label="Streams" dense rows={d.streams} rowKey={(s) => s.id} columns={[
            { id: 'into', header: 'Into', primary: true, cell: (s) => <span className={styles.mono}>{names.get(s.databaseId) ?? 'a database'}.{s.table}</span> },
            { id: 'from', header: 'From', cell: (s) => <span className={styles.mono}>{s.object}</span> },
            { id: 'state', header: 'State', cell: (s) => <Badge tone={stateOf(s).tone}>{stateOf(s).label}</Badge> },
            { id: 'rows', header: 'Rows', align: 'end', cell: (s) => formatNumber(s.rowsLoaded) },
            { id: 'left', header: 'Left out', align: 'end', cell: (s) => formatNumber(s.rowsRejected) },
            { id: 'last', header: 'Last batch', width: 'sm', cell: (s) => (s.lastBatchAt === null ? <span className={styles.muted}>None yet</span> : <Time value={s.lastBatchAt} />) },
            { id: 'open', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (s) => <Button size="sm" variant="ghost" onClick={() => setOpen(s)}>Open</Button> },
          ]} />
        )}
      </QueryView>
      {open !== undefined ? <StreamDetail stream={open} name={`${names.get(open.databaseId) ?? 'a database'}.${open.table}`} onClose={() => setOpen(undefined)} /> : null}
    </Section>
  );
}

function StreamDetail({ stream, name, onClose }: { stream: Stream; name: string; onClose: () => void }) {
  const say = useToast();
  const read = useQuery('readDataSiloStream', { params: { streamId: stream.id } });
  const now = read.data ?? stream;
  useRefreshWhile(now.status === 'running', read.refetch, 3000);
  const pause = useMutation('pauseDataSiloStream', { invalidates: ['readDataSiloStream', 'listDataSiloStreams'] });
  const resume = useMutation('resumeDataSiloStream', { invalidates: ['readDataSiloStream', 'listDataSiloStreams'] });
  const stop = useMutation('stopDataSiloStream', { invalidates: ['readDataSiloStream', 'listDataSiloStreams'] });
  const [stopping, setStopping] = useState(false);
  const [allow, setAllow] = useState('');
  const failed = now.status === 'paused' && now.pausedBy === 'failure';
  const lastFailed = now.batches?.[0]?.status === 'failed' ? now.batches[0] : undefined;

  const resumeIt = async (body: { pastFailedBatch?: boolean; maxRejectedPercent?: number }) => {
    const r = await resume.run({ params: { streamId: stream.id }, body });
    if (r.ok) say(body.pastFailedBatch === true ? 'Resumed past the batch' : 'Resumed');
  };
  const pauseIt = async () => {
    const r = await pause.run({ params: { streamId: stream.id } });
    if (r.ok) say('Paused');
  };

  return (
    <Dialog open onClose={onClose} title={`Stream into ${name}`} size="lg">
      <div className={styles.stack}>
        <p className={styles.muted}>
          From <span className={styles.mono}>{now.object}</span>, {now.startFrom === 'earliest' ? 'from the topic\'s first message' : 'from when it was made'};
          {' '}{now.mine ? 'made by you' : 'made by someone else'} <Time value={now.createdAt} />. <Badge tone={stateOf(now).tone}>{stateOf(now).label}</Badge>
        </p>
        <p>
          {plural(now.rowsLoaded, 'row')} loaded in {plural(now.batchesLoaded, 'batch', 'batches')}{now.rowsRejected > 0 ? `, ${plural(now.rowsRejected, 'row')} left out` : ''}.
          {now.messagesSkipped > 0 ? ` ${plural(now.messagesSkipped, 'message')} passed over when it was resumed past a batch.` : ''}
        </p>
        {now.messagesExpired > 0 ? (
          <Banner tone="warn" title={`${plural(now.messagesExpired, 'message')} had gone from the topic before Silo read ${now.messagesExpired === 1 ? 'it' : 'them'}`}>
            The topic keeps messages for a limited time. Keep them longer there, or keep the stream running, so none are missed.
          </Banner>
        ) : null}
        {now.failureMessage !== null ? (
          <Banner tone={failed ? 'danger' : 'warn'} title={now.failureMessage}>
            {now.status === 'running' ? <p>It is tried again shortly.</p> : null}
            {lastFailed !== undefined && lastFailed.reasons.length > 0 ? <ul className={styles.code}>{lastFailed.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul> : null}
          </Banner>
        ) : null}
        {failed ? (
          <SelectField label="When resumed, leave out rows that do not fit" value={allow} onChange={(e) => setAllow(e.target.value)} placeholder={`As now: ${now.maxRejectedPercent}% of a batch`}
            options={['1', '5', '10', '25', '50'].map((p) => ({ value: p, label: `Up to ${p}% of a batch's rows` }))}
            hint="Try the batch again allowing this share of its rows to be left out, or go on past it: its messages are then not loaded." />
        ) : null}
        {now.batches !== undefined && now.batches.length > 0 ? (
          <DataTable label="Latest batches" dense rows={now.batches} rowKey={(b) => String(b.sequence)} columns={[
            { id: 'when', header: 'Started', width: 'sm', cell: (b) => <Time value={b.startedAt} /> },
            { id: 'state', header: 'State', primary: true, cell: (b) => <Badge tone={b.status === 'loaded' ? 'ok' : b.status === 'failed' ? 'danger' : 'info'}>{b.status === 'loaded' ? 'Loaded' : b.status === 'failed' ? 'Not loaded' : 'Loading'}</Badge> },
            { id: 'messages', header: 'Messages', align: 'end', cell: (b) => formatNumber(b.messages) },
            { id: 'rows', header: 'Rows', align: 'end', cell: (b) => (b.rowsLoaded === null ? <span className={styles.muted}>Loaded earlier</span> : formatNumber(b.rowsLoaded)) },
            { id: 'left', header: 'Left out', align: 'end', cell: (b) => formatNumber(b.rowsRejected ?? 0) },
          ]} />
        ) : null}
        {pause.error !== undefined ? <ErrorMessage error={pause.error} /> : null}
        {resume.error !== undefined ? <ErrorMessage error={resume.error} /> : null}
        <FormActions>
          {now.status === 'running' ? <Button pending={pause.pending} onClick={() => void pauseIt()}>Pause</Button> : null}
          {now.status === 'paused' && !failed ? <Button variant="primary" pending={resume.pending} onClick={() => void resumeIt({})}>Resume</Button> : null}
          {failed ? (
            <>
              <Button variant="primary" pending={resume.pending} onClick={() => void resumeIt(allow === '' ? {} : { maxRejectedPercent: Number(allow) })}>Try the batch again</Button>
              <Button pending={resume.pending} onClick={() => void resumeIt({ pastFailedBatch: true })}>Go on past it</Button>
            </>
          ) : null}
          {now.status !== 'stopped' ? <Button variant="ghost" onClick={() => setStopping(true)}>Stop the stream</Button> : null}
          <Button variant="ghost" onClick={onClose}>Done</Button>
        </FormActions>
      </div>
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} title={`Stop the stream into ${now.table}?`} confirmLabel="Stop it" tone="danger" done="Stopped"
        onConfirm={() => stop.run({ params: { streamId: stream.id } })}>
        <p>It reads nothing more from the topic. The rows it loaded stay in the table, and another stream can fill the table.</p>
      </ConfirmDialog>
    </Dialog>
  );
}
