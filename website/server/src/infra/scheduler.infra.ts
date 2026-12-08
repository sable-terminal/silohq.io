// The scheduling provider, behind one small interface: the times that can be booked, making a booking, and where a person
// changes it. Cal.com (hosted API v2, read 8 Dec 2026: https://cal.com/docs/api-reference/v2) is the one provider; the
// team's availability, round robin between its hosts, calendar conflicts, buffers, video links, invitations, confirmation
// and reminder emails are all Cal.com's, set on the event type. Nothing here works out availability itself.

import { z } from 'zod';

export interface Slot {
  /** UTC, ISO 8601. */
  start: string;
  end: string;
}

export interface BookingRequest {
  /** UTC, ISO 8601: one of the slots. */
  start: string;
  name: string;
  email: string;
  timeZone: string;
  /** Short values kept with the booking at the provider (never the person's description of their challenge). */
  metadata: Record<string, string>;
}

export interface ProviderBooking {
  uid: string;
  start: string;
  end: string;
  /** The provider's own word: accepted, pending, and so on. */
  status: string;
  host: { name: string; email: string } | undefined;
}

/** rejected: the provider refused the booking (most often, the time has just been taken); failed: it could not be asked. */
export class SchedulerError extends Error {
  readonly kind: 'rejected' | 'failed';
  readonly status: number | undefined;

  constructor(kind: 'rejected' | 'failed', message: string, status?: number) {
    super(message);
    this.name = 'SchedulerError';
    this.kind = kind;
    this.status = status;
  }
}

export interface Scheduler {
  slots(start: string, end: string): Promise<Slot[]>;
  book(request: BookingRequest): Promise<ProviderBooking>;
  /** Where the person reschedules or cancels this booking themselves. */
  links(uid: string): { reschedule: string; cancel: string };
}

export interface CalcomConfig {
  apiUrl: string;
  apiKey: string;
  eventTypeId: number;
  /** The provider's web app, where a person manages a booking. */
  appUrl: string;
  durationMinutes: number;
}

const SLOTS_VERSION = '2024-09-04';
const BOOKINGS_VERSION = '2026-02-25';
const TIMEOUT_MS = 15_000;

/** The slots answer: by date, each a start (with format=range, an end too); the docs show both a string and an object. */
const slotsAnswer = z.object({
  data: z.record(z.string(), z.array(z.union([z.string(), z.object({ start: z.string(), end: z.string().optional() })]))),
});

const bookingAnswer = z.object({
  data: z.object({
    uid: z.string(),
    start: z.string(),
    end: z.string(),
    status: z.string(),
    hosts: z.array(z.object({ name: z.string(), email: z.string() })).default([]),
  }),
});

export function createCalcomScheduler(config: CalcomConfig, fetchImpl: typeof fetch = fetch): Scheduler {
  const base = config.apiUrl.replace(/\/$/, '');
  const app = config.appUrl.replace(/\/$/, '');
  const headers = (version: string) => ({ authorization: `Bearer ${config.apiKey}`, 'cal-api-version': version });

  async function call(url: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new SchedulerError('failed', 'the scheduling provider could not be reached');
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403 && res.status !== 429) {
      throw new SchedulerError('rejected', 'the scheduling provider refused the request', res.status);
    }
    if (!res.ok) throw new SchedulerError('failed', 'the scheduling provider answered with an error', res.status);
    return res.json();
  }

  return {
    async slots(start, end) {
      const query = new URLSearchParams({ eventTypeId: String(config.eventTypeId), start, end, timeZone: 'UTC', format: 'range' });
      const parsed = slotsAnswer.safeParse(await call(`${base}/slots?${query}`, { headers: headers(SLOTS_VERSION) }));
      if (!parsed.success) throw new SchedulerError('failed', 'the scheduling provider sent slots in an unexpected form');
      const slots: Slot[] = [];
      for (const list of Object.values(parsed.data.data)) {
        for (const item of list) {
          const from = new Date(typeof item === 'string' ? item : item.start);
          const to = typeof item === 'string' || item.end === undefined
            ? new Date(from.getTime() + config.durationMinutes * 60_000) : new Date(item.end);
          if (!Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime())) slots.push({ start: from.toISOString(), end: to.toISOString() });
        }
      }
      return slots.sort((a, b) => a.start.localeCompare(b.start));
    },

    async book(request) {
      const body = {
        start: request.start,
        eventTypeId: config.eventTypeId,
        attendee: { name: request.name, email: request.email, timeZone: request.timeZone, language: 'en' },
        metadata: request.metadata,
      };
      const parsed = bookingAnswer.safeParse(await call(`${base}/bookings`, {
        method: 'POST',
        headers: { ...headers(BOOKINGS_VERSION), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }));
      if (!parsed.success) throw new SchedulerError('failed', 'the scheduling provider sent a booking in an unexpected form');
      const b = parsed.data.data;
      const host = b.hosts[0];
      return {
        uid: b.uid,
        start: new Date(b.start).toISOString(),
        end: new Date(b.end).toISOString(),
        status: b.status,
        host: host === undefined ? undefined : { name: host.name, email: host.email },
      };
    },

    // The provider's own pages for a booking: to be confirmed against the links in its first confirmation email.
    links(uid) {
      const id = encodeURIComponent(uid);
      return { reschedule: `${app}/reschedule/${id}`, cancel: `${app}/booking/${id}?cancel=true` };
    },
  };
}
