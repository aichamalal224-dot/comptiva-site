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
  deleteDoc,
  serverTimestamp,
  Timestamp,
  runTransaction,
  writeBatch
} = require('firebase/firestore');
const assert = require('node:assert/strict');

const CREATOR_UID = '7w8Sc6k8pSahL4vhEgIu8BZ2UCs2';
let testEnv;

describe('COMPTIVA backup restore safeguards', function () {
  it('checks account identity and in-flight sync before replacing data, then resumes cloud sync after unlock', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function restoreData(event)');
    const end = html.indexOf('reader.readAsText(file)}', start) + 'reader.readAsText(file)}'.length;
    assert.ok(start >= 0 && end > start, 'The production restore handler must be present');
    const restore = html.slice(start, end);
    const accountGuard = restore.indexOf("if(STORE!==restoreStore||(krediUser?.uid||'')!==restoreUid)");
    const syncGuard = restore.indexOf("if(krediSaveInFlight)throw new Error('cloud-save-in-progress')");
    const baselineGuard = restore.indexOf("localStorage.getItem('comptiva_sync_base_'+restoreUid)");
    const baselineValidation = restore.indexOf("!krediRemoteDBIsStructurallyValid(restoreBase)||!krediRemoteDBIsFinanciallyValid(restoreBase)");
    const confirmation = restore.indexOf("if(!confirm(");
    const lock = restore.indexOf('krediRestoreInProgress=true');
    const archive = restore.indexOf("const preRestoreArchive=");
    const replace = restore.indexOf('db={clients:restored.clients');
    const save = restore.indexOf('if(!saveDB())');
    const unlock = restore.indexOf('krediRestoreInProgress=false;krediQueueCloudSave()', save);
    assert.ok(accountGuard >= 0 && syncGuard > accountGuard && baselineGuard > syncGuard &&
      baselineValidation > baselineGuard && confirmation > baselineValidation && lock > confirmation,
      'Account identity, in-flight writes, and a valid account-scoped sync baseline must be checked before confirmation and mutation');
    assert.match(restore, /restore-sync-base-unavailable/);
    assert.ok(archive > lock && replace > archive && save > replace && unlock > save,
      'The pre-restore copy must be created before replacement, and cloud sync must resume only after local save and unlock');
  });
});

describe('COMPTIVA restore cloud confirmation messaging', function () {
  it('does not present a queued cloud sync as confirmed after local restore', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function restoreData(event)');
    const end = html.indexOf('reader.readAsText(file)}', start) + 'reader.readAsText(file)}'.length;
    assert.ok(start >= 0 && end > start, 'The production restore handler must be present');
    const restore = html.slice(start, end);
    assert.match(restore, /Sauvegarde restaurée sur cet appareil\. Synchronisation cloud en attente de confirmation Firebase\./);
    assert.doesNotMatch(restore, /Sauvegarde restaurée et enregistrée sur cet appareil\. La synchronisation cloud est relancée\./);
  });
});

describe('COMPTIVA account-scoped sync state', function () {
  it('keeps sync baselines and conflict records scoped to the captured account UID', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediQueueCloudSave()');
    const end = html.indexOf('async function krediTestAuthNetwork()', start);
    assert.ok(start >= 0 && end > start, 'The production cloud-save queue must be present');
    const queue = html.slice(start, end);
    assert.match(queue, /const uid=krediUser\.uid/);
    assert.match(queue, /collection\('users'\)\.doc\(uid\)/);
    assert.match(queue, /'comptiva_sync_base_'\+uid/);
    assert.match(queue, /'comptiva_sync_conflicts_'\+uid/);
    assert.doesNotMatch(queue, /'comptiva_sync_base_'\+krediUser\.uid/);
    assert.doesNotMatch(queue, /'comptiva_sync_conflicts_'\+krediUser\.uid/);
  });
});

describe('COMPTIVA sync persistence safeguards', function () {
  it('persists the committed local database before advancing the sync baseline', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediQueueCloudSave()');
    const end = html.indexOf('async function krediTestAuthNetwork()', start);
    assert.ok(start >= 0 && end > start, 'The production cloud-save queue must be present');
    const queue = html.slice(start, end);
    const branchStart = queue.indexOf('if(JSON.stringify(db)===payload)');
    const branchEnd = queue.indexOf('}else{', branchStart);
    assert.ok(branchStart >= 0 && branchEnd > branchStart, 'The unchanged-local-payload branch must be present');
    const branch = queue.slice(branchStart, branchEnd);
    const localCommitWrite = branch.indexOf("localStorage.setItem(STORE,JSON.stringify(committedDB))");
    const baselineWrite = branch.indexOf("localStorage.setItem('comptiva_sync_base_'+uid,committedText)");
    assert.ok(localCommitWrite >= 0 && baselineWrite > localCommitWrite,
      'The sync baseline must not advance before the confirmed database is persisted locally');
  });
});

describe('COMPTIVA snapshot persistence safeguards', function () {
  it('does not advance the clean snapshot baseline before the local database write succeeds', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('krediSnapshotHandler=');
    const end = html.indexOf('krediUnsubscribe=ref.onSnapshot', start);
    assert.ok(start >= 0 && end > start, 'The production Firestore snapshot handler must be present');
    const handler = html.slice(start, end);
    const localWrite = handler.indexOf('localStorage.setItem(STORE,JSON.stringify(merged))');
    const baselineWrite = handler.indexOf("localStorage.setItem('comptiva_sync_base_'+activeUid,JSON.stringify(remoteData))");
    assert.ok(localWrite >= 0 && baselineWrite > localWrite,
      'The snapshot baseline must advance only after the merged local database has been persisted');
    assert.match(handler, /let merged,snapshotBaselineWriteFailed=false/);
    assert.match(handler, /catch\(baseWriteError\)\{snapshotBaselineWriteFailed=true/);
    const failedBaselineGuard = handler.indexOf('if(snapshotBaselineWriteFailed)');
    const pendingMark = handler.indexOf("localStorage.setItem('comptiva_pending_'+activeUid,'1')", failedBaselineGuard);
    const pendingClear = handler.indexOf("localStorage.removeItem('comptiva_pending_'+activeUid)", failedBaselineGuard);
    assert.ok(failedBaselineGuard > localWrite && pendingMark > failedBaselineGuard &&
      (pendingClear < 0 || pendingClear > handler.indexOf('return;', failedBaselineGuard)),
      'A failed baseline write must pause sync and preserve the pending marker rather than clearing it');
  });
});

describe('COMPTIVA local subscription write lock', function () {
  it('blocks local commercial saves for known expired/suspended subscriptions but permits restore flow', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const helperStart = html.indexOf('function krediKnownSubscriptionBlocksLocalWrites()');
    const saveStart = html.indexOf('function saveDB()', helperStart);
    const saveEnd = html.indexOf('function id(', saveStart);
    assert.ok(helperStart >= 0 && saveStart > helperStart && saveEnd > saveStart);
    const helper = html.slice(helperStart, saveStart);
    const save = html.slice(saveStart, saveEnd);
    assert.match(helper, /cloudStatus==='expired'/);
    assert.match(helper, /cloudStatus==='suspended'/);
    assert.match(helper, /cloudStatus==='active'/);
    assert.match(helper, /cloudStatus==='trial'/);
    assert.match(save, /!krediRestoreInProgress&&!krediIsCreator\(\)&&krediKnownSubscriptionBlocksLocalWrites\(\)/);
    assert.ok(save.indexOf('return false') < save.indexOf('localStorage.setItem(STORE'));
    assert.match(save, /données déjà présentes sur cet appareil sont conservées/);
  });
});

describe('COMPTIVA subscription cloud-write guard', function () {
  it('blocks cloud sync for known expired or suspended subscriptions while preserving the pending marker', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediQueueCloudSave()');
    const end = html.indexOf('async function krediTestAuthNetwork()', start);
    assert.ok(start >= 0 && end > start, 'The production cloud-save queue must be present');
    const queue = html.slice(start, end);
    const guard = queue.indexOf('const knownSubscriptionBlocked=');
    const returnAfterGuard = queue.indexOf('if(knownSubscriptionBlocked){', guard);
    const pending = queue.indexOf("localStorage.setItem('comptiva_pending_'+uid,'1')", returnAfterGuard);
    const stop = queue.indexOf('return;', returnAfterGuard);
    const firestoreWrite = queue.indexOf('transaction.set(ref,');
    assert.ok(guard >= 0 && returnAfterGuard > guard && pending > returnAfterGuard &&
      stop > pending && firestoreWrite > stop,
      'Known expired/suspended subscriptions must keep pending local changes and stop before Firestore writes');
    const decision = queue.slice(guard, returnAfterGuard);
    assert.match(decision, /subscription\.cloudStatus==='expired'/);
    assert.match(decision, /subscription\.cloudStatus==='suspended'/);
    assert.match(decision, /subscription\.cloudStatus==='active'/);
    assert.match(decision, /subscription\.cloudStatus==='trial'/);
  });
});

describe('COMPTIVA manual Creator subscription activation safeguards', function () {
  it('requires Creator authorization, verified payment details, a 30-day server expiry, and an audit record', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'functions', 'index.js'), 'utf8');
    const start = source.indexOf('exports.activateMerchantSubscriptionManually =');
    const end = source.indexOf("// Création de l'essai marchand", start);
    assert.ok(start >= 0 && end > start, 'The independent manual activation callable must exist');
    const handler = source.slice(start, end);
    assert.match(handler, /isCreatorAuth\(request\.auth\)/);
    assert.match(handler, /\['Orange Money', 'MTN MoMo'\]/);
    assert.match(handler, /reference\.length > 80/);
    assert.match(handler, /!note \|\| note\.length > 500/);
    assert.match(handler, /lastPaymentAmount: 75000/);
    assert.match(handler, /lastPaymentCurrency: 'GNF'/);
    assert.match(handler, /30 \* 24 \* 60 \* 60 \* 1000/);
    assert.match(handler, /creatorAuditLog/);
    assert.match(handler, /merchant_subscription_manually_activated/);
    assert.match(handler, /already-exists/);
    assert.match(handler, /creatorManualPaymentRefs/);
    assert.match(handler, /paymentReferenceSnap\.exists/);
    assert.match(handler, /runTransaction/);
  });

  it('loads audit history through the Creator-protected Worker route, not a client callable', () => {
    const worker = fs.readFileSync(path.join(__dirname, '..', 'cloudflare-creator-audit-read.mjs'), 'utf8');
    assert.ok(worker.includes('createComptivaCreatorAuditReadHandler'));
    assert.ok(worker.includes('isCreator(principal)'));
    assert.ok(worker.includes('p.claims.sub === p.uid'));
    assert.ok(worker.includes('creatorAuditLog'));
    assert.ok(worker.includes('createdAt'));
    assert.ok(worker.includes('direction:"DESCENDING"'));
    const workerEntry = fs.readFileSync(path.join(__dirname, '..', 'cloudflare-business-worker-production.mjs'), 'utf8');
    assert.ok(workerEntry.includes('/api/admin/audit-log'));
    assert.ok(workerEntry.includes('creator-audit-log'));
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.ok(html.includes('/api/admin/audit-log'));
    assert.ok(!html.includes("httpsCallable('getCreatorAuditLog')"));
    assert.ok(html.includes('creatorAuditList'));
  });

  it('exposes a separate activation action only for merchants present in the secure directory', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /creatorActivateMerchantSubscription/);
    assert.match(html, /\/api\/admin\/subscriptions\/activate-manual/);
    assert.match(html, /isPaidSubscriptionCurrent\(item\)\?'':'<button class="primary" type="button" onclick="creatorActivateMerchantSubscription/);
    assert.match(html, /note d’audit obligatoire/i);
  });
});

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

  it('allows active and paid subscriptions only until their server expiry, and blocks expired or suspended accounts', async () => {
    const activeDb = testEnv.authenticatedContext('merchant-active').firestore();
    await seedSubscription('merchant-active', 'active', 10 * 86400000);
    await assertSucceeds(setDoc(doc(activeDb, 'users/merchant-active/comptivaData/main'), { db: { clients: [] } }));

    const paidDb = testEnv.authenticatedContext('merchant-paid').firestore();
    await seedSubscription('merchant-paid', 'paid', 10 * 86400000);
    await assertSucceeds(setDoc(doc(paidDb, 'users/merchant-paid/comptivaData/main'), { db: { clients: [] } }));

    const expiredPaidDb = testEnv.authenticatedContext('merchant-expired-paid').firestore();
    await seedSubscription('merchant-expired-paid', 'paid', -1000);
    await assertFails(setDoc(doc(expiredPaidDb, 'users/merchant-expired-paid/comptivaData/main'), { db: { clients: [] } }));

    const suspendedDb = testEnv.authenticatedContext('merchant-suspended').firestore();
    await seedSubscription('merchant-suspended', 'suspended', 10 * 86400000);
    await assertFails(setDoc(doc(suspendedDb, 'users/merchant-suspended/comptivaData/main'), { db: { clients: [] } }));
  });

  it('requires server-side creation for merchant trials and rejects all direct client creation', async () => {
    const db = testEnv.authenticatedContext('merchant-a').firestore();
    const validEnd = Timestamp.fromMillis(Date.now() + 13 * 86400000);
    await assertFails(setDoc(doc(db, 'merchantSubscriptions/merchant-a'), {
      uid: 'merchant-a', status: 'trial', trialStart: serverTimestamp(),
      trialEnd: validEnd, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(doc(db, 'merchantSubscriptions/merchant-a'), {
      trialEnd: Timestamp.fromMillis(Date.now() + 20 * 86400000)
    }));

    const overlongDb = testEnv.authenticatedContext('merchant-b').firestore();
    await assertFails(setDoc(doc(overlongDb, 'merchantSubscriptions/merchant-b'), {
      uid: 'merchant-b', status: 'trial', trialStart: serverTimestamp(),
      trialEnd: Timestamp.fromMillis(Date.now() + 15 * 86400000),
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    }));
  });
  it('denies all direct client access to centrally stored merchant payment requests', async () => {
    const merchantDb = testEnv.authenticatedContext('merchant-payment-a').firestore();
    const creatorDb = testEnv.authenticatedContext(CREATOR_UID).firestore();
    const requestPath = 'merchantPaymentRequests/payment-request-a';
    const referencePath = 'merchantPaymentRequestRefs/merchant-payment-a/references/hash-a';
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), requestPath), {
        merchantUid: 'merchant-payment-a', reference: 'OM-TEST', amount: 75000,
        status: 'pending_manual_verification', paymentConfirmed: false
      });
      await setDoc(doc(context.firestore(), referencePath), { requestId: 'payment-request-a' });
    });
    for (const client of [merchantDb, creatorDb]) {
      await assertFails(getDoc(doc(client, requestPath)));
      await assertFails(getDocs(collection(client, 'merchantPaymentRequests')));
      await assertFails(setDoc(doc(client, 'merchantPaymentRequests/client-created'), {
        merchantUid: 'merchant-payment-a', reference: 'FAKE', amount: 75000
      }));
      await assertFails(updateDoc(doc(client, requestPath), { paymentConfirmed: true }));
      await assertFails(getDoc(doc(client, referencePath)));
      await assertFails(setDoc(doc(client, 'merchantPaymentRequestRefs/merchant-payment-a/references/client-hash'), {
        requestId: 'client-created'
      }));
    }
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), requestPath)));
  });

  it('allows only the authenticated Creator to list the merchant directory and read subscriptions', async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'merchantDirectory/creator-rules-target'), {
        uid: 'creator-rules-target', email: 'merchant@example.test', displayName: 'Marchand',
        updatedAt: Timestamp.fromMillis(Date.now())
      });
      await setDoc(doc(context.firestore(), 'merchantDirectory/creator-rules-second'), {
        uid: 'creator-rules-second', email: 'second@example.test', displayName: 'Autre marchand',
        updatedAt: Timestamp.fromMillis(Date.now())
      });
      await setDoc(doc(context.firestore(), 'merchantSubscriptions/creator-rules-target'), {
        uid: 'creator-rules-target', status: 'trial',
        trialEnd: Timestamp.fromMillis(Date.now() + 10 * 86400000)
      });
    });
    const verified = testEnv.authenticatedContext('creator-email-uid', {
      email: 'mamadoumalald214@gmail.com', email_verified: true
    }).firestore();
    const creatorUid = testEnv.authenticatedContext(CREATOR_UID).firestore();
    const unverified = testEnv.authenticatedContext('creator-unverified-uid', {
      email: 'mamadoumalald214@gmail.com', email_verified: false
    }).firestore();
    const otherEmail = testEnv.authenticatedContext('creator-impostor-uid', {
      email: 'other@example.com', email_verified: true
    }).firestore();
    const target = 'merchantDirectory/creator-rules-target';
    await assertSucceeds(getDoc(doc(verified, target)));
    await assertSucceeds(getDocs(collection(verified, 'merchantDirectory')));
    await assertSucceeds(getDoc(doc(verified, 'merchantSubscriptions/creator-rules-target')));
    await assertSucceeds(getDocs(collection(verified, 'merchantSubscriptions')));
    await assertSucceeds(getDocs(collection(creatorUid, 'merchantDirectory')));
    await assertSucceeds(getDoc(doc(creatorUid, 'merchantSubscriptions/creator-rules-target')));
    await assertSucceeds(getDocs(collection(creatorUid, 'merchantSubscriptions')));

    // Les droits de lecture du Créateur ne doivent jamais autoriser une écriture
    // directe qui contournerait l'activation serveur et le journal d'audit.
    const newSubscription = 'merchantSubscriptions/creator-rules-new';
    await assertFails(setDoc(doc(verified, newSubscription), {
      uid: 'creator-rules-new', status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() + 30 * 86400000)
    }));
    await assertFails(updateDoc(doc(verified, 'merchantSubscriptions/creator-rules-target'), {
      status: 'paid'
    }));
    await assertFails(updateDoc(doc(creatorUid, 'merchantSubscriptions/creator-rules-target'), {
      status: 'paid'
    }));
    await assertFails(deleteDoc(doc(verified, 'merchantSubscriptions/creator-rules-target')));
    await assertFails(deleteDoc(doc(creatorUid, 'merchantSubscriptions/creator-rules-target')));

    await assertFails(getDoc(doc(unverified, target)));
    await assertFails(getDocs(collection(unverified, 'merchantDirectory')));
    await assertFails(getDoc(doc(unverified, 'merchantSubscriptions/creator-rules-target')));
    await assertFails(getDocs(collection(unverified, 'merchantSubscriptions')));
    await assertFails(getDoc(doc(otherEmail, target)));
    await assertFails(getDocs(collection(otherEmail, 'merchantDirectory')));
    await assertFails(getDoc(doc(otherEmail, 'merchantSubscriptions/creator-rules-target')));
  });

  it('reads merchant subscriptions independently of the merchant directory', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const loaderStart = html.indexOf('async function loadCreatorDirectory()');
    const loaderEnd = html.indexOf('async function creatorSetMultiStoreEntitlement', loaderStart);
    assert.ok(loaderStart >= 0 && loaderEnd > loaderStart, 'The Creator collections loader must be present');
    const loader = html.slice(loaderStart, loaderEnd);
    const directoryRead = loader.indexOf("collection('merchantDirectory').get()");
    const subscriptionRead = loader.indexOf("collection('merchantSubscriptions').get()");
    const parallelReads = loader.indexOf('Promise.all([');
    assert.ok(parallelReads >= 0 && directoryRead > parallelReads && subscriptionRead > parallelReads,
      'Both Creator collections must be queried independently in the same parallel read block');
    assert.ok(loader.includes('Lecture réussie de merchantSubscriptions'));
    assert.ok(loader.includes('Lecture impossible de merchantSubscriptions'));
    assert.ok(html.includes('id="creatorSubscriptionReadStatus"'),
      'The Creator screen must show the independent subscription-read result');
  });

  it('refreshes and verifies Creator token claims before protected directory reads', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const helperStart = html.indexOf('async function krediVerifyCreatorToken()');
    const helperEnd = html.indexOf('async function loadCreatorDirectory()', helperStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart, 'Creator token verification must be defined before directory loading');
    const helper = html.slice(helperStart, helperEnd);
    assert.ok(helper.includes('getIdTokenResult(true)'));
    assert.ok(helper.includes('claims.email_verified===true'));
    assert.ok(helper.includes('user.uid===KREDI_CREATOR_UID'));
    const loaderStart = html.indexOf('async function loadCreatorDirectory()');
    const loaderEnd = html.indexOf('async function creatorSetMultiStoreEntitlement', loaderStart);
    const loader = html.slice(loaderStart, loaderEnd);
    assert.ok(loader.indexOf('await krediVerifyCreatorToken()') >= 0 &&
      loader.indexOf('await krediVerifyCreatorToken()') < loader.indexOf("collection('merchantDirectory').get()"),
      'The fresh Creator token must be verified before reading the merchant directory');
  });

  it('blocks direct client access to support tickets and their messages', async () => {
    const merchant = testEnv.authenticatedContext('support-merchant').firestore();
    const creator = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'supportTickets/private-ticket'), {
        merchantUid: 'support-merchant', subject: 'Aide', status: 'open'
      });
      await setDoc(doc(context.firestore(), 'supportTickets/private-ticket/messages/message-1'), {
        authorUid: 'support-merchant', authorRole: 'merchant', body: 'Message privé'
      });
    });
    for (const client of [merchant, creator]) {
      await assertFails(getDoc(doc(client, 'supportTickets/private-ticket')));
      await assertFails(getDocs(collection(client, 'supportTickets')));
      await assertFails(getDoc(doc(client, 'supportTickets/private-ticket/messages/message-1')));
      await assertFails(setDoc(doc(client, 'supportTickets/private-ticket/messages/fake'), {
        authorUid: 'client', authorRole: 'creator', body: 'Faux message Créateur'
      }));
    }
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

  it('keeps a seller account outside the owner legacy database and subscription namespace', async () => {
    const ownerUid = 'merchant-owner';
    const sellerUid = 'seller-account-a';
    await seedSubscription(ownerUid, 'trial', 10 * 86400000);
    await seedSubscription(sellerUid, 'trial', 10 * 86400000);
    await testEnv.withSecurityRulesDisabled(async context => {
      const adminDb = context.firestore();
      await setDoc(doc(adminDb, 'users/' + ownerUid + '/comptivaData/main'), {
        db: { clients: [{ id: 'owner-private-client' }], products: [{ id: 'owner-private-product', purchasePrice: 42 }] }
      });
      await setDoc(doc(adminDb, 'merchantSubscriptions/' + ownerUid), {
        uid: ownerUid, status: 'trial',
        trialEnd: Timestamp.fromMillis(Date.now() + 10 * 86400000)
      });
    });

    const sellerDb = testEnv.authenticatedContext(sellerUid).firestore();
    await assertFails(getDoc(doc(sellerDb, 'users/' + ownerUid + '/comptivaData/main')));
    await assertFails(setDoc(doc(sellerDb, 'users/' + ownerUid + '/comptivaData/main'), {
      db: { clients: [{ id: 'injected-client' }] }
    }));
    await assertFails(getDoc(doc(sellerDb, 'merchantSubscriptions/' + ownerUid)));
  });

  it('does not let the Creator bypass the UID boundary under users/{userId}', async () => {
    const creatorDb = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-a/comptivaData/main'), { db: { clients: [] } });
    });
    await assertFails(getDoc(doc(creatorDb, 'users/merchant-a/comptivaData/main')));
  });

  it('preserves independent edits from two concurrent devices using the production three-way merge', async () => {
    await seedSubscription('merchant-sync', 'trial', 10 * 86400000);
    const base = {
      clients: [], debts: [], payments: [], sales: [],
      purchases: [], expenses: [], products: []
    };
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-sync/comptivaData/main'), {
        db: base
      });
    });

    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    assert.ok(start >= 0 && end > start, 'The production three-way merge must be present in index.html');
    const source = html.slice(start, end).trim();
    const mergeInVm = vm.runInNewContext('(function(){' + source + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({
        clients: [], debts: [], payments: [], sales: [],
        purchases: [], expenses: [], products: []
      })
    });
    // Convert the VM result back into this test runner's realm before passing it to Firestore.
    const merge = (...args) => JSON.parse(JSON.stringify(mergeInVm(...args)));

    const dbA = testEnv.authenticatedContext('merchant-sync', { device: 'A' }).firestore();
    const dbB = testEnv.authenticatedContext('merchant-sync', { device: 'B' }).firestore();
    const refA = doc(dbA, 'users/merchant-sync/comptivaData/main');
    const refB = doc(dbB, 'users/merchant-sync/comptivaData/main');
    const localA = { ...base, clients: [{ id: 'client-from-A', name: 'Client A' }] };
    const localB = { ...base, clients: [{ id: 'client-from-B', name: 'Client B' }] };

    async function saveFromDevice(firestore, ref, localCopy) {
      return runTransaction(firestore, async transaction => {
        const snapshot = await transaction.get(ref);
        const remote = snapshot.data().db;
        const result = merge(base, localCopy, remote);
        assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), []);
        transaction.set(ref, { db: result.data, updatedAt: serverTimestamp() });
        return result.data;
      });
    }

    await Promise.all([
      saveFromDevice(dbA, refA, localA),
      saveFromDevice(dbB, refB, localB)
    ]);

    const finalSnapshotA = await getDoc(doc(dbA, 'users/merchant-sync/comptivaData/main'));
    const finalSnapshotB = await getDoc(doc(dbB, 'users/merchant-sync/comptivaData/main'));
    const idsA = finalSnapshotA.data().db.clients.map(item => item.id).sort();
    const idsB = finalSnapshotB.data().db.clients.map(item => item.id).sort();
    assert.deepEqual(idsA, ['client-from-A', 'client-from-B']);
    assert.deepEqual(idsB, ['client-from-A', 'client-from-B'],
      'The second authenticated device must read the same committed merged state');
  });

  it('aborts a concurrent same-record edit instead of silently overwriting either device', async () => {
    await seedSubscription('merchant-conflict', 'trial', 10 * 86400000);
    const base = {
      clients: [{ id: 'shared-client', name: 'Original' }],
      debts: [], payments: [], sales: [], purchases: [], expenses: [], products: []
    };
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/merchant-conflict/comptivaData/main'), { db: base });
    });

    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    const source = html.slice(start, end).trim();
    const mergeInVm = vm.runInNewContext('(function(){' + source + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({
        clients: [], debts: [], payments: [], sales: [],
        purchases: [], expenses: [], products: []
      })
    });
    const merge = (...args) => JSON.parse(JSON.stringify(mergeInVm(...args)));

    const dbA = testEnv.authenticatedContext('merchant-conflict', { device: 'A' }).firestore();
    const dbB = testEnv.authenticatedContext('merchant-conflict', { device: 'B' }).firestore();
    const refA = doc(dbA, 'users/merchant-conflict/comptivaData/main');
    const refB = doc(dbB, 'users/merchant-conflict/comptivaData/main');
    const localA = { ...base, clients: [{ id: 'shared-client', name: 'Edit A' }] };
    const localB = { ...base, clients: [{ id: 'shared-client', name: 'Edit B' }] };

    async function saveWithConflictCheck(firestore, ref, localCopy) {
      return runTransaction(firestore, async transaction => {
        const snapshot = await transaction.get(ref);
        const result = merge(base, localCopy, snapshot.data().db);
        if (result.conflicts.length) {
          const error = new Error('sync-conflict');
          error.code = 'sync-conflict';
          throw error;
        }
        transaction.set(ref, {
          db: result.data,
          updatedAt: serverTimestamp()
        });
      });
    }

    const outcomes = await Promise.allSettled([
      saveWithConflictCheck(dbA, refA, localA),
      saveWithConflictCheck(dbB, refB, localB)
    ]);
    const successes = outcomes.filter(x => x.status === 'fulfilled');
    const failures = outcomes.filter(x => x.status === 'rejected');
    assert.equal(successes.length, 1, 'Exactly one conflicting edit should commit');
    assert.equal(failures.length, 1, 'The competing edit must be surfaced as a conflict');

    const finalSnapshot = await getDoc(doc(dbA, 'users/merchant-conflict/comptivaData/main'));
    const finalName = finalSnapshot.data().db.clients[0].name;
    assert.ok(['Edit A', 'Edit B'].includes(finalName));
    assert.notEqual(finalName, 'Original');
  });

  it('flags deletion-versus-edit conflicts in either direction', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    assert.ok(start >= 0 && end > start, 'The production three-way merge must be present in index.html');
    const source = html.slice(start, end).trim();
    const merge = vm.runInNewContext('(function(){' + source + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({
        clients: [], debts: [], payments: [], sales: [],
        purchases: [], expenses: [], products: []
      })
    });
    const base = { clients: [{ id: 'c1', name: 'Original' }] };
    const localDelete = { clients: [] };
    const remoteEdit = { clients: [{ id: 'c1', name: 'Remote edit' }] };
    const localEdit = { clients: [{ id: 'c1', name: 'Local edit' }] };
    const remoteDelete = { clients: [] };

    const localDeleted = merge(base, localDelete, remoteEdit);
    assert.deepEqual(JSON.parse(JSON.stringify(localDeleted.conflicts)), [{ table: 'clients', id: 'c1' }]);

    const remoteDeleted = merge(base, localEdit, remoteDelete);
    assert.deepEqual(JSON.parse(JSON.stringify(remoteDeleted.conflicts)), [{ table: 'clients', id: 'c1' }]);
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


  it('three-way sync keeps local-only edits when the server still matches the base', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    assert.ok(start >= 0 && end > start, 'The production three-way merge must be present in index.html');
    const source = html.slice(start, end).trim();
    const merge = vm.runInNewContext('(function(){' + source + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });
    const base = { clients: [{ id: 'c1', name: 'Base' }] };
    const local = { clients: [{ id: 'c1', name: 'Local edit' }] };
    const remote = { clients: [{ id: 'c1', name: 'Base' }] };
    const result = merge(base, local, remote);
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), []);
    assert.equal(result.data.clients[0].name, 'Local edit');
  });

  it('three-way sync takes server-only edits when the local copy matches the base', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    const merge = vm.runInNewContext('(function(){' + html.slice(start, end).trim() + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });
    const base = { clients: [{ id: 'c1', name: 'Base' }] };
    const result = merge(base, base, { clients: [{ id: 'c1', name: 'Server edit' }] });
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), []);
    assert.equal(result.data.clients[0].name, 'Server edit');
  });

  it('three-way sync flags divergent edits to the same record', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    const merge = vm.runInNewContext('(function(){' + html.slice(start, end).trim() + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });
    const base = { clients: [{ id: 'c1', name: 'Base' }] };
    const result = merge(base, { clients: [{ id: 'c1', name: 'Local edit' }] }, { clients: [{ id: 'c1', name: 'Server edit' }] });
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), [{ table: 'clients', id: 'c1' }]);
  });

  it('three-way sync propagates a local deletion when the server is unchanged', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    const merge = vm.runInNewContext('(function(){' + html.slice(start, end).trim() + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });
    const base = { clients: [{ id: 'c1', name: 'Base' }] };
    const result = merge(base, { clients: [] }, base);
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), []);
    assert.equal(result.data.clients.length, 0);
  });

  it('three-way sync preserves a server deletion when the local copy is unchanged', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    const merge = vm.runInNewContext('(function(){' + html.slice(start, end).trim() + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });
    const base = { clients: [{ id: 'c1', name: 'Base' }] };
    const result = merge(base, base, { clients: [] });
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), []);
    assert.equal(result.data.clients.length, 0);
  });

  it('three-way sync unions independent additions and detects simultaneous additions with the same ID', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    const merge = vm.runInNewContext('(function(){' + html.slice(start, end).trim() + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({ clients: [], debts: [], payments: [], sales: [], purchases: [], expenses: [], products: [] })
    });
    const base = { clients: [] };
    const independent = merge(base, { clients: [{ id: 'local', name: 'L' }] }, { clients: [{ id: 'remote', name: 'R' }] });
    assert.deepEqual(JSON.parse(JSON.stringify(independent.conflicts)), []);
    assert.deepEqual(JSON.parse(JSON.stringify(independent.data.clients.map(row => row.id).sort())), ['local', 'remote']);
    const collision = merge(base, { clients: [{ id: 'same', name: 'L' }] }, { clients: [{ id: 'same', name: 'R' }] });
    assert.deepEqual(JSON.parse(JSON.stringify(collision.conflicts)), [{ table: 'clients', id: 'same' }]);
  });


  it('guards commercial form submissions and prevents invalid stock or repayment mutations', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function saveForm(e)');
    const end = html.indexOf('function openPaymentFor(', start);
    assert.ok(start >= 0 && end > start, 'The production commercial form handler must be present');
    const saveForm = html.slice(start, end);
    assert.match(saveForm, /form\.dataset\.comptivaSaving==='1'\)return/);
    assert.match(saveForm, /submitButton\.disabled=true/);
    assert.match(saveForm, /nextUnits<0/);
    assert.match(saveForm, /surplus=amount-appliedAmount/);
    assert.match(saveForm, /v\.date<latestPaymentDate/);
    assert.match(saveForm, /if\(!saveDB\(\)\)\{db=previousDB/);
    assert.match(saveForm, /db\.sales\.push\(sale\)/);
    assert.match(saveForm, /const paymentId=id\('P'\);db\.payments\.push\(\{id:paymentId/);
  });


  it('preserves read access after expiry but blocks new writes', async () => {
    const uid = 'merchant-expired-read';
    await seedSubscription(uid, 'trial', -1000);
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users/' + uid + '/comptivaData/main'), {
        db: { clients: [{ id: 'existing-client' }] }
      });
      await setDoc(doc(context.firestore(), 'users/' + uid + '/privateNotes/n1'), {
        note: 'existing private record'
      });
    });
    const db = testEnv.authenticatedContext(uid).firestore();
    await assertSucceeds(getDoc(doc(db, 'users/' + uid + '/comptivaData/main')));
    await assertSucceeds(getDoc(doc(db, 'users/' + uid + '/privateNotes/n1')));
    await assertFails(setDoc(doc(db, 'users/' + uid + '/privateNotes/n2'), {
      note: 'new write after expiry'
    }));
  });

  it('lets the Creator write only inside the Creator UID namespace', async () => {
    const creatorDb = testEnv.authenticatedContext(CREATOR_UID).firestore();
    await assertSucceeds(setDoc(doc(creatorDb, 'users/' + CREATOR_UID + '/comptivaData/main'), {
      db: { clients: [] }
    }));
    await assertFails(setDoc(doc(creatorDb, 'users/merchant-a/comptivaData/main'), {
      db: { clients: [] }
    }));
    await assertFails(getDoc(doc(creatorDb, 'users/merchant-a/comptivaData/main')));
  });

  it('denies access to unrelated paths by default', async () => {
    const db = testEnv.authenticatedContext('merchant-a').firestore();
    await assertFails(getDoc(doc(db, 'organizations/org-a')));
    await assertFails(setDoc(doc(db, 'organizations/org-a'), { ownerUid: 'merchant-a' }));
  });

  it('loads a paid subscription only from a matching Firebase record with a valid server expiry', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediApplyCloudTrial(data)');
    const end = html.indexOf('async function krediLoadMerchantSubscription()', start);
    assert.ok(start >= 0 && end > start, 'The production Firebase subscription reader must be present');
    const source = html.slice(start, end);
    const context = {
      subscription: { trialStart: 'old-start', trialEnd: 'old-end', cloudStatus: 'trial' },
      krediUser: { uid: 'merchant-paid' },
      saveSubscription: () => true,
      krediStatus: () => {},
      console
    };
    vm.runInNewContext(source + '; this.applySubscription = krediApplyCloudTrial;', context);
    const accepted = context.applySubscription({
      uid: 'merchant-paid',
      status: 'paid',
      paidUntil: '2099-12-31T23:59:59.000Z'
    });
    assert.equal(accepted, true);
    assert.equal(context.subscription.cloudStatus, 'active');
    assert.equal(context.subscription.cloudPaidUntil, '2099-12-31T23:59:59.000Z');
    assert.equal(context.subscription.trialStart, null);
  });

  it('does not accept a paid status without a valid expiry or from another UID', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediApplyCloudTrial(data)');
    const end = html.indexOf('async function krediLoadMerchantSubscription()', start);
    const context = {
      subscription: { trialStart: 'keep-start', trialEnd: 'keep-end', cloudStatus: 'trial' },
      krediUser: { uid: 'merchant-a' },
      saveSubscription: () => true,
      krediStatus: () => {},
      console
    };
    vm.runInNewContext(html.slice(start, end) + '; this.applySubscription = krediApplyCloudTrial;', context);
    assert.equal(context.applySubscription({ uid: 'merchant-a', status: 'active' }), null);
    assert.equal(context.subscription.cloudStatus, 'trial');
    assert.equal(context.applySubscription({ uid: 'merchant-b', status: 'paid', paidUntil: '2099-12-31T23:59:59.000Z' }), null);
    assert.equal(context.subscription.cloudStatus, 'trial');
  });


  it('keeps direct primary-store writes limited to saveDB and sync/session persistence paths', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const directWrites = [...html.matchAll(/localStorage\.setItem\(STORE,/g)];
    assert.equal(directWrites.length, 4, 'Only saveDB, incoming cloud snapshot, confirmed cloud commit, and sign-out may write the primary store directly');
    const saveStart = html.indexOf('function saveDB()');
    const saveEnd = html.indexOf('function id(', saveStart);
    assert.ok(saveStart >= 0 && saveEnd > saveStart);
    assert.match(html.slice(saveStart, saveEnd), /krediKnownSubscriptionBlocksLocalWrites\(\)/);
    const queueStart = html.indexOf('function krediQueueCloudSave()');
    const queueEnd = html.indexOf('function ', queueStart + 10);
    assert.ok(queueStart >= 0 && queueEnd > queueStart);
    const queue = html.slice(queueStart, queueEnd);
    assert.match(queue, /knownSubscriptionBlocked/);
    assert.match(queue, /subscription\.cloudStatus==='expired'/);
    assert.match(queue, /subscription\.cloudStatus==='suspended'/);
  });


  it('cancels an unpaid credit sale once and restores linked stock exactly once', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function comptivaCancelUnpaidCreditSale(');
    const end = html.indexOf('function cancelUnpaidCreditSale(', start);
    assert.ok(start >= 0 && end > start, 'The production cancellation helper must exist');
    const source = html.slice(start, end);
    const context = { comptivaIsValidIsoTimestamp: value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, comptivaValidStockQuantity: value => Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8 };
    vm.runInNewContext(source + '; this.cancel = comptivaCancelUnpaidCreditSale;', context);
    const db = {
      sales: [{ id: 's1', saleType: 'credit', paidAmount: 0, creditAmount: 2000, total: 2000, quantity: 2, stockProductId: 'p1' }],
      products: [{ id: 'p1', quantity: 3 }],
      debts: [{ id: 'd1', saleId: 's1', amount: 2000 }],
      payments: []
    };
    const first = context.cancel(db, 's1', '2026-12-01T10:00:00.000Z');
    assert.equal(first.ok, true);
    assert.equal(db.products[0].quantity, 5);
    assert.ok(db.sales[0].cancelledAt);
    assert.ok(db.debts[0].cancelledAt);
    const second = context.cancel(db, 's1', '2026-12-01T10:01:00.000Z');
    assert.equal(second.ok, false);
    assert.equal(second.reason, 'already-cancelled');
    assert.equal(db.products[0].quantity, 5);
  });

  it('blocks cancellation when repayments exist or the sale is already paid', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function comptivaCancelUnpaidCreditSale(');
    const end = html.indexOf('function cancelUnpaidCreditSale(', start);
    const context = { comptivaIsValidIsoTimestamp: value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, comptivaValidStockQuantity: value => Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8 };
    vm.runInNewContext(html.slice(start, end) + '; this.cancel = comptivaCancelUnpaidCreditSale;', context);
    const base = { sales: [{ id: 's1', saleType: 'credit', paidAmount: 0, creditAmount: 2000, total: 2000, quantity: 1, stockProductId: 'p1' }], products: [{ id: 'p1', quantity: 2 }], debts: [{ id: 'd1', saleId: 's1', amount: 2000 }], payments: [{ id: 'pay1', debtId: 'd1', amount: 100 }] };
    assert.equal(context.cancel(base, 's1', '2026-12-01T10:00:00.000Z').reason, 'repayments-exist');
    assert.equal(base.products[0].quantity, 2);
    const paid = JSON.parse(JSON.stringify(base));
    paid.payments = [];
    paid.sales[0].paidAmount = 100;
    assert.equal(context.cancel(paid, 's1', '2026-12-01T10:00:00.000Z').reason, 'refund-required');
    assert.equal(paid.products[0].quantity, 2);
  });

  it('keeps cancelled debts in history but removes their new-payment action', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function renderDebts(){');
    const end = html.indexOf('function printDebtStatement(', start);
    assert.ok(start >= 0 && end > start);
    const render = html.slice(start, end);
    assert.match(render, /d\.cancelledAt\?/);
    assert.match(render, /Historique conservé/);
    assert.doesNotMatch(render, /d\.cancelledAt\?[^:]*openPaymentFor/);
    const ledgerStart = html.indexOf('function debtLedger(d)');
    const ledgerEnd = html.indexOf('function paymentLedgerSummary(', ledgerStart);
    const ledger = html.slice(ledgerStart, ledgerEnd);
    assert.match(ledger, /if\(d\.cancelledAt\)/);
    assert.match(ledger, /if\(history\.length\)return\{valid:false/);
  });
});


describe('COMPTIVA cancelled and paid sale actions', function () {
  it('keeps cancelled sales in history without receipt/share actions and offers cancellation only for unpaid credit', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function renderSales(){');
    const end = html.indexOf('function renderStock(){', start);
    assert.ok(start >= 0 && end > start, 'The production sales renderer must exist');
    const render = html.slice(start, end);
    assert.match(render, /s\.cancelledAt\?/);
    assert.match(render, /Historique conservé/);
    assert.match(render, /s\.saleType==='credit'&&Number\(s\.paidAmount\)===0/);
    assert.doesNotMatch(render, /s\.cancelledAt\?[^:]*printReceipt/);
    assert.match(render, /printReceipt\(/);
    assert.match(render, /shareSaleReceipt\(/);
  });
});


describe('COMPTIVA cancelled debt repayment safeguards', function () {
  it('excludes cancelled and zero-balance debts from the repayment form', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf("if(kind==='payment'){");
    const end = html.indexOf("document.getElementById('formTitle')", start);
    assert.ok(start >= 0 && end > start, 'The repayment form builder must exist');
    const form = html.slice(start, end);
    assert.match(form, /balance\(d\)>0/);
    assert.match(form, /debts\.map\(d=>/);
  });

  it('validates the debt ledger and remaining balance again before accepting a repayment', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf("if(currentForm==='payment'){");
    const end = html.indexOf("\nif(!saveDB())", start);
    assert.ok(start >= 0 && end > start, 'The repayment submit handler must exist');
    const handler = html.slice(start, end);
    assert.match(handler, /debtLedger\(d\)/);
    assert.match(handler, /if\(!ledger\.valid\)/);
    assert.match(handler, /surplus=amount-appliedAmount/);
    assert.match(handler, /db\.payments\.push\(/);
    const ledgerStart = html.indexOf('function debtLedger(d)');
    const ledgerEnd = html.indexOf('function paymentLedgerSummary(', ledgerStart);
    const ledger = html.slice(ledgerStart, ledgerEnd);
    assert.match(ledger, /if\(d\.cancelledAt\)\{if\(history\.length\)return\{valid:false/);
    assert.match(ledger, /return\{valid:true,paid:0,remaining:0\}/);
  });
});

describe('COMPTIVA purchase and stock receipt safeguards', function () {
  it('validates purchase input and uniquely identifies the stock product before receiving quantity', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf("if(currentForm==='purchase'){");
    const end = html.indexOf("if(currentForm==='expense'){", start);
    assert.ok(start >= 0 && end > start, 'The production purchase submit handler must exist');
    const handler = html.slice(start, end);
    assert.match(handler, /Number\.isSafeInteger\(amount\)/);
    assert.match(handler, /comptivaValidStockQuantity\(purchaseQty\)/);
    assert.match(handler, /matchingProducts\.length>1/);
    assert.match(handler, /productIdMatches\.length!==1/);
    assert.match(handler, /purchaseRecord\.productId=matchedProduct\.id/);
    assert.match(handler, /db\.purchases\.push\(purchaseRecord\)/);
  });

  it('checks stock arithmetic before applying a purchase receipt and relies on save rollback', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf("if(currentForm==='purchase'){");
    const end = html.indexOf("if(currentForm==='expense'){", start);
    assert.ok(start >= 0 && end > start);
    const handler = html.slice(start, end);
    assert.match(handler, /Number\.isSafeInteger\(nextUnits\)/);
    assert.match(handler, /nextUnits>Number\.MAX_SAFE_INTEGER/);
    assert.match(handler, /matchedProduct\.quantity=nextUnits\/100/);
    const saveStart = html.indexOf('function saveForm(e)');
    const saveEnd = html.indexOf('function openPaymentFor(', saveStart);
    const submit = html.slice(saveStart, saveEnd);
    assert.match(submit, /if\(!saveDB\(\)\)\{db=previousDB/);
    assert.match(submit, /form\.dataset\.comptivaSaving==='1'\)return/);
  });
});

describe('COMPTIVA stock quantity mutation inventory', function () {
  it('keeps production stock quantity writes limited to sale, purchase receipt, and guarded credit-sale cancellation', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const writes = [...html.matchAll(/[A-Za-z_$][\w$]*\.quantity\s*=(?!=|!)\s*[^=]/g)];
    assert.equal(writes.length, 3, 'Unexpected direct stock quantity mutation: review it before release');
    const saleStart = html.indexOf("if(currentForm==='sale'){");
    const purchaseStart = html.indexOf("if(currentForm==='purchase'){");
    const cancelStart = html.indexOf('function comptivaCancelUnpaidCreditSale(');
    const cancelEnd = html.indexOf('function cancelUnpaidCreditSale(', cancelStart);
    assert.ok(saleStart >= 0 && purchaseStart > saleStart && cancelStart > purchaseStart && cancelEnd > cancelStart);
    const sale = html.slice(saleStart, purchaseStart);
    const purchase = html.slice(purchaseStart, html.indexOf("if(currentForm==='expense'){", purchaseStart));
    const cancel = html.slice(cancelStart, cancelEnd);
    assert.match(sale, /nextUnits<0/);
    assert.match(sale, /stockProduct\.quantity=nextStock/);
    assert.match(purchase, /Number\.isSafeInteger\(nextUnits\)/);
    assert.match(purchase, /matchedProduct\.quantity=nextUnits[/]100/);
    assert.match(cancel, /matches\.length!==1/);
    assert.match(cancel, /product\.quantity=restored[/]100/);
    assert.match(cancel, /sale\.cancelledAt=timestamp/);
    const cancelUiStart = cancelEnd;
    const cancelUiEnd = html.indexOf('function ', cancelUiStart + 10);
    const cancelUi = html.slice(cancelUiStart, cancelUiEnd > cancelUiStart ? cancelUiEnd : cancelUiStart + 5000);
    assert.match(cancelUi, /if\(!saveDB\(\)\)\{db=previousDB/);
  });
});


describe('COMPTIVA production cloud-save transaction guard', function () {
  it('uses the production three-way merge and refuses to write when the same record conflicts', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediQueueCloudSave()');
    const end = html.indexOf('async function krediTestAuthNetwork()', start);
    assert.ok(start >= 0 && end > start, 'The production cloud-save queue must be present');
    const queue = html.slice(start, end);
    const transactionStart = queue.indexOf('krediStore.runTransaction(async transaction=>');
    const transactionEnd = queue.indexOf('});', transactionStart);
    const transaction = queue.slice(transactionStart, transactionEnd + 3);
    const merge = transaction.indexOf('krediThreeWayMergeDatabases(syncBase,JSON.parse(payload),serverData)');
    const conflict = transaction.indexOf('if(threeWay.conflicts.length)');
    const abort = transaction.indexOf("throw new Error('sync-conflict:");
    const validate = transaction.indexOf('krediRemoteDBIsStructurallyValid(merged)');
    const write = transaction.indexOf('transaction.set(ref,{db:merged');
    assert.ok(transactionStart >= 0 && transactionEnd > transactionStart,
      'The production Firestore transaction callback must be identifiable');
    assert.ok(merge >= 0 && conflict > merge && abort > conflict && validate > abort && write > validate,
      'The actual application transaction must merge against the server, abort on conflict, validate, and only then write');
    assert.match(transaction, /transaction\.get\(ref\)/);
    assert.match(queue, /localStorage\.setItem\('comptiva_sync_conflicts_'\+uid,JSON\.stringify\(threeWay\.conflicts\)\)/);
    assert.match(queue, /localStorage\.setItem\('comptiva_pending_'\+uid,'1'\)/);
  });
});


describe('COMPTIVA sync deletion semantics', function () {
  function productionMerge() {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediStableStringify(');
    const end = html.indexOf('function krediMergeDatabases(', start);
    assert.ok(start >= 0 && end > start, 'The production three-way merge must be present in index.html');
    return vm.runInNewContext('(function(){' + html.slice(start, end).trim() + '; return krediThreeWayMergeDatabases;})()', {
      krediEmptyDB: () => ({
        clients: [], debts: [], payments: [], sales: [],
        purchases: [], expenses: [], products: []
      })
    });
  }

  it('propagates a confirmed deletion of an identified record when the other device has not changed it', () => {
    const merge = productionMerge();
    const base = { clients: [{ id: 'client-1', name: 'To delete' }] };
    const local = { clients: [] };
    const remote = { clients: [{ id: 'client-1', name: 'To delete' }] };
    const result = merge(base, local, remote);
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), []);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data.clients)), []);
  });

  it('blocks synchronization when an anonymous record has no stable identity for safe deletion', () => {
    const merge = productionMerge();
    const base = { clients: [] };
    const local = { clients: [] };
    const remote = { clients: [{ name: 'Legacy anonymous row' }] };
    const result = merge(base, local, remote);
    assert.deepEqual(JSON.parse(JSON.stringify(result.conflicts)), [{
      table: 'clients', id: null, reason: 'missing-stable-id', count: 1
    }]);
    assert.equal(result.data.clients.length, 0);
  });
});


describe('COMPTIVA stable identifiers for synchronizable records', function () {
  it('assigns stable IDs when creating every client, debt, payment, sale, purchase, expense and product row', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function saveForm(e)');
    const end = html.indexOf('function openPaymentFor(', start);
    assert.ok(start >= 0 && end > start, 'The production saveForm handler must be present');
    const handler = html.slice(start, end);
    const cases = [
      ['client', 'db.clients.push({id:id(\'C\')'],
      ['sale', "let sale={id:id('S')"],
      ['credit debt', "db.debts.push({id:id('D')"],
      ['payment', "const paymentId=id('P');db.payments.push({id:paymentId"],
      ['purchase', "const purchaseRecord={id:id('A')"],
      ['expense', "db.expenses.push({id:id('E')"],
      ['debt', "db.debts.push({id:id('D')"],
      ['product', "db.products.push({id:id('PR')"]
    ];
    for (const [label, marker] of cases) {
      assert.ok(handler.includes(marker), 'New ' + label + ' rows must receive an ID at creation');
    }
    assert.match(handler, /if\(!saveDB\(\)\)\{db=previousDB/);
  });

  it('rejects duplicate IDs in every database table before cloud synchronization', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediRemoteDBIsStructurallyValid(');
    const end = html.indexOf('function krediSaleClientReferenceValid(', start);
    assert.ok(start >= 0 && end > start, 'The production structural validator must be present');
    const validator = html.slice(start, end);
    assert.match(validator, /const seen=new Set\(\)/);
    assert.match(validator, /seen\.has\(row\.id\)/);
    assert.match(validator, /seen\.add\(row\.id\)/);
  });
});


describe('COMPTIVA financial referential integrity parity', function () {
  this.timeout(30000);

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-comptiva-org-rules',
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
  async function seedOrganizationOwnerSubscription(uid, status, offsetMs) {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'merchantSubscriptions/' + uid), {
        uid, status,
        trialEnd: Timestamp.fromMillis(Date.now() + offsetMs),
        paidUntil: Timestamp.fromMillis(Date.now() + offsetMs)
      });
    });
  }
  it('keeps restore and cloud validation aligned for client, sale, debt, payment and product references', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const restoreStart = html.indexOf('function restoreData(event)');
    const restoreEnd = html.indexOf('function ', restoreStart + 20);
    const restore = html.slice(restoreStart, restoreEnd);
    const validatorStart = html.indexOf('function krediRemoteDBIsFinanciallyValid(data)');
    const validatorEnd = html.indexOf('function krediStableStringify(', validatorStart);
    const validator = html.slice(validatorStart, validatorEnd);
    assert.ok(restoreStart >= 0 && restoreEnd > restoreStart, 'Backup restore handler must exist');
    assert.ok(validatorStart >= 0 && validatorEnd > validatorStart, 'Cloud financial validator must exist');
    for (const marker of [
      "checkReference('debts','clientId','clients')",
      "checkReference('debts','saleId','sales')",
      "checkReference('payments','debtId','debts')",
      "checkReference('sales','clientId','clients')",
      "checkReference('sales','stockProductId','products')",
      "checkReference('purchases','productId','products')"
    ]) assert.ok(restore.includes(marker), 'Backup restore must validate ' + marker);
    assert.match(validator, /!krediSaleClientReferenceValid\(sale,clients\)/);
    assert.match(validator, /!krediSaleStockProductReferenceValid\(sale,products\)/);
    assert.match(validator, /!krediDebtSaleReferenceValid\(debt,sales\)/);
    assert.match(validator, /!krediPurchaseProductReferenceValid\(purchase,products\)/);
    assert.match(validator, /!debt\.clientId\|\|!clients\.has\(debt\.clientId\)/);
    assert.match(validator, /!payment\.debtId\|\|!debts\.has\(payment\.debtId\)/);
  });

  it('rejects mismatched credit-sale/debt links, duplicate sale links and overpaid debts', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.indexOf('function krediRemoteDBIsFinanciallyValid(data)');
    const end = html.indexOf('function krediStableStringify(', start);
    const validator = html.slice(start, end);
    assert.match(validator, /linkedIsCredit/);
    assert.match(validator, /sale\.clientId!==debt\.clientId/);
    assert.match(validator, /Number\(debt\.amount\)!==linkedCredit/);
    assert.match(validator, /linkedSales\.has\(debt\.saleId\)/);
    assert.match(validator, /totalPaid>Number\(debts\.get\(debtId\)\.amount\)/);
  });
  it('enforces organization membership, assigned-store boundaries, and owner-only financial product data', async () => {
    const ownerUid = 'org-owner-a', sellerUid = 'org-seller-a', otherSellerUid = 'org-seller-b', orgId = 'org-a';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), { ownerUid, name: 'Commerce A', status: 'active' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + sellerUid), {
        uid: sellerUid, role: 'seller', status: 'active', storeIds: ['store-a']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + otherSellerUid), {
        uid: otherSellerUid, role: 'seller', status: 'active', storeIds: ['store-b']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), { name: 'Boutique A' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-b'), { name: 'Boutique B' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a/products/product-safe'), {
        name: 'Riz', quantity: 12, salePrice: 5000
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a/productFinance/product-safe'), {
        purchasePrice: 3000, margin: 2000
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a/purchases/purchase-1'), { total: 50000 });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a/products/product-leaking'), {
        name: 'Huile', quantity: 3, salePrice: 20000, purchasePrice: 15000
      });
    });
    await seedOrganizationOwnerSubscription(ownerUid, 'active', 10 * 86400000);
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    const otherSeller = testEnv.authenticatedContext(otherSellerUid).firestore();
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    await assertSucceeds(getDoc(doc(seller, 'organizations/' + orgId)));
    await assertSucceeds(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a')));
    await assertSucceeds(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a/products/product-safe')));
    await assertFails(getDocs(collection(seller, 'organizations/' + orgId + '/stores/store-a/products')));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-b')));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a/productFinance/product-safe')));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a/purchases/purchase-1')));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a/products/product-leaking')));
    await assertFails(setDoc(doc(seller, 'organizations/' + orgId + '/members/' + sellerUid), {
      uid: sellerUid, role: 'owner', status: 'active', storeIds: ['store-a', 'store-b']
    }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/members/attacker'), {
      uid: 'attacker', role: 'owner', status: 'active', storeIds: ['store-a']
    }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/members/invalid-seller'), {
      uid: 'invalid-seller', role: 'seller', status: 'active', storeIds: ['store-a'],
      permissions: ['members:manage']
    }));
    await assertSucceeds(setDoc(doc(owner, 'organizations/' + orgId + '/members/new-seller'), {
      uid: 'new-seller', role: 'seller', status: 'invited', storeIds: ['store-a'],
      permissions: ['sales:read', 'sales:create']
    }));
    await assertFails(getDoc(doc(otherSeller, 'organizations/' + orgId + '/stores/store-a')));
    await assertSucceeds(getDoc(doc(otherSeller, 'organizations/' + orgId + '/stores/store-b')));
    await assertSucceeds(getDoc(doc(owner, 'organizations/' + orgId + '/stores/store-a/productFinance/product-safe')));
    await assertSucceeds(getDoc(doc(owner, 'organizations/' + orgId + '/stores/store-a/products/product-leaking')));
  });


  it('lets an invited seller read only their invitation and accept it once for the same organization', async () => {
    const ownerUid = 'invite-owner', sellerUid = 'invite-seller', orgId = 'invite-org';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), { ownerUid, name: 'Commerce invitation', status: 'active' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), { name: 'Boutique A' });
    });
    await seedOrganizationOwnerSubscription(ownerUid, 'active', 10 * 86400000);
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    const invitation = doc(owner, 'organizations/' + orgId + '/members/' + sellerUid);
    await assertSucceeds(setDoc(invitation, {
      uid: sellerUid, role: 'seller', status: 'invited', storeIds: ['store-a'],
      permissions: ['store:read', 'products:read', 'stock:read', 'sales:read', 'sales:create'],
      createdAt: serverTimestamp()
    }));
    const sellerInvitation = doc(seller, 'organizations/' + orgId + '/members/' + sellerUid);
    await assertSucceeds(getDoc(sellerInvitation));
    await assertSucceeds(updateDoc(sellerInvitation, {
      status: 'active', acceptedAt: serverTimestamp(), updatedAt: serverTimestamp()
    }));
    await assertSucceeds(getDoc(sellerInvitation));
    await assertFails(updateDoc(sellerInvitation, {
      status: 'suspended', acceptedAt: serverTimestamp(), updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(sellerInvitation, {
      role: 'owner'
    }));
  });


  it('supports organization bootstrap, invitation visibility, seller acceptance and assigned-store access', async () => {
    const ownerUid = 'bootstrap-owner', sellerUid = 'bootstrap-seller', orgId = ownerUid;
    await seedOrganizationOwnerSubscription(ownerUid, 'trial', 10 * 86400000);
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    const orgRef = doc(owner, 'organizations/' + orgId);
    await assertSucceeds(getDoc(orgRef));
    const bootstrap = writeBatch(owner);
    bootstrap.set(orgRef, {
      ownerUid, name: 'Commerce test', status: 'active', storeCount: 1, currency: 'XOF', createdAt: serverTimestamp()
    });
    bootstrap.set(doc(owner, 'organizations/' + orgId + '/stores/store-main'), {
      name: 'Magasin principal', status: 'active'
    });
    await assertSucceeds(bootstrap.commit());
    await assertSucceeds(setDoc(doc(owner, 'organizations/' + orgId + '/members/' + sellerUid), {
      uid: sellerUid, role: 'seller', status: 'invited', storeIds: ['store-main'],
      permissions: ['store:read', 'products:read', 'stock:read'],
      createdAt: serverTimestamp()
    }));
    const sellerOrganization = await getDoc(doc(seller, 'organizations/' + orgId));
    assert.equal(sellerOrganization.data().currency, 'XOF');
    const sellerMember = doc(seller, 'organizations/' + orgId + '/members/' + sellerUid);
    await assertSucceeds(getDoc(sellerMember));
    await assertSucceeds(updateDoc(sellerMember, {
      status: 'active', acceptedAt: serverTimestamp(), updatedAt: serverTimestamp()
    }));
    await assertSucceeds(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-main')));
    await assertFails(updateDoc(sellerMember, { status: 'suspended' }));
  });


  it('rejects unsupported organization currencies', async () => {
    const ownerUid = 'invalid-currency-owner';
    await seedOrganizationOwnerSubscription(ownerUid, 'active', 10 * 86400000);
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    await assertFails(setDoc(doc(owner, 'organizations/' + ownerUid), {
      ownerUid, name: 'Commerce invalide', status: 'active', storeCount: 1,
      currency: 'USD', createdAt: serverTimestamp()
    }));
  });

  it('blocks direct client writes to the organization counter and additional stores', async () => {
    const ownerUid = 'store-cap-owner', orgId = ownerUid;
    await seedOrganizationOwnerSubscription(ownerUid, 'active', 10 * 86400000);
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    const orgRef = doc(owner, 'organizations/' + orgId);
    const bootstrap = writeBatch(owner);
    bootstrap.set(orgRef, { ownerUid, name: 'Boutiques', status: 'active', storeCount: 1, currency: 'GNF' });
    bootstrap.set(doc(owner, 'organizations/' + orgId + '/stores/store-1'), { name: 'Magasin principal', status: 'active' });
    await assertSucceeds(bootstrap.commit());

    await assertFails(updateDoc(orgRef, { storeCount: 2 }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/stores/store-2'), {
      name: 'Magasin 2', status: 'active'
    }));
    await assertFails(runTransaction(owner, async tx => {
      const snap = await tx.get(orgRef);
      tx.update(orgRef, { storeCount: snap.data().storeCount + 1 });
      tx.set(doc(owner, 'organizations/' + orgId + '/stores/store-2'), { name: 'Magasin 2', status: 'active' });
    }));
  });

  it('revokes owner and seller store reads when the organization is suspended', async () => {
    const ownerUid = 'suspended-org-owner', sellerUid = 'suspended-org-seller', orgId = 'suspended-org';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), {
        ownerUid, name: 'Commerce suspendu', status: 'suspended'
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + sellerUid), {
        uid: sellerUid, role: 'seller', status: 'active', storeIds: ['store-a']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), {
        name: 'Boutique A', status: 'active'
      });
    });
    await seedOrganizationOwnerSubscription(ownerUid, 'paid', 10 * 86400000);
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    await assertFails(getDoc(doc(owner, 'organizations/' + orgId + '/stores/store-a')));
    await assertFails(getDocs(collection(owner, 'organizations/' + orgId + '/stores')));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a')));
  });

  it('revokes seller reads automatically when the organization owner subscription expires', async () => {
    const ownerUid = 'expired-org-owner', sellerUid = 'expired-org-seller', orgId = 'expired-org';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), { ownerUid, name: 'Commerce expiré', status: 'active' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + sellerUid), {
        uid: sellerUid, role: 'seller', status: 'active', storeIds: ['store-a']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), { name: 'Boutique A' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a/products/product-a'), {
        name: 'Riz', quantity: 5, salePrice: 5000
      });
    });
    await seedOrganizationOwnerSubscription(ownerUid, 'paid', -1000);
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId)));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a')));
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a/products/product-a')));
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    await assertSucceeds(getDoc(doc(owner, 'organizations/' + orgId)));
    await assertSucceeds(getDoc(doc(owner, 'organizations/' + orgId + '/stores/store-a')));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/stores/store-b'), { name: 'Nouvelle boutique' }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/members/new-seller'), {
      uid: 'new-seller', role: 'seller', status: 'invited', storeIds: ['store-a']
    }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/stores/store-a/products/product-b'), {
      name: 'Sucre', quantity: 2, salePrice: 10000
    }));
  });

  it('rejects inactive sellers, seller writes, duplicate store assignments and more than five stores', async () => {
    const ownerUid = 'membership-owner', sellerUid = 'membership-seller', orgId = 'membership-org';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), { ownerUid, name: 'Commerce membres', status: 'active' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + sellerUid), {
        uid: sellerUid, role: 'seller', status: 'suspended', storeIds: ['store-a']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), { name: 'Boutique A' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a/products/product-a'), {
        name: 'Riz', quantity: 5, salePrice: 5000
      });
    });
    await seedOrganizationOwnerSubscription(ownerUid, 'active', 10 * 86400000);
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    await assertFails(getDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a')));
    await assertFails(setDoc(doc(seller, 'organizations/' + orgId + '/stores/store-a/products/product-a'), {
      name: 'Riz', quantity: 100, salePrice: 1
    }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/members/duplicate-stores'), {
      uid: 'duplicate-stores', role: 'seller', status: 'invited', storeIds: ['store-a', 'store-a']
    }));
    await assertFails(setDoc(doc(owner, 'organizations/' + orgId + '/members/too-many-stores'), {
      uid: 'too-many-stores', role: 'seller', status: 'invited',
      storeIds: ['a', 'b', 'c', 'd', 'e', 'f']
    }));
  });


  it('keeps creator entitlement audit records inaccessible to all direct clients', async () => {
    const creator = testEnv.authenticatedContext('7w8Sc6k8pSahL4vhEgIu8BZ2UCs2').firestore();
    const merchant = testEnv.authenticatedContext('audit-merchant').firestore();
    const auditCollection = collection(creator, 'creatorAuditLog');
    await assertFails(getDocs(auditCollection));
    await assertFails(setDoc(doc(creator, 'creatorAuditLog/event-client'), {
      action: 'merchant_multi_store_entitlement_changed', merchantUid: 'audit-merchant'
    }));
    await assertFails(getDocs(collection(merchant, 'creatorAuditLog')));
    await assertFails(setDoc(doc(merchant, 'creatorAuditLog/event-client'), {
      action: 'merchant_multi_store_entitlement_changed', merchantUid: 'audit-merchant'
    }));
  });

  it('blocks every direct client write to seller presence; the trusted callable owns heartbeat updates', async () => {
    const ownerUid = 'presence-owner', sellerUid = 'presence-seller', orgId = 'presence-org';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), { ownerUid, name: 'Présence', status: 'active' });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + sellerUid), {
        uid: sellerUid, role: 'seller', status: 'active', storeIds: ['store-a']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), { name: 'Boutique A', status: 'active' });
    });
    await seedOrganizationOwnerSubscription(ownerUid, 'active', 10 * 86400000);
    const seller = testEnv.authenticatedContext(sellerUid).firestore();
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    const sellerMember = doc(seller, 'organizations/' + orgId + '/members/' + sellerUid);
    await assertFails(updateDoc(sellerMember, { online: true, lastSeenAt: serverTimestamp() }));
    await assertFails(updateDoc(sellerMember, { online: false, lastSeenAt: serverTimestamp() }));
    await assertFails(updateDoc(sellerMember, { status: 'suspended', online: true, lastSeenAt: serverTimestamp() }));
    await assertFails(updateDoc(sellerMember, { storeIds: ['store-other'], online: true, lastSeenAt: serverTimestamp() }));
    await assertFails(updateDoc(sellerMember, { firstName: 'Usurpé', online: true, lastSeenAt: serverTimestamp() }));
    await assertFails(updateDoc(sellerMember, { online: true, lastSeenAt: Timestamp.fromMillis(Date.now() - 60000) }));
    await assertFails(updateDoc(doc(owner, 'organizations/' + orgId + '/members/' + sellerUid), {
      online: true, lastSeenAt: serverTimestamp()
    }));
  });


});


describe('COMPTIVA order and patron-task Firestore isolation', function () {
  this.timeout(30000);

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-comptiva-orders-rules',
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

  it('denies direct client reads and writes to orders and immutable transition history for owner and sellers', async () => {
    const ownerUid = 'orders-owner', sellerUid = 'orders-seller', orgId = 'orders-org';
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'organizations/' + orgId), {
        ownerUid, name: 'Commandes', status: 'active'
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/members/' + sellerUid), {
        uid: sellerUid, role: 'seller', status: 'active', storeIds: ['store-a']
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/stores/store-a'), {
        name: 'Boutique A', status: 'active'
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/orders/order-a'), {
        workflowType: 'patron_task', assignedSellerUid: sellerUid, status: 'assigned'
      });
      await setDoc(doc(admin, 'organizations/' + orgId + '/orders/order-a/transitions/event-a'), {
        from: 'assigned', to: 'accepted'
      });
    });
    const owner = testEnv.authenticatedContext(ownerUid).firestore();
    const seller = testEnv.authenticatedContext(sellerUid).firestore();

    for (const client of [owner, seller]) {
      await assertFails(getDoc(doc(client, 'organizations/' + orgId + '/orders/order-a')));
      await assertFails(getDocs(collection(client, 'organizations/' + orgId + '/orders')));
      await assertFails(getDoc(doc(client, 'organizations/' + orgId + '/orders/order-a/transitions/event-a')));
      await assertFails(getDocs(collection(client, 'organizations/' + orgId + '/orders/order-a/transitions')));
      await assertFails(setDoc(doc(client, 'organizations/' + orgId + '/orders/client-created'), {
        workflowType: 'patron_task', status: 'assigned'
      }));
      await assertFails(updateDoc(doc(client, 'organizations/' + orgId + '/orders/order-a'), {
        status: 'completed'
      }));
      await assertFails(setDoc(doc(client, 'organizations/' + orgId + '/orders/order-a/transitions/client-event'), {
        from: 'assigned', to: 'completed'
      }));
    }
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(),
      'organizations/' + orgId + '/orders/order-a')));
  });
});


describe('COMPTIVA notification Firestore isolation', function () {
  this.timeout(30000);

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-comptiva-notifications-rules',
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

  it('allows a user to read only their own notifications and blocks all client writes', async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'userNotifications/merchant-a/items/event-a'), {
        title: 'Rappel', status: 'unread'
      });
      await setDoc(doc(admin, 'userNotifications/merchant-b/items/event-b'), {
        title: 'Privé', status: 'unread'
      });
      await setDoc(doc(admin, 'userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_event'), {
        title: 'Nouveau message commerçant', status: 'unread'
      });
    });

    const merchantA = testEnv.authenticatedContext('merchant-a').firestore();
    const merchantB = testEnv.authenticatedContext('merchant-b').firestore();
    const creatorByEmail = testEnv.authenticatedContext('creator-email-uid', {
      email: 'mamadoumalald214@gmail.com', email_verified: true
    }).firestore();
    const ownNotification = doc(merchantA, 'userNotifications/merchant-a/items/event-a');
    const otherNotification = doc(merchantA, 'userNotifications/merchant-b/items/event-b');

    await assertSucceeds(getDoc(ownNotification));
    await assertSucceeds(getDocs(collection(merchantA, 'userNotifications/merchant-a/items')));
    await assertSucceeds(getDocs(collection(creatorByEmail, 'userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items')));
    await assertFails(getDocs(collection(creatorByEmail, 'userNotifications/merchant-a/items')));
    await assertFails(getDoc(otherNotification));
    await assertFails(getDocs(collection(merchantA, 'userNotifications/merchant-b/items')));

    await assertFails(setDoc(doc(merchantA, 'userNotifications/merchant-a/items/client-forged'), {
      title: 'Paiement reçu', status: 'unread'
    }));
    await assertFails(updateDoc(ownNotification, { status: 'read' }));
    await assertFails(deleteDoc(ownNotification));
    await assertFails(setDoc(doc(merchantB, 'userNotifications/merchant-a/items/foreign-write'), {
      title: 'Intrusion', status: 'unread'
    }));
  });
});
