'use client';

// D396: checks of Ask. An answer of the person's own kept as a check; a run compiles each question again (the plan only,
// nothing read, each charged as a question) and says whether it still asks the same thing, and where not, which parts of
// the plan differ, with both plans in words. For after a change of AI model or of the ontology: what a question means,
// checked before an answer is trusted.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { EmptyNote, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useAction } from '../../hooks/action.hook.ts';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { threadHref } from '../../navigation/links.navigation.ts';
import { PlanWords } from './plan.view.tsx';
import styles from './ask.view.module.css';

type Result = Output<'runAskChecks'>['results'][number];
const INVALIDATES = ['listAskChecks'] as const;

/** The parts of a plan, as people say them. */
const PART: Record<string, string> = {
  nodes: 'what it reads and its filters', hops: 'the links it follows', select: 'what it shows', aggregate: 'what it counts or adds up',
  sort: 'its order', limit: 'how many', extract: 'what Silo\'s AI reads from text', distinct: 'what it counts once', asOf: 'the moment it reads', history: 'the period of changes',
};

const OUTCOME: Record<Result['outcome'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' }> = {
  same: { label: 'Same', tone: 'ok' }, different: { label: 'Changed', tone: 'warn' }, refused: { label: 'Refused now', tone: 'danger' }, gone: { label: 'Question gone', tone: 'neutral' },
};

/** On an answer: keep it as a check. */
export function KeepAsCheck({ threadId, sequence }: { threadId: string; sequence: number }) {
  const say = useToast();
  const keep = useMutation('keepAskCheck', { invalidates: INVALIDATES });
  return (
    <span>
      <Button size="sm" variant="ghost" icon="check" pending={keep.pending} blocked={keep.blocked} disabled={keep.data !== undefined}
        onClick={() => void keep.run({ body: { threadId, sequence } }).then((r) => r.ok && say('Kept as a check: run your checks in Ask after the AI model or the organisation model changes'))}>
        {keep.data !== undefined ? 'Kept as a check' : 'Keep as a check'}
      </Button>
      {keep.error !== undefined ? <ErrorMessage error={keep.error} /> : null}
    </span>
  );
}

function Differs({ result, expectedPlanId }: { result: Result; expectedPlanId: string }) {
  const [open, setOpen] = useState(false);
  const before = useQuery('readCompiledPlan', open ? { params: { planId: expectedPlanId } } : null, { staleMs: 30 * 60_000 });
  const now = useQuery('readCompiledPlan', open && result.planId !== null ? { params: { planId: result.planId } } : null, { staleMs: 30 * 60_000 });
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        {result.reason ?? `It now differs in ${result.differences.map((d) => PART[d] ?? d).join(', ')}`}
      </summary>
      {open ? (
        <div className={styles.compare}>
          <div><h4>As answered</h4>{before.data !== undefined ? <PlanWords plan={before.data.plan} /> : <Loading label="Reading" block={false} />}</div>
          {result.planId !== null ? <div><h4>Now</h4>{now.data !== undefined ? <PlanWords plan={now.data.plan} /> : <Loading label="Reading" block={false} />}</div> : null}
        </div>
      ) : null}
    </details>
  );
}

/** The person's checks: run them, and what the last run found. */
export function ChecksDialog({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const list = useQuery('listAskChecks', {});
  const run = useMutation('runAskChecks', { invalidates: INVALIDATES });
  const remove = useAction('removeAskCheck', { invalidates: INVALIDATES, said: 'Removed from your checks', failures: 'toast' });
  const checks = list.data?.checks ?? [];
  const latest = list.data?.runs[0];
  const running = latest?.state === 'running';
  // A run compiles each question in turn, after the press that starts it: its results arrive as each is checked.
  useRefreshWhile(running, list.refetch, 4000);
  return (
    <Dialog open onClose={onClose} title="Your checks" size="lg" busy={run.pending}
      description="Answers you kept as checks. Running them asks Silo's AI each question again, without reading your data, and says whether it still means the same. Each is charged as a question, and takes a minute or two.">
      {list.data === undefined ? (list.error !== undefined ? <ErrorMessage error={list.error} /> : <Loading label="Reading your checks" />) : checks.length === 0 ? (
        <EmptyNote>No checks yet. Under an answer you trust, choose Keep as a check.</EmptyNote>
      ) : (
        <div className={styles.checkList}>
          <p>
            <Button variant="primary" icon="play" pending={run.pending || running} blocked={run.blocked} disabled={running}
              onClick={() => void run.run({}).then((r) => r.ok && say(`Running ${r.data.total === 1 ? 'your check' : `your ${r.data.total} checks`}: each takes a minute or two, and its result appears here`))}>
              Run {checks.length === 1 ? 'the check' : `all ${checks.length} checks`}
            </Button>
            {latest === undefined ? null : running
              ? <span className={styles.muted}> Running since <Time value={latest.startedAt} />: {latest.results.length} of {latest.total} checked. You can close this; it carries on.</span>
              : <span className={styles.muted}> Last run <Time value={latest.startedAt} />: {latest.same} of {latest.results.length} the same{latest.state === 'stopped' ? `; it stopped after ${latest.results.length} of ${latest.total}, run them again for the rest` : ''}.</span>}
          </p>
          {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
          <ul className={styles.checks}>
            {checks.map((c) => {
              const result = latest?.results.find((r) => r.checkId === c.id);
              return (
                <li key={c.id}>
                  <div className={styles.checkRow}>
                    <Link href={threadHref(c.threadId) as never}>{c.question ?? 'A question no longer kept'}</Link>
                    {result !== undefined ? <Badge tone={OUTCOME[result.outcome].tone}>{OUTCOME[result.outcome].label}</Badge> : <Badge>{running ? 'Checking' : 'Not run yet'}</Badge>}
                    <Button size="sm" variant="ghost" pending={remove.pending} onClick={() => void remove.run({ params: { checkId: c.id } })}>Remove</Button>
                  </div>
                  {result !== undefined && result.outcome !== 'same' ? (
                    result.outcome === 'different' ? <Differs result={result} expectedPlanId={c.manifestId} /> : <p className={styles.muted}>{result.reason}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
