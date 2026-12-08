// Consultations: only the days offered (Monday, Tuesday and Friday in London), only times the provider still offers,
// one per email address at a time, success only once the provider has taken the booking, the team told, the provider's
// signed events taken (cancelled, rescheduled), and nothing offered where online booking is not set up. The provider is
// a stand-in for Cal.com's API v2, checking the headers, versions and bodies it is sent.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import type { Mail, Mailer } from '../../src/infra/mailer.infra.ts';
import { createCalcomScheduler } from '../../src/infra/scheduler.infra.ts';
import { openDatabase } from '../../src/infra/sqlite.infra.ts';
import { runProcess, type RunningProcess } from '../../src/process.ts';
import { createConsultationRepo, type ConsultationRepo } from '../../src/repos/consultation.repo.ts';
import { createEnquiryRepo } from '../../src/repos/enquiry.repo.ts';
import { createConsultationService } from '../../src/services/consultations/consultation.service.ts';
import { createEnquiryService } from '../../src/services/enquiries/enquiry.service.ts';
import { closedConsultations } from '../fixtures/consultations.fixture.ts';

// Monday 7 December 2026 at 09:00 in London (GMT): the clock stands just before it.
const clock = new Date('2026-12-07T08:00:00Z');
const MON = '2026-12-07T10:00:00.000Z';
const TUE = '2026-12-08T14:00:00.000Z';
const WED = '2026-12-09T10:00:00.000Z';
const FRI = '2026-12-11T15:30:00.000Z';
const PAST = '2026-12-07T07:00:00.000Z';
const SECRET = 'whsec-test';

// ------------------------------------------------------------------ the stand-in provider

const provider = { taken: new Set<string>(), bookings: [] as Record<string, unknown>[], seen: [] as { path: string; headers: Record<string, unknown> }[], down: false, status: 'accepted', refuse: false };
let providerServer: Server;
let providerUrl: string;

function startProvider(): Promise<void> {
  providerServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    provider.seen.push({ path: url.pathname, headers: req.headers });
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (provider.down) return send(500, { status: 'error' });
    if (req.headers.authorization !== 'Bearer cal_test_key') return send(401, { status: 'error' });
    if (req.method === 'GET' && url.pathname === '/v2/slots') {
      assert.equal(req.headers['cal-api-version'], '2024-09-04');
      assert.equal(url.searchParams.get('eventTypeId'), '42');
      assert.equal(url.searchParams.get('format'), 'range');
      const from = url.searchParams.get('start')!;
      const to = url.searchParams.get('end')!;
      // The provider offers every weekday, including Wednesday and a time already past: the server must keep to its own days.
      const all = [PAST, MON, TUE, WED, FRI].filter((s) => s >= from && s <= to && !provider.taken.has(s));
      const data: Record<string, { start: string; end: string }[]> = {};
      for (const s of all) (data[s.slice(0, 10)] ??= []).push({ start: s, end: new Date(Date.parse(s) + 30 * 60_000).toISOString() });
      return send(200, { status: 'success', data });
    }
    if (req.method === 'POST' && url.pathname === '/v2/bookings') {
      assert.equal(req.headers['cal-api-version'], '2026-02-25');
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw) as { start: string; eventTypeId: number; attendee: { email: string } };
        assert.equal(body.eventTypeId, 42);
        if (provider.refuse || provider.taken.has(body.start)) return send(400, { status: 'error', error: { message: 'slot not available' } });
        provider.taken.add(body.start);
        provider.bookings.push(body);
        const uid = `uid-${provider.bookings.length}`;
        send(201, { status: 'success', data: { id: provider.bookings.length, uid, start: body.start, end: new Date(Date.parse(body.start) + 30 * 60_000).toISOString(), status: provider.status, hosts: [{ id: 1, name: 'Chris', email: 'chris@silo.example' }] } });
      });
      return undefined;
    }
    return send(404, { status: 'error' });
  });
  return new Promise((resolve) => providerServer.listen(0, '127.0.0.1', () => {
    providerUrl = `http://127.0.0.1:${(providerServer.address() as AddressInfo).port}/v2`;
    resolve();
  }));
}

// ------------------------------------------------------------------ the server under test

const sent: Mail[] = [];
const mailer: Mailer = { async send(mail) { sent.push(mail); } };
let repo: ConsultationRepo;
let running: RunningProcess;
let closed: RunningProcess;
let base: string;

const details = {
  name: 'Sam Patel', email: 'sam@harbour.example', company: 'Harbour Engineering', jobTitle: 'Operations Director',
  topic: 'process-improvement', message: 'Our supplier changes take a week of emails.', timeZone: 'America/New_York',
  industry: 'manufacturing', originPage: '/solutions/manufacturing', campaign: { source: 'linkedin', medium: 'social' }, marketingConsent: false,
};
const book = (body: unknown, at = base) => fetch(`${at}/api/v1/consultations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const event = (body: unknown, secret = SECRET) => {
  const raw = JSON.stringify(body);
  return fetch(`${base}/api/v1/consultations/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': createHmac('sha256', secret).update(raw).digest('hex') }, body: raw,
  });
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('consultations', () => {
  before(async () => {
    await startProvider();
    const db = openDatabase(':memory:');
    repo = createConsultationRepo(db);
    const consultations = createConsultationService({
      repo, mailer, notifyTo: 'sales@silo.example', webhookSecret: SECRET, now: () => clock,
      scheduler: createCalcomScheduler({ apiUrl: providerUrl, apiKey: 'cal_test_key', eventTypeId: 42, appUrl: 'https://app.cal.test', durationMinutes: 30 }),
      rules: { days: ['mon', 'tue', 'fri'], timeZone: 'Europe/London', weeksAhead: 4 },
    });
    const enquiries = createEnquiryService({ repo: createEnquiryRepo(db), mailer: undefined, notifyTo: undefined, limit: { count: 5, windowMinutes: 60 } });
    const config = loadConfig({ HTTP_PORT: '0', HTTP_DRAIN_SECONDS: '0', CONSULTATION_LIMIT: '100' });
    running = await runProcess(createApp(config, { enquiries, consultations }), config);
    base = `http://127.0.0.1:${running.port}`;
    closed = await runProcess(createApp(config, { enquiries, consultations: closedConsultations() }), config);
  });

  beforeEach(() => {
    sent.length = 0;
    provider.down = false;
    provider.status = 'accepted';
    provider.refuse = false;
  });

  after(async () => {
    await running?.stop('test');
    await closed?.stop('test');
    providerServer?.close();
  });

  test('only Monday, Tuesday and Friday times still ahead are offered, whatever the provider offers', async () => {
    const res = await fetch(`${base}/api/v1/consultations/slots`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { timeZone: string; durationMinutes: number; days: string[]; slots: { start: string }[] };
    assert.deepEqual([body.timeZone, body.durationMinutes, body.days], ['Europe/London', 30, ['mon', 'tue', 'fri']]);
    assert.deepEqual(body.slots.map((s) => s.start), [MON, TUE, FRI]);
  });

  test('a booking is made with the provider, kept with where it came from, and the team told with the member it is with', async () => {
    const res = await book({ ...details, start: MON });
    assert.equal(res.status, 201);
    const confirmation = (await res.json()) as Record<string, unknown>;
    assert.equal(confirmation['confirmed'], true);
    assert.equal(confirmation['host'], 'Chris');
    assert.equal(confirmation['start'], MON);
    assert.equal(confirmation['invitationTo'], 'sam@harbour.example');
    assert.equal(confirmation['rescheduleUrl'], 'https://app.cal.test/reschedule/uid-1');
    const sentToProvider = provider.bookings.at(-1) as { attendee: Record<string, string>; metadata: Record<string, string> };
    assert.deepEqual(sentToProvider.attendee, { name: 'Sam Patel', email: 'sam@harbour.example', timeZone: 'America/New_York', language: 'en' });
    assert.equal(JSON.stringify(sentToProvider).includes('supplier changes'), false, 'their description stays with us, not the provider');
    await settle();
    const kept = (await repo.recent(1))[0]!;
    assert.deepEqual([kept.status, kept.providerUid, kept.hostEmail, kept.industry, kept.originPage, kept.campaign],
      ['booked', 'uid-1', 'chris@silo.example', 'manufacturing', '/solutions/manufacturing', '{"source":"linkedin","medium":"social"}']);
    assert.notEqual(kept.notifiedAt, null);
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0]!.to, sent[0]!.cc, sent[0]!.replyTo], ['sales@silo.example', 'chris@silo.example', 'sam@harbour.example']);
    assert.match(sent[0]!.text, /Topic: Business process improvement/);
    assert.match(sent[0]!.text, /Our supplier changes take a week of emails\./);
  });

  test('one consultation per email address, whatever its case', async () => {
    const res = await book({ ...details, email: 'SAM@harbour.example', start: TUE });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: { code: string; fields: { field: string }[] } };
    assert.equal(body.error.code, 'consultation.already_booked');
    assert.deepEqual(body.error.fields.map((f) => f.field), ['email']);
    assert.equal(provider.taken.has(TUE), false, 'the provider was never asked');
  });

  test('a day not offered, a time past, or a time no longer offered is refused before the provider is asked', async () => {
    const wednesday = await book({ ...details, email: 'wed@harbour.example', start: WED });
    assert.equal(wednesday.status, 400);
    assert.equal(((await wednesday.json()) as { error: { code: string } }).error.code, 'consultation.time_not_offered');
    const past = await book({ ...details, email: 'past@harbour.example', start: PAST });
    assert.equal(past.status, 400);
    const taken = await book({ ...details, email: 'late@harbour.example', start: MON });
    assert.equal(taken.status, 409);
    assert.equal(((await taken.json()) as { error: { code: string } }).error.code, 'consultation.slot_unavailable');
    assert.equal((await repo.recent(10)).some((c) => c.email !== 'sam@harbour.example'), false, 'nothing kept for them');
  });

  test('a time the provider refuses as it is booked (taken a moment before) frees the address to try again', async () => {
    provider.refuse = true;
    const refused = await book({ ...details, email: 'kim@harbour.example', start: FRI });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error: { code: string } }).error.code, 'consultation.slot_unavailable');
    assert.equal((await repo.recent(10)).some((c) => c.email === 'kim@harbour.example'), false);
    provider.refuse = false;
    const again = await book({ ...details, email: 'kim@harbour.example', start: FRI });
    assert.equal(again.status, 201);
  });

  test('the provider down: nothing booked, nothing kept, and it says to try again', async () => {
    provider.down = true;
    const res = await book({ ...details, email: 'lee@harbour.example', start: TUE });
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'consultation.provider_failed');
    assert.equal((await repo.recent(10)).some((c) => c.email === 'lee@harbour.example'), false);
  });

  test('a booking the provider holds unconfirmed is said to be so, never as booked', async () => {
    provider.status = 'pending';
    const res = await book({ ...details, email: 'ana@harbour.example', start: TUE });
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { confirmed: boolean }).confirmed, false);
    assert.equal((await repo.recent(10)).find((c) => c.email === 'ana@harbour.example')?.status, 'unconfirmed');
  });

  test('each field at fault is named; no telephone or other field is taken', async () => {
    const res = await book({ name: '', email: 'nope', company: 'X', jobTitle: '', topic: 'lunch', message: '', start: MON, timeZone: 'Mars/Olympus', phone: '0123' });
    assert.equal(res.status, 400);
    const fields = ((await res.json()) as { error: { fields: { field: string }[] } }).error.fields.map((f) => f.field).sort();
    assert.deepEqual(fields, ['body', 'email', 'jobTitle', 'message', 'name', 'timeZone', 'topic']);
  });

  test('the provider’s signed events: a reschedule moves the booking, a cancellation frees the address', async () => {
    const unsigned = await event({ triggerEvent: 'BOOKING_CANCELLED', payload: { uid: 'uid-1' } }, 'wrong');
    assert.equal(unsigned.status, 401);
    const moved = await event({ triggerEvent: 'BOOKING_RESCHEDULED', payload: { uid: 'uid-9', rescheduleUid: 'uid-1', startTime: '2026-12-14T10:00:00Z', endTime: '2026-12-14T10:30:00Z' } });
    assert.equal(moved.status, 200);
    const after = await repo.findByUid('uid-9');
    assert.deepEqual([after?.email, after?.status, after?.startAt], ['sam@harbour.example', 'rescheduled', '2026-12-14T10:00:00.000Z']);
    assert.equal((await book({ ...details, start: TUE })).status, 409, 'rescheduled is still their one consultation');
    assert.equal((await event({ triggerEvent: 'BOOKING_CANCELLED', payload: { uid: 'uid-9' } })).status, 200);
    assert.equal((await repo.findByUid('uid-9'))?.status, 'cancelled');
    provider.taken.delete(TUE);
    assert.equal((await book({ ...details, start: TUE })).status, 201, 'cancelled, the address may book again');
  });

  test('online booking not set up: nothing offered, nothing booked, and it says so', async () => {
    const at = `http://127.0.0.1:${closed.port}`;
    const slots = await fetch(`${at}/api/v1/consultations/slots`);
    assert.equal(slots.status, 503);
    assert.equal(((await slots.json()) as { error: { code: string } }).error.code, 'consultation.not_set_up');
    const res = await book({ ...details, email: 'new@harbour.example', start: MON }, at);
    assert.equal(res.status, 503);
    assert.equal((await fetch(`${at}/api/v1/consultations/events`, { method: 'POST', body: '{}' })).status, 404);
  });
});
