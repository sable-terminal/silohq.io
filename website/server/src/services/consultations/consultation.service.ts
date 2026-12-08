// Complimentary consultations (8 Dec 2026): the times that can be booked, and booking one. The scheduling provider owns
// each host's availability, invitations and reminders. Each host has their own free Cal.com account (round robin is a
// paid Cal.com feature), so the sharing is done here: the times offered are those any host is free for, and a booking
// goes to a host free at that time who has had the fewest consultations lately (another, if the provider refuses it).
// This service also holds the website's own rules:
//   - only the days the team offers (Monday, Tuesday and Friday, in London, by default), whatever the provider offers;
//   - one consultation per email address at a time (the table's unique index; a cancelled one frees the address);
//   - success only once the provider has taken the booking, and its own word for whether it is confirmed.
// The person's address is held before the provider is asked, so two submissions cannot book twice; a booking the provider
// refuses lets the hold go. The team is told after, and retried until it works, as for enquiries.

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { TOPICS, type ConsultationRequest, type ConsultationResponse, type Topic } from '../../contracts/consultations/consultation.contract.ts';
import { log } from '../../infra/logger.infra.ts';
import type { Mailer } from '../../infra/mailer.infra.ts';
import { SchedulerError, type Scheduler, type Slot } from '../../infra/scheduler.infra.ts';
import type { Consultation } from '../../models/consultation.model.ts';
import type { ConsultationRepo } from '../../repos/consultation.repo.ts';
import { AppError, describeError } from '../../utils/errors.util.ts';

export const DURATION_MINUTES = 30;
export const MAX_NOTIFY_ATTEMPTS = 20;
const SLOTS_CACHE_MS = 60_000;

export interface ConsultationRules {
  /** Three-letter weekday names, as en-GB writes them in lower case: mon, tue, fri. */
  days: readonly string[];
  /** The time zone the days are counted in. */
  timeZone: string;
  weeksAhead: number;
}

/** One of the team's hosts: their key (as CALCOM_HOSTS names them) and their own account at the provider. */
export interface Host {
  key: string;
  scheduler: Scheduler;
}

/** How far back consultations are counted when sharing them between hosts. */
const SHARING_DAYS = 30;

export interface ConsultationDeps {
  repo: ConsultationRepo;
  /** None: online booking is not set up; the endpoints say so, and nothing is offered. */
  hosts: readonly Host[];
  mailer: Mailer | undefined;
  /** Who is told, as one address or several, comma-separated. */
  notifyTo: string | undefined;
  /** The webhook's shared secret; undefined: the provider's events are not taken. */
  webhookSecret: string | undefined;
  rules: ConsultationRules;
  now?: () => Date;
}

export const referenceOf = (id: string): string => id.slice(0, 8).toUpperCase();

const weekdayIn = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(new Date(iso)).toLowerCase().slice(0, 3);

const dateIn = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

const notSetUp = () => new AppError('unavailable', 'online booking is not open yet', 'consultation.not_set_up');

export function createConsultationService(deps: ConsultationDeps) {
  const now = deps.now ?? (() => new Date());
  const cache = new Map<string, { at: number; slots: Slot[] }>();

  /** One host's slots between two days, kept for a minute; undefined where their account could not be read. */
  async function hostSlots(host: Host, from: string, to: string): Promise<Slot[] | undefined> {
    const key = `${host.key}|${from}|${to}`;
    const kept = cache.get(key);
    if (kept !== undefined && now().getTime() - kept.at < SLOTS_CACHE_MS) return kept.slots;
    try {
      const slots = await host.scheduler.slots(`${from}T00:00:00.000Z`, `${to}T23:59:59.999Z`);
      cache.set(key, { at: now().getTime(), slots });
      if (cache.size > 200) cache.clear();
      return slots;
    } catch (error) {
      log('warn', 'consultation.slots_failed', { host: host.key, ...describeError(error) });
      return undefined;
    }
  }

  /**
   * The times any host is free for between two days, each with the hosts free then: only on the days offered and still
   * ahead. One host's account failing leaves the others' times; all failing says so.
   */
  async function offered(from: string, to: string): Promise<{ slot: Slot; hosts: Host[] }[]> {
    if (deps.hosts.length === 0) throw notSetUp();
    const read = await Promise.all(deps.hosts.map((h) => hostSlots(h, from, to)));
    if (read.every((r) => r === undefined)) {
      throw new AppError('unavailable', 'available times could not be read just now: please try again shortly', 'consultation.provider_failed');
    }
    const after = now().toISOString();
    const byStart = new Map<string, { slot: Slot; hosts: Host[] }>();
    read.forEach((slots, i) => {
      for (const slot of slots ?? []) {
        if (slot.start <= after || !deps.rules.days.includes(weekdayIn(slot.start, deps.rules.timeZone))) continue;
        const entry = byStart.get(slot.start) ?? { slot, hosts: [] };
        entry.hosts.push(deps.hosts[i]!);
        byStart.set(slot.start, entry);
      }
    });
    return [...byStart.values()].sort((a, b) => a.slot.start.localeCompare(b.slot.start));
  }

  /** The hosts free at a time, fewest consultations lately first (in the order CALCOM_HOSTS lists them, where equal). */
  async function inTurn(hosts: Host[]): Promise<Host[]> {
    const since = new Date(now().getTime() - SHARING_DAYS * 86_400_000).toISOString();
    const counted = await Promise.all(hosts.map(async (h) => ({ h, n: await deps.repo.countForHostSince(h.key, since) })));
    return counted.sort((a, b) => a.n - b.n || deps.hosts.indexOf(a.h) - deps.hosts.indexOf(b.h)).map((c) => c.h);
  }

  /** The window that may be booked: from today, for the weeks ahead the team offers. */
  function window(): { first: string; last: string } {
    const today = now();
    return { first: isoDay(today), last: isoDay(new Date(today.getTime() + deps.rules.weeksAhead * 7 * 86_400_000)) };
  }

  async function notify(c: Consultation): Promise<boolean> {
    if (deps.mailer === undefined || deps.notifyTo === undefined) return false;
    const campaign = c.campaign === null ? 'none' : Object.entries(JSON.parse(c.campaign) as Record<string, string>).map(([k, v]) => `${k}=${v}`).join(', ');
    try {
      await deps.mailer.send({
        to: deps.notifyTo,
        cc: c.hostEmail !== null && !deps.notifyTo.toLowerCase().split(/\s*,\s*/).includes(c.hostEmail.toLowerCase()) ? c.hostEmail : undefined,
        replyTo: c.email,
        subject: `Consultation ${c.status === 'unconfirmed' ? 'awaiting confirmation' : 'booked'}: ${c.company}, ${dateIn(c.startAt, deps.rules.timeZone)}`,
        text: [
          `A complimentary consultation, booked from the website${c.status === 'unconfirmed' ? ', and not yet confirmed by the scheduling provider' : ''}.`,
          '',
          `When: ${dateIn(c.startAt, deps.rules.timeZone)} (${deps.rules.timeZone}); ${dateIn(c.startAt, c.attendeeTimeZone)} for them (${c.attendeeTimeZone})`,
          `With: ${c.hostName ?? 'not assigned by the provider'}`,
          '',
          `Name: ${c.name}`,
          `Email: ${c.email}`,
          `Organisation: ${c.company}`,
          `Job title: ${c.jobTitle}`,
          `Topic: ${TOPICS[c.topic as Topic] ?? c.topic}`,
          `Industry: ${c.industry ?? 'not given'}`,
          `From page: ${c.originPage ?? 'not known'}`,
          `Campaign: ${campaign}`,
          `Marketing updates: ${c.marketingConsent ? 'yes, they agreed' : 'no'}`,
          `Reference: ${referenceOf(c.id)}`,
          `Booking: ${c.providerUid ?? 'none'} (${c.status})`,
          '',
          'What they would like to discuss:',
          c.message,
        ].join('\n'),
      });
      await deps.repo.markNotified(c.id, now().toISOString());
      log('info', 'consultation.notified', { reference: referenceOf(c.id) });
      return true;
    } catch (error) {
      await deps.repo.markFailed(c.id, describeError(error).error).catch(() => undefined);
      log('warn', 'consultation.notify_failed', { reference: referenceOf(c.id), ...describeError(error) });
      return false;
    }
  }

  return {
    async slots(query: { from?: string | undefined; to?: string | undefined }) {
      const { first, last } = window();
      const from = query.from !== undefined && query.from > first ? query.from : first;
      const to = query.to !== undefined && query.to < last ? query.to : last;
      const slots = from > to ? [] : (await offered(from, to)).map((o) => o.slot);
      return { timeZone: deps.rules.timeZone, durationMinutes: DURATION_MINUTES, days: [...deps.rules.days], slots };
    },

    async book(input: ConsultationRequest): Promise<ConsultationResponse> {
      if (input.website !== undefined && input.website.trim() !== '') {
        throw new AppError('validation', 'some of the details need another look', 'consultation.invalid');
      }
      if (deps.hosts.length === 0) throw notSetUp();

      const start = new Date(input.start).toISOString();
      const { first, last } = window();
      const day = start.slice(0, 10);
      const badTime = (message: string) => new AppError('validation', message, 'consultation.time_not_offered', [{ field: 'start', message }]);
      if (start <= now().toISOString() || day > last) throw badTime('Choose one of the times shown.');
      if (!deps.rules.days.includes(weekdayIn(start, deps.rules.timeZone))) throw badTime('Consultations are held on the days shown only.');
      // Still offered by the provider: the day's slots, read again, with the hosts free then.
      const match = (await offered(day < first ? first : day, day)).find((o) => o.slot.start === start);
      if (match === undefined) {
        throw new AppError('conflict', 'that time is no longer available: please choose another', 'consultation.slot_unavailable');
      }

      const id = randomUUID();
      const receivedAt = now().toISOString();
      const campaign = input.campaign === undefined || Object.values(input.campaign).every((v) => v === undefined || v === '')
        ? null : JSON.stringify(Object.fromEntries(Object.entries(input.campaign).filter(([, v]) => v !== undefined && v !== '')));
      const held = await deps.repo.reserve({
        id, receivedAt, name: input.name, email: input.email, company: input.company, jobTitle: input.jobTitle, topic: input.topic,
        message: input.message, industry: input.industry, originPage: input.originPage ?? null, campaign,
        marketingConsent: input.marketingConsent, attendeeTimeZone: input.timeZone, startAt: start,
      });
      if (!held) {
        throw new AppError('conflict', 'this email address already has a consultation booked: to change its time, use the link in your confirmation email', 'consultation.already_booked',
          [{ field: 'email', message: 'This email address already has a consultation booked. To change its time, use the link in your confirmation email.' }]);
      }

      // The host free then with the fewest consultations lately; the next, if the provider refuses or fails.
      let booked: { host: Host; booking: Awaited<ReturnType<Scheduler['book']>> } | undefined;
      let failed = false;
      for (const host of await inTurn(match.hosts)) {
        try {
          const booking = await host.scheduler.book({
            start, name: input.name, email: input.email, timeZone: input.timeZone,
            metadata: { reference: referenceOf(id), topic: input.topic, organisation: input.company.slice(0, 200) },
          });
          booked = { host, booking };
          break;
        } catch (error) {
          if (error instanceof SchedulerError && error.kind === 'rejected') {
            log('info', 'consultation.provider_refused', { reference: referenceOf(id), host: host.key, status: error.status });
          } else {
            failed = true;
            log('warn', 'consultation.provider_failed', { reference: referenceOf(id), host: host.key, ...describeError(error) });
          }
        }
      }
      if (booked === undefined) {
        await deps.repo.release(id);
        cache.clear();
        if (!failed) throw new AppError('conflict', 'that time is no longer available: please choose another', 'consultation.slot_unavailable');
        throw new AppError('unavailable', 'your consultation could not be booked just now: please try again shortly', 'consultation.provider_failed');
      }
      const { host, booking } = booked;

      const confirmed = booking.status.toLowerCase() === 'accepted';
      await deps.repo.confirm(id, {
        providerUid: booking.uid, hostKey: host.key, startAt: booking.start, endAt: booking.end, status: confirmed ? 'booked' : 'unconfirmed',
        hostName: booking.host?.name ?? null, hostEmail: booking.host?.email ?? null, at: now().toISOString(),
      });
      cache.clear();
      log('info', 'consultation.booked', { reference: referenceOf(id), host: host.key, confirmed, topic: input.topic, industry: input.industry });
      const kept = (await deps.repo.find(id))!;
      void notify(kept);
      const links = host.scheduler.links(booking.uid);
      return {
        reference: referenceOf(id), confirmed, start: booking.start, end: booking.end, durationMinutes: DURATION_MINUTES,
        host: booking.host?.name ?? null, invitationTo: input.email, rescheduleUrl: links.reschedule, cancelUrl: links.cancel,
      };
    },

    /**
     * An event from the provider: cancelled, or moved to another time (a new booking, which names the one it replaced).
     * Signed with the shared secret over the exact body (HMAC-SHA256, hex, in X-Cal-Signature-256).
     */
    async receiveEvent(body: Buffer, signature: string | undefined): Promise<void> {
      if (deps.webhookSecret === undefined) throw new AppError('not_found', 'there is nothing at this address', 'route.not_found');
      const expected = createHmac('sha256', deps.webhookSecret).update(body).digest('hex');
      const given = Buffer.from(signature ?? '', 'utf8');
      if (given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected, 'utf8'))) {
        throw new AppError('unauthorised', 'the event is not signed by the scheduling provider', 'consultation.event_unsigned');
      }
      let event: { triggerEvent?: unknown; payload?: Record<string, unknown> };
      try {
        event = JSON.parse(body.toString('utf8')) as typeof event;
      } catch {
        throw new AppError('validation', 'the body is not JSON', 'request.body_unreadable');
      }
      const payload = event.payload ?? {};
      const at = now().toISOString();
      const uid = typeof payload['uid'] === 'string' ? payload['uid'] : undefined;
      if (event.triggerEvent === 'BOOKING_CANCELLED' && uid !== undefined) {
        const changed = await deps.repo.cancelByUid(uid, at);
        log('info', 'consultation.cancelled', { known: changed });
      } else if (event.triggerEvent === 'BOOKING_RESCHEDULED' && uid !== undefined && typeof payload['rescheduleUid'] === 'string'
        && typeof payload['startTime'] === 'string' && typeof payload['endTime'] === 'string') {
        const changed = await deps.repo.rescheduleByUid(payload['rescheduleUid'], uid,
          new Date(payload['startTime']).toISOString(), new Date(payload['endTime']).toISOString(), at);
        log('info', 'consultation.rescheduled', { known: changed });
      }
      cache.clear();
    },

    /** Tells the team of consultations not yet told, leaving the last two minutes' to the first try made as each was booked. */
    async notifyPending(): Promise<number> {
      let told = 0;
      const settled = new Date(now().getTime() - 2 * 60_000).toISOString();
      for (const c of await deps.repo.pendingNotification(MAX_NOTIFY_ATTEMPTS, settled, 50)) if (await notify(c)) told += 1;
      return told;
    },
  };
}

export type ConsultationService = ReturnType<typeof createConsultationService>;
