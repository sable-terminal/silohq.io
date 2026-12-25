'use client';

// A "what if" inside the conversation (the Ask workspace, 4 Dec 2026: Ask, then Understand, then Simulate, then Act, as one
// investigation). When Ask starts a failure scenario, the thread shows it where it was asked: what it states, and, once it
// has run, what its latest run reached, by type and by effect, read from that run as stored. It is never estimated here:
// a scenario not yet run says so, and offers to run it (charged as a simulation, like a run from Scenarios). The full run,
// its paths and where the walk stopped, and its branches (Actions staged as a possible response, simulated before anything
// is written) are on the scenario's own page.

import Link from 'next/link';
import { useCallback, useState, type FormEvent } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { SelectField, TextField } from '../../components/field.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import { useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { scenarioHref } from '../../navigation/links.navigation.ts';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { ResponsesCompared } from '../scenarios/responses.view.tsx';
import { stated } from '../scenarios/scenarios.view.tsx';
import { formatValue, type DataType } from '../../utils/value.util.ts';
import { seconds } from '../scenarios/words.view.ts';
import styles from './ask.view.module.css';

/** An ISO 8601 duration in seconds ("P1DT2H" → 93600); undefined where it is not one. */
function secondsOf(iso: string): number | undefined {
  const m = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (m === null) return undefined;
  const [, w, d, h, min, s] = m.map((x) => Number(x ?? 0));
  return w! * 604_800 + d! * 86_400 + h! * 3_600 + min! * 60 + s!;
}

export function ScenarioInThread({ scenarioId }: { scenarioId: string }) {
  const { lookup } = useVocabulary();
  const read = useQuery('readSimulationScenario', { params: { scenarioId } });
  const latest = useQuery('readLatestSimulationRun', { params: { scenarioId } });
  const run = useMutation('runSimulationScenario', { invalidates: ['readLatestSimulationRun', 'listSimulationRuns', 'listMyBackgroundJobs'] });
  const say = useToast();
  // Run as the scenario's page runs it: walked after it is asked for (background work, 4 Dec 2026), and drawn here from the
  // run as stored once it has ended; read again until it has.
  const runIt = () => void run.run({ params: { scenarioId } }).then((r) => {
    if (r.ok) say('Running it: what it reaches shows here when it is done');
  });
  const runJob = useJobFor('simulation_run', 'scenarioId', scenarioId);
  const { cache } = useData();
  const afterRun = useCallback(() => cache.invalidate((n) => n === 'readLatestSimulationRun' || n === 'listSimulationRuns'), [cache]);
  useWhenDone(runJob, afterRun);
  const s = read.data;
  if (s === undefined) {
    return read.status === 'error'
      ? <p className={styles.muted}>A failure scenario was started, and you can no longer open it.</p>
      : <Loading label="Reading the scenario" block={false} />;
  }
  const r = latest.data?.run ?? null;
  const canRun = s.kind === 'failure' && s.access !== 'view';
  const typeName = (id: string | null, many = false) => (id === null ? (many ? 'Objects' : 'Object') : lookup?.typeName(id, many) ?? (many ? 'Objects' : 'Object'));

  // What the run reached, by type, and by effect: counted from the run as stored, nothing more.
  const byType = new Map<string | null, number>();
  for (const x of r?.reached ?? []) byType.set(x.objectTypeId, (byType.get(x.objectTypeId) ?? 0) + 1);
  const effects = { fails: 0, delayed: 0, constrained: 0 };
  let longest: number | undefined;
  for (const x of r?.reached ?? []) {
    if (x.effect !== null) effects[x.effect] += 1;
    const d = x.effect === 'delayed' && x.delay !== null ? secondsOf(x.delay) : undefined;
    if (d !== undefined && (longest === undefined || d > longest)) longest = d;
  }

  return (
    <section className={styles.sim} aria-label={`What if: ${s.name}`}>
      <header className={styles.simHead}>
        <span className={styles.simIcon} aria-hidden="true"><Icon name="branch" size={14} /></span>
        <div>
          <p className={styles.simKicker}>What if</p>
          <p className={styles.simTitle}>{lookup === undefined ? s.name : stated(s, lookup.typeName)}</p>
        </div>
      </header>

      {latest.status === 'loading' ? <Loading label="Reading its latest run" block={false} /> : r === null ? (
        <div className={styles.simEmpty}>
          <p>Not run yet. A run walks the confirmed dependencies from {s.statedFailure !== null ? plural(s.statedFailure.objectIds.length, 'failing object') : 'what fails'} and says what is reached, and how.</p>
          {canRun ? (
            <Button size="sm" variant="primary" icon="play" pending={run.pending} blocked={run.blocked} onClick={runIt}>Run it</Button>
          ) : <span className={styles.muted}>Its owner, or someone it is shared with to run, runs it.</span>}
          {canRun ? <span className={styles.muted}>Charged as a simulation.</span> : null}
        </div>
      ) : r.status === 'running' ? (
        <p className={styles.muted} role="status">Running: it carries on if you leave.</p>
      ) : r.status === 'failed' ? (
        <p className={styles.inspectorWarn} role="status">The run failed. Open the scenario to run it again.</p>
      ) : (
        <>
          {r.reached.length > 0 ? <dl className={styles.simTiles}>
            <div><dt>Reached</dt><dd>{formatNumber(r.reached.length)}</dd></div>
            <div><dt>Fail</dt><dd>{formatNumber(effects.fails)}</dd></div>
            <div><dt>Delayed</dt><dd>{formatNumber(effects.delayed)}</dd></div>
            <div><dt>Constrained</dt><dd>{formatNumber(effects.constrained)}</dd></div>
            {longest !== undefined ? <div><dt>Longest delay</dt><dd className={styles.simWords}>{seconds(longest)}</dd></div> : null}
          </dl> : null}
          {byType.size > 0 ? (
            <ul className={styles.simTypes} aria-label="Reached, by type">
              {[...byType.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => (
                <li key={id ?? 'none'}><Icon name="object" size={12} /><span>{typeName(id, n !== 1)}</span><span className={styles.mono}>{formatNumber(n)}</span></li>
              ))}
            </ul>
          ) : (
            <p className={styles.muted}>
              Nothing downstream is reached through confirmed dependencies.
              {r.graphVersion === 0 ? <> None is confirmed yet: <Link href="/scenarios/graph/">confirm what depends on what in the dependency graph</Link>, and a run walks it.</> : null}
            </p>
          )}
          {r.stopped.length > 0 ? <p className={styles.muted}>The walk stopped on {plural(r.stopped.length, 'path')}: the scenario says where, and why.</p> : null}
          {r.boundedAtHop !== null ? <p className={styles.inspectorWarn}>Incomplete: the walk reached its bound at hop {r.boundedAtHop}.</p> : null}
          {r.withheld > 0 ? <p className={styles.muted}>{plural(r.withheld, 'result')} of a type you may not see, so not shown.</p> : null}
          {r.statement !== null ? <p className={styles.muted} role="note">{r.statement}</p> : null}
          {r.inferred && r.inferenceStatement !== null ? <p className={styles.muted} role="note">{r.inferenceStatement}</p> : null}
          <p className={styles.simMeta}>
            {r.mode === 'probabilistic' ? `Many runs, with chance${r.iterations !== null ? ` (${formatNumber(r.iterations)})` : ''}` : 'One run'} · graph version {r.graphVersion} · <Time value={r.startedAt} />
            {latest.data?.graphChanged === true ? <> · <strong>the graph has changed since</strong></> : null}
          </p>
        </>
      )}
      {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}

      {s.access === 'owner' ? <ResponsesCompared scenarioId={scenarioId} /> : null}

      <div className={styles.next} role="group" aria-label="Next with this scenario">
        <LinkButton size="sm" variant="ghost" icon="arrowRight" href={scenarioHref(scenarioId)}>{r === null ? 'Open the scenario' : 'See every path'}</LinkButton>
        {r !== null && r.status === 'completed' && canRun && latest.data?.graphChanged === true ? (
          <Button size="sm" variant="ghost" icon="play" pending={run.pending} blocked={run.blocked} onClick={runIt}>Run it again</Button>
        ) : null}
        <Link className={styles.simBranch} href={scenarioHref(scenarioId) as never} title="In a branch, Actions are staged as a possible response and simulated over the graph. Nothing is written until they are promoted, as proposals, through approval.">
          Try a response in a branch
        </Link>
      </div>
    </section>
  );
}

/**
 * "What if one of these failed?" under an answer that lists records (the Ask workspace, 4 Dec): the person chooses one of
 * them and says how it fails, in their words; Ask states it as a failure scenario on that record (charged as a question),
 * and the thread shows the scenario, ready to run. Offered to whoever may run simulations, on the answer's first page of
 * records, each by its title.
 */
export function WhatIf({ queryId, ask }: { queryId: string; ask: (body: Input<'startAskTurn'>['body']) => void }) {
  const permit = usePermit('saveSimulationScenario');
  const result = useQuery('readResult', { params: { queryId } }, { staleMs: 10 * 60_000 });
  const { lookup } = useVocabulary();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState('');
  const [how, setHow] = useState('');
  const r = result.data;
  if (permit.allowed === false || r === undefined || r.kind !== 'objects' || r.page.objects.length === 0) return null;
  // Each record by its title where the answer shows it, else by its first column.
  const choices = r.page.objects.slice(0, 200).map((o) => {
    const title = lookup?.types.get(o.objectTypeId)?.titleProperty;
    const column = r.columns.find((c) => c.node === 0 && c.property === title) ?? r.columns[0];
    const label = column === undefined ? 'The record' : String(formatValue(column.dataType as DataType, o.values[column.apiName]) || 'The record');
    return { id: o.id, objectTypeId: o.objectTypeId, label };
  });
  const pick = choices.find((c) => c.id === chosen) ?? (choices.length === 1 ? choices[0] : undefined);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = how.trim();
    if (text === '' || pick === undefined) return;
    ask({ question: `What if ${pick.label} were ${text}?`, tool: 'start_scenario', subject: { kind: 'object', objectTypeId: pick.objectTypeId, objectId: pick.id } });
    setOpen(false);
    setHow('');
  };
  if (!open) {
    return <Button size="sm" variant="ghost" icon="branch" onClick={() => setOpen(true)}>{choices.length === 1 ? 'What if it failed?' : 'What if one failed?'}</Button>;
  }
  return (
    <form className={styles.whatIf} onSubmit={submit} aria-label="What if one of these failed">
      {choices.length > 1 ? (
        <SelectField label="Which one" value={chosen} placeholder="Choose one" onChange={(e) => setChosen(e.target.value)}
          options={choices.map((c) => ({ value: c.id, label: c.label }))} />
      ) : null}
      <TextField label="How it fails" value={how} onChange={(e) => setHow(e.target.value)} placeholder="unavailable for two weeks"
        hint="Unavailable, delayed, out for a period, or at reduced capacity. Silo saves it as a scenario on that record, private to you, and walks what depends on it when you run it. Charged as a question." />
      <span className={styles.whatIfBar}>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" icon="branch" disabled={how.trim() === '' || pick === undefined}>Set up the scenario</Button>
      </span>
    </form>
  );
}
