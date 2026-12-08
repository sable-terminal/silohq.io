// Consultations: only the days offered (Monday, Tuesday and Friday in London), only times a host's account still offers,
// shared between the hosts (each has their own free Cal.com account: whoever is free with the fewest consultations
// lately; another if one refuses), one per email address at a time, success only once the provider has taken the
// booking, the team told, the provider's signed events taken, and nothing offered where online booking is not set up.
// The provider is a stand-in for Cal.com's API v2 serving two accounts, checking the headers, versions and bodies sent.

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

// Monday 7 December 2026 at 08:00 in London (GMT): the clock stands just before the first time.
const clock = new Date('2026-12-07T08:00:00Z');
const MON = '2026-12-07T10:00:00.000Z';
const TUE = '2026-12-08T14:00:00.000Z';
const WED = '2026-12-09T10:00:00.000Z';
const FRI = '2026-12-11T15:30:00.000Z';
const PAST = '2026-12-07T07:00:00.000Z';
const SECRET = 'whsec-test';

// ------------------------------------------------------------------ the stand-in provider: two accounts

interface Account { name: string; email: string; eventTypeId: number; free: string[]; taken: Set<string>; refuse: boolean; down: boolean; made: number }
const accounts: Record<string, Account> = {
  'Bearer cal_tommy': { name: 'Tommy', email: 'tommy@silo.example', eventTypeId: 41, free: [PAST, MON, TUE, WED, FRI], taken: new Set(), refuse: false, down: false, made: 0 },
  'Bearer cal_chris': { name: 'Chris', email: 'chris@silo.example', eventTypeId: 42, free: [PAST, MON, TUE], taken: new Set(), refuse: false, down: false, made: 0 },
};
const tommy = accounts['Bearer cal_tommy']!;
const chris = accounts['Bearer cal_chris']!;
const sentToProvider: Record<string, unknown>[] = [];
let providerServer: Server;
let providerUrl: string;

function startProvider(): Promise<void> {
  providerServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const account = accounts[req.headers.authorization ?? ''];
    if (account === undefined) return send(401, { status: 'error' });
    if (account.down) return send(500, { status: 'error' });
    if (req.method === 'GET' && url.pathname === '/v2/slots') {
      assert.equal(req.headers['cal-api-version'], '2024-09-04');
      assert.equal(url.searchParams.get('eventTypeId'), String(account.eventTypeId), 'each account asked for its own event type');
      assert.equal(url.searchParams.get('format'), 'range');
      const from = url.searchParams.get('start')!;
      const to = url.searchParams.get('end')!;
      const data: Record<string, { start: string; end: string }[]> = {};
      for (const s of account.free.filter((t) => t >= from && t <= to && !account.taken.has(t))) {
        (data[s.slice(0, 10)] ??= []).push({ start: s, end: new Date(Date.parse(s) + 30 * 60_000).toISOString() });
      }
      return send(200, { status: 'success', data });
    }
    if (req.method === 'POST' && url.pathname === '/v2/bookings') {
      assert.equal(req.headers['cal-api-version'], '2026-02-25');
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw) as { start: string; eventTypeId: number };
        assert.equal(body.eventTypeId, account.eventTypeId);
        if (account.refuse || account.taken.has(body.start)) return send(400, { status: 'error', error: { message: 'slot not available' } });
        account.taken.add(body.start);
        account.made += 1;
        sentToProvider.push({ ...body, account: account.name });
        const uid = `${account.name.toLowerCase()}-${account.made}`;
        send(201, { status: 'success', data: { id: account.made, uid, start: body.start, end: new Date(Date.parse(body.start) + 30 * 60_000).toISOString(), status: statusNext, hosts: [{ id: 1, name: account.name, email: account.email }] } });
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
let statusNext = 'accepted';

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
const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
const event = (body: unknown, secret = SECRET) => {
  const raw = JSON.stringify(body);
  return fetch(`${base}/api/v1/consultations/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': createHmac('sha256', secret).update(raw).digest('hex') }, body: raw,
  });
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const host = (key: string, apiKey: string, eventTypeId: number) => ({
  key, scheduler: createCalcomScheduler({ apiUrl: providerUrl, apiKey, eventTypeId, appUrl: 'https://app.cal.test', durationMinutes: 30 }),
});

describe('consultations', () => {
  before(async () => {
    await startProvider();
    const db = openDatabase(':memory:');
    repo = createConsultationRepo(db);
    const consultations = createConsultationService({
      repo, mailer, notifyTo: 'sales@silo.example, chris@silo.example', webhookSecret: SECRET, now: () => clock,
      hosts: [host('tommy', 'cal_tommy', 41), host('chris', 'cal_chris', 42)],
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
    statusNext = 'accepted';
    for (const a of Object.values(accounts)) { a.refuse = false; a.down = false; }
  });

  after(async () => {
    await running?.stop('test');
    await closed?.stop('test');
    providerServer?.close();
  });

  test('the times either host is free for, only on Monday, Tuesday and Friday and still ahead', async () => {
    const res = await fetch(`${base}/api/v1/consultations/slots`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { timeZone: string; durationMinutes: number; days: string[]; slots: { start: string }[] };
    assert.deepEqual([body.timeZone, body.durationMinutes, body.days], ['Europe/London', 30, ['mon', 'tue', 'fri']]);
    assert.deepEqual(body.slots.map((s) => s.start), [MON, TUE, FRI], 'Wednesday and the past left out; Monday once though both are free');
  });

  test('a booking is made with a free host, kept with where it came from, and the team told with that host copied', async () => {
    const res = await book({ ...details, start: MON });
    assert.equal(res.status, 201);
    const confirmation = (await res.json()) as Record<string, unknown>;
    assert.deepEqual([confirmation['confirmed'], confirmation['host'], confirmation['start'], confirmation['invitationTo']], [true, 'Tommy', MON, 'sam@harbour.example']);
    assert.equal(confirmation['rescheduleUrl'], 'https://app.cal.test/reschedule/tommy-1');
    const made = sentToProvider.at(-1) as { attendee: Record<string, string> };
    assert.deepEqual(made.attendee, { name: 'Sam Patel', email: 'sam@harbour.example', timeZone: 'America/New_York', language: 'en' });
    assert.equal(JSON.stringify(made).includes('supplier changes'), false, 'their description stays with us, not the provider');
    await settle();
    const kept = (await repo.recent(1))[0]!;
    assert.deepEqual([kept.status, kept.providerUid, kept.hostKey, kept.hostEmail, kept.industry, kept.originPage, kept.campaign],
      ['booked', 'tommy-1', 'tommy', 'tommy@silo.example', 'manufacturing', '/solutions/manufacturing', '{"source":"linkedin","medium":"social"}']);
    assert.notEqual(kept.notifiedAt, null);
    assert.deepEqual([sent[0]!.to, sent[0]!.cc, sent[0]!.replyTo], ['sales@silo.example, chris@silo.example', 'tommy@silo.example', 'sam@harbour.example']);
    assert.match(sent[0]!.text, /Topic: Business process improvement/);
    assert.match(sent[0]!.text, /Our supplier changes take a week of emails\./);
  });

  test('shared between the hosts: the next goes to whoever free has had fewer; a time only one is free for goes to them', async () => {
    const tuesday = await book({ ...details, email: 'ana@harbour.example', start: TUE });
    assert.equal(((await tuesday.json()) as { host: string }).host, 'Chris', 'Tommy already has one');
    await settle();
    assert.equal(sent.at(-1)!.cc, undefined, 'Chris is already told: not copied again');
    const friday = await book({ ...details, email: 'lee@harbour.example', start: FRI });
    assert.equal(((await friday.json()) as { host: string }).host, 'Tommy', 'only Tommy is free on Friday');
  });

  test('one consultation per email address, whatever its case', async () => {
    const res = await book({ ...details, email: 'SAM@harbour.example', start: TUE });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: { code: string; fields: { field: string }[] } };
    assert.equal(body.error.code, 'consultation.already_booked');
    assert.deepEqual(body.error.fields.map((f) => f.field), ['email']);
  });

  test('a day not offered, a time past, or a time no longer offered is refused before the provider is asked', async () => {
    const made = sentToProvider.length;
    assert.equal(await codeOf(await book({ ...details, email: 'wed@harbour.example', start: WED })), 'consultation.time_not_offered');
    assert.equal((await book({ ...details, email: 'past@harbour.example', start: PAST })).status, 400);
    const taken = await book({ ...details, email: 'late@harbour.example', start: MON });
    assert.equal(taken.status, 201, 'Monday 10:00: Tommy is taken, Chris is still free');
    assert.equal(((await taken.json()) as { host: string }).host, 'Chris');
    assert.equal(await codeOf(await book({ ...details, email: 'later@harbour.example', start: MON })), 'consultation.slot_unavailable', 'now both are taken');
    assert.equal(sentToProvider.length, made + 1);
  });

  test('a host’s account refusing a time passes the booking to another host free then; all refusing frees the address', async () => {
    chris.free.push('2026-12-14T10:00:00.000Z');
    tommy.free.push('2026-12-14T10:00:00.000Z');
    // Two each so far: Tommy, first in the list, is asked first, refuses, and the booking passes to Chris.
    tommy.refuse = true;
    const res = await book({ ...details, email: 'kim@harbour.example', start: '2026-12-14T10:00:00.000Z' });
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { host: string }).host, 'Chris');
    tommy.free.push('2026-12-15T10:00:00.000Z');
    const refused = await book({ ...details, email: 'jo@harbour.example', start: '2026-12-15T10:00:00.000Z' });
    assert.equal(await codeOf(refused), 'consultation.slot_unavailable');
    assert.equal((await repo.recent(20)).some((c) => c.email === 'jo@harbour.example'), false);
  });

  test('one host’s account down: the other’s times are still offered; both down: nothing booked, and it says to try again', async () => {
    tommy.free.push('2026-12-18T11:00:00.000Z');
    chris.down = true;
    const offered = (await (await fetch(`${base}/api/v1/consultations/slots?from=2026-12-18&to=2026-12-18`)).json()) as { slots: { start: string }[] };
    assert.deepEqual(offered.slots.map((s) => s.start), ['2026-12-18T11:00:00.000Z']);
    tommy.down = true;
    const res = await fetch(`${base}/api/v1/consultations/slots?from=2026-12-21&to=2026-12-21`);
    assert.equal(res.status, 503);
    assert.equal(await codeOf(await book({ ...details, email: 'down@harbour.example', start: '2026-12-21T10:00:00.000Z' })), 'consultation.provider_failed');
    assert.equal((await repo.recent(20)).some((c) => c.email === 'down@harbour.example'), false);
  });

  test('a booking the provider holds unconfirmed is said to be so, never as booked', async () => {
    statusNext = 'pending';
    tommy.free.push('2026-12-22T10:00:00.000Z');
    const res = await book({ ...details, email: 'ana2@harbour.example', start: '2026-12-22T10:00:00.000Z' });
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { confirmed: boolean }).confirmed, false);
    assert.equal((await repo.recent(20)).find((c) => c.email === 'ana2@harbour.example')?.status, 'unconfirmed');
  });

  test('each field at fault is named; no telephone or other field is taken', async () => {
    const res = await book({ name: '', email: 'nope', company: 'X', jobTitle: '', topic: 'lunch', message: '', start: MON, timeZone: 'Mars/Olympus', phone: '0123' });
    assert.equal(res.status, 400);
    const fields = ((await res.json()) as { error: { fields: { field: string }[] } }).error.fields.map((f) => f.field).sort();
    assert.deepEqual(fields, ['body', 'email', 'jobTitle', 'message', 'name', 'timeZone', 'topic']);
  });

  test('the provider’s signed events: a reschedule moves the booking, a cancellation frees the address', async () => {
    assert.equal((await event({ triggerEvent: 'BOOKING_CANCELLED', payload: { uid: 'tommy-1' } }, 'wrong')).status, 401);
    const moved = await event({ triggerEvent: 'BOOKING_RESCHEDULED', payload: { uid: 'tommy-9', rescheduleUid: 'tommy-1', startTime: '2026-12-14T11:00:00Z', endTime: '2026-12-14T11:30:00Z' } });
    assert.equal(moved.status, 200);
    const after = await repo.findByUid('tommy-9');
    assert.deepEqual([after?.email, after?.status, after?.startAt, after?.hostKey], ['sam@harbour.example', 'rescheduled', '2026-12-14T11:00:00.000Z', 'tommy']);
    chris.free.push('2026-12-29T10:00:00.000Z');
    assert.equal((await book({ ...details, start: '2026-12-29T10:00:00.000Z' })).status, 409, 'rescheduled is still their one consultation');
    assert.equal((await event({ triggerEvent: 'BOOKING_CANCELLED', payload: { uid: 'tommy-9' } })).status, 200);
    assert.equal((await repo.findByUid('tommy-9'))?.status, 'cancelled');
    assert.equal((await book({ ...details, start: '2026-12-29T10:00:00.000Z' })).status, 201, 'cancelled, the address may book again');
  });

  test('online booking not set up: nothing offered, nothing booked, and it says so', async () => {
    const at = `http://127.0.0.1:${closed.port}`;
    const slots = await fetch(`${at}/api/v1/consultations/slots`);
    assert.equal(slots.status, 503);
    assert.equal(await codeOf(slots), 'consultation.not_set_up');
    assert.equal((await book({ ...details, email: 'new@harbour.example', start: MON }, at)).status, 503);
    assert.equal((await fetch(`${at}/api/v1/consultations/events`, { method: 'POST', body: '{}' })).status, 404);
  });
});
