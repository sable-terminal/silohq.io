'use client';

// /studio/blocks/: the capability registry (ENG-622). Every block Silo and the organisation can run, in one place: Silo's
// own (pipeline steps, conditions and calculations, reading objects, approved libraries, app widgets, Cron conditions and
// actions, scenarios), the organisation model's functions and Action types, and the organisation's own blocks (code, or a
// combination of blocks). Found by what they do and what they take and give; each one's contract shown plainly; tried on
// inputs typed here; its tests run; a new code block published, which happens only when its tests pass.

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { SearchInput } from '../../components/search.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { BLOCK_STARTERS, LANGUAGE_HINTS, LANGUAGE_NAMES } from '../../../../server/src/utils/codeLanguages.util.ts';
import styles from './studio.view.module.css';

type BlockView = Output<'searchBlocks'>['blocks'][number];
type Port = BlockView['contract']['inputs'][number];
type Family = BlockView['family'];
type Origin = BlockView['origin'];
type RunResult = Output<'runBlock'>;
type Language = keyof typeof BLOCK_STARTERS;

const blockHref = (ref: string) => hrefWith('/studio/blocks/', { block: ref });
const CRUMBS = [{ label: 'Apps and tools' }, { label: 'Blocks', href: '/studio/blocks/' }];

export const FAMILY_NAMES: Record<Family, string> = {
  data: 'Data', mathematical: 'Mathematics', logic: 'Logic', process: 'Process', state: 'State', integration: 'Systems and Actions', application: 'App pieces', assurance: 'Checks',
};
const ORIGIN_NAMES: Record<Origin, string> = {
  native: 'Silo', library: 'Approved library', composite: 'Your organisation (combined)', fde: 'The AI engineer', developer: 'Your organisation',
};
const WHERE: Record<BlockView['contract']['backend'], string> = {
  engine: 'Silo\'s engine', webassembly: 'The sandbox', container: 'The sandbox\'s library tier', service: 'A Silo service', browser: 'The person\'s browser',
};
const KINDS: { value: Port['type']['kind']; label: string }[] = [
  { value: 'table', label: 'A table' }, { value: 'value', label: 'A value' }, { value: 'objects', label: 'Objects' }, { value: 'json', label: 'Anything (JSON)' },
];
const portKind = (p: Port) => (p.type.kind === 'value' ? `A ${p.type.type}` : KINDS.find((k) => k.value === p.type.kind)!.label)
  + (p.type.kind === 'table' && p.type.columns !== undefined ? `: ${p.type.columns.map((c) => c.name).join(', ')}` : '');
const ALL = '';

/** /studio/blocks/: the registry, or one block open. */
export function Blocks() {
  const [params] = useParams();
  const open = params.get('block');
  return open === null ? <BlockDirectory /> : <BlockPage key={open} blockRef={open} />;
}

function BlockDirectory() {
  const [q, setQ] = useState('');
  const [family, setFamily] = useState<Family | ''>(ALL);
  const [origin, setOrigin] = useState<Origin | ''>(ALL);
  const [adding, setAdding] = useState(false);
  const found = useQuery('searchBlocks', { query: { ...(q.trim() === '' ? {} : { q }), ...(family === ALL ? {} : { family }), ...(origin === ALL ? {} : { origin }) } }, { keepPrevious: true });
  const publish = useMutation('publishBlock', { invalidates: ['searchBlocks'] });
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: 'Blocks' });
  return (
    <Page title="Blocks" crumbs={[{ label: 'Apps and tools' }]}
      description="Everything Silo and your organisation can run, in one place. Find a block by what it does, see what it takes and gives, try it on your own values, and use it in a pipeline."
      actions={<Button variant="primary" icon="plus" blocked={publish.blocked} onClick={() => setAdding(true)}>New block</Button>}>
      <Toolbar>
        <SearchInput label="Find a block" value={q} onChange={setQ} placeholder="What it does: total, join, forecast…" />
        <SelectField label="Kind" value={family} onChange={(e) => setFamily(e.target.value as Family | '')}
          options={[{ value: ALL, label: 'Every kind' }, ...Object.entries(FAMILY_NAMES).map(([value, label]) => ({ value, label }))]} />
        <SelectField label="Made by" value={origin} onChange={(e) => setOrigin(e.target.value as Origin | '')}
          options={[{ value: ALL, label: 'Anyone' }, ...Object.entries(ORIGIN_NAMES).map(([value, label]) => ({ value, label }))]} />
      </Toolbar>
      <QueryView query={found} what="The blocks">
        {(d) => (d.blocks.length === 0 ? <EmptyNote>No block does that yet. Try other words, or make one with New block.</EmptyNote> : (
          <DataTable label="Blocks" rows={d.blocks} rowKey={(b) => b.ref} rowHref={(b) => blockHref(b.ref)}
            columns={[
              { id: 'title', header: 'Block', primary: true, sortValue: (b) => b.title, cell: (b) => <>{b.title} <span className={styles.mono}>{b.ref}</span></> },
              { id: 'purpose', header: 'What it does', cell: (b) => b.purpose },
              { id: 'family', header: 'Kind', width: 'sm', sortValue: (b) => FAMILY_NAMES[b.family], cell: (b) => FAMILY_NAMES[b.family] },
              { id: 'origin', header: 'Made by', width: 'sm', sortValue: (b) => ORIGIN_NAMES[b.origin], cell: (b) => ORIGIN_NAMES[b.origin] },
              { id: 'runs', header: 'Runs here', width: 'sm', cell: (b) => (b.runnable ? <Badge tone="ok">Yes</Badge> : <Badge title={`It runs in ${b.runsOnlyIn ?? 'its own place'}`}>Elsewhere</Badge>) },
              { id: 'tests', header: 'Tests', width: 'sm', cell: (b) => (b.tests === 0 ? '—' : b.lastTest === null ? `${b.tests}, not run` : <Badge tone={b.lastTest.passed === b.lastTest.total ? 'ok' : 'danger'}>{`${b.lastTest.passed} of ${b.lastTest.total} pass`}</Badge>) },
            ]} />
        ))}
      </QueryView>
      {adding ? <BlockDialog onClose={() => setAdding(false)} /> : null}
    </Page>
  );
}

// ----------------------------------------------------------------------------- one block

function BlockPage({ blockRef }: { blockRef: string }) {
  const router = useRouter();
  const read = useQuery('getBlock', { params: { ref: blockRef } });
  const version = useMutation('publishBlockVersion', { invalidates: ['getBlock', 'searchBlocks'] });
  const archive = useMutation('archiveBlock', { invalidates: ['getBlock', 'searchBlocks'] });
  const [dialog, setDialog] = useState<'version' | 'archive' | undefined>();
  const b = read.data;
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: b?.title ?? 'a block' });
  if (b === undefined) return <Page title="Block" crumbs={CRUMBS}><QueryView query={read} what="The block">{() => null}</QueryView></Page>;
  const own = b.id !== null;
  return (
    <Page title={b.title} documentTitle={b.title} crumbs={CRUMBS} description={b.purpose}
      actions={<>
        {b.runnable ? <LinkButton href="/studio/pipelines/?new=1">Use it in a pipeline</LinkButton> : null}
        {own ? <Button blocked={version.blocked} onClick={() => setDialog('version')}>New version</Button> : null}
        {own ? <Button variant="danger" blocked={archive.blocked} onClick={() => setDialog('archive')}>Archive</Button> : null}
      </>}>
      {dialog === 'version' ? <BlockDialog existing={b} onClose={() => setDialog(undefined)} /> : null}
      <ConfirmDialog open={dialog === 'archive'} onClose={() => setDialog(undefined)} title={`Archive ${b.title}?`} confirmLabel="Archive" tone="danger"
        done={`${b.title} archived`} onConfirm={async () => {
          const r = await archive.run({ params: { ref: b.ref } });
          if (r.ok) router.push('/studio/blocks/' as never);
          return r;
        }}><p>It is no longer found or run. Pipelines and combinations that use it say it is missing when they next run.</p></ConfirmDialog>
      <Section title="About it">
        <Properties items={[
          ['Name', <span key="n" className={styles.mono}>{b.ref}</span>],
          ['Made by', ORIGIN_NAMES[b.origin]],
          ['Kind', FAMILY_NAMES[b.family]],
          ['Version', String(b.version)],
          ['Runs in', b.runnable ? WHERE[b.contract.backend] : `Only ${b.runsOnlyIn ?? 'its own place'}`],
          b.contract.language !== null && ['Written in', LANGUAGE_NAMES[b.contract.language]],
          ['Same inputs, same result', b.contract.deterministic ? 'Yes' : 'Not always'],
          // Held by the sandbox, and between a combination's steps; Silo's engine is bounded per expression instead.
          (b.contract.backend === 'webassembly' || b.contract.backend === 'container' || b.body?.kind === 'composite') && ['Time allowed', `${Math.round(b.contract.limits.timeMs / 1000)} s`],
          b.contract.capabilities.reads.length > 0 && ['It reads', b.contract.capabilities.reads.map((r) => ({ objects: 'objects you may see', systems: 'connected systems', silo_records: 'Silo\'s records', text: 'text, with Silo\'s AI' })[r]).join(', ')],
          b.contract.capabilities.proposes.length > 0 && ['It proposes', 'Actions, which wait for approval'],
        ]} />
        {b.contract.guarantees.length > 0 ? <ul className={styles.muted}>{b.contract.guarantees.map((g) => <li key={g}>{g}</li>)}</ul> : null}
      </Section>
      <Section title="What it takes and gives">
        <DataTable label="Its inputs and outputs" dense rows={[...b.contract.inputs.map((p) => ({ p, way: 'Takes' })), ...b.contract.outputs.map((p) => ({ p, way: 'Gives' }))]}
          rowKey={(r) => `${r.way}.${r.p.name}`}
          columns={[
            { id: 'way', header: '', width: 'xs', cell: (r) => r.way },
            { id: 'name', header: 'Name', primary: true, cell: (r) => <span className={styles.mono}>{r.p.name}</span> },
            { id: 'kind', header: 'What', cell: (r) => portKind(r.p) },
            { id: 'about', header: 'About it', cell: (r) => r.p.description ?? '' },
          ]} />
        {b.contract.params !== null ? <><p className={styles.muted}>Its settings, as JSON Schema:</p><pre className={styles.code}>{JSON.stringify(b.contract.params, null, 2)}</pre></> : null}
      </Section>
      {b.runnable ? <TryIt block={b} /> : null}
      {b.body?.kind === 'code' ? <Section title="Its code"><pre className={styles.code}>{b.body.source}</pre></Section> : null}
      {b.body?.kind === 'composite' ? (
        <Section title="The blocks it combines">
          <ol>{b.body.steps.map((s, i) => <li key={i}><a href={blockHref(s.block)} className={styles.mono}>{s.block}</a>{s.version !== undefined ? ` (version ${s.version})` : ''}</li>)}</ol>
        </Section>
      ) : null}
      <Tests block={b} />
      {b.versions.length > 0 ? (
        <Section title="Versions">
          <DataTable label="Versions" dense rows={b.versions} rowKey={(v) => String(v.version)}
            columns={[
              { id: 'v', header: 'Version', primary: true, width: 'sm', cell: (v) => String(v.version) },
              { id: 'at', header: 'Published', cell: (v) => <Time value={v.savedAt} /> },
              { id: 'tests', header: 'Tests', width: 'sm', cell: (v) => String(v.tests) },
            ]} />
        </Section>
      ) : null}
      {b.runs.length > 0 ? (
        <Section title="Recent runs">
          <DataTable label="Recent runs" dense rows={b.runs} rowKey={(r) => r.id}
            columns={[
              { id: 'at', header: 'When', primary: true, cell: (r) => <Time value={r.startedAt} /> },
              { id: 'what', header: 'What', width: 'sm', cell: (r) => (r.purpose === 'test' ? `Tests: ${r.passed} of ${r.total} passed` : 'A run') },
              { id: 'outcome', header: 'Outcome', width: 'sm', cell: (r) => <Badge tone={r.outcome === 'ok' ? 'ok' : 'danger'}>{r.outcome === 'ok' ? 'Done' : r.outcome === 'refused' ? 'Refused' : 'Failed'}</Badge> },
              { id: 'why', header: 'Why not', cell: (r) => r.failure ?? '' },
              { id: 'ms', header: 'Took', width: 'sm', align: 'end', cell: (r) => `${r.ms} ms` },
            ]} />
        </Section>
      ) : null}
    </Page>
  );
}

/** What a person types for an input to start from: a table as a list of rows. */
const startFor = (p: Port) => (p.type.kind === 'table' ? '[\n  { "column": "value" }\n]' : p.type.kind === 'objects' ? '[]' : p.type.kind === 'value' ? (p.type.type === 'number' || p.type.type === 'integer' ? '0' : p.type.type === 'boolean' ? 'true' : '""') : '{}');

function parsed(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try { return { ok: true, value: JSON.parse(text) as unknown }; } catch (e) { return { ok: false, error: `Not JSON yet: ${(e as Error).message}` }; }
}

/** Trying a block: each input and its settings typed as JSON, run as the person, the result shown under it. */
function TryIt({ block }: { block: BlockView }) {
  const say = useToast();
  const run = useMutation('runBlock', { invalidates: ['getBlock'] });
  const [texts, setTexts] = useState<Record<string, string>>(() => Object.fromEntries(block.contract.inputs.map((p) => [p.name, startFor(p)])));
  const [settings, setSettings] = useState(block.contract.params === null ? '' : '{}');
  const [result, setResult] = useState<RunResult | undefined>();
  const values = Object.fromEntries(block.contract.inputs.map((p) => [p.name, parsed(texts[p.name] ?? '')]));
  const params = settings.trim() === '' ? { ok: true as const, value: {} } : parsed(settings);
  const ready = Object.values(values).every((v) => v.ok) && params.ok;
  return (
    <Section title="Try it" description="Give it values and run it, as you: it reads only what you may see, and the run is recorded without the values.">
      <div className={styles.stackTight}>
        {block.contract.inputs.map((p) => {
          const v = values[p.name]!;
          return <TextArea key={p.name} label={`${p.name} (${portKind(p).toLowerCase()})`} className={styles.code} rows={p.type.kind === 'table' ? 6 : 2} spellCheck={false}
            value={texts[p.name] ?? ''} error={v.ok ? undefined : v.error} hint={p.type.kind === 'table' ? 'A list of rows, each { "column": value }.' : p.description}
            onChange={(e) => setTexts({ ...texts, [p.name]: e.target.value })} />;
        })}
        {block.contract.params !== null ? <TextArea label="Its settings" className={styles.code} rows={4} spellCheck={false} value={settings} error={params.ok ? undefined : params.error}
          hint="As JSON, as the schema above says." onChange={(e) => setSettings(e.target.value)} /> : null}
        <FormActions>
          <Button variant="primary" pending={run.pending} blocked={run.blocked} disabled={!ready} onClick={async () => {
            if (!ready) return;
            const r = await run.run({ params: { ref: block.ref }, body: { inputs: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, (v as { value: unknown }).value])), params: params.value as Record<string, unknown> } });
            if (!r.ok) return;
            setResult(r.data);
            say(r.data.outcome === 'ok' ? `Ran in ${r.data.trace.ms} ms` : r.data.outcome === 'refused' ? 'It did not run: see why below' : 'It ran and failed: see why below', { tone: r.data.outcome === 'ok' ? 'ok' : 'danger' });
          }}>Run it</Button>
        </FormActions>
        {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
        {result !== undefined ? <RunOutcome result={result} block={block} /> : null}
      </div>
    </Section>
  );
}

function RunOutcome({ result, block }: { result: RunResult; block: BlockView }) {
  if (result.outcome !== 'ok') return <ErrorMessage error={{ message: `${result.outcome === 'refused' ? 'It did not run' : 'It failed'}: ${result.failure ?? ''}` }} />;
  return (
    <div className={styles.stackTight}>
      <p className={styles.muted}>Ran in {WHERE[result.trace.backend as BlockView['contract']['backend']] ?? result.trace.backend}{result.trace.runtime !== null ? ` (${result.trace.runtime})` : ''}, in {result.trace.ms} ms{result.trace.attempts.length > 0 ? `; it tried to reach ${result.trace.attempts.length} thing${result.trace.attempts.length === 1 ? '' : 's'} outside itself, and was stopped` : ''}.</p>
      {block.contract.outputs.map((p) => {
        const value = result.outputs[p.name];
        const table = p.type.kind === 'table' ? value as { columns: string[]; rows: unknown[][] } | undefined : undefined;
        return (
          <div key={p.name}>
            <p><strong className={styles.mono}>{p.name}</strong></p>
            {table !== undefined ? (
              <DataTable label={p.name} dense rows={table.rows.slice(0, 100).map((row, i) => ({ row, i }))} rowKey={(r) => String(r.i)}
                columns={table.columns.map((c, n) => ({ id: `${n}`, header: c, cell: (r: { row: unknown[] }) => (r.row[n] === null || r.row[n] === undefined ? '' : typeof r.row[n] === 'object' ? JSON.stringify(r.row[n]) : String(r.row[n])) }))}
                caption={table.rows.length > 100 ? `The first 100 of ${table.rows.length} rows` : undefined} />
            ) : <pre className={styles.code}>{JSON.stringify(value, null, 2)}</pre>}
          </div>
        );
      })}
    </div>
  );
}

function Tests({ block }: { block: BlockView }) {
  const say = useToast();
  const test = useMutation('testBlock', { invalidates: ['getBlock', 'searchBlocks'] });
  const [cases, setCases] = useState<Output<'testBlock'>['cases'] | undefined>();
  if (block.tests === 0) return block.id === null ? null : <Section title="Tests"><EmptyNote>This version has no tests. Publish a version with tests, so a change that breaks it is refused.</EmptyNote></Section>;
  return (
    <Section title="Tests" description={block.lastTest === null ? `${block.tests} tests, not run yet.` : `Last run ${block.lastTest.passed} of ${block.lastTest.total} passed.`}
      actions={<Button pending={test.pending} blocked={test.blocked} onClick={async () => {
        const r = await test.run({ params: { ref: block.ref }, body: {} });
        if (!r.ok) return;
        setCases(r.data.cases);
        say(r.data.passed === r.data.total ? `All ${r.data.total} tests pass` : `${r.data.total - r.data.passed} of ${r.data.total} tests fail`, { tone: r.data.passed === r.data.total ? 'ok' : 'danger' });
      }}>Run its tests</Button>}>
      {test.error !== undefined ? <ErrorMessage error={test.error} /> : null}
      {cases !== undefined ? (
        <DataTable label="Test results" dense rows={cases} rowKey={(c) => c.name}
          columns={[
            { id: 'name', header: 'Test', primary: true, cell: (c) => c.name },
            { id: 'passed', header: 'Result', width: 'sm', cell: (c) => <Badge tone={c.passed ? 'ok' : 'danger'}>{c.passed ? 'Passes' : 'Fails'}</Badge> },
            { id: 'detail', header: 'Detail', cell: (c) => c.detail },
          ]} />
      ) : null}
    </Section>
  );
}

// ----------------------------------------------------------------------------- making a block, or a new version

interface DraftPort { name: string; kind: Port['type']['kind'] }
interface DraftStep { block: string; inputs: Record<string, string>; params: string }
type BlockDetail = Output<'getBlock'>;
type Body = NonNullable<BlockView['body']>;
const LANGUAGES = (['python', 'typescript', 'rust', 'c', 'cpp', 'go'] as const).map((value) => ({ value, label: LANGUAGE_NAMES[value] }));
const portOf = (p: DraftPort): Port => ({ name: p.name, type: p.kind === 'value' ? { kind: 'value', type: 'json' } : p.kind === 'table' ? { kind: 'table' } : p.kind === 'objects' ? { kind: 'objects' } : { kind: 'json' } });
const draftOf = (p: Port): DraftPort => ({ name: p.name, kind: p.type.kind });
const READS = ['objects', 'systems', 'silo_records', 'text'] as const;

function PortRows({ legend, ports, onChange }: { legend: string; ports: DraftPort[]; onChange: (p: DraftPort[]) => void }) {
  return (
    <fieldset className={styles.fieldset}>
      <legend>{legend}</legend>
      {ports.map((p, i) => (
        <div key={i} className={styles.fields}>
          <TextField label="Name" className={styles.mono} value={p.name} onChange={(e) => onChange(ports.map((x, n) => (n === i ? { ...x, name: e.target.value.trim() } : x)))} />
          <SelectField label="What" value={p.kind} options={KINDS} onChange={(e) => onChange(ports.map((x, n) => (n === i ? { ...x, kind: e.target.value as DraftPort['kind'] } : x)))} />
          <Button onClick={() => onChange(ports.filter((_, n) => n !== i))}>Remove</Button>
        </div>
      ))}
      <Button onClick={() => onChange([...ports, { name: `${legend === 'It gives' ? 'output' : 'input'}_${ports.length + 1}`, kind: 'table' }])}>Add one</Button>
    </fieldset>
  );
}

/** A combination's steps: each a block, each of its inputs from the combination's inputs or an earlier step's outputs, and its settings. */
function CompositeSteps({ inputs, steps, outputs, routes, blocks, onSteps, onRoutes }: {
  inputs: DraftPort[]; steps: DraftStep[]; outputs: DraftPort[]; routes: Record<string, string>; blocks: readonly BlockView[];
  onSteps: (s: DraftStep[]) => void; onRoutes: (r: Record<string, string>) => void;
}) {
  const contractOf = (ref: string) => blocks.find((b) => b.ref === ref)?.contract;
  const sourcesBefore = (n: number) => [
    ...inputs.map((p) => ({ value: `input.${p.name}`, label: `Its input ${p.name}` })),
    ...steps.slice(0, n).flatMap((s, j) => (contractOf(s.block)?.outputs ?? []).map((o) => ({ value: `step${j + 1}.${o.name}`, label: `Step ${j + 1}'s ${o.name}` }))),
  ];
  const set = (n: number, step: DraftStep) => onSteps(steps.map((x, i) => (i === n ? step : x)));
  return (
    <div className={styles.stackTight}>
      {steps.map((s, n) => {
        const c = contractOf(s.block);
        return (
          <fieldset key={n} className={styles.fieldset}>
            <legend>Step {n + 1}</legend>
            <SelectField label="Block" value={s.block} placeholder="Choose a block" options={blocks.map((b) => ({ value: b.ref, label: `${b.title} (${b.ref})` }))}
              onChange={(e) => set(n, { block: e.target.value, inputs: {}, params: blocks.find((b) => b.ref === e.target.value)?.contract.params === null ? '' : '{}' })} hint={blocks.find((b) => b.ref === s.block)?.purpose} />
            {(c?.inputs ?? []).map((p) => (
              <SelectField key={p.name} label={`Its ${p.name} from`} value={s.inputs[p.name] ?? ''} placeholder="Choose where from" options={sourcesBefore(n)}
                onChange={(e) => set(n, { ...s, inputs: { ...s.inputs, [p.name]: e.target.value } })} hint={portKind(p)} />
            ))}
            {c !== undefined && c.params !== null ? <TextArea label="Its settings" className={styles.code} rows={3} spellCheck={false} value={s.params}
              error={s.params.trim() === '' || parsed(s.params).ok ? undefined : 'Not JSON yet'} onChange={(e) => set(n, { ...s, params: e.target.value })} /> : null}
            <Button onClick={() => onSteps(steps.filter((_, i) => i !== n))}>Remove this step</Button>
          </fieldset>
        );
      })}
      <Button onClick={() => onSteps([...steps, { block: '', inputs: {}, params: '' }])}>Add a step</Button>
      {outputs.map((p) => (
        <SelectField key={p.name} label={`What it gives as ${p.name}`} value={routes[p.name] ?? ''} placeholder="Choose a step's output"
          options={sourcesBefore(steps.length).filter((x) => x.value.startsWith('step'))} onChange={(e) => onRoutes({ ...routes, [p.name]: e.target.value })} />
      ))}
    </div>
  );
}

/**
 * A block of the organisation's: code, or a combination of blocks; or a new version of one. What it does, what it takes and
 * gives, and the tests it must pass: it is published only when they pass, and a combination only when its blocks fit.
 */
function BlockDialog({ existing, onClose }: { existing?: BlockDetail; onClose: () => void }) {
  const router = useRouter();
  const say = useToast();
  const publish = useMutation('publishBlock', { invalidates: ['searchBlocks'] });
  const version = useMutation('publishBlockVersion', { invalidates: ['getBlock', 'searchBlocks'] });
  const check = useMutation('checkComposition');
  const runnable = useQuery('searchBlocks', { query: { runnable: 'true' } });
  const body = existing?.body ?? null;
  const [kind, setKind] = useState<Body['kind']>(body?.kind ?? 'code');
  const [name, setName] = useState(existing?.ref ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [purpose, setPurpose] = useState(existing?.purpose ?? '');
  const [family, setFamily] = useState<Family>(existing?.family ?? 'data');
  const [language, setLanguage] = useState<Language>(body?.kind === 'code' ? body.language : 'python');
  const [source, setSource] = useState(body?.kind === 'code' ? body.source : BLOCK_STARTERS.python);
  const [inputs, setInputs] = useState<DraftPort[]>(existing?.contract.inputs.map(draftOf) ?? [{ name: 'table', kind: 'table' }]);
  const [outputs, setOutputs] = useState<DraftPort[]>(existing?.contract.outputs.map(draftOf) ?? [{ name: 'table', kind: 'table' }]);
  const [steps, setSteps] = useState<DraftStep[]>(body?.kind === 'composite'
    ? body.steps.map((x) => ({ block: x.block, inputs: x.inputs, params: x.params === undefined ? '' : JSON.stringify(x.params, null, 2) })) : []);
  const [routes, setRoutes] = useState<Record<string, string>>(body?.kind === 'composite' ? body.outputs : {});
  const [tests, setTests] = useState(existing === undefined ? '[\n  { "name": "passes rows on", "inputs": { "table": [{ "a": 1 }] }, "expect": { "table": [{ "a": 1 }] } }\n]' : '[]');
  const [problems, setProblems] = useState<Output<'checkComposition'>['problems'] | undefined>();
  const blocks = (runnable.data?.blocks ?? []).filter((b) => b.ref !== existing?.ref);
  const testsParsed = parsed(tests);
  const testsOk = testsParsed.ok && Array.isArray(testsParsed.value);
  const stepsOk = steps.length > 0 && steps.every((x) => x.block !== '' && (x.params.trim() === '' || parsed(x.params).ok));
  const ready = /^[a-z][a-z0-9_]{1,62}$/.test(name) && title.trim() !== '' && purpose.trim() !== '' && testsOk && outputs.length > 0
    && (kind === 'code' ? source.trim() !== '' : stepsOk);
  const blockBody = (): Body => (kind === 'code' ? { kind: 'code', language, source } : {
    kind: 'composite', outputs: routes,
    steps: steps.map((x) => ({ block: x.block, inputs: x.inputs, ...(x.params.trim() === '' ? {} : { params: JSON.parse(x.params) as Record<string, unknown> }) })),
  });
  // A combination reaches what its steps reach, and is the same each time only if every step is: worked out, not asked.
  const used = steps.map((x) => blocks.find((b) => b.ref === x.block)?.contract).filter((c) => c !== undefined);
  const contract = {
    workload: 'function' as const, inputs: inputs.map(portOf), outputs: outputs.map(portOf), params: null,
    capabilities: kind === 'code' ? { reads: [], proposes: [], writes: [] } : {
      reads: READS.filter((r) => used.some((c) => c.capabilities.reads.includes(r))),
      proposes: used.some((c) => c.capabilities.proposes.length > 0) ? ['actions' as const] : [],
      writes: used.some((c) => c.capabilities.writes.length > 0) ? ['silo_records' as const] : [],
    },
    limits: { timeMs: kind === 'code' ? 10_000 : 60_000, memoryBytes: 256 * 1024 * 1024, outputBytes: 64 * 1024 * 1024 },
    deterministic: kind === 'code' || used.every((c) => c.deterministic), backend: kind === 'code' ? 'webassembly' as const : 'engine' as const,
    language: kind === 'code' ? language : null, guarantees: [], failures: [],
  };
  return (
    <Dialog open onClose={onClose} title={existing === undefined ? 'New block' : `A new version of ${existing.title}`} size="lg" busy={publish.pending || version.pending}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        const common = { title: title.trim(), purpose: purpose.trim(), family, contract, body: blockBody(), tests: (testsParsed as { value: unknown }).value as never };
        const r = existing === undefined
          ? await publish.run({ body: { name, ...common } })
          : await version.run({ params: { ref: existing.ref }, body: { ...common, expectedVersion: existing.version } });
        if (!r.ok) return;
        say(existing === undefined ? `Published ${r.data.title}` : `Version ${r.data.version} of ${r.data.title} published`);
        if (existing === undefined) router.push(blockHref(r.data.ref) as never);
        else onClose();
      }}>
        <p className={styles.muted}>
          {existing === undefined ? 'A block your organisation can find, run and use in pipelines. ' : 'Pipelines and combinations that name no version use the new one from now on. '}
          It is published only when its tests pass{kind === 'composite' ? ' and its blocks fit together' : ''}.
        </p>
        {existing === undefined ? (
          <SelectField label="It is" value={kind} onChange={(e) => setKind(e.target.value as Body['kind'])}
            options={[{ value: 'code', label: 'Code I write' }, { value: 'composite', label: 'A combination of blocks' }]} />
        ) : null}
        <div className={styles.fields}>
          <TextField label="Name" required className={styles.mono} value={name} disabled={existing !== undefined} hint="Lower case and underscores: margin_by_product" onChange={(e) => setName(e.target.value.trim())} />
          <TextField label="Title" required value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          <SelectField label="Kind" value={family} onChange={(e) => setFamily(e.target.value as Family)} options={Object.entries(FAMILY_NAMES).map(([value, label]) => ({ value, label }))} />
        </div>
        <TextField label="What it does" required value={purpose} maxLength={2000} hint="Said plainly: people and the AI engineer find it by this." onChange={(e) => setPurpose(e.target.value)} />
        <PortRows legend="It takes" ports={inputs} onChange={setInputs} />
        <PortRows legend="It gives" ports={outputs} onChange={setOutputs} />
        {kind === 'code' ? (
          <>
            <SelectField label="Language" value={language} options={LANGUAGES} onChange={(e) => {
              const next = e.target.value as Language;
              if (source === BLOCK_STARTERS[language]) setSource(BLOCK_STARTERS[next]);
              setLanguage(next);
            }} />
            <TextArea label="Code" className={styles.code} rows={10} spellCheck={false} value={source} hint={LANGUAGE_HINTS[language]} onChange={(e) => setSource(e.target.value)} />
          </>
        ) : (
          <>
            <CompositeSteps inputs={inputs} steps={steps} outputs={outputs} routes={routes} blocks={blocks} onSteps={(x) => { setSteps(x); setProblems(undefined); }} onRoutes={(x) => { setRoutes(x); setProblems(undefined); }} />
            <FormActions>
              <Button pending={check.pending} blocked={check.blocked} disabled={!stepsOk} onClick={async () => {
                const r = await check.run({ body: { inputs: inputs.map(portOf), body: blockBody() } });
                if (!r.ok) return;
                setProblems(r.data.problems);
                say(r.data.ok ? 'The blocks fit together' : `${r.data.problems.length} thing${r.data.problems.length === 1 ? '' : 's'} to fix`, { tone: r.data.ok ? 'ok' : 'danger' });
              }}>Check how they fit</Button>
            </FormActions>
            {check.error !== undefined ? <ErrorMessage error={check.error} /> : null}
            {problems !== undefined && problems.length > 0 ? (
              <ul className={styles.muted}>{problems.map((x, i) => <li key={i}>{x.step === null ? '' : `Step ${x.step}: `}{x.problem}</li>)}</ul>
            ) : null}
          </>
        )}
        <TextArea label="Tests" className={styles.code} rows={6} spellCheck={false} value={tests} error={testsOk ? undefined : 'A list of tests: [{ "name", "inputs", "expect" }]'}
          hint="Each test gives it inputs and says what it must give. A table is a list of rows." onChange={(e) => setTests(e.target.value)} />
        {publish.error !== undefined ? <ErrorMessage error={publish.error} /> : null}
        {version.error !== undefined ? <ErrorMessage error={version.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={publish.pending || version.pending} blocked={existing === undefined ? publish.blocked : version.blocked} disabled={!ready}>Test and publish</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
