'use client';

// Metrics (D423): how the organisation is doing, each defined once over one object type and used the same way by Ask,
// apps, Home's scan and Crons. Each shows what it measures in words, its value now as the reader may see it, and where it
// stands against its target; one with a target can be watched ("tell me when it goes off target": a daily Cron on it). A new metric is made through the model's own path, as any change to it is: on a branch of
// its own, proposed, and applied where the person may approve their own change (otherwise it waits in Proposals).

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParam } from '../../hooks/params.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { metricSentence, metricValue, targetWords, type Metric } from './metricWords.view.ts';
import { apiNameOf, type Manifest } from './words.view.ts';
import { NameDialog, type NamePreset } from '../account/model.view.tsx';
import { OwnMetricDialog, type OwnMetric } from '../account/measures.view.tsx';
import styles from './ontology.view.module.css';
import { useCounted } from '../../hooks/learning.hook.ts';

type Measured = import('../../api/client.api.ts').Output<'measureOntologyMetrics'>['measured'][number];

export function Metrics() {
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'Metrics' });
  const ontology = useQuery('readOntology', { query: {} });
  const measured = useQuery('measureOntologyMetrics', { body: {} }, { staleMs: 120_000 });
  const { lookup } = useVocabulary();
  const [making, setMaking] = useState(false);
  // Their own model (stage 2): their own metrics, and their names for the organisation's.
  const mine = useQuery('readMyModel', {});
  const [own, setOwn] = useState<OwnMetric | 'new' | undefined>(undefined);
  const [naming, setNaming] = useState<NamePreset | undefined>(undefined);
  const [focus] = useParam('metric');
  // Their own model, stage 4: a metric opened (from Home, a finding, a link) is learned from.
  useCounted(focus === undefined || focus === null || focus === '' ? undefined : { elementKind: 'metric', elementId: focus, how: 'opened' });
  const theirNames = {
    type: (id: string, plural?: boolean) => lookup?.typeName(id, plural) ?? 'records',
    property: (id: string) => lookup?.propertyName(id) ?? 'a property',
  };
  const names = {
    // The organisation's metrics, in the organisation's names (never the reader's own, 4 Dec 2026).
    type: (id: string, plural?: boolean) => lookup?.organisationTypeName(id, plural) ?? 'records',
    property: (id: string) => lookup?.organisationPropertyName(id) ?? 'a property',
  };
  const make = useMutation('putOntologyMetric', { refresh: false });
  return (
    <Page title="Metrics" description="How your organisation is doing, each defined once and used the same way by Ask, apps, Home's scan and Crons."
      actions={(
        <>
          <Button icon="plus" onClick={() => setOwn('new')}>Make one of your own</Button>
          <Button variant="primary" icon="plus" blocked={make.blocked} onClick={() => setMaking(true)}>New metric</Button>
        </>
      )}>
      <QueryView query={ontology} what="The model" isEmpty={(m) => (m.metrics ?? []).length === 0}
        empty={(
          <EmptyState icon="chart" title="No metrics yet"
            action={<Button variant="primary" icon="plus" blocked={make.blocked} onClick={() => setMaking(true)}>Define the first</Button>}>
            A metric is a figure everyone agrees on: an on-time rate, a failure rate, what is spent. Defined once, Ask answers it the same
            way every time, and it can be watched against its target.
          </EmptyState>
        )}>
        {(m) => (
          <ul className={styles.metricList}>
            {(m.metrics ?? []).filter((x) => x.status !== 'retired').map((x) => (
              <li key={x.id}><MetricCard metric={x} sentence={metricSentence(x, names)} measured={measured.data?.measured.find((v) => v.metricId === x.id)}
                computedAt={measured.data?.computedAt} reading={measured.status === 'loading'} focused={focus === x.id}
                onName={x.status === 'active' ? () => {
                  const theirs = measured.data?.measured.find((v) => v.metricId === x.id);
                  setNaming({ metric: { id: x.id, name: x.displayName }, ...(theirs?.organisationName !== undefined ? { current: { name: theirs.displayName, pluralName: null } } : {}) });
                } : undefined} /></li>
            ))}
          </ul>
        )}
      </QueryView>
      {measured.status === 'error' ? <ErrorMessage error={measured.error} onRetry={measured.refetch} /> : null}
      {(mine.data?.metrics.length ?? 0) > 0 ? (
        <section aria-label="Your own metrics">
          <h2 className={styles.metricName}>Your own metrics</h2>
          <p className={styles.muted}>Yours alone: worked out the same way every time, as you may see it. Change or remove them here or in Your model.</p>
          <ul className={styles.metricList}>
            {mine.data!.metrics.map((x) => {
              const metric = { ...x.definition, id: x.id, apiName: x.apiName, displayName: x.name, objectTypeId: x.objectTypeId, status: 'active' } as unknown as Metric;
              return (
                <li key={x.id}><MetricCard metric={metric} sentence={x.usable ? metricSentence(metric, theirNames) : 'It reads something you can no longer see in full.'}
                  measured={measured.data?.measured.find((v) => v.metricId === x.id)} computedAt={measured.data?.computedAt} reading={measured.status === 'loading'}
                  focused={focus === x.id} yours onChange={() => setOwn(x)} /></li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {making && ontology.data !== undefined ? <NewMetric manifest={ontology.data} onClose={() => setMaking(false)} /> : null}
      {own !== undefined ? <OwnMetricDialog onClose={() => setOwn(undefined)} metric={own === 'new' ? undefined : own} /> : null}
      {naming !== undefined ? <NameDialog open onClose={() => setNaming(undefined)} preset={naming} /> : null}
    </Page>
  );
}

function MetricCard({ metric: m, sentence, measured, computedAt, reading, focused, yours = false, onName, onChange }: {
  metric: Metric; sentence: string; measured: Measured | undefined; computedAt: string | undefined; reading: boolean; focused: boolean;
  /** A person's own metric (their own model): theirs alone, changed by them, never watched by a Cron yet. */
  yours?: boolean;
  /** The organisation's metric: call it by their own name. */
  onName?: (() => void) | undefined;
  onChange?: (() => void) | undefined;
}) {
  const target = targetWords(m, measured?.meets ?? null);
  const ask = `What is ${yours ? 'my' : 'our'} ${m.displayName.toLowerCase()}${m.timePropertyIdentityId !== null ? ' each month this year' : ''}?`;
  const card = useRef<HTMLElement>(null);
  // Opened from Home's scan: brought into view.
  useEffect(() => { if (focused) card.current?.scrollIntoView({ block: 'center' }); }, [focused]);
  return (
    <article ref={card} className={styles.metricCard} aria-label={m.displayName} data-focused={focused ? '' : undefined}>
      <div className={styles.metricHead}>
        <h2 className={styles.metricName}>{m.displayName}</h2>
        {m.status === 'proposed' ? <Badge tone="info">Proposed</Badge> : m.status === 'deprecated' ? <Badge tone="warn">Deprecated</Badge> : null}
        {yours ? <Badge tone="neutral">Yours</Badge> : null}
      </div>
      {/* Every adaptation says why: the name is theirs, and the organisation's is the one shown here. */}
      {measured?.organisationName !== undefined ? <p className={styles.muted}>You call it {measured.displayName}.</p> : null}
      <p className={styles.metricValue}>
        {measured === undefined ? (reading ? 'Working it out…' : '—') : measured.refused !== null ? <span className={styles.muted}>Not shown to you: {measured.refused}</span> : metricValue(measured.value, m.unit)}
      </p>
      {target !== undefined ? <Badge tone={measured?.meets === true ? 'ok' : measured?.meets === false ? 'warn' : 'neutral'}>{target}</Badge> : null}
      <p className={styles.muted}>{sentence} {m.better === 'higher' ? 'Higher is better.' : 'Lower is better.'}</p>
      {m.description !== null ? <p>{m.description}</p> : null}
      <div className={styles.metricFoot}>
        {computedAt !== undefined && measured !== undefined ? <span className={styles.muted}>Worked out <Time value={computedAt} />, as you may see it.</span> : null}
        <LinkButton size="sm" variant="ghost" icon="ask" href={hrefWith('/ask/threads/', { new: 1, q: ask })}>Ask about it</LinkButton>
        {m.target !== null && m.status === 'active' ? <Watch metric={m} yours={yours} /> : null}
        {onName !== undefined ? <Button size="sm" variant="ghost" icon="edit" onClick={onName}>Call it something else</Button> : null}
        {onChange !== undefined ? <Button size="sm" variant="ghost" icon="edit" onClick={onChange}>Change it</Button> : null}
      </div>
    </article>
  );
}

/**
 * Tell me when it goes off target (D423): a Cron of the person's own on the metric, every day at 09:00, telling them on
 * Home when it is off target and was not at the run before. It reads the metric as defined then, as they may see it. One
 * of their own metrics is carried by the Cron as it is now, so changing or removing it later leaves the Cron as it was.
 */
function Watch({ metric: m, yours }: { metric: Metric; yours: boolean }) {
  const say = useToast();
  const router = useRouter();
  const create = useMutation('createCron', { invalidates: ['listCrons'] });
  return (
    <>
      <Button size="sm" variant="ghost" icon="bell" pending={create.pending} blocked={create.blocked} onClick={async () => {
        const made = await create.run({ body: {
          name: `${m.displayName} off target`.slice(0, 200), trigger: { schedule: '0 9 * * *' },
          condition: { kind: 'metric', operator: 'went_off_target', metricId: m.id }, actions: [{ kind: 'notify', recipients: [] }],
        } });
        if (made.ok) {
          say(`Watching ${m.displayName}${yours ? ' as it is now' : ''}: you will be told on Home when it goes off target (checked every day at 09:00)`, {
            action: { label: 'Open the Cron', onSelect: () => router.push(hrefWith('/governance/crons/', { cron: made.data.id }) as never) },
          });
        }
      }}>Tell me when it goes off target</Button>
      {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
    </>
  );
}

type Condition = { property: string; op: string; value: string };
const OPS = [
  { value: 'eq', label: 'is' }, { value: 'ne', label: 'is not' }, { value: 'gt', label: 'is over' }, { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is under' }, { value: 'lte', label: 'is at most' }, { value: 'is_null', label: 'is empty' }, { value: 'is_not_null', label: 'is filled in' },
];
const NUMERIC = new Set(['integer', 'decimal', 'money', 'duration']);

/** A condition's value as the definition keeps it: a number where the property is one, else the words typed. */
const valueOf = (c: Condition, dataType: string | undefined) => (c.op === 'is_null' || c.op === 'is_not_null' ? undefined
  : NUMERIC.has(dataType ?? '') && c.value.trim() !== '' && Number.isFinite(Number(c.value)) ? Number(c.value) : c.value.trim());

/**
 * A new metric, in a person's words: what it is about, what it measures, which of them count, its unit, which way is
 * better and its target. Made on a branch of its own and proposed; applied at once where the person may.
 */
function NewMetric({ manifest, onClose }: { manifest: Manifest; onClose: () => void }) {
  const say = useToast();
  const router = useRouter();
  const types = manifest.objectTypes.filter((t) => t.status !== 'retired');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [typeId, setTypeId] = useState(types[0]?.id ?? '');
  const [measure, setMeasure] = useState<'count' | 'sum' | 'avg' | 'min' | 'max' | 'share'>('share');
  const [property, setProperty] = useState('');
  const [share, setShare] = useState<Condition>({ property: '', op: 'eq', value: '' });
  const [where, setWhere] = useState<Condition>({ property: '', op: 'eq', value: '' });
  const [unit, setUnit] = useState<'count' | 'number' | 'money' | 'percent' | 'days'>('percent');
  const [better, setBetter] = useState<'higher' | 'lower'>('higher');
  const [target, setTarget] = useState('');
  const [timeProperty, setTimeProperty] = useState('');
  const branch = useMutation('openOntologyBranch', { refresh: false });
  const put = useMutation('putOntologyMetric', { refresh: false });
  const submit = useMutation('submitOntologyProposal', { refresh: false });
  const approve = useMutation('approveOntologyProposal', { refresh: false });
  const merge = useMutation('mergeOntologyProposal', { invalidates: ['readOntology', 'readVocabulary', 'measureOntologyMetrics', 'listOntologyProposals', 'listOntologyVersions'] });
  const type = types.find((t) => t.id === typeId);
  const props = type?.properties.filter((p) => p.status !== 'retired') ?? [];
  const apiOf = (id: string) => props.find((p) => p.identityId === id)?.apiName ?? '';
  const dataTypeOf = (id: string) => props.find((p) => p.identityId === id)?.dataType;
  const conditionOf = (c: Condition) => (c.property === '' ? [] : [{ property: apiOf(c.property), op: c.op as never, ...(valueOf(c, dataTypeOf(c.property)) === undefined ? {} : { value: valueOf(c, dataTypeOf(c.property)) as never }) }]);
  const pending = branch.pending || put.pending || submit.pending || approve.pending || merge.pending;
  const failure = branch.error ?? put.error ?? submit.error ?? approve.error ?? merge.error;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (type === undefined || name.trim() === '') return;
    const apiName = apiNameOf(name);
    const opened = await branch.run({ body: { name: `Metric: ${name.trim()}`.slice(0, 100) } });
    if (!opened.ok) return;
    const made = await put.run({ params: { branchId: opened.data.id, apiName }, body: {
      displayName: name.trim(), ...(description.trim() === '' ? {} : { description: description.trim() }), objectType: type.apiName, measure,
      ...(measure === 'count' || measure === 'share' || property === '' ? {} : { property: apiOf(property) }),
      where: conditionOf(where), share: measure === 'share' ? conditionOf(share) : [], unit, better,
      target: target.trim() === '' || !Number.isFinite(Number(target)) ? null : Number(target),
      ...(timeProperty === '' ? {} : { timeProperty: apiOf(timeProperty) }),
    } });
    if (!made.ok) return;
    const proposed = await submit.run({ params: { branchId: opened.data.id }, body: { title: `Metric: ${name.trim()}`.slice(0, 200) } });
    if (!proposed.ok) return;
    // Applied at once where the person may approve and apply their own change; otherwise it waits in Proposals.
    if (approve.blocked === undefined && merge.blocked === undefined) {
      const approved = await approve.run({ params: { proposalId: proposed.data.id }, body: { permission: 'ontology.confirm' } });
      if (approved.ok && approved.data.status === 'approved') {
        const applied = await merge.run({ params: { proposalId: proposed.data.id } });
        if (applied.ok) { say(`${name.trim()} is defined: Ask, apps, Home's scan and Crons can use it now`); onClose(); return; }
      }
    }
    say(`${name.trim()} is proposed: it is used once someone who may change the model approves it`, {
      action: { label: 'Open the proposal', onSelect: () => router.push(hrefWith('/ontology/proposals/', { proposal: proposed.data.id }) as never) },
    });
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title="New metric" size="lg" busy={pending}
      description="A figure everyone agrees on, defined once. Ask answers it the same way every time, and it is watched against its target.">
      <form onSubmit={(e) => void onSubmit(e)}>
        <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} hint="As people say it: On-time delivery rate, Failure rate, Spend." autoFocus />
        <TextArea label="What it is for (optional)" rows={2} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
        <SelectField label="It is about" value={typeId} onChange={(e) => { setTypeId(e.target.value); setProperty(''); setShare({ property: '', op: 'eq', value: '' }); setWhere({ property: '', op: 'eq', value: '' }); setTimeProperty(''); }}
          options={types.map((t) => ({ value: t.id, label: t.pluralName }))} />
        <SelectField label="It measures" value={measure} onChange={(e) => { const next = e.target.value as typeof measure; setMeasure(next); if (next === 'share') setUnit('percent'); else if (unit === 'percent') setUnit('number'); }}
          options={[{ value: 'share', label: 'The share of them where…' }, { value: 'count', label: 'How many there are' }, { value: 'sum', label: 'The total of a property' },
            { value: 'avg', label: 'The average of a property' }, { value: 'min', label: 'The lowest of a property' }, { value: 'max', label: 'The highest of a property' }]} />
        {measure === 'sum' || measure === 'avg' || measure === 'min' || measure === 'max' ? (
          <SelectField label="Of" required value={property} onChange={(e) => setProperty(e.target.value)} placeholder="Choose a number"
            options={props.filter((p) => NUMERIC.has(p.dataType)).map((p) => ({ value: p.identityId, label: p.displayName }))} />
        ) : null}
        {measure === 'share' ? <ConditionRow label="Counting those where" condition={share} onChange={setShare} props={props} required /> : null}
        <ConditionRow label="Only those where (optional)" condition={where} onChange={setWhere} props={props} />
        <SelectField label="Its unit" value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}
          options={(measure === 'share' || measure === 'avg' ? [{ value: 'percent', label: 'A percentage' }] : []).concat([
            { value: 'count', label: 'A count' }, { value: 'number', label: 'A number' }, { value: 'money', label: 'Money' }, { value: 'days', label: 'Days' }])} />
        <SelectField label="Better when it is" value={better} onChange={(e) => setBetter(e.target.value as typeof better)}
          options={[{ value: 'higher', label: 'Higher' }, { value: 'lower', label: 'Lower' }]} />
        <TextField label="Target (optional)" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)}
          hint={unit === 'percent' ? 'As a percentage: 95 for 95%.' : 'In its unit.'} />
        <SelectField label="Followed over time by (optional)" value={timeProperty} onChange={(e) => setTimeProperty(e.target.value)} placeholder="Its usual date"
          options={props.filter((p) => p.dataType === 'date' || p.dataType === 'timestamp').map((p) => ({ value: p.identityId, label: p.displayName }))} />
        {failure !== undefined ? <ErrorMessage error={failure} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} blocked={put.blocked}
            disabled={name.trim() === '' || type === undefined || (measure === 'share' && share.property === '') || ((measure === 'sum' || measure === 'avg' || measure === 'min' || measure === 'max') && property === '')}>
            Define it
          </Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function ConditionRow({ label, condition: c, onChange, props, required = false }: {
  label: string; condition: Condition; onChange: (c: Condition) => void; props: Manifest['objectTypes'][number]['properties']; required?: boolean;
}) {
  const noValue = c.op === 'is_null' || c.op === 'is_not_null';
  return (
    <fieldset className={styles.conditionRow}>
      <legend>{label}</legend>
      <SelectField label="Property" hideLabel value={c.property} required={required} placeholder="Choose a property" onChange={(e) => onChange({ ...c, property: e.target.value })}
        options={props.map((p) => ({ value: p.identityId, label: p.displayName }))} />
      <SelectField label="Is" hideLabel value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value })} options={OPS} />
      {noValue ? null : <TextField label="Value" hideLabel value={c.value} required={required || c.property !== ''} maxLength={200} onChange={(e) => onChange({ ...c, value: e.target.value })} />}
    </fieldset>
  );
}
