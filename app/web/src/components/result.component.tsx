'use client';

// A result page as a table: objects with the properties selected, the first linking to the
// object's view; or groups with their measures. A value the person may not see says so; one the
// systems disagree on is never resolved here (spec 23.5). A selection made in another
// representation lands on its row (31.5): marked, and scrolled to.

import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import type { Output } from '../api/client.api.ts';
import { useVocabulary } from '../hooks/vocabulary.hook.ts';
import { objectHref } from '../navigation/links.navigation.ts';
import { columnValue, heldText, type DataType } from '../utils/value.util.ts';
import { measureText } from '../results/money.result.ts';
import { humanise } from '../utils/format.util.ts';
import { EmptyState } from './states.component.tsx';
import { Button } from './button.component.tsx';
import { Menu } from './menu.component.tsx';
import { sortRows } from '../utils/rows.util.ts';
import styles from './result.component.module.css';

export type ResultPage = Output<'readResultPage'>;
/** A row's own object (a row of a list across a link is two objects, and is not one to change). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type ResultColumn = Output<'readResult'>['columns'][number];

/**
 * D420: a table worked on by hand where it is kept (what Ask made): which columns show and in what order, and its sort,
 * kept by the page as a version. A sort orders the rows only where the whole answer is on the page: one page of many
 * sorted would mislead, so there the person is told to ask for it sorted.
 */
export interface TableChoice {
  columns: readonly string[] | null;
  sort: { column: string; direction: 'asc' | 'desc' } | null;
  /** The whole answer is on this page. */
  whole: boolean;
  /** Its pages, to say why a sort is not offered. */
  pages: number;
  onColumns?: ((columns: string[] | null) => void) | undefined;
  onSort?: ((sort: { column: string; direction: 'asc' | 'desc' } | null) => void) | undefined;
}

/** The columns shown, in the order chosen, of those the answer has; a first column that opens the object always shown. */
function shownColumns(all: readonly string[], choice: TableChoice | undefined, keepFirst: boolean): string[] {
  if (choice?.columns == null) return [...all];
  const picked = choice.columns.filter((c) => all.includes(c));
  const shown = keepFirst && all[0] !== undefined && !picked.includes(all[0]) ? [all[0], ...picked] : picked;
  return shown.length === 0 ? [...all] : shown;
}

/** The Columns menu and the sorting header, where the table is worked on. */
function ColumnsMenu({ all, shown, labelOf, choice, fixed }: { all: readonly string[]; shown: readonly string[]; labelOf: (c: string) => string; choice: TableChoice; fixed: string | undefined }) {
  if (choice.onColumns === undefined) return null;
  const toggle = (c: string) => {
    const next = shown.includes(c) ? shown.filter((x) => x !== c) : all.filter((x) => shown.includes(x) || x === c);
    if (next.length === 0) return;
    choice.onColumns!(next.length === all.length && next.every((x, i) => x === all[i]) ? null : next);
  };
  return (
    <div className={styles.tableTools}>
      <Menu label="Columns" align="start" items={[
        ...all.map((c) => ({ label: labelOf(c), checked: shown.includes(c), disabled: c === fixed || (shown.length === 1 && shown.includes(c)), onSelect: () => toggle(c) })),
        { separator: true as const },
        { label: 'Show every column', icon: 'eye' as const, disabled: choice.columns === null, onSelect: () => choice.onColumns!(null) },
      ]} renderTrigger={(props) => <Button {...props} size="sm" variant="ghost" icon="table" iconEnd="chevronDown">Columns{shown.length < all.length ? ` (${shown.length} of ${all.length})` : ''}</Button>} />
    </div>
  );
}

function SortHeader({ column, label, choice }: { column: string; label: string; choice: TableChoice | undefined }) {
  if (choice?.onSort === undefined) return <>{label}</>;
  const current = choice.sort?.column === column ? choice.sort.direction : undefined;
  const next = current === undefined ? { column, direction: 'asc' as const } : current === 'asc' ? { column, direction: 'desc' as const } : null;
  return (
    <button type="button" className={styles.sortButton} disabled={!choice.whole}
      title={choice.whole ? `Sort by ${label}` : `The answer runs to ${choice.pages} pages: ask Silo to sort all of it (for example, "sort it by ${label.toLowerCase()}")`}
      onClick={() => choice.onSort!(next)}>
      {label}{current === 'asc' ? ' ↑' : current === 'desc' ? ' ↓' : ''}
    </button>
  );
}
const ariaSort = (choice: TableChoice | undefined, column: string) =>
  choice?.sort?.column !== column ? undefined : choice.sort.direction === 'asc' ? 'ascending' as const : 'descending' as const;

/** D388: a value as shown, opening the object it names where it names one. */
function Shown({ column, value, row }: { column: { dataType?: string | undefined; references?: ResultColumn['references'] | undefined; currency?: ResultColumn['currency'] } | undefined; value: unknown; row?: Record<string, unknown> }) {
  const text = columnValue(column, value, row);
  const id = (typeof value === 'string' || typeof value === 'number') ? column?.references?.objects?.[String(value)] : undefined;
  return id !== undefined && column?.references !== undefined
    ? <Link href={objectHref({ objectTypeId: column.references.objectTypeId, objectId: id }) as never}>{text}</Link> : <>{text}</>;
}

export function ResultTable({ page, label = 'Result', selected, columns: resultColumns, rowAction, choice }: {
  page: ResultPage; label?: string;
  /** D420: its columns and sort, worked on by hand where the page keeps them. */
  choice?: TableChoice | undefined;
  /** D420: what can be done with each object row (where the page offers it): its control, in a last column. */
  rowAction?: ((object: { objectTypeId: string; id: string }) => ReactNode) | undefined;
  /** The answer's columns: a value that points at another object is shown by its title (D388). */
  columns?: readonly ResultColumn[] | undefined;
  /** A selected group's key as JSON, or a selected object's id. */
  selected?: string | undefined;
}) {
  const { lookup } = useVocabulary();
  const body = useRef<HTMLTableSectionElement | null>(null);
  useEffect(() => {
    if (selected !== undefined) body.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected, page]);
  if (page.groups.length > 0) {
    const keys = Object.keys(page.groups[0]!.key);
    const measures = Object.keys(page.groups[0]!.measures);
    const all = [...keys, ...measures];
    const shown = shownColumns(all, choice, false);
    const groups = choice?.sort != null && choice.whole && all.includes(choice.sort.column)
      ? sortRows(page.groups, (g) => (keys.includes(choice.sort!.column) ? g.key[choice.sort!.column] : g.measures[choice.sort!.column]), choice.sort.direction) : page.groups;
    return (
      <>
        {choice !== undefined ? <ColumnsMenu all={all} shown={shown} labelOf={humanise} choice={choice} fixed={undefined} /> : null}
        <div className={styles.scroll} data-result-table="">
          <table className={styles.table} aria-label={label}>
            <thead><tr>{shown.map((k) => <th key={k} scope="col" aria-sort={ariaSort(choice, k)}><SortHeader column={k} label={humanise(k)} choice={choice} /></th>)}</tr></thead>
            <tbody ref={body}>
              {groups.map((g, i) => (
                <tr key={i} aria-selected={selected !== undefined ? JSON.stringify(g.key) === selected : undefined} className={selected !== undefined && JSON.stringify(g.key) === selected ? styles.selected : undefined}>
                  {shown.map((k) => (keys.includes(k)
                    ? <td key={k}><Shown column={resultColumns?.find((c) => c.apiName === k)} value={g.key[k]} /></td>
                    : <td key={k} className={styles.number}>{measureText(g, k, 6)}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }
  if (page.objects.length === 0) return <EmptyState icon="search" title="No objects match" />;
  const first = page.objects[0]!;
  const type = lookup?.types.get(first.objectTypeId);
  const all = Object.keys(first.values);
  const columns = shownColumns(all, choice, true);
  const property = (apiName: string) => type?.properties.find((p) => p.apiName === apiName);
  // A linked record's field is named as the answer names it; one whose name the row already has, with its type (7 Dec 2026:
  // "Wo id", and a supplier's name headed "Name (linked)").
  const labelOf = (c: string) => {
    const own = property(c);
    if (own !== undefined) return own.displayName;
    const [apiName, typeId] = c.split('@') as [string, string | undefined];
    const shown = resultColumns?.find((x) => x.apiName === apiName && x.node > 0)?.displayName ?? humanise(apiName);
    const whose = typeId === undefined ? undefined : lookup?.types.get(typeId)?.displayName;
    return whose === undefined ? shown : `${shown} (${whose})`;
  };
  const objects = choice?.sort != null && choice.whole && all.includes(choice.sort.column)
    ? sortRows(page.objects, (o) => o.values[choice.sort!.column], choice.sort.direction) : page.objects;
  return (
    <>
    {choice !== undefined ? <ColumnsMenu all={all} shown={columns} labelOf={labelOf} choice={choice} fixed={all[0]} /> : null}
    <div className={styles.scroll} data-result-table="">
      <table className={styles.table} aria-label={label}>
        <thead><tr>
          {columns.map((c, i) => <th key={c} scope="col" aria-sort={ariaSort(choice, c)} className={i > 0 && ['integer', 'decimal', 'money'].includes(property(c)?.dataType ?? '') ? styles.number : undefined}><SortHeader column={c} label={labelOf(c)} choice={choice} /></th>)}
          {rowAction !== undefined ? <th scope="col"><span className={styles.muted}>Change</span></th> : null}
        </tr></thead>
        <tbody ref={body}>
          {objects.map((o) => (
            <tr key={o.id} aria-selected={selected !== undefined ? o.id === selected : undefined} className={o.id === selected ? styles.selected : undefined}>
              {columns.map((c, i) => {
                const held = o.disputed.includes(c) ? heldText(property(c)?.dataType as DataType | undefined, o.held?.[c]) : undefined;
                const text = o.disputed.includes(c)
                  ? <span className={styles.disputed} title="The systems disagree: each value is shown, none is chosen">{held ?? 'Systems disagree'}</span>
                  : o.masked.includes(c) || o.redacted.includes(c) ? <span className={styles.muted}>Not visible to you</span>
                  : i === 0 ? columnValue({ dataType: property(c)?.dataType, references: resultColumns?.find((x) => x.apiName === c)?.references }, o.values[c])
                  : <Shown column={{ dataType: property(c)?.dataType, references: resultColumns?.find((x) => x.apiName === c)?.references, currency: resultColumns?.find((x) => x.apiName === c)?.currency }} value={o.values[c]} row={o.values} />;
                return i === 0
                  ? <th key={c} scope="row"><Link href={objectHref({ objectTypeId: o.objectTypeId, objectId: o.id }) as never}>{text}</Link></th>
                  : <td key={c} className={['integer', 'decimal', 'money'].includes(property(c)?.dataType ?? '') ? styles.number : undefined}>{text}</td>;
              })}
              {rowAction !== undefined ? <td>{UUID.test(o.id) ? rowAction({ objectTypeId: o.objectTypeId, id: o.id }) : null}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}
