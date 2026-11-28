'use client';

// A media set's folder syncs (D312): a folder on an SFTP server or a file share kept in step with
// the set on a schedule, new and changed files only (by size, time and hash). Each sync says what
// its last run did, in counts; it can be run now, or removed (its items stay).

import { useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './files.view.module.css';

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
  const set = useMutation('setMediaSync', { invalidates: ['listMediaSyncs'] });
  const [connectionId, setConnectionId] = useState('');
  const [folder, setFolder] = useState('');
  const [pattern, setPattern] = useState('*');
  const [schedule, setSchedule] = useState(SCHEDULES[0]!.value);
  return (
    <Dialog open onClose={onClose} title="Keep a folder in step" size="md" busy={set.pending}
      description="New and changed files in the folder are added on the schedule, as you; a file changed at its source replaces its item.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await set.run({ params: { mediaSetId }, body: { connectionId, folder: folder.trim(), pattern: pattern.trim() || '*', schedule } });
        if (r.ok) onClose();
      }}>
        <SelectField label="From" value={connectionId} placeholder="Choose an SFTP or file share connection" onChange={(e) => setConnectionId(e.target.value)}
          options={(connections.data?.connections ?? []).filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: c.name }))} />
        <TextField label="Folder" required value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} hint="Under the connection's own folder, such as photos/site-a." />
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
  const run = useMutation('runMediaSyncNow', { invalidates: ['listMediaSyncs', 'listMediaItems', 'getMediaSet'] });
  const remove = useMutation('removeMediaSync', { invalidates: ['listMediaSyncs'] });
  const [adding, setAdding] = useState(false);
  const list = syncs.data?.syncs ?? [];
  if (!adds && list.length === 0) return null;
  return (
    <Section title="Folders kept in step" description="Files from an SFTP server or a file share, added as they arrive or change.">
      {list.length === 0 ? <p className={styles.muted}>None yet.</p> : (
        <ul className={styles.plainList}>
          {list.map((s) => (
            <li key={s.id} className={styles.rowBetween}>
              <span className={styles.stackTight}>
                <span><span className={styles.mono}>{s.folder}/{s.pattern}</span> {s.status === 'paused' ? <Badge tone="warn">Paused after failures</Badge> : null}</span>
                <span className={styles.muted}>{outcomeText(s.lastOutcome)}{s.lastRunAt !== null ? <>, <Time value={s.lastRunAt} /></> : null}</span>
              </span>
              {adds ? (
                <span className={styles.row}>
                  <Button size="sm" pending={run.pending} blocked={run.blocked} onClick={() => void run.run({ params: { mediaSetId, syncId: s.id } }).then((r) => {
                    if (!r.ok) return;
                    say(outcomeText(r.data));
                    onRan();
                  })}>Run now</Button>
                  <Button size="sm" variant="ghost" pending={remove.pending} onClick={() => void remove.run({ params: { mediaSetId, syncId: s.id } })}>Stop</Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
      {adds ? <Button size="sm" icon="plus" onClick={() => setAdding(true)}>Keep a folder in step</Button> : null}
      {adding ? <NewSync mediaSetId={mediaSetId} onClose={() => setAdding(false)} /> : null}
    </Section>
  );
}
