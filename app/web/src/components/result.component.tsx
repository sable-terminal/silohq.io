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
import styles from './result.component.module.css';

export type ResultPage = Output<'readResultPage'>;
/** A row's own object (a row of a list across a link is two objects, and is not one to change). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type ResultColumn = Output<'readResult'>['columns'][number];

/** D388: a value as shown, opening the object it names where it names one. */
function Shown({ column, value, row }: { column: { dataType?: string | undefined; references?: ResultColumn['references'] | undefined; currency?: ResultColumn['currency'] } | undefined; value: unknown; row?: Record<string, unknown> }) {
  const text = columnValue(column, value, row);
  const id = (typeof value === 'string' || typeof value === 'number') ? column?.references?.objects?.[String(value)] : undefined;
  return id !== undefined && column?.references !== undefined
    ? <Link href={objectHref({ objectTypeId: column.references.objectTypeId, objectId: id }) as never}>{text}</Link> : <>{text}</>;
}

export function ResultTable({ page, label = 'Result', selected, columns: resultColumns, rowAction }: {
  page: ResultPage; label?: string;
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
    return (
      <div className={styles.scroll}>
        <table className={styles.table} aria-label={label}>
          <thead><tr>{[...keys, ...measures].map((k) => <th key={k} scope="col">{humanise(k)}</th>)}</tr></thead>
          <tbody ref={body}>
            {page.groups.map((g, i) => (
              <tr key={i} aria-selected={selected !== undefined ? JSON.stringify(g.key) === selected : undefined} className={selected !== undefined && JSON.stringify(g.key) === selected ? styles.selected : undefined}>
                {keys.map((k) => <td key={k}><Shown column={resultColumns?.find((c) => c.apiName === k)} value={g.key[k]} /></td>)}
                {measures.map((m) => <td key={m} className={styles.number}>{measureText(g, m, 6)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (page.objects.length === 0) return <EmptyState icon="search" title="No objects match" />;
  const first = page.objects[0]!;
  const type = lookup?.types.get(first.objectTypeId);
  const columns = Object.keys(first.values);
  const property = (apiName: string) => type?.properties.find((p) => p.apiName === apiName);
  return (
    <div className={styles.scroll}>
      <table className={styles.table} aria-label={label}>
        <thead><tr>
          {columns.map((c, i) => <th key={c} scope="col" className={i > 0 && ['integer', 'decimal', 'money'].includes(property(c)?.dataType ?? '') ? styles.number : undefined}>{property(c)?.displayName ?? humanise(c)}</th>)}
          {rowAction !== undefined ? <th scope="col"><span className={styles.muted}>Change</span></th> : null}
        </tr></thead>
        <tbody ref={body}>
          {page.objects.map((o) => (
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
  );
}
