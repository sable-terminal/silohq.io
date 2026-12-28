// The site's facts and its map, in one place (ENG-704, 22 December 2026: three pages, Tommy's copy).

export const SITE = {
  name: 'Silo',
  company: 'Silo Technologies Ltd',
  tagline: 'Intelligence without boundaries.',
  description: 'Connect the systems you already use. Give your teams one place to do their work, spot costly problems earlier and test decisions before they act.',
  /** The address the site is published at. Set NEXT_PUBLIC_SITE_URL where it is built. */
  url: process.env.NEXT_PUBLIC_SITE_URL ?? 'https://silohq.io',
  /** The published contact address (8 Dec 2026). */
  contactEmail: 'hello@silohq.io' as string | undefined,
  /** The company number and registered office, as Companies House holds them: a UK company's website must show them. */
  registration: {
    number: '16676782',
    office: 'Cell Block Studios College Road, H M Naval Base, Portsmouth, Hampshire, England, PO1 3LJ',
  } as { number: string; office: string } | undefined,
  /**
   * The company's Cyber Essentials certificate (issued by The IASME Consortium Ltd), as the certificate registry holds
   * it: `badge` is the registry's live badge, `certificate` the page that shows whether the certificate is current.
   */
  cyberEssentials: {
    badge: 'https://registry.blockmarktech.com/certificates/186ec73d-e0af-4fca-87f8-87c8556a0afe/widget/?tooltip_position=bottom_left&theme=transparent&hover=t',
    certificate: 'https://registry.blockmarktech.com/certificates/186ec73d-e0af-4fca-87f8-87c8556a0afe/?source=WEB',
  } as { badge: string; certificate: string } | undefined,
} as const;

export interface NavLink { href: string; label: string }

/** The header's links: every page the site has (privacy is in the footer). */
export const NAV: readonly NavLink[] = [
  { href: '/solution', label: 'Solution' },
  { href: '/team', label: 'Team' },
];

/** Where "Let's talk" goes on every page: the form at its foot. */
export const TALK_HREF = '#talk';

/** Every page, for the sitemap. */
export const PAGES: readonly string[] = ['/', '/solution', '/team', '/privacy'];
