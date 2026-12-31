// The widget catalogue as the editor offers it (spec 35.5): each kind's name, what it does in a
// line, its icon and the size it takes when added, and a widget's summary for its frame and the
// page's outline: what it shows, in the author's own names.

import type { IconName } from '../../components/icon.component.tsx';
import type { AppWidget } from './runtime.view.ts';

export type Kind = AppWidget['kind'];

export const KINDS: readonly { kind: Kind; label: string; hint: string; icon: IconName; size: readonly [number, number] }[] = [
  { kind: 'objectTable', label: 'Object table', hint: 'Objects in rows; a row can be picked', icon: 'table', size: [12, 6] },
  { kind: 'objectList', label: 'Object list', hint: 'Objects as cards', icon: 'files', size: [6, 6] },
  { kind: 'propertyList', label: 'Property list', hint: 'The picked object\'s properties', icon: 'info', size: [4, 6] },
  { kind: 'objectViewEmbed', label: 'Object view', hint: 'The picked object\'s own view', icon: 'object', size: [6, 8] },
  { kind: 'metric', label: 'Metric', hint: 'One number over a set', icon: 'sparkle', size: [3, 2] },
  { kind: 'chart', label: 'Chart', hint: 'A set grouped and measured', icon: 'chart', size: [6, 6] },
  { kind: 'filterControls', label: 'Filter controls', hint: 'Facets and a search that narrow a set', icon: 'filter', size: [12, 2] },
  { kind: 'actionButton', label: 'Action button', hint: 'A button that opens an Action', icon: 'play', size: [3, 2] },
  { kind: 'actionForm', label: 'Action form', hint: 'An Action\'s form, in place', icon: 'edit', size: [6, 6] },
  { kind: 'approvalInbox', label: 'Approval inbox', hint: 'What waits for the viewer\'s decision', icon: 'check', size: [6, 6] },
  { kind: 'timeline', label: 'Timeline', hint: 'The picked object\'s history', icon: 'clock', size: [6, 6] },
  { kind: 'markdown', label: 'Text', hint: 'Headings, text and counts', icon: 'document', size: [6, 2] },
  { kind: 'askPanel', label: 'Ask panel', hint: 'Ask, about what the app holds', icon: 'ask', size: [4, 8] },
  { kind: 'map', label: 'Map', hint: 'A set where its objects are', icon: 'map', size: [6, 8] },
  { kind: 'canvasEmbed', label: 'Clone Canvas', hint: 'A set as live clones', icon: 'clones', size: [12, 8] },
  { kind: 'scenarioControl', label: 'Simulation control', hint: 'Choose a simulation branch', icon: 'scenarios', size: [4, 2] },
  { kind: 'custom', label: 'Custom piece', hint: 'Drawn by code you or Silo write, for what nothing else shows', icon: 'code', size: [6, 6] },
];

/** Each kind's events, as the definition allows them (definition.contract.ts WIDGET_EVENTS; a test keeps the two the same). */
export const WIDGET_EVENTS: Readonly<Record<Kind, readonly string[]>> = {
  objectTable: ['selectionChanged'], objectList: ['selectionChanged'], propertyList: [], objectViewEmbed: [], canvasEmbed: ['selectionChanged'],
  chart: ['elementSelected'], metric: [], filterControls: ['changed'], actionForm: ['submitted'], actionButton: ['clicked'], askPanel: [],
  approvalInbox: ['decided'], scenarioControl: ['changed'], map: ['selectionChanged'], timeline: [], markdown: [], custom: ['selectionChanged'],
};

/** An event as a sentence ends: "When the table …". */
export const EVENT_LABEL: Readonly<Record<string, string>> = {
  selectionChanged: 'something is picked', elementSelected: 'a part is selected', changed: 'it changes', submitted: 'it is submitted',
  clicked: 'it is clicked', decided: 'a decision is made',
};

export const kindLabel = (kind: string) => KINDS.find((k) => k.kind === kind)?.label ?? kind;
export const sizeOf = (kind: Kind): readonly [number, number] => KINDS.find((k) => k.kind === kind)?.size ?? [6, 6];

/** What a widget shows, in the author's names: its set or selection, a button's label, a text's first words. */
export function summaryOf(w: AppWidget): string {
  if (w.kind === 'markdown') return w.text.trim() === '' ? '' : w.text.trim().split('\n')[0]!.replace(/^#+\s*/, '').slice(0, 40);
  if (w.kind === 'actionButton') return w.label;
  if (w.kind === 'metric' && w.metricId !== undefined) return 'one of your metrics';
  if ('source' in w) return w.source ?? '';
  if ('target' in w) return w.target;
  if (w.kind === 'scenarioControl') return w.variable;
  if (w.kind === 'custom') return w.sources.map((s) => s.variable).join(', ');
  return '';
}
