'use client';

// A result as chapter 31 says (31.2–31.6): one result object in three representations, Prose, View
// and Data, switched at no cost because nothing is fetched again; the View an archetype chosen by
// deterministic precedence with every other that fits offered, an override recorded with the
// result's structure (31.4, 31.9) and each person's choice of representation kept per saved view;
// the three flags in every representation; and the three moves on whatever is selected: its lineage,
// the records behind it, and acting on it. At tile size (37.6) a tile draws its archetype only where
// it is legible and meaningful, and otherwise falls back to Figure or Table and says so.

import { linksFollowed } from './links.result.ts';
import { LinkProof } from './linkProof.result.tsx';
import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Badge } from '../components/badge.component.tsx';
import { Button } from '../components/button.component.tsx';
import { Icon } from '../components/icon.component.tsx';
import { SelectField } from '../components/field.component.tsx';
import { ResultTable, type TableChoice } from '../components/result.component.tsx';
import { ErrorMessage, Loading } from '../components/states.component.tsx';
import { TabPanel, Tabs } from '../components/tabs.component.tsx';
import { useToast } from '../components/toast.component.tsx';
import { useBlocked, useData, useMutation, useQuery } from '../data/query.data.ts';
import { useVocabulary } from '../hooks/vocabulary.hook.ts';
import { objectHref } from '../navigation/links.navigation.ts';
import { hrefWith } from '../utils/href.util.ts';
import { formatDateTime, formatNumber, plural } from '../utils/format.util.ts';
import { columnValue, formatValue, type DataType } from '../utils/value.util.ts';
import {
  CompositionView, ComparisonView, countedOf, DistributionView, FigureView, GraphView, keyOfGroup, RankingView, SeriesView, type ChartProps,
} from './charts.result.tsx';
import { Narrative } from './narrative.result.tsx';
import { measureMixed, measureText } from './money.result.ts';
import { contextOf, measureName, proseOf, readFrom, type Names } from './prose.result.ts';
import {
  ARCHETYPE_LABEL, chosenOf, defaultRepresentation, shapeOf, tileArchetype, type Archetype, type Result, type Shape,
} from './structure.result.ts';
import styles from './result.result.module.css';

export type Representation = 'prose' | 'view' | 'data';
/** An archetype's name with its article, in a sentence: "a ranking". */
const articled = (label: string) => `${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label.toLowerCase()}`;
// Named as people say them, not as the spec does (the UI walkthrough: nobody asks for "prose").
const REPRESENTATIONS: { id: Representation; label: string }[] = [{ id: 'prose', label: 'Summary' }, { id: 'view', label: 'Visual' }, { id: 'data', label: 'Table' }];
export type TileFallback = { from: Archetype; to: 'figure' | 'table'; reason: 'below_minimum_size' | 'not_meaningful' };

/** Names from the reader's vocabulary and the connections they may see; "a connection" where they may not. */
export function useResultNames(): Names {
  const { lookup } = useVocabulary();
  const blocked = useBlocked('listConnections');
  const connections = useQuery('listConnections', blocked === undefined ? { query: {} } : null, { staleMs: 5 * 60_000 });
  return useMemo(() => ({
    property: (id: string) => lookup?.propertyName(id),
    type: (id: string, many?: boolean) => lookup?.typeName(id, many),
    connection: (id: string) => connections.data?.connections.find((c) => c.id === id)?.name,
    title: (id: string) => lookup?.types.get(id)?.titleProperty ?? undefined,
    link: (id: string) => lookup?.links.get(id)?.forwardName,
  }), [lookup, connections.data]);
}

function Archetypal({ archetype, ...props }: ChartProps & { archetype: Archetype }) {
  switch (archetype) {
    case 'figure': return <FigureView {...props} />;
    case 'ranking': return <RankingView {...props} />;
    case 'series': return <SeriesView {...props} />;
    case 'distribution': return <DistributionView {...props} />;
    case 'composition': return <CompositionView {...props} />;
    case 'comparison': return <ComparisonView {...props} />;
    case 'chain': case 'hierarchy': case 'network': return <GraphView {...props} archetype={archetype} />;
    case 'table': return <ResultTable page={flattenLinked({ queryId: props.result.queryId, ...props.result.page }, props.result.columns)} columns={props.result.columns} selected={props.selected} label="Result" />;
  }
}

/** The three flags (31.6), each a sign and a word, in every representation. */
function Flags({ result }: { result: Result }) {
  const disputed = Object.values(result.coverage.disputed).reduce((a, b) => a + b, 0);
  const unchecked = Object.values(result.coverage.unchecked).reduce((a, b) => a + b, 0);
  const incomplete = result.coverage.unmatched + result.coverage.excludedByDispute + unchecked;
  const served = result.lineage.find((l) => l.servedBy !== undefined)?.servedBy;
  if (disputed === 0 && incomplete === 0 && served === undefined && !result.reduced && result.branch === undefined) return null;
  return (
    <div className={styles.flags} role="list" aria-label="Flags">
      {disputed > 0 ? <span role="listitem"><Badge tone="warn" icon="warning">Disagreement: {plural(disputed, 'value')}</Badge></span> : null}
      {incomplete > 0 ? <span role="listitem"><Badge tone="info" icon="info">Incomplete: {plural(incomplete, 'value')} not counted</Badge></span> : null}
      {served !== undefined ? <span role="listitem"><Badge tone="info" icon="clock">From the {served.kind === 'index' ? 'Object Index' : 'Warehouse'}, {formatDateTime(served.asOf)}</Badge></span> : null}
      {result.reduced ? <span role="listitem"><Badge icon="lock">Some values not visible to you</Badge></span> : null}
      {result.branch !== undefined ? <span role="listitem"><Badge tone="accent" icon="branch">On a {result.branch.kind} branch</Badge></span> : null}
    </div>
  );
}

/** The three moves on a selection (31.5): where it came from, the records behind it, and acting on it. */
function Selected({ result, shape, names, selection, onClear, actions, behind }: {
  result: Result; shape: Shape; names: Names; selection: string; onClear: () => void; actions?: SelectionActions | undefined;
  behind?: ResultViewProps['behind'];
}) {
  const { lookup } = useVocabulary();
  const object = result.page.objects.find((o) => o.id === selection);
  const group = object === undefined ? result.page.groups.find((g) => keyOfGroup(g.key) === selection) : undefined;
  if (object === undefined && group === undefined) return null;
  const label = object !== undefined
    ? (result.columns[0] !== undefined ? formatValue(result.columns[0].dataType as DataType, object.values[result.columns[0].apiName]) : 'The object')
    : Object.entries(group!.key).map(([api, v]) => `${result.columns.find((c) => c.apiName === api)?.displayName ?? api}: ${v === null ? 'none' : columnValue(result.columns.find((c) => c.apiName === api), v)}`).join(', ') || 'Everything';
  // The records behind a group: its root type in Explorer, narrowed to the group's key.
  const rootType = object?.objectTypeId ?? (() => {
    const first = result.columns[0]?.property ?? result.measures.find((m) => m.property !== undefined)?.property;
    return first === undefined ? undefined : [...(lookup?.types.values() ?? [])].find((t) => t.properties.some((p) => p.identityId === first))?.id;
  })();
  const filters = group === undefined ? [] : Object.entries(group.key).flatMap(([api, v]) => {
    const column = result.columns.find((c) => c.apiName === api);
    if (column === undefined) return [];
    return [v === null || v === undefined ? { property: column.property, op: 'is_null' } : { property: column.property, op: 'eq', value: v }];
  });
  const sources = result.lineage.filter((l) => l.node === 0).flatMap((l) => l.sources.map((s) => ({ ...s, property: names.property(l.propertyIdentityId) ?? l.propertyApiName })));
  const followed = linksFollowed(result, names);
  return (
    <section className={styles.selection} aria-label="Selected">
      <div className={styles.selectionHead}>
        <strong>{label}</strong>
        <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>
      </div>
      {group !== undefined ? <span className={styles.muted}>{plural(group.objects, 'object')}{result.measures.map((m) => `; ${measureName(m, names, result.subjectTypeId).toLowerCase()} ${measureText(group, m.as)}`).join('')}</span> : null}
      {sources.length > 0 ? (
        <details>
          <summary>Where it came from</summary>
          <ul className={styles.sources}>
            {sources.slice(0, 12).map((s, i) => (
              <li key={i}>{s.property}: {names.connection(s.connectionId) ?? 'a connection'}, {s.sourceObject}.{s.fieldPath} (connector {s.connectorVersion}), read {formatDateTime(s.readAt)}{s.pushdown.aggregate ? '; computed by the system' : ''}</li>
            ))}
          </ul>
          {followed.length > 0 ? (
            <>
              <p className={styles.muted}>Links followed</p>
              <ul className={styles.sources}>{followed.map((f) => <li key={f.routeId}>{f.words}{f.aiRead === undefined ? null : <> <WrongReading patternId={f.aiRead.patternId} role={f.aiRead.role} /></>}</li>)}</ul>
              {/* Stage 8: how each link was checked, and checked again now. */}
              <LinkProof result={result} />
            </>
          ) : null}
        </details>
      ) : null}
      <div className={styles.moves}>
        {object !== undefined ? <Link href={objectHref({ objectTypeId: object.objectTypeId, objectId: object.id }) as never}>Open the object, its records and its Actions</Link> : null}
        {group !== undefined && behind === undefined && rootType !== undefined && shape.whole ? <Link href={hrefWith('/explorer/types/', { type: rootType, f: filters.length > 0 ? JSON.stringify(filters) : undefined }) as never}>Open the objects behind it</Link> : null}
        {actions?.(group !== undefined ? { group: group.key } : { object: object!.id })}
      </div>
      {group !== undefined ? behind?.(group.key) : null}
    </section>
  );
}

/**
 * ENG-788: a link used on Silo's AI's reading of its name, said to be wrong from the answer itself, in one press: the link
 * is rejected in the person's name (who may confirm the model), and answers stop using it at once. Undone on the link.
 */
function WrongReading({ patternId, role }: { patternId: string; role: string }) {
  const decide = useMutation('decideOntologyRelationship', { invalidates: ['listOntologyRelationshipQuestions', 'listOntologyRelationships', 'readOntologyRelationship'] });
  const say = useToast();
  const [done, setDone] = useState(false);
  if (done) return <span className={styles.muted}>Said to be wrong: answers no longer use it.</span>;
  return (
    <>
      <Button size="sm" variant="ghost" disabled={decide.pending} onClick={async () => {
        const r = await decide.run({ params: { patternId }, body: { decision: 'reject', reason: `Not the ${role}, as Silo's AI read it` } });
        if (!r.ok) return;
        setDone(true);
        say('The link is rejected in your name: answers stop using it now, and this answer is worked out again when asked. You can undo it on the link.');
      }}>It is not the {role}</Button>
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
    </>
  );
}

/** A page's own moves on a selection: a group's key, or an object's id. */
/** One figure over everything, nothing grouped: said in full where it is, with nothing to switch between or work on. */
export const isLoneFigure = (result: Result): boolean =>
  result.kind === 'groups' && result.page.groups.length === 1 && Object.keys(result.page.groups[0]!.key).length === 0 && result.measures.length > 0;

export type SelectionActions = (selection: { group?: Record<string, unknown>; object?: string }) => React.ReactNode;

export interface ResultViewProps {
  result: Result;
  label: string;
  /** A saved view's result: the person's choice of representation is kept for it. */
  savedViewId?: string | undefined;
  /** Drawn as a dashboard tile of this many grid cells: the View only, falling back where it must. */
  tile?: { w: number; h: number } | undefined;
  onTileFallback?: ((fallback: TileFallback) => void) | undefined;
  /** Where the full view opens, for a tile. */
  openHref?: string | undefined;
  selectionActions?: SelectionActions | undefined;
  /**
   * An author's archetype (a Studio chart, 35.5): drawn where the result's shape fits it and
   * recorded as an override of the chosen one; where it does not fit, the chosen one, saying why.
   */
  archetype?: Archetype | undefined;
  /** The representation shown first when the person has no choice kept: a chart asked for a picture. */
  representation?: Representation | undefined;
  /** A page's own reaction to a selection (a Studio chart's elementSelected): a group's key, an object's id, or none. */
  onSelect?: ((selection: { group?: Record<string, unknown>; object?: string } | undefined) => void) | undefined;
  /** D401: the records behind a figure, a group's by its key (none for one figure over everything), where the page can list them. */
  behind?: ((key: Record<string, unknown>) => React.ReactNode) | undefined;
  /** The question as the person asked it, for Silo's AI putting the answer into words. */
  question?: string | undefined;
  /** D418: the person chose another way to show it, or another representation: kept by the page (a new version of what Ask made). */
  onArchetype?: ((archetype: Archetype) => void) | undefined;
  onRepresentation?: ((representation: Representation) => void) | undefined;
  /** D420: what can be done with each object row of its table (change it through its Actions). */
  rowAction?: ((object: { objectTypeId: string; id: string }) => React.ReactNode) | undefined;
  /** D420: its table's columns and sort, worked on by hand where the page keeps them. */
  table?: Pick<TableChoice, 'columns' | 'sort' | 'onColumns' | 'onSort'> | undefined;
  /** The answer in brief, in words with where it came from: it is shown in full elsewhere (Ask's work pane beside it). */
  brief?: boolean | undefined;
}

/**
 * A list asked across a link ("what parts does Altmark supply": the supplier, and its parts' fields) drawn as one row a
 * linked record, the record's own fields repeated (2026-12-02: the table showed the supplier alone); unchanged otherwise.
 * A chain of links (equipment, its work orders, the spare part each waits for) is followed to its end, one row a path
 * (7 Dec 2026: a field two links away was never shown).
 */
type LinkedRecord = { id: string; objectTypeId: string; values: Record<string, unknown>; links?: Record<string, LinkedRecord[]> | undefined };

/** The key of a linked record's field whose name the row already holds: the field and the record's type (see linkedField). */
export const linkedKey = (apiName: string, objectTypeId: string): string => `${apiName}@${objectTypeId}`;

function pathsFrom(record: LinkedRecord, values: Record<string, unknown>, firstKey?: string): { id: string; values: Record<string, unknown> }[] {
  const keys = Object.keys(record.links ?? {}).filter((k) => (record.links![k]?.length ?? 0) > 0);
  const key = firstKey !== undefined && keys.includes(firstKey) ? firstKey : keys[0];
  if (key === undefined) return [{ id: record.id, values }];
  return record.links![key]!.flatMap((linked) => {
    const merged: Record<string, unknown> = { ...values };
    // A field whose name another on the row already has is kept under its type's id too, so its header can say whose it is.
    for (const [k, v] of Object.entries(linked.values)) merged[k in merged ? linkedKey(k, linked.objectTypeId) : k] = v;
    // The row's id: every record on its path, so two paths through the same records never share one.
    return pathsFrom(linked, merged).map((p) => ({ id: `${record.id}:${p.id}`, values: p.values }));
  });
}

function flattenLinked<P extends { objects: Result['page']['objects'] }>(page: P, columns: Result['columns']): P {
  const linkedNodes = [...new Set(columns.filter((c) => c.node > 0).map((c) => c.node))].sort((a, b) => a - b);
  if (linkedNodes.length === 0 || page.objects.length === 0) return page;
  const objects = page.objects.flatMap((o) => {
    const paths = pathsFrom(o as unknown as LinkedRecord, { ...o.values }, String(linkedNodes[0]! - 1));
    if (paths.length === 1 && paths[0]!.id === o.id) return [o];
    return paths.map((p) => ({ ...o, id: p.id, values: p.values as typeof o.values }));
  });
  return { ...page, objects };
}

export function ResultView({ result, label, savedViewId, tile, onTileFallback, openHref, selectionActions, archetype, representation: first, onSelect, behind, question, onArchetype, onRepresentation, rowAction, table, brief = false }: ResultViewProps) {
  const { api } = useData();
  const names = useResultNames();
  const group = `r${useId().replace(/[^a-zA-Z0-9]/g, '')}-`;
  const shape = useMemo(() => shapeOf(result), [result]);
  const chosen = chosenOf(shape);
  // The author's archetype stands where the shape fits it; a person may still show any that fits.
  const authored = archetype !== undefined && shape.fits.includes(archetype) ? archetype : undefined;
  const standing = authored ?? chosen;
  const [override, setOverride] = useState<Archetype | undefined>();
  const shown = override !== undefined && shape.fits.includes(override) ? override : standing;
  const [selection, setSelection] = useState<string | undefined>();
  const [index, setIndex] = useState(0);
  const preference = useQuery('readViewPreference', savedViewId !== undefined && tile === undefined ? { query: { savedViewId } } : null);
  const [representation, setRepresentation] = useState<Representation | undefined>();
  const current: Representation = representation ?? (preference.data?.preferredRepresentation as Representation | null | undefined) ?? first ?? defaultRepresentation(chosen);
  const page = useQuery('readResultPage', index > 0 ? { params: { queryId: result.queryId, page: index } } : null, { keepPrevious: true });
  const dataPage = (() => {
    const shown = index === 0 ? { queryId: result.queryId, ...result.page } : page.data;
    return shown === undefined ? undefined : flattenLinked(shown, result.columns);
  })();

  // The render record (31.4, 31.9): what was chosen and offered, once per result, with the author's
  // archetype as the override where it stands; a person's own override when made.
  const recorded = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (tile !== undefined || recorded.current === result.queryId) return;
    recorded.current = result.queryId;
    void api.call('recordRenderSelection', { body: {
      surface: 'view', resultRef: result.queryId, resultStructure: shape.structure, chosen, alternativesOffered: shape.fits.filter((a) => a !== chosen),
      ...(authored !== undefined && authored !== chosen ? { overriddenTo: authored } : {}),
    } }).catch(() => undefined);
  }, [api, result.queryId, shape, chosen, authored, tile]);
  const overrideTo = (next: Archetype) => {
    setOverride(next === standing ? undefined : next);
    onArchetype?.(next);
    if (next !== chosen && next !== standing) {
      void api.call('recordRenderSelection', { body: {
        surface: 'view', resultRef: result.queryId, resultStructure: shape.structure, chosen, alternativesOffered: shape.fits.filter((a) => a !== chosen), overriddenTo: next,
      } }).catch(() => undefined);
    }
  };
  const choose = (next: Representation) => {
    setRepresentation(next);
    onRepresentation?.(next);
    if (savedViewId !== undefined) void api.call('setViewPreference', { body: { savedViewId, preferredRepresentation: next } }).catch(() => undefined);
  };

  // A tile: the archetype where it is legible and meaningful, otherwise Figure or Table, said once.
  const atTile = tile === undefined ? undefined : tileArchetype(shape, shown, tile);
  const reported = useRef(false);
  useEffect(() => {
    if (atTile?.fallback === undefined || reported.current) return;
    reported.current = true;
    onTileFallback?.(atTile.fallback);
  }, [atTile?.fallback, onTileFallback]);

  const select = (next: string | undefined) => {
    setSelection(next);
    if (onSelect === undefined) return;
    if (next === undefined) return onSelect(undefined);
    const group = result.page.groups.find((g) => keyOfGroup(g.key) === next);
    onSelect(group !== undefined ? { group: group.key } : { object: next });
  };
  const props: ChartProps = { result, shape, names, selected: selection, onSelect: (k) => select(k === selection ? undefined : k), compact: tile !== undefined };
  // A list with nothing to draw is drawn counted by the column that tells its records apart (2026-12-02).
  const counted = useMemo(() => countedOf(result), [result]);
  if (atTile !== undefined) {
    return (
      <div className={styles.result}>
        <Flags result={result} />
        <Archetypal archetype={atTile.archetype} {...props} />
        {atTile.fallback !== undefined ? (
          <span className={styles.muted}>Shown as {ARCHETYPE_LABEL[atTile.fallback.to].toLowerCase()}: a {ARCHETYPE_LABEL[atTile.fallback.from].toLowerCase()} {atTile.fallback.reason === 'below_minimum_size' ? 'needs a larger tile' : 'is not legible at tile size'}.</span>
        ) : null}
        {openHref !== undefined ? <Link href={openHref as never} className={styles.open}>Open the full view</Link> : null}
      </div>
    );
  }

  const sentences = proseOf(result, shape, names);
  const context = contextOf(result, names);
  // One figure, nothing grouped: the figure leads, large, with what it is, and where it came from under it. A Visual
  // or a Table of one number adds nothing, so there is nothing to switch between (the UI walkthrough: "Objects is 14").
  const lone = isLoneFigure(result) ? result.measures[0]! : undefined;
  if (lone !== undefined) {
    const group = result.page.groups[0]!;
    return (
      <div className={styles.result}>
        <div className={styles.headline}>
          <span className={styles.headlineLabel}>{measureName(lone, names, result.subjectTypeId)}</span>
          <span className={styles.headlineValue}>{measureMixed(group, lone.as).length > 1 ? 'Not added' : measureText(group, lone.as)}</span>
        </div>
        <Flags result={result} />
        <div className={styles.prose}>
          {sentences.slice(0, sentences.length - context.length).map((s, i) => <p key={i}>{s}</p>)}
        </div>
        {/* D401: the records behind the figure, right under it, each opening its own page. */}
        {lone.fn !== 'count' || result.page.groups[0]!.objects <= 25 ? behind?.({}) : null}
        {context.length > 0 ? <ul className={styles.context}>{context.map((s, i) => <li key={i}>{s}</li>)}</ul> : null}
      </div>
    );
  }
  const said = sentences.slice(0, sentences.length - context.length);
  if (brief) {
    return (
      <div className={styles.result}>
        {said[0] !== undefined ? <p className={styles.lead}>{headlineOf(said[0])}</p> : null}
        {readFrom(result, names) !== undefined ? <p className={styles.muted}>{readFrom(result, names)}</p> : null}
      </div>
    );
  }
  const source = readFrom(result, names);
  return (
    <div className={styles.result}>
      {/* The answer in words leads, whichever representation is shown below it: above a table or a picture, in brief
          (ENG-859: "10 cost lines", not every one named; Summary says it whole). */}
      {current !== 'prose' && said[0] !== undefined ? <p className={styles.lead}>{headlineOf(said[0])}</p> : null}
      {/* ENG-859: the answer in one card: how it is shown at its head, where it was read at its foot. */}
      <div className={styles.card} data-showing={current}>
        <div className={styles.bar}>
          <Tabs label={`${label}: representation`} tabs={REPRESENTATIONS} current={current} onChange={choose} group={group} />
          {current === 'view' && shape.fits.length > 1 ? (
            <span className={styles.showAs}>
              <SelectField label="Show as" hideLabel value={shown} onChange={(e) => overrideTo(e.target.value as Archetype)}
                options={shape.fits.map((a) => ({ value: a, label: a === authored && a !== chosen ? `${ARCHETYPE_LABEL[a]} (the author's choice)` : ARCHETYPE_LABEL[a] }))} />
            </span>
          ) : null}
        </div>
        <Flags result={result} />
        <div className={styles.cardBody}>
          <TabPanel id={current} group={group}>
            {current === 'prose' ? (
              <div className={styles.prose}>
                {sentences.slice(0, sentences.length - context.length).map((s, i) => <p key={i} className={i === 0 ? styles.lead : undefined}>{s}</p>)}
                <Narrative queryId={result.queryId} question={question} />
                {context.length > 0 ? <ul className={styles.context}>{context.map((s, i) => <li key={i}>{s}</li>)}</ul> : null}
              </div>
            ) : current === 'view' ? (
              <>
                {!shape.whole ? <p className={styles.muted}>The answer runs to {plural(result.page.count, 'page')}; it is drawn as a table, since a picture of part of it would mislead.</p> : null}
                {archetype !== undefined && authored === undefined && override === undefined ? (
                  <p className={styles.muted}>Drawn as {articled(ARCHETYPE_LABEL[chosen])}: this answer&rsquo;s shape does not fit {articled(ARCHETYPE_LABEL[archetype])}, the author&rsquo;s choice.</p>
                ) : null}
                {shown === 'table' && counted !== undefined ? (
                  <>
                    <p className={styles.muted}>The {plural(result.total, 'record')} counted by {counted.column.displayName.toLowerCase()}; each one is in Table.</p>
                    <RankingView {...props} result={counted.result} shape={shapeOf(counted.result)} selected={undefined} onSelect={() => undefined} />
                  </>
                ) : <Archetypal archetype={shown} {...props} />}
              </>
            ) : (
              <>
                {dataPage !== undefined ? <ResultTable page={dataPage} columns={result.columns} label={label} selected={selection} rowAction={rowAction}
                  choice={table === undefined ? undefined : { ...table, whole: result.page.count <= 1, pages: result.page.count }} /> : page.status === 'error' ? <ErrorMessage error={page.error} onRetry={page.refetch} /> : <Loading label="Reading the page" block={false} />}
                {result.page.count > 1 ? (
                  <div className={styles.pager}>
                    <Button size="sm" disabled={index === 0} onClick={() => setIndex(index - 1)} icon="chevronLeft">Previous</Button>
                    <span className={styles.muted}>Page {index + 1} of {result.page.count}</span>
                    <Button size="sm" disabled={index + 1 >= result.page.count} onClick={() => setIndex(index + 1)} iconEnd="chevronRight">Next</Button>
                  </div>
                ) : null}
              </>
            )}
          </TabPanel>
        </div>
        {/* Where it came from and when, in every representation (the systems read is the first thing a reviewer asks). */}
        {current !== 'prose' && source !== undefined ? <p className={styles.source}><Icon name="plug" size={13} />{source}</p> : null}
      </div>
      {selection !== undefined ? <Selected result={result} shape={shape} names={names} selection={selection} onClear={() => select(undefined)} actions={selectionActions} behind={behind} /> : null}
      {current !== 'prose' && context.length > 0 ? (
        <details className={styles.context}>
          <summary>What shaped this answer</summary>
          <ul>{context.map((s, i) => <li key={i}>{s}</li>)}</ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * ENG-859: an answer's first sentence in brief, above a table or a picture that holds what it names: "10 cost lines: A,
 * B, C and 5 more." is said "10 cost lines". A sentence that is not a count followed by its list is said whole.
 */
export function headlineOf(sentence: string): string {
  const m = /^([^:]{2,90}):\s+(.+)$/.exec(sentence);
  return m !== null && /\d/.test(m[1]!) && /,| and /.test(m[2]!) ? m[1]! : sentence;
}

/** A result by its reference: read again from the data plane (header and first page), or said to have expired. */
export function ResultByRef({ queryId, expired, ...rest }: Omit<ResultViewProps, 'result'> & { queryId: string; expired?: (error: unknown) => React.ReactNode }) {
  const read = useQuery('readResult', { params: { queryId } }, { staleMs: 10 * 60_000 });
  if (read.data !== undefined) return <ResultView result={read.data} {...rest} />;
  if (read.status === 'error') return expired !== undefined ? <>{expired(read.error)}</> : <ErrorMessage error={read.error} onRetry={read.refetch} />;
  return <Loading label="Reading the answer" block={false} />;
}
