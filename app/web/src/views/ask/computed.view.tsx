'use client';

// A question Ask worked out by a computation (ENG-625): what it works out, its result (in the reply, or worked out again:
// never kept), the checks it passed before it was shown, how it was worked out (what it read, its steps and code, where
// the code ran, any attempt written again and why), and keeping it as a table, refreshed on a schedule, without leaving
// Ask. One that could not be worked out says what was tried and why, and shows nothing as an answer.

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { LANGUAGE_NAMES } from '../../../../server/src/utils/codeLanguages.util.ts';
import { STEP_LABEL } from '../studio/steps.view.tsx';
import { cleanCss, cleanHtml, themeCss } from '../studio/piece.view.tsx';
import studioStyles from '../studio/studio.view.module.css';
import styles from './ask.view.module.css';

type Turn = Output<'readAskThread'>['turns'][number];
type Computed = NonNullable<Turn['computation']>;
type Result = NonNullable<Computed['result']>;
type Unit = Computed['computation']['units'][number]['unit'];

/** What each class of failure means, to the person who asked. */
const FAILURE_WORDS: Record<NonNullable<Computed['attempts'][number]['failure']>['class'], string> = {
  understanding: 'it named something your data does not have',
  design: 'its steps or checks did not hold together',
  implementation: 'its code failed',
  data: 'there was nothing to work it out from',
  permission: 'it needed something you may not read',
  infrastructure: 'a part of Silo it needs is not available here',
};

/** A figure as a person reads it, by its unit. */
function shown(value: unknown, unit: Unit | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'number') return typeof value === 'object' ? JSON.stringify(value) : String(value);
  switch (unit) {
    case 'money': return new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
    case 'count': return formatNumber(value, 0);
    case 'percent': return `${formatNumber(value, 1)}%`;
    case 'ratio': return `${formatNumber(value * 100, 1)}%`;
    default: return formatNumber(value, 4);
  }
}

function ResultOf({ result, units, sequence }: { result: Result; units: Computed['computation']['units']; sequence: number }) {
  const unitOf = new Map(units.map((u) => [u.column, u.unit]));
  const rows = result.rows.map((row, i) => ({ row, i }));
  return (
    <DataTable label={`Worked out for turn ${sequence}`} dense rows={rows} rowKey={(r) => String(r.i)}
      caption={result.total > result.rows.length ? `The first ${result.rows.length} of ${formatNumber(result.total)} rows: keep it as a table for them all` : undefined}
      columns={result.columns.map((c, n) => ({
        id: String(n), header: c.replaceAll('_', ' '), align: result.rows.some((r) => typeof r[n] === 'number') ? 'end' as const : 'start' as const,
        sortValue: (r: { row: Result['rows'][number] }) => (r.row[n] as string | number | null),
        cell: (r: { row: Result['rows'][number] }) => shown(r.row[n], unitOf.get(c)),
      }))} />
  );
}

/**
 * A picture the computation drew of its result: its HTML, cleaned, in a frame where no script runs and nothing loads, as a
 * custom piece's is. Static: nothing in it can act.
 */
function Picture({ visual, label }: { visual: NonNullable<Result['visual']>; label: string }) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!ready || doc === null || doc === undefined) return;
    const head = doc.head ?? doc.documentElement.appendChild(doc.createElement('head'));
    const base = doc.createElement('style');
    base.textContent = themeCss();
    const own = doc.createElement('style');
    own.textContent = cleanCss(visual.css);
    head.replaceChildren(base, own);
    doc.body.replaceChildren(doc.importNode(cleanHtml(visual.html), true));
  }, [ready, visual]);
  return (
    <div className={studioStyles.piece} style={{ minHeight: 320 }}>
      <iframe ref={frame} className={studioStyles.pieceFrame} src="/piece/" sandbox="allow-same-origin" title={label} onLoad={() => setReady(true)} />
    </div>
  );
}

function Checks({ checks }: { checks: Computed['checks'] }) {
  if (checks.length === 0) return null;
  const notes = checks.filter((c) => !c.must && !c.passed);
  return (
    <details className={styles.how}>
      <summary>Checked before it was shown: {plural(checks.filter((c) => c.must && c.passed).length, 'check')} passed{notes.length > 0 ? `, ${plural(notes.length, 'note')}` : ''}</summary>
      <ul className={styles.muted}>
        {checks.map((c) => <li key={c.name}>{c.passed ? '✓' : c.must ? '✗' : 'Note:'} {c.name}: {c.detail}</li>)}
      </ul>
    </details>
  );
}

/** How it was worked out: what it read, each step, its code and where it ran, and what was written again and why. */
function HowWorkedOut({ c }: { c: Computed }) {
  const { lookup } = useVocabulary();
  const doc = c.computation.document;
  return (
    <details className={styles.how}>
      <summary>How Silo worked it out</summary>
      <p className={styles.muted}>
        It read {doc.inputs.map((i) => lookup?.typeName(i.objectTypeId ?? '', true) ?? i.id).join(', ')} as you may see {doc.inputs.length === 1 ? 'it' : 'them'}
        {c.inputs.some((i) => i.truncated) ? ' (not every record: it read the first ones only)' : ''}, then:
      </p>
      <ol>
        {doc.steps.map((s, n) => {
          const ran = c.codeRuns.find((r) => r.step === n + 1);
          return (
            <li key={n}>
              {STEP_LABEL[s.op]}{s.op === 'block' ? `: ${s.block}` : ''}
              {s.op === 'code' ? (
                <>
                  {` in ${LANGUAGE_NAMES[s.language]}`}{ran !== undefined ? `, run in Silo's sandbox (${ran.runtime}) in ${formatNumber(ran.ms)} ms` : ''}
                  <details><summary>Its code</summary><pre className={styles.code}>{s.source}</pre></details>
                </>
              ) : null}
            </li>
          );
        })}
      </ol>
      {c.attempts.length > 1 ? (
        <p className={styles.muted}>
          Written again {plural(c.attempts.length - 1, 'time')} before it passed its checks: {c.attempts.filter((a) => a.failure !== null)
            .map((a) => `attempt ${a.attempt}, because ${FAILURE_WORDS[a.failure!.class]}`).join('; ')}.
        </p>
      ) : null}
    </details>
  );
}

const SCHEDULES = [
  { value: '0 6 * * *', label: 'Every day, at six' },
  { value: '0 6 * * 1', label: 'Every Monday, at six' },
  { value: '0 * * * *', label: 'Every hour' },
];

/** Kept as a table, refreshed on a schedule: its computation saved as a pipeline of the person's, its table made, without Studio. */
function KeepComputed({ c }: { c: Computed }) {
  const say = useToast();
  const create = useMutation('createPipeline', { invalidates: ['listPipelines'] });
  const table = useMutation('makePipelineTable', { invalidates: ['listPipelines'] });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(() => c.purpose.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60) || 'Worked out');
  const [schedule, setSchedule] = useState(SCHEDULES[0]!.value);
  const [kept, setKept] = useState<Output<'makePipelineTable'> | undefined>();
  const valid = /^[A-Za-z][A-Za-z0-9 _-]{0,62}$/.test(name.trim());
  if (kept !== undefined) {
    return (
      <div className={styles.expired}>
        <Badge tone="ok">Kept</Badge>
        <span className={styles.muted}>Kept as the table {name.trim()}, worked out again {SCHEDULES.find((s) => s.value === schedule)?.label.toLowerCase()}.</span>
        <Link href={hrefWith('/studio/pipelines/', { pipeline: kept.pipeline.id }) as never}>See it, or change when it runs</Link>
      </div>
    );
  }
  return (
    <>
      <div className={styles.expired}>
        <span className={styles.muted}>Worked out now and not kept. Kept as a table, it is worked out again on a schedule, to ask about any time.</span>
        <Button size="sm" icon="table" blocked={create.blocked ?? table.blocked} onClick={() => setOpen(true)}>Keep it as a table</Button>
      </div>
      {open ? (
        <Dialog open onClose={() => setOpen(false)} title="Keep it as a table" busy={create.pending || table.pending}>
          <form className={styles.form} onSubmit={async (e) => {
            e.preventDefault();
            const made = await create.run({ body: { name: name.trim(), document: c.computation.document } });
            if (!made.ok) return;
            const t = await table.run({ params: { pipelineId: made.data.id }, body: { name: name.trim(), schedule } });
            if (!t.ok) return;
            setKept(t.data);
            setOpen(false);
            say(`Kept as the table ${name.trim()}`);
          }}>
            <TextField label="Its name" required value={name} maxLength={63} onChange={(e) => setName(e.target.value)}
              error={valid ? undefined : 'Letters, digits, spaces, _ and -, starting with a letter'} />
            <SelectField label="Work it out again" value={schedule} options={SCHEDULES} onChange={(e) => setSchedule(e.target.value)} />
            <p className={styles.muted}>Each time, it reads as you may then, and its checks run again before it is kept.</p>
            {create.error !== undefined ? <ErrorMessage error={create.error} /> : table.error !== undefined ? <ErrorMessage error={table.error} /> : null}
            <FormActions>
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!valid} pending={create.pending || table.pending}>Keep it</Button>
            </FormActions>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

/** A computed answer: its result where it was worked out now, or worked out again on asking. */
export function ComputedAnswer({ threadId, turn }: { threadId: string; turn: Turn }) {
  const say = useToast();
  const [c, setC] = useState<Computed>(turn.computation!);
  const again = useMutation('recomputeAskTurn', { refresh: false });
  const failed = c.result === null && c.attempts.at(-1)?.failure != null;
  return (
    <div className={styles.answer}>
      <p>{c.purpose}</p>
      {c.result?.visual != null ? <Picture visual={c.result.visual} label={c.purpose} /> : null}
      {c.result !== null ? <ResultOf result={c.result} units={c.computation.units} sequence={turn.sequence} /> : (
        <div className={styles.expired}>
          {failed ? <Banner tone="warn" title="Worked out again, it did not pass">{c.attempts.at(-1)!.failure!.message}</Banner>
            : <span className={styles.muted}>Its result is not kept: work it out again, as you may see your data now.</span>}
          <Button size="sm" icon="refresh" pending={again.pending} blocked={again.blocked} onClick={async () => {
            const r = await again.run({ params: { threadId, sequence: turn.sequence } });
            if (!r.ok) return;
            setC(r.data.computation);
            say(r.data.computation.result !== null ? 'Worked out again' : 'Worked out again, it did not pass its checks', { tone: r.data.computation.result !== null ? 'ok' : 'danger' });
          }}>Work it out again</Button>
          {again.error !== undefined ? <ErrorMessage error={again.error} /> : null}
        </div>
      )}
      <Checks checks={c.checks} />
      <HowWorkedOut c={c} />
      {c.result !== null ? <KeepComputed c={c} /> : null}
    </div>
  );
}

/** One that could not be worked out: what was tried, and why each attempt did not pass; nothing shown as an answer. */
export function ComputationFailed({ turn }: { turn: Turn }) {
  const c = turn.computation!;
  const last = c.attempts.at(-1)?.failure;
  return (
    <Banner tone="info" title="Silo could not work that out, so it shows no answer.">
      <p>{c.purpose}</p>
      <p>{last === null || last === undefined ? 'It did not pass its checks.' : `It stopped because ${FAILURE_WORDS[last.class]}: ${last.message}`}</p>
      {c.attempts.length > 1 ? <p className={styles.muted}>It was written {plural(c.attempts.length, 'time')}; each attempt failed its checks or its run.</p> : null}
      <p className={styles.muted}>{last?.class === 'permission' ? 'Ask an administrator for access to what it needs, or ask about what you can see.'
        : last?.class === 'infrastructure' ? 'An administrator can add what it needs to this Silo; meanwhile, ask it another way.'
          : last?.class === 'data' ? 'There may be nothing recorded yet: check the systems it reads.'
            : 'Ask it again in other words, or say more about how it should be worked out.'}</p>
      <HowWorkedOut c={c} />
    </Banner>
  );
}
