'use client';

// Your model (docs/siloPersonalModel.doc.md; 4 Dec 2026): a person's own names for what Silo shows (kinds of thing, their
// properties and links, and the organisation's metrics), their own calculations and metrics (stage 2), and their sets
// (stage 3: saved sets Ask understands by name, and what older Lenses kept), which Silo uses for them alone (Explore, Ask,
// Home), and each time an administrator looked at them. Nothing of theirs changes anybody's access
// or anybody else's view: the organisation's model keeps its own names.

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, Switch, TextField } from '../../components/field.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import type { Output } from '../../api/client.api.ts';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useVocabulary, type Lookup } from '../../hooks/vocabulary.hook.ts';
import { findingHref, objectHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { learningSwitched, type LearnedUse, type Learning } from '../../hooks/learning.hook.ts';
import { placeOf, trailOf } from '../../navigation/places.navigation.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { plural } from '../../utils/format.util.ts';
import { metricSentence, metricValue, type Metric } from '../ontology/metricWords.view.ts';
import { CalculationDialog, OwnMetricDialog, recipeWords, type CalculationPreset, type OwnCalculation, type OwnMetric } from './measures.view.tsx';
import { OwnData, TheirOwnData } from './ownData.view.tsx';
import { ProposeDialog, ShareDialog, SharedWithYou, type Proposable, type Shareable } from './sharing.view.tsx';
import styles from './account.view.module.css';

type OwnName = Output<'readMyModel'>['names'][number];

/** "Vendor" to "Vendors": a first guess at the word for more than one, which the person may change. */
export function pluralOf(word: string): string {
  const w = word.trim();
  if (w === '') return '';
  if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(w)) return `${w}es`;
  return `${w}s`;
}

/** The organisation's metrics by id, with their names: what a name for one is for. */
type MetricNames = ReadonlyMap<string, string>;

/** What a name is for, in the organisation's words: "Suppliers", "Suppliers: Name", a link, or a metric. */
export function namedThing(n: Pick<OwnName, 'elementKind' | 'elementId' | 'objectTypeId'>, lookup: Lookup | undefined, metrics: MetricNames = new Map()): string | undefined {
  if (lookup === undefined) return undefined;
  if (n.elementKind === 'object_type') return lookup.types.has(n.elementId) ? lookup.organisationTypeName(n.elementId, true) : undefined;
  if (n.elementKind === 'link_type') {
    const link = lookup.links.get(n.elementId);
    return link === undefined ? undefined
      : `The link between ${lookup.organisationTypeName(link.fromTypeId, true)} and ${lookup.organisationTypeName(link.toTypeId, true)}: ${link.organisationForwardName ?? link.forwardName} / ${link.organisationReverseName ?? link.reverseName}`;
  }
  if (n.elementKind === 'metric') {
    const name = metrics.get(n.elementId);
    return name === undefined ? undefined : `The metric ${name}`;
  }
  const type = n.objectTypeId === null ? undefined : lookup.types.get(n.objectTypeId);
  const property = lookup.properties.get(n.elementId);
  return type === undefined || property === undefined ? undefined : `${lookup.organisationTypeName(type.id, true)}: ${lookup.organisationPropertyName(n.elementId)}`;
}

/** Their name as they read it: "Makers (one: Maker)" for a type, "Bills / Payee" for a link, the name for anything else. */
const theirWords = (n: Pick<OwnName, 'name' | 'pluralName' | 'reverseName'>) => (n.pluralName !== null && n.pluralName !== n.name ? `${n.pluralName} (one: ${n.name})`
  : n.reverseName !== null ? `${n.name} / ${n.reverseName}` : n.name);

/**
 * Giving something your own name: a type, one of its properties or links, or one of the organisation's metrics. Opened
 * from Your model, from a type in Explore, or from a metric (preset). Their own name replaces one they gave before.
 */
export interface NamePreset {
  typeId?: string;
  propertyId?: string;
  linkId?: string;
  /** One of the organisation's metrics, by id and the organisation's name for it. */
  metric?: { id: string; name: string };
  current?: { name: string; pluralName: string | null; reverseName?: string | null };
}

export function NameDialog({ open, onClose, preset }: { open: boolean; onClose: () => void; preset?: NamePreset | undefined }) {
  const say = useToast();
  const { data: vocabulary, lookup } = useVocabulary();
  const save = useMutation('setMyName', { invalidates: ['readMyModel', 'readVocabulary', 'measureOntologyMetrics'] });
  const [typeId, setTypeId] = useState(preset?.typeId ?? '');
  // What of the type: '' the type itself, a property's identity id, or link:<id>.
  const [what, setWhat] = useState(preset?.linkId !== undefined ? `link:${preset.linkId}` : preset?.propertyId ?? '');
  const [name, setName] = useState(preset?.current?.name ?? '');
  const [many, setMany] = useState<string | undefined>(preset?.current?.pluralName ?? undefined);
  const [reverse, setReverse] = useState(preset?.current?.reverseName ?? '');
  const metric = preset?.metric;
  const type = lookup?.types.get(typeId);
  const linkId = what.startsWith('link:') ? what.slice(5) : undefined;
  const link = linkId === undefined ? undefined : lookup?.links.get(linkId);
  const forType = metric === undefined && what === '';
  const plural = many ?? pluralOf(name);
  const types = [...(vocabulary?.objectTypes ?? [])].sort((a, b) => (a.organisationPluralName ?? a.pluralName).localeCompare(b.organisationPluralName ?? b.pluralName));
  const links = type === undefined ? [] : [...(lookup?.links.values() ?? [])].filter((l) => l.fromTypeId === type.id || l.toTypeId === type.id);
  const ready = name.trim() !== '' && (metric !== undefined || type !== undefined) && (linkId === undefined || link !== undefined);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const words = name.trim();
    const body = metric !== undefined ? { elementKind: 'metric' as const, elementId: metric.id, name: words }
      : link !== undefined ? { elementKind: 'link_type' as const, elementId: link.id, name: words, ...(reverse.trim() === '' ? {} : { reverseName: reverse.trim() }) }
        : forType ? { elementKind: 'object_type' as const, elementId: type!.id, name: words, ...(plural.trim() === '' ? {} : { pluralName: plural.trim() }) }
          : { elementKind: 'property' as const, elementId: what, objectTypeId: type!.id, name: words };
    const r = await save.run({ body });
    if (r.ok) {
      say(`Silo calls ${forType ? 'them' : 'it'} ${forType && plural.trim() !== '' ? plural.trim() : words} for you now: only you see this name`);
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title={metric !== undefined ? `Call ${metric.name} something else` : 'Call something by your own name'}
      description="Silo uses your name for you alone, in Ask, Explore and Home. Everyone else keeps the organisation's name, and nobody's access changes.">
      <form className={styles.enrol} onSubmit={(e) => void submit(e)} aria-label="Your own name">
        {metric === undefined ? (
          <>
            <SelectField label="Kind of thing" value={typeId} placeholder="Choose one" onChange={(e) => { setTypeId(e.target.value); setWhat(''); }}
              options={types.map((t) => ({ value: t.id, label: t.organisationPluralName ?? t.pluralName }))} />
            {type !== undefined ? (
              <SelectField label="What to name" value={what} onChange={(e) => setWhat(e.target.value)}
                options={[{ value: '', label: `${type.organisationPluralName ?? type.pluralName} themselves` },
                  ...type.properties.filter((p) => p.yours !== true).map((p) => ({ value: p.identityId, label: `Their ${(p.organisationName ?? p.displayName).toLowerCase()}` })),
                  ...links.map((l) => ({
                    value: `link:${l.id}`,
                    label: `Their link with ${(lookup?.organisationTypeName(l.fromTypeId === type.id ? l.toTypeId : l.fromTypeId, true) ?? '').toLowerCase()} (${l.organisationForwardName ?? l.forwardName} / ${l.organisationReverseName ?? l.reverseName})`,
                  }))]} />
            ) : null}
          </>
        ) : null}
        {link !== undefined ? (
          <>
            <TextField label={`What one of the ${lookup?.organisationTypeName(link.fromTypeId, true).toLowerCase()} calls its ${lookup?.organisationTypeName(link.toTypeId, true).toLowerCase()}`}
              required value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={link.organisationForwardName ?? link.forwardName} />
            <TextField label={`What one of the ${lookup?.organisationTypeName(link.toTypeId, true).toLowerCase()} calls its ${lookup?.organisationTypeName(link.fromTypeId, false).toLowerCase()}`}
              value={reverse} maxLength={200} onChange={(e) => setReverse(e.target.value)} placeholder={link.organisationReverseName ?? link.reverseName} />
          </>
        ) : (
          <TextField label={forType ? 'What you call one' : 'What you call it'} required value={name} maxLength={200}
            onChange={(e) => setName(e.target.value)} placeholder={forType ? 'Vendor' : metric !== undefined ? 'Unpaid share' : 'Trading name'} />
        )}
        {forType ? (
          <TextField label="What you call more than one" value={plural} maxLength={200} onChange={(e) => setMany(e.target.value)} />
        ) : null}
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={save.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={save.pending} disabled={!ready}>Use my name</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

type OwnSet = Output<'readMyModel'>['sets'][number];

/** Putting a saved set in your model: one of yours, or one shared with you, not in it yet. */
function AddSetDialog({ inModel, onClose }: { inModel: ReadonlySet<string>; onClose: () => void }) {
  const say = useToast();
  const sets = useQuery('listOntologyObjectSets', { query: {} });
  const add = useMutation('addMySet', { invalidates: ['readMyModel', 'readVocabulary'] });
  const [chosen, setChosen] = useState('');
  const open = (sets.data?.objectSets ?? []).filter((x) => !inModel.has(x.id));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (chosen === '') return;
    const r = await add.run({ body: { objectSetId: chosen } });
    if (r.ok) {
      say(r.data.askable ? `${r.data.name} is in your model: Ask understands it by name` : `${r.data.name} is in your model. ${r.data.why ?? ''}`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title="Add a saved set to your model" busy={add.pending}
      description="Ask then understands it by name, for you alone. A set shared with you stays its owner's: you use it as it is.">
      <form className={styles.enrol} onSubmit={(e) => void submit(e)} aria-label="Add a saved set">
        <QueryView query={sets} what="Your saved sets" isEmpty={() => open.length === 0}
          empty={<EmptyNote>Every saved set you can use is in your model already. Save a filtered list in Explore to make another.</EmptyNote>}>
          {() => <SelectField label="Set" value={chosen} placeholder="Choose a set" onChange={(e) => setChosen(e.target.value)} options={open.map((x) => ({ value: x.id, label: x.name }))} />}
        </QueryView>
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={add.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={add.pending} disabled={chosen === ''}>Add it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/**
 * What a person's older Lenses kept besides saved sets and decisions (which are in their model now): lists of findings and
 * of objects gathered by hand, kept as they were. Shown only where there are any.
 */
function KeptFromLenses() {
  const { lookup } = useVocabulary();
  const lenses = useQuery('listRecognitionLenses', {}, { staleMs: 5 * 60_000 });
  const lists = (lenses.data?.lenses ?? []).flatMap((l) => l.workingSets.filter((w) => w.kind !== 'object_set').map((w) => ({ lens: l.name, list: w })));
  if (lists.length === 0) return null;
  return (
    <div aria-label="Kept from your Lenses">
      <p className={styles.muted}>Kept from your Lenses, as they were:</p>
      <ul>
        {lists.map(({ lens, list }, i) => (
          <li key={`${lens}:${i}`}>
            <strong>{list.name}</strong>{' '}
            {list.kind === 'findings' ? <span>{plural(list.findingIds.length, 'finding')}: {list.findingIds.slice(0, 5).map((id, n) => <span key={id}>{n > 0 ? ', ' : ''}<Link href={findingHref(id) as never}>{n + 1}</Link></span>)}</span>
              : list.kind === 'objects' ? <span>{plural(list.objectIds.length, lookup?.typeName(list.objectTypeId) ?? 'object')}: {list.objectIds.slice(0, 5).map((id, n) => (
                <span key={id}>{n > 0 ? ', ' : ''}<Link href={objectHref({ objectTypeId: list.objectTypeId, objectId: id }) as never}>{n + 1}</Link></span>
              ))}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One of a person's metrics as the organisation's metric words read it. */
const asMetric = (m: OwnMetric): Metric => ({ ...m.definition, id: m.id, apiName: m.apiName, displayName: m.name, objectTypeId: m.objectTypeId, status: 'active' }) as unknown as Metric;

// ----------------------------------------------------------------------------- what Silo has learned (stage 4)

const KIND_WORDS: Record<LearnedUse['elementKind'], string> = { object_type: 'Kind of thing', property: 'Column', metric: 'Metric', object_set: 'Set', page: 'Page' };
const HOW_WORDS: Record<keyof LearnedUse['recent'], string> = { opened: 'opened', asked: 'asked about', shown: 'shown', sorted: 'sorted by', filtered: 'filtered by' };

/** What a learned use names: the page by its place, anything else as the reader may name it. */
function usedName(u: LearnedUse, lookup: Lookup | undefined): string | undefined {
  if (u.elementKind === 'page') {
    const where = placeOf(u.elementId);
    return where === undefined ? undefined : trailOf(where).join(' › ');
  }
  if (u.elementKind === 'object_type' && lookup?.types.has(u.elementId) === true && u.name === null) return lookup.typeName(u.elementId, true);
  return u.name ?? undefined;
}

/** How it was used lately, in words: "opened 12 times, asked about twice". */
function usedLately(u: LearnedUse): string {
  const parts = (Object.keys(HOW_WORDS) as (keyof LearnedUse['recent'])[]).filter((h) => u.recent[h] > 0)
    .map((h) => `${HOW_WORDS[h]} ${u.recent[h] === 1 ? 'once' : u.recent[h] === 2 ? 'twice' : `${u.recent[h]} times`}`);
  return parts.length === 0 ? 'Not in the last 30 days' : `${parts.join(', ')}`.replace(/^./, (c) => c.toUpperCase());
}

/** What it changes: where it comes first. */
function whatItChanges(u: LearnedUse, on: boolean): string {
  if (!on) return 'Nothing while learning is off';
  if (!u.learned) return 'Nothing yet: used too little lately';
  switch (u.elementKind) {
    case 'object_type': return 'First in Explore, Ask\'s suggestions, findings and Home';
    case 'property': return 'Shown early among its type\'s columns';
    case 'object_set': return 'First among saved sets, and on Home';
    case 'metric': case 'page': return 'On Home, under Most used';
  }
}

function LearnedTable({ learning, label }: { learning: Learning; label: string }) {
  const { lookup } = useVocabulary();
  return (
    <DataTable label={label} rows={learning.uses} rowKey={(u) => `${u.elementKind}${u.elementId}`} columns={[
      { id: 'what', header: 'What', primary: true, cell: (u) => usedName(u, lookup) ?? <span className={styles.muted}>Something you cannot see</span> },
      { id: 'kind', header: 'Kind', width: 'sm', cell: (u) => KIND_WORDS[u.elementKind] },
      { id: 'lately', header: 'In the last 30 days', cell: (u) => usedLately(u) },
      { id: 'last', header: 'Last used', width: 'sm', cell: (u) => <Time value={`${u.lastUsedOn}T12:00:00Z`} /> },
      { id: 'changes', header: 'What it changes', cell: (u) => (u.learned && learning.on ? whatItChanges(u, learning.on) : <span className={styles.muted}>{whatItChanges(u, learning.on)}</span>) },
    ]} />
  );
}

function Learned() {
  const say = useToast();
  const learning = useQuery('readMyLearning', {});
  const turn = useMutation('setMyLearning', { invalidates: ['readMyLearning', 'readQuestionSuggestions'] });
  const reset = useMutation('resetMyLearning', { invalidates: ['readMyLearning', 'readQuestionSuggestions'] });
  const [resetting, setResetting] = useState(false);
  const on = learning.data?.on ?? true;
  return (
    <Section title="What Silo has learned" description="Silo counts what you open, ask about, show and sort by, never what it held or what you typed, and puts what you use most first: in Explore, Ask's suggestions, findings and Home. Nothing is ever hidden: everything else stays where it was, a little further down. Counts are kept 180 days."
      actions={<Button size="sm" variant="ghost" icon="refresh" disabled={learning.data === undefined || learning.data.uses.length === 0} onClick={() => setResetting(true)}>Reset</Button>}>
      <Switch label="Learn from how I work" checked={on} disabled={learning.data === undefined || turn.pending}
        hint={on ? 'On: what you use most comes first for you.' : 'Off: nothing is counted, and nothing is put first. What was learned is kept until you reset it.'}
        onChange={(next) => void turn.run({ body: { on: next } }).then((r) => {
          if (!r.ok) return;
          learningSwitched(next);
          say(next ? 'Silo learns from how you work again' : 'Silo has stopped learning from how you work; nothing is put first for you');
        })} />
      {turn.error !== undefined ? <ErrorMessage error={turn.error} /> : null}
      <QueryView query={learning} what="What Silo has learned" isEmpty={(d) => d.uses.length === 0}
        empty={<EmptyNote>Nothing learned yet. As you work, what you use most is listed here and put first for you.</EmptyNote>}>
        {(d) => <LearnedTable learning={d} label="What Silo has learned" />}
      </QueryView>
      {learning.data?.resetAt != null ? <p className={styles.muted}>Last reset <Time value={learning.data.resetAt} />.</p> : null}
      <Dialog open={resetting} onClose={() => setResetting(false)} title="Forget what Silo has learned?" size="sm" busy={reset.pending}
        description="Every count of what you used is deleted, and nothing is put first for you until you have used things again."
        footer={(
          <FormActions>
            <Button variant="ghost" onClick={() => setResetting(false)}>Keep it</Button>
            <Button variant="danger" pending={reset.pending} onClick={() => void reset.run({}).then((r) => {
              if (!r.ok) return;
              setResetting(false);
              say('Silo has forgotten what it learned from how you work');
            })}>Forget it</Button>
          </FormActions>
        )}>
        {reset.error !== undefined ? <ErrorMessage error={reset.error} /> : null}
      </Dialog>
    </Section>
  );
}

export function YourModel() {
  const say = useToast();
  const model = useQuery('readMyModel', {});
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 5 * 60_000 });
  const { lookup } = useVocabulary();
  const remove = useMutation('removeMyName', { invalidates: ['readMyModel', 'readVocabulary', 'measureOntologyMetrics'] });
  const removeCalculation = useMutation('removeMyCalculation', { invalidates: ['readMyModel', 'readVocabulary'] });
  const removeMetric = useMutation('removeMyMetric', { invalidates: ['readMyModel', 'measureOntologyMetrics'] });
  const removeSet = useMutation('removeMySet', { invalidates: ['readMyModel', 'readVocabulary'] });
  const [picking, setPicking] = useState(false);
  const [naming, setNaming] = useState<NamePreset | 'new' | undefined>(undefined);
  const [calculating, setCalculating] = useState<CalculationPreset | undefined>(undefined);
  const [measuring, setMeasuring] = useState<OwnMetric | 'new' | undefined>(undefined);
  // Stage 6: sharing and proposing.
  const [sharing, setSharing] = useState<Shareable | undefined>(undefined);
  const [proposing, setProposing] = useState<Proposable | undefined>(undefined);
  const metricNames: MetricNames = new Map((ontology.data?.metrics ?? []).map((m) => [m.id, m.displayName]));
  const names = { type: (id: string, plural?: boolean) => lookup?.typeName(id, plural) ?? 'records', property: (id: string) => lookup?.propertyName(id) ?? 'a property' };
  usePageContext({});
  return (
    <Page title="Your model" width="narrow"
      description="Your own words for what Silo shows, and your own calculations and metrics. Silo uses them for you alone, in Ask, Explore and Home. Everyone else, and the organisation's model, keep the organisation's."
      actions={<Button variant="primary" icon="edit" onClick={() => setNaming('new')}>Name something</Button>}>
      <Banner title="Your administrators can see your model">
        That includes what Silo has learned from how you work. Each time one of them looks, Silo records it in the audit log and lists it here, under Who has looked.
      </Banner>
      <Section title="Your names" description="Ask understands your words, and Explore and Home show them. A name changes what you see things called, never what you may see.">
        <QueryView query={model} what="Your names" isEmpty={(d) => d.names.length === 0}
          empty={<EmptyNote>You have not named anything yet. Choose Name something, or Call them something else on any kind of thing in Explore.</EmptyNote>}>
          {(d) => (
            <DataTable label="Your names" rows={d.names} rowKey={(n) => n.id} columns={[
              { id: 'theirs', header: 'The organisation calls it', primary: true, cell: (n) => namedThing(n, lookup, metricNames) ?? <span className={styles.muted}>Something you can no longer see</span> },
              { id: 'yours', header: 'You call it', cell: (n) => theirWords(n) },
              { id: 'act', header: <span className="visually-hidden">Change or remove</span>, align: 'end', cell: (n) => (
                <span className={styles.actions}>
                  {namedThing(n, lookup, metricNames) !== undefined ? (
                    <Button size="sm" variant="ghost" onClick={() => setNaming({
                      ...(n.elementKind === 'object_type' ? { typeId: n.elementId } : n.elementKind === 'property' ? { typeId: n.objectTypeId!, propertyId: n.elementId }
                        : n.elementKind === 'link_type' ? { typeId: lookup?.links.get(n.elementId)?.fromTypeId ?? '', linkId: n.elementId }
                          : { metric: { id: n.elementId, name: metricNames.get(n.elementId) ?? 'the metric' } }),
                      current: n,
                    })}>Change</Button>
                  ) : null}
                  {n.elementKind === 'link_type' || namedThing(n, lookup, metricNames) === undefined ? null : n.proposalId === null
                    ? <Button size="sm" variant="ghost" onClick={() => setProposing({ kind: 'name', id: n.id, name: n.name })}>Propose to the organisation</Button>
                    : <span className={styles.muted}>Proposed</span>}
                  <Button size="sm" variant="ghost" pending={remove.pending}
                    onClick={() => void remove.run({ params: { nameId: n.id } }).then((r) => r.ok && say(`Removed: Silo uses the organisation's name for it again`))}>Remove</Button>
                </span>
              ) },
            ]} />
          )}
        </QueryView>
        {remove.error !== undefined ? <ErrorMessage error={remove.error} /> : null}
      </Section>
      <Section title="Your calculations" description="Worked out for each one from what it records: a column of yours in Explore, and words Ask understands. Each reads only what you see in full."
        actions={<Button size="sm" icon="plus" onClick={() => setCalculating({})}>Add a calculation</Button>}>
        <QueryView query={model} what="Your calculations" isEmpty={(d) => d.calculations.length === 0}
          empty={<EmptyNote>No calculations yet. Add one here, or choose Add a column of your own on any kind of thing in Explore: days late, a difference, whether something is over budget.</EmptyNote>}>
          {(d) => (
            <DataTable label="Your calculations" rows={d.calculations} rowKey={(c) => c.id} columns={[
              { id: 'name', header: 'Name', primary: true, cell: (c: OwnCalculation) => c.name },
              { id: 'on', header: 'On', cell: (c) => lookup?.typeName(c.objectTypeId, true) ?? '' },
              { id: 'how', header: 'Works out', cell: (c) => (c.usable && c.says !== null ? c.says
                : <span className={styles.muted}>{lookup === undefined ? '' : `${recipeWords(c.recipe, lookup.propertyName)}: it reads something you can no longer see in full, so it is left out`}</span>) },
              { id: 'act', header: <span className="visually-hidden">Change or remove</span>, align: 'end', cell: (c) => (
                <span className={styles.actions}>
                  <Button size="sm" variant="ghost" onClick={() => setSharing({ kind: 'calculation', id: c.id, name: c.name })}>Share</Button>
                  {!c.usable ? null : c.proposalId === null
                    ? <Button size="sm" variant="ghost" onClick={() => setProposing({ kind: 'calculation', id: c.id, name: c.name })}>Propose to the organisation</Button>
                    : <span className={styles.muted}>Proposed</span>}
                  <Button size="sm" variant="ghost" onClick={() => setCalculating({ calculation: c })}>Change</Button>
                  <Button size="sm" variant="ghost" pending={removeCalculation.pending}
                    onClick={() => void removeCalculation.run({ params: { calculationId: c.id } }).then((r) => r.ok && say(`Removed ${c.name}: answers you kept that used it still work it out as they did`))}>Remove</Button>
                </span>
              ) },
            ]} />
          )}
        </QueryView>
        {removeCalculation.error !== undefined ? <ErrorMessage error={removeCalculation.error} /> : null}
      </Section>
      <Section title="Your metrics" description="Figures you follow, defined once: Home and Metrics show them to you, and Ask works each out the same way every time."
        actions={<Button size="sm" icon="plus" onClick={() => setMeasuring('new')}>Make a metric</Button>}>
        <QueryView query={model} what="Your metrics" isEmpty={(d) => d.metrics.length === 0}
          empty={<EmptyNote>No metrics of your own yet. A metric can count, total or average what you see, or take the share of it meeting a condition, your own calculations included.</EmptyNote>}>
          {(d) => (
            <DataTable label="Your metrics" rows={d.metrics} rowKey={(m) => m.id} columns={[
              { id: 'name', header: 'Name', primary: true, cell: (m: OwnMetric) => m.name },
              { id: 'what', header: 'Measures', cell: (m) => (m.usable ? metricSentence(asMetric(m), names)
                : <span className={styles.muted}>It reads something you can no longer see in full, so it is left out</span>) },
              { id: 'target', header: 'Target', cell: (m) => (m.definition.target === null ? '—' : `${m.definition.better === 'higher' ? 'At least' : 'At most'} ${metricValue(m.definition.target, m.definition.unit)}`) },
              { id: 'act', header: <span className="visually-hidden">Change or remove</span>, align: 'end', cell: (m) => (
                <span className={styles.actions}>
                  <Button size="sm" variant="ghost" onClick={() => setSharing({ kind: 'metric', id: m.id, name: m.name })}>Share</Button>
                  {m.proposalId === null
                    ? <Button size="sm" variant="ghost" onClick={() => setProposing({ kind: 'metric', id: m.id, name: m.name })}>Propose to the organisation</Button>
                    : <span className={styles.muted}>Proposed</span>}
                  <Button size="sm" variant="ghost" onClick={() => setMeasuring(m)}>Change</Button>
                  <Button size="sm" variant="ghost" pending={removeMetric.pending}
                    onClick={() => void removeMetric.run({ params: { metricId: m.id } }).then((r) => r.ok && say(`Removed ${m.name}`))}>Remove</Button>
                </span>
              ) },
            ]} />
          )}
        </QueryView>
        {removeMetric.error !== undefined ? <ErrorMessage error={removeMetric.error} /> : null}
      </Section>
      <Section title="Your sets" description="Saved sets you use as kinds of thing: Ask understands each by name, for you alone. The sets themselves stay where they are."
        actions={<Button size="sm" icon="plus" onClick={() => setPicking(true)}>Add a saved set</Button>}>
        <QueryView query={model} what="Your sets" isEmpty={(d) => d.sets.length === 0}
          empty={<EmptyNote>No sets in your model yet. Save a filtered list in Explore as a set, or add one you already have.</EmptyNote>}>
          {(d) => (
            <DataTable label="Your sets" rows={d.sets} rowKey={(x) => x.id} columns={[
              { id: 'name', header: 'Set', primary: true, cell: (x: OwnSet) => (x.name === null ? <span className={styles.muted}>A set no longer there for you</span>
                : <Link href={hrefWith('/explorer/sets/', { set: x.objectSetId }) as never}>{x.name}</Link>) },
              { id: 'of', header: 'Of', cell: (x) => (x.objectTypeId === null ? '—' : lookup?.typeName(x.objectTypeId, true) ?? '') },
              { id: 'ask', header: 'In Ask', cell: (x) => (x.askable ? 'Understood by name' : <span className={styles.muted}>{x.why}</span>) },
              { id: 'act', header: <span className="visually-hidden">Propose or take out</span>, align: 'end', cell: (x) => (
                <span className={styles.actions}>
                  {!x.askable || x.name === null ? null : x.proposalId === null
                    ? <Button size="sm" variant="ghost" onClick={() => setProposing({ kind: 'set', id: x.id, name: x.name! })}>Propose to the organisation</Button>
                    : <span className={styles.muted}>Proposed</span>}
                  <Button size="sm" variant="ghost" pending={removeSet.pending}
                    onClick={() => void removeSet.run({ params: { setId: x.id } }).then((r) => r.ok && say(`${x.name ?? 'The set'} is out of your model; the set itself is kept`))}>Take out</Button>
                </span>
              ) },
            ]} />
          )}
        </QueryView>
        {removeSet.error !== undefined ? <ErrorMessage error={removeSet.error} /> : null}
        <KeptFromLenses />
      </Section>
      <OwnData onShare={setSharing} />
      <SharedWithYou />
      <Learned />
      <Section title="Who has looked" description="Each time an administrator looked at your model, newest first.">
        <QueryView query={model} what="Who has looked" isEmpty={(d) => d.reads.length === 0} empty={<EmptyNote>No administrator has looked at your model.</EmptyNote>}>
          {(d) => (
            <DataTable label="Who has looked" rows={d.reads} rowKey={(r) => `${r.readAt}:${r.readByName}`} columns={[
              { id: 'who', header: 'Who', primary: true, cell: (r) => r.readByName },
              { id: 'when', header: 'When', cell: (r) => <Time value={r.readAt} /> },
            ]} />
          )}
        </QueryView>
      </Section>
      {naming !== undefined ? <NameDialog open onClose={() => setNaming(undefined)} preset={naming === 'new' ? undefined : naming} /> : null}
      {calculating !== undefined ? <CalculationDialog onClose={() => setCalculating(undefined)} preset={calculating} /> : null}
      {measuring !== undefined ? <OwnMetricDialog onClose={() => setMeasuring(undefined)} metric={measuring === 'new' ? undefined : measuring} /> : null}
      {sharing !== undefined ? <ShareDialog element={sharing} onClose={() => setSharing(undefined)} /> : null}
      {proposing !== undefined ? <ProposeDialog element={proposing} onClose={() => setProposing(undefined)} /> : null}
      {picking ? <AddSetDialog inModel={new Set((model.data?.sets ?? []).map((x) => x.objectSetId))} onClose={() => setPicking(false)} /> : null}
    </Page>
  );
}

/** A person's own model, as an administrator reads it (People): names, calculations and metrics. */
export function TheirModelTables({ model }: { model: Output<'readMemberModel'> }) {
  const { lookup } = useVocabulary();
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 5 * 60_000 });
  const metricNames: MetricNames = new Map((ontology.data?.metrics ?? []).map((m) => [m.id, m.displayName]));
  const names = { type: (id: string, plural?: boolean) => lookup?.organisationTypeName(id, plural) ?? 'records', property: (id: string) => lookup?.organisationPropertyName(id) ?? 'something you cannot see' };
  const learned = (
    <>
      <p className={styles.muted}>
        {model.learning.on ? 'Silo learns from how they work.' : 'They switched learning off.'}
        {model.learning.resetAt !== null ? <> They last reset it <Time value={model.learning.resetAt} />.</> : null}
      </p>
      {model.learning.uses.length > 0 ? <LearnedTable learning={model.learning} label="What Silo has learned from them" /> : <EmptyNote>Nothing learned from how they work.</EmptyNote>}
    </>
  );
  if (model.names.length + model.calculations.length + model.metrics.length + model.sets.length === 0) {
    return <><EmptyNote>They have not named, calculated or measured anything of their own.</EmptyNote><TheirOwnData sources={model.sources} />{learned}</>;
  }
  return (
    <>
      {model.names.length > 0 ? (
        <DataTable label="Their names" rows={model.names} rowKey={(n) => n.id} columns={[
          { id: 'theirs', header: 'The organisation calls it', primary: true, cell: (n) => namedThing(n, lookup, metricNames) ?? <span className={styles.muted}>Something you cannot see</span> },
          { id: 'yours', header: 'They call it', cell: (n) => theirWords(n) },
        ]} />
      ) : null}
      {model.calculations.length > 0 ? (
        <DataTable label="Their calculations" rows={model.calculations} rowKey={(c) => c.id} columns={[
          { id: 'name', header: 'Calculation', primary: true, cell: (c) => c.name },
          { id: 'how', header: 'Works out', cell: (c) => c.says ?? <span className={styles.muted}>On something you cannot see</span> },
        ]} />
      ) : null}
      {model.sets.length > 0 ? (
        <DataTable label="Their sets" rows={model.sets} rowKey={(x) => x.id} columns={[
          { id: 'name', header: 'Set', primary: true, cell: (x) => x.name ?? <span className={styles.muted}>A set no longer there</span> },
          { id: 'of', header: 'Of', cell: (x) => (x.objectTypeId === null ? '—' : lookup?.organisationTypeName(x.objectTypeId, true) ?? '') },
        ]} />
      ) : null}
      {model.metrics.length > 0 ? (
        <DataTable label="Their metrics" rows={model.metrics} rowKey={(m) => m.id} columns={[
          { id: 'name', header: 'Metric', primary: true, cell: (m) => m.name },
          { id: 'what', header: 'Measures', cell: (m) => (lookup?.types.has(m.objectTypeId) === true ? metricSentence(asMetric(m), names) : <span className={styles.muted}>On something you cannot see</span>) },
        ]} />
      ) : null}
      <TheirOwnData sources={model.sources} />
      {learned}
    </>
  );
}
