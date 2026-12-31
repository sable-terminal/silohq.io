'use client';

// The object view (spec 34): one object as the reader may see it, read live from each system that
// holds it (34.2). Every system's own value is shown where they disagree, with the field authority
// that decided it and who declared it; nothing is resolved by the client. A property withheld from
// the reader is named, never shown; a marked one is not mentioned. Links say how many objects they
// reach, or why they were not followed. Its sections read separately (34.2), so one that cannot be
// read says why and the rest stand: Actions with their submission criteria and the changes a
// proposal would make, the timeline of observed changes (Capture), findings naming it under the
// person's own decisions on them, scenarios that stage an Action on it or reach it, and its media (D238). The
// Ask panel is scoped to the object (33.6), by reference.

import { AddAsCheck } from '../ontology/evals.view.tsx';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge, Marking } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Checkbox, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { RefusalNotice } from '../../components/refusal.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, ErrorState, Loading } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';

import { useMutation, useQuery, type Blocked } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { MediaSection } from '../files/objectMedia.view.tsx';
import { findingHref, objectHref, scenarioHref, typeHref } from '../../navigation/links.navigation.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { formatValue, type DataType } from '../../utils/value.util.ts';
import { statementOf } from './findings.view.tsx';
import { SeriesSection, seriesProperties } from './series.view.tsx';
import { UndoConfirm, UndoNotice } from '../governance/undo.view.tsx';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { linkValueWords } from './linkValues.view.ts';
import styles from './object.view.module.css';
import { useAction } from '../../hooks/action.hook.ts';
import { useCounted } from '../../hooks/learning.hook.ts';

type Read = Output<'readObjectView'>;
type View = Extract<Read, { outcome: 'object' }>['view'];
type Property = View['properties'][number];
type Action = NonNullable<View['actions']>[number];
export type ObjectViewAction = Action;
type Parameter = Action['parameters'][number];
type Proposal = Output<'proposeMutation'>;

export type ObjectAddress = { objectTypeId: string } & ({ objectId: string } | { connectionId: string; reference: string });

const describe = (value: unknown, dataType: string): string =>
  typeof value === 'object' && value !== null ? JSON.stringify(value) : formatValue(dataType as DataType, value);

/** The address from the page's query: a Silo id, or a system and its reference. */
export function addressOf(params: URLSearchParams): ObjectAddress | undefined {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const objectTypeId = params.get('type') ?? '';
  if (!UUID.test(objectTypeId)) return undefined;
  const id = params.get('id');
  if (id !== null && UUID.test(id)) return { objectTypeId, objectId: id };
  const connectionId = params.get('connection');
  const reference = params.get('ref');
  if (connectionId !== null && UUID.test(connectionId) && reference !== null && reference !== '') return { objectTypeId, connectionId, reference };
  return undefined;
}

// ----------------------------------------------------------------------------- properties and links

function PropertyRow({ property: p, object }: { property: Property; object: { objectTypeId: string; objectId: string } }) {
  const disputed = p.state === 'disputed';
  // Where a value comes from, as the reader knows it: the system's name and what in it, never a key and a connector version.
  const connectionName = useConnectionNames();
  const from = (r: Property['readings'][number]) => `${connectionName(r.connectionId)}, its ${humanise(r.sourceObject).toLowerCase()}`;
  // Their own model: a calculation or set of theirs, worked out for them alone.
  const { lookup } = useVocabulary();
  const yours = lookup?.types.get(object.objectTypeId)?.properties.find((x) => x.identityId === p.identityId)?.yours === true;
  // ENG-832: one value written differently in each system (spacing, a key's own normalisation) agrees; each writing is still
  // shown. ENG-831: a value a field authority decided over systems that differ shows what each holds.
  const differ = !disputed && p.value !== null && p.value !== undefined && new Set(p.readings.filter((r) => r.value !== null).map((r) => describe(r.value, p.dataType))).size > 1;
  const writings = differ && p.state === 'agreed';
  return (
    <tr className={disputed ? styles.disputed : undefined}>
      <th scope="row">{p.displayName}{yours ? <Badge tone="accent" title="Your own: worked out for you alone, from what you see">yours</Badge>
        : p.readByAi === true ? <Badge>read by Silo's AI</Badge> : p.computed ? <Badge>computed</Badge> : null}</th>
      <td>
        {disputed ? <strong className={styles.dispute}>Systems disagree</strong>
          : p.state === 'unchecked' ? <span className={styles.muted}>{p.readByAi === true ? 'Not read: Silo\'s AI could not read the text just now, or may not read this system\'s text' : 'Not checked: a system holding it did not answer'}</span>
          : p.state === 'empty' ? <span className={styles.muted}>{p.readByAi === true ? 'The text does not state it' : 'Empty'}</span>
          // D388: another object's key, shown as that object and opened from here.
          : p.reference !== undefined ? <Link href={objectHref({ objectTypeId: p.reference.objectTypeId, objectId: p.reference.objectId }) as never}>{p.reference.title}</Link>
          : describe(p.value, p.dataType)}
        {p.effect !== 'allow' ? <> <Badge tone="warn">{p.effect === 'mask' ? 'masked' : 'redacted'}</Badge></> : null}
        {writings ? <p className={styles.muted}>The same in each system, written differently:</p>
          : differ ? <p className={styles.muted}>What each system holds:</p> : null}
        {disputed || differ ? (
          <ul className={styles.readings}>
            {p.readings.map((r) => (
              <li key={`${r.connectionId}:${r.fieldPath}`}>{describe(r.value, p.dataType)} <span className={styles.muted}>in {from(r)}, read <Time value={r.readAt} /></span></li>
            ))}
          </ul>
        ) : null}
        {p.readings.filter((r) => r.extraction !== null).map((r) => (
          <p key={r.extraction!.extractionId} className={styles.muted}>
            Read from the document {r.extraction!.document} ({r.extraction!.location}){r.extraction!.confirmed ? ', confirmed by a person' : `, ${r.extraction!.method}`}
            {r.extraction!.modelScore !== null && !r.extraction!.confirmed ? `, model score ${formatNumber(r.extraction!.modelScore, 2)}` : ''}.
          </p>
        ))}
        {p.partial ? <p className={styles.warn}>A system holding this did not answer.</p> : null}
        {/* D391: a value read by Silo's AI kept as a check of the function that read it, corrected where it is wrong. */}
        {p.readByAi === true && p.state !== 'unchecked' ? <> <AddAsCheck objectTypeId={object.objectTypeId} objectId={object.objectId} propertyApiName={p.apiName} value={p.value} /></> : null}
      </td>
      <td className={styles.source}>
        {p.authority !== null ? <>Decided by a field authority: {p.authority.reason}</>
          : p.state === 'agreed' ? (writings ? 'Every system agrees, written differently' : 'Every system agrees')
          : p.readings[0] !== undefined ? <span title={`Connector version ${p.readings[0].connectorVersion}`}>{from(p.readings[0])}</span> : '—'}
      </td>
    </tr>
  );
}

// ----------------------------------------------------------------------------- Actions

function inputType(p: Parameter): string {
  switch (p.type) {
    case 'integer': case 'decimal': return 'number';
    case 'date': return 'date';
    case 'timestamp': return 'datetime-local';
    default: return 'text';
  }
}

function valueOf(p: Parameter, text: string, checked: boolean): unknown {
  if (p.type === 'boolean') return checked;
  if (text === '') return undefined;
  if (p.type === 'integer') return Number.parseInt(text, 10);
  if (p.type === 'decimal') return Number(text);
  if (p.type === 'timestamp') return new Date(text).toISOString();
  return text;
}

/**
 * What a proposal would change, as the mutation path previewed it: each field's value before and
 * after, and whether it can be undone (D347). Where part or all of it cannot be, it waits, previewed,
 * for the person to tick that they understand and propose it.
 */
export function ProposalOutcome({ proposal: proposed }: { proposal: Proposal }) {
  const say = useToast();
  const confirm = useMutation('confirmMutationUndo', { invalidates: ['listMutations', 'listApprovalInbox'] });
  const [understood, setUnderstood] = useState(false);
  const proposal = confirm.data ?? proposed;
  const rows = proposal.preview?.rows ?? [];
  const undo = proposal.preview?.undo;
  const waiting = proposal.status === 'previewed' && proposal.undo.confirmRequired && !proposal.undo.confirmed;
  const follow = <Link href={hrefWith('/governance/changes/', { change: proposal.id }) as never}>Follow it in Changes</Link>;
  return (
    <div className={styles.outcome}>
      {proposal.status === 'refused' ? <Banner tone="danger" title={`Refused at ${humanise(proposal.refusedStage ?? 'a check')}`}>{proposal.refusalReason ?? 'No reason was given.'}</Banner>
        : waiting ? null
        : proposal.status === 'awaiting_approval' ? <Banner tone="ok" title="Proposed">It waits for approval. {follow}</Banner>
        : <Banner tone="info" title={humanise(proposal.status)}>{follow}</Banner>}
      {undo !== undefined && (waiting || undo.status !== 'possible') ? <UndoNotice undo={undo} /> : null}
      {waiting ? (
        <div className={styles.confirm}>
          <UndoConfirm undo={proposal.undo} checked={understood} onChange={setUnderstood} doing="propose" />
          {confirm.error !== undefined ? <ErrorMessage error={confirm.error} /> : null}
          <FormActions>
            <Button variant="primary" pending={confirm.pending} blocked={confirm.blocked} disabled={!understood || proposal.diffHash === null} onClick={async () => {
              const r = await confirm.run({ params: { mutationId: proposal.id }, body: { diffHash: proposal.diffHash! } });
              if (r.ok) say(r.data.status === 'awaiting_approval' ? 'Proposed: it waits for approval' : 'Proposed');
            }}>Propose it</Button>
          </FormActions>
        </div>
      ) : null}
      {rows.length > 0 ? (
        <table className={styles.diff} aria-label="What it would change">
          <thead><tr><th scope="col">Field</th><th scope="col">Now</th><th scope="col">After</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th scope="row">{r.field ?? humanise(r.operation)}</th>
                <td>{r.priorAbsent ? <span className={styles.muted}>absent</span> : describe(r.prior, 'string')}</td>
                <td>{r.proposedAbsent ? <span className={styles.muted}>absent</span> : r.proposedUnknown ? <span className={styles.muted}>set by the system</span> : describe(r.proposed, 'string')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

/** An Action's form over one object's record; proposed through the mutation path, with what it would change shown. Studio's Action widgets use it too. */
export function ActionForm({ action, target, onProposed, stage }: {
  /** One record, or (WS3: a change asked for in Ask) every record an answer found. */
  action: ObjectViewAction; target: { connectionId: string; reference: string } | readonly { connectionId: string; reference: string }[];
  /** Told the change proposed, by its id (WS3 keeps it with the Ask turn). */
  onProposed?: ((mutationId: string) => void) | undefined;
  /** Stage it in a scenario branch instead of proposing it (39.8): the same fields, nothing written. */
  stage?: { label: string; pending: boolean; error: unknown; blocked?: Blocked | undefined; run: (parameters: Record<string, unknown>) => void } | undefined;
}) {
  const propose = useMutation('proposeMutation', { invalidates: ['listMutations', 'listApprovalInbox'], onSuccess: (m) => onProposed?.(m.id) });
  const [text, setText] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parameters: Record<string, unknown> = {};
    for (const p of action.parameters) {
      const v = valueOf(p, text[p.name] ?? '', checks[p.name] === true);
      if (v !== undefined) parameters[p.name] = v;
    }
    if (stage !== undefined) {
      stage.run(parameters);
      return;
    }
    const body: NonNullable<Input<'proposeMutation'>['body']> = { actionTypeId: action.actionTypeId, parameters: parameters as never, objects: Array.isArray(target) ? [...target] : [target as { connectionId: string; reference: string }] };
    void propose.run({ body });
  };
  return (
    <form className={styles.actionForm} onSubmit={submit} aria-label={action.displayName}>
      {action.parameters.map((p) => {
        const label = `${humanise(p.name)}${p.required ? '' : ' (optional)'}`;
        return p.type === 'boolean' ? (
          <Checkbox key={p.name} label={label} checked={checks[p.name] === true} onChange={(e) => setChecks({ ...checks, [p.name]: e.target.checked })} />
        ) : p.type === 'enumeration' ? (
          <SelectField key={p.name} label={label} required={p.required} value={text[p.name] ?? ''} placeholder="Choose…"
            onChange={(e) => setText({ ...text, [p.name]: e.target.value })} options={(p.enumValues ?? []).map((v) => ({ value: v, label: v }))} />
        ) : (
          <TextField key={p.name} label={label} type={inputType(p)} step={p.type === 'decimal' ? 'any' : undefined} required={p.required}
            value={text[p.name] ?? ''} onChange={(e) => setText({ ...text, [p.name]: e.target.value })} />
        );
      })}
      {stage !== undefined ? (stage.error !== undefined ? <ErrorMessage error={stage.error} /> : null) : propose.error !== undefined ? <ErrorMessage error={propose.error} /> : null}
      <FormActions>
        {stage !== undefined
          ? <Button type="submit" variant="primary" pending={stage.pending} blocked={stage.blocked}>{stage.label}</Button>
          : <Button type="submit" variant="primary" pending={propose.pending} blocked={propose.blocked}>Propose</Button>}
      </FormActions>
      {stage === undefined && propose.data !== undefined ? <ProposalOutcome proposal={propose.data} /> : null}
    </form>
  );
}

function ActionsSection({ view }: { view: View }) {
  const [open, setOpen] = useState<string | undefined>(undefined);
  if (view.actions === null) return <ErrorMessage error={new Error('the Actions could not be listed just now')} />;
  if (view.actions.length === 0) return <p className={styles.muted}>No Actions you may take on this object.</p>;
  return (
    <ul className={styles.actions}>
      {view.actions.map((a) => {
        const unavailable = a.state === 'criteria_failed' ? `Not available: ${a.criterion}` : a.state === 'no_record' ? 'Not available: this object has no record in a system it writes through' : undefined;
        return (
          <li key={a.actionTypeId} className={styles.actionItem}>
            <div className={styles.actionHead}>
              <Button icon="play" blocked={unavailable} aria-expanded={open === a.actionTypeId} onClick={() => setOpen(open === a.actionTypeId ? undefined : a.actionTypeId)}>
                {a.displayName}
              </Button>
              {a.physical ? <Badge tone="warn">Physical: a revert cannot undo its effect</Badge> : null}
              {unavailable !== undefined ? <span className={styles.muted}>{unavailable}</span> : null}
            </div>
            {open === a.actionTypeId && a.target !== null ? <ActionForm action={a} target={a.target} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

// ----------------------------------------------------------------------------- the other sections

/**
 * D426, its one history across systems: what each system dates it (dates still to come first), the changes Silo observed
 * where it keeps them, the Actions that changed it and the findings naming it, newest first, each saying where it came
 * from; and which parts could not be read.
 */
function Timeline({ view }: { view: View }) {
  const history = useQuery('readObjectHistory', { body: { objectTypeId: view.objectTypeId, objectId: view.id, limit: 200 } });
  const connectionName = useConnectionNames();
  const people = useDirectory();
  if (history.status === 'error') return <ErrorMessage error={history.error} onRetry={history.refetch} />;
  if (history.data === undefined) return <Loading label="Reading its history" block={false} />;
  if (history.data.outcome !== 'history') return <p className={styles.muted}>Its history could not be read: it may no longer be there for you.</p>;
  const { entries, sources, more } = history.data;
  const ahead = entries.filter((e) => e.kind === 'dated' && e.ahead);
  const past = entries.filter((e) => !(e.kind === 'dated' && e.ahead));
  const date = (at: string) => (/^\d{4}-\d{2}-\d{2}$/.test(at) ? <Time value={`${at}T00:00:00Z`} /> : <Time value={at} exact />);
  const line = (e: (typeof entries)[number]) => {
    switch (e.kind) {
      case 'dated': return <><strong>{e.property}</strong> <span className={styles.muted}>in {connectionName(e.connectionId)}</span></>;
      case 'changed': return (
        <><strong>{e.property}</strong> changed:{' '}
          {e.withheld !== null ? <span className={styles.muted}>{e.withheld === 'mask' ? 'masked' : 'redacted'}</span> : <>{describe(e.previousValue, 'string')} → {describe(e.newValue, 'string')}</>}
          {' '}<span className={styles.muted}>observed in {connectionName(e.connectionId)}</span></>
      );
      case 'action': return (
        <>{e.undo ? 'Undone by an Action' : 'Changed by an Action'}{e.fieldsChanged.length > 0 ? `: ${e.fieldsChanged.map(humanise).join(', ')}` : ''}{' '}
          <span className={styles.muted}>by {people.nameOf(e.authorMembershipId)}{e.outcome === 'verified' ? '' : `, ${e.outcome === 'diverged' ? 'the system holds something else now' : 'it failed'}`}</span></>
      );
      case 'finding': return <>Finding: <Link href={findingHref(e.findingId) as never}>{humanise(e.detector)}</Link></>;
    }
  };
  const key = (e: (typeof entries)[number], i: number) => `${e.kind}:${e.at}:${i}`;
  return (
    <>
      {ahead.length > 0 ? (
        <>
          <h3 className={styles.blockSubtitle}>Ahead</h3>
          <ol className={styles.timeline}>{ahead.map((e, i) => <li key={key(e, i)}>{date(e.at)} {line(e)}</li>)}</ol>
        </>
      ) : null}
      {past.length === 0 ? <EmptyNote>Nothing in its history yet that you may see.</EmptyNote> : (
        <ol className={styles.timeline} aria-label="Its history">{past.map((e, i) => <li key={key(e, i)}>{date(e.at)} {line(e)}</li>)}</ol>
      )}
      {more ? <p className={styles.muted}>Only the newest 200 are shown.</p> : null}
      <p className={styles.muted}>
        {sources.dated ? `Dates read just now from ${plural(sources.systems.length, 'system')}. ` : 'Its systems could not be read just now, so their dates are not shown. '}
        {sources.captured === 'silo'
          ? <>Changes observed{sources.capturedFrom !== null ? <> since <Time value={sources.capturedFrom} exact /></> : null}. </>
          : <>Changes between reads are kept only for kinds of thing captured in a Silo: <Link href="/siloes/capture/">capture it</Link> to see how it changes. </>}
        {!sources.actions ? 'Its Actions could not be read just now. ' : ''}
        {!sources.findings ? 'Its findings could not be read just now. ' : sources.findingsWithheld > 0 ? `${plural(sources.findingsWithheld, 'finding')} naming it you may not see. ` : ''}
      </p>
    </>
  );
}

function Findings({ view }: { view: View }) {
  const findings = useQuery('listObjectFindings', { params: { objectTypeId: view.objectTypeId, objectId: view.id }, query: {} });
  if (findings.status === 'error') return <ErrorMessage error={findings.error} onRetry={findings.refetch} />;
  if (findings.data === undefined) return <Loading label="Reading its findings" block={false} />;
  return (
    <>
      {findings.data.findings.length === 0 ? <EmptyNote>No findings name this object.</EmptyNote> : (
        <ul className={styles.list}>
          {findings.data.findings.map((f) => (
            <li key={f.id}>
              <Link href={findingHref(f.id) as never}>{humanise(f.detector)}</Link> <span className={styles.muted}>{statementOf(f)}</span>
              {f.yourDisposition !== null ? <> <Badge>{humanise(f.yourDisposition)} by you</Badge></> : null}
            </li>
          ))}
        </ul>
      )}
      {findings.data.withheld > 0 ? <p className={styles.muted}>{plural(findings.data.withheld, 'more finding')} not visible to you.</p> : null}
    </>
  );
}

function Scenarios({ view }: { view: View }) {
  const scenarios = useQuery('listObjectSimulationScenarios', { body: { objectTypeId: view.objectTypeId, objectId: view.id } });
  if (scenarios.status === 'error') return <ErrorMessage error={scenarios.error} onRetry={scenarios.refetch} />;
  if (scenarios.data === undefined) return <Loading label="Reading its simulations" block={false} />;
  if (scenarios.data.scenarios.length === 0) return <p className={styles.muted}>No simulation you hold stages an Action on this object or reaches it.</p>;
  return (
    <ul className={styles.list}>
      {scenarios.data.scenarios.map((s) => (
        <li key={s.scenario.id}>
          <Link href={scenarioHref(s.scenario.id) as never}>{s.scenario.name}</Link>{' '}
          <span className={styles.muted}>
            {s.staged.length > 0 ? `${plural(s.staged.length, 'staged Action')} on it` : ''}
            {s.staged.length > 0 && s.reached.length > 0 ? '; ' : ''}
            {s.reached.length > 0 ? `reached in ${plural(s.reached.length, 'run')} (${[...new Set(s.reached.map((r) => r.effect))].join(', ')})` : ''}
          </span> <Badge tone="warn">Simulation: not current</Badge>
        </li>
      ))}
    </ul>
  );
}

function Favourite({ view }: { view: View }) {
  const favourites = useQuery('listFavourites', {});
  const add = useAction('addFavourite', { failures: 'toast',  invalidates: ['listFavourites', 'readBriefing'] });
  const remove = useAction('removeFavourite', { failures: 'toast',  invalidates: ['listFavourites', 'readBriefing'] });
  const mine = favourites.data?.favourites.find((f) => f.target.kind === 'object' && f.target.objectTypeId === view.objectTypeId && f.target.objectRef === view.id);
  if (favourites.data === undefined) return null;
  return mine === undefined
    ? <Button icon="star" pending={add.pending} blocked={add.blocked} onClick={() => void add.run({ body: { target: { kind: 'object', objectTypeId: view.objectTypeId, objectRef: view.id } } })}>Favourite</Button>
    : <Button icon="star" variant="secondary" pending={remove.pending} onClick={() => void remove.run({ params: { favouriteId: mine.id } })}>Favourited</Button>;
}

// ----------------------------------------------------------------------------- the page

/** The page's parts, the one in view marked as the page scrolls. */
function SectionNav({ ids }: { ids: readonly (readonly [string, string])[] }) {
  const [current, setCurrent] = useState<string | undefined>(ids[0]?.[0]);
  const key = ids.map(([id]) => id).join(',');
  useEffect(() => {
    const seen = new Map<string, boolean>();
    const watch = new IntersectionObserver((entries) => {
      for (const e of entries) seen.set(e.target.id, e.isIntersecting);
      const first = key.split(',').find((id) => seen.get(id) === true);
      if (first !== undefined) setCurrent(first);
    }, { rootMargin: '-56px 0px -55% 0px' });
    for (const id of key.split(',')) {
      const el = document.getElementById(id);
      if (el !== null) watch.observe(el);
    }
    return () => watch.disconnect();
  }, [key]);
  return (
    <nav className={styles.sectionNav} aria-label="On this page">
      {ids.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={current === id ? 'true' : undefined} onClick={() => setCurrent(id)}>{label}</a>)}
    </nav>
  );
}

const SECTIONS = [['properties', 'Properties'], ['series', 'Series'], ['links', 'Links'], ['actions', 'Actions'], ['timeline', 'Timeline'], ['findings', 'Findings'], ['scenarios', 'Simulations'], ['media', 'Media']] as const;

/**
 * What names an object: its title, or where the systems disagree on it, what each holds side by side ("Echo / Echo
 * (erp)"), never the type's name in place of a name that exists. Undefined where nothing the reader may see names it.
 */
export function objectTitle(view: Pick<View, 'title' | 'properties'>, titleProperty: string | null): string | undefined {
  if (view.title !== null && view.title !== undefined) return String(view.title);
  const p = view.properties.find((x) => x.identityId === titleProperty);
  if (p === undefined || p.state !== 'disputed' || p.effect === 'redact') return undefined;
  const held = [...new Set(p.readings.map((r) => r.value).filter((v) => v !== null && v !== undefined && v !== '').map((v) => formatValue(p.dataType, v)))];
  return held.length === 0 ? undefined : held.join(' / ');
}

function ObjectBody({ view }: { view: View }) {
  const { lookup } = useVocabulary();
  const workspace = useWorkspace();
  // This object named by its identifying property, to begin an analysis from a link group (37.8): only where that value is decided and visible.
  const primaryKey = lookup?.types.get(view.objectTypeId)?.primaryKey ?? null;
  const keyValue = primaryKey === null ? undefined : view.properties.find((p) => p.identityId === primaryKey && p.effect === 'allow' && p.value !== null);
  const analyseFrom = keyValue === undefined || !['string', 'number', 'boolean'].includes(typeof keyValue.value) ? undefined
    : JSON.stringify([{ property: primaryKey, op: 'eq', value: keyValue.value }]);
  const title = objectTitle(view, lookup?.types.get(view.objectTypeId)?.titleProperty ?? null) ?? lookup?.typeName(view.objectTypeId) ?? 'Object';
  usePageContext({
    scope: { kind: 'object', objectTypeId: view.objectTypeId, objectRef: view.id },
    scopeLabel: title,
    status: `Read live from ${plural(view.references.length, 'system')}${view.incomplete.length > 0 ? `, ${view.incomplete.length} did not answer` : ''}`,
  });
  return (
    <Page title={title} crumbs={[{ label: 'Explore', href: '/explorer/types/' }, { label: lookup?.typeName(view.objectTypeId, true) ?? 'Objects', href: typeHref(view.objectTypeId) }]}
      meta={(
        <>
          {view.markings.map((m) => <Marking key={m.id}>{m.name}</Marking>)}
          <span>Read <Time value={view.readAt} /> from {plural(view.references.length, 'system')}{view.binding.kind === 'match_key' ? `, matched on ${view.binding.keys.map((k) => k.apiName).join(', ')}` : ''}</span>
        </>
      )}
      actions={<><Favourite view={view} /><Button icon="ask" onClick={() => workspace.setPreferences({ askPanelOpen: true })}>Ask about it</Button>
        <LinkButton icon="clones" variant="ghost" href={hrefWith('/clones/canvas/', { type: view.objectTypeId, object: view.id })}>Show on the canvas</LinkButton></>}>
      {view.unmatched ? <Banner tone="info">This record stood alone: its match key was not complete, so it was not joined to records in other systems.</Banner> : null}
      {view.incomplete.length > 0 ? (
        <Banner tone="warn" title="Not everything answered">
          {view.incomplete.map((i) => `${i.sourceObject} (${humanise(i.reason)})`).join('; ')}: what is shown may not be all of it.
        </Banner>
      ) : null}
      <SectionNav ids={SECTIONS.filter(([id]) => id !== 'series' || seriesProperties(view).length > 0)} />
      <section id="properties" className={styles.block} aria-labelledby="properties-title">
        <h2 id="properties-title" className={styles.blockTitle}>Properties</h2>
        <div className={styles.tableWrap}>
          <table className={styles.properties}>
            <thead><tr><th scope="col">Property</th><th scope="col">Value</th><th scope="col">Where it comes from</th></tr></thead>
            <tbody>{view.properties.map((p) => <PropertyRow key={p.identityId} property={p} object={{ objectTypeId: view.objectTypeId, objectId: view.id }} />)}</tbody>
          </table>
        </div>
        {view.withheld.length > 0 ? <p className={styles.muted}>Not visible to you: {view.withheld.map((w) => w.displayName).join(', ')}.</p> : null}
      </section>
      <SeriesSection view={view} />
      <section id="links" className={styles.block} aria-labelledby="links-title">
        <h2 id="links-title" className={styles.blockTitle}>Links</h2>
        {view.links.length === 0 ? <EmptyNote>No links you may see.</EmptyNote> : (
          <ul className={styles.links}>
            {view.links.map((l) => (
              <li key={`${l.linkTypeId}:${l.direction}`}>
                <strong>{l.name}</strong>{' '}
                {l.refusal !== null ? <span className={styles.muted}>not followed: {l.refusal.reason}</span>
                  : <span className={styles.muted}>{plural(l.count ?? 0, lookup?.typeName(l.otherTypeId).toLowerCase() ?? 'object', lookup?.typeName(l.otherTypeId, true).toLowerCase() ?? 'objects')}</span>}
                {analyseFrom !== undefined && l.refusal === null && (l.count ?? 0) > 0 ? (
                  <> <Link href={hrefWith('/explorer/analyses/', { type: view.objectTypeId, f: analyseFrom, follow: l.linkTypeId }) as never}>Analyse these</Link></>
                ) : null}
                {l.objects.length > 0 ? (
                  <ul className={styles.linked}>
                    {l.objects.map((o) => (
                      <li key={o.id}>
                        <Link href={objectHref({ objectTypeId: o.objectTypeId, objectId: o.id }) as never}>{o.title === null ? lookup?.typeName(o.objectTypeId) : String(o.title)}</Link>
                        {/* D424: the link's own values, held by the record joining the two. */}
                        {l.properties !== undefined && o.linkValues !== undefined && o.linkValues.length > 0
                          ? <span className={styles.muted}> · {linkValueWords(l.properties, o.linkValues)}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section id="actions" className={styles.block} aria-labelledby="actions-title">
        <h2 id="actions-title" className={styles.blockTitle}>Actions</h2>
        <ActionsSection view={view} />
      </section>
      <section id="timeline" className={styles.block} aria-labelledby="timeline-title">
        <h2 id="timeline-title" className={styles.blockTitle}>Timeline</h2>
        <Timeline view={view} />
      </section>
      <section id="findings" className={styles.block} aria-labelledby="findings-title">
        <h2 id="findings-title" className={styles.blockTitle}>Findings</h2>
        <Findings view={view} />
      </section>
      <section id="scenarios" className={styles.block} aria-labelledby="scenarios-title">
        <h2 id="scenarios-title" className={styles.blockTitle}>Simulations</h2>
        <Scenarios view={view} />
      </section>
      <div id="media">
        <MediaSection objectTypeId={view.objectTypeId} objectId={view.id} className={styles.block} titleClassName={styles.blockTitle} />
      </div>
    </Page>
  );
}

/**
 * An object beside something else (the canvas's selection panel): its properties, each system's
 * value where they disagree, its links and the Actions you may take, read live as you, with the
 * full page a link away.
 */
export function ObjectPanel({ address, openLink = true }: { address: ObjectAddress; openLink?: boolean }) {
  const { lookup } = useVocabulary();
  const object = 'objectId' in address ? { objectId: address.objectId } : { connectionId: address.connectionId, reference: address.reference };
  const read = useQuery('readObjectView', { body: { objectTypeId: address.objectTypeId, object } }, { staleMs: 30_000 });
  if (read.data === undefined) return read.status === 'error' ? <ErrorMessage error={read.error} onRetry={read.refetch} /> : <Loading label="Reading it from its systems" block={false} />;
  if (read.data.outcome === 'not_found') return <p className={styles.muted}>No such object, or none you may see.</p>;
  if (read.data.outcome === 'refusal') return <RefusalNotice refusal={read.data.refusal} />;
  const view = read.data.view;
  return (
    <div className={styles.panelStack}>
      <p className={styles.muted}>
        {view.markings.map((m) => <Marking key={m.id}>{m.name}</Marking>)} Read <Time value={view.readAt} /> from {plural(view.references.length, 'system')}.
        {openLink ? <>{' '}<Link href={objectHref({ objectTypeId: view.objectTypeId, objectId: view.id }) as never}>Open {lookup?.typeName(view.objectTypeId).toLowerCase() ?? 'it'}</Link></> : null}
      </p>
      {view.incomplete.length > 0 ? <Banner tone="warn">Not everything answered: {view.incomplete.map((i) => i.sourceObject).join(', ')}.</Banner> : null}
      <div className={styles.tableWrap}>
        <table className={styles.properties} aria-label="Properties">
          <thead><tr><th scope="col">Property</th><th scope="col">Value</th><th scope="col">Where it comes from</th></tr></thead>
          <tbody>{view.properties.map((p) => <PropertyRow key={p.identityId} property={p} object={{ objectTypeId: view.objectTypeId, objectId: view.id }} />)}</tbody>
        </table>
      </div>
      <h3 className={styles.blockTitle}>Actions</h3>
      <ActionsSection view={view} />
    </div>
  );
}

export function ObjectPage() {
  const [params] = useParams();
  const { lookup } = useVocabulary();
  const address = addressOf(params);
  const object = address === undefined ? undefined : 'objectId' in address ? { objectId: address.objectId } : { connectionId: address.connectionId, reference: address.reference };
  const read = useQuery('readObjectView', address === undefined ? null : { body: { objectTypeId: address.objectTypeId, object: object! } }, { staleMs: 30_000 });
  usePageContext({});
  // Their own model, stage 4: an object opened is learned from as its type (never which object).
  useCounted(address === undefined ? undefined : { elementKind: 'object_type', elementId: address.objectTypeId, how: 'opened' });
  if (address === undefined) return <Page title="Object"><EmptyState icon="object" title="This address does not name an object" action={<Link href="/explorer/types/">Browse object types</Link>} /></Page>;
  const typeName = lookup?.typeName(address.objectTypeId) ?? 'Object';
  if (read.status === 'error' && read.data === undefined) return <Page title={typeName}><ErrorState error={read.error} what="The object" onRetry={read.refetch} /></Page>;
  if (read.data === undefined) return <Page title={typeName}><Loading label="Reading the object from its systems" /></Page>;
  if (read.data.outcome === 'not_found') return <Page title={typeName}><EmptyState icon="object" kind="none" title="No such object, or none you may see" /></Page>;
  if (read.data.outcome === 'refusal') return <Page title={typeName}><RefusalNotice refusal={read.data.refusal} /></Page>;
  return <ObjectBody view={read.data.view} />;
}
