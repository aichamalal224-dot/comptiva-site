'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const source = readFileSync(join(__dirname, 'test-cloudflare-business-live.integration.mjs'), 'utf8');

test('Creator token identity is gated by verified UID, claims and Identity Toolkit lookup', () => {
  const match = source.match(/const creatorIdentityValid =([\s\S]*?);/);
  assert.ok(match, 'Creator identity validation gate must exist');
  const gate = match[1];
  assert.match(gate, /verifiedCreatorToken\?\.uid === creatorUid/);
  assert.match(gate, /creatorClaims\.sub === creatorUid/);
  assert.match(gate, /creatorClaims\.user_id === creatorUid/);
  assert.match(gate, /creatorLookupStatus === 200/);
  assert.match(gate, /lookupUidMatches/);
  assert.doesNotMatch(gate, /creatorAuth\.localId/,
    'Identity Toolkit response localId is diagnostic only, not the identity authority');
});

test('Creator localId discrepancy remains visible as an advisory diagnostic', () => {
  assert.match(source, /returnedLocalIdMatches: creatorResponseLocalIdMatches/);
  assert.match(source, /returnedLocalIdIsAdvisory: true/);
  assert.match(source, /creatorResponseKeys: Object\.keys\(creatorAuth\)\.sort\(\)/);
  assert.match(source, /verifiedTrialResponseKeys: Object\.keys\(verifiedTrialAuth\)\.sort\(\)/);
  assert.match(source, /localId absent des deux réponses signInWithCustomToken/);
  assert.match(source, /localId Identity Toolkit présent mais différent/);
});
