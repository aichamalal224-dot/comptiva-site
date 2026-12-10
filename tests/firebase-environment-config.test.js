const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const match = html.match(/<!-- Configuration publique Firebase[\s\S]*?<script>([\s\S]*?)<\/script>/);
assert.ok(match, 'Environment Firebase configuration script must exist.');

function configFor(hostname) {
  const window = {};
  vm.runInNewContext(match[1], { window, location: { hostname } });
  return window.COMPTIVA_ENV_CONFIG;
}

const testHosts = [
  'comptiva-frontend-test.pages.dev',
  'c768d507.comptiva-frontend-test.pages.dev',
  'test-creator-merchant-manage.comptiva-frontend-test.pages.dev',
  'localhost',
  '127.0.0.1'
];
for (const host of testHosts) {
  const config = configFor(host);
  assert.equal(config.environment, 'test', host + ' must use Firebase TEST.');
  assert.equal(config.firebase.projectId, 'comptiva-test', host + ' must never access production data.');
  assert.equal(config.publicApiUrl, '', host + ' must never route TEST requests to Production public API.');
}

const productionHosts = [
  'aichamalal224-dot.github.io',
  'comptiva.example',
  'www.comptiva.example'
];
for (const host of productionHosts) {
  const config = configFor(host);
  assert.equal(config.environment, 'production', host + ' must use Firebase Production.');
  assert.equal(config.firebase.projectId, 'comptiva-6c3cb', host + ' must not access TEST data.');
  assert.equal(config.publicApiUrl, 'https://comptiva-public-api.aichamalal224.workers.dev', host + ' must route Creator public-ad requests to Production.');
}

console.log('Firebase environment separation: ' + testHosts.length + ' TEST hosts and ' +
  productionHosts.length + ' Production hosts passed.');
