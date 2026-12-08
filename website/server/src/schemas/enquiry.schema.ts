// An enquiries row as SQLite or Postgres returns it, checked into the model.

import { z } from 'zod';
import type { Enquiry } from '../models/enquiry.model.ts';

export const enquiryRow = z.object({
  id: z.string(),
  received_at: z.string(),
  name: z.string(),
  email: z.string(),
  company: z.string(),
  role: z.string().nullable(),
  interest: z.enum(['demonstration', 'pilot', 'other']),
  message: z.string().nullable(),
  industry: z.string().nullable(),
  notified_at: z.string().nullable(),
  notify_attempts: z.coerce.number().int(),
  last_error: z.string().nullable(),
}).transform((r): Enquiry => ({
  id: r.id, receivedAt: r.received_at, name: r.name, email: r.email, company: r.company, role: r.role, interest: r.interest,
  message: r.message, industry: r.industry, notifiedAt: r.notified_at, notifyAttempts: r.notify_attempts, lastError: r.last_error,
}));
