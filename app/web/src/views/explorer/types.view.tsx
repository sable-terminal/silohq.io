'use client';

// Object types (spec 34.1; redone by D335, Tommy chose "Catalogue + explorer"):
// - The catalogue: every type the person may see as a card (what it is, how many objects it has
//   now, whether it is merged across systems or read from one, what it links to), grouped by
//   interface, with a search.
// - A type opened: its objects under the person's filters, full width. A toolbar of filter chips
//   (+ Filter, each chip editing its filter), a search on the title, and the columns to show; a
//   dense table filling the window; choosing a row previews the object beside the list without
//   leaving it. The set is resolved by the federated engine within bounds: a result over them is
//   refused with the bound and the count stated, never shown as its first members.
// - A saved object set, run again as the person who opens it (?view=).
// What is shown lives in the address (?type=, ?f= filters, ?s= order, ?q= search, ?o= the row
// previewed, ?view=), so any of it can be linked to.

import Link from 'next/link';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, TextField } from '../../components/field.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { Popover } from '../../components/popover.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { RefusalNotice } from '../../components/refusal.component.tsx';
import { SearchInput } from '../../components/search.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { titleOf, useUnseenTypes, useVocabulary, type ObjectType, type Property, type Vocabulary } from '../../hooks/vocabulary.hook.ts';
import { useTypeSources } from '../../hooks/typeSource.hook.ts';
import { objectHref, typeHref } from '../../navigation/links.navigation.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import {
  columnsOf, countPlan, facetable, filtersFromParam, filtersToParam, LISTED, NUMERIC, objectsPlan, predicateOf, rangePlan, TEMPORAL, valuesPlan,
  type Filter, type Sort,
} from '../../utils/plan.util.ts';
import { formatValue, heldText, stateText, type ValueState } from '../../utils/value.util.ts';
import { ObjectPanel } from './object.view.tsx';
import { SetDetail } from './sets.view.tsx';
import styles from './types.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';
import { NameDialog } from '../account/model.view.tsx';
import { CalculationDialog } from '../account/measures.view.tsx';
import { useAction } from '../../hooks/action.hook.ts';
import { firstByUse, learnedOf, useCounted, useCountUse, useLearning, whyFirst, type LearnedUse } from '../../hooks/learning.hook.ts';

type Result = Extract<Output<'runStructuredPlan'>, { outcome: 'answer' }>['result'];
type ResultObject = Result['page']['objects'][number];

// ----------------------------------------------------------------------------- what a type is

/** How many objects a type has now: undefined while counting; where it cannot be said, why. */
function useCount(type: ObjectType, ontologyVersionId: string): { n: number } | { why: string } | undefined {
  const { plan, parameters } = countPlan(ontologyVersionId, type);
  const read = useQuery('runStructuredPlan', { body: { plan, parameters } }, { staleMs: 5 * 60_000 });
  if (read.data === undefined) return read.status === 'error' ? { why: 'Not counted: the count could not be read' } : undefined;
  if (read.data.outcome === 'refusal') {
    const bound = read.data.refusal.bound;
    return { why: bound === undefined ? `Not counted: ${read.data.refusal.reason}` : `Not counted: more than ${formatNumber(bound.limit)}, too many to count quickly` };
  }
  if (read.data.outcome !== 'answer') return { why: 'Not counted: a source did not answer' };
  const n = read.data.result.page.groups[0]?.measures['n'];
  return typeof n === 'number' ? { n } : { why: 'Not counted' };
}

/** The types a type links to, by their plural names. */
function linkedNames(type: ObjectType, vocabulary: Vocabulary): string[] {
  const names = new Set<string>();
  for (const l of vocabulary.linkTypes) {
    const other = l.fromTypeId === type.id ? l.toTypeId : l.toTypeId === type.id ? l.fromTypeId : undefined;
    const t = other === undefined ? undefined : vocabulary.objectTypes.find((x) => x.id === other);
    if (t !== undefined && t.id !== type.id) names.add(t.pluralName);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

// ----------------------------------------------------------------------------- the rail and the overview

/** A type's count, as its row and the rail show it. */
function CountText({ type, vocabulary }: { type: ObjectType; vocabulary: Vocabulary }) {
  const count = useCount(type, vocabulary.ontologyVersionId);
  if (count === undefined) return <span className={styles.muted}>…</span>;
  return 'n' in count ? <>{formatNumber(count.n)}</> : <span title={count.why}>—<span className={styles.hidden}> {count.why}</span></span>;
}

/**
 * Explorer's rail (the production UI, 3 Dec): every type the person may see, with how many objects each holds now, and
 * the sets of objects saved from them, so a type or a set is one click from any other.
 */
function ExplorerRail({ vocabulary, typeId, setId }: { vocabulary: Vocabulary; typeId: string | undefined; setId: string | undefined }) {
  const [filter, setFilter] = useState('');
  const sets = useQuery('listOntologyObjectSets', { query: { limit: 100 } }, { staleMs: 60_000 });
  const words = filter.toLowerCase();
  const matches = (t: ObjectType) => words === '' || `${t.displayName} ${t.pluralName} ${t.apiName} ${t.description ?? ''}`.toLowerCase().includes(words);
  // Their own model, stage 4: the types and sets they use most come first, each saying why; the rest by name.
  const { learning } = useLearning();
  const usedTypes = learnedOf(learning, 'object_type');
  const usedSets = learnedOf(learning, 'object_set');
  const typeUse = new Map(usedTypes.map((u) => [u.elementId, u]));
  const setUse = new Map(usedSets.map((u) => [u.elementId, u]));
  const types = firstByUse(vocabulary.objectTypes.filter(matches).sort((a, b) => a.pluralName.localeCompare(b.pluralName)), (t) => t.id, usedTypes);
  const saved = firstByUse((sets.data?.objectSets ?? []).filter((x) => words === '' || x.name.toLowerCase().includes(words)), (x) => x.id, usedSets);
  const firstTypes = types.filter((t) => typeUse.has(t.id)).length;
  const sources = useTypeSources(vocabulary);
  return (
    <nav className={styles.rail} aria-label="Your data">
      <div className={styles.railTop}>
        <SearchInput label="Filter the list of types and saved sets" value={filter} onChange={setFilter} delayMs={0} placeholder="Filter this list" />
      </div>
      <div className={styles.railList}>
        <h2 className={styles.railLabel}>Object types</h2>
        {firstTypes > 0 ? <p className={styles.railNote}>{firstTypes === 1 ? 'The one you use most comes first' : `The ${firstTypes} you use most come first`}. <Link href={'/account/model/' as never}>Change this</Link></p> : null}
        <ul className={styles.railItems}>
          {types.map((t) => (
            <li key={t.id}>
              <Link href={typeHref(t.id) as never} className={styles.railItem} aria-current={t.id === typeId ? 'page' : undefined}
                title={typeUse.has(t.id) ? `First: ${whyFirst(typeUse.get(t.id)!, t.pluralName)}` : undefined}>
                <span className={styles.railName}>
                  {t.pluralName}
                  {sources.sameNamed(t) ? <span className={styles.railSource}>{sources.sourcesOf(t)}</span> : null}
                </span>
                <span className={styles.railCount}><CountText type={t} vocabulary={vocabulary} /></span>
              </Link>
            </li>
          ))}
        </ul>
        {types.length === 0 ? <p className={styles.railEmpty}>No type has those words.</p> : null}
        <h2 className={styles.railLabel}>Saved sets</h2>
        {saved.length > 0 ? (
          <ul className={styles.railItems}>
            {saved.map((x) => (
              <li key={x.id}>
                <Link href={hrefWith('/explorer/types/', { set: x.id }) as never} className={styles.railItem} aria-current={x.id === setId ? 'page' : undefined}
                  title={setUse.has(x.id) ? `First: ${whyFirst(setUse.get(x.id)!, x.name)}` : undefined}>
                  <Icon name="star" size={13} /><span className={styles.railName}>{x.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className={styles.railEmpty}>{words !== '' ? 'No saved set has those words.' : 'Narrow a type and save it as a set: it is kept here.'}</p>}
      </div>
    </nav>
  );
}

/** With no type chosen: every type in one table, what it holds, where it comes from and what it links to. */
function Overview({ vocabulary }: { vocabulary: Vocabulary }) {
  // Their own model, stage 4: those they use most first, each saying why; the rest by name.
  const { learning } = useLearning();
  const sources = useTypeSources(vocabulary);
  if (vocabulary.objectTypes.length === 0) return <Start />;
  const used = learnedOf(learning, 'object_type');
  const use = new Map(used.map((u) => [u.elementId, u]));
  const rows = firstByUse([...vocabulary.objectTypes].sort((a, b) => a.pluralName.localeCompare(b.pluralName)), (t) => t.id, used);
  return (
    <DataTable label="Object types" rows={rows} rowKey={(t) => t.id} rowHref={(t) => typeHref(t.id)} columns={[
      { id: 'type', header: 'Type', primary: true, width: 'lg', cell: (t) => (
        <span className={styles.overviewName}>
          {sources.nameOf(t)}
          {use.has(t.id) ? <span className={styles.firstWhy}>First: {whyFirst(use.get(t.id)!, t.pluralName).replace(/^You/, 'you')}</span> : null}
          {t.description !== null ? <span className={styles.muted}>{t.description}</span> : null}
        </span>
      ) },
      { id: 'count', header: 'Objects', width: 'sm', align: 'end', cell: (t) => <CountText type={t} vocabulary={vocabulary} /> },
      { id: 'from', header: 'Comes from', width: 'md', cell: (t) => sources.sourcesOf(t) },
      { id: 'links', header: 'Linked to', cell: (t) => linkedNames(t, vocabulary).join(', ') || '—' },
    ]} />
  );
}

/** Object types exist, but none from systems this person has access to: why, and how to get access. */
export function UnseenTypes() {
  return (
    <EmptyState icon="lock" title="No object types you have access to yet"
      action={<LinkButton href="/connect/connections/" icon="plug">See the connections</LinkButton>}>
      Your organisation has object types, but each is read from connected systems, and you see one only once you have access to every system it comes from.
      Ask the owner of the connection, or a super admin, to give you access on the connection's Access tab.
    </EmptyState>
  );
}

/** No type the person may see yet: the page is its setup screen. */
export function Start({ title = 'No object types yet', lead }: { title?: string; lead?: string }) {
  const unseen = useUnseenTypes();
  if (unseen) return <UnseenTypes />;
  return (
    <Tutorial of="explorer.types" icon="object" title={title} ghost="cards">
      {lead ?? 'An object type is one kind of thing your systems hold: a supplier, an order, an asset. Each appears here as a card, counted, ready to browse, filter and act on.'}
    </Tutorial>
  );
}

// ----------------------------------------------------------------------------- filters

/** One property's filter: its values with their counts (under the other filters), or its range. */
function FilterEditor({ type, property, filters, ontologyVersionId, onChange }: {
  type: ObjectType; property: Property; filters: Filter[]; ontologyVersionId: string; onChange: (filters: Filter[]) => void;
}) {
  const own = filters.filter((f) => f.property === property.identityId);
  const others = filters.filter((f) => f.property !== property.identityId);
  const listed = LISTED.has(property.dataType);
  const { plan, parameters } = listed ? valuesPlan(ontologyVersionId, type, property.identityId, others) : rangePlan(ontologyVersionId, type, property.identityId, others);
  const counts = useQuery('runStructuredPlan', { body: { plan, parameters } }, { staleMs: 60_000, keepPrevious: true });
  const reply = counts.data;
  const refused = reply !== undefined && reply.outcome !== 'answer' ? (reply.outcome === 'refusal' ? reply.refusal.reason : 'counts are not available') : undefined;
  const groups = reply?.outcome === 'answer' ? reply.result.page.groups : [];
  const values = listed ? groups.filter((g) => g.key[property.apiName] !== null && g.key[property.apiName] !== undefined)
    .map((g) => ({ value: g.key[property.apiName] as string | number | boolean, n: g.measures['n'] ?? 0 })) : [];
  const range = !listed && groups[0] !== undefined ? { low: groups[0].measures['low'], high: groups[0].measures['high'], n: groups[0].measures['n'] ?? 0 } : undefined;
  const [find, setFind] = useState('');
  const shown = find === '' ? values : values.filter((v) => formatValue(property.dataType, v.value).toLowerCase().includes(find.toLowerCase()));
  const chosen = new Set(own.flatMap((f) => (f.op === 'in' ? f.values : f.op === 'eq' ? [f.value] : [])).map(String));
  const toggle = (value: string | number | boolean) => {
    const next = new Set(chosen);
    if (next.has(String(value))) next.delete(String(value));
    else next.add(String(value));
    const picked = values.map((v) => v.value).filter((v) => next.has(String(v)));
    onChange([...others, ...(picked.length === 0 ? [] : [property.dataType === 'boolean' && picked.length === 1
      ? { property: property.identityId, op: 'eq' as const, value: picked[0]! }
      : { property: property.identityId, op: 'in' as const, values: picked }])]);
  };
  const bound = (op: 'gte' | 'lte', raw: string) => {
    const rest = own.filter((f) => f.op !== op);
    if (raw === '') return onChange([...others, ...rest]);
    const value = NUMERIC.has(property.dataType) ? Number(raw) : property.dataType === 'timestamp' ? new Date(`${raw}T${op === 'gte' ? '00:00:00' : '23:59:59.999'}Z`).toISOString() : raw;
    if (typeof value === 'number' && Number.isNaN(value)) return undefined;
    return onChange([...others, ...rest, { property: property.identityId, op, value }]);
  };
  const boundOf = (op: 'gte' | 'lte') => {
    const f = own.find((x) => x.op === op);
    if (f === undefined || !('value' in f)) return '';
    return typeof f.value === 'string' && property.dataType === 'timestamp' ? f.value.slice(0, 10) : String(f.value);
  };
  return (
    <div className={styles.editor}>
      <div className={styles.editorHead}>
        <span className={styles.editorName}>{property.displayName}</span>
        {own.length > 0 ? <Button size="sm" variant="link" onClick={() => onChange(others)}>Clear</Button> : null}
      </div>
      {counts.status === 'loading' ? <Loading label="Counting" block={false} delayMs={150} /> : null}
      {counts.status === 'error' ? <ErrorMessage error={counts.error} onRetry={counts.refetch} /> : null}
      {refused !== undefined ? <p className={styles.muted}>Shown without counts: {refused}.</p> : null}
      {listed && values.length > 8 ? <SearchInput label={`Find a ${property.displayName.toLowerCase()}`} value={find} onChange={setFind} delayMs={0} /> : null}
      {listed && reply?.outcome === 'answer' ? (
        <ul className={styles.values}>
          {shown.map(({ value, n }) => (
            <li key={String(value)}>
              <label className={styles.value}>
                <input type="checkbox" checked={chosen.has(String(value))} onChange={() => toggle(value)} />
                <span className={styles.valueText}>{formatValue(property.dataType, value)}</span>{' '}
                <span className={styles.valueCount}>{formatNumber(n)}</span>
              </label>
            </li>
          ))}
          {shown.length === 0 ? <li className={styles.muted}>{values.length === 0 ? 'No values.' : 'None matches.'}</li> : null}
        </ul>
      ) : null}
      {listed && refused !== undefined && property.dataType !== 'boolean' ? (
        <label className={styles.rangeField}>Is
          <input defaultValue={[...chosen][0] ?? ''} onBlur={(e) => onChange([...others, ...(e.target.value.trim() === '' ? []
            : [{ property: property.identityId, op: 'eq' as const, value: e.target.value.trim() }])])} />
        </label>
      ) : null}
      {NUMERIC.has(property.dataType) || TEMPORAL.has(property.dataType) ? (
        <div className={styles.range}>
          {range !== undefined && range.n > 0 ? <p className={styles.muted}>From {formatValue(property.dataType, range.low)} to {formatValue(property.dataType, range.high)}</p> : null}
          <label className={styles.rangeField}>At least
            <input type={TEMPORAL.has(property.dataType) ? 'date' : 'number'} defaultValue={boundOf('gte')} onBlur={(e) => bound('gte', e.target.value)} />
          </label>
          <label className={styles.rangeField}>At most
            <input type={TEMPORAL.has(property.dataType) ? 'date' : 'number'} defaultValue={boundOf('lte')} onBlur={(e) => bound('lte', e.target.value)} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** A filter as a chip's words: "Region: north, south", "Rating ≥ 10". */
function chipText(property: Property, own: Filter[]): string {
  const parts = own.map((f) => {
    if (f.op === 'in') return f.values.map((v) => formatValue(property.dataType, v)).join(', ');
    if (f.op === 'eq') return formatValue(property.dataType, f.value);
    if (f.op === 'gte') return `≥ ${formatValue(property.dataType, f.value)}`;
    if (f.op === 'lte') return `≤ ${formatValue(property.dataType, f.value)}`;
    if (f.op === 'contains') return `contains “${String(f.value)}”`;
    return f.op.replace('_', ' ');
  });
  return `${property.displayName}: ${parts.join(' and ')}`;
}

function FilterBar({ type, filters, ontologyVersionId, onChange }: { type: ObjectType; filters: Filter[]; ontologyVersionId: string; onChange: (filters: Filter[]) => void }) {
  const properties = facetable(type);
  const [adding, setAdding] = useState<Property | undefined>();
  const used = new Set(filters.map((f) => f.property));
  return (
    <div className={styles.chips} role="group" aria-label="Filters">
      {properties.filter((p) => used.has(p.identityId)).map((p) => (
        <span key={p.identityId} className={styles.chip}>
          <Popover label={`Filter on ${p.displayName}`} align="start" renderTrigger={(props) => (
            <button {...props} type="button" className={styles.chipText}>{chipText(p, filters.filter((f) => f.property === p.identityId))}</button>
          )}>
            <FilterEditor type={type} property={p} filters={filters} ontologyVersionId={ontologyVersionId} onChange={onChange} />
          </Popover>
          <button type="button" className={styles.chipRemove} aria-label={`Remove the filter on ${p.displayName}`}
            onClick={() => onChange(filters.filter((f) => f.property !== p.identityId))}><Icon name="close" size={12} /></button>
        </span>
      ))}
      <Popover label="Add a filter" align="start" onOpenChange={(open) => { if (!open) setAdding(undefined); }} renderTrigger={(props) => (
        <Button {...props} size="sm" icon="plus" variant="ghost">Filter</Button>
      )}>
        {adding === undefined ? (
          <ul className={styles.pick} aria-label="Filter on">
            {properties.filter((p) => !used.has(p.identityId)).map((p) => (
              <li key={p.identityId}><button type="button" className={styles.pickItem} onClick={() => setAdding(p)}>{p.displayName}</button></li>
            ))}
            {properties.length === 0 ? <li className={styles.muted}>No property of this type can be filtered by you.</li> : null}
          </ul>
        ) : <FilterEditor type={type} property={adding} filters={filters} ontologyVersionId={ontologyVersionId} onChange={onChange} />}
      </Popover>
      {filters.length > 0 ? <Button size="sm" variant="link" onClick={() => onChange([])}>Clear all</Button> : null}
    </div>
  );
}

// ----------------------------------------------------------------------------- columns

const HIDDEN_KEY = (typeId: string) => `silo.types.hidden.${typeId}`;

/** The columns this person hides for a type, kept in this browser (a convenience only). */
function useHidden(typeId: string): [Set<string>, (next: Set<string>) => void] {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => {
    try {
      const kept = window.localStorage.getItem(HIDDEN_KEY(typeId));
      setHidden(new Set(kept === null ? [] : (JSON.parse(kept) as string[])));
    } catch {
      setHidden(new Set());
    }
  }, [typeId]);
  return [hidden, (next) => {
    setHidden(next);
    try {
      window.localStorage.setItem(HIDDEN_KEY(typeId), JSON.stringify([...next]));
    } catch {
      // A convenience only.
    }
  }];
}

function Columns({ type, hidden, onChange, usedMost }: { type: ObjectType; hidden: Set<string>; onChange: (next: Set<string>) => void; usedMost: readonly LearnedUse[] }) {
  const columns = columnsOf(type, usedMost.map((u) => u.elementId));
  const count = useCountUse();
  const used = new Map(usedMost.map((u) => [u.elementId, u]));
  return (
    <Popover label="Columns" align="end" renderTrigger={(props) => <Button {...props} size="sm" icon="table" variant="ghost">Columns</Button>}>
      <ul className={styles.pick} aria-label="Columns shown">
        {columns.map((p, i) => (
          <li key={p.identityId}>
            <label className={styles.value}>
              <input type="checkbox" checked={!hidden.has(p.identityId)} disabled={i === 0} onChange={() => {
                const next = new Set(hidden);
                if (next.has(p.identityId)) {
                  next.delete(p.identityId);
                  count({ elementKind: 'property', elementId: p.identityId, objectTypeId: type.id, how: 'shown' });
                } else next.add(p.identityId);
                onChange(next);
              }} />
              <span className={styles.valueText} title={used.has(p.identityId) ? `Shown early: ${whyFirst(used.get(p.identityId)!, p.displayName)}` : undefined}>
                {p.displayName}{p.yours === true ? ' (yours)' : used.has(p.identityId) ? ' (you use it often)' : ''}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Popover>
  );
}

// ----------------------------------------------------------------------------- the table

function ObjectTable({ result, sort, onSort, hidden, selected, onSelect }: {
  result: Result; sort: Sort | undefined; onSort: (sort: Sort) => void; hidden: Set<string>; selected: string | undefined; onSelect: (object: ResultObject) => void;
}) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [result.queryId]);
  const later = useQuery('readResultPage', index === 0 ? null : { params: { queryId: result.queryId, page: index } }, { keepPrevious: true, staleMs: 10 * 60_000 });
  const rows: ResultObject[] = index === 0 ? result.page.objects : later.data?.objects ?? [];
  const count = Math.max(1, result.page.count);
  const columns = result.columns.filter((c, i) => i === 0 || !hidden.has(c.property));
  return (
    <div className={styles.tableArea}>
      <div className={styles.tableScroll}>
        <table className={styles.table} aria-label="Objects">
          <thead>
            <tr>
              {columns.map((column) => {
                const sortable = column.effect === 'allow' && column.node === 0;
                const current = sort?.property === column.property ? sort.direction : undefined;
                return (
                  <th key={`${column.node}.${column.property}`} scope="col" aria-sort={current === 'asc' ? 'ascending' : current === 'desc' ? 'descending' : sortable ? 'none' : undefined}>
                    {sortable ? (
                      <button type="button" className={styles.sort} onClick={() => onSort({ property: column.property, direction: current === 'asc' ? 'desc' : 'asc' })}>
                        {column.displayName}<Icon name={current === 'asc' ? 'chevronUp' : current === 'desc' ? 'chevronDown' : 'arrowUpDown'} size={12} />
                      </button>
                    ) : column.displayName}
                    {column.effect !== 'allow' ? <span className={styles.effect}> ({column.effect === 'mask' ? 'masked' : 'redacted'})</span> : null}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((object) => (
              <tr key={object.id} aria-selected={selected === object.id} className={styles.row} onClick={() => onSelect(object)}>
                {columns.map((column, i) => {
                  const note = stateText(object.states[column.apiName] as ValueState | undefined);
                  // Where the systems disagree, what each holds side by side ("Echo / Echo (erp)"), so the row can be told apart;
                  // a value naming another object, by that object's title (an order's supplier: "Northgate Metals", not "s01").
                  const held = object.disputed.includes(column.apiName) ? heldText(column.dataType, object.held?.[column.apiName]) : undefined;
                  const raw = object.values[column.apiName];
                  const named = typeof raw === 'string' || typeof raw === 'number' ? column.references?.titles[String(raw)] : undefined;
                  const text = held ?? note ?? named ?? formatValue(column.dataType, raw);
                  return i === 0
                    ? (
                      <th key={column.apiName} scope="row" className={note === undefined ? undefined : styles.flagged} title={held === undefined ? undefined : 'The systems disagree: each value is shown, none is chosen'}>
                        <button type="button" className={styles.rowTitle} onClick={(e) => { e.stopPropagation(); onSelect(object); }}>{text}</button>
                      </th>
                    )
                    : <td key={column.apiName} className={[NUMERIC.has(column.dataType) ? styles.number : '', note === undefined ? '' : styles.flagged].filter(Boolean).join(' ')} title={held === undefined ? undefined : 'The systems disagree: each value is shown, none is chosen'}>{text}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && later.status !== 'loading' ? <p className={styles.empty}>No objects match.</p> : null}
        {later.status === 'error' ? <ErrorMessage error={later.error} /> : null}
      </div>
      <div className={styles.tableFoot}>
        <span className={styles.muted}>{formatNumber(result.population)} in all{result.reduced ? ' · your access shaped this result' : ''}</span>
        {count > 1 ? (
          <nav className={styles.pager} aria-label="Pages of this result">
            <IconButton label="Previous page" icon="chevronLeft" size="sm" disabled={index === 0} onClick={() => setIndex(index - 1)} />
            <span className={styles.pageOf}>{index + 1} / {count}</span>
            <IconButton label="Next page" icon="chevronRight" size="sm" disabled={index + 1 >= count} pending={later.fetching && index > 0} onClick={() => setIndex(index + 1)} />
          </nav>
        ) : null}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------- a type opened

function SaveAsSet({ type, filters, open, onClose }: { type: ObjectType; filters: Filter[]; open: boolean; onClose: () => void }) {
  const say = useToast();
  const [, set] = useParams();
  const saveSet = useMutation('saveOntologyObjectSet', { invalidates: ['listOntologyObjectSets'] });
  const saveView = useMutation('saveWorkspaceView', { invalidates: ['listWorkspaceViews'] });
  // Their own model (stage 3): a set they save is put in it, so Ask understands it by name, unless they say not.
  const addToModel = useMutation('addMySet', { invalidates: ['readMyModel', 'readVocabulary'] });
  const [inModel, setInModel] = useState(true);
  const [name, setName] = useState(`${type.pluralName}${filters.length > 0 ? ' (filtered)' : ''}`);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const made = await saveSet.run({
      body: { name: name.trim(), visibility: 'private', definition: { kind: 'filter', base: { objectTypeId: type.id }, predicate: predicateOf(type, filters) } },
    });
    if (!made.ok) return;
    const view = await saveView.run({ body: { kind: 'object_set', name: name.trim(), objectSetId: made.data.id } });
    if (!view.ok) return;
    if (inModel) {
      const added = await addToModel.run({ body: { objectSetId: made.data.id } });
      if (!added.ok) return;
    }
    say(inModel ? `Saved as “${view.data.name}”: Ask understands it by name, for you alone` : `Saved as “${view.data.name}”.`);
    onClose();
    set({ view: view.data.id, type: undefined, f: undefined, s: undefined, q: undefined, o: undefined }, { push: true });
  };
  return (
    <Dialog open={open} onClose={onClose} title="Save as a set" size="sm" busy={saveSet.pending || saveView.pending || addToModel.pending}
      description="It keeps the filters, not the objects, and is read again whenever it is opened. Private to you until you share it.">
      <form onSubmit={(e) => void submit(e)} className={styles.form}>
        <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <Checkbox label="Ask about it by name" hint={`Puts it in your model: "${name.trim() || 'it'}" in a question means these ${type.pluralName.toLowerCase()}, for you alone.`}
          checked={inModel} onChange={(e) => setInModel(e.target.checked)} />
        {saveSet.error !== undefined ? <ErrorMessage error={saveSet.error} /> : null}
        {saveView.error !== undefined ? <ErrorMessage error={saveView.error} /> : null}
        {addToModel.error !== undefined ? <ErrorMessage error={addToModel.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={saveSet.pending || saveView.pending || addToModel.pending} blocked={saveSet.blocked} disabled={name.trim() === ''}>Save</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function TypeExplorer({ type, vocabulary, filters, sort, q, selected }: {
  type: ObjectType; vocabulary: Vocabulary; filters: Filter[]; sort: Sort | undefined; q: string; selected: string | undefined;
}) {
  const [, set] = useParams();
  const [saving, setSaving] = useState(false);
  // Their own name for this kind of thing (their own model, 4 Dec 2026).
  const [naming, setNaming] = useState(false);
  // A calculation of their own on this kind of thing: a column of theirs (stage 2).
  const [calculating, setCalculating] = useState(false);
  const [hidden, setHidden] = useHidden(type.id);
  const title = titleOf(type);
  // D427: the search box finds them by anything written in them: every word, in any text of theirs you see in full.
  const searchable = type.properties.some((p) => p.effect === 'allow' && (p.dataType === 'string' || p.dataType === 'enum') && p.yours !== true);
  const applied = filters;
  // Their own model, stage 4: opening a type is learned from, and the columns they use most are shown early. The list is
  // read once what was learned is known, so it is read once.
  useCounted({ elementKind: 'object_type', elementId: type.id, how: 'opened' });
  const count = useCountUse();
  const { learning, settled } = useLearning();
  const usedMost = learnedOf(learning, 'property', type.id);
  const { plan, parameters } = objectsPlan(vocabulary.ontologyVersionId, type, applied, sort, usedMost.map((u) => u.elementId), searchable ? q : undefined);
  const run = useQuery('runStructuredPlan', settled ? { body: { plan, parameters } } : null, { keepPrevious: true, staleMs: 60_000 });
  const outcome = run.data;
  const answer = outcome?.outcome === 'answer' ? outcome.result : undefined;
  const links = linkedNames(type, vocabulary);
  const change = (next: { filters?: Filter[]; sort?: Sort | undefined; q?: string }) => {
    const f = next.filters ?? filters;
    const s = 'sort' in next ? next.sort : sort;
    // Which property they sort or filter by is learned from; never the filter's values.
    if (next.sort !== undefined) count({ elementKind: 'property', elementId: next.sort.property, objectTypeId: type.id, how: 'sorted' });
    const before = new Set(filters.map((x) => x.property));
    for (const p of new Set(f.map((x) => x.property))) {
      if (!before.has(p)) count({ elementKind: 'property', elementId: p, objectTypeId: type.id, how: 'filtered' });
    }
    set({
      f: f.length === 0 ? undefined : filtersToParam(f),
      s: s === undefined ? undefined : `${s.direction === 'desc' ? '-' : ''}${s.property}`,
      q: (next.q ?? q) === '' ? undefined : next.q ?? q,
    }, { push: next.q === undefined });
  };
  // The row previewed is in the address alone (?o=), so it survives paging and can be linked to;
  // its title is the one shown in its row when it was chosen, else read from the first page.
  const [chosenTitle, setChosenTitle] = useState<{ id: string; text: string } | undefined>();
  const titleText = (o: ResultObject | undefined): string | undefined => {
    if (o === undefined || title === undefined) return undefined;
    const held = o.disputed.includes(title.apiName) ? heldText(title.dataType, o.held?.[title.apiName]) : undefined;
    const v = o.values[title.apiName];
    return held ?? (v === null || v === undefined ? undefined : String(v));
  };
  const previewTitle = selected === undefined ? undefined
    : (chosenTitle?.id === selected ? chosenTitle.text : undefined) ?? titleText(answer?.page.objects.find((o) => o.id === selected)) ?? type.displayName;
  const sources = useTypeSources(vocabulary);
  usePageContext({
    scope: { kind: 'page', page: 'explorer' }, scopeLabel: type.pluralName,
    status: answer === undefined ? undefined : `${formatNumber(answer.population)} ${answer.population === 1 ? type.displayName.toLowerCase() : type.pluralName.toLowerCase()}`,
  });
  return (
    <Page title={type.pluralName} width="full" fill
      description={(
        <>
          <span className={styles.factFigure}>{answer === undefined ? '…' : formatNumber(answer.population)}</span>
          {` ${answer?.population === 1 ? type.displayName.toLowerCase() : type.pluralName.toLowerCase()}${applied.length > 0 || (searchable && q !== '') ? ' match' : ''}`}
          {` · ${/^(From|Merged)/.test(sources.sourcesOf(type)) ? sources.sourcesOf(type) : `From ${sources.sourcesOf(type)}`}`}
          {links.length > 0 ? ` · Linked to ${links.join(', ')}` : ''}
          {answer !== undefined && answer.coverage.unmatched > 0 ? ` · ${plural(answer.coverage.unmatched, 'record')} could not be matched across systems` : ''}
          {/* Every adaptation says why: the name is theirs, and the organisation's is beside it. */}
          {type.organisationPluralName !== undefined ? ` · Your name for ${type.organisationPluralName}` : ''}
          {type.ownData !== undefined ? ` · Your own data, from your spreadsheet ${type.ownData}: seen by you alone` : ''}
        </>
      )}
      actions={(
        <>
          <Button icon="edit" variant="ghost" onClick={() => setNaming(true)}>Call them something else</Button>
          <Button icon="plus" variant="ghost" onClick={() => setCalculating(true)}>Add a column of your own</Button>
          <Button icon="star" disabled={answer === undefined} onClick={() => setSaving(true)}>Save as a set</Button>
          <LinkButton icon="chart" href={hrefWith('/explorer/analyses/', { type: type.id, f: filters.length === 0 ? undefined : filtersToParam(filters) })}>Analyse</LinkButton>
        </>
      )}>
      <div className={styles.explorer}>
        <div className={styles.toolbar}>
          <FilterBar type={type} filters={filters} ontologyVersionId={vocabulary.ontologyVersionId} onChange={(next) => change({ filters: next })} />
          <div className={styles.toolbarEnd}>
            {searchable ? <div className={styles.search}><SearchInput label={`Search ${type.pluralName.toLowerCase()}`} value={q} onChange={(v) => change({ q: v })} placeholder={`Search everything written in ${type.pluralName.toLowerCase()}`} /></div> : null}
            <Columns type={type} hidden={hidden} onChange={setHidden} usedMost={usedMost} />
          </div>
        </div>
        <div className={[styles.work, selected !== undefined ? styles.workPreview : ''].filter(Boolean).join(' ')}>
          <section className={styles.results} aria-label={type.pluralName}>
            {run.status === 'error' && run.data === undefined ? <ErrorMessage error={run.error} onRetry={run.refetch} /> : null}
            {outcome === undefined && run.status !== 'error' ? <Loading label="Reading from the sources" /> : null}
            {outcome?.outcome === 'refusal' ? <RefusalNotice refusal={outcome.refusal} /> : null}
            {answer !== undefined ? (
              <ObjectTable result={answer} sort={sort} onSort={(s) => change({ sort: s })} hidden={hidden} selected={selected}
                onSelect={(o) => {
                  const text = titleText(o);
                  setChosenTitle(text === undefined ? undefined : { id: o.id, text });
                  set({ o: o.id === selected ? undefined : o.id });
                }} />
            ) : null}
          </section>
          {selected !== undefined ? (
            <aside className={styles.preview} aria-label={`${previewTitle}, previewed`}>
              <div className={styles.previewHead}>
                <span className={styles.cardIcon} aria-hidden="true"><Icon name="object" size={16} /></span>
                <div className={styles.previewTitle}>
                  <span className={styles.previewName}>{previewTitle}</span>
                  <span className={styles.muted}>{type.displayName}</span>
                </div>
                <LinkButton size="sm" href={objectHref({ objectTypeId: type.id, objectId: selected })} iconEnd="arrowRight">Open</LinkButton>
                <IconButton label="Close the preview" icon="close" size="sm" variant="ghost" onClick={() => set({ o: undefined })} />
              </div>
              <div className={styles.previewBody}>
                <ObjectPanel key={selected} address={{ objectTypeId: type.id, objectId: selected }} openLink={false} />
              </div>
            </aside>
          ) : null}
        </div>
      </div>
      <SaveAsSet key={JSON.stringify(filters)} type={type} filters={filters} open={saving} onClose={() => setSaving(false)} />
      {naming ? (
        <NameDialog open onClose={() => setNaming(false)}
          preset={{ typeId: type.id, ...(type.organisationName !== undefined ? { current: { name: type.displayName, pluralName: type.pluralName } } : {}) }} />
      ) : null}
      {calculating ? <CalculationDialog onClose={() => setCalculating(false)} preset={{ typeId: type.id }} /> : null}
    </Page>
  );
}

// ----------------------------------------------------------------------------- a saved set, run again

const REFUSED: Record<string, string> = {
  bound_exceeded: 'it holds more objects than the bounds allow; narrow its filters', capability_missing: 'a source it reads cannot answer it',
  unsupported: 'this kind of set cannot be run yet', invalid_manifest: 'the organisation model changed since it was saved, and it no longer fits', unavailable: 'a source it reads did not answer',
};

function SavedSet({ viewId, vocabulary }: { viewId: string; vocabulary: Vocabulary }) {
  const workspace = useWorkspace();
  const ran = useQuery('runWorkspaceView', { params: { viewId } }, { staleMs: 60_000 });
  const follows = useQuery('listFollows', {});
  const follow = useAction('followResource', { failures: 'toast',  invalidates: ['listFollows'] });
  const unfollow = useAction('unfollowResource', { failures: 'toast',  invalidates: ['listFollows'] });
  const [index, setIndex] = useState(0);
  const run = ran.data?.run;
  const page = useQuery('readResultPage', run?.outcome === 'result' ? { params: { queryId: run.resultRef, page: index } } : null, { keepPrevious: true, staleMs: 10 * 60_000 });
  const view = ran.data?.view;
  const mine = view !== undefined && view.ownerMembershipId === workspace.session.membershipId;
  const followId = follows.data?.follows.find((f) => f.resourceType === 'view' && f.resourceId === viewId)?.id;
  const titleText = (m: ResultObject) => {
    const type = vocabulary.objectTypes.find((t) => t.id === m.objectTypeId);
    const title = type === undefined ? undefined : titleOf(type);
    const value = title === undefined ? undefined : m.values[title.apiName];
    return value === undefined || value === null ? `${type?.displayName ?? 'Object'} (title not shown)` : String(value);
  };
  return (
    <Page title={view?.name ?? 'Saved object set'} width="full"
      description={view === undefined ? undefined : `${mine ? 'Your saved answer' : 'Shared with you'} · read again now, as you${run?.outcome === 'result' && run.reduced ? ' · part of it is not visible to you' : ''}`}
      actions={!mine && view?.kind === 'object_set' && follows.data !== undefined ? (
        followId === undefined
          ? <Button icon="bell" pending={follow.pending} blocked={follow.blocked} onClick={() => void follow.run({ body: { resourceType: 'view', resourceId: viewId } })}>Follow</Button>
          : <Button icon="check" pending={unfollow.pending} onClick={() => void unfollow.run({ params: { followId } })}>Following</Button>
      ) : undefined}>
      {ran.status === 'error' ? <ErrorMessage error={ran.error} onRetry={ran.refetch} /> : null}
      {ran.data === undefined && ran.status !== 'error' ? <Loading label="Running the set" /> : null}
      {follow.error !== undefined ? <ErrorMessage error={follow.error} /> : null}
      {run?.outcome === 'refused' ? <p className={styles.notice}><strong>Not shown:</strong> {REFUSED[run.reason] ?? run.reason}.</p> : null}
      {run?.outcome === 'result' ? (
        page.data === undefined ? <Loading label="Reading" block={false} /> : (
          <section className={styles.setList} aria-label={view?.name ?? 'Saved object set'}>
            <ul className={styles.hits} aria-label={view?.name}>
              {page.data.objects.map((m) => <li key={m.id}><Link href={objectHref({ objectTypeId: m.objectTypeId, objectId: m.id }) as never}>{titleText(m)}</Link></li>)}
            </ul>
            {page.data.objects.length === 0 ? <p className={styles.muted}>It holds no objects now.</p> : null}
            {page.data.count > 1 ? (
              <nav className={styles.pager} aria-label="Pages of this view">
                <IconButton label="Previous page" icon="chevronLeft" size="sm" disabled={index === 0} onClick={() => setIndex(index - 1)} />
                <span className={styles.pageOf}>{index + 1} / {page.data.count}</span>
                <IconButton label="Next page" icon="chevronRight" size="sm" disabled={index + 1 >= page.data.count} onClick={() => setIndex(index + 1)} />
              </nav>
            ) : null}
          </section>
        )
      ) : null}
    </Page>
  );
}

// ----------------------------------------------------------------------------- the page

export function ObjectTypes() {
  const vocabulary = useVocabulary();
  const [params, set] = useParams();
  const typeId = params.get('type') ?? undefined;
  const viewId = params.get('view') ?? undefined;
  const setId = params.get('set') ?? undefined;
  const filters = filtersFromParam(params.get('f'));
  const q = params.get('q') ?? '';
  const selected = params.get('o') ?? undefined;
  const sortText = params.get('s');
  const sort: Sort | undefined = sortText === null ? undefined : { property: sortText.replace(/^-/, ''), direction: sortText.startsWith('-') ? 'desc' : 'asc' };
  const v = vocabulary.data;
  const type = typeId === undefined ? undefined : v?.objectTypes.find((t) => t.id === typeId);
  // A saved set opened from the rail: what it holds now, beside the list it came from.
  const openSet = useQuery('readOntologyObjectSet', setId === undefined ? null : { params: { objectSetId: setId } });
  let main: ReactNode;
  if (v !== undefined && viewId !== undefined) main = <SavedSet viewId={viewId} vocabulary={v} />;
  else if (v !== undefined && type !== undefined) main = <TypeExplorer key={type.id} type={type} vocabulary={v} filters={filters} sort={sort} q={q} selected={selected} />;
  else main = <OverviewPage vocabulary={vocabulary} missing={typeId !== undefined && v !== undefined} />;
  if (v === undefined || v.objectTypes.length === 0) return main;
  return (
    <div className={styles.browse}>
      <ExplorerRail vocabulary={v} typeId={type?.id} setId={setId} />
      <div className={styles.browseMain}>{main}</div>
      {openSet.data !== undefined ? <SetDetail key={openSet.data.id} set={openSet.data} names={() => 'another set'} onClose={() => set({ set: undefined })} /> : null}
    </div>
  );
}

function OverviewPage({ vocabulary, missing }: { vocabulary: ReturnType<typeof useVocabulary>; missing: boolean }) {
  usePageContext({ scope: { kind: 'page', page: 'explorer' }, scopeLabel: 'Explore' });
  const none = vocabulary.data !== undefined && vocabulary.data.objectTypes.length === 0;
  return (
    <Page title="Explore your data" description="Every kind of object your systems hold, read live. Choose one to see its objects, narrow them, and open any one." width="full" fill={none}>
      {missing ? <EmptyState icon="lock" title="That type is not available to you">It may have been retired, or you may not have access to it.</EmptyState> : null}
      <QueryView query={vocabulary} what="What you may see">
        {(v) => <Overview vocabulary={v} />}
      </QueryView>
    </Page>
  );
}
