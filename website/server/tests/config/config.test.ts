// Configuration: defaults where nothing is set; a bad value refused by its variable's name, never its value; email set
// up whole or not at all.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config/index.config.ts';

test('defaults where nothing is set: enquiries kept, nobody emailed', () => {
  assert.deepEqual(loadConfig({}), {
    http: { host: '127.0.0.1', port: 4300, drainSeconds: 10, trustProxyHops: 1 },
    enquiries: { dbPath: 'data/enquiries.sqlite', databaseUrl: undefined, limit: 5, windowMinutes: 60, retentionMonths: 24 },
    mail: undefined,
    consultations: {
      hosts: [], apiUrl: 'https://api.cal.com/v2', appUrl: 'https://app.cal.com', webhookSecret: undefined, days: ['mon', 'tue', 'fri'], timeZone: 'Europe/London', weeksAhead: 4,
      notifyTo: undefined, limit: 10, windowMinutes: 60,
    },
  });
});

test('consultations: each host with a key, an API key and an event type; days and time zone are checked', () => {
  assert.throws(() => loadConfig({ CALCOM_HOSTS: 'not json' }), /CALCOM_HOSTS/);
  assert.throws(() => loadConfig({ CALCOM_HOSTS: '[{"key":"Tommy","apiKey":"k","eventTypeId":1}]' }), /CALCOM_HOSTS/);
  assert.throws(() => loadConfig({ CALCOM_HOSTS: '[{"key":"tommy","apiKey":"k","eventTypeId":1},{"key":"tommy","apiKey":"j","eventTypeId":2}]' }), /each host key once/);
  assert.throws(() => loadConfig({ CONSULTATION_DAYS: 'mon,funday' }), /CONSULTATION_DAYS/);
  assert.throws(() => loadConfig({ CONSULTATION_TIME_ZONE: 'Mars/Olympus' }), /CONSULTATION_TIME_ZONE/);
  const c = loadConfig({
    CALCOM_HOSTS: '[{"key":"tommy","apiKey":"cal_live_a","eventTypeId":41},{"key":"chris","apiKey":"cal_live_b","eventTypeId":42}]',
    ENQUIRY_TO: 'team@silo.example', CONSULTATION_DAYS: 'Mon, Fri',
  }).consultations;
  assert.deepEqual([c.hosts.map((h) => `${h.key}:${h.eventTypeId}`), c.apiUrl, c.days, c.notifyTo], [['tommy:41', 'chris:42'], 'https://api.cal.com/v2', ['mon', 'fri'], 'team@silo.example']);
  assert.equal(loadConfig({ CONSULTATION_TO: 'tommy@silo.example, chris@silo.example,hello@silo.example' }).consultations.notifyTo, 'tommy@silo.example, chris@silo.example, hello@silo.example');
  assert.throws(() => loadConfig({ CONSULTATION_TO: 'tommy@silo.example, nobody' }), /CONSULTATION_TO/);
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
