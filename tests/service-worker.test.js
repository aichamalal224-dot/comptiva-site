const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('sw.js', 'utf8');
const handlers = {};
const cacheStore = new Map();
const calls = { addAll: [], deleted: [], claimed: false, skipped: false };
const normalize = key => new URL(typeof key === 'string' ? key : key.url, 'https://comptiva.example/').href;

const caches = {
  async open(name) {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const entries = cacheStore.get(name);
    return {
      async addAll(items) {
        calls.addAll.push({ name, items: [...items] });
        for (const item of items) entries.set(normalize(item), new Response('cached:' + item));
      },
      async put(key, response) { entries.set(normalize(key), response); },
      async match(key) { return entries.get(normalize(key)) || null; }
    };
  },
  async keys() { return [...cacheStore.keys()]; },
  async delete(name) { calls.deleted.push(name); return cacheStore.delete(name); },
  async match(key) {
    for (const entries of cacheStore.values()) if (entries.has(normalize(key))) return entries.get(normalize(key));
    return null;
  }
};

const self = {
  location: { origin: 'https://comptiva.example' },
  clients: { async claim() { calls.claimed = true; } },
  async skipWaiting() { calls.skipped = true; },
  addEventListener(name, callback) { handlers[name] = callback; }
};

vm.runInNewContext(source, {
  self, caches, URL, Response, Promise,
  fetch: async () => { throw new Error('offline'); },
  console
});

async function runEvent(name, event) {
  handlers[name](event);
  if (event.pending) await Promise.all(event.pending);
}

(async () => {
  const install = { pending: [], waitUntil(p) { this.pending.push(p); } };
  await runEvent('install', install);
  assert.deepEqual(calls.addAll[0].items, [
    './', './index.html', './multi-store-model.js', './multi-store-app.js',
    './manifest.webmanifest', './comptiva-icon.svg'
  ]);
  assert.equal(calls.skipped, true);

  const oldCache = 'comptiva-shell-v1';
  cacheStore.set(oldCache, new Map());
  const activate = { pending: [], waitUntil(p) { this.pending.push(p); } };
  await runEvent('activate', activate);
  assert.deepEqual(calls.deleted, [oldCache]);
  assert.equal(calls.claimed, true);

  let navigationResponse;
  const navigation = {
    request: { method: 'GET', mode: 'navigate', url: 'https://comptiva.example/app' },
    respondWith(p) { this.pending = p; }
  };
  handlers.fetch(navigation);
  await navigation.pending.then(response => { navigationResponse = response; });
  assert.equal(await navigationResponse.text(), 'cached:./index.html');

  let assetResponse;
  const asset = {
    request: { method: 'GET', mode: 'no-cors', url: 'https://comptiva.example/multi-store-app.js' },
    respondWith(p) { this.pending = p; }
  };
  handlers.fetch(asset);
  await asset.pending.then(response => { assetResponse = response; });
  assert.match(await assetResponse.text(), /^cached:/);

  console.log('Service worker: cache shell, scripts essentiels, activation et lecture des ressources vérifiés.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
