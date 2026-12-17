'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { describe, it } = require('node:test');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function section(start, end) {
  const from = html.indexOf(start);
  assert.notEqual(from, -1, 'Missing source declaration: ' + start);
  const to = html.indexOf(end, from);
  assert.notEqual(to, -1, 'Missing end declaration: ' + end);
  return html.slice(from, to);
}

const runtime = vm.runInNewContext([
  section('const krediEmptyDB=', 'function krediStatus('),
  section('function krediStableStringify(', 'function krediThreeWayMergeDatabases('),
  section('function krediThreeWayMergeDatabases(', 'function krediMergeDatabases('),
  ';({ krediEmptyDB, krediStableStringify, krediThreeWayMergeDatabases })'
].join('\n'));

function plain(value) { return JSON.parse(JSON.stringify(value)); }

const reminderRuntime = vm.runInNewContext([
  section('function krediSubscriptionReminderMessage(', 'function renderSubscriptionReminder('),
  ';({ krediSubscriptionReminderMessage })'
].join('\n'));


function createRestoreHarness(options = {}) {
  const storage = new Map();
  const alerts = [];
  let queued = 0;
  let rendered = 0;
  const originalDB = {
    clients: [{ id: 'existing-client', name: 'Existing' }],
    debts: [], payments: [], customerCredits: [], sales: [],
    purchases: [], expenses: [], products: []
  };
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) {
      if (options.failArchiveWrite) throw new Error('quota-exceeded');
      storage.set(key, String(value));
    },
    removeItem(key) { storage.delete(key); }
  };
  class MockFileReader {
    readAsText(file) {
      this.result = file.content;
      this.onload();
    }
  }
  const context = {
    STORE: 'comptiva_user_v1_guest',
    SUB_STORE: 'comptiva_subscription_v1_guest',
    krediUser: null,
    db: originalDB,
    localStorage,
    FileReader: MockFileReader,
    alert(message) { alerts.push(message); },
    confirm() { return true; },
    clearTimeout() {},
    saveDB() { return options.saveDBResult !== false; },
    renderAll() { rendered++; },
    krediQueueCloudSave() { queued++; },
    flash() {},
    krediRemoteDBIsStructurallyValid() { return true; },
    krediRemoteDBIsFinanciallyValid() { return true; },
    restoreSaleTypeValid() { return true; },
    saleAmountsValid() { return true; },
    isValidDateKey() { return true; },
    dayKey() { return '2026-12-17'; },
    restoreLedgerAmountValid() { return true; },
    restorePurchaseQuantityValid() { return true; },
    comptivaValidStockQuantity() { return true; },
    krediSaveInFlight: false,
    krediRestoreInProgress: false,
    krediRecoveryBlocked: false,
    krediSaveTimer: null,
    console
  };
  const restoreSource = section('function restoreData(event)', 'function exportCSV(');
  const restoreData = vm.runInNewContext(restoreSource + '\\nrestoreData;', context);
  const backup = JSON.stringify({
    uid: '',
    data: { clients: [], sales: [], debts: [] }
  });
  restoreData({
    target: {
      files: [{ size: Buffer.byteLength(backup), content: backup }],
      value: 'selected-backup.json'
    }
  });
  return {
    context, storage, alerts, originalDB,
    queued: () => queued,
    rendered: () => rendered
  };
}

describe('COMPTIVA backup, restore and multi-device merge protections', function () {
  it('merges independent additions from two devices without losing either', function () {
    const base = runtime.krediEmptyDB();
    const local = { ...base, clients: [{ id: 'local-client', name: 'Local' }] };
    const remote = { ...base, clients: [{ id: 'remote-client', name: 'Remote' }] };
    const result = runtime.krediThreeWayMergeDatabases(base, local, remote);
    assert.deepEqual(plain(result.conflicts), []);
    assert.deepEqual(plain(result.data.clients.map(x => x.id).sort()), ['local-client', 'remote-client']);
  });

  it('preserves a local deletion when the remote record has not changed', function () {
    const base = { ...runtime.krediEmptyDB(), clients: [{ id: 'client-1', name: 'Initial' }] };
    const local = runtime.krediEmptyDB();
    const remote = { ...runtime.krediEmptyDB(), clients: [{ id: 'client-1', name: 'Initial' }] };
    const result = runtime.krediThreeWayMergeDatabases(base, local, remote);
    assert.deepEqual(plain(result.conflicts), []);
    assert.deepEqual(plain(result.data.clients), []);
  });

  it('blocks synchronization when a row has no stable ID instead of guessing its identity', function () {
    const base = runtime.krediEmptyDB();
    const local = { ...base, clients: [{ name: 'Client sans identifiant' }] };
    const remote = { ...base, clients: [{ name: 'Client sans identifiant' }] };
    const result = runtime.krediThreeWayMergeDatabases(base, local, remote);
    assert.deepEqual(plain(result.conflicts), [
      { table: 'clients', id: null, reason: 'missing-stable-id', count: 2 }
    ]);
  });

  it('blocks conflicting edits to the same record instead of silently overwriting', function () {
    const base = { ...runtime.krediEmptyDB(), clients: [{ id: 'client-1', name: 'Initial' }] };
    const local = { ...runtime.krediEmptyDB(), clients: [{ id: 'client-1', name: 'Local edit' }] };
    const remote = { ...runtime.krediEmptyDB(), clients: [{ id: 'client-1', name: 'Remote edit' }] };
    const result = runtime.krediThreeWayMergeDatabases(base, local, remote);
    assert.deepEqual(plain(result.conflicts), [{ table: 'clients', id: 'client-1' }]);
  });

  it('blocks a remote edit racing with a local deletion', function () {
    const base = { ...runtime.krediEmptyDB(), products: [{ id: 'product-1', quantity: 5 }] };
    const local = runtime.krediEmptyDB();
    const remote = { ...runtime.krediEmptyDB(), products: [{ id: 'product-1', quantity: 4 }] };
    const result = runtime.krediThreeWayMergeDatabases(base, local, remote);
    assert.deepEqual(plain(result.conflicts), [{ table: 'products', id: 'product-1' }]);
  });


  it('shows automatic in-app reminders three days before, one day before and after expiry', function () {
    const now = Date.parse('2026-12-03T00:00:00.000Z');
    const reminder = reminderRuntime.krediSubscriptionReminderMessage;
    assert.match(reminder('trial', '2026-12-06T00:00:00.000Z', null, now), /expire dans 3 jour/);
    assert.match(reminder('active', null, '2026-12-04T00:00:00.000Z', now), /expire dans 1 jour/);
    assert.match(reminder('expired', null, null, now), /est expiré/);
    assert.match(reminder('suspended', null, null, now), /suspendu/);
    assert.equal(reminder('active', null, '2026-12-13T00:00:00.000Z', now), '');
  });


  it('keeps local stores and cloud writes isolated by authenticated account UID', function () {
    const accountStore = section('function krediUseAccountStore(uid)', 'function krediRemoteDBIsStructurallyValid(');
    assert.ok(accountStore.includes("STORE='comptiva_user_v1_'+uid"));
    assert.ok(accountStore.includes("SUB_STORE='comptiva_subscription_v1_'+uid"));
    const cloudQueue = section('function krediQueueCloudSave()', 'function krediHandleLoginClick(');
    assert.ok(cloudQueue.includes('const uid=krediUser.uid'));
    assert.ok(cloudQueue.includes("collection('users').doc(uid)"));
    assert.ok(cloudQueue.includes('if(!krediUser||krediUser.uid!==uid)return'));
    assert.ok(cloudQueue.includes("comptiva_pending_'+uid"));
  });

  it('exports account-bound, validated backups with bounded size and recovery copies', function () {
    const backup = section('function backupData()', 'function restoreSaleTypeValid(');
    assert.match(backup, /krediRemoteDBIsStructurallyValid\(db\)/);
    assert.match(backup, /krediRemoteDBIsFinanciallyValid\(db\)/);
    assert.match(backup, /backupUid=krediUser\?\.uid/);
    assert.match(backup, /recoveryCopies/);
    assert.match(backup, /25\*1024\*1024/);
  });

  it('validates restore ownership and financial references before changing stored data', function () {
    const restore = section('function restoreData(event)', 'function exportCSV(');
    assert.match(restore, /parsed\.uid!==restoreUid/);
    assert.match(restore, /duplicate-id/);
    assert.match(restore, /invalid-sales-ledger/);
    assert.match(restore, /payment-total-exceeded/);
    assert.match(restore, /preRestoreArchive/);
    assert.match(restore, /krediRestoreInProgress=true/);
    assert.ok(restore.indexOf('if(!saveDB())') < restore.indexOf('krediQueueCloudSave()'));
    assert.match(restore, /krediRestoreInProgress=false;krediQueueCloudSave\(\)/);
  });

  it('creates a pre-restore recovery archive before replacing the current register', function () {
    const harness = createRestoreHarness();
    assert.deepEqual(plain(harness.context.db.clients), []);
    assert.equal(harness.queued(), 1);
    assert.equal(harness.storage.size, 1);
    const archive = JSON.parse(Array.from(harness.storage.values())[0]);
    assert.equal(archive.app, 'COMPTIVA');
    assert.equal(archive.type, 'pre-cleanup-recovery');
    assert.equal(archive.raw, JSON.stringify(harness.originalDB));
  });

  it('keeps the existing register untouched when the recovery archive cannot be written', function () {
    const harness = createRestoreHarness({ failArchiveWrite: true });
    assert.equal(harness.context.db.clients[0].id, 'existing-client');
    assert.equal(harness.queued(), 0);
    assert.equal(harness.storage.size, 0);
    assert.equal(harness.context.krediRestoreInProgress, false);
    assert.equal(harness.alerts.length, 1);
  });

  it('rolls back the in-memory register and removes the temporary archive when saving restored data fails', function () {
    const harness = createRestoreHarness({ saveDBResult: false });
    assert.equal(harness.context.db.clients[0].id, 'existing-client');
    assert.equal(harness.queued(), 0);
    assert.equal(harness.storage.size, 0);
    assert.equal(harness.context.krediRestoreInProgress, false);
    assert.equal(harness.rendered(), 1);
    assert.equal(harness.alerts.length, 1);
  });

});
