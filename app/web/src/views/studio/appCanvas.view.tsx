'use client';

// An app page as its editor builds it (spec 35.2, 35.5): the page's own 12-column grid, each
// widget drawn live from the draft as its viewer would see it, placed and sized by dragging. A
// widget moves by dragging it and resizes by its corner; what it lands on is pushed down. The
// keyboard does the same: arrow keys move the focused widget a cell, with Shift they resize it.
// What a widget shows is read under the author's access from the draft as last saved, so a
// variable changed since says so rather than show the old set as the new one. Widgets are inert
// here: selecting one opens its settings, and the preview link runs the app for real.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { Widget } from './appRuntime.view.tsx';
import { kindLabel, summaryOf, type Kind } from './widgetKinds.view.ts';
import grid from './grid.view.module.css';
import { cellsMoved, clamp, COLUMNS, MAX_ROW, metricsOf, place, type Rect } from './gridLayout.view.ts';
import { RuntimeContext, type AppDefinition, type AppWidget, type Runtime, type Scalar } from './runtime.view.ts';
import { ParameterControl } from './widgets.view.tsx';
import css from './appCanvas.view.module.css';
import styles from './studio.view.module.css';

type Page = AppDefinition['pages'][number];

const cellClasses = ([c, r, w, h]: Rect) => [grid[`c${c}`], grid[`w${w}`], grid[`r${Math.min(r, MAX_ROW)}`], grid[`h${Math.min(h, 50)}`]];

/** Why a widget cannot be drawn from the draft yet, said in its frame; undefined when it can. */
export function unready(w: AppWidget, def: AppDefinition, saved: AppDefinition | undefined): string | undefined {
  const ref = 'source' in w ? w.source : 'target' in w ? w.target : w.kind === 'scenarioControl' ? w.variable : undefined;
  if (ref !== undefined) {
    if (ref === '') return w.kind === 'filterControls' ? 'Choose the set it narrows.' : 'Choose what it shows.';
    if (def.variables[ref] === undefined) return `There is no variable named ${ref}.`;
    if (saved?.variables[ref] === undefined || JSON.stringify(saved.variables[ref]) !== JSON.stringify(def.variables[ref])) {
      return `Save the draft to read ${ref} as it is now.`;
    }
  }
  if ((w.kind === 'actionButton' || w.kind === 'actionForm') && w.actionTypeId === '') return 'Choose its Action.';
  if (w.kind === 'map' && w.geoPropertyId === '') return 'Choose where its objects are.';
  return undefined;
}

/** A resize keeps the widget's column and row; its spans grow or shrink within the grid. */
const resized = (from: Rect, dw: number, dh: number): Rect => clamp([from[0], from[1], Math.min(from[2] + dw, COLUMNS - from[0] + 1), from[3] + dh]);
const moved = (from: Rect, dc: number, dr: number): Rect => clamp([from[0] + dc, from[1] + dr, from[2], from[3]]);
const same = (a: Rect, b: Rect) => a.every((x, i) => x === b[i]);
const placeText = ([c, r, w, h]: Rect) => `column ${c}, row ${r}, ${w} wide, ${h} high`;

export function AppCanvas({ appId, version, def, saved, page, readOnly, selected, onSelect, onLayout, incoming, gridRef, toolbar }: {
  appId: string;
  /** The draft's number: what widgets show is read from it as last saved. */
  version: number;
  def: AppDefinition;
  saved: AppDefinition | undefined;
  page: Page;
  readOnly: boolean;
  selected: string | undefined;
  onSelect: (id: string | undefined) => void;
  onLayout: (widgets: AppWidget[]) => void;
  /** A widget being dragged in from the panel: where it would land. */
  incoming: { kind: Kind; rect: Rect } | undefined;
  gridRef: RefObject<HTMLDivElement | null>;
  /** The page's own controls, first in the bar above it. */
  toolbar?: ReactNode;
}) {
  const [parameters, setParameters] = useState<Record<string, Scalar>>({});
  const runtime: Runtime = useMemo(() => ({
    appId, version, definition: def, parameters, selections: {}, narrowing: {},
    visible: () => true, refreshOf: () => 0,
    setParameter: (name, value) => setParameters((p) => ({ ...p, [name]: value })),
    setNarrowing: () => undefined, emit: () => undefined, openAction: () => undefined, editing: true,
  }), [appId, version, def, parameters]);
  const [drag, setDrag] = useState<{ id: string; rect: Rect } | undefined>();
  const [said, say] = useState('');
  const refocus = useRef<string | undefined>(undefined);
  const frames = useRef(new Map<string, HTMLDivElement>());

  // Reordered to reading order, a focused frame keeps the focus it had.
  useEffect(() => {
    if (refocus.current === undefined) return;
    frames.current.get(refocus.current)?.focus();
    refocus.current = undefined;
  }, [page.widgets]);

  const commit = (w: AppWidget, rect: Rect, how: 'move' | 'resize') => {
    if (same(rect, w.grid)) return;
    const next = place(page.widgets, { ...w, grid: [...rect] as AppWidget['grid'] });
    const pushed = next.filter((x) => x.id !== w.id && !same(x.grid, page.widgets.find((y) => y.id === x.id)!.grid)).length;
    onLayout(next);
    say(`${kindLabel(w.kind)} ${how === 'move' ? 'moved' : 'resized'}: ${placeText(rect)}${pushed > 0 ? `; ${pushed} pushed down` : ''}.`);
  };

  const start = (event: ReactPointerEvent<HTMLElement>, w: AppWidget, how: 'move' | 'resize') => {
    onSelect(w.id);
    if (readOnly || event.button !== 0 || gridRef.current === null) return;
    event.stopPropagation();
    const target = event.currentTarget;
    const metrics = metricsOf(gridRef.current);
    const origin = { x: event.clientX, y: event.clientY };
    let dragging = false;
    let last: Rect = w.grid;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      if (!dragging && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < 4) return;
      dragging = true;
      const [dc, dr] = cellsMoved(e.clientX - origin.x, e.clientY - origin.y, metrics);
      last = how === 'move' ? moved(w.grid, dc, dr) : resized(w.grid, dc, dr);
      setDrag({ id: w.id, rect: last });
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      setDrag(undefined);
      if (dragging) commit(w, last, how);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>, w: AppWidget) => {
    const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key];
    if (step === undefined || readOnly || event.target !== event.currentTarget) return;
    event.preventDefault();
    refocus.current = w.id;
    if (event.shiftKey) commit(w, resized(w.grid, step[0], step[1]), 'resize');
    else commit(w, moved(w.grid, step[0], step[1]), 'move');
  };

  // While a widget is dragged, the page as it would be if it were dropped there.
  const shown = drag === undefined ? page.widgets : place(page.widgets, { ...page.widgets.find((w) => w.id === drag.id)!, grid: [...drag.rect] as AppWidget['grid'] });
  const depth = Math.min(MAX_ROW, Math.max(...shown.map((w) => w.grid[1] + w.grid[3]), incoming === undefined ? 1 : incoming.rect[1] + incoming.rect[3]) + 3);
  const parameterNames = Object.entries(def.variables).filter(([, v]) => v.kind === 'parameter').map(([n]) => n);

  return (
    <RuntimeContext.Provider value={runtime}>
      <div className={css.bar}>
        {toolbar}
        {parameterNames.length > 0 ? (
          <div className={css.trying} role="group" aria-labelledby="canvas-trying">
            <span id="canvas-trying" className={css.tryingLabel}>Preview with</span>
            {parameterNames.map((n) => <ParameterControl key={n} name={n} />)}
          </div>
        ) : null}
        {!readOnly ? <p className={css.hint}>Drag a widget to move it, or its corner to resize it. Arrows move the selected one; Shift and an arrow resize it.</p> : null}
      </div>
      <div className={css.canvas}>
        <div ref={gridRef} className={[grid.grid, grid.fixed, css.grid].join(' ')} role="list" aria-label="The page, as its viewers will see it"
          onPointerDown={(e) => { if (e.target === e.currentTarget) onSelect(undefined); }}>
          <div className={css.guides} aria-hidden="true">{Array.from({ length: COLUMNS }, (_x, i) => <span key={i} />)}</div>
          {shown.length === 0 && incoming === undefined ? (
            <p className={[css.empty, ...cellClasses([1, 1, COLUMNS, 3])].join(' ')}>Drag a widget here from the panel, or click one there to add it.</p>
          ) : null}
          {shown.map((w) => {
            const rect = w.grid as Rect;
            const on = selected === w.id;
            const why = unready(w, def, saved);
            const summary = summaryOf(w);
            return (
              <div key={w.id} role="listitem" ref={(el) => { if (el === null) frames.current.delete(w.id); else frames.current.set(w.id, el); }}
                tabIndex={0} aria-label={`${kindLabel(w.kind)}${summary === '' ? '' : `, ${summary}`}: ${placeText(rect)}`} aria-current={on ? 'true' : undefined}
                aria-describedby={readOnly ? undefined : 'canvas-keys'}
                className={[css.frame, ...cellClasses(rect), on ? css.selected : '', drag?.id === w.id ? css.dragging : '', readOnly ? '' : css.movable].join(' ')}
                onPointerDown={(e) => start(e, w, 'move')} onFocus={() => onSelect(w.id)} onKeyDown={(e) => onKey(e, w)}>
                <div className={css.head}>
                  <span className={css.kind}>{w.title ?? kindLabel(w.kind)}</span>
                  {w.title !== undefined ? <span className={css.note}>{kindLabel(w.kind)}</span> : summary !== '' ? <span className={css.note}>{summary}</span> : null}
                  {w.visibleWhen !== undefined ? <span className={css.note}>· shown when {w.visibleWhen}</span> : null}
                </div>
                <div className={css.body}>
                  {why !== undefined ? <p className={styles.muted}>{why}</p> : <div className={css.live} inert><Widget w={w} disabled={undefined} /></div>}
                </div>
                {!readOnly ? <span className={css.resize} aria-hidden="true" onPointerDown={(e) => start(e, w, 'resize')} /> : null}
              </div>
            );
          })}
          {incoming !== undefined ? <div className={[css.ghost, ...cellClasses(incoming.rect)].join(' ')} aria-hidden="true">{kindLabel(incoming.kind)}</div> : null}
          <div className={[css.spacer, ...cellClasses([1, depth, 1, 1])].join(' ')} aria-hidden="true" />
        </div>
      </div>
      {!readOnly ? <p id="canvas-keys" className="visually-hidden">Arrow keys move it a cell; with Shift they resize it.</p> : null}
      <p className="visually-hidden" role="status" aria-live="polite">{said}</p>
    </RuntimeContext.Provider>
  );
}
