// Configuration: defaults where nothing is set; a bad value refused by its variable's name, never its value; email set
// up whole or not at all.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config/index.config.ts';

test('defaults where nothing is set: enquiries kept, nobody emailed', () => {
  assert.deepEqual(loadConfig({}), {
    http: { host: '127.0.0.1', port: 4300, drainSeconds: 10, trustProxyHops: 1 },
    enquiries: { dbPath: 'data/enquiries.sqlite', databaseUrl: undefined, limit: 5, windowMinutes: 60 },
    mail: undefined,
    consultations: {
      provider: undefined, webhookSecret: undefined, days: ['mon', 'tue', 'fri'], timeZone: 'Europe/London', weeksAhead: 4,
      notifyTo: undefined, limit: 10, windowMinutes: 60,
    },
  });
});

test('consultations: the provider needs both its key and its event type; days and time zone are checked', () => {
  assert.throws(() => loadConfig({ CALCOM_API_KEY: 'cal_live_x' }), /CALCOM_EVENT_TYPE_ID/);
  assert.throws(() => loadConfig({ CONSULTATION_DAYS: 'mon,funday' }), /CONSULTATION_DAYS/);
  assert.throws(() => loadConfig({ CONSULTATION_TIME_ZONE: 'Mars/Olympus' }), /CONSULTATION_TIME_ZONE/);
  const c = loadConfig({ CALCOM_API_KEY: 'cal_live_x', CALCOM_EVENT_TYPE_ID: '42', ENQUIRY_TO: 'team@silo.example', CONSULTATION_DAYS: 'Mon, Fri' }).consultations;
  assert.deepEqual([c.provider?.eventTypeId, c.provider?.apiUrl, c.days, c.notifyTo], [42, 'https://api.cal.com/v2', ['mon', 'fri'], 'team@silo.example']);
});

test('a bad value is refused by its name, never its value', () => {
  assert.throws(() => loadConfig({ HTTP_PORT: 'secret-looking-value' }), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.equal(error.problems.length, 1);
    assert.match(error.problems[0]!, /^HTTP_PORT: /);
    assert.equal(error.problems[0]!.includes('secret-looking-value'), false);
    return true;
  });
});

test('email is set up whole: a server, who it is from and who is told', () => {
  assert.throws(() => loadConfig({ SMTP_HOST: 'smtp.example.com' }), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.deepEqual(error.problems.map((p) => p.split(':')[0]).sort(), ['ENQUIRY_FROM', 'ENQUIRY_TO']);
    return true;
  });
  const mail = loadConfig({ SMTP_HOST: 'smtp.example.com', ENQUIRY_FROM: 'website@example.com', ENQUIRY_TO: 'team@example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p' }).mail;
  assert.deepEqual(mail, { host: 'smtp.example.com', port: 587, security: 'starttls', auth: { user: 'u', password: 'p' }, from: 'website@example.com', to: 'team@example.com' });
});
