// A consultations row as SQLite or Postgres returns it, checked into the model.

import { z } from 'zod';
import type { Consultation } from '../models/consultation.model.ts';

export const consultationRow = z.object({
  id: z.string(),
  received_at: z.string(),
  name: z.string(),
  email: z.string(),
  company: z.string(),
  job_title: z.string(),
  topic: z.string(),
  message: z.string(),
  industry: z.string().nullable(),
  origin_page: z.string().nullable(),
  campaign: z.string().nullable(),
  marketing_consent: z.coerce.number().int(),
  attendee_time_zone: z.string(),
  start_at: z.string(),
  end_at: z.string().nullable(),
  status: z.enum(['reserving', 'booked', 'rescheduled', 'unconfirmed', 'cancelled']),
  provider_uid: z.string().nullable(),
  host_key: z.string().nullable(),
  host_name: z.string().nullable(),
  host_email: z.string().nullable(),
  updated_at: z.string(),
  notified_at: z.string().nullable(),
  notify_attempts: z.coerce.number().int(),
  last_error: z.string().nullable(),
}).transform((r): Consultation => ({
  id: r.id, receivedAt: r.received_at, name: r.name, email: r.email, company: r.company, jobTitle: r.job_title, topic: r.topic,
  message: r.message, industry: r.industry, originPage: r.origin_page, campaign: r.campaign, marketingConsent: r.marketing_consent === 1,
  attendeeTimeZone: r.attendee_time_zone, startAt: r.start_at, endAt: r.end_at, status: r.status, providerUid: r.provider_uid,
  hostKey: r.host_key, hostName: r.host_name, hostEmail: r.host_email, updatedAt: r.updated_at, notifiedAt: r.notified_at, notifyAttempts: r.notify_attempts,
  lastError: r.last_error,
}));
