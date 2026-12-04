// D426: one object's history across systems, newest first, from what Silo reads of it without keeping a copy:
// - the dated records linked to it, each from the system holding it (an order placed, a delivery received, an
//   inspection failed), as its object view reads them;
// - its own dates (registered on, last serviced);
// - the changes made to it through Silo (its commits: who, which fields, verified or not);
// - its observed changes, where a Capture Silo keeps them.
// Pure: the object view, the commits and the changes come in; the events go out.

export type HistoryKind = 'linked' | 'own' | 'action' | 'change';

export interface HistoryEvent {
  /** When: a date (YYYY-MM-DD) or an instant. */
  at: string;
  kind: HistoryKind;
  /** What happened, in a few words. */
  text: string;
  /** Where it was read or who did it. */
  detail: string;
  /** A linked record's object, to open. */
  object?: { objectTypeId: string; objectId: string } | undefined;
}

interface ViewLike {
  properties: { apiName: string; displayName: string; dataType: string; state: string; value: unknown }[];
  links: { name: string; refusal: unknown; dated?: { displayName: string } | undefined;
    objects: { id: string; objectTypeId: string; title: unknown; at?: string | null | undefined; references: { connectionId: string }[] }[] }[];
}
interface CommitLike { committedAt: string; fieldsChanged: string[]; outcome: string; authorMembershipId: string; revertsCommitId: string | null }
interface ChangeLike { observedAt: string; property: string; previousValue: unknown; newValue: unknown; withheld: string | null }

interface Names {
  connection: (id: string) => string;
  person: (id: string) => string;
  property: (apiName: string) => string;
  value: (v: unknown) => string;
}

const DATED = new Set(['date', 'timestamp']);
/** Instants and dates compared as the time they name; a date as the start of its day. */
const when = (at: string): number => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00:00Z` : at);

export function historyOf(view: ViewLike, commits: readonly CommitLike[] | undefined, changes: readonly ChangeLike[] | undefined, names: Names): HistoryEvent[] {
  const events: HistoryEvent[] = [];
  for (const p of view.properties) {
    if (!DATED.has(p.dataType) || p.state === 'disputed' || typeof p.value !== 'string' || Number.isNaN(when(p.value))) continue;
    events.push({ at: p.value, kind: 'own', text: p.displayName, detail: 'its own date' });
  }
  for (const l of view.links) {
    if (l.refusal !== null) continue;
    for (const o of l.objects) {
      if (o.at === null || o.at === undefined || Number.isNaN(when(o.at))) continue;
      const systems = [...new Set(o.references.map((r) => names.connection(r.connectionId)))].join(', ');
      events.push({
        at: o.at, kind: 'linked', text: `${l.name}: ${o.title === null || o.title === undefined ? 'one record' : String(o.title)}`,
        detail: [l.dated?.displayName, systems === '' ? undefined : `in ${systems}`].filter(Boolean).join(' · '),
        object: { objectTypeId: o.objectTypeId, objectId: o.id },
      });
    }
  }
  for (const c of commits ?? []) {
    const fields = c.fieldsChanged.map(names.property).join(', ');
    events.push({
      at: c.committedAt, kind: 'action',
      text: c.revertsCommitId !== null ? `Undone through Silo${fields === '' ? '' : `: ${fields}`}` : `Changed through Silo${fields === '' ? '' : `: ${fields}`}`,
      detail: `by ${names.person(c.authorMembershipId)} · ${c.outcome === 'verified' ? 'checked in the system' : c.outcome === 'diverged' ? 'the system holds something else' : 'it failed'}`,
    });
  }
  for (const x of changes ?? []) {
    events.push({
      at: x.observedAt, kind: 'change', text: names.property(x.property),
      detail: x.withheld !== null ? (x.withheld === 'mask' ? 'masked' : 'redacted') : `${names.value(x.previousValue)} → ${names.value(x.newValue)}`,
    });
  }
  return events.sort((a, b) => when(b.at) - when(a.at));
}

export const HISTORY_KINDS: Readonly<Record<HistoryKind, string>> = {
  linked: 'Linked records', own: 'Its dates', action: 'Changes through Silo', change: 'Observed changes',
};
