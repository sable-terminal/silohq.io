// The consultation endpoints (8 Dec 2026):
//   GET  /api/v1/consultations/slots?from=YYYY-MM-DD&to=YYYY-MM-DD   the times that can be booked, from the provider
//   POST /api/v1/consultations                                          a booking, confirmed by the provider before it is answered
// Only what is needed to prepare for the conversation: no telephone, turnover, budget or headcount.

import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);

/** The topics a person may choose, by the name the site sends and the words the team reads. */
export const TOPICS = {
  'ai-strategy': 'AI adoption and strategy',
  'process-improvement': 'Business process improvement',
  'systems-integration': 'Enterprise systems integration',
  'intelligent-automation': 'Intelligent automation',
  'operational-efficiency': 'Operational efficiency',
  'digital-transformation': 'Digital transformation',
  'engineering-workflows': 'Engineering and technical workflows',
  'growth-strategy': 'Business growth and commercial strategy',
  other: 'Other',
} as const;

export type Topic = keyof typeof TOPICS;

const isTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');

export const slotsQuery = z.object({ from: day.optional(), to: day.optional() });

export const slotsResponse = z.object({
  /** The time zone the offered days are counted in (the team's). */
  timeZone: z.string(),
  durationMinutes: z.number(),
  /** The weekdays offered, as three-letter names. */
  days: z.array(z.string()),
  slots: z.array(z.object({ start: z.string(), end: z.string() })),
});

const campaignValue = text(100).optional();

export const consultationRequest = z.strictObject({
  name: text(200).min(1, 'Your name, please.'),
  email: z.string().trim().max(320).pipe(z.email('A work email address we can send the invitation to.')),
  company: text(200).min(1, 'The organisation you work for.'),
  jobTitle: text(200).min(1, 'Your job title.'),
  topic: z.enum(Object.keys(TOPICS) as [Topic, ...Topic[]], 'Choose what you would like to talk about.'),
  message: text(2000).min(1, 'A few words about what you would like to discuss.'),
  /** The time chosen, in UTC, as the slots gave it. */
  start: z.iso.datetime({ offset: true, message: 'Choose a time.' }),
  /** The person's own time zone, for their invitation. */
  timeZone: z.string().max(64).refine(isTimeZone, 'A time zone such as Europe/London.'),
  industry: z.union([z.literal(''), z.string().max(60).regex(/^[a-z]+(?:-[a-z]+)*$/, 'Choose an industry from the list.')])
    .optional().transform((v) => (v === undefined || v === '' ? null : v)),
  /** The site page the person came from, such as /solutions/manufacturing. */
  originPage: z.string().max(200).regex(/^\/[\w\-/]*$/, 'A page of this site.').optional(),
  campaign: z.strictObject({ source: campaignValue, medium: campaignValue, campaign: campaignValue, term: campaignValue, content: campaignValue }).optional(),
  /** Separate from booking, and never required. */
  marketingConsent: z.boolean().default(false),
  /** Left empty by people; a form-filling program fills it, and its booking is refused. */
  website: z.string().max(500).optional(),
});

export type ConsultationRequest = z.infer<typeof consultationRequest>;

export const consultationResponse = z.object({
  /** A short reference the person may quote. */
  reference: z.string(),
  /** True once the provider has confirmed the booking; false where it holds it for a person to confirm. */
  confirmed: z.boolean(),
  start: z.string(),
  end: z.string(),
  durationMinutes: z.number(),
  host: z.string().nullable(),
  /** Where the provider sent the calendar invitation. */
  invitationTo: z.string(),
  rescheduleUrl: z.string(),
  cancelUrl: z.string(),
});

export type ConsultationResponse = z.infer<typeof consultationResponse>;
