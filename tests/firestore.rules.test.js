const fs = require('node:fs');
const path = require('node:path');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} = require('@firebase/rules-unit-testing');
const {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
  Timestamp
} = require('firebase/firestore');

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
      displayName: 'Usurpation'
    }));
    await assertSucceeds(getDoc(doc(creatorDb, 'merchantDirectory/merchant-a')));
  });

  it('does not let the Creator bypass the UID boundary under users/{userId}', async () => {
    const creatorDb = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-a/comptivaData/main'), { db: { clients: [] } });
    });
    await assertFails(getDoc(doc(creatorDb, 'users/merchant-a/comptivaData/main')));
  });

  it('denies access to unrelated paths by default', async () => {
    const db = testEnv.authenticatedContext('merchant-a').firestore();
    await assertFails(getDoc(doc(db, 'organizations/org-a')));
    await assertFails(setDoc(doc(db, 'organizations/org-a'), { ownerUid: 'merchant-a' }));
  });
});
