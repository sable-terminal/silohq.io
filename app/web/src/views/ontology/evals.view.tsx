'use client';

// D391: checking an AI function against objects whose answer you know (Foundry's AIP Evals). On an AI function's page in
// the ontology: the person's evaluation of it, its cases (an object and the value the function should give), and its
// runs, each scored by the version it ran, on main or the branch being worked on; a case right before and wrong now with
// the same version is drift, said plainly. A case is added from an object picked here, or from a value read by Silo's AI
// on the object's own page.

import { isActive, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { ObjectPicker, type PickedObject } from '../../components/objectPicker.component.tsx';
import { EmptyNote, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useAction } from '../../hooks/action.hook.ts';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { objectHref } from '../../navigation/links.navigation.ts';
import type { Manifest } from './words.view.ts';
import styles from './ontology.view.module.css';

type Fn = Manifest['functions'][number];
type Value = string | number | boolean | null;
type Run = Output<'getFunctionEval'>['runs'][number];
const INVALIDATES = ['listFunctionEvals', 'getFunctionEval', 'getFunctionEvalRun'] as const;

/** A value as people read it: "Not stated" where the text does not say one. */
export function said(value: unknown): string {
  if (value === null || value === undefined) return 'Not stated';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

/** The value a case should give, in the function's type, or that the text does not state one. */
function ExpectedField({ type, value, onChange }: { type: string; value: Value; onChange: (v: Value) => void }) {
  const [last, setLast] = useState<Value>(value ?? (type === 'boolean' ? true : ''));
  const notStated = value === null;
  return (
    <div className={styles.stack}>
      {type === 'boolean' ? (
        <SelectField label="It should give" value={String(notStated ? last : value)} disabled={notStated}
          onChange={(e) => { const v = e.target.value === 'true'; setLast(v); onChange(v); }} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
      ) : (
        <TextField label="It should give" disabled={notStated} value={notStated ? String(last ?? '') : String(value ?? '')}
          type={type === 'date' ? 'date' : type === 'integer' || type === 'decimal' ? 'number' : 'text'} step={type === 'decimal' ? 'any' : undefined}
          hint={type === 'string' ? 'Compared without regard to capitals or spacing.' : undefined}
          onChange={(e) => {
            const raw = e.target.value;
            const v = (type === 'integer' || type === 'decimal') && raw.trim() !== '' ? Number(raw) : raw;
            setLast(v);
            onChange(v);
          }} />
      )}
      <Checkbox label="The text does not state it" checked={notStated} onChange={() => onChange(notStated ? last : null)} />
    </div>
  );
}

/** A run's score and where it ran, in words. */
function RunWords({ run }: { run: Run }) {
  if (run.status === 'failed') return <span>Not run: {run.failure}</span>;
  return <span>{run.passed} of {run.total} right</span>;
}

function RunDetail({ evalId, runId, titles, onClose }: { evalId: string; runId: string; titles: Map<string, string | null>; onClose: () => void }) {
  const run = useQuery('getFunctionEvalRun', { params: { evalId, runId } });
  return (
    <Dialog open onClose={onClose} title="What Silo's AI read" size="lg"
      description={run.data === undefined ? undefined : `Version ${run.data.functionVersion}${run.data.branchId === null ? ' in the live model' : ' on a branch'}${run.data.model !== null ? `, read by ${run.data.model}` : ''}.`}>
      {run.data === undefined ? <Loading label="Reading the run" /> : (
        <DataTable label="Cases" rows={run.data.cases} rowKey={(c) => c.caseId} columns={[
          { id: 'object', header: 'Object', primary: true, cell: (c) => titles.get(c.caseId) ?? 'An object' },
          { id: 'expected', header: 'Should give', cell: (c) => said(c.expected) },
          { id: 'got', header: 'Silo\'s AI read', cell: (c) => said(c.got) },
          { id: 'outcome', header: 'Right', cell: (c) => (c.outcome === 'pass' ? <Badge tone="ok">Right</Badge> : <Badge tone="danger">Wrong</Badge>) },
        ]} />
      )}
    </Dialog>
  );
}

/** An AI function's evaluation, on its page in the ontology. */
export function FunctionEvaluations({ fn, branchId }: { fn: Fn; branchId: string | undefined }) {
  const say = useToast();
  const list = useQuery('listFunctionEvals', { query: { functionId: fn.id } });
  const create = useMutation('createFunctionEval', { invalidates: INVALIDATES });
  const first = list.data?.evals[0];
  return (
    <div className={styles.stack}>
      <h3>Check it</h3>
      {list.error !== undefined ? <ErrorMessage error={list.error} /> : list.data === undefined ? <Loading label="Reading its checks" /> : first === undefined ? (
        <>
          <EmptyNote>Check this function against objects whose answer you know, before and after you change it. Each check run is scored and kept, so a change for the worse shows.</EmptyNote>
          <div><Button variant="primary" pending={create.pending} blocked={create.blocked} onClick={async () => {
            const r = await create.run({ body: { name: `Checks of ${fn.apiName.replaceAll('_', ' ')}`, functionApiName: fn.apiName, ...(branchId !== undefined ? { branchId } : {}) } });
            if (r.ok) say('Ready: add the objects to check it against');
          }}>Start checking it</Button></div>
          {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        </>
      ) : <Evaluation evalId={first.id} fn={fn} branchId={branchId} />}
    </div>
  );
}

function Evaluation({ evalId, fn, branchId }: { evalId: string; fn: Fn; branchId: string | undefined }) {
  const say = useToast();
  const ev = useQuery('getFunctionEval', { params: { evalId } });
  // Background work (4 Dec 2026): every case run as a job; the run appears once it is done.
  const run = useMutation('startFunctionEvalRun', { invalidates: ['listMyBackgroundJobs'] });
  const job = useJobFor('function_eval_run', 'evalId', evalId);
  const { cache } = useData();
  const checked = useCallback(() => cache.invalidate((n) => (INVALIDATES as readonly string[]).includes(n)), [cache]);
  useWhenDone(job, checked);
  const checking = job !== undefined && isActive(job);
  const remove = useAction('removeFunctionEvalCase', { invalidates: INVALIDATES, failures: 'toast' });
  const archive = useMutation('archiveFunctionEval', { invalidates: INVALIDATES });
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<string | undefined>(undefined);
  if (ev.error !== undefined) return <ErrorMessage error={ev.error} />;
  if (ev.data === undefined) return <Loading label="Reading its checks" />;
  const data = ev.data;
  const titles = new Map(data.caseList.map((c) => [c.id, c.title]));
  const latest = data.runs[0];
  const go = async (onBranch: boolean) => {
    const r = await run.run({ params: { evalId }, body: onBranch && branchId !== undefined ? { branchId } : {} });
    if (r.ok) say('Checking it: what it got right shows here when it is done');
  };
  return (
    <div className={styles.stack}>
      {latest?.drift === true ? (
        <Banner tone="warn" title="Its answers changed">
          The last check got wrong a case the check before it got right, with the same version of the function: the AI model reads it differently now. Look at what it read, and change the instructions if needed.
        </Banner>
      ) : null}
      <div className={styles.row}>
        <Button variant="primary" pending={run.pending || checking} blocked={run.blocked ?? (data.cases === 0 ? 'Add an object to check it against first' : undefined)} onClick={() => go(false)}>Check main&apos;s version</Button>
        {branchId !== undefined ? <Button pending={run.pending || checking} blocked={run.blocked ?? (data.cases === 0 ? 'Add an object to check it against first' : undefined)} onClick={() => go(true)}>Check this branch&apos;s version</Button> : null}
        <Button icon="plus" onClick={() => setAdding(true)} disabled={data.cases >= 100}>Add an object</Button>
        <Button variant="ghost" pending={archive.pending} onClick={async () => {
          const r = await archive.run({ params: { evalId } });
          if (r.ok) say('Stopped checking it: its objects and past checks are put away');
        }}>Stop checking it</Button>
      </div>
      {archive.error !== undefined ? <ErrorMessage error={archive.error} /> : null}
      {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
      {checking ? <p className={styles.muted} role="status">Checking it against each object. You can leave this page: Silo carries on, and tells you when it is done.</p> : null}
      {data.caseList.length === 0 ? <EmptyNote>No objects yet. Add one whose answer you know, or use &quot;Add as a check&quot; beside a value read by Silo&apos;s AI on an object&apos;s page.</EmptyNote> : (
        <DataTable label="Objects it is checked against" rows={data.caseList} rowKey={(c) => c.id} columns={[
          { id: 'object', header: 'Object', primary: true, cell: (c) => <Link href={objectHref({ objectTypeId: data.objectTypeId, objectId: c.objectId })}>{c.title ?? 'An object'}</Link> },
          { id: 'expected', header: 'Should give', cell: (c) => said(c.expected) },
          { id: 'added', header: 'Added', cell: (c) => <Time value={c.createdAt} /> },
          { id: 'remove', header: <span className="visually-hidden">Remove</span>, align: 'end', cell: (c) => (
            <Button variant="ghost" pending={remove.pending} onClick={async () => { const r = await remove.run({ params: { evalId, caseId: c.id } }); if (r.ok) say('Removed'); }}>Remove</Button>
          ) },
        ]} />
      )}
      {data.runs.length > 0 ? (
        <DataTable label="Checks run" rows={data.runs} rowKey={(r) => r.id} columns={[
          { id: 'when', header: 'When', primary: true, cell: (r) => <Time value={r.startedAt} /> },
          { id: 'version', header: 'Version', cell: (r) => `${r.functionVersion}${r.branchId === null ? ' in the live model' : ' on a branch'}` },
          { id: 'score', header: 'Score', cell: (r) => <span className={styles.row}><RunWords run={r} />{r.drift ? <Badge tone="warn">Answers changed</Badge> : null}</span> },
          { id: 'open', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (r) => (r.status === 'completed' ? <Button variant="ghost" onClick={() => setShown(r.id)}>What it read</Button> : null) },
        ]} />
      ) : null}
      {adding ? <AddCaseDialog evalId={evalId} fn={fn} branchId={branchId} objectTypeId={data.objectTypeId} onClose={() => setAdding(false)} /> : null}
      {shown !== undefined ? <RunDetail evalId={evalId} runId={shown} titles={titles} onClose={() => setShown(undefined)} /> : null}
    </div>
  );
}

function AddCaseDialog({ evalId, fn, branchId, objectTypeId, onClose }: { evalId: string; fn: Fn; branchId: string | undefined; objectTypeId: string; onClose: () => void }) {
  const say = useToast();
  const add = useMutation('addFunctionEvalCase', { invalidates: INVALIDATES });
  const [object, setObject] = useState<PickedObject | undefined>(undefined);
  const [expected, setExpected] = useState<Value>('');
  return (
    <Dialog open onClose={onClose} title="Add an object to check it against" size="md" busy={add.pending}
      description="Its text is kept, as you see it now, so every check reads the same text. Say what the function should give for it.">
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        if (object === undefined) return;
        const r = await add.run({ params: { evalId }, body: { objectId: object.objectId, expected, ...(branchId !== undefined ? { branchId } : {}) } });
        if (r.ok) { say('Added'); onClose(); }
      }}>
        <ObjectPicker label="Object" objectTypeIds={[objectTypeId]} value={object} onChange={setObject} />
        <ExpectedField type={fn.version.outputType.dataType} value={expected} onChange={setExpected} />
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={add.pending} blocked={add.blocked} disabled={object === undefined || expected === ''}>Add it</Button></FormActions>
      </form>
    </Dialog>
  );
}

/**
 * On an object's page, beside a value read by Silo's AI: kept as a check of the function that read it, with the value it
 * should have given (what it read, unless corrected). The person's evaluation of the function, made if they have none.
 */
export function AddAsCheck({ objectTypeId, objectId, propertyApiName, value }: { objectTypeId: string; objectId: string; propertyApiName: string; value: unknown }) {
  const say = useToast();
  const [open, setOpen] = useState(false);
  const ontology = useQuery('readOntology', open ? { query: {} } : null);
  const type = ontology.data?.objectTypes.find((t) => t.id === objectTypeId);
  const versionId = type?.properties.find((p) => p.apiName === propertyApiName)?.computedFunctionVersionId;
  const fn = ontology.data?.functions.find((f) => f.version.id === versionId && f.kind === 'ai');
  const evals = useQuery('listFunctionEvals', fn === undefined ? null : { query: { functionId: fn.id } });
  const create = useMutation('createFunctionEval', { invalidates: INVALIDATES });
  const add = useMutation('addFunctionEvalCase', { invalidates: INVALIDATES });
  const [expected, setExpected] = useState<Value>(value === undefined ? null : value as Value);
  const pending = create.pending || add.pending;
  return (
    <>
      <Button variant="ghost" blocked={add.blocked} onClick={() => setOpen(true)}>Add as a check</Button>
      {open ? (
        <Dialog open onClose={() => setOpen(false)} title="Keep this as a check" size="md" busy={pending}
          description="Each time the function is checked, Silo's AI reads this object's text as it is now and its answer is compared with this one.">
          {ontology.data === undefined || (fn !== undefined && evals.data === undefined) ? <Loading label="Reading the function" /> : fn === undefined ? (
            <EmptyNote>This value is not read by an AI function you may see.</EmptyNote>
          ) : (
            <form className={styles.form} onSubmit={async (event) => {
              event.preventDefault();
              let evalId = evals.data?.evals[0]?.id;
              if (evalId === undefined) {
                const made = await create.run({ body: { name: `Checks of ${fn.apiName.replaceAll('_', ' ')}`, functionApiName: fn.apiName } });
                if (!made.ok) return;
                evalId = made.data.id;
              }
              const r = await add.run({ params: { evalId }, body: { objectId, expected } });
              if (r.ok) { say(`Kept as a check of ${fn.apiName.replaceAll('_', ' ')}`); setOpen(false); }
            }}>
              <p>Checks the AI function <strong>{fn.apiName.replaceAll('_', ' ')}</strong>. Correct the value if Silo&apos;s AI read it wrong.</p>
              <ExpectedField type={fn.version.outputType.dataType} value={expected} onChange={setExpected} />
              {create.error !== undefined ? <ErrorMessage error={create.error} /> : add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
              <FormActions><Button onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" variant="primary" pending={pending} disabled={expected === ''}>Keep it</Button></FormActions>
            </form>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
