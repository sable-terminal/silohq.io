// Where a person came from, kept in their own browser for the visit (sessionStorage, never a cookie) and sent only with
// a consultation booking: the campaign tags of the link they arrived by (utm_source and the rest), and the page of this
// site they were on before the consultation page.

const CAMPAIGN = 'silo.campaign';
const PREVIOUS = 'silo.previousPage';
const TAGS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

export type Campaign = Partial<Record<(typeof TAGS)[number], string>>;

const store = (): Storage | undefined => {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
};

/** The first campaign tags of the visit are kept; later pages without tags leave them as they are. */
export function rememberCampaign(search: string): void {
  const params = new URLSearchParams(search);
  const found: Campaign = {};
  for (const tag of TAGS) {
    const value = params.get(`utm_${tag}`)?.trim().slice(0, 100);
    if (value) found[tag] = value;
  }
  const s = store();
  if (s !== undefined && Object.keys(found).length > 0 && s.getItem(CAMPAIGN) === null) s.setItem(CAMPAIGN, JSON.stringify(found));
}

export function campaign(): Campaign | undefined {
  try {
    const raw = store()?.getItem(CAMPAIGN);
    return raw ? (JSON.parse(raw) as Campaign) : undefined;
  } catch {
    return undefined;
  }
}

export function rememberPrevious(path: string): void {
  store()?.setItem(PREVIOUS, path.slice(0, 200));
}

export function previousPage(): string | undefined {
  const path = store()?.getItem(PREVIOUS) ?? undefined;
  return path !== undefined && /^\/[\w\-/]*$/.test(path) ? path : undefined;
}
