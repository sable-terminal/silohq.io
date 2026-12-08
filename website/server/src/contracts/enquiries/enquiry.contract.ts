// POST /api/v1/enquiries: someone asks for a demonstration, a pilot conversation or something else, from the website.
// Only what is needed to reply: who they are, where they work, how to reach them, and what they want to talk about.

import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);

export const enquiryRequest = z.strictObject({
  name: text(200).min(1, 'Your name, please.'),
  email: z.string().trim().max(320).pipe(z.email('A work email address we can reply to.')),
  company: text(200).min(1, 'The organisation you work for.'),
  role: text(200).optional().transform((v) => (v === undefined || v === '' ? null : v)),
  interest: z.enum(['demonstration', 'pilot', 'other'], 'Choose what you would like to talk about.'),
  message: text(4000).optional().transform((v) => (v === undefined || v === '' ? null : v)),
  /** The industry the person started from or chose: a page's name in the site's address, such as "manufacturing". */
  industry: z.union([z.literal(''), z.string().max(60).regex(/^[a-z]+(?:-[a-z]+)*$/, 'Choose an industry from the list.')])
    .optional().transform((v) => (v === undefined || v === '' ? null : v)),
  /** Left empty by people; a form-filling program fills it, and its enquiry is quietly dropped. */
  website: z.string().max(500).optional(),
});

export type EnquiryRequest = z.infer<typeof enquiryRequest>;

export const enquiryResponse = z.object({
  /** A short reference the person may quote. */
  reference: z.string(),
});

export type EnquiryResponse = z.infer<typeof enquiryResponse>;
