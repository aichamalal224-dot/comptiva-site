const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('cloudflare-worker.js', 'utf8');
const wrangler = fs.readFileSync('wrangler.toml', 'utf8');
assert.match(source, /env\.COMPTIVA_ALLOWED_ORIGIN/);
assert.match(source, /env\.FIREBASE_PROJECT_ID/);
assert.match(source, /env\.COMPTIVA_CREATOR_UID/);
assert.match(source, /claims\.aud !== firebaseProjectId/);
assert.match(source, /claims\.sub !== creatorUid/);
assert.match(source, /claims\.email_verified === true/);
assert.match(source, /mamadoumalald214@gmail\.com/);
assert.match(wrangler, /database_id\s*=\s*"212f29f7-5169-4a5c-ac8a-f82528fb7305"/,
  'The existing Wrangler config is the production D1 binding; do not reuse it for TEST.');

const executable = source.replace('export default {', 'globalThis.__worker = {');
const context = { Response, URL, TextEncoder, TextDecoder, Request, Headers, atob, fetch };
vm.runInNewContext(executable, context);
const worker = context.__worker;
(async () => {
  const testOrigin = 'https://comptiva-test.example';
  const env = {
    COMPTIVA_ALLOWED_ORIGIN: testOrigin,
    FIREBASE_PROJECT_ID: 'comptiva-test',
    COMPTIVA_CREATOR_UID: 'test-creator-uid-123456'
  };
  const health = await worker.fetch(new Request('https://worker.test/health', {
    headers: { Origin: testOrigin }
  }), env);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('Access-Control-Allow-Origin'), testOrigin);
  const denied = await worker.fetch(new Request('https://worker.test/health', {
    headers: { Origin: 'https://aichamalal224-dot.github.io' }
  }), env);
  assert.equal(denied.status, 403, 'The production site must not be accepted by the TEST Worker.');

  const productionFallback = await worker.fetch(new Request('https://worker.production/health', {
    headers: { Origin: 'https://aichamalal224-dot.github.io' }
  }), {});
  assert.equal(productionFallback.status, 200);
  assert.equal(productionFallback.headers.get('Access-Control-Allow-Origin'), 'https://aichamalal224-dot.github.io');
  const preflight = await worker.fetch(new Request('https://worker.test/api/test', {
    method: 'OPTIONS', headers: { Origin: testOrigin }
  }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), testOrigin);
  const invalid = await worker.fetch(new Request('https://worker.test/health', {
    headers: { Origin: testOrigin }
  }), { ...env, FIREBASE_PROJECT_ID: 'invalid project id' });
  assert.equal(invalid.status, 500);
  console.log('Cloudflare Worker environment isolation tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
