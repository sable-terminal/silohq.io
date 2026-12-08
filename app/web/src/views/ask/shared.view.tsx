'use client';

// Shared workspaces (8 Dec 2026, WS5): a thread a colleague shared, read by the person it was shared with. Its questions
// are the owner's words, shared by them; each answer is run again as the reader, under their own access now, so what
// they may not see stays out. Nothing of the owner's results is shown. And the owner's dialog to share and revoke.

import { useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField } from '../../components/field.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { ResultByRef } from '../../results/result.result.tsx';
import styles from './ask.view.module.css';

export function SharedThread({ threadId }: { threadId: string }) {
  const people = useDirectory();
  const read = useQuery('readSharedAskThread', { params: { threadId } });
  return (
    <QueryView query={read} what="The shared thread">
      {(d) => (
        <div className={styles.stack}>
          <header>
            <h2 className={styles.threadHeading}>{d.thread.title}</h2>
            <span className={styles.muted}>Shared with you by {people.nameOf(d.thread.ownerMembershipId)} <Time value={d.thread.sharedAt} />. <Badge>Read as you</Badge></span>
            <p className={styles.muted}>The questions are {people.nameOf(d.thread.ownerMembershipId)}&rsquo;s. Each answer is worked out again for you, from what you may see now: it may differ from theirs.</p>
          </header>
          <ol className={styles.turns}>
            {d.turns.map((t) => (
              <li key={t.sequence} className={styles.stack}>
                <p><strong>{t.question ?? 'A question no longer kept'}</strong></p>
                {t.answer ? <SharedAnswer threadId={threadId} sequence={t.sequence} /> : <p className={styles.muted}>Not an answer over the data: nothing to run.</p>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </QueryView>
  );
}

function SharedAnswer({ threadId, sequence }: { threadId: string; sequence: number }) {
  const run = useMutation('runSharedAskTurn', { refresh: false });
  const [queryId, setQueryId] = useState<string | undefined>();
  const [refused, setRefused] = useState<string | undefined>();
  if (queryId !== undefined) return <ResultByRef queryId={queryId} label={`The answer to question ${sequence}, for you`} />;
  return (
    <div className={styles.stack}>
      <div><Button size="sm" icon="play" pending={run.pending} onClick={() => void run.run({ params: { threadId, sequence }, body: {} }).then((r) => {
        if (!r.ok) return;
        if (r.data.outcome === 'answer') setQueryId(r.data.queryId);
        else setRefused(r.data.refusal.reason);
      })}>Work it out for me</Button></div>
      {refused !== undefined ? <p className={styles.muted}>It could not be answered for you: {refused}</p> : null}
      {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
    </div>
  );
}

/** Its owner shares the thread with named colleagues, and revokes a share. */
export function ShareThread({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const shares = useQuery('listAskThreadShares', { params: { threadId } });
  const share = useMutation('shareAskThread', { invalidates: ['listAskThreadShares'] });
  const revoke = useMutation('revokeAskThreadShare', { invalidates: ['listAskThreadShares'] });
  const [who, setWho] = useState('');
  const me = useQuery('currentSession', {}, { staleMs: 60_000 }).data?.membershipId;
  const shared = new Set((shares.data?.shares ?? []).map((s) => s.granteeMembershipId));
  // Colleagues only: never the owner, never someone it is shared with already.
  const others = people.members.filter((m) => m.status === 'active' && m.membershipId !== me && !shared.has(m.membershipId));
  return (
    <Dialog open onClose={onClose} title="Share this thread" size="sm" busy={share.pending || revoke.pending}>
      <div className={styles.stack}>
        <p>A colleague you share it with sees your questions here, and each answer worked out again for them, under their own access: they never see what only you may see.</p>
        <form className={styles.stack} onSubmit={(e) => {
          e.preventDefault();
          void share.run({ params: { threadId }, body: { membershipId: who } }).then((r) => { if (r.ok) { say(`Shared with ${people.nameOf(who)}`); setWho(''); } });
        }}>
          <SelectField label="Share with" value={who} placeholder="Choose a colleague" onChange={(e) => setWho(e.target.value)}
            options={others.map((m) => ({ value: m.membershipId, label: m.displayName }))} />
          {share.error !== undefined ? <ErrorMessage error={share.error} /> : null}
          <FormActions><Button onClick={onClose}>Done</Button><Button type="submit" variant="primary" icon="share" disabled={who === ''} pending={share.pending}>Share</Button></FormActions>
        </form>
        {(shares.data?.shares ?? []).length > 0 ? (
          <ul className={styles.inspectorList}>
            {shares.data!.shares.map((s) => (
              <li key={s.id}><span>{people.nameOf(s.granteeMembershipId)}</span>
                <Button size="sm" variant="ghost" onClick={() => void revoke.run({ params: { shareId: s.id } }).then((r) => r.ok && say(`No longer shared with ${people.nameOf(s.granteeMembershipId)}`))}>Stop sharing</Button></li>
            ))}
          </ul>
        ) : null}
        {revoke.error !== undefined ? <ErrorMessage error={revoke.error} /> : null}
      </div>
    </Dialog>
  );
}
