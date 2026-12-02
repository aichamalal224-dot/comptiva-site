const assert = require('node:assert/strict');
const { initializeApp: initializeClientApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut } = require('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const { createRequire } = require('node:module');
const functionsRequire = createRequire(require.resolve('../functions/package.json'));
const { initializeApp: initializeAdminApp, deleteApp: deleteAdminApp } = functionsRequire('firebase-admin/app');
const { getFirestore, Timestamp } = functionsRequire('firebase-admin/firestore');

const projectId = 'demo-comptiva-patron-tasks';
const region = 'europe-west9';
let ownerUid, sellerAUid, sellerBUid;
const actorEmails = new Map();
const orgId = 'it-org';
let adminApp, adminDb, clientApp, clientAuth, functions;

async function createEmulatorUser(email) {
  const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'TestPass123!', returnSecureToken: true })
  });
  const payload = await response.json();
  if (!response.ok) throw new Error('Auth Emulator user creation failed: ' + JSON.stringify(payload));
  actorEmails.set(payload.localId, email);
  return payload.localId;
}

async function login(uid) {
  await signOut(clientAuth).catch(() => {});
  await signInWithEmailAndPassword(clientAuth, actorEmails.get(uid), 'TestPass123!');
}

function callable(name) {
  return httpsCallable(functions, name);
}

describe('COMPTIVA patron/seller task Firebase integration', function () {
  this.timeout(120000);

  before(async () => {
    adminApp = initializeAdminApp({ projectId }, 'comptiva-integration-admin');
    adminDb = getFirestore(adminApp);
    ownerUid = await createEmulatorUser('owner@comptiva.test');
    sellerAUid = await createEmulatorUser('seller-a@comptiva.test');
    sellerBUid = await createEmulatorUser('seller-b@comptiva.test');

    clientApp = initializeClientApp({ projectId, apiKey: 'fake-api-key', appId: '1:123:web:comptiva-test' },
      'comptiva-integration-client');
    clientAuth = getAuth(clientApp);
    connectAuthEmulator(clientAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
    functions = getFunctions(clientApp, region);
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);

    const org = adminDb.collection('organizations').doc(orgId);
    await org.set({ ownerUid, name: 'Organisation test', status: 'active', storeCount: 1 });
    await org.collection('stores').doc('store-a').set({ name: 'Boutique A', status: 'active' });
    await org.collection('members').doc(sellerAUid).set({
      uid: sellerAUid, organizationId: orgId, role: 'seller', status: 'active',
      storeIds: ['store-a'], permissions: ['store:read']
    });
    await org.collection('members').doc(sellerBUid).set({
      uid: sellerBUid, organizationId: orgId, role: 'seller', status: 'active',
      storeIds: ['store-a'], permissions: ['store:read']
    });
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
    });
  });

  after(async () => {
    if (clientAuth) await signOut(clientAuth).catch(() => {});
    if (clientApp) await deleteApp(clientApp);
    if (adminApp) await deleteAdminApp(adminApp);
  });

  it('creates, assigns, isolates, transitions and idempotently rejects duplicate task actions', async () => {
    await login(ownerUid);
    const create = callable('createPatronTask');
    const created = await create({
      orgId, storeId: 'store-a', orderId: 'order-1', idempotencyKey: 'create-key-1',
      assignedSellerUid: sellerAUid, title: 'Préparer la commande', description: 'Client au comptoir'
    });
    assert.equal(created.data.ok, true);
    assert.equal(created.data.status, 'assigned');

    await assert.rejects(
      create({
        orgId, storeId: 'store-a', orderId: 'order-2', idempotencyKey: 'create-key-2',
        assignedSellerUid: 'seller-unknown', title: 'Vendeur inconnu'
      }),
      error => error.code === 'functions/failed-precondition' || error.code === 'functions/not-found'
    );

    await login(sellerBUid);
    const sellerBInbox = await callable('getSellerPatronTasks')({ orgId });
    assert.equal(sellerBInbox.data.orders.some(order => order.id === 'order-1'), false);
    await assert.rejects(
      callable('transitionPatronTask')({
        orgId, orderId: 'order-1', transitionId: 'seller-b-event',
        idempotencyKey: 'seller-b-key', status: 'accepted'
      }),
      error => error.code === 'functions/permission-denied'
    );

    await login(sellerAUid);
    const inbox = await callable('getSellerPatronTasks')({ orgId });
    assert.equal(inbox.data.orders.some(order => order.id === 'order-1'), true);

    await assert.rejects(
      callable('transitionPatronTask')({
        orgId, orderId: 'order-1', transitionId: 'refuse-no-reason',
        idempotencyKey: 'refuse-no-reason-key', status: 'refused', reason: ' '
      }),
      error => error.code === 'functions/invalid-argument'
    );

    const accept = {
      orgId, orderId: 'order-1', transitionId: 'accept-event',
      idempotencyKey: 'accept-key', status: 'accepted'
    };
    const accepted = await callable('transitionPatronTask')(accept);
    assert.equal(accepted.data.status, 'accepted');
    await assert.rejects(
      callable('transitionPatronTask')(accept),
      error => error.code === 'functions/already-exists'
    );

    await callable('transitionPatronTask')({
      orgId, orderId: 'order-1', transitionId: 'progress-event',
      idempotencyKey: 'progress-key', status: 'in_progress'
    });
    await callable('transitionPatronTask')({
      orgId, orderId: 'order-1', transitionId: 'complete-event',
      idempotencyKey: 'complete-key', status: 'completed'
    });

    const finalOrder = await adminDb.doc('organizations/' + orgId + '/orders/order-1').get();
    assert.equal(finalOrder.data().status, 'completed');
    const events = await adminDb.collection('organizations').doc(orgId)
      .collection('orders').doc('order-1').collection('transitions').get();
    assert.equal(events.size, 3);

    await login(ownerUid);
    await assert.rejects(
      callable('transitionPatronTask')({
        orgId, orderId: 'order-1', transitionId: 'late-cancel',
        idempotencyKey: 'late-cancel-key', status: 'cancelled'
      }),
      error => error.code === 'functions/failed-precondition' ||
        error.code === 'functions/permission-denied'
    );
  });

  it('blocks task operations when the owner subscription is expired', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() - 1000)
    });
    await login(ownerUid);
    await assert.rejects(
      callable('createPatronTask')({
        orgId, storeId: 'store-a', orderId: 'expired-order',
        idempotencyKey: 'expired-create-key', assignedSellerUid: sellerAUid,
        title: 'Ne doit pas être créée'
      }),
      error => error.code === 'functions/permission-denied'
    );
  });
});
