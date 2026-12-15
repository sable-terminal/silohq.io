'use client';

// The steps a pipeline (D235) and a notebook's transform cell (D239) apply to a table in order:
// keep rows where a condition holds, add a computed column, choose and rename columns, join
// another input, group and measure, remove duplicates, sort and keep the first rows; and the
// general steps (D319): spread a range over its periods, rank and running totals, join as of a
// time, follow links to every level, one row per item of a list, and add another input's rows; a
// plan chosen by the solver (D322); code (D323), TypeScript or Python run sealed off; and values read
// from text by Silo's AI (D383, pipelines only); and a block of the registry (ENG-622). Each step
// knows the columns it is given (stepColumns.view.ts), so a column is chosen from them; where they
// are not known yet it is typed. Conditions and expressions are CEL over the columns; the cell
// checks them, not the browser. Under each step, the columns it makes.

import { useEffect, useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button, IconButton } from '../../components/button.component.tsx';
import { Checkbox, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { columnsThrough, type Columns } from './stepColumns.view.ts';
import styles from './studio.view.module.css';
import { EmptyNote } from '../../components/states.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { ENTRY_NAMES, LANGUAGE_HINTS, LANGUAGE_NAMES, STEP_STARTERS } from '../../../../server/src/utils/codeLanguages.util.ts';

export type Step = Output<'getPipeline'>['document']['steps'][number];

export const STEP_LABEL: Record<Step['op'], string> = {
  filter: 'Keep rows where', compute: 'Add a column', select: 'Choose columns', join: 'Join', aggregate: 'Group and measure', dedupe: 'Remove duplicates', sort: 'Sort', limit: 'Keep the first',
  series: 'Spread over periods', window: 'Rank and running totals', as_of_join: 'Join as of a time', traverse: 'Follow links to every level', unnest: 'One row per item',
  union: 'Add rows from', optimise: 'Choose a plan (optimise)', code: 'Run code', extract: 'Read values from text (AI)', block: 'Use a block',
};

type Code = Extract<Step, { op: 'code' }>;

/** What a new code step starts with: main passing its rows through, in each language. */
/** Each language's first lines for a code step (utils/codeLanguages.util.ts, shared with the server's tests). */
export const CODE_START: Record<Code['language'], string> = STEP_STARTERS;
/** The languages in the order offered: the two interpreted first, then those compiled to WebAssembly (ENG-624). */
const LANGUAGE_OPTIONS = (['python', 'typescript', 'rust', 'c', 'cpp', 'go'] as const).map((value) => ({ value, label: LANGUAGE_NAMES[value] }));

export function blankStep(op: Step['op']): Step {
  switch (op) {
    case 'filter': return { op, cel: 'true' };
    case 'compute': return { op, as: 'new_column', cel: '1' };
    case 'select': return { op, columns: [{ from: '' }] };
    case 'join': return { op, input: '', on: [['', '']], kind: 'left' };
    case 'aggregate': return { op, by: [], measures: [{ as: 'count', fn: 'count' }] };
    case 'dedupe': return { op, by: [] };
    case 'sort': return { op, by: [{ column: '', direction: 'asc' }] };
    case 'limit': return { op, rows: 100 };
    case 'series': return { op, from: '', to: '', period: 'week', as: 'period' };
    case 'window': return { op, partition: [], order: [{ column: '', direction: 'asc' }], functions: [{ as: 'row_number', fn: 'row_number' }] };
    case 'as_of_join': return { op, input: '', on: [['', '']], time: ['', ''], direction: 'backward' };
    case 'traverse': return { op, input: '', node: '', parent: '', child: '', direction: 'down', maxDepth: 20 };
    case 'unnest': return { op, column: '' };
    case 'union': return { op, input: '' };
    case 'optimise': return { op, as: 'chosen', key: [], type: 'binary', objective: { sense: 'minimise', coefficient: '1' }, constraints: [], seconds: 10 };
    case 'code': return { op, language: 'python', source: CODE_START.python, seconds: 10 };
    case 'extract': return { op, from: [], fields: [{ as: 'value', type: 'string', find: '' }] };
    case 'block': return { op, block: '' };
  }
}

const list = (text: string) => text.split(',').map((x) => x.trim()).filter((x) => x !== '');

/** A text field over a structured value: what is typed stays as typed; a change from outside is taken. */
function ParsedField<T>({ label, value, format, parse, onChange, hint }: {
  label: string; value: T; format: (v: T) => string; parse: (text: string) => T; onChange: (v: T) => void; hint?: string;
}) {
  const shown = format(value);
  const [text, setText] = useState(shown);
  useEffect(() => {
    setText((now) => (format(parse(now)) === shown ? now : shown));
    // Only a change from outside resets the text.
  }, [shown]);
  return <TextField label={label} hint={hint} className={styles.mono} value={text} onChange={(e) => {
    setText(e.target.value);
    onChange(parse(e.target.value));
  }} />;
}

/** A column: chosen from those at this step when they are known, typed when they are not. */
export function ColumnField({ label, value, columns, onChange, placeholder = 'Choose a column', hint }: {
  label: string; value: string; columns: Columns; onChange: (column: string) => void; placeholder?: string; hint?: string | undefined;
}) {
  if (columns === undefined) return <TextField label={label} className={styles.mono} value={value} hint={hint} onChange={(e) => onChange(e.target.value.trim())} />;
  const options = columns.map((c) => ({ value: c, label: c }));
  if (value !== '' && !columns.includes(value)) options.unshift({ value, label: `${value} (not at this step)` });
  return <SelectField label={label} value={value} placeholder={placeholder} hint={hint} onChange={(e) => onChange(e.target.value)} options={options} />;
}

/** Several columns: ticked from those at this step, in the order ticked; typed with commas when they are not known. */
export function ColumnChecks({ legend, chosen, columns, onChange, hint }: {
  legend: string; chosen: readonly string[]; columns: Columns; onChange: (columns: string[]) => void; hint?: string;
}) {
  if (columns === undefined) {
    return <ParsedField label={legend} hint={`Separated by commas.${hint === undefined ? '' : ` ${hint}`}`} value={chosen as string[]} format={(v) => v.join(', ')} parse={list} onChange={onChange} />;
  }
  const missing = chosen.filter((c) => !columns.includes(c));
  return (
    <fieldset className={styles.fieldset}>
      <legend>{legend}</legend>
      {columns.length === 0 ? <EmptyNote>No columns at this step.</EmptyNote> : (
        <div className={styles.checks}>{columns.map((c) => (
          <Checkbox key={c} label={c} checked={chosen.includes(c)} onChange={(e) => onChange(e.target.checked ? [...chosen, c] : chosen.filter((x) => x !== c))} />
        ))}</div>
      )}
      {missing.length > 0 ? <p className={styles.muted}>Not at this step: {missing.join(', ')}.</p> : null}
      {hint !== undefined ? <p className={styles.muted}>{hint}</p> : null}
    </fieldset>
  );
}

/** Rows of a step (columns chosen, join keys, measures, sort keys): each with its fields and removed; another added. */
function Rows<T>({ legend, rows, blank, add, least = 1, most, onChange, render }: {
  legend: string; rows: readonly T[]; blank: () => T; add: string; least?: number; most?: number; onChange: (rows: T[]) => void;
  render: (row: T, set: (row: T) => void, i: number) => ReactNode;
}) {
  return (
    <fieldset className={styles.fieldset}>
      <legend>{legend}</legend>
      <ol className={styles.stepRows}>{rows.map((row, i) => (
        <li key={i} className={styles.stepRow}>
          {render(row, (next) => onChange(rows.map((x, j) => (j === i ? next : x))), i)}
          <IconButton size="sm" icon="trash" label={`Remove ${legend.toLowerCase()} ${i + 1}`} disabled={rows.length <= least} onClick={() => onChange(rows.filter((_x, j) => j !== i))} />
        </li>
      ))}</ol>
      <Button size="sm" variant="ghost" icon="plus" disabled={most !== undefined && rows.length >= most} onClick={() => onChange([...rows, blank()])}>{add}</Button>
    </fieldset>
  );
}

type Measure = Extract<Step, { op: 'aggregate' }>['measures'][number];
type Chosen = Extract<Step, { op: 'select' }>['columns'][number];
const FNS: { value: Measure['fn']; label: string }[] = [
  { value: 'count', label: 'Count' }, { value: 'count_distinct', label: 'Distinct values' }, { value: 'sum', label: 'Total' },
  { value: 'avg', label: 'Average' }, { value: 'min', label: 'Lowest' }, { value: 'max', label: 'Highest' },
];
/** The name a measure is given until its author names it: count, or the function and its column. */
const measureName = (m: Pick<Measure, 'fn' | 'column'>) => (m.column === undefined ? m.fn : `${m.fn}_${m.column}`).slice(0, 63);
/** A measure changed: its name follows while it is still the name it was given. */
function remeasured(was: Measure, next: Pick<Measure, 'fn' | 'column'>): Measure {
  const named = was.as !== measureName(was) && !/^measure_\d+$/.test(was.as);
  return { as: named ? was.as : measureName(next), fn: next.fn, ...(next.column === undefined ? {} : { column: next.column }) };
}

type WindowFunction = Extract<Step, { op: 'window' }>['functions'][number];
const WINDOW_FNS: { value: WindowFunction['fn']; label: string }[] = [
  { value: 'row_number', label: 'Row number' }, { value: 'rank', label: 'Rank' }, { value: 'dense_rank', label: 'Rank without gaps' },
  { value: 'running_count', label: 'Running count' }, { value: 'running_sum', label: 'Running total' }, { value: 'lag', label: 'Value rows before' },
  { value: 'lead', label: 'Value rows after' }, { value: 'moving_sum', label: 'Moving total' }, { value: 'moving_avg', label: 'Moving average' },
  { value: 'first', label: 'First in the group' }, { value: 'last', label: 'Last in the group' },
];
/** A window function changed to another: the fields the new one needs, kept from the old where they carry over. */
function rewindowed(was: WindowFunction, fn: WindowFunction['fn']): WindowFunction {
  const column = 'column' in was ? was.column : '';
  switch (fn) {
    case 'row_number': case 'rank': case 'dense_rank': case 'running_count': return { as: was.as, fn };
    case 'lag': case 'lead': return { as: was.as, fn, column, offset: 'offset' in was ? was.offset : 1 };
    case 'moving_sum': case 'moving_avg': return { as: was.as, fn, column, rows: 'rows' in was ? was.rows : 3 };
    case 'running_sum': case 'first': case 'last': return { as: was.as, fn, column };
  }
}
const PERIOD_OPTIONS = [
  { value: 'day', label: 'Days' }, { value: 'week', label: 'Weeks (from Monday)' }, { value: 'month', label: 'Months' },
  { value: 'quarter', label: 'Quarters' }, { value: 'year', label: 'Years' },
];

const overColumns = (columns: Columns, example: string) => (columns === undefined || columns.length === 0
  ? `CEL over the columns, such as ${example}.`
  : `CEL over the columns: ${columns.join(', ')}.`);

export function StepEditor({ step, inputs, columns, inputColumns, onChange }: {
  step: Step; inputs: readonly string[];
  /** The columns this step is given; undefined while they are not known. */
  columns: Columns;
  inputColumns: (input: string) => Columns;
  onChange: (s: Step) => void;
}) {
  switch (step.op) {
    case 'filter':
      return <TextField label="Condition" className={styles.mono} value={step.cel} hint={overColumns(columns, "pressure > 4 && site == 'North'")} onChange={(e) => onChange({ ...step, cel: e.target.value })} />;
    case 'compute':
      return (
        <div className={styles.fields}>
          <TextField label="Column" className={styles.mono} value={step.as} onChange={(e) => onChange({ ...step, as: e.target.value })} />
          <TextField label="Expression" className={styles.mono} value={step.cel} hint={overColumns(columns, 'price * quantity')} onChange={(e) => onChange({ ...step, cel: e.target.value })} />
        </div>
      );
    case 'select':
      return (
        <Rows legend="Columns, in order" rows={step.columns} add="Add a column" blank={(): Chosen => ({ from: '' })} onChange={(cs) => onChange({ ...step, columns: cs })}
          render={(c, set, i) => (
            <>
              <ColumnField label={`Column ${i + 1}`} value={c.from} columns={columns} onChange={(from) => set({ ...c, from })} />
              <TextField label={`Column ${i + 1} called`} className={styles.mono} value={c.as ?? ''} placeholder={c.from === '' ? 'as it is' : c.from}
                onChange={(e) => {
                  const as = e.target.value.trim();
                  set(as === '' ? { from: c.from } : { ...c, as });
                }} />
            </>
          )} />
      );
    case 'join':
      return (
        <div className={styles.stackTight}>
          <div className={styles.fields}>
            <SelectField label="With" value={step.input} placeholder="Choose an input" onChange={(e) => onChange({ ...step, input: e.target.value })}
              options={inputs.map((i) => ({ value: i, label: i }))} hint={inputs.length === 0 ? 'Add another input to join it.' : undefined} />
            <SelectField label="Rows without a match" value={step.kind} onChange={(e) => onChange({ ...step, kind: e.target.value as 'inner' | 'left' })}
              options={[{ value: 'left', label: 'Kept' }, { value: 'inner', label: 'Dropped' }]} />
          </div>
          <Rows legend="Where" rows={step.on} add="Add a pair of columns" blank={() => ['', ''] as [string, string]} onChange={(on) => onChange({ ...step, on })}
            render={([a, b], set, i) => (
              <>
                <ColumnField label={`This column ${i + 1}`} value={a} columns={columns} onChange={(x) => set([x, b])} />
                <span className={styles.equals} aria-hidden="true">=</span>
                <ColumnField label={`Its column ${i + 1}`} value={b} columns={step.input === '' ? undefined : inputColumns(step.input)} onChange={(x) => set([a, x])} />
              </>
            )} />
        </div>
      );
    case 'aggregate':
      return (
        <div className={styles.stackTight}>
          <ColumnChecks legend="Group by" chosen={step.by} columns={columns} onChange={(by) => onChange({ ...step, by })} hint="None ticked makes one row of them all." />
          <Rows legend="Measures" rows={step.measures} add="Add a measure" onChange={(measures) => onChange({ ...step, measures })}
            blank={(): Measure => ({ as: `measure_${step.measures.length + 1}`, fn: 'count' })}
            render={(m, set, i) => (
              <>
                <TextField label={`Measure ${i + 1} name`} className={styles.mono} value={m.as} onChange={(e) => set({ ...m, as: e.target.value.trim() })} />
                <SelectField label={`Measure ${i + 1}`} value={m.fn} options={FNS}
                  onChange={(e) => set(remeasured(m, { fn: e.target.value as Measure['fn'], column: m.column }))} />
                <ColumnField label={`Measure ${i + 1} of`} value={m.column ?? ''} columns={columns} placeholder={m.fn === 'count' ? 'Every row' : 'Choose a column'}
                  onChange={(column) => set(remeasured(m, { fn: m.fn, column: column === '' ? undefined : column }))} />
              </>
            )} />
        </div>
      );
    case 'dedupe':
      return (
        <div className={styles.stackTight}>
          <ColumnChecks legend="On columns" chosen={step.by} columns={columns} onChange={(by) => onChange({ ...step, by })} hint="None ticked compares whole rows." />
          {step.by.length > 0 ? (
            <Checkbox label="Keep every row where these are empty" hint="Rows with no value to compare, such as emails with no order number, are each kept, not taken for one another."
              checked={step.keepEmpty === true} onChange={(e) => onChange(e.target.checked ? { ...step, keepEmpty: true } : { op: 'dedupe', by: step.by })} />
          ) : null}
        </div>
      );
    case 'sort':
      return (
        <Rows legend="By" rows={step.by} add="Add a column to sort by" blank={() => ({ column: '', direction: 'asc' as const })} onChange={(by) => onChange({ ...step, by })}
          render={(b, set, i) => (
            <>
              <ColumnField label={`Sort ${i + 1} by`} value={b.column} columns={columns} onChange={(column) => set({ ...b, column })} />
              <SelectField label={`Sort ${i + 1} order`} value={b.direction} onChange={(e) => set({ ...b, direction: e.target.value as 'asc' | 'desc' })}
                options={[{ value: 'asc', label: 'Lowest first' }, { value: 'desc', label: 'Highest first' }]} />
            </>
          )} />
      );
    case 'limit':
      return <TextField label="Rows" type="number" min={1} value={step.rows} onChange={(e) => onChange({ ...step, rows: Math.max(1, Number(e.target.value) || 1) })} />;
    case 'series':
      return (
        <div className={styles.fields}>
          <TextField label="From" className={styles.mono} value={step.from} hint="A date column, or CEL such as date('2027-01-01')." onChange={(e) => onChange({ ...step, from: e.target.value.trim() })} />
          <TextField label="To" className={styles.mono} value={step.to} hint="A date column, or CEL. Both ends are included." onChange={(e) => onChange({ ...step, to: e.target.value.trim() })} />
          <SelectField label="Periods" value={step.period} options={PERIOD_OPTIONS} onChange={(e) => onChange({ ...step, period: e.target.value as typeof step.period })} />
          <TextField label="Period column" className={styles.mono} value={step.as} hint="Each period's first day." onChange={(e) => onChange({ ...step, as: e.target.value.trim() })} />
        </div>
      );
    case 'window':
      return (
        <div className={styles.stackTight}>
          <ColumnChecks legend="Within each" chosen={step.partition} columns={columns} onChange={(partition) => onChange({ ...step, partition })} hint="None ticked treats all rows as one group." />
          <Rows legend="In the order of" rows={step.order} least={0} add="Add a column to order by" blank={() => ({ column: '', direction: 'asc' as const })} onChange={(order) => onChange({ ...step, order })}
            render={(o, set, i) => (
              <>
                <ColumnField label={`Order ${i + 1} by`} value={o.column} columns={columns} onChange={(column) => set({ ...o, column })} />
                <SelectField label={`Order ${i + 1}`} value={o.direction} onChange={(e) => set({ ...o, direction: e.target.value as 'asc' | 'desc' })}
                  options={[{ value: 'asc', label: 'Lowest first' }, { value: 'desc', label: 'Highest first' }]} />
              </>
            )} />
          <Rows legend="Results" rows={step.functions} add="Add a result" onChange={(functions) => onChange({ ...step, functions })}
            blank={(): WindowFunction => ({ as: `result_${step.functions.length + 1}`, fn: 'row_number' })}
            render={(f, set, i) => (
              <>
                <TextField label={`Result ${i + 1} name`} className={styles.mono} value={f.as} onChange={(e) => set({ ...f, as: e.target.value.trim() })} />
                <SelectField label={`Result ${i + 1}`} value={f.fn} options={WINDOW_FNS} onChange={(e) => set(rewindowed(f, e.target.value as WindowFunction['fn']))} />
                {'column' in f ? <ColumnField label={`Result ${i + 1} of`} value={f.column} columns={columns} onChange={(column) => set({ ...f, column })} /> : null}
                {'offset' in f ? <TextField label="Rows away" type="number" min={1} value={f.offset} onChange={(e) => set({ ...f, offset: Math.max(1, Number(e.target.value) || 1) })} /> : null}
                {'rows' in f ? <TextField label="Over rows" type="number" min={1} value={f.rows} onChange={(e) => set({ ...f, rows: Math.max(1, Number(e.target.value) || 1) })} /> : null}
              </>
            )} />
        </div>
      );
    case 'as_of_join': {
      const theirs = step.input === '' ? undefined : inputColumns(step.input);
      return (
        <div className={styles.stackTight}>
          <div className={styles.fields}>
            <SelectField label="With" value={step.input} placeholder="Choose an input" onChange={(e) => onChange({ ...step, input: e.target.value })}
              options={inputs.map((i) => ({ value: i, label: i }))} hint={inputs.length === 0 ? 'Add another input to join it.' : undefined} />
            <SelectField label="Its row" value={step.direction} onChange={(e) => onChange({ ...step, direction: e.target.value as 'backward' | 'forward' })}
              options={[{ value: 'backward', label: 'Latest at or before' }, { value: 'forward', label: 'Earliest at or after' }]} />
            <ColumnField label="This time" value={step.time[0]} columns={columns} onChange={(x) => onChange({ ...step, time: [x, step.time[1]] })} />
            <ColumnField label="Its time" value={step.time[1]} columns={theirs} onChange={(x) => onChange({ ...step, time: [step.time[0], x] })} />
          </div>
          <Rows legend="Where" rows={step.on} least={0} add="Add a pair of columns" blank={() => ['', ''] as [string, string]} onChange={(on) => onChange({ ...step, on })}
            render={([a, b], set, i) => (
              <>
                <ColumnField label={`This column ${i + 1}`} value={a} columns={columns} onChange={(x) => set([x, b])} />
                <span className={styles.equals} aria-hidden="true">=</span>
                <ColumnField label={`Its column ${i + 1}`} value={b} columns={theirs} onChange={(x) => set([a, x])} />
              </>
            )} />
        </div>
      );
    }
    case 'traverse': {
      const theirs = step.input === '' ? undefined : inputColumns(step.input);
      return (
        <div className={styles.fields}>
          <ColumnField label="From each" value={step.node} columns={columns} onChange={(node) => onChange({ ...step, node })} />
          <SelectField label="Links in" value={step.input} placeholder="Choose an input" onChange={(e) => onChange({ ...step, input: e.target.value })}
            options={inputs.map((i) => ({ value: i, label: i }))} hint={inputs.length === 0 ? 'Add the input that holds the links (parent, child).' : undefined} />
          <ColumnField label="Parent" value={step.parent} columns={theirs} onChange={(parent) => onChange({ ...step, parent })} />
          <ColumnField label="Child" value={step.child} columns={theirs} onChange={(child) => onChange({ ...step, child })} />
          <ColumnField label="Quantity (optional)" value={step.quantity ?? ''} columns={theirs} placeholder="None" onChange={(q) => onChange(q === '' ? (({ quantity: _q, ...rest }) => rest)(step) : { ...step, quantity: q })} />
          <SelectField label="Direction" value={step.direction} onChange={(e) => onChange({ ...step, direction: e.target.value as 'down' | 'up' })}
            options={[{ value: 'down', label: 'Down: what it is made of' }, { value: 'up', label: 'Up: where it is used' }]} />
          <TextField label="Levels" type="number" min={1} max={50} value={step.maxDepth} onChange={(e) => onChange({ ...step, maxDepth: Math.min(50, Math.max(1, Number(e.target.value) || 1)) })} />
        </div>
      );
    }
    case 'unnest':
      return (
        <div className={styles.fields}>
          <ColumnField label="List column" value={step.column} columns={columns} onChange={(column) => onChange({ ...step, column })} />
          <TextField label="Item column" className={styles.mono} value={step.as ?? ''} placeholder="Replaces the list" onChange={(e) => {
            const as = e.target.value.trim();
            onChange(as === '' ? { op: 'unnest', column: step.column } : { ...step, as });
          }} />
        </div>
      );
    case 'union':
      return <SelectField label="Rows of" value={step.input} placeholder="Choose an input" onChange={(e) => onChange({ ...step, input: e.target.value })}
        options={inputs.map((i) => ({ value: i, label: i }))} hint="Columns are matched by name; one the other lacks is left empty." />;
    case 'optimise':
      return <OptimiseEditor step={step} columns={columns} onChange={onChange} />;
    case 'code':
      return <CodeEditor step={step} columns={columns} onChange={onChange} />;
    case 'extract':
      return <ExtractEditor step={step} columns={columns} onChange={onChange} />;
    case 'block':
      return <BlockStepEditor step={step} inputs={inputs} onChange={onChange} />;
  }
}

type BlockStep = Extract<Step, { op: 'block' }>;

/** Settings typed as JSON: kept as typed, and passed on only when they read as an object. */
function JsonSettings({ value, onChange }: { value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [wrong, setWrong] = useState<string | null>(null);
  return <TextArea label="Its settings" className={styles.code} rows={6} spellCheck={false} value={text} error={wrong ?? undefined}
    hint="As JSON: the block's page lists what it takes." onChange={(e) => {
      setText(e.target.value);
      try {
        const v: unknown = JSON.parse(e.target.value === '' ? '{}' : e.target.value);
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
        setWrong(null);
        onChange(v as Record<string, unknown>);
      } catch {
        setWrong('Not yet JSON settings: { "name": value, ... }');
      }
    }} />;
}

/**
 * ENG-622: a block of the registry as a step: one that takes tables and gives a table. The table so far goes into its
 * first input; its other tables come from the pipeline's inputs; it runs under its contract, as the person.
 */
function BlockStepEditor({ step, inputs, onChange }: { step: BlockStep; inputs: readonly string[]; onChange: (s: Step) => void }) {
  const found = useQuery('searchBlocks', { query: { runnable: 'true', input: 'table', output: 'table' } });
  const usable = (found.data?.blocks ?? []).filter((b) => b.contract.inputs.length > 0 && b.contract.inputs.every((p) => p.type.kind === 'table'));
  const chosen = usable.find((b) => b.ref === step.block);
  const others = chosen?.contract.inputs.slice(1) ?? [];
  return (
    <div className={styles.stackTight}>
      <p className={styles.muted}>
        A block from the organisation&apos;s registry: one of Silo&apos;s, or one your organisation published. The rows so far go into it, and what it gives is the table from then on.
        It runs as you, held to what its contract says it takes and gives.
      </p>
      <SelectField label="Block" value={step.block} placeholder={found.status === 'loading' ? 'Finding blocks…' : 'Choose a block'}
        onChange={(e) => onChange({ op: 'block', block: e.target.value })}
        options={usable.map((b) => ({ value: b.ref, label: `${b.title} (${b.ref})` }))} hint={chosen?.purpose} />
      {others.map((p) => (
        <SelectField key={p.name} label={`Its ${p.name.replaceAll('_', ' ')} from`} value={step.inputs?.[p.name] ?? ''} placeholder="Choose an input"
          options={inputs.map((i) => ({ value: i, label: i }))} onChange={(e) => onChange({ ...step, inputs: { ...step.inputs, [p.name]: e.target.value } })} />
      ))}
      {chosen !== undefined && chosen.contract.params !== null ? <JsonSettings key={chosen.ref} value={step.params ?? {}} onChange={(params) => onChange({ ...step, params })} /> : null}
    </div>
  );
}

type Extracting = Extract<Step, { op: 'extract' }>;
type ExtractValue = Extracting['fields'][number];
const EXTRACT_TYPES: { value: ExtractValue['type']; label: string }[] = [
  { value: 'string', label: 'Text' }, { value: 'decimal', label: 'Number' }, { value: 'integer', label: 'Whole number' },
  { value: 'date', label: 'Date' }, { value: 'boolean', label: 'Yes or no' },
];

/** Values read from text (D383): the columns Silo's AI reads, and each value it fills a column with. */
function ExtractEditor({ step, columns, onChange }: { step: Extracting; columns: Columns; onChange: (s: Step) => void }) {
  // D390: the ontology's AI functions, each usable as a value: its instructions and type, kept as they are when saved.
  const ontology = useQuery('readOntology', { query: {} });
  const functions = (ontology.data?.functions ?? []).filter((f) => f.kind === 'ai' && f.status !== 'retired');
  return (
    <div className={styles.stackTight}>
      <p className={styles.muted}>
        Silo&apos;s AI reads each row&apos;s text in the columns you tick and fills a column for each value you name. Where the text does not say it, the value is left empty: it never guesses.
        It reads only systems whose super admin lets it read their text, and each read is recorded. A text it has read is never sent again. A preview reads up to 20 rows&apos; text; a run reads every row, at most 2,000 new texts a run (run it again for the rest), so keep only the rows you need before this step.
      </p>
      <ColumnChecks legend="Text to read" chosen={step.from} columns={columns} onChange={(from) => onChange({ ...step, from: from.slice(0, 5) })}
        hint="Up to five columns, such as an email's subject and body." />
      <Rows legend="Values to read" rows={step.fields} most={5} add="Add a value" onChange={(fields) => onChange({ ...step, fields })}
        blank={(): ExtractValue => ({ as: `value_${step.fields.length + 1}`, type: 'string', find: '' })}
        render={(f, set) => (
          <div className={styles.fields}>
            <TextField label="Column" className={styles.mono} value={f.as} onChange={(e) => set({ ...f, as: e.target.value.trim() })} />
            {functions.length > 0 ? (
              <SelectField label="Read as" value={f.function?.apiName ?? ''} onChange={(e) => {
                const fn = functions.find((x) => x.apiName === e.target.value);
                if (fn === undefined) {
                  const { function: _f, ...rest } = f;
                  set(rest);
                  return;
                }
                const type = EXTRACT_TYPES.find((t) => t.value === fn.version.outputType.dataType)?.value ?? 'string';
                set({ ...f, as: /^value_\d+$/.test(f.as) ? fn.apiName : f.as, type, find: fn.version.expression, function: { apiName: fn.apiName } });
              }} options={[{ value: '', label: 'What I say here' }, ...functions.map((x) => ({ value: x.apiName, label: `The AI function ${x.apiName.replaceAll('_', ' ')}` }))]} />
            ) : null}
            <SelectField label="Type" value={f.type} disabled={f.function !== undefined} onChange={(e) => set({ ...f, type: e.target.value as ExtractValue['type'] })} options={EXTRACT_TYPES} />
            <TextField label="What to read" value={f.find} placeholder="The order total in pounds" maxLength={500} disabled={f.function !== undefined}
              hint={f.function !== undefined ? 'From the AI function, as it is when the pipeline is saved.' : undefined} onChange={(e) => set({ ...f, find: e.target.value })} />
          </div>
        )} />
    </div>
  );
}

/** Code (D323): main(rows) in TypeScript, Python, Rust, C, C++ or Go (ENG-624), run in the cell's sandbox. */
function CodeEditor({ step, columns, onChange }: { step: Code; columns: Columns; onChange: (s: Step) => void }) {
  return (
    <div className={styles.stackTight}>
      <p className={styles.muted}>
        {ENTRY_NAMES[step.language]}(rows) is given this step&apos;s rows, each its column values by name, and returns the rows that go on, the same way. It runs sealed off: no files, no network, the clock fixed at the run&apos;s moment.
        {columns !== undefined && columns.length > 0 ? ` Columns: ${columns.join(', ')}.` : ''}
      </p>
      <div className={styles.fields}>
        <SelectField label="Language" value={step.language} onChange={(e) => {
          const language = e.target.value as Code['language'];
          onChange({ ...step, language, source: step.source === CODE_START[step.language] ? CODE_START[language] : step.source });
        }} options={LANGUAGE_OPTIONS} />
        <TextField label="Seconds allowed" type="number" min={1} max={60} value={step.seconds} onChange={(e) => onChange({ ...step, seconds: Math.min(60, Math.max(1, Number(e.target.value) || 10)) })} />
      </div>
      <TextArea label="Code" className={styles.code} rows={12} spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" value={step.source}
        hint={LANGUAGE_HINTS[step.language]}
        onChange={(e) => onChange({ ...step, source: e.target.value })} />
    </div>
  );
}

type Optimise = Extract<Step, { op: 'optimise' }>;
type Constraint = Optimise['constraints'][number];

/** A plan chosen by the solver (D322): what is decided, what it must meet, and what it is best at. */
function OptimiseEditor({ step, columns, onChange }: { step: Optimise; columns: Columns; onChange: (s: Step) => void }) {
  return (
    <div className={styles.stackTight}>
      <p className={styles.muted}>The solver gives each decision a value, so every constraint holds and the objective is as good as it can be. {overColumns(columns, 'score * 2')}</p>
      <div className={styles.fields}>
        <TextField label="Decision column" className={styles.mono} value={step.as} hint="Each row's decision; another column says whether the plan is optimal." onChange={(e) => onChange({ ...step, as: e.target.value.trim() })} />
        <SelectField label="Each decision is" value={step.type} onChange={(e) => {
          const type = e.target.value as Optimise['type'];
          onChange(type === 'binary' ? (({ lower: _l, upper: _u, ...rest }) => ({ ...rest, type }))(step) : { ...step, type });
        }} options={[{ value: 'binary', label: 'Yes or no' }, { value: 'integer', label: 'A whole number' }, { value: 'continuous', label: 'Any number' }]} />
        {step.type !== 'binary' ? (
          <>
            <TextField label="At least" className={styles.mono} value={step.lower ?? ''} placeholder="0" onChange={(e) => { const v = e.target.value.trim(); onChange(v === '' ? (({ lower: _l, ...rest }) => rest)(step) : { ...step, lower: v }); }} />
            <TextField label="At most" className={styles.mono} value={step.upper ?? ''} placeholder="No limit" onChange={(e) => { const v = e.target.value.trim(); onChange(v === '' ? (({ upper: _u, ...rest }) => rest)(step) : { ...step, upper: v }); }} />
          </>
        ) : null}
        <TextField label="Seconds allowed" type="number" min={1} max={60} value={step.seconds} onChange={(e) => onChange({ ...step, seconds: Math.min(60, Math.max(1, Number(e.target.value) || 10)) })} />
      </div>
      <ColumnChecks legend="One decision for each" chosen={step.key} columns={columns} onChange={(key) => onChange({ ...step, key })} hint="Rows alike in these share a decision; none ticked: each row its own." />
      <div className={styles.fields}>
        <SelectField label="Objective" value={step.objective.sense} onChange={(e) => onChange({ ...step, objective: { ...step.objective, sense: e.target.value as 'minimise' | 'maximise' } })}
          options={[{ value: 'minimise', label: 'As low as can be' }, { value: 'maximise', label: 'As high as can be' }]} />
        <TextField label="Of the total of each decision times" className={styles.mono} value={step.objective.coefficient} onChange={(e) => onChange({ ...step, objective: { ...step.objective, coefficient: e.target.value } })} />
      </div>
      <Rows legend="It must meet" rows={step.constraints} least={0} add="Add a constraint" onChange={(constraints) => onChange({ ...step, constraints })}
        blank={(): Constraint => ({ name: `rule_${step.constraints.length + 1}`, group: [], op: '<=', rhs: '1' })}
        render={(c, set, i) => (
          <>
            <TextField label={`Constraint ${i + 1}`} className={styles.mono} value={c.name} onChange={(e) => set({ ...c, name: e.target.value.trim() })} />
            <ParsedField label={`For each (${i + 1})`} hint="Columns, separated by commas; none: over all rows." value={c.group} format={(v) => v.join(', ')} parse={list} onChange={(group) => set({ ...c, group })} />
            <TextField label={`Each decision times (${i + 1})`} className={styles.mono} value={c.coefficient ?? ''} placeholder="1" onChange={(e) => { const v = e.target.value.trim(); set(v === '' ? (({ coefficient: _c, ...rest }) => rest)(c) : { ...c, coefficient: v }); }} />
            <SelectField label={`Total (${i + 1})`} value={c.op} onChange={(e) => set({ ...c, op: e.target.value as Constraint['op'] })} options={[{ value: '<=', label: 'at most' }, { value: '>=', label: 'at least' }, { value: '=', label: 'exactly' }]} />
            <TextField label={`Of (${i + 1})`} className={styles.mono} value={c.rhs} onChange={(e) => set({ ...c, rhs: e.target.value })} />
          </>
        )} />
    </div>
  );
}

/** A list of steps: each with its editor, moved and removed; and a step added at the end. */
export function Steps({ steps, inputs, start, inputColumns, onChange, without = [] }: {
  steps: readonly Step[]; inputs: readonly string[];
  /** Steps not offered here (a notebook's transform has no AI step). */
  without?: readonly Step['op'][];
  /** The columns the first step is given; undefined while they are not known. */
  start: Columns;
  inputColumns: (input: string) => Columns;
  onChange: (steps: Step[]) => void;
}) {
  const [adding, setAdding] = useState<Step['op']>('filter');
  const through = columnsThrough(start, steps, inputColumns);
  const move = (i: number, by: -1 | 1) => {
    const next = [...steps];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s!);
    onChange(next);
  };
  return (
    <div className={styles.stackTight}>
      {steps.length === 0 ? <p className={styles.muted}>No steps: the input passes through as it is.</p> : null}
      <ol className={styles.listItems}>{steps.map((s, i) => (
        <li key={i} className={styles.card} aria-label={`Step ${i + 1}: ${STEP_LABEL[s.op]}`}>
          <div className={styles.cardHead}>
            <strong>{i + 1}. {STEP_LABEL[s.op]}</strong>
            <Button size="sm" variant="ghost" icon="chevronUp" disabled={i === 0} onClick={() => move(i, -1)}>Up</Button>
            <Button size="sm" variant="ghost" icon="chevronDown" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>Down</Button>
            <Button size="sm" variant="ghost" icon="trash" onClick={() => onChange(steps.filter((_, j) => j !== i))}>Remove</Button>
          </div>
          <StepEditor step={s} inputs={inputs} columns={through[i]} inputColumns={inputColumns} onChange={(x) => onChange(steps.map((y, j) => (j === i ? x : y)))} />
          {through[i + 1] !== undefined ? <p className={styles.muted}>Makes {through[i + 1]!.length === 0 ? 'no columns' : through[i + 1]!.join(', ')}.</p> : null}
        </li>
      ))}</ol>
      <form className={styles.rowEnd} aria-label="Add a step" onSubmit={(e) => {
        e.preventDefault();
        onChange([...steps, blankStep(adding)]);
      }}>
        <SelectField label="Step" value={adding} onChange={(e) => setAdding(e.target.value as Step['op'])}
          options={(Object.keys(STEP_LABEL) as Step['op'][]).filter((o) => !without.includes(o)).map((o) => ({ value: o, label: STEP_LABEL[o] }))} />
        <Button type="submit" icon="plus">Add the step</Button>
      </form>
    </div>
  );
}
