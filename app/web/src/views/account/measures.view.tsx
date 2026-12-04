'use client';

// Your own measures (docs/siloPersonalModel.doc.md, stage 2): a calculation of your own on a kind of thing ("days late"),
// chosen from plain recipes, never written as a formula; and a metric of your own, defined as the organisation's are. Both
// are yours alone: Explore shows your calculations as columns, Ask understands them by name, and Home and Metrics show your
// metrics. Each reads only what you may see in full, and a view or answer you share carries the calculation with it, worked
// out only for someone who may see what it reads.

import { useState, type FormEvent } from 'react';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import type { Input, Output } from '../../api/client.api.ts';
import { useMutation } from '../../data/query.data.ts';
import { useVocabulary, type ObjectType, type Property } from '../../hooks/vocabulary.hook.ts';
import styles from './account.view.module.css';

export type OwnCalculation = Output<'readMyModel'>['calculations'][number];
export type OwnMetric = Output<'readMyModel'>['metrics'][number];
/** A recipe a person writes here: a set is put in their model as a set, never written as a calculation. */
type Recipe = Exclude<Input<'saveMyCalculation'>['body']['recipe'], { kind: 'in_set' }>;
type MetricDefinition = Input<'saveMyMetric'>['body']['definition'];

const DATES = new Set(['date', 'timestamp']);
const NUMBERS = new Set(['integer', 'decimal', 'money']);
const NUMERIC = new Set(['integer', 'decimal', 'money', 'duration']);
const COMPARED: Readonly<Record<string, string>> = { gt: 'more than', gte: 'at least', lt: 'less than', lte: 'at most', eq: 'equal to', ne: 'not equal to' };

/** What a recipe works out, in words: "the days from Due date to Received date". */
export function recipeWords(recipe: Input<'saveMyCalculation'>['body']['recipe'], nameOf: (identityId: string) => string): string {
  const second = (r: { b?: string | undefined; number?: number | undefined }) => (r.b !== undefined ? nameOf(r.b) : String(r.number ?? ''));
  switch (recipe.kind) {
    case 'days_between': return `the days from ${nameOf(recipe.from)} to ${nameOf(recipe.to)}`;
    case 'days_since': return `the days since ${nameOf(recipe.from)}`;
    case 'days_until': return `the days until ${nameOf(recipe.to)}`;
    case 'arithmetic': {
      const a = nameOf(recipe.a);
      const b = second(recipe);
      return recipe.op === 'add' ? `${a} plus ${b}` : recipe.op === 'subtract' ? `${a} minus ${b}` : recipe.op === 'multiply' ? `${a} times ${b}`
        : recipe.op === 'divide' ? `${a} divided by ${b}` : `${a} as a percentage of ${b}`;
    }
    case 'compare': return `whether ${nameOf(recipe.a)} is ${COMPARED[recipe.op]} ${second(recipe)}`;
    case 'in_set': return 'whether it is in the set';
  }
}

/** The recipes, as a person chooses one. */
type Way = 'days_between' | 'days_since' | 'days_until' | 'subtract' | 'add' | 'multiply' | 'divide' | 'percent' | 'compare';
const WAYS: readonly { value: Way; label: string }[] = [
  { value: 'days_between', label: 'Days from one date to another (late by, took)' },
  { value: 'days_since', label: 'Days since a date (age)' },
  { value: 'days_until', label: 'Days until a date (time left)' },
  { value: 'subtract', label: 'One number minus another (difference)' },
  { value: 'add', label: 'One number plus another' },
  { value: 'multiply', label: 'One number times another' },
  { value: 'divide', label: 'One number divided by another' },
  { value: 'percent', label: 'One number as a percentage of another' },
  { value: 'compare', label: 'Whether one is more or less than another (yes or no)' },
];

const wayOf = (r: Recipe): Way => (r.kind === 'arithmetic' ? r.op : r.kind);

/** The parts of a recipe as the form holds them. */
interface Parts { way: Way; a: string; b: string; number: string; op: string }
const partsOf = (r: Recipe | undefined): Parts => {
  if (r === undefined) return { way: 'days_between', a: '', b: '', number: '', op: 'gt' };
  switch (r.kind) {
    case 'days_between': return { way: r.kind, a: r.from, b: r.to, number: '', op: 'gt' };
    case 'days_since': return { way: r.kind, a: r.from, b: '', number: '', op: 'gt' };
    case 'days_until': return { way: r.kind, a: r.to, b: '', number: '', op: 'gt' };
    case 'arithmetic': return { way: r.op, a: r.a, b: r.b ?? '', number: r.number === undefined ? '' : String(r.number), op: 'gt' };
    case 'compare': return { way: 'compare', a: r.a, b: r.b ?? '', number: r.number === undefined ? '' : String(r.number), op: r.op };
  }
};

/** The recipe the parts make, or undefined while one is missing. */
function recipeOf(p: Parts): Recipe | undefined {
  if (p.a === '') return undefined;
  const number = p.number.trim() === '' ? undefined : Number(p.number);
  const second = p.b !== '' ? { b: p.b } : number !== undefined && Number.isFinite(number) ? { number } : undefined;
  switch (p.way) {
    case 'days_between': return p.b === '' ? undefined : { kind: 'days_between', from: p.a, to: p.b };
    case 'days_since': return { kind: 'days_since', from: p.a };
    case 'days_until': return { kind: 'days_until', to: p.a };
    case 'compare': return second === undefined ? undefined : { kind: 'compare', op: p.op as never, a: p.a, ...second };
    default: return second === undefined ? undefined : { kind: 'arithmetic', op: p.way, a: p.a, ...second };
  }
}

/** Properties a recipe may read: those the person sees in full, recorded (never one of their own calculations). */
const readable = (type: ObjectType | undefined, kinds: ReadonlySet<string>): Property[] =>
  (type?.properties ?? []).filter((p) => p.effect === 'allow' && p.yours !== true && kinds.has(p.dataType));

export interface CalculationPreset { typeId?: string | undefined; calculation?: OwnCalculation | undefined }

/**
 * Making a calculation of your own, or changing one: its kind of thing (fixed once made), its name, and what it works out,
 * chosen from plain recipes with the properties of that kind of thing you see in full.
 */
export function CalculationDialog({ onClose, preset }: { onClose: () => void; preset?: CalculationPreset | undefined }) {
  const say = useToast();
  const { data: vocabulary, lookup } = useVocabulary();
  const save = useMutation('saveMyCalculation', { invalidates: ['readMyModel', 'readVocabulary'] });
  const existing = preset?.calculation;
  const [typeId, setTypeId] = useState(existing?.objectTypeId ?? preset?.typeId ?? '');
  const [name, setName] = useState(existing?.name ?? '');
  const [parts, setParts] = useState<Parts>(partsOf(existing?.recipe as Recipe | undefined));
  const type = lookup?.types.get(typeId);
  const types = [...(vocabulary?.objectTypes ?? [])].sort((a, b) => a.pluralName.localeCompare(b.pluralName));
  const set = (change: Partial<Parts>) => setParts({ ...parts, ...change });
  const days = parts.way === 'days_between' || parts.way === 'days_since' || parts.way === 'days_until';
  // A comparison of dates compares with another date; of numbers, with another number or a number given.
  const firstKinds = days ? DATES : parts.way === 'compare' ? new Set([...DATES, ...NUMBERS]) : NUMBERS;
  const firstType = type?.properties.find((p) => p.identityId === parts.a)?.dataType;
  const secondKinds = parts.way === 'compare' && firstType !== undefined && DATES.has(firstType) ? DATES : days ? DATES : NUMBERS;
  const numberAllowed = !days && !(parts.way === 'compare' && firstType !== undefined && DATES.has(firstType));
  const recipe = recipeOf(parts);
  const options = (kinds: ReadonlySet<string>) => readable(type, kinds).map((p) => ({ value: p.identityId, label: p.displayName }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (type === undefined || recipe === undefined || name.trim() === '') return;
    const r = await save.run({ body: { objectTypeId: type.id, name: name.trim(), recipe, ...(existing === undefined ? {} : { calculationId: existing.id }) } });
    if (r.ok) {
      say(`${r.data.name} is a column of yours on ${type.pluralName} now: only you see it`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title={existing === undefined ? 'Add a calculation of your own' : `Change ${existing.name}`} busy={save.pending}
      description="Worked out for each one from what it records, for you alone: Explore shows it as a column and Ask understands it by name. It reads only what you see in full.">
      <form className={styles.enrol} onSubmit={(e) => void submit(e)} aria-label="Your calculation">
        <SelectField label="On" value={typeId} placeholder="Choose a kind of thing" disabled={existing !== undefined}
          onChange={(e) => { setTypeId(e.target.value); setParts({ ...partsOf(undefined), way: parts.way }); }}
          options={types.map((t) => ({ value: t.id, label: t.pluralName }))} hint={existing !== undefined ? 'A calculation stays on its kind of thing.' : undefined} />
        <TextField label="Its name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Days late" />
        <SelectField label="What it works out" value={parts.way} onChange={(e) => setParts({ ...parts, way: e.target.value as Way, a: '', b: '', number: '' })}
          options={WAYS.map((w) => ({ value: w.value, label: w.label }))} />
        {type !== undefined ? (
          <>
            <SelectField label={parts.way === 'days_between' ? 'From' : parts.way === 'days_since' ? 'Since' : parts.way === 'days_until' ? 'Until' : 'First'}
              value={parts.a} placeholder={days ? 'Choose a date' : 'Choose one'} onChange={(e) => set({ a: e.target.value, b: '' })} options={options(firstKinds)} />
            {parts.way === 'compare' ? (
              <SelectField label="Is" value={parts.op} onChange={(e) => set({ op: e.target.value })}
                options={Object.entries(COMPARED).map(([value, label]) => ({ value, label: DATES.has(firstType ?? '') ? label.replace('more than', 'after').replace('less than', 'before') : label }))} />
            ) : null}
            {parts.way === 'days_between' ? (
              <SelectField label="To" value={parts.b} placeholder="Choose a date" onChange={(e) => set({ b: e.target.value })} options={options(DATES)} />
            ) : null}
            {!days ? (
              <>
                <SelectField label={parts.way === 'compare' ? 'Than' : 'And'} value={parts.b} placeholder={numberAllowed ? 'A number you give' : 'Choose a date'}
                  onChange={(e) => set({ b: e.target.value })} options={options(secondKinds)} />
                {parts.b === '' && numberAllowed ? (
                  <TextField label="The number" inputMode="decimal" value={parts.number} onChange={(e) => set({ number: e.target.value })} placeholder="1.2" />
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
        {recipe !== undefined && lookup !== undefined ? (
          <p className={styles.muted} aria-live="polite">{name.trim() === '' ? 'It works out' : `${name.trim()} works out`} {recipeWords(recipe, lookup.propertyName)}.</p>
        ) : null}
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={save.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={save.pending} disabled={type === undefined || recipe === undefined || name.trim() === ''}>
            {existing === undefined ? 'Add it' : 'Save changes'}
          </Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

type Condition = { property: string; op: string; value: string };
const NO_CONDITION: Condition = { property: '', op: 'eq', value: '' };
const OPS = [
  { value: 'eq', label: 'is' }, { value: 'ne', label: 'is not' }, { value: 'gt', label: 'is over' }, { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is under' }, { value: 'lte', label: 'is at most' }, { value: 'is_null', label: 'is empty' }, { value: 'is_not_null', label: 'is filled in' },
];
type MetricCondition = MetricDefinition['where'] extends (infer C)[] | undefined ? C : never;

/** A condition as the definition keeps it: a number for a number, yes or no for a yes-or-no, else the words typed. */
function conditionOf(c: Condition, type: ObjectType | undefined): MetricCondition[] {
  if (c.property === '') return [];
  const dataType = type?.properties.find((p) => p.identityId === c.property)?.dataType ?? '';
  if (c.op === 'is_null' || c.op === 'is_not_null') return [{ propertyIdentityId: c.property, op: c.op }];
  const value = dataType === 'boolean' ? c.value === 'true' : NUMERIC.has(dataType) && Number.isFinite(Number(c.value)) ? Number(c.value) : c.value.trim();
  return [{ propertyIdentityId: c.property, op: c.op as never, value }];
}
const conditionFrom = (c: MetricCondition | undefined): Condition => (c === undefined ? NO_CONDITION
  : { property: c.propertyIdentityId, op: c.op, value: c.value === undefined ? '' : Array.isArray(c.value) ? c.value.join(', ') : String(c.value) });

function ConditionRow({ label, condition: c, onChange, type, required = false }: {
  label: string; condition: Condition; onChange: (c: Condition) => void; type: ObjectType | undefined; required?: boolean;
}) {
  const props = (type?.properties ?? []).filter((p) => p.effect === 'allow');
  const yesNo = props.find((p) => p.identityId === c.property)?.dataType === 'boolean';
  const noValue = c.op === 'is_null' || c.op === 'is_not_null';
  return (
    <fieldset className={styles.enrol}>
      <legend>{label}</legend>
      <SelectField label="Property" hideLabel value={c.property} required={required} placeholder="Choose one"
        onChange={(e) => onChange({ ...c, property: e.target.value, ...(props.find((p) => p.identityId === e.target.value)?.dataType === 'boolean' ? { op: 'eq', value: 'true' } : {}) })}
        options={props.map((p) => ({ value: p.identityId, label: p.yours === true ? `${p.displayName} (yours)` : p.displayName }))} />
      <SelectField label="Is" hideLabel value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value })} options={yesNo ? OPS.slice(0, 2) : OPS} />
      {noValue ? null : yesNo ? (
        <SelectField label="Value" hideLabel value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
      ) : <TextField label="Value" hideLabel value={c.value} required={required || c.property !== ''} maxLength={200} onChange={(e) => onChange({ ...c, value: e.target.value })} />}
    </fieldset>
  );
}

/**
 * Making a metric of your own, or changing one: defined as the organisation's are (what it is about, what it measures,
 * which of them count, its unit, which way is better, its target), over what you see, your own calculations included.
 */
export function OwnMetricDialog({ onClose, metric }: { onClose: () => void; metric?: OwnMetric | undefined }) {
  const say = useToast();
  const { data: vocabulary, lookup } = useVocabulary();
  const save = useMutation('saveMyMetric', { invalidates: ['readMyModel', 'measureOntologyMetrics'] });
  const def = metric?.definition;
  const [name, setName] = useState(metric?.name ?? '');
  const [description, setDescription] = useState(def?.description ?? '');
  const [typeId, setTypeId] = useState(metric?.objectTypeId ?? '');
  const [measure, setMeasure] = useState<MetricDefinition['measure']>(def?.measure ?? 'share');
  const [property, setProperty] = useState(def?.propertyIdentityId ?? '');
  const [share, setShare] = useState<Condition>(conditionFrom(def?.share?.[0]));
  const [where, setWhere] = useState<Condition>(conditionFrom(def?.where?.[0]));
  const [unit, setUnit] = useState<MetricDefinition['unit']>(def?.unit ?? 'percent');
  const [better, setBetter] = useState<'higher' | 'lower'>(def?.better ?? 'higher');
  const [target, setTarget] = useState(def?.target === null || def?.target === undefined ? '' : String(def.target));
  const [time, setTime] = useState(def?.timePropertyIdentityId ?? '');
  const type = lookup?.types.get(typeId);
  const types = [...(vocabulary?.objectTypes ?? [])].sort((a, b) => a.pluralName.localeCompare(b.pluralName));
  const ofProperty = measure === 'sum' || measure === 'avg' || measure === 'min' || measure === 'max';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (type === undefined || name.trim() === '') return;
    const r = await save.run({ body: {
      objectTypeId: type.id, name: name.trim(), ...(metric === undefined ? {} : { metricId: metric.id }),
      definition: {
        description: description.trim() === '' ? null : description.trim(), measure, propertyIdentityId: ofProperty && property !== '' ? property : null,
        where: conditionOf(where, type), share: measure === 'share' ? conditionOf(share, type) : [], unit, better,
        target: target.trim() === '' || !Number.isFinite(Number(target)) ? null : Number(target), timePropertyIdentityId: time === '' ? null : time,
      },
    } });
    if (r.ok) {
      say(`${r.data.name} is a metric of yours now: Home and Metrics show it to you alone, and Ask understands it by name`);
      onClose();
    }
  };
  return (
    <Dialog open onClose={onClose} title={metric === undefined ? 'Make a metric of your own' : `Change ${metric.name}`} size="lg" busy={save.pending}
      description="A figure you follow, defined once: worked out the same way every time, for you alone. It can use your own calculations.">
      <form className={styles.enrol} onSubmit={(e) => void submit(e)} aria-label="Your metric">
        <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Late delivery share" autoFocus />
        <TextArea label="What it is for (optional)" rows={2} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
        <SelectField label="It is about" value={typeId} placeholder="Choose a kind of thing" disabled={metric !== undefined}
          onChange={(e) => { setTypeId(e.target.value); setProperty(''); setShare(NO_CONDITION); setWhere(NO_CONDITION); setTime(''); }}
          options={types.map((t) => ({ value: t.id, label: t.pluralName }))} />
        <SelectField label="It measures" value={measure}
          onChange={(e) => { const next = e.target.value as typeof measure; setMeasure(next); if (next === 'share') setUnit('percent'); else if (unit === 'percent' && next !== 'avg') setUnit('number'); }}
          options={[{ value: 'share', label: 'The share of them where…' }, { value: 'count', label: 'How many there are' }, { value: 'sum', label: 'The total of a property' },
            { value: 'avg', label: 'The average of a property' }, { value: 'min', label: 'The lowest of a property' }, { value: 'max', label: 'The highest of a property' }]} />
        {ofProperty ? (
          <SelectField label="Of" required value={property} onChange={(e) => setProperty(e.target.value)} placeholder="Choose a number"
            options={(type?.properties ?? []).filter((p) => p.effect === 'allow' && NUMERIC.has(p.dataType))
              .map((p) => ({ value: p.identityId, label: p.yours === true ? `${p.displayName} (yours)` : p.displayName }))} />
        ) : null}
        {measure === 'share' ? <ConditionRow label="Counting those where" condition={share} onChange={setShare} type={type} required /> : null}
        <ConditionRow label="Only those where (optional)" condition={where} onChange={setWhere} type={type} />
        <SelectField label="Its unit" value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}
          options={(measure === 'share' || measure === 'avg' ? [{ value: 'percent', label: 'A percentage' }] : []).concat([
            { value: 'count', label: 'A count' }, { value: 'number', label: 'A number' }, { value: 'money', label: 'Money' }, { value: 'days', label: 'Days' }])} />
        <SelectField label="Better when it is" value={better} onChange={(e) => setBetter(e.target.value as typeof better)}
          options={[{ value: 'higher', label: 'Higher' }, { value: 'lower', label: 'Lower' }]} />
        <TextField label="Target (optional)" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)}
          hint={unit === 'percent' ? 'As a percentage: 95 for 95%.' : 'In its unit.'} />
        <SelectField label="Followed over time by (optional)" value={time} onChange={(e) => setTime(e.target.value)} placeholder="Its usual date"
          options={(type?.properties ?? []).filter((p) => p.effect === 'allow' && p.yours !== true && DATES.has(p.dataType)).map((p) => ({ value: p.identityId, label: p.displayName }))} />
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={save.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={save.pending}
            disabled={name.trim() === '' || type === undefined || (measure === 'share' && share.property === '') || (ofProperty && property === '')}>
            {metric === undefined ? 'Make it' : 'Save changes'}
          </Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
