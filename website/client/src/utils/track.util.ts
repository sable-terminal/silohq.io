// The site's events (8 Dec 2026): how far people get towards a consultation, never who they are. The site has no
// analytics platform (its privacy notice says so), so an event leaves nothing the browser sends anywhere: it is pushed
// to window.dataLayer when a platform has put one there, and dispatched as a "silo:track" DOM event. Only the event's
// name and a few non-personal facts (an industry, a page path, a step) are ever passed: never a name, an address, a
// message or anything typed.

export type TrackEvent =
  | 'consultation_cta_clicked'
  | 'consultation_page_viewed'
  | 'consultation_form_started'
  | 'consultation_details_completed'
  | 'consultation_scheduling_reached'
  | 'consultation_booked';

export type TrackFacts = Partial<Record<'industry' | 'origin' | 'placement' | 'confirmed', string | undefined>>;

export function track(event: TrackEvent, facts: TrackFacts = {}): void {
  if (typeof window === 'undefined') return;
  const entry = { event, ...Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined)) };
  const layer = (window as unknown as { dataLayer?: unknown[] }).dataLayer;
  if (Array.isArray(layer)) layer.push(entry);
  window.dispatchEvent(new CustomEvent('silo:track', { detail: entry }));
}
