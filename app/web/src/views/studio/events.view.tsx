'use client';

// An app's event bindings, built rather than written (spec 35.2): when a widget's event fires, and
// only if an optional condition holds, up to eight effects from the closed set, in order. Each
// part is chosen from what the app has: its widgets by what they show, their events, its
// variables, pages and Action types. Studio checks the whole on save; a condition is CEL over the
// variables, evaluated by Studio, never in the browser.

import { Button, IconButton } from '../../components/button.component.tsx';
import { Checkbox, SelectField, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import type { AppDefinition } from './runtime.view.ts';
import { EVENT_LABEL, kindLabel, summaryOf, WIDGET_EVENTS } from './widgetKinds.view.ts';
import styles from './studio.view.module.css';

type Binding = AppDefinition['events'][number];
type Effect = Binding['effects'][number];

const EFFECTS: { value: Effect['kind']; label: string }[] = [
  { value: 'setVariable', label: 'Set a variable' }, { value: 'clearVariable', label: 'Clear a variable' }, { value: 'navigate', label: 'Go to a page' },
  { value: 'openObjectView', label: 'Open the picked object' }, { value: 'openActionForm', label: 'Open an Action form' }, { value: 'openAsk', label: 'Open Ask' },
  { value: 'refreshWidget', label: 'Refresh a widget' },
];

/** A new effect of a kind, bound to the first of the app's things that fits. */
function blankEffect(kind: Effect['kind'], def: AppDefinition): Effect {
  const variables = Object.keys(def.variables);
  const selections = Object.entries(def.variables).filter(([, v]) => v.kind === 'selection').map(([n]) => n);
  const widgets = def.pages.flatMap((p) => p.widgets.map((w) => w.id));
  switch (kind) {
    case 'setVariable': return { kind, variable: variables[0] ?? '', from: variables[1] ?? variables[0] ?? '' };
    case 'clearVariable': return { kind, variable: variables[0] ?? '' };
    case 'navigate': return { kind, pageId: def.pages[0]?.id ?? '' };
    case 'openObjectView': return { kind, variable: selections[0] ?? '' };
    case 'openActionForm': return { kind, actionTypeId: '', params: selections[0] === undefined ? {} : { target: selections[0] } };
    case 'openAsk': return { kind, scope: [] };
    case 'refreshWidget': return { kind, widget: widgets[0] ?? '' };
  }
}

export function Events({ def, onChange }: { def: AppDefinition; onChange: (d: AppDefinition) => void }) {
  const widgets = def.pages.flatMap((p) => p.widgets.map((w) => ({ w, page: p.title })));
  const emitting = widgets.filter(({ w }) => WIDGET_EVENTS[w.kind].length > 0);
  const widgetOptions = (all: typeof widgets) => all.map(({ w, page }) => ({
    value: w.id, label: `${kindLabel(w.kind)}${summaryOf(w) === '' ? '' : ` · ${summaryOf(w)}`}${def.pages.length > 1 ? ` (${page})` : ''}`,
  }));
  const variableOptions = (kind?: string) => Object.entries(def.variables).filter(([, v]) => kind === undefined || v.kind === kind).map(([n]) => ({ value: n, label: n }));
  const actionTypes = useQuery('listActionTypes', def.events.some((b) => b.effects.some((e) => e.kind === 'openActionForm')) ? { query: { status: 'confirmed' } } : null);
  const set = (i: number, b: Binding) => onChange({ ...def, events: def.events.map((x, j) => (j === i ? b : x)) });
  const add = () => {
    const first = emitting[0]?.w;
    if (first === undefined) return;
    onChange({ ...def, events: [...def.events, { source: { widget: first.id, event: WIDGET_EVENTS[first.kind][0]! }, effects: [blankEffect('refreshWidget', def)] }] });
  };

  return (
    <Section title="Events" description="What happens when people use a widget: when it is clicked or something in it is picked, and only if a condition holds, the effects in order.">
      <div className={styles.stackTight}>
        {def.events.length === 0 ? <p className={styles.muted}>Nothing happens yet beyond what each widget does itself.</p> : null}
        <ol className={styles.listItems}>
          {def.events.map((b, i) => {
            const source = widgets.find(({ w }) => w.id === b.source.widget)?.w;
            return (
              <li key={i} className={styles.card} aria-label={`Event ${i + 1}`}>
                <div className={styles.inspectorHead}>
                  <strong>Event {i + 1}</strong>
                  <IconButton size="sm" icon="trash" label={`Remove event ${i + 1}`} onClick={() => onChange({ ...def, events: def.events.filter((_x, j) => j !== i) })} />
                </div>
                <SelectField label="When" value={b.source.widget} placeholder="Choose a widget" options={widgetOptions(emitting)}
                  onChange={(e) => {
                    const w = widgets.find((x) => x.w.id === e.target.value)?.w;
                    set(i, { ...b, source: { widget: e.target.value, event: w === undefined ? b.source.event : WIDGET_EVENTS[w.kind][0] ?? b.source.event } });
                  }} />
                {source !== undefined && WIDGET_EVENTS[source.kind].length > 1 ? (
                  <SelectField label="Happens" value={b.source.event} onChange={(e) => set(i, { ...b, source: { ...b.source, event: e.target.value } })}
                    options={WIDGET_EVENTS[source.kind].map((x) => ({ value: x, label: EVENT_LABEL[x] ?? x }))} />
                ) : source !== undefined ? <p className={styles.muted}>When {EVENT_LABEL[b.source.event] ?? b.source.event}.</p> : null}
                <TextField label="Only if (optional)" className={styles.mono} value={b.condition ?? ''} placeholder="size(picked) > 0" hint="A CEL condition over the variables; Studio evaluates it."
                  onChange={(e) => {
                    const { condition: _c, ...rest } = b;
                    set(i, e.target.value.trim() === '' ? rest : { ...b, condition: e.target.value });
                  }} />
                <fieldset className={styles.fieldset}>
                  <legend>Then</legend>
                  <ol className={styles.stepRows}>
                    {b.effects.map((effect, k) => {
                      const put = (next: Effect) => set(i, { ...b, effects: b.effects.map((x, j) => (j === k ? next : x)) });
                      return (
                        <li key={k} className={styles.stepRow}>
                          <SelectField label={`Effect ${k + 1}`} value={effect.kind} options={EFFECTS} onChange={(e) => put(blankEffect(e.target.value as Effect['kind'], def))} />
                          {effect.kind === 'setVariable' ? (
                            <>
                              <SelectField label={`Effect ${k + 1} sets`} value={effect.variable} placeholder="Choose a variable" options={variableOptions()} onChange={(e) => put({ ...effect, variable: e.target.value })} />
                              <SelectField label={`Effect ${k + 1} to`} value={effect.from} placeholder="Choose a variable" options={variableOptions()} onChange={(e) => put({ ...effect, from: e.target.value })} />
                            </>
                          ) : effect.kind === 'clearVariable' ? (
                            <SelectField label={`Effect ${k + 1} clears`} value={effect.variable} placeholder="Choose a variable" options={variableOptions()} onChange={(e) => put({ ...effect, variable: e.target.value })} />
                          ) : effect.kind === 'navigate' ? (
                            <SelectField label={`Effect ${k + 1} goes to`} value={effect.pageId} options={def.pages.map((p) => ({ value: p.id, label: p.title }))} onChange={(e) => put({ ...effect, pageId: e.target.value })} />
                          ) : effect.kind === 'openObjectView' ? (
                            <SelectField label={`Effect ${k + 1} opens what is picked into`} value={effect.variable} placeholder="Choose a selection" options={variableOptions('selection')} onChange={(e) => put({ ...effect, variable: e.target.value })} />
                          ) : effect.kind === 'openActionForm' ? (
                            <>
                              <SelectField label={`Effect ${k + 1} opens`} value={effect.actionTypeId} placeholder={actionTypes.data === undefined ? 'Listing…' : 'Choose an Action'}
                                options={(actionTypes.data?.actionTypes ?? []).map((a) => ({ value: a.id, label: a.displayName }))} onChange={(e) => put({ ...effect, actionTypeId: e.target.value })} />
                              <SelectField label={`Effect ${k + 1} on the object picked into`} value={Object.values(effect.params)[0] ?? ''} placeholder="Nothing" options={variableOptions('selection')}
                                onChange={(e) => put({ ...effect, params: e.target.value === '' ? {} : { target: e.target.value } })} />
                            </>
                          ) : effect.kind === 'openAsk' ? (
                            <fieldset className={styles.bare}>
                              <legend className={styles.muted}>About</legend>
                              <div className={styles.checks}>{Object.keys(def.variables).map((n) => (
                                <Checkbox key={n} label={n} checked={effect.scope.includes(n)} onChange={(e) => put({ ...effect, scope: e.target.checked ? [...effect.scope, n] : effect.scope.filter((x) => x !== n) })} />
                              ))}</div>
                            </fieldset>
                          ) : (
                            <SelectField label={`Effect ${k + 1} refreshes`} value={effect.widget} placeholder="Choose a widget" options={widgetOptions(widgets)} onChange={(e) => put({ ...effect, widget: e.target.value })} />
                          )}
                          <IconButton size="sm" icon="trash" label={`Remove effect ${k + 1}`} disabled={b.effects.length <= 1} onClick={() => set(i, { ...b, effects: b.effects.filter((_x, j) => j !== k) })} />
                        </li>
                      );
                    })}
                  </ol>
                  <Button size="sm" variant="ghost" icon="plus" disabled={b.effects.length >= 8} onClick={() => set(i, { ...b, effects: [...b.effects, blankEffect('refreshWidget', def)] })}>
                    {b.effects.length >= 8 ? 'Eight effects at most' : 'Add an effect'}
                  </Button>
                </fieldset>
              </li>
            );
          })}
        </ol>
        <Button icon="plus" disabled={emitting.length === 0} onClick={add}>{emitting.length === 0 ? 'Add a widget people can use first' : 'Add an event'}</Button>
      </div>
    </Section>
  );
}
