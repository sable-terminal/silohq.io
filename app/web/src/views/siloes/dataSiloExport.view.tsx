// Exports from the Data Silo (ENG-703; Tommy, 22 December 2026, D-16: "allow the user to export their data at any
// stage"). A database the person may read, or the Warehouse for someone who manages its Silo, is exported in the
// background as Parquet files with schema.json beside them; each file is downloaded here in pieces, checked against
// its checksum. An export is never stopped by the compute allowance. Only the person who asked sees their exports.
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { isApiError } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { formatBytes, formatNumber, plural } from '../../utils/format.util.ts';
import styles from './siloes.view.module.css';

type Export = Output<'listDataSiloExports'>['exports'][number];
type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';
const STATUS: Record<Export['status'], { label: string; tone: Tone }> = {
  queued: { label: 'Waiting to start', tone: 'neutral' }, running: { label: 'Exporting', tone: 'info' }, succeeded: { label: 'Ready', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};

const hexOf = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Starts an export: of a database the person may read, or (without one) the Warehouse. */
export function ExportButton({ databaseId, label = 'Export' }: { databaseId?: string; label?: string }) {
  const say = useToast();
  const start = useMutation('startDataSiloExport', { invalidates: ['listDataSiloExports'] });
  return (
    <>
      <Button icon="download" pending={start.pending} blocked={start.blocked}
        onClick={() => void start.run({ body: databaseId === undefined ? {} : { databaseId } })
          .then((r) => r.ok && say('Export started: it is made in the background. Download its files from Your exports when it is ready.'))}>{label}</Button>
      {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
    </>
  );
}

/** The person's own exports: how each went, and its files to download while it is kept. */
export function Exports({ names }: { names?: ReadonlyMap<string, string> }) {
  const list = useQuery('listDataSiloExports', { query: { limit: 25 } });
  const [open, setOpen] = useState<string | undefined>(undefined);
  const working = (list.data?.exports ?? []).some((e) => e.status === 'queued' || e.status === 'running');
  useRefreshWhile(working, list.refetch, 2000);
  const what = (e: Export): string => (e.databaseId === null ? 'The Warehouse' : names?.get(e.databaseId) ?? 'A database');
  const shown = list.data?.exports.find((e) => e.id === open);
  return (
    <Section title="Your exports" description="Exports you made, as Parquet files with their schema. Exporting is never stopped by your compute allowance. Only you see these.">
      <QueryView query={list} what="your exports" isEmpty={(d) => d.exports.length === 0} empty={<EmptyNote>None yet. Export a database from its tables.</EmptyNote>}>
        {(d) => (
          <DataTable label="Your exports" dense rows={d.exports} rowKey={(e) => e.id} columns={[
            { id: 'when', header: 'When', width: 'sm', cell: (e) => <Time value={e.queuedAt} /> },
            { id: 'what', header: 'Of', primary: true, cell: (e) => what(e) },
            { id: 'state', header: 'State', cell: (e) => <Badge tone={e.removedAt !== null ? 'neutral' : STATUS[e.status].tone}>{e.removedAt !== null ? 'Removed' : STATUS[e.status].label}</Badge> },
            { id: 'rows', header: 'Rows', align: 'end', cell: (e) => (e.rows === null ? '—' : formatNumber(e.rows)) },
            { id: 'size', header: 'Size', align: 'end', cell: (e) => (e.bytes === null ? '—' : formatBytes(e.bytes)) },
            { id: 'kept', header: 'Kept until', cell: (e) => (e.expiresAt === null || e.removedAt !== null ? '—' : <Time value={e.expiresAt} />) },
            { id: 'open', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (e) => <Button size="sm" variant="ghost" onClick={() => setOpen(e.id)}>Open</Button> },
          ]} />
        )}
      </QueryView>
      {shown !== undefined ? <Dialog open onClose={() => setOpen(undefined)} title={`Export of ${shown.databaseId === null ? 'the Warehouse' : what(shown)}`}>
        <ExportFiles exported={shown} />
      </Dialog> : null}
    </Section>
  );
}

function ExportFiles({ exported }: { exported: Export }) {
  const say = useToast();
  const { api } = useData();
  // The export as it is now, read on its own while it is made, so the dialog shows its files as soon as it is ready.
  const one = useQuery('readDataSiloExport', { params: { exportId: exported.id } });
  const latest = one.data ?? exported;
  useRefreshWhile(latest.status === 'queued' || latest.status === 'running', one.refetch, 2000);
  const cancel = useMutation('cancelDataSiloExport', { invalidates: ['listDataSiloExports', 'readDataSiloExport'] });
  const [saving, setSaving] = useState<{ name: string; done: number; total: number } | undefined>(undefined);
  const [failed, setFailed] = useState<unknown>(undefined);

  /** Reads a file in pieces, checks the whole against its SHA-256, then hands it to the browser. */
  async function save(file: 'schema' | number, label: string) {
    setFailed(undefined);
    setSaving({ name: label, done: 0, total: 0 });
    try {
      const pieces: Uint8Array<ArrayBuffer>[] = [];
      let offset = 0;
      let meta: { name: string; contentType: string; totalBytes: number; sha256: string } | undefined;
      do {
        const r = await api.call('downloadDataSiloExport', { params: { exportId: exported.id }, query: { file, offset } });
        meta = r;
        const bytes = Uint8Array.from(atob(r.content), (c) => c.charCodeAt(0));
        if (bytes.length === 0 && offset < r.totalBytes) throw new Error('the file stopped short');
        pieces.push(bytes);
        offset += bytes.length;
        setSaving({ name: label, done: offset, total: r.totalBytes });
      } while (offset < meta.totalBytes);
      const blob = new Blob(pieces, { type: meta.contentType });
      if (hexOf(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())) !== meta.sha256) throw new Error('the file did not match its checksum; try again');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = meta.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      say(`Saved ${meta.name}, checked against its checksum`);
    } catch (error) {
      setFailed(error);
    } finally {
      setSaving(undefined);
    }
  }

  const e = latest;
  return (
    <div className={styles.stack}>
      {e.status === 'queued' || e.status === 'running' ? (
        <Banner tone="info" title="Exporting" action={<Button variant="ghost" pending={cancel.pending} onClick={() => void cancel.run({ params: { exportId: e.id } })}>Cancel</Button>}>
          It is made in the background. Its files appear here when it is ready.
        </Banner>
      ) : null}
      {cancel.error !== undefined ? <ErrorMessage error={cancel.error} /> : null}
      {e.status === 'failed' ? <Banner tone="danger" title="The export failed">{e.failureMessage ?? 'Start it again.'}</Banner> : null}
      {e.status === 'cancelled' ? <Banner title="Cancelled">Nothing was kept.</Banner> : null}
      {e.removedAt !== null ? <Banner title="Its files were removed">They were kept until <Time value={e.expiresAt ?? e.removedAt} />. Export it again for new files.</Banner> : null}
      {e.status === 'succeeded' && e.removedAt === null ? (
        <>
          <p className={styles.muted}>
            {plural(e.tables ?? 0, 'table')}, {plural(e.rows ?? 0, 'row')}, kept until <Time value={e.expiresAt!} />.
            Whole numbers, floating-point numbers and true-or-false values are written as such; every other value as the Data Silo's own text, exactly. schema.json names each column's type.
          </p>
          {saving !== undefined ? <Banner tone="info" title={`Saving ${saving.name}`}>{saving.total > 0 ? `${formatBytes(saving.done)} of ${formatBytes(saving.total)}` : 'Starting'}</Banner> : null}
          {failed !== undefined ? <ErrorMessage error={isApiError(failed) ? failed : new Error(failed instanceof Error ? failed.message : 'The file could not be saved')} /> : null}
          <DataTable label="Files" dense rows={[{ index: -1, table: 'schema.json', part: 0, name: 'schema.json', rows: 0, bytes: 0 }, ...e.files]} rowKey={(f) => String(f.index)} columns={[
            { id: 'name', header: 'File', primary: true, cell: (f) => <span className={styles.mono}>{f.name}</span> },
            { id: 'rows', header: 'Rows', align: 'end', cell: (f) => (f.index < 0 ? '—' : formatNumber(f.rows)) },
            { id: 'size', header: 'Size', align: 'end', cell: (f) => (f.index < 0 ? '—' : formatBytes(f.bytes)) },
            { id: 'get', header: <span className="visually-hidden">Download</span>, align: 'end', cell: (f) => (
              <Button size="sm" icon="download" disabled={saving !== undefined} onClick={() => void save(f.index < 0 ? 'schema' : f.index, f.name)}>Download</Button>
            ) },
          ]} />
          {e.leftOut.length > 0 ? (
            <Banner tone="warn" title={`${plural(e.leftOut.length, 'table')} left out`}>
              <ul className={styles.plainList}>{e.leftOut.map((l) => <li key={l.table}><span className={styles.mono}>{l.table}</span>: {l.reason}</li>)}</ul>
            </Banner>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
