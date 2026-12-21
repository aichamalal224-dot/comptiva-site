'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSubscriptionReminderEvents } = require('../subscription-reminders');

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 3, 9, 0, 0);

test('creates reminders seven, three and one day before trial expiry', () => {
  for (const days of [7, 3, 2, 1]) {
    const events = buildSubscriptionReminderEvents({
      status: 'trial',
      trialEnd: new Date(now + days * DAY)
    }, now);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'expiring');
    assert.match(events[0].id, new RegExp('_' + days + '_'));
  }
});

test('creates an expired notice after a trial or paid subscription expires', () => {
  for (const subscription of [
    { status: 'trial', trialEnd: new Date(now - 1) },
    { status: 'active', paidUntil: new Date(now - 1) },
    { status: 'paid', paidUntil: new Date(now - 1) }
  ]) {
    const events = buildSubscriptionReminderEvents(subscription, now);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'expired');
  }
});

test('does not notify too early, for unsupported states, or without a valid expiry', () => {
  assert.deepEqual(buildSubscriptionReminderEvents({
    status: 'trial', trialEnd: new Date(now + 5 * DAY)
  }, now), []);
  assert.deepEqual(buildSubscriptionReminderEvents({
    status: 'suspended', paidUntil: new Date(now + DAY)
  }, now), []);
  assert.deepEqual(buildSubscriptionReminderEvents({ status: 'trial' }, now), []);
});

test('uses stable IDs for idempotent daily processing', () => {
  const subscription = { status: 'active', paidUntil: new Date(now + DAY) };
  const first = buildSubscriptionReminderEvents(subscription, now);
  const second = buildSubscriptionReminderEvents(subscription, now + 60 * 1000);
  assert.equal(first[0].id, second[0].id);
});

