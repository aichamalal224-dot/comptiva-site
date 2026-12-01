const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} = require('@firebase/rules-unit-testing');
const {
  doc,
  getDoc,
  getDocs,
  collection,
  setDoc,
  updateDoc,
  serverTimestamp,
  Timestamp,
  runTransaction
} = require('firebase/firestore');
const assert = require('node:assert/strict');

const CREATOR_UID = 'ELopCSbMMrSTDEMCzNhchqonGci2';
let testEnv;

describe('COMPTIVA Firestore security rules', function () {
  this.timeout(30000);

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-comptiva-rules',
      firestore: {
        rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8')
      }
    });
  });

  afterEach(async () => {
    await testEnv.clearFirestore();
  });

  after(async () => {
    await testEnv.cleanup();
  });

  async function seedSubscription(uid, status = 'trial', endOffsetMs = 10 * 86400000) {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'merchantSubscriptions', uid), {
        uid,
        status,
        trialEnd: Timestamp.fromMillis(Date.now() + endOffsetMs),
        paidUntil: Timestamp.fromMillis(Date.now() + endOffsetMs)
      });
    });
  }

  it('allows a merchant to read only their own private data, even without an active subscription', async () => {
    const ownDb = testEnv.authenticatedContext('merchant-a').firestore();
    const otherDb = testEnv.authenticatedContext('merchant-b').firestore();
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-a/comptivaData/main'), { db: { clients: [] } });
    });
    await assertSucceeds(getDoc(doc(ownDb, 'users/merchant-a/comptivaData/main')));
    await assertFails(getDoc(doc(otherDb, 'users/merchant-a/comptivaData/main')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'users/merchant-a/comptivaData/main')));
  });

  it('allows writes only while the matching merchant subscription is active', async () => {
    const db = testEnv.authenticatedContext('merchant-a').firestore();
    await seedSubscription('merchant-a', 'trial', 10 * 86400000);
    await assertSucceeds(setDoc(doc(db, 'users/merchant-a/comptivaData/main'), { db: { clients: [] } }));

    await seedSubscription('merchant-b', 'trial', -1000);
    const expiredDb = testEnv.authenticatedContext('merchant-b').firestore();
    await assertFails(setDoc(doc(expiredDb, 'users/merchant-b/comptivaData/main'), { db: { clients: [] } }));
  });

  it('allows a merchant to create one valid 14-day trial but not extend or edit it', async () => {
    const db = testEnv.authenticatedContext('merchant-a').firestore();
    const validEnd = Timestamp.fromMillis(Date.now() + 13 * 86400000);
    await assertSucceeds(setDoc(doc(db, 'merchantSubscriptions/merchant-a'), {
      uid: 'merchant-a',
      status: 'trial',
      trialStart: serverTimestamp(),
      trialEnd: validEnd,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(doc(db, 'merchantSubscriptions/merchant-a'), {
      trialEnd: Timestamp.fromMillis(Date.now() + 20 * 86400000)
    }));

    const overlongDb = testEnv.authenticatedContext('merchant-b').firestore();
    await assertFails(setDoc(doc(overlongDb, 'merchantSubscriptions/merchant-b'), {
      uid: 'merchant-b',
      status: 'trial',
      trialStart: serverTimestamp(),
      trialEnd: Timestamp.fromMillis(Date.now() + 15 * 86400000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });

  it('restricts merchantDirectory updates to the owner and keeps reads for the Creator', async () => {
    const merchantDb = testEnv.authenticatedContext('merchant-a').firestore();
    const otherDb = testEnv.authenticatedContext('merchant-b').firestore();
    const creatorDb = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await assertSucceeds(setDoc(doc(merchantDb, 'merchantDirectory/merchant-a'), {
      uid: 'merchant-a',
      email: 'merchant@example.test',
      displayName: 'Marchand A',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
    await assertSucceeds(updateDoc(doc(merchantDb, 'merchantDirectory/merchant-a'), {
      displayName: 'Marchand A modifié',
      updatedAt: serverTimestamp()
    }));
    await assertFails(getDoc(doc(merchantDb, 'merchantDirectory/merchant-a')));
    await assertFails(updateDoc(doc(otherDb, 'merchantDirectory/merchant-a'), {
      displayName: 'Usurpation',
      updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(doc(merchantDb, 'merchantDirectory/merchant-a'), {
      uid: 'merchant-b',
      updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(doc(merchantDb, 'merchantDirectory/merchant-a'), {
      displayName: 'Horodatage falsifié',
      updatedAt: Timestamp.fromMillis(Date.now() - 60000)
    }));
    await assertFails(setDoc(doc(otherDb, 'merchantDirectory/merchant-b'), {
      uid: 'merchant-b',
      email: 'merchant-b@example.test',
      updatedAt: serverTimestamp()
    }));
    await assertSucceeds(getDoc(doc(creatorDb, 'merchantDirectory/merchant-a')));
  });

  it('restricts subscription reads and prevents merchants from granting themselves paid status', async () => {
    const merchantA = testEnv.authenticatedContext('merchant-a').firestore();
    const merchantB = testEnv.authenticatedContext('merchant-b').firestore();
    const creator = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await seedSubscription('merchant-a', 'trial', 10 * 86400000);
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'merchantSubscriptions/merchant-b'), {
        uid: 'merchant-b',
        status: 'paid',
        paidUntil: Timestamp.fromMillis(Date.now() + 30 * 86400000)
      });
    });

    await assertSucceeds(getDoc(doc(merchantA, 'merchantSubscriptions/merchant-a')));
    await assertFails(getDoc(doc(merchantA, 'merchantSubscriptions/merchant-b')));
    await assertFails(getDoc(doc(merchantB, 'merchantSubscriptions/merchant-a')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'merchantSubscriptions/merchant-a')));
    await assertFails(getDocs(collection(merchantA, 'merchantSubscriptions')));
    await assertFails(updateDoc(doc(merchantA, 'merchantSubscriptions/merchant-a'), {
      status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() + 30 * 86400000)
    }));
    await assertFails(setDoc(doc(merchantA, 'merchantSubscriptions/merchant-a'), {
      uid: 'merchant-a',
      status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() + 30 * 86400000)
    }));
    await assertSucceeds(getDoc(doc(creator, 'merchantSubscriptions/merchant-b')));
  });

  it('rejects a trial end value that is not a Firestore timestamp', async () => {
    const db = testEnv.authenticatedContext('merchant-invalid-trial').firestore();
    await assertFails(setDoc(doc(db, 'merchantSubscriptions/merchant-invalid-trial'), {
      uid: 'merchant-invalid-trial',
      status: 'trial',
      trialStart: serverTimestamp(),
      trialEnd: 'in two weeks',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });

  it('does not let the Creator bypass the UID boundary under users/{userId}', async () => {
    const creatorDb = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-a/comptivaData/main'), { db: { clients: [] } });
    });
    await assertFails(getDoc(doc(creatorDb, 'users/merchant-a/comptivaData/main')));
  });

  it('allows concurrent transactional writes to the merchant data document', async () => {
    await seedSubscription('merchant-sync', 'trial', 10 * 86400000);
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-sync/comptivaData/main'), {
        db: { clients: [], sales: [] }
      });
    });

    const dbA = testEnv.authenticatedContext('merchant-sync', { device: 'A' }).firestore();
    const dbB = testEnv.authenticatedContext('merchant-sync', { device: 'B' }).firestore();
    const refA = doc(dbA, 'users/merchant-sync/comptivaData/main');
    const refB = doc(dbB, 'users/merchant-sync/comptivaData/main');

    async function saveFromDevice(firestore, ref, row) {
      return runTransaction(firestore, async transaction => {
        const snapshot = await transaction.get(ref);
        const remote = snapshot.data().db;
        const byId = new Map((remote.clients || []).map(item => [item.id, item]));
        byId.set(row.id, row);
        const merged = { ...remote, clients: [...byId.values()] };
        transaction.set(ref, { db: merged, updatedAt: serverTimestamp() });
        return merged;
      });
    }

    await Promise.all([
      saveFromDevice(dbA, refA, { id: 'client-from-A', name: 'Client A' }),
      saveFromDevice(dbB, refB, { id: 'client-from-B', name: 'Client B' })
    ]);

    const finalSnapshot = await getDoc(doc(dbA, 'users/merchant-sync/comptivaData/main'));
    const ids = finalSnapshot.data().db.clients.map(item => item.id).sort();
    assert.deepEqual(ids, ['client-from-A', 'client-from-B']);
  });

  it('merges independent app records but currently gives local data priority for the same ID', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediMergeDatabases(');
    const end = html.indexOf('async function krediInitFirebase()', start);
    assert.ok(start >= 0 && end > start, 'The production merge function must be present in index.html');
    const source = html.slice(start, end).trim().replace(/;$/, '');
    const merge = vm.runInNewContext('(' + source + ')', { krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] }) });

    const local = { clients: [{ id: 'same', name: 'Local edit' }, { id: 'local-only', name: 'Local' }] };
    const remote = { clients: [{ id: 'same', name: 'Remote edit' }, { id: 'remote-only', name: 'Remote' }] };
    const merged = merge(local, remote, true);
    const byId = new Map(merged.clients.map(row => [row.id, row]));

    assert.equal(byId.get('local-only').name, 'Local');
    assert.equal(byId.get('remote-only').name, 'Remote');
    assert.equal(byId.get('same').name, 'Local edit');
  });


  it('detects same-ID edits instead of silently choosing a device version', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediFindSyncConflicts(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    assert.ok(start >= 0 && end > start, 'The production conflict detector must be present in index.html');
    const source = html.slice(start, end).trim().replace(/;$/, '');
    const findConflicts = vm.runInNewContext('(' + source + ')', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });

    const local = { clients: [{ id: 'same', name: 'Local edit' }, { id: 'local-only', name: 'Local' }] };
    const remote = { clients: [{ id: 'same', name: 'Remote edit' }, { id: 'remote-only', name: 'Remote' }] };
    assert.deepEqual(JSON.parse(JSON.stringify(findConflicts(local, remote))), [{ table: 'clients', id: 'same' }]);

    const identical = { clients: [{ id: 'same', name: 'Identical' }] };
    assert.deepEqual(JSON.parse(JSON.stringify(findConflicts(identical, identical))), []);
    assert.deepEqual(JSON.parse(JSON.stringify(findConflicts({ clients: [{ id: 'A', name: 'A' }] }, { clients: [{ id: 'B', name: 'B' }] }))), []);
    assert.deepEqual(JSON.parse(JSON.stringify(findConflicts({ profile: { name: 'Local' } }, { profile: { name: 'Remote' } }))), [{ table: 'profile', id: 'profile' }]);
  });

  it('denies access to unrelated paths by default', async () => {
    const db = testEnv.authenticatedContext('merchant-a').firestore();
    await assertFails(getDoc(doc(db, 'organizations/org-a')));
    await assertFails(setDoc(doc(db, 'organizations/org-a'), { ownerUid: 'merchant-a' }));
  });
});
