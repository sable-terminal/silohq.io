// Enquiries from the website: kept before the person is answered, each field at fault named, a form-filling program's
// answered and dropped, one address limited; the team told by email, retried until it works, never twice.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createApp } from '../../src/app.ts';
import { closedConsultations } from '../fixtures/consultations.fixture.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import type { Mail, Mailer } from '../../src/infra/mailer.infra.ts';
import { openDatabase, type Database } from '../../src/infra/sqlite.infra.ts';
import { runProcess, type RunningProcess } from '../../src/process.ts';
import { createEnquiryRepo, type EnquiryRepo } from '../../src/repos/enquiry.repo.ts';
import { createEnquiryService, referenceOf, type EnquiryService } from '../../src/services/enquiries/enquiry.service.ts';

const sent: Mail[] = [];
let failing = false;
const mailer: Mailer = {
  async send(mail) {
    if (failing) throw new Error('smtp down');
    sent.push(mail);
  },
};

let db: Database;
let repo: EnquiryRepo;
let service: EnquiryService;
let clock = new Date('2026-12-07T10:00:00Z');
let running: RunningProcess;
let base: string;

const valid = { name: 'Sam Patel', email: 'sam@harbour.example', company: 'Harbour Engineering', role: 'Operations Director', interest: 'demonstration', message: 'Our suppliers.' };
const post = (body: unknown) => fetch(`${base}/api/v1/enquiries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('enquiries', () => {
  before(async () => {
    db = openDatabase(':memory:');
    repo = createEnquiryRepo(db);
    service = createEnquiryService({ repo, mailer, notifyTo: 'team@silo.example', limit: { count: 3, windowMinutes: 60 }, now: () => clock });
    const config = loadConfig({ HTTP_PORT: '0', HTTP_DRAIN_SECONDS: '0', ENQUIRY_LIMIT: '50' });
    running = await runProcess(createApp(config, { enquiries: service, consultations: closedConsultations() }), config);
    base = `http://127.0.0.1:${running.port}`;
  });

  beforeEach(() => {
    sent.length = 0;
    failing = false;
  });

  after(async () => {
    await running?.stop('test');
    db?.close();
  });

  test('kept, answered with a reference, and the team told with a reply address', async () => {
    const res = await post(valid);
    assert.equal(res.status, 201);
    const { reference } = (await res.json()) as { reference: string };
    assert.match(reference, /^[0-9A-F]{8}$/);
    await settle();
    const kept = (await repo.recent(10)).find((e) => referenceOf(e.id) === reference)!;
    assert.deepEqual([kept.name, kept.company, kept.interest, kept.role, kept.message], ['Sam Patel', 'Harbour Engineering', 'demonstration', 'Operations Director', 'Our suppliers.']);
    assert.notEqual(kept.notifiedAt, null);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.replyTo, 'sam@harbour.example');
    assert.match(sent[0]!.subject, /A demonstration \(Harbour Engineering\)/);
    assert.match(sent[0]!.text, new RegExp(`Reference: ${reference}`));
  });

  test('the industry it came from is kept and told; none given is kept as none', async () => {
    const res = await post({ ...valid, email: 'ana@harbour.example', industry: 'aerospace-defence' });
    assert.equal(res.status, 201);
    const { reference } = (await res.json()) as { reference: string };
    await settle();
    const kept = (await repo.recent(10)).find((e) => referenceOf(e.id) === reference)!;
    assert.equal(kept.industry, 'aerospace-defence');
    assert.match(sent.at(-1)!.text, /Industry: aerospace-defence/);
    const none = (await (await post({ ...valid, email: 'lee@harbour.example', industry: '' })).json()) as { reference: string };
    const plain = (await repo.recent(10)).find((e) => referenceOf(e.id) === none.reference)!;
    assert.equal(plain.industry, null);
    const odd = await post({ ...valid, email: 'kim@harbour.example', industry: 'Aerospace <b>' });
    assert.equal(odd.status, 400);
    const body = (await odd.json()) as { error: { fields: { field: string }[] } };
    assert.deepEqual(body.error.fields.map((f) => f.field), ['industry']);
  });

  test('each field at fault is named, and nothing is kept', async () => {
    const before = (await repo.recent(100)).length;
    const res = await post({ name: '', email: 'not an address', company: 'X', interest: 'lunch' });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: string; fields: { field: string; message: string }[] } };
    assert.equal(body.error.code, 'enquiry.invalid');
    assert.deepEqual(body.error.fields.map((f) => f.field).sort(), ['email', 'interest', 'name']);
    assert.equal((await repo.recent(100)).length, before);
  });

  test('a form-filling program is answered as a person is, and its enquiry dropped', async () => {
    const before = (await repo.recent(100)).length;
    const res = await post({ ...valid, email: 'bot@spam.example', website: 'https://spam.example' });
    assert.equal(res.status, 201);
    await settle();
    assert.equal((await repo.recent(100)).length, before);
    assert.equal(sent.length, 0);
  });

  test('one address may send only so many in a while', async () => {
    const one = { ...valid, email: 'many@harbour.example' };
    for (let i = 0; i < 3; i++) assert.equal((await post(one)).status, 201);
    const res = await post(one);
    assert.equal(res.status, 429);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'enquiry.too_many');
  });

  test('email down: the enquiry is kept, the person thanked, and the team told once email works again', async () => {
    failing = true;
    const res = await post({ ...valid, email: 'later@harbour.example' });
    assert.equal(res.status, 201);
    const { reference } = (await res.json()) as { reference: string };
    await settle();
    const kept = async () => (await repo.recent(100)).find((e) => referenceOf(e.id) === reference)!;
    const first = await kept();
    assert.deepEqual([first.notifiedAt, first.notifyAttempts, first.lastError], [null, 1, 'Error']);
    failing = false;
    assert.equal(await service.notifyPending(), 0, 'not within two minutes of arriving: its first try may still be under way');
    clock = new Date(clock.getTime() + 3 * 60_000);
    assert.equal(await service.notifyPending(), 1);
    assert.notEqual((await kept()).notifiedAt, null);
    assert.equal(sent.filter((m) => m.replyTo === 'later@harbour.example').length, 1);
    assert.equal(await service.notifyPending(), 0, 'never told twice');
  });
});
