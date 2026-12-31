'use client';

// Data pipelines (D235, D241): transform data on a schedule. Inputs are saved object sets with
// chosen properties (columns named by the properties' API names); steps transform them in order;
// the preview runs the steps over what the person may read now and names the step that fails; the
// output is an Import Silo source each run writes a CSV into, from where it is read like any other
// data. A schedule runs it unattended as its own principal, never exceeding its owner, pausing
// after failures in a row; runs are listed with what they wrote or why they failed, and a failed
// run's notification opens it here. Pipelines are their owner's alone.

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { Page, Panel, Properties, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ScheduleField } from '../../components/schedule.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { idFrom, NameDialog, NotFound, useDraft } from './kit.view.tsx';
import { columnsThrough, type Columns } from './stepColumns.view.ts';
import { draftNotes, type TableDraftNotes } from './tableDraft.view.ts';
import { STEP_LABEL, Steps } from './steps.view.tsx';
import styles from './studio.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';
import { COMPILED_LANGUAGES, LANGUAGE_NAMES } from '../../../../server/src/utils/codeLanguages.util.ts';
import type { CodeRunView } from '../../../../server/src/contracts/workspace/pipeline.contract.ts';
import { BuiltFor } from '../connect/requirements.view.tsx';
import { PipelineUpdates } from './pipelineUpdates.view.tsx';

type Pipeline = Output<'getPipeline'>;
type Doc = Pipeline['document'];
type Input = Doc['inputs'][number];
type Run = Output<'listPipelineRuns'>['runs'][number];
type Tab = 'build' | 'preview' | 'schedule' | 'runs' | 'versions' | 'updates';
const pipelineHref = (id: string, extra: Record<string, string | undefined> = {}) => hrefWith('/studio/pipelines/', { pipeline: id, ...extra });
const INPUT_NAME = /^[a-z][a-z0-9_]{0,30}$/;
const PRESETS = [
  { value: '0 * * * *', label: 'Every hour' }, { value: '0 6 * * *', label: 'Every day at 06:00' },
  { value: '0 6 * * 1-5', label: 'Weekdays at 06:00' }, { value: '0 6 * * 1', label: 'Mondays at 06:00' },
];
const TABS: TabDef<Tab>[] = [
  { id: 'build', label: 'Build' }, { id: 'preview', label: 'Preview' }, { id: 'schedule', label: 'Schedule' }, { id: 'runs', label: 'Runs' },
  { id: 'versions', label: 'Versions' }, { id: 'updates', label: 'Updates' },
];

/** /studio/pipelines/: the directory, a pipeline open, or a run, an update or a join a notification named. */
export function Pipelines() {
  const [params] = useParams();
  const open = params.get('pipeline');
  const run = params.get('run');
  const update = params.get('update');
  const joinLink = params.get('joinLink');
  if (open !== null) {
    const id = idFrom(open);
    return id === undefined ? <NotFound title="Pipelines" what="a pipeline" icon="arrowRight" href="/studio/pipelines/" /> : <PipelineEditor key={id} pipelineId={id} />;
  }
  if (run !== null) {
    const id = idFrom(run);
    return id === undefined ? <NotFound title="Pipelines" what="a run" icon="arrowRight" href="/studio/pipelines/" /> : <RunRedirect runId={id} />;
  }
  // C.H.A.O.S stage 10 (D442): a notice about an update a proven link brought, or a join whose link stopped holding.
  if (update !== null || joinLink !== null) {
    const id = idFrom(update ?? joinLink!);
    return id === undefined ? <NotFound title="Pipelines" what="the pipeline" icon="arrowRight" href="/studio/pipelines/" />
      : <NoticeRedirect query={update !== null ? { updateId: id } : { joinLinkId: id }} />;
  }
  return <PipelineDirectory />;
}

/** A notice's pipeline found, and opened where it is dealt with: its updates, or its versions for a join that no longer holds. */
function NoticeRedirect({ query }: { query: { updateId: string } | { joinLinkId: string } }) {
  const router = useRouter();
  const read = useQuery('locatePipelineNotice', { query });
  useEffect(() => {
    if (read.data !== undefined) router.replace(pipelineHref(read.data.pipelineId, { tab: 'updateId' in query ? 'updates' : 'versions' }) as never);
  }, [read.data, router, query]);
  return <Page title="Pipeline" crumbs={[{ label: 'Apps and tools' }, { label: 'Pipelines', href: '/studio/pipelines/' }]}><QueryView query={read} what="The pipeline">{() => <Loading label="Opening the pipeline" />}</QueryView></Page>;
}

/** A run by its id, sent on to its pipeline's runs. */
function RunRedirect({ runId }: { runId: string }) {
  const router = useRouter();
  const read = useQuery('getPipelineRun', { params: { runId } });
  useEffect(() => {
    if (read.data !== undefined) router.replace(pipelineHref(read.data.pipelineId, { tab: 'runs', run: read.data.id }) as never);
  }, [read.data, router]);
  return <Page title="Pipeline run" crumbs={[{ label: 'Apps and tools' }, { label: 'Pipelines', href: '/studio/pipelines/' }]}><QueryView query={read} what="The run">{() => <Loading label="Opening its pipeline" />}</QueryView></Page>;
}

function scheduleText(s: Pipeline['schedule']): string {
  if (s === null) return 'Not scheduled';
  if (s.status === 'active') return `${PRESETS.find((p) => p.value === s.schedule)?.label ?? s.schedule} (${s.timeZone})`;
  return s.pausedReason === 'failures' ? `Paused after ${plural(s.failuresInARow, 'failed run')} in a row` : 'Paused: the pipeline is archived';
}

function PipelineDirectory() {
  const [params, set] = useParams();
  const [tab, setTab] = useTab<'active' | 'archived'>([{ id: 'active', label: 'Active' }, { id: 'archived', label: 'Archived' }], 'filter');
  const list = useQuery('listPipelines', { query: { archived: tab === 'archived' ? 'true' : 'false' } }, { keepPrevious: true });
  const create = useMutation('createPipeline', { invalidates: ['listPipelines'] });
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: 'Pipelines' });
  return (
    <Page title="Pipelines" description="Clean, join and reshape object sets, and write the result into an Import Silo, where it is data like any other."
      crumbs={[{ label: 'Apps and tools' }]}
      actions={<Button variant="primary" icon="plus" blocked={create.blocked} onClick={() => set({ new: '1' })}>New pipeline</Button>}>
      <Tabs label="Which pipelines" tabs={[{ id: 'active', label: 'Active' }, { id: 'archived', label: 'Archived' }]} current={tab} onChange={setTab} />
      <TabPanel id={tab}>
        <QueryView query={list} what="Pipelines" isEmpty={(d) => d.pipelines.length === 0}
          empty={tab === 'active'
            ? <Tutorial of="studio.pipelines" icon="arrowRight" title="No pipelines yet" action={<Button size="sm" variant="primary" icon="plus" blocked={create.blocked} onClick={() => set({ new: '1' })}>New pipeline</Button>}>A pipeline reads object sets, transforms them and writes the result into an Import Silo, by hand or on a schedule.</Tutorial>
            : <EmptyState icon="arrowRight" title="None archived">Archived pipelines stay here, their schedules stopped.</EmptyState>}>
          {(d) => (
            <DataTable label="Pipelines" rows={d.pipelines} rowKey={(p) => p.id} rowHref={(p) => pipelineHref(p.id)} columns={[
              { id: 'name', header: 'Pipeline', primary: true, cell: (p) => p.name },
              { id: 'schedule', header: 'Schedule', cell: (p) => (p.schedule?.status === 'paused' && p.schedule.pausedReason === 'failures' ? <Badge tone="warn">{scheduleText(p.schedule)}</Badge> : scheduleText(p.schedule)) },
              { id: 'next', header: 'Next run', width: 'sm', cell: (p) => (p.schedule?.nextRunAt == null ? '—' : <Time value={p.schedule.nextRunAt} />) },
              { id: 'updated', header: 'Changed', width: 'sm', sortValue: (p) => p.updatedAt, cell: (p) => <Time value={p.updatedAt} /> },
            ]} />
          )}
        </QueryView>
      </TabPanel>
      {params.get('new') !== null ? <NewPipeline onClose={() => set({ new: undefined })} /> : null}
    </Page>
  );
}

function NewPipeline({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const create = useMutation('createPipeline', { invalidates: ['listPipelines'] });
  const [name, setName] = useState('');
  const [input, setInput] = useState<Input>({ id: 'input_1', objectSetId: '', propertyIds: [], limit: 10_000 });
  return (
    <Dialog open onClose={onClose} title="New pipeline" size="md" busy={create.pending} description="Start with one input; add more inputs, the steps and where it writes in the editor.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await create.run({ body: { name: name.trim(), document: { schemaVersion: '1', inputs: [input], steps: [] } } });
        if (r.ok) router.push(pipelineHref(r.data.id) as never);
      }}>
        <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
        <InputEditor input={input} onChange={setInput} />
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={create.pending} blocked={create.blocked} disabled={name.trim() === '' || (input.objectSetId ?? input.objectTypeId ?? '') === '' || input.propertyIds.length === 0}>Make the pipeline</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function InputEditor({ input, onChange, onRemove }: { input: Input; onChange: (i: Input) => void; onRemove?: (() => void) | undefined }) {
  const { data: vocabulary } = useVocabulary();
  const sets = useQuery('listOntologyObjectSets', { query: {} });
  // A saved set, or every object of a type (D325).
  const typeId = input.objectTypeId ?? sets.data?.objectSets.find((s) => s.id === input.objectSetId)?.baseTypeId;
  const type = vocabulary?.objectTypes.find((t) => t.id === typeId);
  const reads = input.objectTypeId !== undefined ? `type:${input.objectTypeId}` : input.objectSetId ? `set:${input.objectSetId}` : '';
  const choose = (value: string) => {
    const { objectSetId: _s, objectTypeId: _t, ...rest } = input;
    const [kind, id] = value.split(':') as ['set' | 'type', string];
    onChange(kind === 'type' ? { ...rest, objectTypeId: id, propertyIds: [] } : { ...rest, objectSetId: id, propertyIds: [] });
  };
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <strong className={styles.mono}>{input.id}</strong>
        {onRemove !== undefined ? <IconButton size="sm" icon="trash" label={`Remove ${input.id}`} onClick={onRemove} /> : null}
      </div>
      <div className={styles.fields}>
        <TextField label="Name" className={styles.mono} value={input.id} onChange={(e) => onChange({ ...input, id: e.target.value })}
          error={INPUT_NAME.test(input.id) ? undefined : 'Lower-case letters, digits and underscores, starting with a letter'} />
        <SelectField label="Reads" required value={reads} placeholder={sets.data === undefined ? 'Listing…' : 'Choose a saved set or a type'}
          onChange={(e) => choose(e.target.value)}
          options={[
            ...(sets.data?.objectSets ?? []).map((s) => ({ value: `set:${s.id}`, label: s.name })),
            ...(vocabulary?.objectTypes ?? []).map((t) => ({ value: `type:${t.id}`, label: `Every ${t.displayName}` })),
          ]}
          hint="A saved object set, or every object of a type you may see." />
        <TextField label="At most" type="number" min={1} max={50_000} value={input.limit} onChange={(e) => onChange({ ...input, limit: Math.max(1, Math.min(50_000, Number(e.target.value) || 1)) })} />
        <TextField label="Each row's object as" className={styles.mono} value={input.idColumn ?? ''} placeholder="Not included"
          hint="A column holding each row's object, so a plan's chosen rows can be staged as Actions on them."
          onChange={(e) => { const v = e.target.value.trim(); onChange(v === '' ? (({ idColumn: _i, ...rest }) => rest)(input) : { ...input, idColumn: v }); }} />
      </div>
      {input.objectTypeId !== undefined && type !== undefined ? (
        <div className={styles.fields}>
          <TextField label="Only those that mention" value={input.search?.words ?? ''} placeholder="Every one" maxLength={200}
            hint="Words the system's own search finds (as a mailbox's search does), so only those are read."
            onChange={(e) => {
              const words = e.target.value;
              const { search: _s, ...rest } = input;
              onChange(words.trim() === '' ? rest : { ...rest, search: { propertyId: input.search?.propertyId ?? type.titleProperty ?? type.properties[0]?.identityId ?? '', words } });
            }} />
          {input.search !== undefined ? (
            <SelectField label="In" value={input.search.propertyId} onChange={(e) => onChange({ ...input, search: { ...input.search!, propertyId: e.target.value } })}
              options={type.properties.map((x) => ({ value: x.identityId, label: x.displayName }))} />
          ) : null}
        </div>
      ) : null}
      {type !== undefined ? (
        <fieldset className={styles.fieldset}>
          <legend>Columns</legend>
          <div className={styles.checks}>{type.properties.map((p) => (
            <Checkbox key={p.identityId} label={<>{p.displayName} <span className={styles.mono}>{p.apiName}</span></>} checked={input.propertyIds.includes(p.identityId)}
              onChange={(e) => onChange({ ...input, propertyIds: e.target.checked ? [...input.propertyIds, p.identityId] : input.propertyIds.filter((x) => x !== p.identityId) })} />
          ))}</div>
        </fieldset>
      ) : null}
    </div>
  );
}

function PipelineEditor({ pipelineId }: { pipelineId: string }) {
  const router = useRouter();
  const say = useToast();
  const read = useQuery('getPipeline', { params: { pipelineId } });
  const save = useMutation('savePipeline', { invalidates: ['getPipeline', 'listPipelines'] });
  const run = useMutation('runPipeline', { invalidates: ['listPipelineRuns'] });
  const archive = useMutation('archivePipeline', { invalidates: ['getPipeline', 'listPipelines'] });
  const [tab, setTab] = useTab(TABS);
  const [dialog, setDialog] = useState<'rename' | 'archive' | 'table' | undefined>();
  const p = read.data;
  const draft = useDraft<Doc>(p);
  const { data: vocabulary } = useVocabulary();
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: p?.name ?? 'a pipeline' });
  if (p === undefined || draft.doc === undefined) {
    return <Page title="Pipeline" crumbs={[{ label: 'Apps and tools' }, { label: 'Pipelines', href: '/studio/pipelines/' }]}><QueryView query={read} what="The pipeline">{() => null}</QueryView></Page>;
  }
  const doc = draft.doc;
  const archived = p.archivedAt !== null;
  // An input's columns are its properties' API names, as the steps read them.
  const apiNames = new Map((vocabulary?.objectTypes ?? []).flatMap((t) => t.properties.map((x) => [x.identityId, x.apiName] as const)));
  const inputColumns = (id: string): Columns => {
    const input = doc.inputs.find((x) => x.id === id);
    if (input === undefined) return undefined;
    const names = input.propertyIds.map((x) => apiNames.get(x));
    if (names.some((x) => x === undefined)) return undefined;
    return input.idColumn === undefined || names.includes(input.idColumn) ? names as string[] : [...names as string[], input.idColumn];
  };
  const doSave = async (name?: string) => {
    const r = await save.run({ params: { pipelineId }, body: { ...(name === undefined ? {} : { name }), document: doc, lockVersion: draft.lockVersion } });
    if (!r.ok) return false;
    draft.saved(r.data);
    say('Saved');
    return true;
  };
  const runBlocked = archived ? 'Archived' : draft.edited ? 'Save it first' : doc.output === undefined ? 'Choose where it writes first, or keep it as a table' : run.blocked;
  const columnsOut = columnsThrough(inputColumns(doc.inputs[0]?.id ?? ''), doc.steps, inputColumns).at(-1);
  return (
    <Page title={p.name} documentTitle={p.name} width="full" crumbs={[{ label: 'Apps and tools' }, { label: 'Pipelines', href: '/studio/pipelines/' }]}
      meta={<span className={styles.row}>{archived ? <Badge>Archived</Badge> : null}<span className={styles.muted}>{scheduleText(p.schedule)}</span>{draft.edited ? <Badge tone="warn">Unsaved changes</Badge> : null}</span>}
      actions={
        <div className={styles.row}>
          {!archived ? <Button variant="primary" icon="check" pending={save.pending} disabled={!draft.edited} blocked={save.blocked} onClick={() => void doSave()}>Save</Button> : null}
          <Button icon="play" pending={run.pending} blocked={runBlocked} onClick={() => void run.run({ params: { pipelineId } }).then((r) => {
            if (!r.ok) return;
            say(r.data.status === 'failed' ? 'The run failed: see Runs' : 'Run started');
            setTab('runs');
          })}>Run it now</Button>
          {doc.output === undefined && !archived ? (
            <Button icon="table" blocked={draft.edited ? 'Save it first' : undefined} onClick={() => setDialog('table')}>Keep as a table</Button>
          ) : null}
          <Menu label="More" items={[
            { label: 'Rename', icon: 'edit', disabled: archived, onSelect: () => setDialog('rename') },
            { separator: true },
            { label: 'Archive', icon: 'trash', tone: 'danger', disabled: archived, blocked: archive.blocked, onSelect: () => setDialog('archive') },
          ]} renderTrigger={(x) => <IconButton {...x} label="More" icon="more" />} />
        </div>
      }>
      <div className={styles.stack} data-grow-host="">
        {archived ? <Banner tone="info" title="Archived">Its schedule is stopped; it can be read, not run.</Banner> : null}
        <FromQuestion pipelineId={pipelineId} kept={doc.output !== undefined} onKeep={() => setDialog('table')} />
        {draft.stale ? <Banner tone="warn" title="Saved elsewhere since you opened it">Saving now would be refused. Copy what you changed, then open it again.</Banner> : null}
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
        <Tabs label="Pipeline" tabs={TABS} current={tab} onChange={setTab} />
        <TabPanel id={tab}>
          {tab === 'build' ? (
            <fieldset className={styles.fieldset} disabled={archived} aria-label="The pipeline">
              <div className={styles.stack} data-grow-host="">
                <Section title="Inputs" description="Saved object sets, read as whoever runs it; columns are named by the properties' API names. The first is what the steps start from; the others can be joined."
                  actions={doc.inputs.length < 5 ? <Button size="sm" icon="plus" onClick={() => draft.change({ ...doc, inputs: [...doc.inputs, { id: `input_${doc.inputs.length + 1}`, objectSetId: '', propertyIds: [], limit: 10_000 }] })}>Add an input</Button> : undefined}>
                  <div className={styles.stackTight}>{doc.inputs.map((input, i) => (
                    <InputEditor key={i} input={input} onChange={(x) => draft.change({ ...doc, inputs: doc.inputs.map((y, j) => (j === i ? x : y)) })}
                      onRemove={doc.inputs.length > 1 ? () => draft.change({ ...doc, inputs: doc.inputs.filter((_, j) => j !== i) }) : undefined} />
                  ))}</div>
                </Section>
                <Section title="Steps" description="Applied in order to the first input.">
                  <Steps steps={doc.steps} inputs={doc.inputs.slice(1).map((x) => x.id)} start={inputColumns(doc.inputs[0]?.id ?? '')} inputColumns={inputColumns}
                    onChange={(steps) => draft.change({ ...doc, steps })} />
                </Section>
                <OutputEditor doc={doc} onChange={draft.change} />
              </div>
            </fieldset>
          ) : tab === 'preview' ? (
            <div className={styles.stack} data-grow-host="">
              <PreviewPanel pipelineId={pipelineId} doc={doc} edited={draft.edited} />
              <StagePlanPanel pipelineId={pipelineId} doc={doc} />
            </div>
          ) : tab === 'schedule' ? (
            <ScheduleEditor pipeline={p} edited={draft.edited} />
          ) : tab === 'versions' ? (
            <>
              <Versions pipeline={p} edited={draft.edited} onRestored={(restored) => draft.saved(restored)} />
              <BuiltFor artefactKind="pipeline" artefactId={p.id} />
            </>
          ) : tab === 'updates' ? (
            <PipelineUpdates pipeline={p} edited={draft.edited} onSaved={(saved) => draft.saved(saved)} />
          ) : (
            <Runs pipelineId={pipelineId} siloId={doc.output?.siloId} />
          )}
        </TabPanel>
      </div>
      {dialog === 'table' ? <KeepTableDialog pipeline={p} columns={columnsOut} onClose={() => setDialog(undefined)} onMade={() => { setDialog(undefined); setTab('runs'); }} /> : null}
      <NameDialog key={`rename:${p.lockVersion}`} open={dialog === 'rename'} title="Rename the pipeline" initial={p.name} action="Rename" pending={save.pending} error={save.error}
        hint={draft.edited ? 'Renaming saves your other changes too.' : undefined}
        onClose={() => setDialog(undefined)} onSave={(n) => void doSave(n).then((ok) => ok && setDialog(undefined))} />
      <ConfirmDialog open={dialog === 'archive'} onClose={() => setDialog(undefined)} title={`Archive ${p.name}?`} confirmLabel="Archive" tone="danger"
        onConfirm={async () => {
          const r = await archive.run({ params: { pipelineId } });
          if (r.ok) {
            say('Archived: its schedule is stopped');
            router.push('/studio/pipelines/' as never);
          }
          return r;
        }}><p>Its schedule stops. What it already wrote stays in its Silo.</p></ConfirmDialog>
    </Page>
  );
}

/** A step said in a line, by the Build tab's own name for it, with the column it makes and the expression it is given. */
const stepLine = (step: Doc['steps'][number]): string => {
  const said = step as { op: Doc['steps'][number]['op']; cel?: string; as?: string; language?: string };
  return [STEP_LABEL[said.op], said.as, said.cel ?? (said.language === undefined ? undefined : `${said.language} code`)].filter(Boolean).join(': ');
};

/**
 * ENG-623: every saved version of the pipeline, newest first, each opened to its steps; an earlier one restored as a new
 * version, so nothing kept is ever changed. A run names the version it ran.
 */
function Versions({ pipeline, edited, onRestored }: { pipeline: Pipeline; edited: boolean; onRestored: (restored: Pipeline) => void }) {
  const say = useToast();
  const people = useDirectory();
  const versions = useQuery('listPipelineVersions', { params: { pipelineId: pipeline.id } });
  const restore = useMutation('restorePipelineVersion', { invalidates: ['getPipeline', 'listPipelines', 'listPipelineVersions'] });
  const [opened, setOpened] = useState<number | undefined>();
  const [restoring, setRestoring] = useState<number | undefined>();
  const one = useQuery('getPipelineVersion', opened === undefined ? null : { params: { pipelineId: pipeline.id, version: opened } });
  return (
    <Section title="Versions" description="Each save is kept exactly as it was. A run names the version it ran. Restoring an earlier version saves it again as a new one, so no version is ever changed.">
      <QueryView query={versions} what="Versions" isEmpty={(d) => d.versions.length === 0} empty={<EmptyNote>No versions yet.</EmptyNote>}>
        {(d) => (
          <DataTable label="Versions" rows={d.versions} rowKey={(v) => String(v.version)} columns={[
            { id: 'version', header: 'Version', primary: true, cell: (v) => (
              <span className={styles.row}><Button variant="link" size="sm" onClick={() => setOpened(v.version)}>Version {v.version}</Button>{v.current ? <Badge tone="ok">Now</Badge> : null}</span>
            ) },
            { id: 'name', header: 'Called', cell: (v) => v.name },
            { id: 'steps', header: 'Steps', width: 'sm', align: 'end', cell: (v) => formatNumber(v.steps) },
            { id: 'by', header: 'Saved by', width: 'md', cell: (v) => people.nameOf(v.savedBy) },
            { id: 'when', header: 'When', width: 'md', cell: (v) => <Time value={v.savedAt} exact /> },
            { id: 'from', header: 'Restored from', width: 'sm', cell: (v) => (v.restoredFrom === null ? '' : `Version ${v.restoredFrom}`) },
            // C.H.A.O.S stage 10 (D442): a version an update made, to follow a link Silo proved.
            { id: 'update', header: 'Made by', width: 'sm', cell: (v) => (v.updateId === null ? '' : <Badge tone="info">A proven link</Badge>) },
            { id: 'restore', header: <span className="visually-hidden">Restore</span>, align: 'end', cell: (v) => (v.current ? null : (
              <Button size="sm" blocked={pipeline.archivedAt !== null ? 'Archived' : edited ? 'Save your changes first' : restore.blocked} onClick={() => setRestoring(v.version)}>Restore</Button>
            )) },
          ]} />
        )}
      </QueryView>
      <Dialog open={opened !== undefined} onClose={() => setOpened(undefined)} title={`Version ${opened ?? ''}`} size="md"
        description={one.data === undefined ? undefined : `${one.data.name} · saved by ${people.nameOf(one.data.savedBy)}`}>
        {one.data === undefined ? (one.status === 'error' ? <ErrorMessage error={one.error} onRetry={one.refetch} /> : <Loading label="Reading the version" block={false} />) : (
          <ol aria-label="Its steps">{one.data.document.steps.map((step, i) => <li key={i}>{stepLine(step)}</li>)}</ol>
        )}
      </Dialog>
      <ConfirmDialog open={restoring !== undefined} onClose={() => setRestoring(undefined)} title={`Restore version ${restoring ?? ''}?`} confirmLabel="Restore"
        onConfirm={async () => {
          const r = await restore.run({ params: { pipelineId: pipeline.id, version: restoring! }, body: { lockVersion: pipeline.lockVersion } });
          if (r.ok) {
            onRestored(r.data);
            say(`Version ${restoring} restored, as version ${r.data.version}`);
          }
          return r;
        }}>
        <p>Its steps and name become the pipeline&rsquo;s again, saved as a new version. Every version stays as it was, and its schedule runs the restored steps from its next run.</p>
      </ConfirmDialog>
    </Section>
  );
}

/** A pipeline Ask made from a question (D385): what Silo added and left out, and the next step marked. */
function FromQuestion({ pipelineId, kept, onKeep }: { pipelineId: string; kept: boolean; onKeep: () => void }) {
  const [notes, setNotes] = useState<TableDraftNotes | undefined>();
  useEffect(() => setNotes(draftNotes(pipelineId)), [pipelineId]);
  if (notes === undefined || kept) return null;
  return (
    <Banner tone="info" title="Made from your question: check it, then keep it as a table">
      <p>It reads the records your answer read, and Silo&apos;s AI reads the same values from each one&apos;s text. Preview it, change what you like, then keep it: Silo writes it as a table every day and makes it an object type you can ask about.</p>
      {notes.added.length > 0 ? <ul>{notes.added.map((a) => <li key={a.column}>Silo added <strong>{a.column}</strong> {a.why}.</li>)}</ul> : null}
      {notes.notCarried.length > 0 ? <ul>{notes.notCarried.map((n) => <li key={n}>Not carried over: {n}.</li>)}</ul> : null}
      <Button size="sm" variant="primary" icon="table" onClick={onKeep}>Keep as a table</Button>
    </Banner>
  );
}

const TABLE_SCHEDULES = [
  { value: '0 6 * * *', label: 'Every day at 6:00' }, { value: '0 * * * *', label: 'Every hour' }, { value: '0 6 * * 1', label: 'Every Monday at 6:00' },
];
const TABLE_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,62}$/;

/** D385: the pipeline kept as a table: its own Silo, an object type, run now and on a schedule. */
function KeepTableDialog({ pipeline, columns, onClose, onMade }: { pipeline: Pipeline; columns: Columns; onClose: () => void; onMade: () => void }) {
  const say = useToast();
  const make = useMutation('makePipelineTable', { invalidates: ['getPipeline', 'listPipelines', 'listPipelineRuns', 'listSiloes'] });
  const suggested = draftNotes(pipeline.id)?.identifier ?? '';
  const [name, setName] = useState(pipeline.name.replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/^[^A-Za-z]+/, '').trim().slice(0, 63));
  const [identifier, setIdentifier] = useState(suggested);
  const [schedule, setSchedule] = useState('0 6 * * *');
  return (
    <Dialog open onClose={onClose} title="Keep as a table" size="md" busy={make.pending}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await make.run({ params: { pipelineId: pipeline.id }, body: { name: name.trim(), schedule, ...(identifier === '' ? {} : { identifier }) } });
        if (!r.ok) return;
        const typed = r.data.objectType.outcome === 'applied' ? ' and its object type made' : r.data.objectType.outcome === 'awaiting_review' ? '; its object type waits for review in Ontology' : '';
        say(`Kept as ${name.trim()}${typed}. Its first run has started`);
        onMade();
      }}>
        <p className={styles.muted}>Silo makes a Silo named for the table, writes this pipeline&apos;s rows into it each run (each run replacing the last), and makes it an object type you can ask about. It carries the markings of what the pipeline reads.</p>
        <TextField label="Name" required value={name} maxLength={63} onChange={(e) => setName(e.target.value)}
          error={name.trim() === '' || TABLE_NAME.test(name.trim()) ? undefined : 'Letters, digits, spaces, _ and -, starting with a letter'} hint="What each row is, in the plural: Purchases, Deliveries." />
        <SelectField label="Each row is one" value={identifier} placeholder="Row (no column identifies it)" onChange={(e) => setIdentifier(e.target.value)}
          options={(columns ?? []).map((c) => ({ value: c, label: c }))} hint="A column whose value identifies a row, such as an order number." />
        <SelectField label="Runs" value={schedule} onChange={(e) => setSchedule(e.target.value)} options={TABLE_SCHEDULES} />
        {make.error !== undefined ? <ErrorMessage error={make.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={make.pending} blocked={make.blocked} disabled={!TABLE_NAME.test(name.trim())}>Keep it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function OutputEditor({ doc, onChange }: { doc: Doc; onChange: (d: Doc) => void }) {
  const siloes = useQuery('listSiloes', { query: {} });
  const source = useMutation('createSiloSource', { refresh: false });
  const out = doc.output;
  const imports = (siloes.data?.siloes ?? []).filter((s) => s.kind === 'import' && s.status === 'active');
  return (
    <Section title="Output" description="Each run writes a CSV into an Import Silo, from where it is read through the Silo like any other data. The Silo must carry every marking of what the inputs read.">
      <div className={styles.stackTight}>
        <div className={styles.fields}>
          <SelectField label="Import Silo" value={out?.siloId ?? ''} placeholder={siloes.data === undefined ? 'Listing…' : 'None yet'}
            hint={siloes.data !== undefined && imports.length === 0 ? 'Make an Import Silo in Siloes first.' : undefined}
            onChange={async (e) => {
              const siloId = e.target.value;
              if (siloId === '') {
                const { output: _o, ...rest } = doc;
                onChange(rest as Doc);
                return;
              }
              // A source of the pipeline's own in the Silo, so its files stand apart.
              const r = await source.run({ params: { siloId }, body: { kind: 'upload' } });
              if (r.ok) onChange({ ...doc, output: { siloId, sourceId: r.data.id, filename: out?.filename ?? 'pipeline.csv' } });
            }} options={imports.map((s) => ({ value: s.id, label: s.name }))} />
          {out !== undefined ? <TextField label="File name" value={out.filename} onChange={(e) => onChange({ ...doc, output: { ...out, filename: e.target.value } })} /> : null}
        </div>
        {source.pending ? <Loading label="Making its source in the Silo" block={false} /> : null}
        {source.error !== undefined ? <ErrorMessage error={source.error} /> : null}
      </div>
    </Section>
  );
}

/** One of the person's open scenario branches to preview in (D321): a scenario, then its branch; none previews over the data as it is. */
function BranchChooser({ value, onChange }: { value: string; onChange: (branchId: string) => void }) {
  const scenarios = useQuery('listSimulationScenarios', { query: { filter: 'mine' } }, { staleMs: 60_000 });
  const [scenarioId, setScenarioId] = useState('');
  const branches = useQuery('listSimulationBranches', scenarioId === '' ? null : { params: { scenarioId } });
  const open = (branches.data?.branches ?? []).filter((b) => b.status === 'open');
  return (
    <div className={styles.fields}>
      <SelectField label="In a simulation" value={scenarioId} placeholder="As things are now" onChange={(e) => { setScenarioId(e.target.value); onChange(''); }}
        options={[{ value: '', label: 'As things are now' }, ...(scenarios.data?.scenarios ?? []).map((s) => ({ value: s.id, label: s.name }))]} />
      {scenarioId !== '' ? (
        <SelectField label="Branch" value={value} placeholder="Choose a branch" onChange={(e) => onChange(e.target.value)}
          options={open.map((b) => ({ value: b.id, label: b.name }))} hint={open.length === 0 ? 'This simulation has no open branch: stage changes in one first.' : 'Its staged changes are laid over the inputs.'} />
      ) : null}
    </div>
  );
}

function ResultTable({ columns, rows }: { columns: readonly string[]; rows: readonly (readonly (string | number | boolean | null)[])[] }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.dataTable}>
        <thead><tr>{columns.map((c) => <th key={c} scope="col" className={styles.mono}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v === null ? '' : String(v)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/**
 * A plan staged in a scenario branch (D322): the rows where a condition holds (each row's object in
 * a column its input names), the Action type staged on their objects, each with its row for the
 * Action's rules to read. Nothing is written: open, compare and promote the branch as any other.
 */
function StagePlanPanel({ pipelineId, doc }: { pipelineId: string; doc: Doc }) {
  const say = useToast();
  const types = useQuery('listActionTypes', { query: { limit: 500, status: 'confirmed' } }, { staleMs: 60_000 });
  const stage = useMutation('stagePipelinePlan', { invalidates: ['listSimulationBranches', 'readSimulationBranch'] });
  const [branchId, setBranchId] = useState('');
  const [actionTypeId, setActionTypeId] = useState('');
  const idColumns = doc.inputs.flatMap((i) => (i.idColumn === undefined ? [] : [i.idColumn]));
  const [objectColumn, setObjectColumn] = useState(idColumns[0] ?? '');
  const [when, setWhen] = useState('');
  const chosenType = (types.data?.actionTypes ?? []).find((t) => t.id === actionTypeId);
  const objectTypeId = chosenType?.current?.objectTypeId;
  return (
    <Section title="Stage the plan" description="The chosen rows' objects, with the Action type staged on them in one of your simulation branches. Each record gets the values its row gives the Action's rules. Nothing is written until the branch is promoted and approved.">
      <form className={styles.stack} data-grow-host="" aria-label="Stage the plan" onSubmit={(e) => {
        e.preventDefault();
        if (objectTypeId === undefined) return;
        void stage.run({ params: { pipelineId }, body: {
          document: doc, branchId, actionTypeId, objectTypeId, objectColumn, ...(when.trim() === '' ? {} : { when: when.trim() }), parameters: {},
        } }).then((r) => r.ok && say(`Staged on ${plural(r.data.objects, 'object')}`));
      }}>
        <BranchChooser value={branchId} onChange={setBranchId} />
        <div className={styles.fields}>
          <SelectField label="Action type" value={actionTypeId} placeholder="Choose an Action type" onChange={(e) => setActionTypeId(e.target.value)}
            options={(types.data?.actionTypes ?? []).filter((t) => t.current !== null).map((t) => ({ value: t.id, label: t.displayName }))} />
          <TextField label="Object column" className={styles.mono} value={objectColumn} onChange={(e) => setObjectColumn(e.target.value.trim())}
            hint={idColumns.length === 0 ? 'Name a column for each row\'s object on an input first.' : `An input gives ${idColumns.join(', ')}.`} />
          <TextField label="Rows where" className={styles.mono} value={when} placeholder="Every row" onChange={(e) => setWhen(e.target.value)} hint="CEL over the result's columns, such as chosen == 1." />
        </div>
        {stage.error !== undefined ? <ErrorMessage error={stage.error} /> : null}
        <FormActions>
          <Button type="submit" variant="primary" pending={stage.pending} blocked={stage.blocked} disabled={branchId === '' || objectTypeId === undefined || objectColumn === ''}>Stage it in the branch</Button>
        </FormActions>
      </form>
    </Section>
  );
}

function PreviewPanel({ pipelineId, doc, edited }: { pipelineId: string; doc: Doc; edited: boolean }) {
  const preview = useMutation('previewPipeline', { refresh: false });
  const [branchId, setBranchId] = useState('');
  const shown = preview.data;
  return (
    <div className={styles.stack} data-grow-host="">
      <BranchChooser value={branchId} onChange={setBranchId} />
      <div className={styles.row}>
        <Button variant="primary" icon="play" pending={preview.pending} blocked={preview.blocked}
          onClick={() => void preview.run({ params: { pipelineId }, body: { document: doc, ...(branchId === '' ? {} : { branchId }) } })}>
          {shown === undefined ? 'Preview it' : 'Preview it again'}
        </Button>
        <span className={styles.muted}>Over what you may read now{branchId === '' ? '' : ', as the branch would leave it'}{edited ? ', with your unsaved changes' : ''}; nothing is written.</span>
      </div>
      {preview.error !== undefined ? <ErrorMessage error={preview.error} /> : null}
      {shown !== undefined ? (
        <>
          {shown.inputs.filter((i) => i.refused !== null).map((i) => <Banner key={i.id} tone="info" title={`${i.id} was not read for you`}>{i.refused}</Banner>)}
          <p className={styles.muted}>{shown.inputs.map((i) => `${i.id}: ${formatNumber(i.rows)} rows${i.truncated ? ' (cut at its limit)' : ''}${i.withheld > 0 ? `, ${plural(i.withheld, 'column')} withheld` : ''}`).join('; ')}</p>
          {shown.codeRuns.map((r) => (
            <p key={`ran-${r.step}`} className={styles.muted} data-code-run={r.step}>{ranWords(r)}</p>
          ))}
          {shown.codeRuns.filter((r) => r.attempts.length > 0).map((r) => (
            <Banner key={`reached-${r.step}`} tone="warn" title={`Step ${r.step}'s code tried to reach outside itself`}>
              {`It tried to ${r.attempts.map((a) => a.detail).join('; ')}. Nothing of Silo's or yours is there to reach: its sandbox holds none of it, and each attempt is recorded.`}
            </Banner>
          ))}
          {/* ENG-662: a join of the saved version whose link held when it was saved and no longer does. */}
          {shown.cautions.map((c) => (
            <Banner key={`${c.step}/${c.holder.object}.${c.holder.field}`} tone="warn" title={`Step ${c.step} joins on a link that no longer holds`}>
              {`It joins ${c.holder.object}.${c.holder.field} to ${c.target.object}.${c.target.field}, and ${c.why}. The rows below are joined as the step says: check the join, or change it.`}
            </Banner>
          ))}
          {shown.sampled.map((x) => (
            <Banner key={x.step} tone="info" title={`Step ${x.step}: Silo's AI has read ${formatNumber(x.read)} of ${plural(x.of, 'row')}`}>
              The other rows&apos; values are empty in this preview, and so is anything worked out from them after it. A run reads every row.
            </Banner>
          ))}
          {shown.failedStep !== null ? <Banner tone="danger" title={`Step ${shown.failedStep.step} fails`}>{shown.failedStep.message}</Banner> : shown.whatIf !== null ? (
            <div className={styles.stackTight}>
              <Banner tone="info" title="In the branch">
                {`It changes ${plural(shown.whatIf.changedRows, 'input row')} and removes ${formatNumber(shown.whatIf.removedRows)}`}
                {shown.whatIf.created > 0 ? `; ${plural(shown.whatIf.created, 'record')} it creates are not in any input yet` : ''}
                {`. The result gains ${plural(shown.whatIf.added, 'row')} and loses ${formatNumber(shown.whatIf.dropped)}. An input's set is as read now: a changed value does not move an object into or out of it.`}
              </Banner>
              <div className={styles.compare}>
                <div className={styles.stackTight}>
                  <h4>Now</h4>
                  <p className={styles.muted}>{plural(shown.whatIf.baseline.total, 'row')}.</p>
                  <ResultTable columns={shown.whatIf.baseline.columns} rows={shown.whatIf.baseline.rows} />
                </div>
                <div className={styles.stackTight}>
                  <h4>In the branch</h4>
                  <p className={styles.muted}>{plural(shown.total, 'row')}.</p>
                  <ResultTable columns={shown.columns} rows={shown.rows} />
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.stackTight}>
              <p className={styles.muted}>{plural(shown.total, 'row')}; the first {formatNumber(shown.rows.length)} shown.</p>
              <ResultTable columns={shown.columns} rows={shown.rows} />
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

const duration = (ms: number): string => (ms < 1_000 ? `${formatNumber(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`);

/** ENG-624: where a code step ran and how long it took, in a sentence. */
function ranWords(r: CodeRunView): string {
  const where = r.backend === 'container' ? `in Silo's container tier (${r.runtime})`
    : COMPILED.has(r.language) ? `compiled to WebAssembly (${r.runtime})` : `in Silo's sandbox (${r.runtime})`;
  const compiled = r.compileMs !== null ? `, compiled in ${duration(r.compileMs)},` : '';
  return `Step ${r.step}: ${LANGUAGE_NAMES[r.language]}, run ${where}${compiled} ${duration(r.ms)} in all.`;
}
const COMPILED = new Set<string>(COMPILED_LANGUAGES);

/** Its schedule (D241): set, changed, resumed after a pause, or removed; when it runs next. */
function ScheduleEditor({ pipeline, edited }: { pipeline: Pipeline; edited: boolean }) {
  const say = useToast();
  const s = pipeline.schedule;
  const set = useMutation('setPipelineSchedule', { invalidates: ['getPipeline', 'listPipelines'] });
  const resume = useMutation('resumePipelineSchedule', { invalidates: ['getPipeline', 'listPipelines'] });
  const remove = useMutation('removePipelineSchedule', { invalidates: ['getPipeline', 'listPipelines'] });
  const [expression, setExpression] = useState(s?.schedule ?? '0 6 * * *');
  const [pauseAfter, setPauseAfter] = useState(String(s?.pauseAfterFailures ?? 3));
  const [removing, setRemoving] = useState(false);
  const blocked = pipeline.archivedAt !== null ? 'Archived' : edited ? 'Save the pipeline first' : pipeline.document.output === undefined ? 'Choose where it writes first' : set.blocked;
  const error = set.error ?? resume.error ?? remove.error;
  return (
    <div className={styles.stack} data-grow-host="">
      <p className={styles.muted}>It runs unattended as its own principal: it reads and writes only what you could at each run, and you are told when a run fails.</p>
      {s !== null ? (
        <Panel>
          <Properties items={[
            ['Runs', <span key="r">{PRESETS.find((x) => x.value === s.schedule)?.label ?? <span className={styles.mono}>{s.schedule}</span>} ({s.timeZone})</span>],
            ['State', s.status === 'active' ? <Badge key="s" tone="ok">Active</Badge> : <Badge key="s" tone="warn">{scheduleText(s)}</Badge>],
            ['Next run', s.nextRunAt === null ? '—' : <Time key="n" value={s.nextRunAt} exact />],
            ['Last run', s.lastRunAt === null ? '—' : <Time key="l" value={s.lastRunAt} exact />],
            ['Pauses after', plural(s.pauseAfterFailures, 'failed run') + ' in a row'],
          ]} />
        </Panel>
      ) : null}
      {s?.status === 'paused' && s.pausedReason === 'failures' ? (
        <Banner tone="warn" title="Paused after failures" action={<Button pending={resume.pending} blocked={resume.blocked} onClick={() => void resume.run({ params: { pipelineId: pipeline.id } }).then((r) => r.ok && say('Resumed'))}>Resume</Button>}>
          See Runs for why they failed; resume once it is fixed.
        </Banner>
      ) : null}
      <form className={styles.form} aria-label="Schedule" onSubmit={(e) => {
        e.preventDefault();
        void set.run({ params: { pipelineId: pipeline.id }, body: { schedule: expression.trim(), pauseAfterFailures: Math.max(1, Math.min(20, Number(pauseAfter) || 3)) } })
          .then((r) => r.ok && say(s === null ? 'Scheduled' : 'Schedule changed'));
      }}>
        <div className={styles.fields}>
          <ScheduleField label="When" value={expression} presets={PRESETS} onChange={setExpression} minimum="No more often than every fifteen minutes." />
          <TextField label="Pause after failures in a row" type="number" min={1} max={20} value={pauseAfter} onChange={(e) => setPauseAfter(e.target.value)} />
        </div>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions>
          {s !== null ? <Button variant="ghost" blocked={remove.blocked} onClick={() => setRemoving(true)}>Remove the schedule</Button> : null}
          <Button type="submit" variant="primary" pending={set.pending} blocked={blocked}>{s === null ? 'Schedule it' : 'Change the schedule'}</Button>
        </FormActions>
      </form>
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title="Remove the schedule?" confirmLabel="Remove" tone="danger"
        onConfirm={() => remove.run({ params: { pipelineId: pipeline.id } }).then((r) => {
          if (r.ok) say('Schedule removed');
          return r;
        })}><p>It runs only when someone runs it. Its principal is retired.</p></ConfirmDialog>
    </div>
  );
}

function Runs({ pipelineId, siloId }: { pipelineId: string; siloId: string | undefined }) {
  const [params] = useParams();
  const runs = useQuery('listPipelineRuns', { params: { pipelineId } });
  useRefreshWhile((runs.data?.runs ?? []).some((r) => r.status === 'running'), runs.refetch);
  const named = params.get('run');
  return (
    <QueryView query={runs} what="Runs" isEmpty={(d) => d.runs.length === 0} empty={<EmptyNote>Not run yet.</EmptyNote>}>
      {(d) => (
        <div className={styles.stack} data-grow-host="">
          {d.runs.filter((r) => r.id === named && r.status === 'failed').map((r) => <Banner key={r.id} tone="danger" title="This run failed">{r.failure}</Banner>)}
          <DataTable label="Runs" rows={d.runs} rowKey={(r) => r.id} columns={[
            { id: 'when', header: 'Started', primary: true, cell: (r: Run) => <Time value={r.startedAt} exact /> },
            { id: 'by', header: 'By', width: 'sm', cell: (r: Run) => (r.trigger === 'schedule' ? 'Its schedule' : 'A person') },
            { id: 'version', header: 'Version', width: 'sm', cell: (r: Run) => (r.pipelineVersion === null ? '—' : `Version ${r.pipelineVersion}`) },
            { id: 'state', header: 'Outcome', cell: (r: Run) => (r.status === 'completed' ? <Badge tone={r.cautions.length > 0 ? 'warn' : 'ok'}>Wrote {plural(r.rows ?? 0, 'row')}</Badge> : r.status === 'running' ? <Badge tone="info">Running</Badge> : <Badge tone="danger">Failed</Badge>) },
            // ENG-662: a run whose join stood on a link that no longer held says so beside what it wrote.
            { id: 'why', header: 'Why it failed, or what to check', cell: (r: Run) => r.failure ?? r.cautions.map((c) => `Step ${c.step} joins ${c.holder.object}.${c.holder.field} to ${c.target.object}.${c.target.field}, and ${c.why}`).join('. ') },
            { id: 'file', header: <span className="visually-hidden">File</span>, align: 'end', cell: (r: Run) => (r.siloFileId === null ? null : <LinkButton size="sm" variant="link" href={hrefWith('/siloes/import/', { silo: siloId, file: r.siloFileId })}>What it wrote</LinkButton>) },
          ]} />
        </div>
      )}
    </QueryView>
  );
}
