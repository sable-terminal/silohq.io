'use client';

// Detectors (spec 38): what recognition looks for in a type's objects (outliers, gaps, duplicates,
// drift, stale records and the rest), each configured per type with the properties and time field
// it reads, switched on or off, and run on demand. Findings go to Explorer's Findings, never as a
// judgement: each states what was observed. Name screening (D307) is configured with the list it
// screens against and each side's names, date of birth, countries and identifiers; clause comparison
// (D314) with its clause library.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, Status } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, Switch, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import type { ObjectType } from './words.view.ts';
import { ClauseDialog } from './clauses.view.tsx';
import styles from './ontology.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type Detector = Output<'listRecognitionDetectors'>['detectors'][number];
type Configuration = Output<'listRecognitionConfigurations'>['configurations'][number];
type RunResult = Output<'runRecognitionDetectors'>['runs'][number];

const RUN_STATE: Record<RunResult['state'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info' }> = {
  ran: { label: 'Ran', tone: 'ok' }, accumulating_baseline: { label: 'Building its baseline', tone: 'info' }, bounded: { label: 'Too large to read', tone: 'warn' },
  history_unavailable: { label: 'No history kept', tone: 'warn' }, not_configured: { label: 'Not configured', tone: 'neutral' }, source_unreachable: { label: 'A system did not answer', tone: 'danger' },
};

type Screening = NonNullable<Configuration['screening']>;
type Side = Screening['subject'];
type VocabularyType = NonNullable<ReturnType<typeof useVocabulary>['data']>['objectTypes'][number];

const KINDS: { value: Side['kind']; label: string }[] = [
  { value: 'unknown', label: 'People or organisations' }, { value: 'person', label: 'People' }, { value: 'organisation', label: 'Organisations' },
];

/** One side of a screening: which of a type's properties are its names, date of birth, countries and identifiers. */
function SideFields({ legend, type, side, onChange }: { legend: string; type: VocabularyType; side: Side; onChange: (next: Side) => void }) {
  const text = type.properties.filter((p) => p.dataType === 'string' || p.dataType === 'array');
  const dates = type.properties.filter((p) => p.dataType === 'date' || p.dataType === 'timestamp' || p.dataType === 'string');
  const toggle = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const options = (props: readonly VocabularyType['properties'][number][]) => props.map((p) => ({ value: p.identityId, label: p.displayName }));
  return (
    <fieldset className={styles.choices}>
      <legend>{legend}</legend>
      <SelectField label="Whose names" value={side.kind} onChange={(e) => onChange({ ...side, kind: e.target.value as Side['kind'] })} options={KINDS} />
      <p className={styles.muted}>Names: each property a whole name, or several names (aliases) separated by semicolons.</p>
      <div className={styles.choices}>{text.map((p) => (
        <Checkbox key={p.identityId} label={p.displayName} checked={side.names.includes(p.identityId)} onChange={() => onChange({ ...side, names: toggle(side.names, p.identityId) })} />
      ))}</div>
      <SelectField label="Or a family name apart" value={side.family ?? ''} placeholder="None" options={options(text)}
        onChange={(e) => onChange({ ...side, family: e.target.value === '' ? undefined : e.target.value, ...(e.target.value === '' ? { given: undefined } : {}) } as Side)} />
      {side.family !== undefined ? (
        <SelectField label="And its given names" value={side.given ?? ''} placeholder="None" options={options(text)}
          onChange={(e) => onChange({ ...side, given: e.target.value === '' ? undefined : e.target.value } as Side)} />
      ) : null}
      <SelectField label="Date of birth (or of incorporation)" value={side.dateOfBirth ?? ''} placeholder="None" options={options(dates)}
        onChange={(e) => onChange({ ...side, dateOfBirth: e.target.value === '' ? undefined : e.target.value } as Side)} />
      <p className={styles.muted}>Countries or nationalities, and identifiers such as passport or registration numbers:</p>
      <div className={styles.choices}>{text.map((p) => (
        <span key={p.identityId} className={styles.stackTight}>
          <Checkbox label={`${p.displayName}: a country`} checked={side.countries.includes(p.identityId)} onChange={() => onChange({ ...side, countries: toggle(side.countries, p.identityId) })} />
          <Checkbox label={`${p.displayName}: an identifier`} checked={side.identifiers.includes(p.identityId)} onChange={() => onChange({ ...side, identifiers: toggle(side.identifiers, p.identityId) })} />
        </span>
      ))}</div>
    </fieldset>
  );
}

const EMPTY_SIDE: Side = { kind: 'unknown', names: [], countries: [], identifiers: [] };

/**
 * Name screening (D307): this type's objects screened against a list type (a sanctions list) by
 * names, date of birth, countries and identifiers; a match at the floor's probability or more is
 * raised as a finding, with why.
 */
function ScreeningDialog({ type, detector, configuration, onClose }: { type: ObjectType; detector: Detector; configuration: Configuration | undefined; onClose: () => void }) {
  const say = useToast();
  const vocabulary = useVocabulary();
  const configure = useMutation('configureRecognitionDetector', { invalidates: ['listRecognitionConfigurations'] });
  const saved = configuration?.screening ?? undefined;
  const [listId, setListId] = useState(saved?.listObjectTypeId ?? '');
  const [subject, setSubject] = useState<Side>(saved?.subject ?? EMPTY_SIDE);
  const [list, setList] = useState<Side>(saved?.list ?? EMPTY_SIDE);
  const [floor, setFloor] = useState(String(Math.round((saved?.floor ?? 0.5) * 100)));
  const types = vocabulary.data?.objectTypes ?? [];
  const self = types.find((t) => t.id === type.id);
  const listType = types.find((t) => t.id === listId);
  const named = (s: Side) => s.names.length > 0 || s.family !== undefined;
  return (
    <Dialog open onClose={onClose} title={`${detector.name} on ${type.pluralName}`} size="lg" busy={configure.pending} description={detector.description}>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        const r = await configure.run({ params: { objectTypeId: type.id, detector: detector.key }, body: {
          screening: { listObjectTypeId: listId, subject, list, floor: Math.min(0.99, Math.max(0.01, Number(floor) / 100)) },
          enabled: true, ...(configuration !== undefined ? { version: configuration.version } : {}),
        } });
        if (r.ok) {
          say(`${detector.name} configured and on`);
          onClose();
        }
      }}>
        <SelectField label="Screen against" required value={listId} placeholder="Choose the list's type" onChange={(e) => { setListId(e.target.value); setList(EMPTY_SIDE); }}
          options={types.filter((t) => t.id !== type.id).map((t) => ({ value: t.id, label: t.pluralName }))} hint="The type a sanctions or watch list is held as." />
        {self !== undefined ? <SideFields legend={`${type.pluralName}: what to screen`} type={self} side={subject} onChange={setSubject} /> : null}
        {listType !== undefined ? <SideFields legend={`${listType.pluralName}: what it holds`} type={listType} side={list} onChange={setList} /> : null}
        <TextField label="Raise a match at this probability or more (%)" type="number" min={1} max={99} value={floor} onChange={(e) => setFloor(e.target.value)}
          hint="Lower catches more and asks more review. Decisions on matches (confirmed or dismissed) teach it; a dismissed match is not raised again while nothing about it changes." />
        {configure.error !== undefined ? <ErrorMessage error={configure.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={configure.pending} blocked={configure.blocked}
          disabled={listId === '' || !named(subject) || !named(list)}>Save and switch on</Button></FormActions>
      </form>
    </Dialog>
  );
}

/** D414: the scan's detectors, which Silo sets up itself from what it understands of a type (no person names their roles). */
const SCAN_DETECTORS: readonly Detector['key'][] = ['late_against_plan', 'price_creep', 'failure_rate', 'overdue_open', 'single_source', 'problem_reach'];

/**
 * A scan detector's Configure (7 Dec 2026: it offered property boxes the server then refused, "a scan detector names the
 * roles it reads"): says Silo sets it up from what it understands, and offers the scan, which does.
 */
function ScanDetectorDialog({ type, detector, configuration, onClose }: { type: ObjectType; detector: Detector; configuration: Configuration | undefined; onClose: () => void }) {
  const say = useToast();
  const scan = useMutation('startRecognitionScan', { invalidates: ['listMyBackgroundJobs', 'listRecognitionConfigurations'] });
  return (
    <Dialog open onClose={onClose} title={`${detector.name} on ${type.pluralName}`} size="md" busy={scan.pending} description={detector.description}>
      <p>
        {configuration !== undefined
          ? `Silo set this up from what it understands of ${type.pluralName}, and it is ${configuration.enabled ? 'on' : 'off'}.`
          : `Silo sets this up itself, from what it understands of ${type.pluralName}: which fields are a supplier or an item, a date due or done, a status still open. It is not set up here yet: Silo has not found those fields on ${type.pluralName}, or has not looked.`}
      </p>
      <p className={styles.muted}>Looking for problems sets up every detector like this one across your systems, then runs them. It takes a few minutes; what it finds is on Home and in Findings.</p>
      {scan.error !== undefined ? <ErrorMessage error={scan.error} /> : null}
      <FormActions>
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" pending={scan.pending} blocked={scan.blocked} onClick={async () => {
          const r = await scan.run({});
          if (r.ok) {
            say('Silo is looking across your systems: what it finds is on Home and in Findings, and it tells you when it is done');
            onClose();
          }
        }}>Look for problems</Button>
      </FormActions>
    </Dialog>
  );
}

function ConfigureDialog({ type, detector, configuration, open, onClose }: { type: ObjectType; detector: Detector; configuration: Configuration | undefined; open: boolean; onClose: () => void }) {
  const say = useToast();
  const configure = useMutation('configureRecognitionDetector', { invalidates: ['listRecognitionConfigurations'] });
  const [properties, setProperties] = useState<Set<string>>(new Set(configuration?.properties ?? []));
  const [timeField, setTimeField] = useState(configuration?.timeField ?? '');
  const temporal = type.properties.filter((p) => p.dataType === 'date' || p.dataType === 'timestamp');
  return (
    <Dialog open={open} onClose={onClose} title={`${detector.name} on ${type.pluralName}`} size="md" busy={configure.pending} description={detector.description}>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        const r = await configure.run({ params: { objectTypeId: type.id, detector: detector.key }, body: {
          properties: [...properties], timeField: timeField === '' ? null : timeField, enabled: true, ...(configuration !== undefined ? { version: configuration.version } : {}),
        } });
        if (r.ok) {
          say(`${detector.name} configured and on`);
          onClose();
        }
      }}>
        {detector.requiresProperty ? (
          <fieldset className={styles.choices}>
            <legend>Properties it reads</legend>
            {type.properties.filter((p) => p.status !== 'retired').map((p) => (
              <Checkbox key={p.identityId} label={p.displayName} checked={properties.has(p.identityId)} onChange={() => {
                const next = new Set(properties);
                if (next.has(p.identityId)) next.delete(p.identityId);
                else next.add(p.identityId);
                setProperties(next);
              }} />
            ))}
          </fieldset>
        ) : null}
        {detector.requiresTimeField || temporal.length > 0 ? (
          <SelectField label="Time field" required={detector.requiresTimeField} value={timeField} onChange={(e) => setTimeField(e.target.value)} placeholder="None"
            options={temporal.map((p) => ({ value: p.identityId, label: p.displayName }))} />
        ) : null}
        {detector.minimumBaseline !== null ? <p className={styles.muted}>It needs {detector.minimumBaseline.amount} {detector.minimumBaseline.unit} of history before it reports.</p> : null}
        {configure.error !== undefined ? <ErrorMessage error={configure.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={configure.pending} blocked={configure.blocked}
          disabled={(detector.requiresProperty && properties.size === 0) || (detector.requiresTimeField && timeField === '')}>Save and switch on</Button></FormActions>
      </form>
    </Dialog>
  );
}

function TypeDetectors({ type }: { type: ObjectType }) {
  const say = useToast();
  const detectors = useQuery('listRecognitionDetectors', {}, { staleMs: 10 * 60_000 });
  const configurations = useQuery('listRecognitionConfigurations', { params: { objectTypeId: type.id } });
  const configure = useMutation('configureRecognitionDetector', { invalidates: ['listRecognitionConfigurations'] });
  const run = useMutation('runRecognitionDetectors');
  const [editing, setEditing] = useState<Detector | undefined>(undefined);
  const configOf = (key: string) => configurations.data?.configurations.find((c) => c.detector === key);
  const prop = (id: string) => type.properties.find((p) => p.identityId === id)?.displayName ?? 'a property';
  const vocabulary = useVocabulary();
  const listName = (id: string) => vocabulary.data?.objectTypes.find((t) => t.id === id)?.pluralName ?? 'a list';
  // D314: the library's name, read only where clause comparison names one (libraries are recognition.configure's).
  const libraries = useQuery('listClauseLibraries', configOf('clause_comparison')?.clauses != null ? { query: { archived: 'false' } } : null);
  const libraryName = (id: string) => libraries.data?.libraries.find((l) => l.id === id)?.name ?? 'a clause library';
  return (
    <div className={styles.stack} data-grow-host="">
      <Panel>
        <div className={styles.next}>
          <p className={styles.muted}>Recognition runs on its schedule; run it now to see what it finds today. Findings appear in <Link href={hrefWith('/explorer/findings/', { type: type.id })}>Findings</Link>.</p>
          <Button variant="primary" icon="play" pending={run.pending} blocked={run.blocked} onClick={async () => {
            const r = await run.run({ body: { objectTypeId: type.id } }, { timeoutMs: 180_000 });
            if (r.ok) say(`${plural(r.data.runs.reduce((n, x) => n + x.findingsCount, 0), 'finding')} from ${plural(r.data.runs.length, 'detector')}`);
          }}>Run the detectors</Button>
        </div>
        {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
      </Panel>
      {run.data !== undefined ? (
        <Section title="This run">
          <DataTable label="Detector runs" rows={run.data.runs} rowKey={(r) => r.runId} dense columns={[
            { id: 'd', header: 'Detector', primary: true, cell: (r) => detectors.data?.detectors.find((d) => d.key === r.detector)?.name ?? r.detector },
            { id: 'state', header: 'State', width: 'md', cell: (r) => <Status tone={RUN_STATE[r.state].tone}>{RUN_STATE[r.state].label}</Status> },
            { id: 'pop', header: 'Objects', width: 'sm', align: 'end', cell: (r) => (r.populationCount === null ? '—' : formatNumber(r.populationCount)) },
            { id: 'found', header: 'Findings', width: 'sm', align: 'end', cell: (r) => formatNumber(r.findingsCount) },
            { id: 'base', header: 'Baseline', width: 'md', cell: (r) => (r.baseline === null ? '—' : `${r.baseline.have} of ${r.baseline.need} ${r.baseline.unit}`) },
          ]} />
        </Section>
      ) : null}
      <QueryView query={detectors} what="Detectors">
        {(d) => (
          <DataTable label="Detectors" rows={d.detectors} rowKey={(x) => x.key} columns={[
            { id: 'name', header: 'Detector', primary: true, cell: (x) => <span className={styles.stackTight}>{x.name}<span className={styles.muted}>{x.description}</span></span> },
            { id: 'reads', header: 'Reads', width: 'md', cell: (x) => {
              const c = configOf(x.key);
              if (c?.screening != null) return `Against ${listName(c.screening.listObjectTypeId)}, raised at ${Math.round(c.screening.floor * 100)}%`;
              if (c?.clauses != null) return `Linked documents, against ${libraryName(c.clauses.libraryId)}`;
              return c === undefined ? <span className={styles.muted}>Not configured</span> : [...c.properties.map(prop), ...(c.timeField !== null ? [`time: ${prop(c.timeField)}`] : [])].join(', ') || 'Every object';
            } },
            { id: 'mode', header: 'From', width: 'sm', cell: (x) => (x.executionMode === 'history' ? 'History' : 'Live') },
            { id: 'on', header: 'On', width: 'sm', cell: (x) => {
              const c = configOf(x.key);
              return c === undefined ? <Badge>Off</Badge> : (
                <Switch label={`${x.name} on`} checked={c.enabled} blocked={configure.blocked?.message} onChange={async (enabled) => {
                  const r = await configure.run({ params: { objectTypeId: type.id, detector: x.key }, body: { enabled, version: c.version } });
                  if (r.ok) say(enabled ? `${x.name} on` : `${x.name} off`);
                }} />
              );
            } },
            { id: 'act', header: <span className="visually-hidden">Configure</span>, width: 'sm', align: 'end', cell: (x) => <Button size="sm" variant="ghost" blocked={configure.blocked} onClick={() => setEditing(x)}>Configure</Button> },
          ]} />
        )}
      </QueryView>
      {editing !== undefined && editing.key === 'name_screening' ? <ScreeningDialog type={type} detector={editing} configuration={configOf(editing.key)} onClose={() => setEditing(undefined)} /> : null}
      {editing !== undefined && editing.key === 'clause_comparison' ? <ClauseDialog typeId={type.id} typePlural={type.pluralName} detector={editing} configuration={configOf(editing.key)} onClose={() => setEditing(undefined)} /> : null}
      {editing !== undefined && SCAN_DETECTORS.includes(editing.key) ? <ScanDetectorDialog type={type} detector={editing} configuration={configOf(editing.key)} onClose={() => setEditing(undefined)} /> : null}
      {editing !== undefined && editing.key !== 'name_screening' && editing.key !== 'clause_comparison' && !SCAN_DETECTORS.includes(editing.key) ? <ConfigureDialog type={type} detector={editing} configuration={configOf(editing.key)} open onClose={() => setEditing(undefined)} /> : null}
    </div>
  );
}

export function Detectors() {
  const [params, set] = useParams();
  const manifest = useQuery('readOntology', { query: {} });
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'Detectors' });
  const types = (manifest.data?.objectTypes ?? []).filter((t) => t.status !== 'retired');
  const type = types.find((t) => t.id === params.get('type')) ?? types[0];
  return (
    <Page title="Detectors" description="What recognition looks for in each type's objects. Each finding states what was observed, never a judgement." crumbs={[{ label: 'Organisation model' }]}>
      <QueryView query={manifest} what="The model" isEmpty={() => types.length === 0} empty={<Tutorial of="ontology.detectors" icon="eye" title="No object type yet">Derive or define types first.</Tutorial>}>
        {() => (type === undefined ? null : (
          <>
            <Toolbar><SelectField label="Object type" value={type.id} onChange={(e) => set({ type: e.target.value })} options={types.map((t) => ({ value: t.id, label: t.displayName }))} /></Toolbar>
            <TypeDetectors key={type.id} type={type} />
          </>
        ))}
      </QueryView>
    </Page>
  );
}
