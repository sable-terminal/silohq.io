// The privacy notice's retention (ENG-582): "For up to 24 months after our last contact with you, after which it is
// deleted." An enquiry goes 24 months after it was received; a consultation 24 months after the later of its last change
// and its meeting, and one still being reserved is left to its own flow. Months are calendar months, in UTC.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../../src/infra/sqlite.infra.ts';
import { createConsultationRepo } from '../../src/repos/consultation.repo.ts';
import { createEnquiryRepo } from '../../src/repos/enquiry.repo.ts';
import { createRetentionService, monthsBefore } from '../../src/services/retention/retention.service.ts';

test('months are calendar months in UTC; a day the month lacks is its last', () => {
  assert.equal(monthsBefore(new Date('2026-12-25T12:00:00.000Z'), 24).toISOString(), '2024-12-25T12:00:00.000Z');
  assert.equal(monthsBefore(new Date('2026-03-31T08:30:00.000Z'), 1).toISOString(), '2026-02-28T08:30:00.000Z');
  assert.equal(monthsBefore(new Date('2026-01-15T00:00:00.000Z'), 13).toISOString(), '2024-12-15T00:00:00.000Z');
});

test('what is past its 24 months is deleted, and nothing younger', async () => {
  const db = openDatabase(':memory:');
  const enquiries = createEnquiryRepo(db);
  const consultations = createConsultationRepo(db);
  const enquiry = (id: string, receivedAt: string) => enquiries.insert({ id, receivedAt, name: 'Sam Patel', email: `${id}@harbour.example`, company: 'Harbour',
    role: null, interest: 'pilot', message: null, industry: null });
  await enquiry('old', '2024-12-24T23:59:59.000Z');
  await enquiry('boundary', '2024-12-25T12:00:00.000Z');
  await enquiry('recent', '2026-06-01T09:00:00.000Z');

  const booking = async (id: string, receivedAt: string, startAt: string, cancelledAt?: string) => {
    assert.ok(await consultations.reserve({ id, receivedAt, name: 'Jo Wren', email: `${id}@wren.example`, company: 'Wren', jobTitle: 'COO', topic: 'pilot',
      message: 'Hello', industry: null, originPage: null, campaign: null, marketingConsent: false, attendeeTimeZone: 'Europe/London', startAt }));
    await consultations.confirm(id, { providerUid: `uid-${id}`, hostKey: 'tommy', startAt, endAt: startAt, status: 'booked', hostName: null, hostEmail: null, at: receivedAt });
    if (cancelledAt !== undefined) await consultations.cancelByUid(`uid-${id}`, cancelledAt);
  };
  // Met two and a half years ago: gone.
  await booking('met-long-ago', '2024-05-01T10:00:00.000Z', '2024-06-01T10:00:00.000Z');
  // Booked long ago but cancelled last year: its last contact is the cancellation, so kept.
  await booking('cancelled-later', '2024-05-01T10:00:00.000Z', '2024-06-01T10:00:00.000Z', '2025-09-01T10:00:00.000Z');
  // Booked long ago for a meeting within the 24 months: kept.
  await booking('met-later', '2024-11-01T10:00:00.000Z', '2025-02-01T10:00:00.000Z');
  // Still being reserved, however old: its own flow releases it.
  assert.ok(await consultations.reserve({ id: 'reserving', receivedAt: '2024-01-01T10:00:00.000Z', name: 'Al Moss', email: 'al@moss.example', company: 'Moss',
    jobTitle: 'CFO', topic: 'pilot', message: 'Hi', industry: null, originPage: null, campaign: null, marketingConsent: false, attendeeTimeZone: 'Europe/London',
    startAt: '2024-02-01T10:00:00.000Z' }));

  const retention = createRetentionService({ enquiries, consultations, months: 24, now: () => new Date('2026-12-25T12:00:00.000Z') });
  assert.deepEqual(await retention.sweep(), { enquiries: 1, consultations: 1, before: '2024-12-25T12:00:00.000Z' });
  assert.deepEqual((await enquiries.recent(10)).map((e) => e.id).sort(), ['boundary', 'recent']);
  assert.deepEqual((await consultations.recent(10)).map((c) => c.id).sort(), ['cancelled-later', 'met-later', 'reserving']);
  assert.deepEqual(await retention.sweep(), { enquiries: 0, consultations: 0, before: '2024-12-25T12:00:00.000Z' }, 'a second sweep finds nothing');
});
