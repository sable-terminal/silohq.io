// The site's facts and its map, in one place. Anything a founder must confirm before the site is published is marked
// "To confirm" (and listed in docs/siloWebsite.doc.md).

import { INDUSTRIES, industryHref } from '../content/industries.content.ts';

export const SITE = {
  name: 'Silo',
  company: 'Silo Technologies Ltd',
  tagline: 'Intelligence without boundaries.',
  positioning: 'The intelligence layer for your entire organisation.',
  description:
    'Silo is the intelligence layer for your entire organisation. Connect your existing systems, understand how your organisation operates and turn complex business processes into intelligent, governed workflows.',
  /** To confirm: the address the site is published at. Set NEXT_PUBLIC_SITE_URL where it is built. */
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
   * it: `badge` is the registry's live badge, `certificate` the page that shows whether the certificate is current. The
   * footer shows the badge; it is the one certification the site claims.
   */
  cyberEssentials: {
    badge: 'https://registry.blockmarktech.com/certificates/186ec73d-e0af-4fca-87f8-87c8556a0afe/widget/?tooltip_position=bottom_left&theme=transparent&hover=t',
    certificate: 'https://registry.blockmarktech.com/certificates/186ec73d-e0af-4fca-87f8-87c8556a0afe/?source=WEB',
  } as { badge: string; certificate: string } | undefined,
} as const;

export interface NavLink {
  href: string;
  label: string;
  /** One line under the label, in the header's menus. */
  hint?: string;
}

export interface NavGroup {
  label: string;
  href: string;
  links: readonly NavLink[];
  /** A long menu is laid out in two columns. */
  columns?: 2;
}

/** The header's menus and the footer's columns: every page and section the site has, and nothing it does not. */
export const NAV: readonly NavGroup[] = [
  {
    label: 'Platform',
    href: '/platform',
    links: [
      { href: '/platform', label: 'Overview', hint: 'How Silo fits across your systems' },
      { href: '/platform#connectivity', label: 'Connectivity', hint: 'Connect systems without rebuilding them' },
      { href: '/platform#intelligence', label: 'Intelligence', hint: 'One model of your organisation' },
      { href: '/platform#simulation', label: 'Simulation', hint: 'Explore outcomes before deciding' },
      { href: '/platform#work', label: 'Skills and work', hint: 'Business processes, carried out with checks' },
      { href: '/platform#action', label: 'Governed action', hint: 'Changes with approval and a receipt' },
    ],
  },
  {
    label: 'Solutions',
    href: '/solutions',
    columns: 2,
    links: [
      { href: '/solutions', label: 'All industries', hint: 'One platform, adapted to yours' },
      ...INDUSTRIES.map((i) => ({ href: industryHref(i.slug), label: i.name })),
    ],
  },
  {
    label: 'Security',
    href: '/security',
    links: [
      { href: '/security', label: 'Overview', hint: 'How Silo keeps control' },
      { href: '/security#architecture', label: 'Architecture', hint: 'Where Silo runs and what it holds' },
      { href: '/security#governance', label: 'Governance', hint: 'Approvals, evidence and audit' },
      { href: '/security#data', label: 'Data handling', hint: 'Read in place, copies by choice' },
      { href: '/security#access', label: 'Access controls', hint: 'Sign-in, permissions and markings' },
    ],
  },
  {
    label: 'Company',
    href: '/company',
    links: [
      { href: '/company', label: 'Mission' },
      { href: '/consultation', label: 'Free consultation', hint: '30 minutes with our leadership team' },
      { href: '/contact', label: 'Contact' },
    ],
  },
];

/** Every page, for the sitemap. */
export const PAGES: readonly string[] = ['/', '/platform', '/solutions', ...INDUSTRIES.map((i) => industryHref(i.slug)), '/security', '/company', '/consultation', '/contact', '/privacy'];

/** The site's one call to action. */
export const DEMO_HREF = '/contact';
