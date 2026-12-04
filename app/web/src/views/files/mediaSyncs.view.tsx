'use client';

// A media set's folder syncs (D312): a folder on an SFTP server or a file share, or a cloud drive
// or bucket listed by its API (an object of the connection whose manifest says it lists files),
// kept in step with the set on a schedule, new and changed files only (by the provider's checksum,
// or size, time and hash). Each sync says what
// its last run did, in counts; it can be run now, or removed (its items stay).

import { isActive, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import { useCallback, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './files.view.module.css';
import { useAction } from '../../hooks/action.hook.ts';

const SCHEDULES = [
  { value: '0 * * * *', label: 'Every hour' }, { value: '*/15 * * * *', label: 'Every 15 minutes' }, { value: '0 */6 * * *', label: 'Every six hours' },
  { value: '0 2 * * *', label: 'Every night at 02:00' },
];

type Outcome = { listed: number; added: number; replaced: number; unchanged: number; left: number; tooLarge: number; refused: number; failure: string | null };

export function outcomeText(o: Outcome | null): string {
  if (o === null) return 'Not run yet';
  if (o.failure !== null) return `Failed: ${o.failure.replaceAll('_', ' ')}`;
  const parts = [
    `${plural(o.listed, 'file')} matched`, o.added > 0 ? `${o.added} added` : '', o.replaced > 0 ? `${o.replaced} replaced` : '',
    o.left > 0 ? `${o.left} left for the next run` : '', o.tooLarge > 0 ? `${o.tooLarge} over 25 MB, not taken` : '', o.refused > 0 ? `${o.refused} not media` : '',
  ].filter(Boolean);
  return parts.join(', ');
}

function NewSync({ mediaSetId, onClose }: { mediaSetId: string; onClose: () => void }) {
  const connections = useQuery('listConnections', { query: { limit: 500 } }, { staleMs: 5 * 60_000 });
  const set = useAction('setMediaSync', { said: 'Sync saved',  invalidates: ['listMediaSyncs'] });
  const [connectionId, setConnectionId] = useState('');
  const [reads, setReads] = useState<'folder' | 'object'>('folder');
  const [folder, setFolder] = useState('');
  const [pattern, setPattern] = useState('*');
  const [schedule, setSchedule] = useState(SCHEDULES[0]!.value);
  return (
    <Dialog open onClose={onClose} title="Keep a folder in step" size="md" busy={set.pending}
      description="New and changed files in the folder are added on the schedule, as you; a file changed at its source replaces its item.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const where = reads === 'folder' ? { folder: folder.trim() } : { object: folder.trim() };
        const r = await set.run({ params: { mediaSetId }, body: { connectionId, ...where, pattern: pattern.trim() || '*', schedule } });
        if (r.ok) onClose();
      }}>
        <SelectField label="From" value={connectionId} placeholder="Choose a connection" onChange={(e) => setConnectionId(e.target.value)}
          options={(connections.data?.connections ?? []).filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: c.name }))} />
        <SelectField label="It reads" value={reads} onChange={(e) => setReads(e.target.value as typeof reads)} options={[
          { value: 'folder', label: 'A folder (an SFTP server or a file share)' }, { value: 'object', label: 'A listing (a cloud drive or a bucket, by its API)' },
        ]} />
        <TextField label={reads === 'folder' ? 'Folder' : 'Listing'} required value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false}
          hint={reads === 'folder' ? 'Under the connection\'s own folder, such as photos/site-a.' : 'The connection\'s object that lists files, as its manifest names it.'} />
        <TextField label="Files" value={pattern} onChange={(e) => setPattern(e.target.value)} spellCheck={false} hint="* for anything, such as *.jpg." />
        <SelectField label="How often" value={schedule} onChange={(e) => setSchedule(e.target.value)} options={SCHEDULES} />
        {set.error !== undefined ? <ErrorMessage error={set.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={set.pending} disabled={connectionId === '' || folder.trim() === ''}>Keep it in step</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

export function MediaSyncs({ mediaSetId, adds, onRan }: { mediaSetId: string; adds: boolean; onRan: () => void }) {
  const say = useToast();
  const syncs = useQuery('listMediaSyncs', { params: { mediaSetId } });
  // Background work (4 Dec 2026): run as a job; its outcome shows on the sync once it is done.
  const run = useMutation('startMediaSyncRun', { invalidates: ['listMyBackgroundJobs'] });
  const job = useJobFor('media_sync_run', 'mediaSetId', mediaSetId);
  const { cache } = useData();
  const ran = useCallback(() => {
    cache.invalidate((n) => n === 'listMediaSyncs' || n === 'listMediaItems' || n === 'getMediaSet');
    onRan();
  }, [cache, onRan]);
  useWhenDone(job, ran);
  const running = job !== undefined && isActive(job);
  const remove = useAction('removeMediaSync', { failures: 'toast', said: 'Sync stopped',  invalidates: ['listMediaSyncs'] });
  const [adding, setAdding] = useState(false);
  const list = syncs.data?.syncs ?? [];
  if (!adds && list.length === 0) return null;
  return (
    <Section title="Folders kept in step" description="Files from an SFTP server or a file share, added as they arrive or change.">
      {list.length === 0 ? <EmptyNote>None yet.</EmptyNote> : (
        <ul className={styles.plainList}>
          {list.map((s) => (
            <li key={s.id} className={styles.rowBetween}>
              <span className={styles.stackTight}>
                <span><span className={styles.mono}>{s.folder ?? s.object}/{s.pattern}</span> {s.status === 'paused' ? <Badge tone="warn">Paused after failures</Badge> : null}</span>
                <span className={styles.muted}>{outcomeText(s.lastOutcome)}{s.lastRunAt !== null ? <>, <Time value={s.lastRunAt} /></> : null}</span>
              </span>
              {adds ? (
                <span className={styles.row}>
                  <Button size="sm" pending={run.pending || (running && job?.subject['syncId'] === s.id)} blocked={run.blocked} onClick={() => void run.run({ params: { mediaSetId, syncId: s.id } }).then((r) => {
                    if (r.ok) say('Running it now: what it found shows here when it is done');
                  })}>Run now</Button>
                  <Button size="sm" variant="ghost" pending={remove.pending} onClick={() => void remove.run({ params: { mediaSetId, syncId: s.id } })}>Stop</Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
      {adds ? <div><Button size="sm" icon="plus" onClick={() => setAdding(true)}>Keep a folder in step</Button></div> : null}
      {adding ? <NewSync mediaSetId={mediaSetId} onClose={() => setAdding(false)} /> : null}
    </Section>
  );
}

/** D312: a virtual set's files, listed from its source now under the viewer's own access, a page at a time; one opened from the source. */
export function VirtualGallery({ mediaSetId }: { mediaSetId: string }) {
  const [offset, setOffset] = useState(0);
  const listing = useQuery('listVirtualMediaItems', { params: { mediaSetId }, query: { offset, limit: 60 } }, { keepPrevious: true });
  const open = useMutation('openVirtualMediaItem');
  const [shown, setShown] = useState<{ name: string; url: string; kind: string | null } | undefined>();
  const view = async (ref: string, name: string, kind: string | null) => {
    const r = await open.run({ params: { mediaSetId }, body: { ref } });
    if (!r.ok) return;
    const bytes = Uint8Array.from(atob(r.data.content), (c) => c.charCodeAt(0));
    if (shown !== undefined) URL.revokeObjectURL(shown.url);
    setShown({ name, kind, url: URL.createObjectURL(new Blob([bytes], { type: r.data.contentType })) });
  };
  return (
    <Section title="Its files, where they sit" description="Read from the source now, under your own access to it; nothing is copied into Silo.">
      {listing.status === 'error' ? <ErrorMessage error={listing.error} onRetry={listing.refetch} /> : listing.data === undefined ? null : (
        <>
          <p className={styles.muted}>{plural(listing.data.total, 'file')}</p>
          <ul className={styles.plainList}>
            {listing.data.items.map((f) => (
              <li key={f.ref} className={styles.rowBetween}>
                <span>{f.name} <span className={styles.muted}>{(f.sizeBytes / 1024).toFixed(0)} KB</span></span>
                <Button size="sm" pending={open.pending} disabled={f.sizeBytes > 25 * 1024 * 1024} onClick={() => void view(f.ref, f.name, f.kind)}>
                  {f.sizeBytes > 25 * 1024 * 1024 ? 'Too large to open here' : 'Open'}
                </Button>
              </li>
            ))}
          </ul>
          <span className={styles.row}>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 60))}>Previous</Button>
            <Button size="sm" disabled={listing.data.next === null} onClick={() => setOffset(listing.data!.next ?? offset)}>Next</Button>
          </span>
        </>
      )}
      {open.error !== undefined ? <ErrorMessage error={open.error} /> : null}
      {shown !== undefined ? (
        <Dialog open onClose={() => { URL.revokeObjectURL(shown.url); setShown(undefined); }} title={shown.name} size="lg">
          {shown.kind === 'image' ? <img src={shown.url} alt={shown.name} className={styles.virtualImage} />
            : shown.kind === 'video' ? <video src={shown.url} controls className={styles.virtualImage} />
              : <a href={shown.url} download={shown.name}>Save {shown.name}</a>}
        </Dialog>
      ) : null}
    </Section>
  );
}
