'use client';

// Silo's AI in the app editor (8 Dec 2026: "an ai builder which creates a draft and you can edit it later"). Above the
// page being edited: what Silo is doing to the draft while it works (the draft cannot be changed by hand meanwhile),
// what it did when it finishes (what it assumed, what it could not do) with Undo for a change, and a box to ask it for
// the next change in the person's own words. A change asked for is made to the draft as last saved, so unsaved edits
// are saved first.

import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { TextArea } from '../../components/field.component.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { stageWords } from '../../shell/jobs.shell.tsx';
import { EffortSlider, useEffort } from '../ask/effort.view.tsx';
import styles from './studio.view.module.css';

type Drafting = Output<'listAppDrafting'>['drafting'][number];

const working = (d: Drafting | undefined): boolean => d !== undefined && (d.state === 'queued' || d.state === 'working');

/** The latest request on the app while it works, and how the last one ended; read often while one works. */
export function useDrafting(appId: string, enabled: boolean): { latest: Drafting | undefined; busy: boolean } {
  const { cache } = useData();
  const list = useQuery('listAppDrafting', enabled ? { params: { appId } } : null, { staleMs: 2_000 });
  const latest = list.data?.drafting[0];
  const busy = working(latest);
  useQuery('listAppDrafting', busy ? { params: { appId } } : null, { refreshMs: 1_500 });
  // Finished while open: the draft, its name and the list read again, so the editor shows what Silo made.
  const was = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (latest === undefined) return;
    if (busy) {
      was.current = latest.id;
      return;
    }
    if (was.current === latest.id) {
      was.current = undefined;
      cache.invalidate((n) => n === 'getApp' || n === 'getAppVersion' || n === 'listApps');
    }
  }, [latest, busy, cache]);
  return { latest, busy };
}

export function DraftingPanel({ appId, branchId, latest, canAsk, blockedBy, lockVersion, onSaveFirst }: {
  appId: string;
  /** ENG-568: a branch's draft, changed and saved on the branch. */
  branchId?: string | undefined;
  latest: Drafting | undefined;
  /** The draft can be changed now (an open draft the person may edit, not in review). */
  canAsk: boolean;
  /** Why asking is not possible now, in words, where it is not. */
  blockedBy: string | undefined;
  lockVersion: number;
  /** Unsaved edits: saved before Silo changes the draft. Resolves with the draft's lock after the save, or undefined. */
  onSaveFirst: (() => Promise<number | undefined>) | undefined;
}) {
  const say = useToast();
  const ask = useMutation('askToChangeApp', { invalidates: ['listAppDrafting', 'listMyBackgroundJobs'] });
  const undo = useMutation('undoAppDrafting', { invalidates: ['listAppDrafting', 'getApp', 'getAppVersion'] });
  const [request, setRequest] = useState('');
  const [effort, setEffort] = useEffort();
  const [dismissed, setDismissed] = useState<string | undefined>();
  const busy = working(latest);
  const shown = latest !== undefined && latest.id !== dismissed ? latest : undefined;

  const submit = async () => {
    const words = request.trim();
    if (words.length < 3) return;
    const lock = onSaveFirst === undefined ? lockVersion : await onSaveFirst();
    if (lock === undefined) return;
    const r = await ask.run({ params: { appId }, body: { request: words, effort, lockVersion: lock, ...(branchId === undefined ? {} : { branchId }) } });
    if (r.ok) {
      setRequest('');
      say('Silo is changing the draft');
    }
  };

  return (
    <div className={styles.stack}>
      {shown !== undefined && busy ? (
        <Banner tone="info" title={shown.mode === 'create' ? 'Silo is drafting this app' : 'Silo is changing this app'}>
          <span className={styles.row} role="status"><Spinner /> {stageWords(shown.stage) ?? (shown.state === 'queued' ? 'Waiting to start' : 'Working')}</span>
          <p className={styles.muted}>You asked: {shown.request}</p>
          <p className={styles.muted}>The page below can be changed again when it has finished. You can leave this page: Silo tells you when it is done.</p>
        </Banner>
      ) : shown !== undefined && shown.state === 'done' && shown.undoneAt === null ? (
        <Banner tone={shown.findings !== null && shown.findings > 0 ? 'warn' : 'ok'}
          title={shown.mode === 'create' ? 'Silo drafted this app' : 'Silo changed the draft as you asked'}
          action={<Button size="sm" variant="ghost" onClick={() => setDismissed(shown.id)}>Dismiss</Button>}>
          <div className={styles.stackTight}>
            <p className={styles.muted}>You asked: {shown.request}</p>
            {shown.findings !== null && shown.findings > 0 ? <p>It saved the draft with {shown.findings === 1 ? 'one thing' : `${shown.findings} things`} to fix, listed below.</p> : <p>Check it, change anything by hand or by asking again, then preview it.</p>}
            {shown.assumptions.length > 0 ? (
              <details>
                <summary>What Silo assumed ({shown.assumptions.length})</summary>
                <ul className={styles.plainList}>{shown.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul>
              </details>
            ) : null}
            {shown.notDone.length > 0 ? (
              <div>
                <strong>What it could not do</strong>
                <ul className={styles.plainList}>{shown.notDone.map((a, i) => <li key={i}>{a}</li>)}</ul>
              </div>
            ) : null}
            {shown.undoable ? (
              <span className={styles.row}>
                <Button size="sm" icon="undo" pending={undo.pending} blocked={undo.blocked}
                  onClick={() => void undo.run({ params: { appId, draftingId: shown.id }, body: {} }).then((r) => r.ok && say('Undone: the draft is as it was'))}>
                  Undo this change
                </Button>
              </span>
            ) : null}
            {undo.error !== undefined ? <ErrorMessage error={undo.error} /> : null}
          </div>
        </Banner>
      ) : shown !== undefined && (shown.state === 'failed' || shown.state === 'cancelled') ? (
        <Banner tone="warn" title={shown.state === 'cancelled' ? 'Silo stopped before it finished' : 'Silo could not finish the draft'}
          action={<Button size="sm" variant="ghost" onClick={() => setDismissed(shown.id)}>Dismiss</Button>}>
          <p>{shown.failureMessage ?? 'Ask again.'}</p>
          <p className={styles.muted}>You asked: {shown.request}</p>
        </Banner>
      ) : null}
      <form className={styles.askBar} aria-label="Ask Silo to change this app" onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}>
        <TextArea label="Ask Silo to change it" hideLabel rows={2} maxLength={2000} value={request} onChange={(e) => setRequest(e.target.value)}
          placeholder="Ask Silo to change it: add a map of depots, show overdue orders first, add a page for approvals…"
          disabled={!canAsk || busy}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }} />
        <div className={styles.askBarControls}>
          <EffortSlider value={effort} onChange={setEffort} />
          <Button type="submit" variant="primary" icon="sparkle" pending={ask.pending}
            blocked={busy ? 'Silo is still working on it' : blockedBy ?? ask.blocked} disabled={request.trim().length < 3}>
            Change it
          </Button>
        </div>
      </form>
      {ask.error !== undefined ? <ErrorMessage error={ask.error} /> : null}
    </div>
  );
}
