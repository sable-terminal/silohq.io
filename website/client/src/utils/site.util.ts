// The site's facts in one place.

export const SITE = {
  name: 'Silo',
  company: 'Silo Technologies Ltd',
  tagline: 'Intelligence without boundaries.',
  description: 'Silo is the intelligence layer for your entire organisation. It connects your existing systems, understands how your business operates and lets your people investigate, reason, simulate and act across the organisation.',
  /** Where enquiries go. To confirm before the site is published. */
  contactEmail: 'hello@silohq.io',
} as const;

/** An email to Silo with its subject filled in: every "talk to us" on the site. */
export const contactHref = (subject: string): string => `mailto:${SITE.contactEmail}?subject=${encodeURIComponent(subject)}`;
