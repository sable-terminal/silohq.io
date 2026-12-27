'use client';

// A connection's tests (spec 17): the conformance runs that verified it, each opening to its
// tests (outcomes and reasons, never values), and the write test that earns writes (17.1): a
// test record created from sample values the person gives, read back, changed and removed, or a
// named record changed and restored. Writes are enabled only on a passed run on the
// connection's current connector version, by someone who may enable them.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge, Status } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, RadioGroup, SelectField, Switch, TextField } from '../../components/field.component.tsx';
import { JsonObjectField, useJsonObject } from '../../components/json.component.tsx';
import { Panel, Properties, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useParam } from '../../hooks/params.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { formatDuration, humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { wayOf } from './signInWays.view.tsx';
import { sayReason, testName } from './testReasons.view.ts';
import { TEST_CLASS, TRIGGER, type Connection, type TestClass } from './words.view.ts';
import styles from './connect.view.module.css';

type Run = Output<'listConformanceRuns'>['runs'][number];
type TestRow = Output<'getConformanceRun'>['tests'][number];
type Setup = Output<'getConnectorSetup'>;
type StartClass = NonNullable<Input<'startConformanceRun'>['body']['classes']>[number];

const STARTABLE: readonly StartClass[] = ['read', 'pagination', 'filter_pushdown', 'error'];

function outcome(run: Pick<Run, 'status' | 'gate'>): { label: string; tone: 'ok' | 'danger' | 'info' | 'neutral' } {
  if (run.status === 'running') return { label: 'Running', tone: 'info' };
  if (run.status === 'abandoned') return { label: 'Abandoned', tone: 'neutral' };
  return run.gate.verified ? { label: 'Passed', tone: 'ok' } : { label: 'Did not pass', tone: 'danger' };
}

const OUTCOME: Record<TestRow['outcome'], { label: string; tone: 'ok' | 'danger' | 'neutral' }> = {
  passed: { label: 'Passed', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' },
  not_applicable: { label: 'Not applicable', tone: 'neutral' },
};

/** A run's tests: what each checked and how it went, never the values it read. */
export function TestTable({ tests, label }: { tests: readonly TestRow[]; label: string }) {
  return (
    <DataTable label={label} rows={tests} rowKey={(t) => t.id} dense columns={[
      { id: 'test', header: 'Test', primary: true, sortValue: (t) => t.id, cell: (t) => <span title={t.id}>{testName(t.id)}</span> },
      { id: 'class', header: 'Checks', width: 'md', sortValue: (t) => t.class, cell: (t) => TEST_CLASS[t.class] },
      { id: 'object', header: 'Object', width: 'md', cell: (t) => (t.object === null ? '—' : humanise(t.object)) },
      { id: 'outcome', header: 'Outcome', width: 'sm', sortValue: (t) => t.outcome, cell: (t) => <Status tone={OUTCOME[t.outcome].tone}>{OUTCOME[t.outcome].label}</Status> },
      { id: 'why', header: 'What happened', cell: (t) => (t.reason === null ? '' : (
        <span className={styles.muted} title={t.reason}>{sayReason(t.outcome, t.reason).says}{t.operator !== null ? ` (${t.operator.field} ${t.operator.op})` : ''}</span>
      )) },
      { id: 'took', header: 'Took', width: 'xs', align: 'end', cell: (t) => formatDuration(t.durationMs) },
    ]} />
  );
}

/** A failed run's fixes, each once, with the objects it was seen on. */
function WhatToDo({ tests, own = true }: { tests: readonly TestRow[]; own?: boolean }) {
  const fixes = new Map<string, { says: string; fix: string; objects: Set<string> }>();
  for (const t of tests) {
    if (t.outcome !== 'failed') continue;
    const said = sayReason(t.outcome, t.reason, own);
    if (said.fix === undefined) continue;
    const seen = fixes.get(said.fix) ?? { says: said.says, fix: said.fix, objects: new Set<string>() };
    if (t.object !== null) seen.objects.add(humanise(t.object));
    fixes.set(said.fix, seen);
  }
  if (fixes.size === 0) return null;
  return (
    <Banner tone="warn" title="What to do">
      <ul className={styles.fixes}>
        {[...fixes.values()].map((f) => (
          <li key={f.fix}><strong>{f.says}{f.objects.size > 0 ? ` (${[...f.objects].join(', ')})` : ''}.</strong> {f.fix}</li>
        ))}
      </ul>
    </Banner>
  );
}

/**
 * When a run that was running ends, what it decides is read again: the connection's Overview (its
 * setup steps, a build carrying on once its tests pass) shows it without a reload.
 */
function useWhenRunsEnd(running: boolean): void {
  const { cache } = useData();
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !running) {
      cache.invalidate((name) => name === 'getBuild' || name === 'getConnection' || name === 'listConnections' || name === 'listConformanceRuns');
    }
    was.current = running;
  }, [running, cache]);
}

function RunDetail({ runId, onClose, own = true }: { runId: string; onClose: () => void; own?: boolean }) {
  const run = useQuery('getConformanceRun', { params: { runId } });
  const r = run.data;
  const say = useToast();
  const [, setRun] = useParam('run');
  const again = useMutation('startConformanceRun', { invalidates: ['listConformanceRuns', 'getBuild'] });
  const runAgain = async () => {
    if (r === undefined) return;
    const started = await again.run({ body: { connectionId: r.connectionId, classes: STARTABLE.filter((c) => r.classesRun.includes(c)), trigger: 'manual' } });
    if (started.ok) {
      say('Tests started again: results appear as each one finishes');
      setRun(started.data.id);
    }
  };
  useRefreshWhile(r?.status === 'running', run.refetch);
  useWhenRunsEnd(r?.status === 'running');
  const result = r === undefined ? undefined : outcome(r);
  return (
    <Dialog open onClose={onClose} drawer size="lg" title="Test run" description={r === undefined ? undefined : <>Started <Time value={r.startedAt} /></>}>
      {r === undefined ? (run.status === 'error' ? <ErrorMessage error={run.error} onRetry={run.refetch} /> : <Loading label="Reading the run" />) : (
        <div className={styles.stack} data-grow-host="">
          <Properties columns={2} items={[
            ['Outcome', <Badge key="o" tone={result!.tone}>{result!.label}</Badge>],
            ['Why it ran', TRIGGER[r.trigger]],
            ['Passed', String(r.passedCount)],
            ['Failed', String(r.failedCount)],
            ['Not applicable', String(r.notApplicableCount)],
            ['Suite', r.suiteVersion],
            ['Finished', r.completedAt === null ? 'Still running' : <Time key="f" value={r.completedAt} />],
            ['Checked', r.classesRun.map((c) => TEST_CLASS[c]).join(', ')],
          ]} />
          {r.status === 'running' ? (
            <Banner tone="info" title={`Running: ${plural(r.tests.length, 'test')} done so far`}>
              Each object is read a little, then whole for the paging and filtering tests: that can take up to a minute an object. Results appear here as each test finishes.
            </Banner>
          ) : null}
          {r.status !== 'running' ? <WhatToDo tests={r.tests} own={own} /> : null}
          {r.status !== 'running' && !r.gate.verified ? (
            <div className={styles.row}>
              <Button variant="primary" icon="play" pending={again.pending} blocked={again.blocked} onClick={() => void runAgain()}>Run the tests again</Button>
              {again.error !== undefined ? <ErrorMessage error={again.error} /> : null}
            </div>
          ) : null}
          {r.status !== 'running' && r.gate.failedClasses.length > 0 ? (
            <Banner tone="warn" title="What kept it from passing">
              {r.gate.failedClasses.map((c) => TEST_CLASS[c]).join(', ')}
              {r.gate.failingOperators.length > 0 ? `. Filters the source refused: ${r.gate.failingOperators.map((o) => `${o.object}.${o.field} ${o.op}`).join(', ')}` : ''}.
            </Banner>
          ) : null}
          {r.status === 'running' && r.tests.length === 0 ? null : <TestTable tests={r.tests} label="Tests in this run" />}
        </div>
      )}
    </Dialog>
  );
}

function StartRunDialog({ connection, open, onClose }: { connection: Connection; open: boolean; onClose: () => void }) {
  const say = useToast();
  const start = useMutation('startConformanceRun', { invalidates: ['listConformanceRuns'] });
  const [, setRun] = useParam('run');
  const [classes, setClasses] = useState<Set<StartClass>>(() => new Set(STARTABLE));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await start.run({ body: { connectionId: connection.id, classes: STARTABLE.filter((c) => classes.has(c)), trigger: 'manual' } });
    if (r.ok) {
      say('Tests started: results appear as each one finishes');
      onClose();
      setRun(r.data.id);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Run the tests" size="sm" busy={start.pending}
      description="Silo reads a little from each object it declares, through the same path as a query. Nothing in the system is changed.">
      <form onSubmit={submit} className={styles.form}>
        {STARTABLE.map((c) => (
          <Checkbox key={c} label={TEST_CLASS[c]} checked={classes.has(c)} onChange={() => {
            const next = new Set(classes);
            if (next.has(c)) next.delete(c);
            else next.add(c);
            setClasses(next);
          }} />
        ))}
        {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={start.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={start.pending} disabled={classes.size === 0}>Run</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function Conformance({ connection }: { connection: Connection }) {
  const [runId, setRun] = useParam('run');
  const [starting, setStarting] = useState(false);
  const runs = useQuery('listConformanceRuns', { params: { connectionId: connection.id }, query: { limit: 25 } });
  const running = (runs.data?.runs ?? []).some((r) => r.status === 'running');
  useRefreshWhile(running, runs.refetch);
  useWhenRunsEnd(running);
  return (
    <Section title="Tests" description="Each run checks Silo reads the system correctly: a sample, every page, filters, and the system's errors. Nothing in the system changes. A connection can be confirmed once a run passes."
      actions={connection.status === 'revoked' ? undefined : <Button icon="play" onClick={() => setStarting(true)}>Run the tests</Button>}>
      <QueryView query={runs} what="Its tests" isEmpty={(d) => d.runs.length === 0}
        empty={<EmptyState icon="success" title="Not tested yet">Run the tests once its settings and credentials are in.</EmptyState>}>
        {(d) => (
          <DataTable label="Test runs" rows={d.runs} rowKey={(r) => r.id} rowHref={(r) => hrefWith('/connect/connections/', { connection: connection.id, tab: 'tests', run: r.id })} columns={[
            { id: 'started', header: 'Started', primary: true, sortValue: (r) => r.startedAt, cell: (r) => <Time value={r.startedAt} exact /> },
            { id: 'outcome', header: 'Outcome', width: 'md', cell: (r) => <Badge tone={outcome(r).tone}>{outcome(r).label}</Badge> },
            { id: 'why', header: 'Why it ran', width: 'md', cell: (r) => TRIGGER[r.trigger] },
            { id: 'counts', header: 'Tests', cell: (r) => `${r.passedCount} passed, ${r.failedCount} failed, ${r.notApplicableCount} not applicable` },
            { id: 'failing', header: 'Failing', cell: (r) => (r.gate.failedClasses.length === 0 ? '' : r.gate.failedClasses.map((c: TestClass) => TEST_CLASS[c]).join(', ')) },
          ]} />
        )}
      </QueryView>
      <StartRunDialog connection={connection} open={starting} onClose={() => setStarting(false)} />
      {runId !== undefined ? <RunDetail key={runId} runId={runId} onClose={() => setRun(undefined)} own={connection.trustTier === 'private'} /> : null}
    </Section>
  );
}

function WriteTestDialog({ connection, setup, open, onClose }: { connection: Connection; setup: Setup; open: boolean; onClose: () => void }) {
  const write = useMutation('runWriteClass', { invalidates: ['getWriteClassStatus', 'listConformanceRuns'] });
  // Walkthrough, 6 Dec 2026: only the objects, and the ways of testing, the connector can write; a change is a field and a value.
  const writable = setup.objects.filter((o) => o.writes.includes('update') || (o.writes.includes('create') && o.writes.includes('delete')));
  const [object, setObject] = useState(writable[0]?.name ?? '');
  const chosen = setup.objects.find((o) => o.name === object);
  const modes = [
    ...(chosen?.writes.includes('update') ? [{ value: 'update' as const, label: 'Change a record, then restore it', hint: 'Silo changes one field of a record you name, checks it, then puts it back. Name one that is safe to touch.' }] : []),
    ...(chosen?.writes.includes('create') && chosen.writes.includes('delete')
      ? [{ value: 'create' as const, label: 'Create a test record, then remove it', hint: `Silo creates the record you describe, checks it, then removes it.${chosen.bulk !== null
        ? ' Then it does the same through its bulk interface, so bulk loads can use it.' : ''}` }] : []),
  ];
  const [picked, setMode] = useState<'create' | 'update' | undefined>();
  const mode = modes.find((m) => m.value === picked)?.value ?? modes[0]?.value;
  const [identifier, setIdentifier] = useState('');
  const [field, setField] = useState('');
  const [value, setValue] = useState('');
  const create = useJsonObject();
  const fieldType = chosen?.fields.find((f) => f.name === field)?.type;
  const typed = (): unknown => (fieldType === 'integer' || fieldType === 'number' ? Number(value)
    : fieldType === 'boolean' ? value.trim().toLowerCase() === 'true' : value);
  const valueOk = field !== '' && value.trim() !== '' && ((fieldType !== 'integer' && fieldType !== 'number') || Number.isFinite(Number(value)));
  const ready = object !== '' && mode !== undefined && (mode === 'create' ? create.value !== undefined : identifier.trim() !== '' && valueOk);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    await write.run({
      params: { connectionId: connection.id },
      body: mode === 'create'
        ? { object, create: create.value as never, ...(valueOk ? { update: { [field]: typed() } as never } : {}) }
        : { object, identifier: identifier.trim(), update: { [field]: typed() } as never },
    // D439: trying a bulk interface may wait on a one-record import job.
    }, { timeoutMs: 270_000 });
  };
  const identifierField = chosen?.identifier.length === 1 ? chosen.identifier[0] : undefined;
  const result = write.data;
  return (
    <Dialog open={open} onClose={() => {
      write.reset();
      onClose();
    }} title="Run the write test" size="lg" busy={write.pending}
      description="Silo writes a test record through the connector, checks what it wrote, then undoes it. The values are yours: give ones the system will accept for a test record.">
      {result !== undefined ? (
        <div className={styles.stack} data-grow-host="">
          <Banner tone={result.passed ? 'ok' : 'warn'} title={result.passed ? 'Passed' : 'Did not pass'}>
            {result.passed ? 'Writes can now be enabled on this connection.' : 'Look at the tests that failed, correct the values or the connector, and run it again.'}
          </Banner>
          <TestTable tests={result.tests} label="Write tests" />
          <FormActions><Button variant="primary" onClick={() => {
            write.reset();
            onClose();
          }}>Done</Button></FormActions>
        </div>
      ) : (
        <form onSubmit={submit} className={styles.form}>
          {writable.length === 0 ? (
            <Banner tone="warn" title="This connector cannot write yet">
              It declares no way to change, create or remove any of the records it reads. If the system's documentation describes
              them, press Read it again on the connection's Overview: Silo writes the connector again from it.
            </Banner>
          ) : null}
          <SelectField label="Object" required value={object} onChange={(e) => {
            setObject(e.target.value);
            setField('');
          }} options={writable.map((o) => ({ value: o.name, label: o.label ?? o.name }))} placeholder="Choose an object" />
          {modes.length > 1 ? <RadioGroup name="write-mode" label="How to test" value={mode ?? 'update'} onChange={setMode} options={modes} />
            : modes[0] !== undefined ? <p className={styles.muted}>{modes[0].hint}</p> : null}
          {mode === 'create'
            ? <JsonObjectField label="The test record" required state={create}
              hint={`As { "field": "value" }, with the fields ${chosen?.fields.map((f) => f.name).join(', ') ?? ''}.`} />
            : <TextField label="The record to change" required value={identifier} onChange={(e) => setIdentifier(e.target.value)}
              hint={`Its ${identifierField ?? 'identifier'} in the system, such as one you see in Explore.`} />}
          <SelectField label={mode === 'create' ? 'Then change (optional)' : 'Field to change'} required={mode === 'update'} value={field}
            onChange={(e) => setField(e.target.value)} placeholder="Choose a field"
            options={(chosen?.fields ?? []).filter((f) => f.name !== identifierField).map((f) => ({ value: f.name, label: f.name }))} />
          <TextField label="To" required={mode === 'update'} value={value} onChange={(e) => setValue(e.target.value)}
            hint={fieldType === 'date' ? 'As 2026-12-31.' : fieldType === 'boolean' ? 'true or false.' : 'A value the system accepts for it.'} />
          {write.error !== undefined ? <ErrorMessage error={write.error} /> : null}
          <FormActions>
            <Button onClick={onClose} disabled={write.pending}>Cancel</Button>
            <Button type="submit" variant="primary" pending={write.pending} blocked={write.blocked} disabled={!ready}>Run the write test</Button>
          </FormActions>
        </form>
      )}
    </Dialog>
  );
}

/**
 * D440: whether the connection is allowed to write, where writing needs scopes reading does not: allowed, it asks the
 * system for them too the next time it signs in or is given a secret. Nothing is written until the write test passes and
 * writes are enabled.
 */
function WriteAccess({ connection, writeScopes, tested }: { connection: Connection; writeScopes: readonly string[]; tested: boolean }) {
  const say = useToast();
  const allow = useMutation('setConnectionWriteAccess', { invalidates: ['getConnection', 'listConnections', 'getWriteClassStatus', 'getOAuthReadiness'] });
  const named = writeScopes.join(', ');
  const them = writeScopes.length === 1 ? 'it' : 'them';
  return (
    <div className={styles.stack} data-grow-host="">
      <Switch label={`Allowed to write to ${connection.provider}`} checked={connection.writeAccess} blocked={allow.blocked}
        hint={connection.writeAccess
          ? `It asks ${connection.provider} for ${named} as well as what reading needs.`
          : `It asks only for what reading needs. To write, ${connection.provider} must also allow ${named}.`}
        onChange={async (allowed) => {
          const r = await allow.run({ params: { connectionId: connection.id }, body: { allowed, version: connection.version } });
          if (r.ok) say(allowed ? `Allowed: sign in again so ${connection.provider} grants ${named}` : 'Read only: it asks for what reading needs alone, and writes are disabled');
        }} />
      {connection.writeAccess && !tested ? (
        <Banner tone="info" title={`Sign in again so ${connection.provider} allows ${named}`}>
          Until it does, {connection.provider} refuses Silo's writes. Sign in again, or give a new token made with {them} too, under{' '}
          <a href={hrefWith('/connect/connections/', { connection: connection.id, tab: 'setup' })}>Setup</a>; then run the write test.
        </Banner>
      ) : null}
      {allow.error !== undefined ? <ErrorMessage error={allow.error} /> : null}
    </div>
  );
}

function Writes({ connection, setup }: { connection: Connection; setup: Setup | undefined }) {
  const say = useToast();
  const status = useQuery('getWriteClassStatus', { params: { connectionId: connection.id } });
  const toggle = useMutation('setConnectionWrites', { invalidates: ['getConnection', 'listConnections'] });
  const writeBlocked = useBlocked('runWriteClass');
  const [testing, setTesting] = useState(false);
  const s = status.data;
  const canEnable = s?.run?.passed === true;
  // D440: the scopes only writing needs, by the way the connection signs in; asked for once it is allowed to write.
  const writeScopes = setup === undefined ? [] : wayOf(setup, { ...connection, writeAccess: false }).writeScopes;
  const mustAllow = writeScopes.length > 0 && !connection.writeAccess ? `Allow it to write to ${connection.provider} first, then sign in again.` : undefined;
  return (
    <Section title="Writes" description="Governed Actions change records in the system only once its connector has passed the write test on this connection, and someone who may has enabled writes."
      actions={setup !== undefined && setup.objects.length > 0 && connection.status !== 'revoked'
        ? <Button icon="play" blocked={writeBlocked ?? mustAllow} onClick={() => setTesting(true)}>Run the write test</Button> : undefined}>
      <QueryView query={status} what="Its write test">
        {(d) => (
          <Panel>
            <div className={styles.stack} data-grow-host="">
              {writeScopes.length > 0 && connection.status !== 'revoked' ? <WriteAccess connection={connection} writeScopes={writeScopes} tested={d.run?.passed === true} /> : null}
              <Properties items={[
                ['Last write test', d.run === null ? 'None on this connector version' : <span key="r" className={styles.row}>
                  <Badge tone={d.run.passed ? 'ok' : 'danger'}>{d.run.passed ? 'Passed' : 'Did not pass'}</Badge>
                  {plural(d.run.passedCount, 'test')} passed, {d.run.failedCount} failed, <Time value={d.run.completedAt} />
                </span>],
              ]} columns={1} />
              <Switch label="Writes enabled" checked={d.writesEnabled}
                hint={d.writesEnabled ? 'Governed Actions may change records here.' : 'Read only: nothing in Silo changes records here.'}
                blocked={toggle.blocked?.message ?? (!d.writesEnabled && !canEnable ? 'Pass the write test on this connector version first.' : undefined)}
                onChange={async (enabled) => {
                  const r = await toggle.run({ params: { connectionId: connection.id }, body: { enabled } });
                  if (r.ok) say(enabled ? 'Writes enabled' : 'Writes disabled: the connection is read only');
                }} />
              {toggle.error !== undefined ? <ErrorMessage error={toggle.error} /> : null}
            </div>
          </Panel>
        )}
      </QueryView>
      {testing && setup !== undefined ? <WriteTestDialog connection={connection} setup={setup} open onClose={() => setTesting(false)} /> : null}
    </Section>
  );
}

export function Tests({ connection, setup }: { connection: Connection; setup: Setup | undefined }) {
  return (
    <div className={styles.stack} data-grow-host="">
      <Conformance connection={connection} />
      <Writes connection={connection} setup={setup} />
    </div>
  );
}
