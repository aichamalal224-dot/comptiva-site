const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const manifest = JSON.parse(fs.readFileSync('manifest.webmanifest', 'utf8'));
const html = fs.readFileSync('index.html', 'utf8');
for (const [file, size] of [['comptiva-icon-192.png', 192], ['comptiva-icon-512.png', 512]]) {
  const png = fs.readFileSync(file);
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', file + ' must be a PNG');
  assert.equal(png.readUInt32BE(16), size, file + ' width');
  assert.equal(png.readUInt32BE(20), size, file + ' height');
}
assert.ok(html.includes('rel="apple-touch-icon" sizes="180x180" href="./comptiva-icon-180.png"'));
assert.ok(manifest.icons.some(icon => icon.src === './comptiva-icon-192.png' && icon.sizes === '192x192'));
assert.ok(manifest.icons.some(icon => icon.src === './comptiva-icon-512.png' && icon.sizes === '512x512' && icon.purpose.includes('maskable')));
const source = fs.readFileSync('sw.js', 'utf8');
const handlers = {};
const cacheStore = new Map();
const calls = { addAll: [], deleted: [], claimed: false, skipped: false, firebaseFetches: [] };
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
  fetch: async (url) => { calls.firebaseFetches.push(url); throw new Error('offline'); },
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
    './comptiva-financial-outbox.mjs', './comptiva-financial-outbox-bridge.js',
    './manifest.webmanifest', './comptiva-icon.svg',
    './comptiva-icon-180.png', './comptiva-icon-192.png', './comptiva-icon-512.png'
  ]);
  assert.equal(calls.skipped, true);
  assert.deepEqual(calls.firebaseFetches, [
    'https://www.gstatic.com/firebase/10.14.1/firebase-app-compat.js',
    'https://www.gstatic.com/firebase/10.14.1/firebase-auth-compat.js',
    'https://www.gstatic.com/firebase/10.14.1/firebase-functions-compat.js',
    'https://www.gstatic.com/firebase/10.14.1/firebase-firestore-compat.js'
  ]);

  const oldCache = 'comptiva-shell-v1';
  const previousCache = 'comptiva-shell-v2';
  const staleCache = 'comptiva-shell-v5';
  cacheStore.set(oldCache, new Map());
  cacheStore.set(previousCache, new Map());
  cacheStore.set(staleCache, new Map());
  assert.ok(cacheStore.has('comptiva-shell-v6'), 'new shell cache must be installed');
  const activate = { pending: [], waitUntil(p) { this.pending.push(p); } };
  await runEvent('activate', activate);
  assert.deepEqual(calls.deleted.sort(), [oldCache, previousCache, staleCache].sort());
  assert.ok(cacheStore.has('comptiva-shell-v6'), 'new shell cache must remain active');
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

  const sdkUrl = 'https://www.gstatic.com/firebase/10.14.1/firebase-app-compat.js';
  const sdkCache = await caches.open('comptiva-shell-v3');
  await sdkCache.put(sdkUrl, new Response('cached:firebase-sdk'));
  let sdkResponse;
  const sdkRequest = {
    request: { method: 'GET', mode: 'cors', url: sdkUrl },
    respondWith(p) { this.pending = p; }
  };
  handlers.fetch(sdkRequest);
  await sdkRequest.pending.then(response => { sdkResponse = response; });
  assert.equal(await sdkResponse.text(), 'cached:firebase-sdk');

  for (const path of ['/comptiva-financial-outbox.mjs','/comptiva-financial-outbox-bridge.js']) {
    let cachedModule;
    const moduleRequest = {
      request: { method: 'GET', mode: 'cors', url: 'https://comptiva.example' + path },
      respondWith(p) { this.pending = p; }
    };
    handlers.fetch(moduleRequest);
    await moduleRequest.pending.then(response => { cachedModule = response; });
    assert.match(await cachedModule.text(), /^cached:/, path + ' must be cached for offline operation queue');
  }

  console.log('Service worker: shell, financial outbox modules, SDK Firebase, activation and offline reads verified.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
