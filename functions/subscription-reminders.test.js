'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSubscriptionReminderEvents, subscriptionNotificationPath } = require('./subscription-reminders');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 3, 8, 0, 0);

test('creates a single reminder seven days before trial expiry', () => {
  const events = buildSubscriptionReminderEvents({
    status: 'trial',
    trialEnd: NOW + 7 * DAY
  }, NOW);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'expiring');
  assert.match(events[0].id, /^subscription_expiring_7_/);
});

test('creates reminders three and one days before paid expiry', () => {
  for (const days of [3, 1]) {
    const events = buildSubscriptionReminderEvents({
      status: 'active',
      paidUntil: NOW + days * DAY
    }, NOW);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'expiring');
    assert.match(events[0].id, new RegExp('^subscription_expiring_' + days + '_'));
  }
});

test('creates an expiry notice once the subscription end date is reached', () => {
  const events = buildSubscriptionReminderEvents({
    status: 'paid',
    paidUntil: NOW
  }, NOW);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'expired');
  assert.match(events[0].id, /^subscription_expired_/);
});

test('does not create reminders for unsupported states or invalid dates', () => {
  assert.deepEqual(buildSubscriptionReminderEvents({ status: 'suspended', paidUntil: NOW + DAY }, NOW), []);
  assert.deepEqual(buildSubscriptionReminderEvents({ status: 'trial', trialEnd: 'not-a-date' }, NOW), []);
  assert.deepEqual(buildSubscriptionReminderEvents(null, NOW), []);
});

test('uses deterministic IDs so scheduled reruns can safely deduplicate', () => {
  const subscription = { status: 'trial', trialEnd: NOW + DAY };
  const first = buildSubscriptionReminderEvents(subscription, NOW);
  const second = buildSubscriptionReminderEvents(subscription, NOW + 1000);
  assert.equal(first[0].id, second[0].id);
});


test('stores subscription notifications in the recipient-only collection used by the app and Worker', () => {
  assert.equal(
    subscriptionNotificationPath('merchant_123', 'subscription_expired_123456'),
    'userNotifications/merchant_123/items/subscription_expired_123456'
  );
});

test('rejects unsafe notification path segments', () => {
  assert.throws(() => subscriptionNotificationPath('../other-user', 'notice'), TypeError);
  assert.throws(() => subscriptionNotificationPath('merchant_123', '../notice'), TypeError);
});

test('creates an expiry notice for a subscription already marked expired', () => {
  const events = buildSubscriptionReminderEvents({
    status: 'expired',
    trialEnd: NOW - DAY
  }, NOW);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'expired');
  assert.match(events[0].id, /^subscription_expired_/);
});
