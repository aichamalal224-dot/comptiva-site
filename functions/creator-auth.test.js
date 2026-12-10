'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isCreatorAuth, LEGACY_CREATOR_UID } = require('./creator-auth');

test('exports the legacy Creator UID used by scheduled subscription processing', () => {
  assert.equal(LEGACY_CREATOR_UID, '7w8Sc6k8pSahL4vhEgIu8BZ2UCs2');
});

test('Creator authorization accepts only the legacy UID or the exact verified email', () => {
  assert.equal(isCreatorAuth(null), false);
  assert.equal(isCreatorAuth({ token: { email: 'mamadoumalald214@gmail.com', email_verified: true } }), false);
  assert.equal(isCreatorAuth({ uid: 'merchant-a', token: { email: 'mamadoumalald214@gmail.com', email_verified: false } }), false);
  assert.equal(isCreatorAuth({ uid: 'merchant-a', token: { email: 'other@example.com', email_verified: true } }), false);
  assert.equal(isCreatorAuth({ uid: 'merchant-a', token: { email: 'mamadoumalald214@gmail.com', email_verified: 'true' } }), false);
  assert.equal(isCreatorAuth({ uid: 'merchant-a', token: { email: 'MamadouMalalD214@gmail.com', email_verified: true } }), true);
  assert.equal(isCreatorAuth({ uid: '7w8Sc6k8pSahL4vhEgIu8BZ2UCs2', token: {} }), true);
});
