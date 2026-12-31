'use client';

// An app's definition, edited (spec 35.2, 35.5): the page as its viewers will see it, with widgets
// from the closed catalogue dragged onto the 12-column grid, moved, resized and selected there
// (appCanvas.view.tsx); beside it the selected widget's settings, the catalogue to add from, the
// variables (object sets as a type and a CEL filter, selections, parameters, scenarios) and the
// event bindings. Nothing here checks the definition against the ontology: every save is
// validated by Studio and saved with what is wrong with it, shown above the editor.

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, IconButton } from '../../components/button.component.tsx';
import { Checkbox, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { TabPanel, Tabs } from '../../components/tabs.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { useVocabulary, type ObjectType } from '../../hooks/vocabulary.hook.ts';
import { ARCHETYPE_LABEL } from '../../results/structure.result.ts';
import { AppCanvas } from './appCanvas.view.tsx';
import { Events } from './events.view.tsx';
import { cellAt, clamp, metricsOf, nextRow, place, type Rect } from './gridLayout.view.ts';
import type { AppDefinition, AppWidget, Variable } from './runtime.view.ts';
import { KINDS, kindLabel, sizeOf, summaryOf, type Kind } from './widgetKinds.view.ts';
import styles from './studio.view.module.css';
import { EmptyNote } from '../../components/states.component.tsx';

type Page = AppDefinition['pages'][number];

const VARIABLE_KINDS: { value: Variable['kind']; label: string }[] = [
  { value: 'objectSet', label: 'Object set' }, { value: 'selection', label: 'Selection' }, { value: 'parameter', label: 'Parameter' }, { value: 'scenario', label: 'Simulation' },
];
const PARAMETER_TYPES = ['text', 'number', 'date', 'period', 'boolean', 'enumeration'] as const;
const AGGREGATES = [{ value: 'count', label: 'Count' }, { value: 'sum', label: 'Total' }, { value: 'avg', label: 'Average' }, { value: 'min', label: 'Lowest' }, { value: 'max', label: 'Highest' }];
/** The archetypes a chart's grouped answer can take (31.3); the rest need edges, objects or two sources. */
const CHART_ARCHETYPES = (['series', 'ranking', 'composition', 'figure', 'table'] as const).map((a) => ({ value: a, label: ARCHETYPE_LABEL[a] }));
/** The canvas layouts an embed may take (29.2). */
const CANVAS_LAYOUTS = [
  { value: 'graph_force', label: 'Graph' }, { value: 'graph_layered', label: 'Layered graph' }, { value: 'hierarchy', label: 'Hierarchy' },
  { value: 'schematic', label: 'Schematic' }, { value: 'timeline', label: 'Timeline' }, { value: 'spatial_map', label: 'Map' },
];
const NAME = /^[a-z][A-Za-z0-9_]{0,39}$/;

/** A new custom piece's code: cards of its first source's rows, each picking its record. Changed by hand or by asking Silo. */
export const STARTER_PIECE = `// A custom piece: main(data) returns the HTML and CSS it shows. It runs on Silo's server in a sandbox,
// with no network and no browser, over the rows each viewer may see; no script runs in what it returns.
// data.sources.<variable> = { columns: [{ name, label, type }], rows: [{ id, values }], total }
// data-select="<row id>" picks a row; data-action="<action name>" data-id="<row id>" opens an Action's form.

function esc(value: unknown): string {
  return String(value ?? '\u2014').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function main(data: any) {
  const source: any = Object.values(data.sources)[0];
  if (source === undefined) return { html: '<p>No source chosen.</p>', css: '' };
  const cards = source.rows.map((row: any) =>
    \`<button class="card" data-select="\${esc(row.id)}">\${source.columns.map((c: any) =>
      \`<span><b>\${esc(c.label)}</b> \${esc(row.values[c.name])}</span>\`).join('')}</button>\`).join('');
  return {
    html: \`<div class="cards">\${cards}</div>\`,
    css: \`.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; padding: 2px; }
.card { display: flex; flex-direction: column; gap: 2px; text-align: left; border: 1px solid var(--border); border-radius: 6px;
  padding: 8px; background: var(--surface-raised); color: var(--text); }
.card:hover { border-color: var(--accent); }
b { color: var(--text-muted); font-weight: 500; margin-right: 4px; }\`,
  };
}
`;

/** The Action types an app uses (its buttons and forms, its pieces' Actions, its events), declared as the validator asks. */
export function declareActions(def: AppDefinition): AppDefinition {
  const used = new Set<string>();
  for (const w of def.pages.flatMap((p) => p.widgets)) {
    if ((w.kind === 'actionButton' || w.kind === 'actionForm') && w.actionTypeId !== '') used.add(w.actionTypeId);
    if (w.kind === 'custom') for (const a of w.actions) used.add(a);
  }
  for (const e of def.events) for (const f of e.effects) if (f.kind === 'openActionForm' && f.actionTypeId !== '') used.add(f.actionTypeId);
  const actions = [...used];
  return actions.length === def.actions.length && actions.every((a) => def.actions.includes(a)) ? def : { ...def, actions };
}

export const blankDefinition = (sequence: number): AppDefinition => ({
  schemaVersion: '1', ontologyVersion: sequence, variables: {}, pages: [{ id: 'home', title: 'Home', widgets: [] }], events: [], functions: [], actions: [],
});

/** A new widget of a kind at a place, with the fields its kind requires, bound to the first variable that fits. */
function newWidget(kind: Kind, id: string, at: Rect, def: AppDefinition): AppWidget {
  const first = (k: Variable['kind']) => Object.entries(def.variables).find(([, v]) => v.kind === k)?.[0] ?? '';
  const set = first('objectSet');
  const pick = first('selection');
  const grid = [...clamp(at)] as [number, number, number, number];
  const widgets: Record<Kind, unknown> = {
    objectTable: { id, grid, kind, source: set, columns: [] },
    objectList: { id, grid, kind, source: set, properties: [] },
    propertyList: { id, grid, kind, source: pick, properties: [] },
    objectViewEmbed: { id, grid, kind, source: pick },
    metric: { id, grid, kind, source: set, aggregate: 'count' },
    chart: { id, grid, kind, source: set, measure: { aggregate: 'count' } },
    filterControls: { id, grid, kind, target: set, facets: [], search: true },
    actionButton: { id, grid, kind, actionTypeId: '', params: pick === '' ? {} : { target: pick }, label: 'Act' },
    actionForm: { id, grid, kind, actionTypeId: '', params: pick === '' ? {} : { target: pick } },
    approvalInbox: { id, grid, kind },
    timeline: { id, grid, kind, source: pick },
    markdown: { id, grid, kind, text: '' },
    askPanel: { id, grid, kind, scope: [] },
    map: { id, grid, kind, source: set, geoPropertyId: '' },
    canvasEmbed: { id, grid, kind, source: set, layout: 'graph_force' },
    scenarioControl: { id, grid, kind, variable: first('scenario') },
    custom: { id, grid, kind, sources: set === '' ? [] : [{ variable: set, properties: [] }], actions: [], code: STARTER_PIECE },
  };
  return widgets[kind] as AppWidget;
}

type Panel = 'widgets' | 'variables' | 'events';
const PANELS: { id: Panel; label: string }[] = [{ id: 'widgets', label: 'Widgets' }, { id: 'variables', label: 'Variables' }, { id: 'events', label: 'Events' }];

export function DefinitionEditor({ appId, version, def, saved, onChange, readOnly, layout }: {
  appId: string;
  /** The draft's number, from which the page draws what its widgets show. */
  version: number;
  def: AppDefinition;
  /** The draft as last saved: a variable changed since is not read until it is saved. */
  saved: AppDefinition | undefined;
  onChange: (d: AppDefinition) => void;
  readOnly: boolean;
  layout: boolean;
}) {
  const [current, setCurrent] = useState(def.pages[0]?.id ?? 'home');
  const [selected, setSelected] = useState<string | undefined>();
  const [panel, setPanel] = useState<Panel>('widgets');
  const [incoming, setIncoming] = useState<{ kind: Kind; rect: Rect } | undefined>();
  const gridRef = useRef<HTMLDivElement | null>(null);
  // ENG-569: an organisation may turn custom pieces off; the palette then says so rather than offering one.
  const studio = useQuery('getStudioSettings', {}, { staleMs: 60_000 });
  const off = (kind: Kind) => kind === 'custom' && studio.data?.customPieces === false;
  const p = def.pages.find((x) => x.id === current) ?? def.pages[0]!;
  const widget = p.widgets.find((w) => w.id === selected);
  const setPage = (next: Page) => onChange({ ...def, pages: def.pages.map((x) => (x.id === p.id ? next : x)) });
  const select = (id: string | undefined) => {
    setSelected(id);
    if (id !== undefined) setPanel('widgets');
  };
  const add = (kind: Kind, at?: Rect) => {
    const ids = new Set(def.pages.flatMap((x) => x.widgets.map((w) => w.id)));
    let n = 1;
    while (ids.has(`${kind.toLowerCase()}_${n}`)) n += 1;
    const id = `${kind.toLowerCase()}_${n}`;
    const [w, h] = sizeOf(kind);
    setPage({ ...p, widgets: place(p.widgets, newWidget(kind, id, at ?? [1, nextRow(p.widgets), w, h], def)) });
    select(id);
  };
  const addPage = () => {
    let n = def.pages.length + 1;
    while (def.pages.some((x) => x.id === `page_${n}`)) n += 1;
    onChange({ ...def, pages: [...def.pages, { id: `page_${n}`, title: `Page ${n}`, widgets: [] }] });
    setCurrent(`page_${n}`);
    select(undefined);
  };

  // A widget dragged in from the catalogue lands where it is dropped on the page; clicked, below the rest.
  const dragIn = (event: ReactPointerEvent<HTMLButtonElement>, kind: Kind) => {
    if (readOnly || event.button !== 0) return;
    const target = event.currentTarget;
    const origin = { x: event.clientX, y: event.clientY };
    const [w, h] = sizeOf(kind);
    let dragging = false;
    let at: Rect | undefined;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      if (!dragging && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < 4) return;
      dragging = true;
      const el = gridRef.current;
      const box = el?.getBoundingClientRect();
      if (el === null || box === undefined || e.clientX < box.left || e.clientX > box.right || e.clientY < box.top) {
        at = undefined;
        setIncoming(undefined);
        return;
      }
      const [c, r] = cellAt(e.clientX, e.clientY, metricsOf(el));
      at = clamp([c - Math.floor(w / 2), r, w, h]);
      setIncoming({ kind, rect: at });
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      setIncoming(undefined);
      if (!dragging) return;
      // The click that follows a drag adds nothing more.
      target.dataset['dragged'] = 'true';
      if (at !== undefined) add(kind, at);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  return (
    <div className={styles.designer}>
      <section className={styles.stack} data-grow-host="" aria-labelledby="design-pages">
        <h2 id="design-pages" className="visually-hidden">{layout ? 'The layout' : 'Pages'}</h2>
        {def.pages.length > 1 ? <Tabs label="Pages of the app" tabs={def.pages.map((x) => ({ id: x.id, label: x.title }))} current={p.id} onChange={(id) => { setCurrent(id); select(undefined); }} /> : null}
        <TabPanel id={p.id} untabbed={def.pages.length <= 1}>
          <AppCanvas appId={appId} version={version} def={def} saved={saved} page={p} readOnly={readOnly} selected={selected} onSelect={select}
            onLayout={(widgets) => setPage({ ...p, widgets })} incoming={incoming} gridRef={gridRef}
            toolbar={(
              <fieldset className={styles.bare} disabled={readOnly}>
                <div className={styles.rowEnd}>
                  <TextField label={layout ? 'Title' : 'Page title'} value={p.title} onChange={(e) => setPage({ ...p, title: e.target.value })} maxLength={120} />
                  {layout ? null : <Button icon="plus" onClick={addPage}>Add a page</Button>}
                  {def.pages.length > 1 ? (
                    <Button variant="ghost" icon="trash" onClick={() => {
                      onChange({ ...def, pages: def.pages.filter((x) => x.id !== p.id) });
                      setCurrent(def.pages.find((x) => x.id !== p.id)!.id);
                      select(undefined);
                    }}>Remove this page</Button>
                  ) : null}
                </div>
              </fieldset>
            )} />
        </TabPanel>
      </section>
      <aside className={styles.panel} aria-label="Build the app">
        <Tabs label="Build the app" tabs={PANELS} current={panel} onChange={setPanel} group="build-" />
        <TabPanel id={panel} group="build-">
          <fieldset className={styles.fieldset} disabled={readOnly} aria-label="The definition">
            {panel === 'variables' ? <Variables def={def} onChange={onChange} />
              : panel === 'events' ? <Events def={def} onChange={onChange} />
                : widget !== undefined ? (
                  <WidgetEditor def={def} widget={widget} onDone={() => select(undefined)}
                    onChange={(next) => setPage({ ...p, widgets: place(p.widgets, next) })}
                    onRemove={() => {
                      setPage({ ...p, widgets: p.widgets.filter((x) => x.id !== widget.id) });
                      select(undefined);
                    }} />
                ) : (
                  <div className={styles.stack} data-grow-host="">
                    <Section title="Add a widget" description="Click one to add it below the rest, or drag it to where it goes on the page.">
                      <ul className={styles.palette}>
                        {KINDS.map((k) => (
                          <li key={k.kind}>
                            <button type="button" className={styles.paletteItem} aria-label={k.label} aria-describedby={`hint-${k.kind}`} disabled={off(k.kind)}
                              onPointerDown={(e) => { if (!off(k.kind)) dragIn(e, k.kind); }}
                              onClick={(e) => {
                                if (e.currentTarget.dataset['dragged'] === 'true') {
                                  delete e.currentTarget.dataset['dragged'];
                                  return;
                                }
                                add(k.kind);
                              }}>
                              <Icon name={k.icon} />
                              <span className={styles.paletteText}><strong>{k.label}</strong><span id={`hint-${k.kind}`} className={styles.muted}>{off(k.kind) ? 'Turned off by your organisation' : k.hint}</span></span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </Section>
                    <Section title="On this page">
                      {p.widgets.length === 0 ? <EmptyNote>Nothing yet.</EmptyNote> : (
                        <ul className={styles.outline}>
                          {p.widgets.map((w) => (
                            <li key={w.id}>
                              <button type="button" className={styles.rowButton} onClick={() => select(w.id)}>
                                {kindLabel(w.kind)}{summaryOf(w) !== '' ? <span className={styles.muted}> · {summaryOf(w)}</span> : null}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Section>
                  </div>
                )}
          </fieldset>
        </TabPanel>
      </aside>
    </div>
  );
}

function Variables({ def, onChange }: { def: AppDefinition; onChange: (d: AppDefinition) => void }) {
  const { data: vocabulary } = useVocabulary();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Variable['kind']>('objectSet');
  const types = vocabulary?.objectTypes ?? [];
  const set = (n: string, v: Variable | undefined) => {
    const variables = { ...def.variables };
    if (v === undefined) delete variables[n];
    else variables[n] = v;
    onChange({ ...def, variables });
  };
  const taken = def.variables[name] !== undefined;
  const add = () => {
    if (!NAME.test(name) || taken) return;
    const objectTypeId = types[0]?.id ?? '';
    set(name, kind === 'objectSet' || kind === 'selection' ? { kind, objectTypeId } : kind === 'parameter' ? { kind, type: 'text' } : { kind });
    setName('');
  };
  return (
    <Section title="Variables" description="What the app's widgets show and share. An object set is a type with an optional filter, read for each viewer; a selection holds what a widget picked; a parameter is a value the viewer chooses.">
      <div className={styles.stackTight}>
        {Object.entries(def.variables).map(([n, v]) => (
          <div key={n} className={styles.card} role="group" aria-label={`Variable ${n}`}>
            <div className={styles.cardHead}>
              <span><strong className={styles.mono}>{n}</strong> <span className={styles.muted}>{VARIABLE_KINDS.find((k) => k.value === v.kind)?.label}</span></span>
              <IconButton size="sm" icon="trash" label={`Remove ${n}`} onClick={() => set(n, undefined)} />
            </div>
            {v.kind === 'objectSet' || v.kind === 'selection' ? (
              <SelectField label="Of" value={v.objectTypeId} onChange={(e) => set(n, { ...v, objectTypeId: e.target.value })}
                options={types.map((t) => ({ value: t.id, label: t.pluralName }))} />
            ) : null}
            {v.kind === 'objectSet' ? <FilterEditor variable={v} type={types.find((t) => t.id === v.objectTypeId)} onChange={(next) => set(n, next)} /> : null}
            {v.kind === 'parameter' ? (
              <div className={styles.fields}>
                <SelectField label="Type" value={v.type} onChange={(e) => set(n, { ...v, type: e.target.value as typeof PARAMETER_TYPES[number] })}
                  options={PARAMETER_TYPES.map((t) => ({ value: t, label: t }))} />
                {v.type === 'enumeration' ? (
                  <TextField label="Choices" hint="Separated by commas" value={(v.options ?? []).join(', ')}
                    onChange={(e) => set(n, { ...v, options: e.target.value.split(',').map((x) => x.trim()).filter((x) => x !== '') })} />
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
        <form className={styles.rowEnd} onSubmit={(e) => {
          e.preventDefault();
          add();
        }} aria-label="Add a variable">
          <TextField label="New variable" value={name} onChange={(e) => setName(e.target.value)} placeholder="openOrders"
            error={name !== '' && !NAME.test(name) ? 'A lower-case letter, then letters, digits or underscores' : taken ? 'There is a variable by that name' : undefined} />
          <SelectField label="Kind" value={kind} onChange={(e) => setKind(e.target.value as Variable['kind'])} options={VARIABLE_KINDS} />
          <Button type="submit" icon="plus" disabled={!NAME.test(name) || taken}>Add</Button>
        </form>
      </div>
    </Section>
  );
}

function FilterEditor({ variable, type, onChange }: { variable: Extract<Variable, { kind: 'objectSet' }>; type: ObjectType | undefined; onChange: (v: Variable) => void }) {
  const cel = variable.filter?.cel ?? '';
  // The properties a filter reads are declared from the names it uses, so the dependency index and the viewer's re-check see them.
  const update = (text: string) => {
    if (text.trim() === '') {
      const { filter: _filter, ...rest } = variable;
      onChange(rest);
      return;
    }
    const properties = (type?.properties ?? []).filter((p) => new RegExp(`\\bobject\\.${p.apiName}\\b`).test(text)).map((p) => p.identityId);
    onChange({ ...variable, filter: { cel: text, properties } });
  };
  const reads = variable.filter?.properties.map((id) => type?.properties.find((p) => p.identityId === id)?.displayName ?? 'a property you cannot see').join(', ');
  return (
    <TextField label="Filter (optional)" className={styles.mono} value={cel} onChange={(e) => update(e.target.value)}
      placeholder={type === undefined ? '' : `object.${type.properties[0]?.apiName ?? 'name'} != null`}
      hint={`CEL over object; parameters by name. Reads: ${reads || 'nothing yet'}.`} />
  );
}

function PropertyChecks({ legend, properties, chosen, max, onChange }: {
  legend: string; properties: readonly { identityId: string; displayName: string }[]; chosen: readonly string[]; max: number; onChange: (ids: string[]) => void;
}) {
  return (
    <fieldset className={styles.fieldset}>
      <legend>{legend}{max < 30 ? ` (up to ${max})` : ''}</legend>
      {properties.length === 0 ? <p className={styles.muted}>Choose what it shows first.</p> : (
        <div className={styles.checks}>{properties.map((p) => (
          <Checkbox key={p.identityId} label={p.displayName} checked={chosen.includes(p.identityId)}
            disabled={!chosen.includes(p.identityId) && chosen.length >= max}
            onChange={(e) => onChange(e.target.checked ? [...chosen, p.identityId].slice(0, max) : chosen.filter((x) => x !== p.identityId))} />
        ))}</div>
      )}
    </fieldset>
  );
}

/**
 * A custom piece's settings: what it reads (up to four sets or selections, each with the properties it is given), the
 * Actions it may open, where a pick goes, and its code. Its code runs on Silo's server in the sandbox, never here.
 */
function PieceSettings({ def, widget, onChange }: { def: AppDefinition; widget: Extract<AppWidget, { kind: 'custom' }>; onChange: (w: AppWidget) => void }) {
  const { data: vocabulary } = useVocabulary();
  const actionTypes = useQuery('listActionTypes', { query: { status: 'confirmed' } });
  const readable = Object.entries(def.variables).filter(([, v]) => v.kind === 'objectSet' || v.kind === 'selection');
  const typeOf = (name: string) => {
    const v = def.variables[name];
    return v !== undefined && 'objectTypeId' in v ? vocabulary?.objectTypes.find((t) => t.id === v.objectTypeId) : undefined;
  };
  const types = new Set(widget.sources.map((s) => (def.variables[s.variable] as { objectTypeId?: string } | undefined)?.objectTypeId).filter(Boolean));
  const setSources = (sources: typeof widget.sources) => onChange({ ...widget, sources });
  return (
    <div className={styles.stack}>
      {widget.sources.map((s, i) => (
        <fieldset key={i} className={styles.fieldset}>
          <legend>Reads {widget.sources.length > 1 ? i + 1 : ''}</legend>
          <div className={styles.row}>
            <SelectField label="Variable" value={s.variable} placeholder="Choose a variable"
              onChange={(e) => setSources(widget.sources.map((x, j) => (j === i ? { variable: e.target.value, properties: [] } : x)))}
              options={readable.map(([n]) => ({ value: n, label: n }))} />
            {widget.sources.length > 1 ? <IconButton size="sm" icon="trash" label={`Stop reading ${s.variable}`} onClick={() => setSources(widget.sources.filter((_x, j) => j !== i))} /> : null}
          </div>
          <PropertyChecks legend="Given its" properties={typeOf(s.variable)?.properties ?? []} chosen={s.properties} max={30}
            onChange={(properties) => setSources(widget.sources.map((x, j) => (j === i ? { ...x, properties } : x)))} />
        </fieldset>
      ))}
      {widget.sources.length < 4 ? <Button size="sm" icon="plus" disabled={readable.length === 0} onClick={() => setSources([...widget.sources, { variable: readable[0]?.[0] ?? '', properties: [] }])}>Read another</Button> : null}
      <SelectField label="Picking a record puts it in" value={widget.emits?.selectionChanged ?? ''} placeholder="Nothing"
        onChange={(e) => onChange({ ...widget, emits: e.target.value === '' ? undefined : { selectionChanged: e.target.value } })}
        options={Object.entries(def.variables).filter(([, v]) => v.kind === 'selection' && types.has(v.objectTypeId)).map(([n]) => ({ value: n, label: n }))} />
      <PropertyChecks legend="Actions it may open" max={10}
        properties={(actionTypes.data?.actionTypes ?? []).filter((a) => a.current !== null && types.has(a.current.objectTypeId)).map((a) => ({ identityId: a.id, displayName: a.displayName }))}
        chosen={widget.actions} onChange={(actions) => onChange({ ...widget, actions })} />
      <TextArea label="Code" className={styles.code} rows={18} spellCheck={false} value={widget.code} maxLength={64_000}
        onChange={(e) => onChange({ ...widget, code: e.target.value })}
        hint="TypeScript: main(data) returns { html, css }. It runs on Silo's server in a sandbox, with no network, over the rows each viewer may see; no script runs in what it returns. The page shows it as you type." />
    </div>
  );
}

function WidgetEditor({ def, widget, onChange, onDone, onRemove }: {
  def: AppDefinition; widget: AppWidget; onChange: (w: AppWidget) => void; onDone: () => void; onRemove: () => void;
}) {
  const { data: vocabulary } = useVocabulary();
  const acts = widget.kind === 'actionButton' || widget.kind === 'actionForm';
  const actionTypes = useQuery('listActionTypes', acts ? { query: { status: 'confirmed' } } : null);
  // D395: the AI agents the author may put in an Ask panel: their own, and those shared with them.
  const ownAgents = useQuery('listAiAgents', widget.kind === 'askPanel' ? { query: {} } : null);
  const sharedAgents = useQuery('listAiAgents', widget.kind === 'askPanel' ? { query: { filter: 'shared' } } : null);
  const agents = [...(ownAgents.data?.aiAgents ?? []), ...(sharedAgents.data?.aiAgents ?? [])];
  // D423: a metric widget may show one of the organisation's metrics, defined once on the model.
  const ontology = useQuery('readOntology', widget.kind === 'metric' ? { query: {} } : null, { staleMs: 300_000 });
  const metrics = (ontology.data?.metrics ?? []).filter((m) => m.status === 'active' || m.status === 'deprecated');
  const w = widget as AppWidget & Record<string, unknown>;
  const patch = (fields: Record<string, unknown>) => onChange({ ...w, ...fields } as AppWidget);
  const variablesOf = (kind: Variable['kind']) => Object.entries(def.variables).filter(([, v]) => v.kind === kind).map(([n]) => n);
  const sourceName = (w['source'] ?? w['target']) as string | undefined;
  const sourceVar = sourceName === undefined ? undefined : def.variables[sourceName];
  const type = vocabulary?.objectTypes.find((t) => sourceVar !== undefined && 'objectTypeId' in sourceVar && t.id === sourceVar.objectTypeId);
  const props = type?.properties ?? [];
  const propertyOptions = props.map((p) => ({ value: p.identityId, label: p.displayName }));
  const grid = widget.grid;
  const source = (field: 'source' | 'target' | 'variable', kinds: Variable['kind'][], label: string) => (
    <SelectField label={label} value={(w[field] as string | undefined) ?? ''} placeholder="Choose a variable" onChange={(e) => patch({ [field]: e.target.value })}
      options={kinds.flatMap((k) => variablesOf(k)).map((n) => ({ value: n, label: n }))}
      hint={kinds.flatMap((k) => variablesOf(k)).length === 0 ? `Add ${kinds.includes('selection') ? 'a selection' : kinds.includes('scenario') ? 'a simulation' : 'an object set'} variable first.` : undefined} />
  );
  const emits = (label: string) => (
    <SelectField label={label} value={(w['emits'] as { selectionChanged?: string } | undefined)?.selectionChanged ?? ''} placeholder="Nothing"
      onChange={(e) => patch({ emits: e.target.value === '' ? undefined : { selectionChanged: e.target.value } })}
      options={variablesOf('selection').map((n) => ({ value: n, label: n }))} />
  );
  const measure = widget.kind === 'chart' ? widget.measure : undefined;
  return (
    <div className={styles.inspector} aria-label={`${kindLabel(widget.kind)} ${widget.id}`} role="group">
      <div className={styles.inspectorHead}>
        <IconButton size="sm" icon="arrowLeft" label="Back to the catalogue" onClick={onDone} />
        <strong>{kindLabel(widget.kind)}</strong>
        <IconButton size="sm" icon="trash" label={`Remove this ${kindLabel(widget.kind).toLowerCase()}`} onClick={onRemove} />
      </div>
      <div className={styles.inspectorFields}>
        <TextField label="Title" maxLength={120} value={widget.title ?? ''} placeholder={kindLabel(widget.kind)} hint="Optional: the heading its frame shows."
          onChange={(e) => patch({ title: e.target.value.trim() === '' ? undefined : e.target.value })} />
        {['objectTable', 'objectList', 'chart', 'map', 'canvasEmbed'].includes(widget.kind) || (widget.kind === 'metric' && widget.metricId === undefined)
          ? source('source', ['objectSet'], 'Shows') : null}
        {['propertyList', 'objectViewEmbed', 'timeline'].includes(widget.kind) ? source('source', ['selection'], 'Shows the object picked into') : null}
        {widget.kind === 'filterControls' ? source('target', ['objectSet'], 'Narrows') : null}
        {widget.kind === 'scenarioControl' ? source('variable', ['scenario'], 'Holds the branch in') : null}
        {widget.kind === 'objectTable' || widget.kind === 'objectList' ? emits('Selecting a row picks it into') : null}
        {widget.kind === 'canvasEmbed' ? (
          <>
            <SelectField label="Layout" value={widget.layout} onChange={(e) => patch({ layout: e.target.value })} options={CANVAS_LAYOUTS} />
            {emits('Selecting a clone picks it into')}
          </>
        ) : null}
        {widget.kind === 'metric' ? (
          <>
            <SelectField label="Figure" value={widget.metricId ?? ''} placeholder="A measure of one of the app's sets"
              onChange={(e) => patch(e.target.value === '' ? { metricId: undefined } : {
                metricId: e.target.value, source: undefined, property: undefined, aggregate: 'count',
                // Room for its name and where it stands against its target: at least 4 wide and 3 high, within the 12 columns.
                grid: [grid[0], grid[1], Math.min(Math.max(grid[2], 4), 13 - grid[0]), Math.max(grid[3], 3)],
              })}
              options={metrics.map((m) => ({ value: m.id, label: m.displayName }))}
              hint={metrics.length === 0 ? 'Metrics defined on the model (Organisation model, Metrics) can be shown here too.' : 'One of your organisation\'s metrics, with its target, worked out for whoever opens the app.'} />
            {widget.metricId === undefined ? (
              <>
                <SelectField label="Measure" value={widget.aggregate} onChange={(e) => patch({ aggregate: e.target.value, ...(e.target.value === 'count' ? { property: undefined } : {}) })} options={AGGREGATES} />
                {widget.aggregate !== 'count' ? <SelectField label="Of" value={widget.property ?? ''} placeholder="Choose a property" onChange={(e) => patch({ property: e.target.value || undefined })} options={propertyOptions} /> : null}
              </>
            ) : null}
          </>
        ) : null}
        {measure !== undefined ? (
          <>
            <SelectField label="Measure" value={measure.aggregate} onChange={(e) => patch({ measure: { aggregate: e.target.value, ...(e.target.value === 'count' ? {} : { property: measure.property }) } })} options={AGGREGATES} />
            {measure.aggregate !== 'count' ? <SelectField label="Of" value={measure.property ?? ''} placeholder="Choose a property" onChange={(e) => patch({ measure: { ...measure, property: e.target.value || undefined } })} options={propertyOptions} /> : null}
            <SelectField label="By" value={(w['groupBy'] as string | undefined) ?? ''} placeholder="Nothing (one figure)" onChange={(e) => patch({ groupBy: e.target.value || undefined })} options={propertyOptions} />
            <SelectField label="Drawn as" value={(w['archetype'] as string | undefined) ?? ''} placeholder="As its answer's shape chooses"
              onChange={(e) => patch({ archetype: e.target.value || undefined })} options={CHART_ARCHETYPES}
              hint="Drawn so where the answer's shape fits it; otherwise as the shape chooses, and the chart says so. A viewer may show it as any other that fits." />
          </>
        ) : null}
        {acts ? (
          <>
            <SelectField label="Action" value={widget.actionTypeId} placeholder={actionTypes.data === undefined ? 'Listing…' : 'Choose an Action'}
              onChange={(e) => patch({ actionTypeId: e.target.value })} options={(actionTypes.data?.actionTypes ?? []).map((a) => ({ value: a.id, label: a.displayName }))} />
            <SelectField label="On the object picked into" value={Object.values(widget.params)[0] ?? ''} placeholder="Nothing"
              onChange={(e) => patch({ params: e.target.value === '' ? {} : { target: e.target.value } })} options={variablesOf('selection').map((n) => ({ value: n, label: n }))} />
            {widget.kind === 'actionButton' ? <TextField label="Label" value={widget.label} onChange={(e) => patch({ label: e.target.value })} maxLength={60} /> : null}
          </>
        ) : null}
        {widget.kind === 'askPanel' ? (
          <SelectField label="Asks" value={widget.aiAgentId ?? ''} placeholder="Silo (no AI agent)"
            hint="An AI agent answers with its brief, types and tools; each viewer must have it shared with them."
            onChange={(e) => patch({ aiAgentId: e.target.value === '' ? undefined : e.target.value })}
            options={agents.map((a) => ({ value: a.id, label: a.name }))} />
        ) : null}
        {widget.kind === 'map' ? <SelectField label="Where" value={widget.geoPropertyId} placeholder="Choose a property" onChange={(e) => patch({ geoPropertyId: e.target.value })} options={propertyOptions} /> : null}
      </div>
      {widget.kind === 'custom' ? <PieceSettings def={def} widget={widget} onChange={(next) => onChange(next)} /> : null}
      {widget.kind === 'objectTable' ? <PropertyChecks legend="Columns" properties={props} chosen={widget.columns} max={30} onChange={(columns) => patch({ columns })} /> : null}
      {widget.kind === 'objectTable' ? <TableSettings widget={widget} names={(id) => props.find((p) => p.identityId === id)?.displayName ?? id} onChange={(next) => patch(next)} /> : null}
      {widget.kind === 'objectTable' ? <LinkedColumnSettings widget={widget} onChange={(next) => patch(next)} /> : null}
      {widget.kind === 'metric' && widget.metricId === undefined ? <MetricSettings widget={widget} onChange={(next) => patch(next)} /> : null}
      {widget.kind === 'chart' ? (
        <TextField label="Largest groups only (optional)" type="number" min={1} max={50} value={widget.topN ?? ''} placeholder="All groups"
          hint="Draws only this many groups, the largest by the measure; the chart says how many it leaves out."
          onChange={(e) => patch({ topN: e.target.value === '' ? undefined : Math.min(50, Math.max(1, Number(e.target.value) || 1)) })} />
      ) : null}
      {widget.kind === 'objectList' ? <PropertyChecks legend="Properties" properties={props} chosen={widget.properties} max={4} onChange={(properties) => patch({ properties })} /> : null}
      {widget.kind === 'propertyList' ? <PropertyChecks legend="Properties" properties={props} chosen={widget.properties} max={50} onChange={(properties) => patch({ properties })} /> : null}
      {widget.kind === 'filterControls' ? (
        <>
          <PropertyChecks legend="Facets" properties={props} chosen={widget.facets} max={20} onChange={(facets) => patch({ facets })} />
          <Checkbox label="A search box" checked={widget.search} onChange={(e) => patch({ search: e.target.checked })} />
        </>
      ) : null}
      {widget.kind === 'markdown' ? (
        <TextArea label="Text" rows={4} value={widget.text} onChange={(e) => patch({ text: e.target.value })} maxLength={4000}
          hint="{{count:variable}} and {{label:objectTypeId}} are filled in; property values never are. # and ## make headings; lines starting - make a list." />
      ) : null}
      <TextField label="Shown when (optional)" className={styles.mono} value={widget.visibleWhen ?? ''} placeholder="size(picked) > 0"
        hint="A CEL condition over the variables; Studio evaluates it."
        onChange={(e) => patch({ visibleWhen: e.target.value.trim() === '' ? undefined : e.target.value })} />
      <details className={styles.place}>
        <summary>Place on the grid</summary>
        <div className={styles.narrowFields}>
          {(['Column', 'Row', 'Width', 'Height'] as const).map((l, i) => (
            <TextField key={l} label={l} type="number" min={1} max={i === 0 || i === 2 ? 12 : i === 1 ? 200 : 50} value={grid[i]}
              onChange={(e) => patch({ grid: grid.map((x, j) => (j === i ? Math.max(1, Number(e.target.value) || 1) : x)) })} />
          ))}
        </div>
        <p className={styles.muted}>Events refer to it as <span className={styles.mono}>{widget.id}</span>.</p>
      </details>
    </div>
  );
}


type TableWidget = Extract<AppWidget, { kind: 'objectTable' }>;
type MetricWidget = Extract<AppWidget, { kind: 'metric' }>;
const OPS: { value: NonNullable<TableWidget['rowRules']>[number]['op']; label: string }[] = [
  { value: 'eq', label: 'is' }, { value: 'neq', label: 'is not' }, { value: 'gt', label: 'is more than' }, { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is less than' }, { value: 'lte', label: 'is at most' }, { value: 'contains', label: 'contains' },
];
const TONES: { value: 'danger' | 'warn' | 'ok' | 'info'; label: string }[] = [{ value: 'danger', label: 'Red' }, { value: 'warn', label: 'Amber' }, { value: 'ok', label: 'Green' }, { value: 'info', label: 'Blue' }];

/** B4: the order a table opens in, and rows coloured by rules over its own columns (each with the words shown on the row). */
function TableSettings({ widget, names, onChange }: { widget: TableWidget; names: (id: string) => string; onChange: (next: Partial<TableWidget>) => void }) {
  const columns = widget.columns.map((c) => ({ value: c, label: names(c) }));
  const rules = widget.rowRules ?? [];
  const setRule = (i: number, next: Partial<(typeof rules)[number]>) => onChange({ rowRules: rules.map((r, j) => (j === i ? { ...r, ...next } : r)) });
  return (
    <fieldset className={styles.fieldset}>
      <legend>Order and colours</legend>
      <div className={styles.narrowFields}>
        <SelectField label="Sorted by" value={widget.sort?.property ?? ''} placeholder="As read" options={columns}
          onChange={(e) => onChange({ sort: e.target.value === '' ? undefined : { property: e.target.value, direction: widget.sort?.direction ?? 'desc' } })} />
        <SelectField label="Direction" value={widget.sort?.direction ?? 'desc'} disabled={widget.sort === undefined}
          options={[{ value: 'desc', label: 'Largest first' }, { value: 'asc', label: 'Smallest first' }]}
          onChange={(e) => widget.sort !== undefined && onChange({ sort: { ...widget.sort, direction: e.target.value as 'asc' | 'desc' } })} />
      </div>
      {rules.map((r, i) => (
        <div key={i} className={styles.narrowFields}>
          <SelectField label="Where" value={r.property} options={columns} onChange={(e) => setRule(i, { property: e.target.value })} />
          <SelectField label="Rule" value={r.op} options={OPS} onChange={(e) => setRule(i, { op: e.target.value as typeof r.op })} />
          <TextField label="Value" value={String(r.value)} onChange={(e) => setRule(i, { value: e.target.value.trim() !== '' && Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : e.target.value })} />
          <SelectField label="Colour" value={r.tone} options={TONES} onChange={(e) => setRule(i, { tone: e.target.value as typeof r.tone })} />
          <TextField label="Says" value={r.label ?? ''} placeholder="Over pressure" maxLength={60} onChange={(e) => setRule(i, { label: e.target.value.trim() === '' ? undefined : e.target.value })} />
          <Button size="sm" variant="ghost" icon="trash" onClick={() => onChange({ rowRules: rules.filter((_, j) => j !== i) })}>Remove</Button>
        </div>
      ))}
      <Button size="sm" icon="plus" disabled={columns.length === 0 || rules.length >= 10}
        onClick={() => onChange({ rowRules: [...rules, { property: widget.columns[0]!, op: 'gt', value: 0, tone: 'warn' }] })}>Colour rows by a rule</Button>
    </fieldset>
  );
}

/**
 * ENG-567: other fields of the records a column points at, shown after the table's own columns: through one of its columns
 * that holds another record's key (an order's supplier) to a field of that record (the supplier's country).
 */
function LinkedColumnSettings({ widget, onChange }: { widget: TableWidget; onChange: (next: Partial<TableWidget>) => void }) {
  const { lookup } = useVocabulary();
  const linked = widget.linkedColumns ?? [];
  const pointing = widget.columns.flatMap((c) => {
    const found = lookup?.properties.get(c);
    const target = found?.property.pointsAt === undefined ? undefined : lookup?.types.get(found.property.pointsAt);
    return found === undefined || target === undefined ? [] : [{ via: c, name: found.property.displayName, target }];
  });
  const [via, setVia] = useState('');
  const [field, setField] = useState('');
  const chosen = pointing.find((p) => p.via === via) ?? pointing[0];
  const fields = (chosen?.target.properties ?? []).filter((p) => !linked.some((l) => l.via === chosen?.via && l.property === p.identityId));
  if (pointing.length === 0 && linked.length === 0) return null;
  const nameOf = (l: { via: string; property: string }) => `${lookup?.propertyName(l.via) ?? 'Withheld'} › ${lookup?.propertyName(l.property) ?? 'Withheld'}`;
  return (
    <fieldset className={styles.fieldset}>
      <legend>Fields of linked records</legend>
      {linked.map((l, i) => (
        <div key={`${l.via}:${l.property}`} className={styles.narrowFields}>
          <span>{nameOf(l)}</span>
          <Button size="sm" variant="ghost" icon="trash" onClick={() => onChange({ linkedColumns: linked.filter((_, j) => j !== i) })}>Remove</Button>
        </div>
      ))}
      {pointing.length === 0 ? <p className={styles.muted}>None of the table's columns names another record, so there is nothing to read through.</p> : (
        <div className={styles.narrowFields}>
          <SelectField label="Through" value={chosen?.via ?? ''} options={pointing.map((p) => ({ value: p.via, label: `${p.name} (${p.target.displayName})` }))}
            onChange={(e) => { setVia(e.target.value); setField(''); }} />
          <SelectField label="Field" value={field} placeholder="Choose a field" options={fields.map((p) => ({ value: p.identityId, label: p.displayName }))}
            onChange={(e) => setField(e.target.value)} />
          <Button size="sm" icon="plus" disabled={chosen === undefined || field === '' || linked.length >= 10}
            onClick={() => { onChange({ linkedColumns: [...linked, { via: chosen!.via, property: field }] }); setField(''); }}>Add the field</Button>
        </div>
      )}
    </fieldset>
  );
}

/** B4: how a measure is written, and where it is coloured. */
function MetricSettings({ widget, onChange }: { widget: MetricWidget; onChange: (next: Partial<MetricWidget>) => void }) {
  const num = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const t = widget.thresholds;
  return (
    <fieldset className={styles.fieldset}>
      <legend>Format and thresholds</legend>
      <div className={styles.narrowFields}>
        <SelectField label="Written as" value={widget.format ?? 'number'} onChange={(e) => onChange({ format: e.target.value as MetricWidget['format'] })}
          options={[{ value: 'number', label: 'A number' }, { value: 'integer', label: 'A whole number' }, { value: 'money', label: 'Pounds' }, { value: 'percent', label: 'A percentage' }]} />
        <TextField label="Decimals" type="number" min={0} max={4} value={widget.decimals ?? ''} placeholder="As needed"
          onChange={(e) => onChange({ decimals: e.target.value === '' ? undefined : Math.min(4, Math.max(0, Number(e.target.value) || 0)) })} />
      </div>
      <div className={styles.narrowFields}>
        <SelectField label="Coloured when" value={t?.direction ?? ''} placeholder="Never" options={[{ value: 'above', label: 'At or above' }, { value: 'below', label: 'At or below' }]}
          onChange={(e) => onChange({ thresholds: e.target.value === '' ? undefined : { ...(t ?? {}), direction: e.target.value as 'above' | 'below' } })} />
        <TextField label="Amber at" value={t?.warn ?? ''} disabled={t === undefined} onChange={(e) => t !== undefined && onChange({ thresholds: { ...t, warn: num(e.target.value) } })} />
        <TextField label="Red at" value={t?.danger ?? ''} disabled={t === undefined} onChange={(e) => t !== undefined && onChange({ thresholds: { ...t, danger: num(e.target.value) } })} />
      </div>
    </fieldset>
  );
}
