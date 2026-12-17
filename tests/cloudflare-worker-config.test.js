const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { generateKeyPairSync, sign, webcrypto } = require('node:crypto');

const source = fs.readFileSync('cloudflare-worker.js', 'utf8');
const wrangler = fs.readFileSync('wrangler.toml', 'utf8');
const testWorkerSource = fs.readFileSync('cloudflare-business-worker-test.mjs', 'utf8');
const liveWorkflowSource = fs.readFileSync('.github/workflows/test-cloudflare-business-live.yml', 'utf8');
const firebaseTestDeployWorkflow = fs.readFileSync('.github/workflows/deploy-firebase-test.yml', 'utf8');
const firebaseConfig = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
const functionsPackage = JSON.parse(fs.readFileSync('functions/package.json', 'utf8'));
assert.match(firebaseTestDeployWorkflow, /if:\\s*github\\.ref\\s*==\\s*'refs\\/heads\\/test\\/cloudflare-firebase-foundation'/,
  'Firebase TEST deployment must be restricted to the TEST branch.');
assert.match(firebaseTestDeployWorkflow, /ref:\\s*test\\/cloudflare-firebase-foundation/,
  'Firebase TEST deployment must explicitly check out the TEST branch.');
assert.match(firebaseTestDeployWorkflow, /node-version:\\s*'22'/,
  'Firebase TEST deployment must install Node.js 22.');
assert.match(firebaseTestDeployWorkflow, /--project\\s+comptiva-test/,
  'Firebase deployment must target only the comptiva-test project.');
assert.doesNotMatch(firebaseTestDeployWorkflow, /refs\\/heads\\/main/,
  'Firebase TEST deployment must not run from main.');
assert.equal(firebaseConfig.functions.runtime, 'nodejs22',
  'Firebase Functions runtime must match the supported Node.js 22 runtime.');
assert.equal(functionsPackage.engines.node, '22',
  'Cloud Functions package must declare Node.js 22.');

const workerOperationsMatch = testWorkerSource.match(/enabledOperations:\s*\[([^\]]+)\]/);
const liveOperationsMatch = liveWorkflowSource.match(/const expectedOperations = \[([\s\S]*?)\n\s*\];/);
assert.ok(workerOperationsMatch, 'The TEST Worker health operation list must exist.');
assert.ok(liveOperationsMatch, 'The live TEST workflow must declare its expected Worker operations.');
const workerOperations = Array.from(workerOperationsMatch[1].matchAll(/"([^"]+)"/g), match => match[1]).sort();
const liveOperations = Array.from(liveOperationsMatch[1].matchAll(/"([^"]+)"/g), match => match[1]).sort();
assert.deepEqual(liveOperations, workerOperations,
  'The live Firebase TEST workflow must check every current TEST Worker operation exactly once.');
assert.match(source, /env\.COMPTIVA_ALLOWED_ORIGIN/);
assert.match(source, /env\.FIREBASE_PROJECT_ID/);
assert.match(source, /env\.COMPTIVA_CREATOR_UID/);
assert.match(source, /claims\.aud !== firebaseProjectId/);
assert.match(source, /claims\.sub !== creatorUid/);
assert.match(source, /claims\.email_verified === true/);
assert.match(source, /mamadoumalald214@gmail\.com/);
assert.match(wrangler, /database_id\s*=\s*"212f29f7-5169-4a5c-ac8a-f82528fb7305"/,
  'The existing Wrangler config is the production D1 binding; do not reuse it for TEST.');

let mockedFetch = fetch;
const executable = source.replace('export default {',
  'globalThis.__verifyCreator = verifyCreator;\nglobalThis.__worker = {');
const context = {
  Response, URL, TextEncoder, TextDecoder, Request, Headers, atob, btoa,
  URLSearchParams, crypto: webcrypto, fetch: (...args) => mockedFetch(...args)
};
vm.runInNewContext(executable, context);
const worker = context.__worker;
const verifyCreator = context.__verifyCreator;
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
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  publicJwk.kid = 'worker-test-key';
  publicJwk.use = 'sig';
  publicJwk.alg = 'RS256';
  mockedFetch = async () => new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signedToken = claims => {
    const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'worker-test-key' });
    const payload = encode({
      aud: 'comptiva-test', iss: 'https://securetoken.google.com/comptiva-test',
      sub: 'email-creator-uid', email: 'mamadoumalald214@gmail.com',
      email_verified: true, iat: now, auth_time: now, exp: now + 3600, ...claims
    });
    const input = header + '.' + payload;
    return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  };
  const creatorRequest = claims => new Request('https://worker.test/admin', {
    headers: { Authorization: 'Bearer ' + signedToken(claims) }
  });
  assert.equal(await verifyCreator(creatorRequest({}), 'comptiva-test', 'legacy-creator'), true,
    'A verified, allowlisted Creator email must be accepted.');
  assert.equal(await verifyCreator(creatorRequest({ email_verified: false }), 'comptiva-test', 'legacy-creator'), false,
    'An unverified Creator email must be rejected.');
  assert.equal(await verifyCreator(creatorRequest({ email: 'impostor@example.com' }), 'comptiva-test', 'legacy-creator'), false,
    'A different email must be rejected.');
  assert.equal(await verifyCreator(creatorRequest({ auth_time: now + 120 }), 'comptiva-test', 'legacy-creator'), false,
    'A future authentication time must be rejected.');
  assert.equal(await verifyCreator(creatorRequest({ exp: now - 1 }), 'comptiva-test', 'legacy-creator'), false,
    'An expired token must be rejected.');
  assert.equal(await verifyCreator(creatorRequest({ sub: 'legacy-creator', email_verified: false }), 'comptiva-test', 'legacy-creator'), true,
    'The explicitly configured legacy Creator UID remains accepted during transition.');
  const invalid = await worker.fetch(new Request('https://worker.test/health', {
    headers: { Origin: testOrigin }
  }), { ...env, FIREBASE_PROJECT_ID: 'invalid project id' });
  assert.equal(invalid.status, 500);
  console.log('Cloudflare Worker environment isolation tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
