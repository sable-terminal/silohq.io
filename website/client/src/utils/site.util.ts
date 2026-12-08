// The site's facts and its map, in one place. Anything a founder must confirm before the site is published is marked
// "To confirm" (and listed in docs/siloWebsite.doc.md).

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
    links: [
      { href: '/solutions', label: 'Overview', hint: 'Where Silo fits, by sector' },
      { href: '/solutions#operations', label: 'Enterprise operations' },
      { href: '/solutions#manufacturing', label: 'Manufacturing' },
      { href: '/solutions#engineering', label: 'Engineering' },
      { href: '/solutions#logistics', label: 'Logistics' },
      { href: '/solutions#construction', label: 'Construction' },
      { href: '/solutions#energy', label: 'Energy and utilities' },
      { href: '/solutions#defence', label: 'Defence' },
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
      { href: '/contact', label: 'Contact' },
    ],
  },
];

/** Every page, for the sitemap. */
export const PAGES = ['/', '/platform', '/solutions', '/security', '/company', '/contact', '/privacy'] as const;

/** The site's one call to action. */
export const DEMO_HREF = '/contact';
