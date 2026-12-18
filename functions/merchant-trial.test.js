'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMerchantTrialProvisioner, trialWindowFromAuthCreation, TRIAL_MS } = require('./merchant-trial');

function fakeFirestore(seed = {}) {
  const documents = new Map(Object.entries(seed));
  const serverTimestamp = { server: true };
  const db = {
    collection(name) {
      return { doc(id) { return { path: name + '/' + id }; } };
    },
    async runTransaction(callback) {
      const pending = [];
      const transaction = {
        async get(ref) {
          const value = documents.get(ref.path);
          return { exists: value !== undefined, data: () => value };
        },
        create(ref, value) {
          if (documents.has(ref.path) || pending.some(item => item.path === ref.path)) {
            throw new Error('already-exists');
          }
          pending.push({ path: ref.path, value });
        }
      };
      const result = await callback(transaction);
      for (const item of pending) documents.set(item.path, item.value);
      return result;
    }
  };
  return { db, documents, serverTimestamp };
}
const Timestamp = { fromMillis: value => ({ millis: value, toMillis() { return this.millis; } }) };
const FieldValue = { serverTimestamp: () => ({ server: true }) };
const user = {
  uid: 'merchant-1',
  email: 'merchant@example.com',
  displayName: 'Merchant',
  metadata: { creationTime: '2026-12-17T09:00:00.000Z' },
  emailVerified: true
};

test('trial starts at Firebase Auth account creation and lasts exactly 14 days', async () => {
  const { db, documents } = fakeFirestore();
  const provision = createMerchantTrialProvisioner({ db, Timestamp, FieldValue, isCreator: () => false });
  const result = await provision(user);
  const subscription = documents.get('merchantSubscriptions/merchant-1');
  assert.equal(result.created, true);
  assert.equal(subscription.status, 'trial');
  assert.equal(subscription.trialStart.toMillis(), Date.parse(user.metadata.creationTime));
  assert.equal(subscription.trialEnd.toMillis(), Date.parse(user.metadata.creationTime) + TRIAL_MS);
  assert.equal(documents.get('merchantDirectory/merchant-1').createdAt.toMillis(), Date.parse(user.metadata.creationTime));
});

test('existing subscription is never restarted or extended', async () => {
  const existing = { uid: 'merchant-1', status: 'expired', trialEnd: Timestamp.fromMillis(1) };
  const { db, documents } = fakeFirestore({ 'merchantSubscriptions/merchant-1': existing });
  const provision = createMerchantTrialProvisioner({ db, Timestamp, FieldValue, isCreator: () => false });
  const result = await provision(user);
  assert.deepEqual(result, { created: false, skipped: 'subscription-exists' });
  assert.equal(documents.get('merchantSubscriptions/merchant-1'), existing);
});

test('Creator account never receives a merchant trial', async () => {
  const { db, documents } = fakeFirestore();
  const provision = createMerchantTrialProvisioner({ db, Timestamp, FieldValue, isCreator: () => true });
  assert.deepEqual(await provision(user), { created: false, skipped: 'creator' });
  assert.equal(documents.size, 0);
});

test('invalid Auth creation time fails closed', () => {
  assert.throws(() => trialWindowFromAuthCreation({ ...user, metadata: { creationTime: 'invalid' } }));
});

test('directory UID mismatch prevents subscription creation', async () => {
  const { db, documents } = fakeFirestore({ 'merchantDirectory/merchant-1': { uid: 'someone-else' } });
  const provision = createMerchantTrialProvisioner({ db, Timestamp, FieldValue, isCreator: () => false });
  await assert.rejects(() => provision(user), /identity mismatch/);
  assert.equal(documents.has('merchantSubscriptions/merchant-1'), false);
});
