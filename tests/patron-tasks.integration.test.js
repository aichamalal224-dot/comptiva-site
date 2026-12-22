const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp: initializeClientApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut } = require('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const { getFirestore: getClientFirestore, connectFirestoreEmulator, doc, setDoc } = require('firebase/firestore');
const { createRequire } = require('node:module');
const functionsRequire = createRequire(require.resolve('../functions/package.json'));
const { initializeApp: initializeAdminApp, deleteApp: deleteAdminApp } = functionsRequire('firebase-admin/app');
const { getFirestore, Timestamp } = functionsRequire('firebase-admin/firestore');
const { getAuth: getAdminAuth } = functionsRequire('firebase-admin/auth');

const projectId = 'demo-comptiva-patron-tasks';
const region = 'europe-west9';
const ownerUid = 'it-owner';
const sellerAUid = 'it-seller-a';
const sellerBUid = 'it-seller-b';
const trialUid = 'it-trial-merchant';
const unregisteredUid = 'it-unregistered-merchant';
const otherOwnerUid = 'it-other-owner';
const creatorUid = 'it-creator-email';
const orgId = 'it-org';
let adminApp, adminDb, adminAuth, clientApp, clientAuth, clientDb, functions;

async function login(uid) {
  const email = uid === creatorUid ? 'mamadoumalald214@gmail.com' : uid + '@comptiva.test';
  await signOut(clientAuth).catch(() => {});
  await signInWithEmailAndPassword(clientAuth, email, 'TestPass123!');
}

function callable(name) {
  return httpsCallable(functions, name);
}

describe('COMPTIVA patron/seller task Firebase integration', function () {
  it('routes the patron primary sale entry to the secure store transaction form', function () {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '..', 'multi-store-app.js'), 'utf8');
    assert.match(html, /kind==='sale'&&window\.comptivaOwnerStoreMode/);
    assert.match(html, /window\.comptivaSellerStoreMode\|\|window\.comptivaOwnerStoreMode/);
    assert.match(html, /id="multiStoreOwnerSalesStore"/);
    assert.equal((app.match(/callComptivaBusinessEndpoint\('\/api\/sales\/record'/g) || []).length, 2,
      'les ventes patron et vendeur doivent utiliser le Worker sécurisé');
    assert.match(app, /currency\},\{orgId:organization\.id,storeId\}/, 'la vente transmet la devise explicitement sélectionnée');
    assert.match(app, /multiStoreOwnerSalesCurrency/);
    assert.match(app, /multiStoreSellerSalesCurrency/);
    assert.match(app, /saleUnitPrice\(product,currency\)/);
    assert.match(app, /validateSaleCatalogPrices/);
    assert.match(html, /id="multiStoreProductPriceCard"/);
    assert.match(html, /id="multiStoreOwnerPriceCurrency"/);
    assert.match(app, /callComptivaStoreWriteOperation\(organization\.id,storeId,'product-prices-update'/);
    assert.match(app, /window\.comptivaUpdateProductPrice=/);
    assert.match(html, /id="multiStoreCurrencyConfigCard"/);
    assert.match(app, /callComptivaBusinessEndpoint\('\/api\/stores\/currency\/configure'/);
    assert.match(app, /window\.comptivaUpdateStoreCurrencyConfig=/);
    assert.equal((app.match(/callComptivaStoreReadOperation\(organization\.id,storeId,'sale-catalog'\)/g) || []).length, 2,
      'les catalogues patron et vendeur doivent utiliser la lecture Worker paginée');
    assert.doesNotMatch(app, /callComptivaTaskFunction\('getStoreSaleCatalog'/,
      'l’ancien catalogue Cloud Function ne doit plus servir aux ventes multi-magasins');
    assert.match(app, /window\.comptivaOwnerStoreMode=!!organization/);
    assert.match(html, /id="multiStoreSupplierOrders"/);
    assert.match(app, /callComptivaTaskFunction\('createSupplierOrder'/);
    assert.match(app, /callComptivaTaskFunction\('transitionSupplierOrder'/);
    assert.match(app, /callComptivaTaskFunction\('receiveSupplierOrder'/);
    assert.match(app, /callComptivaStoreQueryOperation\(organization\.id,storeId,'supplier-returnable-purchases'\)/);
    assert.match(app, /callComptivaStoreWriteOperation\(organization\.id,storeId,'supplier-return'/, 'le retour fournisseur doit passer par le Worker sécurisé');
    assert.match(app, /window\.comptivaRecordSupplierReturn=/);
    assert.match(html, /id="multiStoreSupplierReturnsCard"/);
    assert.match(html, /id="multiStoreSupplierReturnMethod"/);
    assert.match(app, /window\.comptivaSupplierOrders=supplierOrders/);
  });

  this.timeout(120000);

  before(async () => {
    adminApp = initializeAdminApp({ projectId }, 'comptiva-integration-admin');
    adminDb = getFirestore(adminApp);
    adminAuth = getAdminAuth(adminApp);
    for (const uid of [ownerUid, sellerAUid, sellerBUid, creatorUid, trialUid, unregisteredUid, otherOwnerUid]) {
      try {
        await adminAuth.createUser({
          uid,
          email: uid === creatorUid ? 'mamadoumalald214@gmail.com' : uid + '@comptiva.test',
          emailVerified: uid === creatorUid,
          password: 'TestPass123!'
        });
      } catch (error) {
        if (error.code !== 'auth/uid-already-exists' && error.code !== 'auth/email-already-exists') throw error;
      }
    }

    clientApp = initializeClientApp({ projectId, apiKey: 'fake-api-key', appId: '1:123:web:comptiva-test' },
      'comptiva-integration-client');
    clientAuth = getAuth(clientApp);
    connectAuthEmulator(clientAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
    clientDb = getClientFirestore(clientApp);
    connectFirestoreEmulator(clientDb, '127.0.0.1', 8080);
    functions = getFunctions(clientApp, region);
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);

    await adminDb.collection('merchantDirectory').doc(ownerUid).set({ uid: ownerUid, email: ownerUid + '@comptiva.test' });
    await adminDb.collection('merchantDirectory').doc(trialUid).set({ uid: trialUid, email: trialUid + '@comptiva.test' });
    const org = adminDb.collection('organizations').doc(orgId);
    await org.set({ ownerUid, name: 'Organisation test', status: 'active', storeCount: 1 });
    await org.collection('stores').doc('store-a').set({ name: 'Boutique A', status: 'active', currencyMode: 'GNF_AND_XOF' });
    await org.collection('members').doc(sellerAUid).set({
      uid: sellerAUid, organizationId: orgId, role: 'seller', status: 'active',
      storeIds: ['store-a', 'store-b'], permissions: ['store:read', 'payments:create', 'transfers:receive', 'products:read', 'sales:create', 'sales:read', 'sales:cancel', 'expenses:create', 'debts:create', 'debts:read']
    });
    await org.collection('members').doc(sellerBUid).set({
      uid: sellerBUid, organizationId: orgId, role: 'seller', status: 'active',
      storeIds: ['store-a'], permissions: ['store:read']
    });
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid', multiStoreEnabled: true,
      paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
    });
  });

  after(async () => {
    if (clientAuth) await signOut(clientAuth).catch(() => {});
    if (clientApp) await deleteApp(clientApp);
    if (adminApp) await deleteAdminApp(adminApp);
  });


  it('blocks owners and sellers from reading or operating another organization', async () => {
    const otherOrgId = 'it-other-org-isolation';
    const otherOrg = adminDb.collection('organizations').doc(otherOrgId);
    await adminDb.collection('merchantSubscriptions').doc(otherOwnerUid).set({
      uid: otherOwnerUid, status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
    });
    await otherOrg.set({
      ownerUid: otherOwnerUid, name: 'Autre organisation', status: 'active', storeCount: 1
    });
    await otherOrg.collection('stores').doc('other-store').set({
      name: 'Magasin privé', status: 'active'
    });
    await otherOrg.collection('stores').doc('other-store')
      .collection('products').doc('private-product').set({
        organizationId: otherOrgId, storeId: 'other-store',
        productId: 'private-product', name: 'Produit privé', quantity: 5, salePrice: 1000
      });

    // Le patron de l'organisation A ne peut pas ouvrir le tableau de bord de B.
    await login(ownerUid);
    await assert.rejects(
      callable('getPatronDashboard')({ orgId: otherOrgId }),
      error => error.code === 'functions/permission-denied'
    );

    // Un vendeur de A ne peut ni lire le catalogue ni enregistrer une vente dans B.
    await login(sellerAUid);
    await assert.rejects(
      callable('getStoreSaleCatalog')({ orgId: otherOrgId, storeId: 'other-store' }),
      error => error.code === 'functions/permission-denied'
    );
    await assert.rejects(
      callable('recordStoreSale')({
        orgId: otherOrgId, storeId: 'other-store',
        saleId: 'cross-org-sale', idempotencyKey: 'cross-org-sale-key',
        productId: 'private-product', quantity: 1, method: 'Espèces',
        cashAmount: 1000, mobileAmount: 0, clientName: ''
      }),
      error => error.code === 'functions/permission-denied'
    );

    const privateStore = otherOrg.collection('stores').doc('other-store');
    assert.equal((await privateStore.collection('products').doc('private-product').get()).data().quantity, 5);
    assert.equal((await privateStore.collection('sales').get()).size, 0);
  });

  it('records a seller store sale, optional client debt and stock movement atomically and idempotently', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    await store.collection('products').doc('sale-product').set({
      organizationId:orgId, storeId:'store-a', productId:'sale-product',
      name:'Riz 5 kg', quantity:5, salePrice:1000, purchasePrice:700
    });
    await login(sellerAUid);
    const catalog = await callable('getStoreSaleCatalog')({orgId,storeId:'store-a'});
    assert.equal(catalog.data.products.some(p=>p.productId==='sale-product'),true);
    const payload = {
      orgId, storeId:'store-a', saleId:'sale-credit-001', idempotencyKey:'sale-credit-key-001',
      productId:'sale-product', quantity:2, method:'Crédit client',
      cashAmount:0, mobileAmount:0, clientName:'Client test', clientPhone:'+224600000000'
    };
    const first = await callable('recordStoreSale')(payload);
    assert.equal(first.data.ok,true);
    assert.equal(first.data.total,2000);
    assert.ok(first.data.debtId);
    const productAfter = (await store.collection('products').doc('sale-product').get()).data();
    assert.equal(productAfter.quantity,3);
    const sale = (await store.collection('sales').doc(payload.saleId).get()).data();
    assert.equal(sale.total,2000);
    assert.equal(sale.creditAmount,2000);
    assert.equal(sale.saleType,'credit');
    assert.equal(sale.cashPart,0);
    assert.equal(sale.mobilePart,0);
    const debt = (await store.collection('debts').doc(first.data.debtId).get()).data();
    assert.equal(debt.amount,2000);
    assert.equal(debt.remaining,2000);
    const movement = await adminDb.doc('organizations/'+orgId+'/stockMovements/sale_'+payload.saleId).get();
    assert.equal(movement.data().quantityDelta,-2);
    const saleLedger = await adminDb.doc('organizations/'+orgId+'/financialLedger/sale_'+payload.saleId).get();
    assert.equal(saleLedger.data().operationType,'sale');
    assert.equal(saleLedger.data().grossAmount,2000);
    assert.equal(saleLedger.data().creditAmount,2000);
    const retry = await callable('recordStoreSale')(payload);
    assert.equal(retry.data.alreadyApplied,true);
    assert.equal((await store.collection('products').doc('sale-product').get()).data().quantity,3);
    assert.equal((await store.collection('sales').get()).size,1);

    await assert.rejects(callable('recordStoreSale')({
      ...payload, saleId:'sale-insufficient-001', idempotencyKey:'sale-insufficient-key',
      quantity:4, method:'Espèces', clientName:''
    }), error=>error.code==='functions/failed-precondition');

    await login(sellerBUid);
    await assert.rejects(callable('recordStoreSale')({
      ...payload, saleId:'sale-forbidden-001', idempotencyKey:'sale-forbidden-key'
    }), error=>error.code==='functions/permission-denied');
    const storedSale=(await store.collection('sales').doc(payload.saleId).get()).data();
    await Promise.all([
      store.collection('sales').doc(payload.saleId).delete(),
      store.collection('debts').doc(first.data.debtId).delete(),
      store.collection('clients').doc(storedSale.clientId).delete(),      store.collection('products').doc('sale-product').delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/sale_'+payload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/sale_'+payload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/saleIdempotency/'+payload.idempotencyKey).delete()
    ]);
  });

  it('serializes simultaneous sales so two sellers cannot oversell the last stock units', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    const productRef = store.collection('products').doc('sale-race-product');
    await productRef.set({
      organizationId:orgId, storeId:'store-a', productId:'sale-race-product',
      name:'Huile 1 L', quantity:3, salePrice:25000, purchasePrice:20000
    });
    const base = {
      orgId, storeId:'store-a', productId:'sale-race-product',
      quantity:2, method:'Espèces', cashAmount:0, mobileAmount:0, clientName:'', clientPhone:''
    };
    await login(sellerAUid);
    const attempts = await Promise.allSettled([
      callable('recordStoreSale')({...base, saleId:'sale-race-a', idempotencyKey:'sale-race-key-a'}),
      callable('recordStoreSale')({...base, saleId:'sale-race-b', idempotencyKey:'sale-race-key-b'})
    ]);
    const succeeded = attempts.filter(x=>x.status==='fulfilled');
    const rejected = attempts.filter(x=>x.status==='rejected');
    assert.equal(succeeded.length,1,'une seule vente doit consommer les trois unités disponibles');
    assert.equal(rejected.length,1,'la seconde vente doit être refusée après relecture transactionnelle du stock');
    assert.equal(rejected[0].reason.code,'functions/failed-precondition');
    assert.equal((await productRef.get()).data().quantity,1);
    const sales = await store.collection('sales').where('productId','==','sale-race-product').get();
    assert.equal(sales.size,1);
    const movements = await adminDb.collection('organizations').doc(orgId)
      .collection('stockMovements').where('productId','==','sale-race-product').get();
    assert.equal(movements.size,1);
    const winnerId = succeeded[0].value.data.saleId;
    await Promise.all([
      store.collection('sales').doc(winnerId).delete(),
      productRef.delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/sale_'+winnerId).delete(),
      adminDb.doc('organizations/'+orgId+'/saleIdempotency/'+(winnerId==='sale-race-a'?'sale-race-key-a':'sale-race-key-b')).delete()
    ]);
  });

  it('rechecks active seller status and assigned-store boundary on every server sale call', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });

    // Même avec la permission sales:create, un vendeur ne peut pas agir
    // dans un magasin qui ne figure pas dans son affectation.
    await org.collection('members').doc(sellerBUid).update({
      permissions: ['store:read', 'products:read', 'sales:create']
    });
    await login(sellerBUid);
    await assert.rejects(callable('recordStoreSale')({
      orgId, storeId: 'store-b', saleId: 'boundary-sale',
      idempotencyKey: 'boundary-sale-key', productId: 'missing-product',
      quantity: 1, method: 'Espèces', cashAmount: 0, mobileAmount: 0
    }), error => error.code === 'functions/permission-denied');

    // Une suspension doit être appliquée côté serveur sans dépendre de l'interface.
    await org.collection('members').doc(sellerAUid).update({ status: 'suspended' });
    try {
      await login(sellerAUid);
      await assert.rejects(callable('recordStoreSale')({
        orgId, storeId: 'store-a', saleId: 'suspended-sale',
        idempotencyKey: 'suspended-sale-key', productId: 'missing-product',
        quantity: 1, method: 'Espèces', cashAmount: 0, mobileAmount: 0
      }), error => error.code === 'functions/permission-denied');
    } finally {
      await org.collection('members').doc(sellerAUid).update({ status: 'active' });
    }
  });

  it('keeps the retired trial callable disabled and never creates or restarts a trial', async () => {
    await login(trialUid);
    const legacyTrial = callable('startMerchantTrial');
    await assert.rejects(
      legacyTrial({ uid: ownerUid }),
      error => error.code === 'functions/failed-precondition'
    );
    const [directory, subscription] = await Promise.all([
      adminDb.collection('merchantDirectory').doc(trialUid).get(),
      adminDb.collection('merchantSubscriptions').doc(trialUid).get()
    ]);
    assert.equal(directory.exists, true);
    assert.equal(directory.data().uid, trialUid);
    assert.equal(subscription.exists, false);

    await login(ownerUid);
    const paidBefore = (await adminDb.collection('merchantSubscriptions').doc(ownerUid).get()).data();
    await assert.rejects(
      callable('startMerchantTrial')({}),
      error => error.code === 'functions/failed-precondition'
    );
    assert.equal((await adminDb.collection('merchantSubscriptions').doc(ownerUid).get()).data().status, paidBefore.status);
  });

  it('rejects unauthenticated calls and keeps Creator and unregistered accounts off the retired trial callable', async () => {
    await signOut(clientAuth).catch(() => {});
    await assert.rejects(
      callable('startMerchantTrial')({}),
      error => error.code === 'functions/unauthenticated'
    );

    await login(creatorUid);
    await assert.rejects(
      callable('startMerchantTrial')({}),
      error => error.code === 'functions/failed-precondition'
    );

    await login(unregisteredUid);
    await assert.rejects(
      callable('startMerchantTrial')({}),
      error => error.code === 'functions/failed-precondition'
    );
  });

  it('keeps merchant support conversations private and lets the verified Creator reply', async () => {
    await adminDb.collection('merchantDirectory').doc(otherOwnerUid).set({
      uid: otherOwnerUid, email: otherOwnerUid + '@comptiva.test', displayName: 'Autre boutique'
    });

    await login(ownerUid);
    const opened = await callable('sendSupportMessage')({
      subject: 'Aide COMPTIVA', category: 'Compte', body: 'Bonjour, j’ai besoin d’aide.'
    });
    assert.equal(opened.data.ok, true);
    assert.ok(opened.data.ticketId);
    const ticketRef = adminDb.collection('supportTickets').doc(opened.data.ticketId);
    const initialTicket = await ticketRef.get();
    assert.equal(initialTicket.data().merchantUid, ownerUid);
    assert.equal(initialTicket.data().status, 'open');
    let conversation = await ticketRef.collection('messages').get();
    assert.equal(conversation.size, 1);
    assert.equal(conversation.docs[0].data().authorRole, 'merchant');

    await login(otherOwnerUid);
    const otherList = await callable('getSupportTickets')({});
    assert.equal(otherList.data.tickets.some(ticket => ticket.id === opened.data.ticketId), false);
    await assert.rejects(
      callable('getSupportConversation')({ ticketId: opened.data.ticketId }),
      error => error.code === 'functions/permission-denied'
    );
    await assert.rejects(
      callable('sendSupportMessage')({
        ticketId: opened.data.ticketId, body: 'Je tente de répondre à une autre boutique.'
      }),
      error => error.code === 'functions/permission-denied'
    );

    await login(creatorUid);
    const creatorList = await callable('getSupportTickets')({});
    assert.equal(creatorList.data.tickets.some(ticket => ticket.id === opened.data.ticketId), true);
    const creatorConversation = await callable('getSupportConversation')({ ticketId: opened.data.ticketId });
    assert.equal(creatorConversation.data.messages.length, 1);
    await assert.rejects(
      callable('sendSupportMessage')({ subject: 'Ticket interdit', category: 'Compte', body: 'Test' }),
      error => error.code === 'functions/permission-denied'
    );
    await callable('sendSupportMessage')({
      ticketId: opened.data.ticketId, body: 'Bonjour, je prends votre demande en charge.'
    });
    assert.equal((await ticketRef.get()).data().status, 'answered');

    await login(ownerUid);
    conversation = await callable('getSupportConversation')({ ticketId: opened.data.ticketId });
    assert.equal(conversation.data.messages.length, 2);
    assert.equal(conversation.data.messages[1].authorRole, 'creator');
    assert.equal(conversation.data.messages[1].body, 'Bonjour, je prends votre demande en charge.');
  });

  it('rejects a merchant directory record whose UID does not match the authenticated account', async () => {
    await adminDb.collection('merchantDirectory').doc(unregisteredUid).set({
      uid: ownerUid, email: unregisteredUid + '@comptiva.test'
    });
    await login(unregisteredUid);
    await assert.rejects(
      callable('startMerchantTrial')({}),
      error => error.code === 'functions/failed-precondition'
    );
    await adminDb.collection('merchantDirectory').doc(unregisteredUid).delete();
  });

  it('allows only the fixed creator to grant and revoke multi-store entitlement with an audit trail', async () => {
    await login(ownerUid);
    await assert.rejects(
      callable('setMerchantMultiStoreEntitlement')({ merchantUid: ownerUid, enabled: true }),
      error => error.code === 'functions/permission-denied'
    );
    await login(sellerAUid);
    await assert.rejects(
      callable('setMerchantMultiStoreEntitlement')({ merchantUid: ownerUid, enabled: true }),
      error => error.code === 'functions/permission-denied'
    );
    await login(creatorUid);    const change = callable('setMerchantMultiStoreEntitlement');
    await assert.rejects(
      change({ merchantUid: ownerUid, enabled: 'true' }),
      error => error.code === 'functions/invalid-argument'
    );
    await assert.rejects(
      change({ merchantUid: 'unknown-merchant', enabled: true }),
      error => error.code === 'functions/not-found'
    );
    const enabled = await change({ merchantUid: ownerUid, enabled: true });
    assert.equal(enabled.data.multiStoreEnabled, true);
    assert.equal((await adminDb.collection('merchantSubscriptions').doc(ownerUid).get()).data().multiStoreEnabled, true);
    const disabled = await change({ merchantUid: ownerUid, enabled: false });
    assert.equal(disabled.data.multiStoreEnabled, false);
    assert.equal((await adminDb.collection('merchantSubscriptions').doc(ownerUid).get()).data().multiStoreEnabled, false);
    const audit = await adminDb.collection('creatorAuditLog')
      .where('merchantUid', '==', ownerUid).get();
    assert.equal(audit.size, 2);
    assert.deepEqual(audit.docs.map(doc => doc.data().newValue).sort(), [false, true]);
    assert.ok(audit.docs.every(doc => doc.data().actorUid === creatorUid));
  });

  it('updates seller presence only through the trusted server function', async () => {
    await login(sellerAUid);
    const setPresence = callable('setSellerPresence');
    const online = await setPresence({ orgId, online: true });
    assert.equal(online.data.ok, true);
    assert.equal(online.data.online, true);
    const memberRef = adminDb.doc('organizations/' + orgId + '/members/' + sellerAUid);
    const active = await memberRef.get();
    assert.equal(active.data().online, true);
    assert.ok(active.data().lastSeenAt && typeof active.data().lastSeenAt.toMillis === 'function');

    const offline = await setPresence({ orgId, online: false });
    assert.equal(offline.data.online, false);
    assert.equal((await memberRef.get()).data().online, false);

    await adminDb.doc('organizations/' + orgId + '/members/' + sellerAUid).update({ status: 'suspended' });
    await assert.rejects(setPresence({ orgId, online: true }),
      error => error.code === 'functions/permission-denied');
    await adminDb.doc('organizations/' + orgId + '/members/' + sellerAUid).update({ status: 'active' });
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
      error => error.code === 'functions/invalid-argument' ||
        error.code === 'functions/failed-precondition' ||
        error.code === 'functions/permission-denied'
    );

    const secondTask = await callable('createPatronTask')({
      orgId, storeId: 'store-a', orderId: 'order-2', idempotencyKey: 'create-key-2',
      assignedSellerUid: sellerAUid, title: 'Préparer un colis'
    });
    assert.equal(secondTask.data.status, 'assigned');
    await assert.rejects(
      callable('transitionPatronTask')({
        orgId, orderId: 'order-2', transitionId: 'owner-cancel-empty-reason',
        idempotencyKey: 'owner-cancel-empty-reason-key', status: 'cancelled', reason: '  '
      }),
      error => error.code === 'functions/invalid-argument'
    );
    const cancelled = await callable('transitionPatronTask')({
      orgId, orderId: 'order-2', transitionId: 'owner-cancel-event',
      idempotencyKey: 'owner-cancel-key', status: 'cancelled', reason: 'Demande du client'
    });
    assert.equal(cancelled.data.status, 'cancelled');
    const dashboard = await callable('getPatronDashboard')({ orgId });
    const dashboardTask = dashboard.data.orders.find(order => order.id === 'order-2');
    assert.equal(dashboardTask.status, 'cancelled');
    assert.equal(dashboardTask.cancellationReason, 'Demande du client');
    assert.equal(dashboardTask.history.length, 1);
    assert.equal(dashboardTask.history[0].toStatus, 'cancelled');
    assert.equal(dashboardTask.history[0].reason, 'Demande du client');

  });

  it('prevents a reused organization-wide idempotency key from creating a second stock transfer', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('product-1').set({
      organizationId: orgId, storeId: 'store-a', productId: 'product-1', quantity: 10
    });
    await login(ownerUid);
    const createTransfer = callable('createStockTransfer');
    const payload = {
      orgId, transferId: 'transfer-idem-1', idempotencyKey: 'transfer-global-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'product-1', quantity: 5
    };
    const created = await createTransfer(payload);
    assert.equal(created.data.ok, true);
    assert.equal(created.data.status, 'pending_dispatch');
    await assert.rejects(
      createTransfer({ ...payload, transferId: 'transfer-idem-2' }),
      error => error.code === 'functions/already-exists'
    );
    const transfers = await org.collection('transfers').get();
    assert.equal(transfers.docs.filter(doc => doc.data().idempotencyKey === 'transfer-global-key').length, 1);
    const idem = await org.collection('transferIdempotency').doc('transfer-global-key').get();
    assert.equal(idem.exists, true);
    assert.equal(idem.data().transferId, 'transfer-idem-1');
  });

  it('rejects transfers larger than available source stock without creating a pending transfer', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('limited-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'limited-product', quantity: 2
    });
    await login(ownerUid);
    const create = callable('createStockTransfer');
    await assert.rejects(
      create({
        orgId, transferId: 'transfer-over-stock', idempotencyKey: 'transfer-over-stock-key',
        fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'limited-product', quantity: 3
      }),
      error => error.code === 'functions/failed-precondition'
    );
    assert.equal((await org.collection('transfers').doc('transfer-over-stock').get()).exists, false);
    assert.equal((await org.collection('transferIdempotency').doc('transfer-over-stock-key').get()).exists, false);
    const source = await org.collection('stores').doc('store-a').collection('products').doc('limited-product').get();
    assert.equal(source.data().quantity, 2);
  });

  it('returns only the owner source-store transfer catalog fields', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-a').collection('products').doc('catalog-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'catalog-product',
      name: 'Riz 5 kg', sku: 'RIZ-05', quantity: 12, purchasePrice: 9000, grossProfit: 3000    });
    await login(ownerUid);
    const list = callable('getStoreTransferProducts');
    const result = await list({ orgId, storeId: 'store-a' });
    const listed = result.data.products.find(product => product.productId === 'catalog-product');
    assert.deepEqual(listed, {
      productId: 'catalog-product', name: 'Riz 5 kg', sku: 'RIZ-05', quantity: 12
    });
    for (const product of result.data.products) {
      assert.deepEqual(Object.keys(product).sort(), ['name', 'productId', 'quantity', 'sku']);
    }
    await login(sellerAUid);
    await assert.rejects(
      list({ orgId, storeId: 'store-a' }),
      error => error.code === 'functions/permission-denied'
    );
  });

  it('creates the destination product catalog entry on the first accepted stock receipt', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('new-store-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'new-store-product',
      name: 'Savon liquide', sku: 'SAV-01', price: 25000, quantity: 8
    });
    await login(ownerUid);
    const create = callable('createStockTransfer');
    const dispatch = callable('dispatchStockTransfer');
    const receive = callable('receiveStockTransfer');
    await create({
      orgId, fromStoreId: 'store-a', transferId: 'transfer-new-catalog', idempotencyKey: 'transfer-new-catalog-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'new-store-product', quantity: 3
    });
    await dispatch({
      orgId, fromStoreId: 'store-a', transferId: 'transfer-new-catalog', idempotencyKey: 'transfer-new-catalog-key'
    });
    await receive({
      orgId, toStoreId: 'store-b', transferId: 'transfer-new-catalog', idempotencyKey: 'receipt-new-catalog',
      acceptedQuantity: 2, refusedQuantity: 1, damagedQuantity: 0
    });
    const destinationProduct = await org.collection('stores').doc('store-b')
      .collection('products').doc('new-store-product').get();
    assert.equal(destinationProduct.exists, true);
    assert.equal(destinationProduct.data().name, 'Savon liquide');
    assert.equal(destinationProduct.data().sku, 'SAV-01');
    assert.equal(destinationProduct.data().price, 25000);
    assert.equal(destinationProduct.data().quantity, 2);
    assert.equal(destinationProduct.data().storeId, 'store-b');
  });

  it('dispatches stock once and reconciles multiple partial receipts without stock drift', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('transfer-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'transfer-product', quantity: 20
    });
    await org.collection('stores').doc('store-b').collection('products').doc('transfer-product').set({
      organizationId: orgId, storeId: 'store-b', productId: 'transfer-product', quantity: 4
    });
    await login(ownerUid);
    const create = callable('createStockTransfer');
    const dispatch = callable('dispatchStockTransfer');
    const receive = callable('receiveStockTransfer');
    const transfer = {
      orgId, transferId: 'transfer-partial-1', idempotencyKey: 'transfer-partial-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'transfer-product', quantity: 5
    };
    await create(transfer);
    const sent = await dispatch({ orgId, fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: transfer.idempotencyKey });
    assert.equal(sent.data.status, 'in_transit');
    const dispatchRetry = await dispatch({ orgId, fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: transfer.idempotencyKey });
    assert.equal(dispatchRetry.data.status, 'in_transit');
    assert.equal(dispatchRetry.data.alreadyApplied, true);
    let source = await org.collection('stores').doc('store-a').collection('products').doc('transfer-product').get();
    assert.equal(source.data().quantity, 15);

    const first = await receive({
      orgId, toStoreId: 'store-b', fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: 'receipt-part-1',
      acceptedQuantity: 2, refusedQuantity: 0, damagedQuantity: 0
    });
    assert.equal(first.data.ok, true);
    let transferDoc = await org.collection('transfers').doc(transfer.transferId).get();
    assert.equal(transferDoc.data().status, 'partially_received');
    assert.equal(transferDoc.data().accountedQuantity, 2);
    let destination = await org.collection('stores').doc('store-b').collection('products').doc('transfer-product').get();
    assert.equal(destination.data().quantity, 6);
    const receiptRetry = await receive({
      orgId, toStoreId: 'store-b', fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: 'receipt-part-1',
      acceptedQuantity: 2, refusedQuantity: 0, damagedQuantity: 0
    });
    assert.equal(receiptRetry.data.ok, true);
    await assert.rejects(
      receive({
        orgId, toStoreId: 'store-b', fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: 'receipt-part-1',
        acceptedQuantity: 1, refusedQuantity: 0, damagedQuantity: 0
      }),
      error => error.code === 'functions/already-exists'
    );

    await receive({
      orgId, toStoreId: 'store-b', fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: 'receipt-part-2',
      acceptedQuantity: 1, refusedQuantity: 1, damagedQuantity: 1
    });
    transferDoc = await org.collection('transfers').doc(transfer.transferId).get();
    assert.equal(transferDoc.data().status, 'received_with_issues');
    assert.equal(transferDoc.data().accountedQuantity, 5);
    assert.equal(transferDoc.data().acceptedQuantity, 3);
    assert.equal(transferDoc.data().refusedQuantity, 1);
    assert.equal(transferDoc.data().damagedQuantity, 1);
    destination = await org.collection('stores').doc('store-b').collection('products').doc('transfer-product').get();
    assert.equal(destination.data().quantity, 7);
    await assert.rejects(
      receive({
        orgId, toStoreId: 'store-b', fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: 'receipt-overflow',
        acceptedQuantity: 1, refusedQuantity: 0, damagedQuantity: 0
      }),
      error => error.code === 'functions/failed-precondition'
    );
    const receipts = await org.collection('transferReceipts').where('transferId', '==', transfer.transferId).get();
    assert.equal(receipts.size, 2);
    const movements = await org.collection('stockMovements').get();
    assert.equal(movements.docs.filter(doc => doc.data().operationId === transfer.transferId || doc.id === 'receipt_receipt-part-1' || doc.id === 'receipt_receipt-part-2').length, 3);

    // Une réception composée uniquement d'unités endommagées ne doit pas être
    // présentée comme un refus fournisseur/magasin : elle a bien été réceptionnée
    // et comptabilisée comme un incident qualité.
    const damagedTransfer = {
      orgId, transferId: 'transfer-damaged-only', idempotencyKey: 'transfer-damaged-only-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'transfer-product', quantity: 2
    };
    await create(damagedTransfer);
    await dispatch({ orgId, fromStoreId: 'store-a', transferId: damagedTransfer.transferId, idempotencyKey: damagedTransfer.idempotencyKey });
    const damagedReceipt = await receive({
      orgId, toStoreId: 'store-b', transferId: damagedTransfer.transferId, idempotencyKey: 'receipt-damaged-only',
      acceptedQuantity: 0, refusedQuantity: 0, damagedQuantity: 2
    });
    assert.equal(damagedReceipt.data.ok, true);
    const damagedTransferDoc = await org.collection('transfers').doc(damagedTransfer.transferId).get();
    assert.equal(damagedTransferDoc.data().status, 'received_with_issues');
    assert.equal(damagedTransferDoc.data().damagedQuantity, 2);
    destination = await org.collection('stores').doc('store-b').collection('products').doc('transfer-product').get();
    assert.equal(destination.data().quantity, 7, 'les unités endommagées ne doivent pas entrer dans le stock vendable');
  });


  it('lists only authorized incoming transfers and open debts with minimal fields', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('list-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'list-product',
      name: 'Huile', quantity: 5
    });
    await org.collection('stores').doc('store-a').collection('debts').doc('list-debt').set({
      id: 'list-debt', organizationId: orgId, storeId: 'store-a',
      clientId: 'client-list-1', amount: 9000, paidAmount: 2000, remaining: 7000,
      status: 'partial'
    });
    await login(ownerUid);
    await callable('createStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: 'list-transfer', idempotencyKey: 'list-transfer-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'list-product', quantity: 2
    });
    await callable('dispatchStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: 'list-transfer', idempotencyKey: 'list-transfer-key'
    });

    await login(sellerAUid);
    const incoming = await callable('getStoreIncomingTransfers')({ orgId, storeId: 'store-b' });
    const transfer = incoming.data.transfers.find(item => item.transferId === 'list-transfer');
    assert.deepEqual(transfer, {
      transferId: 'list-transfer', fromStoreId: 'store-a', productId: 'list-product',
      productName: 'Huile', quantity: 2, accountedQuantity: 0, status: 'in_transit'
    });
    assert.deepEqual(Object.keys(transfer).sort(),
      ['accountedQuantity', 'fromStoreId', 'productId', 'productName', 'quantity', 'status', 'transferId'].sort());

    const debts = await callable('getStoreOpenDebts')({ orgId, storeId: 'store-a' });
    assert.deepEqual(debts.data.debts.find(item => item.debtId === 'list-debt'), {
      debtId: 'list-debt', clientId: 'client-list-1', amount: 9000,
      paidAmount: 2000, remaining: 7000, status: 'partial'
    });
    await login(sellerBUid);
    await assert.rejects(callable('getStoreIncomingTransfers')({ orgId, storeId: 'store-b' }),
      error => error.code === 'functions/permission-denied');
    await assert.rejects(callable('getStoreOpenDebts')({ orgId, storeId: 'store-a' }),
      error => error.code === 'functions/permission-denied');
  });

  it('allows an assigned seller to list incoming transfers and collect a repayment for a debt in another assigned store', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('debts').doc('seller-cross-store-debt').set({
      id: 'seller-cross-store-debt', organizationId: orgId, storeId: 'store-a',
      clientId: 'seller-cross-store-client', amount: 7000, paidAmount: 0, remaining: 7000,
      status: 'unpaid'
    });
    await org.collection('stores').doc('store-a').collection('products').doc('seller-cross-store-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'seller-cross-store-product',
      name: 'Riz', quantity: 6
    });    await login(ownerUid);
    await callable('createStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: 'seller-cross-store-transfer',
      idempotencyKey: 'seller-cross-store-transfer-key',
      fromStoreId: 'store-a', toStoreId: 'store-b',
      productId: 'seller-cross-store-product', quantity: 3
    });
    await callable('dispatchStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: 'seller-cross-store-transfer',
      idempotencyKey: 'seller-cross-store-transfer-key'
    });

    await login(sellerAUid);
    const debts = await callable('getStoreOpenDebts')({ orgId, storeId: 'store-a' });
    assert.ok(debts.data.debts.some(debt => debt.debtId === 'seller-cross-store-debt'));
    const incoming = await callable('getStoreIncomingTransfers')({ orgId, storeId: 'store-b' });
    assert.ok(incoming.data.transfers.some(transfer => transfer.transferId === 'seller-cross-store-transfer'));

    const payment = await callable('recordSharedDebtPayment')({
      orgId, storeId: 'store-b', debtStoreId: 'store-a',
      debtId: 'seller-cross-store-debt', paymentId: 'seller-cross-store-payment',
      idempotencyKey: 'seller-cross-store-payment-key', amount: 2500, method: 'Espèces'
    });
    assert.equal(payment.data.ok, true);
    const debt = await org.collection('stores').doc('store-a')
      .collection('debts').doc('seller-cross-store-debt').get();
    assert.equal(debt.data().paidAmount, 2500);
    assert.equal(debt.data().remaining, 4500);

    const receipt = await callable('receiveStockTransfer')({
      orgId, toStoreId: 'store-b', transferId: 'seller-cross-store-transfer',
      idempotencyKey: 'seller-cross-store-receipt',
      acceptedQuantity: 2, refusedQuantity: 1, damagedQuantity: 0
    });
    assert.equal(receipt.data.ok, true);
    const destinationProduct = await org.collection('stores').doc('store-b')
      .collection('products').doc('seller-cross-store-product').get();
    assert.equal(destinationProduct.data().quantity, 2);
  });

  it('records shared debt repayments across stores, updates the source debt and rejects duplicate or excess payments', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('debts').doc('shared-debt-1').set({
      id: 'shared-debt-1', organizationId: orgId, storeId: 'store-a',
      clientId: 'client-shared-1', amount: 10000, paidAmount: 0, remaining: 10000,
      status: 'unpaid'
    });
    await login(ownerUid);
    const record = callable('recordSharedDebtPayment');
    const first = await record({
      orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-1', idempotencyKey: 'shared-payment-key-1',
      amount: 4000, method: 'Espèces'
    });
    assert.equal(first.data.ok, true);
    assert.equal(first.data.debtStoreId, 'store-a');
    assert.equal(first.data.paymentStoreId, 'store-b');
    const debtAfterFirst = await org.collection('stores').doc('store-a')
      .collection('debts').doc('shared-debt-1').get();
    assert.equal(debtAfterFirst.data().paidAmount, 4000);
    assert.equal(debtAfterFirst.data().remaining, 6000);
    const paymentLedgerRef=adminDb.doc('organizations/'+orgId+'/financialLedger/payment_shared-payment-1');
    const paymentLedger=(await paymentLedgerRef.get()).data();
    assert.equal(paymentLedger.operationType,'debt_payment');
    assert.equal(paymentLedger.direction,'inflow');
    assert.equal(paymentLedger.amount,4000);
    assert.equal(paymentLedger.currency,'GNF');

    const retry = await record({
      orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-1', idempotencyKey: 'shared-payment-key-1',
      amount: 4000, method: 'Espèces'
    });
    assert.equal(retry.data.ok, true);
    const debtAfterRetry = await org.collection('stores').doc('store-a')
      .collection('debts').doc('shared-debt-1').get();
    assert.equal(debtAfterRetry.data().paidAmount, 4000);
    assert.equal(debtAfterRetry.data().remaining, 6000);
    const originalPaymentLedger=(await paymentLedgerRef.get()).data();
    await paymentLedgerRef.update({ amount: 1 });
    await assert.rejects(record({
      orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-1', idempotencyKey: 'shared-payment-key-1', amount: 4000, method: 'Espèces'
    }), error => error.code === 'functions/data-loss');
    await paymentLedgerRef.set(originalPaymentLedger);

    // Rejouer les mêmes identifiants avec un montant différent doit être bloqué.
    await assert.rejects(record({
      orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-1', idempotencyKey: 'shared-payment-key-1',
      amount: 5000, method: 'Espèces'
    }), error => error.code === 'functions/already-exists');
    const debtAfterMismatch = await org.collection('stores').doc('store-a')
      .collection('debts').doc('shared-debt-1').get();
    assert.equal(debtAfterMismatch.data().paidAmount, 4000);
    assert.equal(debtAfterMismatch.data().remaining, 6000);

    await assert.rejects(record({
      orgId, storeId: 'store-a', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-2', idempotencyKey: 'shared-payment-key-1',
      amount: 1000, method: 'Espèces'
    }), error => error.code === 'functions/already-exists');

    await record({
      orgId, storeId: 'store-a', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-2', idempotencyKey: 'shared-payment-key-2',
      amount: 6000, method: 'Orange Money'
    });
    const finalDebt = await org.collection('stores').doc('store-a')
      .collection('debts').doc('shared-debt-1').get();
    assert.equal(finalDebt.data().paidAmount, 10000);
    assert.equal(finalDebt.data().remaining, 0);
    assert.equal(finalDebt.data().status, 'paid');
    await assert.rejects(record({
      orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'shared-debt-1',
      paymentId: 'shared-payment-3', idempotencyKey: 'shared-payment-key-3',
      amount: 1, method: 'Espèces'
    }), error => error.code === 'functions/failed-precondition');
  });

  it('enforces seller permissions in both stores for shared repayments and transfer receipts', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('seller-transfer-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'seller-transfer-product', quantity: 8
    });
    await org.collection('stores').doc('store-b').collection('products').doc('seller-transfer-product').set({
      organizationId: orgId, storeId: 'store-b', productId: 'seller-transfer-product', quantity: 0
    });
    await org.collection('stores').doc('store-a').collection('debts').doc('seller-shared-debt').set({
      id: 'seller-shared-debt', organizationId: orgId, storeId: 'store-a',
      clientId: 'seller-shared-client', amount: 5000, paidAmount: 0, remaining: 5000, status: 'unpaid'
    });
    await login(ownerUid);
    await callable('createStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: 'seller-receipt-transfer', idempotencyKey: 'seller-receipt-transfer-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'seller-transfer-product', quantity: 3
    });
    await callable('dispatchStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: 'seller-receipt-transfer', idempotencyKey: 'seller-receipt-transfer-key'
    });

    await login(sellerBUid);
    await assert.rejects(
      callable('receiveStockTransfer')({
        orgId, toStoreId: 'store-b', transferId: 'seller-receipt-transfer', idempotencyKey: 'seller-receipt-denied',
        acceptedQuantity: 3, refusedQuantity: 0, damagedQuantity: 0
      }),
      error => error.code === 'functions/permission-denied'
    );
    await assert.rejects(
      callable('recordSharedDebtPayment')({
        orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'seller-shared-debt',
        paymentId: 'seller-payment-denied', idempotencyKey: 'seller-payment-denied-key',
        amount: 1000, method: 'Espèces'
      }),
      error => error.code === 'functions/permission-denied'
    );

    await login(sellerAUid);
    const received = await callable('receiveStockTransfer')({
      orgId, toStoreId: 'store-b', transferId: 'seller-receipt-transfer', idempotencyKey: 'seller-receipt-authorized',
      acceptedQuantity: 3, refusedQuantity: 0, damagedQuantity: 0
    });
    assert.equal(received.data.ok, true);
    const payment = await callable('recordSharedDebtPayment')({
      orgId, storeId: 'store-b', debtStoreId: 'store-a', debtId: 'seller-shared-debt',
      paymentId: 'seller-payment-authorized', idempotencyKey: 'seller-payment-authorized-key',
      amount: 1000, method: 'Espèces'
    });
    assert.equal(payment.data.ok, true);
    const debt = await org.collection('stores').doc('store-a').collection('debts').doc('seller-shared-debt').get();
    assert.equal(debt.data().paidAmount, 1000);
    const product = await org.collection('stores').doc('store-b').collection('products').doc('seller-transfer-product').get();
    assert.equal(product.data().quantity, 3);
  });

  it('creates stores through the trusted callable, reconciles the count and enforces the five-store cap', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    const stores = org.collection('stores');
    const activeStores = await stores.where('status', '==', 'active').get();
    await org.update({ storeCount: activeStores.size });

    await login(ownerUid);
    const createStore = callable('createOrganizationStore');
    const subscriptionRef = adminDb.collection('merchantSubscriptions').doc(ownerUid);
    await subscriptionRef.update({ multiStoreEnabled: false });
    await assert.rejects(createStore({ orgId, name: 'Magasin sans droit' }),
      error => error.code === 'functions/permission-denied');
    assert.equal((await stores.where('status', '==', 'active').get()).size, activeStores.size);
    await subscriptionRef.update({ multiStoreEnabled: true });
    const created = await createStore({ orgId, name: 'Boutique supplémentaire' });
    assert.equal(created.data.ok, true);
    assert.equal(created.data.storeCount, activeStores.size + 1);
    const createdDoc = await stores.doc(created.data.storeId).get();
    assert.equal(createdDoc.data().name, 'Boutique supplémentaire');
    assert.equal(createdDoc.data().status, 'active');

    const current = await stores.where('status', '==', 'active').get();
    await org.update({ storeCount: current.size });
    for (let i = current.size; i < 5; i++) {
      await stores.doc('cap-store-' + i).set({ name: 'Magasin ' + i, status: 'active' });
    }
    await org.update({ storeCount: 5 });
    await assert.rejects(createStore({ orgId, name: 'Sixième magasin' }),
      error => error.code === 'functions/resource-exhausted');
    assert.equal((await stores.where('status', '==', 'active').get()).size, 5);

    await login(sellerAUid);
    await assert.rejects(createStore({ orgId, name: 'Magasin vendeur' }),
      error => error.code === 'functions/permission-denied');
    assert.equal((await stores.where('status', '==', 'active').get()).size, 5);  });

  it('blocks task operations when the owner subscription is expired', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() - 1000)
    });
    const expiredStore = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    const expiredProduct = expiredStore.collection('products').doc('expired-subscription-product');
    await expiredProduct.set({
      organizationId: orgId, storeId: 'store-a', productId: 'expired-subscription-product',
      name: 'Produit test abonnement expiré', quantity: 3, salePrice: 1000, purchasePrice: 700
    });
    await login(sellerAUid);
    await assert.rejects(
      callable('recordStoreSale')({
        orgId, storeId: 'store-a', saleId: 'expired-subscription-sale',
        idempotencyKey: 'expired-subscription-sale-key',
        productId: 'expired-subscription-product', quantity: 1,
        method: 'Espèces', cashAmount: 1000, mobileAmount: 0
      }),
      error => error.code === 'functions/permission-denied'
    );
    assert.equal((await expiredProduct.get()).data().quantity, 3,
      'Un vendeur ne peut pas diminuer le stock après expiration de l’abonnement du patron.');
    assert.equal((await expiredStore.collection('sales').doc('expired-subscription-sale').get()).exists, false);
    await expiredProduct.delete();
    await login(ownerUid);
    await assert.rejects(
      callable('createPatronTask')({
        orgId, storeId: 'store-a', orderId: 'expired-order',
        idempotencyKey: 'expired-create-key', assignedSellerUid: sellerAUid,
        title: 'Ne doit pas être créée'
      }),
      error => error.code === 'functions/permission-denied'
    );
    await assert.rejects(
      callable('getPatronDashboard')({ orgId }),
      error => error.code === 'functions/permission-denied'
    );
  });

  it('blocks the patron dashboard when the organization is inactive even if the subscription is active', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid',
      paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
    });
    await adminDb.collection('organizations').doc(orgId).update({ status: 'suspended' });
    await login(ownerUid);
    await assert.rejects(
      callable('getPatronDashboard')({ orgId }),
      error => error.code === 'functions/permission-denied'
    );
    // Restaurer l'organisation pour ne pas contaminer les tests d'intégration suivants.
    await adminDb.collection('organizations').doc(orgId).update({ status: 'active' });
  });

  it('consolidates active stores only and excludes archived store figures', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({ uid: ownerUid, status: 'paid', paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000) });
    const org = adminDb.collection('organizations').doc(orgId);
    // Isoler ce scénario des magasins ajoutés par le test du plafond à cinq.
    const existingStores = await org.collection('stores').get();
    const cleanup = adminDb.batch();
    for (const storeDoc of existingStores.docs) {
      if (!['store-a', 'store-b'].includes(storeDoc.id)) cleanup.delete(storeDoc.ref);
    }
    await cleanup.commit();
    const existingMembers = await org.collection('members').get();
    const memberCleanup = adminDb.batch();
    for (const memberDoc of existingMembers.docs) {
      if (![sellerAUid, sellerBUid].includes(memberDoc.id)) memberCleanup.delete(memberDoc.ref);
    }
    await memberCleanup.commit();
    // Nettoyer aussi les dettes laissées par les tests précédents dans les magasins conservés.
    for (const storeId of ['store-a', 'store-b']) {
      const oldDebts = await org.collection('stores').doc(storeId).collection('debts').get();
      const debtCleanup = adminDb.batch();
      for (const debtDoc of oldDebts.docs) debtCleanup.delete(debtDoc.ref);
      await debtCleanup.commit();
    }
    await org.collection('stores').doc('store-a').set({ name: 'Boutique A', status: 'active' });
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-archived').set({ name: 'Ancien magasin', status: 'archived' });
    await org.collection('stores').doc('store-a').collection('sales').doc('sale-a').set({ total: 12000 });
    await org.collection('stores').doc('store-b').collection('sales').doc('sale-b').set({ total: 8000 });
    await org.collection('stores').doc('store-archived').collection('sales').doc('sale-old').set({ total: 99000 });
    await org.collection('stores').doc('store-a').collection('debts').doc('debt-open').set({ remaining: 3000, status: 'partial' });
    await org.collection('stores').doc('store-a').collection('debts').doc('debt-cancelled').set({ remaining: 8000, status: 'cancelled', cancelledAt: Timestamp.fromMillis(Date.now()) });
    await org.collection('members').doc(sellerAUid).set({
      role: 'seller', status: 'active', firstName: 'Aïssatou', lastName: 'Bah',
      storeIds: ['store-a'], online: true, lastSeenAt: Timestamp.fromMillis(Date.now())
    });
    await org.collection('members').doc(sellerBUid).set({
      role: 'seller', status: 'active', firstName: 'Mamadou', lastName: 'Camara',
      storeIds: ['store-b'], online: true, lastSeenAt: Timestamp.fromMillis(Date.now() - 240000)
    });
    await login(ownerUid);
    const dashboard = await callable('getPatronDashboard')({ orgId });
    assert.deepEqual(dashboard.data.stores.map(store => store.storeId).sort(), ['store-a', 'store-b']);
    assert.equal(dashboard.data.totals.salesCount, 2);
    assert.equal(dashboard.data.totals.salesTotal, 20000);
    assert.equal(dashboard.data.totals.debtCount, 1);
    assert.equal(dashboard.data.totals.debtRemaining, 3000);
    assert.equal(dashboard.data.sellerTotals.total, 2);
    assert.equal(dashboard.data.sellerTotals.active, 2);
    assert.equal(dashboard.data.sellerTotals.online, 1);
    const onlineSeller = dashboard.data.sellers.find(seller => seller.uid === sellerAUid);
    const offlineSeller = dashboard.data.sellers.find(seller => seller.uid === sellerBUid);
    assert.equal(onlineSeller.firstName, 'Aïssatou');
    assert.equal(onlineSeller.lastName, 'Bah');
    assert.equal(onlineSeller.online, true);
    assert.deepEqual(onlineSeller.storeIds, ['store-a']);
    assert.equal(offlineSeller.online, false);
    assert.deepEqual(offlineSeller.storeIds, ['store-b']);
  });


  it('previews legacy migration without changing source or destination data', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({ uid: ownerUid, status: 'paid', paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000) });
    const org = adminDb.collection('organizations').doc(orgId);
    const legacyRef = adminDb.collection('users').doc(ownerUid).collection('comptivaData').doc('main');
    await legacyRef.set({ db: {
      clients: [{ id: 'legacy-client', name: 'Client historique' }],
      sales: [], debts: [], payments: [], purchases: [], expenses: [],
      products: [{ id: 'legacy-product', name: 'Produit historique' }]
    } });
    await login(ownerUid);
    const preview = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
    assert.equal(preview.data.status, 'preview_ready');
    assert.equal(preview.data.writable, false);
    assert.equal(preview.data.tables.clients.count, 1);
    assert.equal(preview.data.tables.products.count, 1);
    assert.equal((await legacyRef.get()).data().db.clients.length, 1);
    assert.equal((await org.collection('stores').doc('store-a').collection('clients').doc('legacy-client').get()).exists, false);
    await org.collection('stores').doc('store-a').collection('clients').doc('legacy-client').set({ id: 'legacy-client' });
    const blocked = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
    assert.equal(blocked.data.status, 'blocked');
    assert.ok(blocked.data.blockers.includes('clients:destination_id_collisions'));

    // Les tableaux facultatifs absents sont valides dans le schéma historique.
    await org.collection('stores').doc('store-a').collection('clients').doc('legacy-client').delete();
    await legacyRef.set({ db: {
      clients: [{ id: 'legacy-client-2', name: 'Client historique 2' }],
      sales: [], debts: []
    } });
    const minimal = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
    assert.equal(minimal.data.status, 'preview_ready');
    for (const table of ['payments', 'customerCredits', 'purchases', 'expenses', 'products']) {
      assert.equal(minimal.data.tables[table].count, 0);
      assert.equal(minimal.data.tables[table].invalidRows, 0);
    }

    // Le profil doit respecter le même contrat que le validateur de restauration.
    await legacyRef.set({ db: {
      clients: [{ id: 'profile-client' }], sales: [], debts: [], profile: []
    } });
    const invalidProfile = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
    assert.equal(invalidProfile.data.status, 'blocked');
    assert.ok(invalidProfile.data.blockers.includes('profile:invalid_shape'));

    // Un profil déjà présent dans le magasin cible doit bloquer la migration.
    await legacyRef.set({ db: {
      clients: [{ id: 'profile-collision-client' }], sales: [], debts: [],
      profile: { name: 'Boutique historique' }
    } });
    const storeRef = org.collection('stores').doc('store-a');
    await storeRef.collection('settings').doc('profile').set({ name: 'Profil déjà configuré' });
    const profileCollision = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
    assert.equal(profileCollision.data.status, 'blocked');
    assert.ok(profileCollision.data.blockers.includes('profile:destination_collision'));
    assert.equal((await legacyRef.get()).data().db.profile.name, 'Boutique historique');
    await storeRef.collection('settings').doc('profile').delete();

    // Un historique financier complet et cohérent doit rester éligible à la prévisualisation.
    // La vérification ne doit jamais copier les lignes dans le magasin cible.
    await legacyRef.set({ db: {
      clients: [{ id: 'valid-client', name: 'Client valide' }],
      products: [{ id: 'valid-product', name: 'Produit valide', quantity: 8, purchasePrice: 40, salePrice: 60, alertAt: 2 }],
      sales: [
        { id: 'valid-credit-sale', saleType: 'credit', clientId: 'valid-client',
          stockProductId: 'valid-product', total: 100, quantity: 2, unitPrice: 50,
          paidAmount: 0, creditAmount: 100, date: '2026-12-01' },
        // Ancien enregistrement sans saleType : le reliquat payé doit être calculé depuis creditAmount.
        { id: 'legacy-partial-credit-sale', clientId: 'valid-client', stockProductId: 'valid-product',
          total: 100, quantity: 2, unitPrice: 50, creditAmount: 40, date: '2026-12-01' }
      ],
      debts: [{ id: 'valid-debt', clientId: 'valid-client', saleId: 'valid-credit-sale',
        amount: 100, date: '2026-12-01', due: '2026-12-15' }],
      payments: [{ id: 'valid-payment', debtId: 'valid-debt', amount: 25,
        date: '2026-12-02', method: 'Orange Money' }],
      customerCredits: [
        { id: 'valid-credit-issued', clientId: 'valid-client', type: 'issued', amount: 20,
          currency: 'GNF', sourcePaymentId: 'valid-payment', sourceDebtId: 'valid-debt' },
        { id: 'valid-credit-applied', clientId: 'valid-client', type: 'applied', amount: 5,
          currency: 'GNF', sourceCreditId: 'valid-credit-issued', debtId: 'valid-debt', paymentId: 'valid-payment' }
      ],
      purchases: [{ id: 'valid-purchase', productId: 'valid-product', quantity: 2,
        amount: 80, date: '2026-12-01', method: 'Espèces' }],
      expenses: [{ id: 'valid-expense', amount: 15, date: '2026-12-02', method: 'Mobile Money' }]
    } });
    const validPreview = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
    assert.equal(validPreview.data.status, 'preview_ready');
    assert.deepEqual(validPreview.data.blockers, []);
    assert.equal(validPreview.data.writable, false);
    for (const table of ['clients', 'sales', 'debts', 'payments', 'customerCredits', 'purchases', 'expenses', 'products']) {
      assert.equal(validPreview.data.tables[table].count, table === 'sales' ? 2 : table === 'customerCredits' ? 2 : 1, table);      assert.equal(validPreview.data.tables[table].invalidRows, 0, table);
      assert.equal(validPreview.data.tables[table].collisions, 0, table);
    }
    assert.equal((await legacyRef.get()).data().db.sales.length, 2);
    assert.equal((await org.collection('stores').doc('store-a').collection('customerCredits').doc('valid-credit-issued').get()).exists, false);
    assert.equal((await org.collection('stores').doc('store-a').collection('sales').doc('valid-credit-sale').get()).exists, false);
    assert.equal((await org.collection('stores').doc('store-a').collection('sales').doc('legacy-partial-credit-sale').get()).exists, false);

    // Les liens financiers cassés doivent bloquer la migration avant toute écriture.
    const invalidCases = [
      {
        db: { clients: [{ id: 'client-ok' }], sales: [{ id: 'sale-x', saleType: 'credit', clientId: 'missing-client', total: 100, creditAmount: 100 }], debts: [] },
        blocker: 'financial:credit_sale_client_required'
      },
      {
        db: { clients: [{ id: 'client-ok' }], sales: [], debts: [{ id: 'debt-x', clientId: 'missing-client', amount: 100, date: '2026-12-01' }] },
        blocker: 'financial:debt_client_reference_invalid'
      },
      {
        db: { clients: [{ id: 'client-ok' }], sales: [], debts: [], payments: [{ id: 'payment-x', debtId: 'missing-debt', amount: 20, date: '2026-12-01' }] },
        blocker: 'financial:payment_debt_reference_invalid'
      },
      {
        db: { clients: [{ id: 'client-ok' }], sales: [], debts: [],
          customerCredits: [{ id: 'credit-x', clientId: 'missing-client', type: 'issued', amount: 20, currency: 'GNF' }] },
        blocker: 'financial:customer_credit_client_reference_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }],
          sales: [{ id: 'sale-client-type', saleType: 'paid', clientId: 0,
            total: 100, quantity: 2, unitPrice: 50, date: '2026-12-01' }],
          debts: []
        },
        blocker: 'financial:sale_client_reference_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], products: [],
          sales: [{ id: 'sale-product-type', saleType: 'paid', clientId: 'client-ok',
            stockProductId: 0, total: 100, quantity: 2, unitPrice: 50, date: '2026-12-01' }],
          debts: []
        },
        blocker: 'financial:sale_product_reference_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [],
          debts: [{ id: 'debt-sale-type', clientId: 'client-ok', saleId: 0,
            amount: 100, date: '2026-12-01' }]
        },
        blocker: 'financial:debt_sale_reference_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [], debts: [],
          purchases: [{ id: 'purchase-product-type', productId: 0,
            amount: 100, date: '2026-12-01' }]
        },
        blocker: 'financial:purchase_product_reference_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }],
          sales: [{ id: 'sale-x', saleType: 'credit', clientId: 'client-ok', total: 100, creditAmount: 100 }],
          debts: [{ id: 'debt-x', clientId: 'client-ok', saleId: 'sale-x', amount: 90, date: '2026-12-01' }]
        },
        blocker: 'financial:debt_sale_reference_invalid'
      }
    ];
    for (const scenario of invalidCases) {
      await legacyRef.set({ db: { sales: [], debts: [], ...scenario.db } });
      const invalid = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
      assert.equal(invalid.data.status, 'blocked');
      assert.ok(invalid.data.blockers.includes(scenario.blocker), scenario.blocker);
      assert.equal(invalid.data.writable, false);
    }
    assert.equal((await org.collection('stores').doc('store-a').collection('clients').doc('client-ok').get()).exists, false);

    // Les contrôles renforcés doivent également bloquer les incohérences de calcul,
    // les remboursements cumulés excessifs et les lignes financières invalides.
    const extendedInvalidCases = [
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [{
            id: 'sale-string-total', saleType: 'paid', clientId: 'client-ok',
            total: '100', quantity: 2, unitPrice: 50, date: '2026-12-01'
          }], debts: []
        },
        blocker: 'financial:sale_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [{
            id: 'sale-string-paid', saleType: 'paid', clientId: 'client-ok',
            total: 100, quantity: 2, unitPrice: 50, paidAmount: '100',
            creditAmount: 0, date: '2026-12-01'
          }], debts: []
        },
        blocker: 'financial:sale_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [],
          debts: [{ id: 'debt-ok', clientId: 'client-ok', amount: 100, date: '2026-11-30' }],
          payments: [{ id: 'payment-string-amount', debtId: 'debt-ok',
            amount: '20', date: '2026-12-01', method: 'Espèces' }]
        },
        blocker: 'financial:payment_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }],
          sales: [{ id: 'sale-math', saleType: 'paid', clientId: 'client-ok',
            total: 200, quantity: 2, unitPrice: 90, date: '2026-12-01' }],
          debts: []
        },
        blocker: 'financial:sale_amounts_inconsistent'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [],
          debts: [{ id: 'debt-overpaid', clientId: 'client-ok', amount: 100, date: '2026-11-30' }],
          payments: [
            { id: 'payment-over-1', debtId: 'debt-overpaid', amount: 60, date: '2026-12-01', method: 'Espèces' },
            { id: 'payment-over-2', debtId: 'debt-overpaid', amount: 60, date: '2026-12-02', method: 'Orange Money' }
          ]
        },
        blocker: 'financial:payments_exceed_debt'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [], debts: [],
          purchases: [{ id: 'purchase-zero', amount: 0, date: '2026-12-01', method: 'Espèces' }]
        },
        blocker: 'financial:purchase_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [], debts: [],
          expenses: [{ id: 'expense-method', amount: 500, date: '2026-12-01', method: 'Crypto' }]
        },
        blocker: 'financial:expense_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [],
          debts: [{ id: 'debt-invalid-due', clientId: 'client-ok',
            amount: 100, date: '2026-12-02', due: '2026-12-01' }]
        },
        blocker: 'financial:debt_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [],
          debts: [{ id: 'debt-ok', clientId: 'client-ok', amount: 100, date: '2026-12-01' }],
          payments: [{ id: 'payment-invalid-method', debtId: 'debt-ok',
            amount: 20, date: '2026-12-02', method: 'Crypto' }]
        },
        blocker: 'financial:payment_method_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [], debts: [],
          purchases: [{ id: 'purchase-invalid-quantity', amount: 100,
            quantity: 0.001, date: '2026-12-01', method: 'Espèces' }]
        },
        blocker: 'financial:purchase_amount_or_date_invalid'
      },
      {
        db: {
          clients: [{ id: 'client-ok' }], sales: [], debts: [],
          products: [{ id: 'product-negative-stock', quantity: -2, purchasePrice: 100, salePrice: 150 }]
        },
        blocker: 'financial:product_numeric_field_invalid'
      }
    ];
    for (const scenario of extendedInvalidCases) {
      await legacyRef.set({ db: { sales: [], debts: [], ...scenario.db } });
      const invalid = await callable('previewLegacyDataMigration')({ orgId, storeId: 'store-a' });
      assert.equal(invalid.data.status, 'blocked');
      assert.ok(invalid.data.blockers.includes(scenario.blocker), scenario.blocker);
      assert.equal(invalid.data.writable, false);
    }
    assert.equal((await legacyRef.get()).exists, true);
    assert.equal((await org.collection('stores').doc('store-a').collection('clients').doc('client-ok').get()).exists, false);
  });


  it('copies legacy records in resumable chunks only after explicit confirmation and preserves the source', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid', paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
    });
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('migration-store').set({ name: 'Magasin migration', status: 'active' });
    const legacyRef = adminDb.collection('users').doc(ownerUid).collection('comptivaData').doc('main');
    const clients = Array.from({ length: 205 }, (_, i) => ({
      id: 'migration-client-' + String(i).padStart(3, '0'), name: 'Client ' + i
    }));
    await legacyRef.set({ db: {
      clients, sales: [], debts: [],
      customerCredits: [{ id: 'migration-credit-issued', clientId: 'migration-client-001',
        type: 'issued', amount: 500, currency: 'GNF' }],
      profile: { name: 'Boutique historique', phone: '+224620000000', address: 'Conakry', updatedAt: '2026-12-01T10:00:00.000Z' }
    } });
    await login(ownerUid);
    const migrate = callable('migrateLegacyData');
    await assert.rejects(
      migrate({ orgId, storeId: 'migration-store' }),
      error => error.code === 'functions/invalid-argument'
    );    const first = await migrate({ orgId, storeId: 'migration-store', confirm: true });
    assert.equal(first.data.status, 'in_progress');
    assert.equal(first.data.migrated, 200);
    assert.equal(first.data.remaining, 7);
    const target = org.collection('stores').doc('migration-store');
    assert.equal((await target.collection('clients').get()).size, 200);
    assert.equal((await target.collection('migrationJobs').doc('legacy-main-v1').get()).data().cursor, 200);
    assert.equal((await adminDb.collection('merchantSubscriptions').doc(ownerUid).get()).data().legacyMigrationStatus, undefined);
    assert.equal((await legacyRef.get()).data().db.clients.length, 205);

    const second = await migrate({ orgId, storeId: 'migration-store', confirm: true });
    assert.equal(second.data.status, 'completed');
    assert.equal(second.data.migrated, 207);
    const migratedSubscription = (await adminDb.collection('merchantSubscriptions').doc(ownerUid).get()).data();
    assert.equal(migratedSubscription.legacyMigrationStatus, 'completed');
    assert.equal(migratedSubscription.legacyMigrationJobId, 'legacy-main-v1');
    assert.ok(migratedSubscription.legacyMigrationCompletedAt);
    assert.equal((await target.collection('clients').get()).size, 205);
    const migratedCredit = await target.collection('customerCredits').doc('migration-credit-issued').get();
    assert.equal(migratedCredit.exists, true);
    assert.equal(migratedCredit.data().clientId, 'migration-client-001');
    assert.equal(migratedCredit.data().amount, 500);
    const copied = await target.collection('clients').doc('migration-client-204').get();
    assert.equal(copied.data().name, 'Client 204');
    assert.equal(copied.data().organizationId, orgId);
    assert.equal(copied.data().storeId, 'migration-store');
    assert.equal(copied.data().legacyMigrationId, 'legacy-main-v1');
    const migratedProfile = await target.collection('settings').doc('profile').get();
    assert.equal(migratedProfile.exists, true);
    assert.equal(migratedProfile.data().name, 'Boutique historique');
    assert.equal(migratedProfile.data().phone, '+224620000000');
    assert.equal((await legacyRef.get()).data().db.clients.length, 205);

    // Après la bascule atomique, le navigateur ne peut plus réécrire le snapshot legacy.
    await assert.rejects(
      setDoc(doc(clientDb, 'users', ownerUid, 'comptivaData', 'main'), {
        db: { clients: [{ id: 'legacy-client-overwrite', name: 'Écriture interdite' }] }
      }),
      error => error.code === 'permission-denied'
    );
    assert.equal((await legacyRef.get()).data().db.clients.length, 205);

    const replay = await migrate({ orgId, storeId: 'migration-store', confirm: true });
    assert.equal(replay.data.status, 'completed');
    assert.equal(replay.data.alreadyCompleted, true);
    assert.equal((await target.collection('clients').get()).size, 205);
  });

  it('refuses to resume when the legacy source changes after a committed chunk', async () => {
    await adminDb.collection('merchantSubscriptions').doc(ownerUid).set({
      uid: ownerUid, status: 'paid', paidUntil: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
    });
    const org = adminDb.collection('organizations').doc(orgId);
    const storeId = 'migration-source-change';
    await org.collection('stores').doc(storeId).set({ name: 'Magasin source modifiée', status: 'active' });
    const legacyRef = adminDb.collection('users').doc(ownerUid).collection('comptivaData').doc('main');
    const clients = Array.from({ length: 205 }, (_, i) => ({
      id: 'changed-source-client-' + String(i).padStart(3, '0'), name: 'Client ' + i
    }));
    await legacyRef.set({ db: { clients, sales: [], debts: [] } });
    await login(ownerUid);
    const migrate = callable('migrateLegacyData');
    const first = await migrate({ orgId, storeId, confirm: true });
    assert.equal(first.data.status, 'in_progress');
    assert.equal(first.data.migrated, 200);

    await legacyRef.set({ db: {
      clients: clients.map((client, index) => index === 0 ? { ...client, name: 'Source modifiée' } : client),
      sales: [], debts: []
    } });
    await assert.rejects(
      migrate({ orgId, storeId, confirm: true }),
      error => error.code === 'functions/failed-precondition'
    );
    const target = org.collection('stores').doc(storeId);
    assert.equal((await target.collection('clients').get()).size, 200);
    assert.equal((await target.collection('migrationJobs').doc('legacy-main-v1').get()).data().cursor, 200);
    assert.equal((await legacyRef.get()).data().db.clients[0].name, 'Source modifiée');
  });

  it('stores merchant payment requests centrally and never activates a subscription from a reference', async () => {
    const paymentConfigRef = adminDb.doc('systemConfig/paymentProviders');
    await login(trialUid);
    const submit = callable('submitMerchantPaymentRequest');
    const payload = {
      business: 'Boutique test', phone: '+224600000000',
      reference: 'OM-TEST-2026-001', method: 'Orange Money', amount: 1
    };
    await assert.rejects(
      submit(payload),
      error => error.code === 'functions/failed-precondition'
    );
    assert.equal((await adminDb.collection('merchantPaymentRequests').where('merchantUid', '==', trialUid).get()).size, 0);

    // Emulator fixture: only a server-controlled, project-bound config enables a provider.
    await paymentConfigRef.set({
      projectId: 'demo-comptiva-patron-tasks',
      environment: 'test',
      providers: {
        orange_money: { enabled: true, number: '+224620000000', beneficiaryName: 'COMPTIVA TEST' },
        mtn_momo: { enabled: true, number: '+224660000000', beneficiaryName: 'COMPTIVA TEST' }
      }
    });
    await adminDb.collection('merchantSubscriptions').doc(trialUid).set({
      uid: trialUid, status: 'trial', trialStart: Timestamp.fromMillis(Date.now()),
      trialEnd: Timestamp.fromMillis(Date.now() + 14 * 24 * 60 * 60 * 1000)
    });
    await login(trialUid);
    const first = await submit(payload);
    assert.equal(first.data.ok, true);
    assert.equal(first.data.duplicate, false);
    assert.equal(first.data.status, 'pending_manual_verification');
    assert.equal(first.data.paymentConfirmed, false);

    const duplicate = await submit(payload);
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(duplicate.data.requestId, first.data.requestId);

    // Les références sont normalisées : une variation de casse ne crée pas
    // une deuxième demande pour le même commerçant.
    const caseVariant = await submit({ ...payload, reference: 'om-test-2026-001' });
    assert.equal(caseVariant.data.duplicate, true);
    assert.equal(caseVariant.data.requestId, first.data.requestId);

    // Le montant fourni par le navigateur ne peut pas modifier le forfait,
    // et un moyen de paiement inconnu est rejeté côté serveur.
    await assert.rejects(
      submit({ ...payload, reference: 'INVALID-METHOD-001', method: 'Crypto' }),
      error => error.code === 'functions/invalid-argument'
    );
    await assert.rejects(
      submit({ ...payload, reference: 'UNCONFIGURED-METHOD-001', method: 'Virement' }),
      error => error.code === 'functions/failed-precondition'
    );

    const ownList = await callable('getMerchantPaymentRequests')({});
    assert.equal(ownList.data.requests.length, 1);
    assert.equal(ownList.data.requests[0].merchantUid, trialUid);
    assert.equal(ownList.data.requests[0].amount, 75000);
    assert.equal(ownList.data.requests[0].paymentConfirmed, false);

    await login(sellerAUid);
    await assert.rejects(
      callable('getMerchantPaymentRequests')({}),
      error => error.code === 'functions/failed-precondition'
    );
    await assert.rejects(
      callable('reviewMerchantPaymentRequest')({
        requestId: first.data.requestId, decision: 'verify_with_provider', note: ''
      }),
      error => error.code === 'functions/permission-denied'
    );

    await login(creatorUid);
    const creatorList = await callable('getMerchantPaymentRequests')({});
    assert.equal(creatorList.data.requests.some(item => item.id === first.data.requestId), true);
    const review = await callable('reviewMerchantPaymentRequest')({
      requestId: first.data.requestId, decision: 'verify_with_provider',
      note: 'À confirmer auprès du prestataire.'
    });
    assert.equal(review.data.status, 'awaiting_provider_confirmation');
    assert.equal(review.data.paymentConfirmed, false);
    assert.equal(review.data.subscriptionActivated, false);

    const requestDoc = await adminDb.collection('merchantPaymentRequests').doc(first.data.requestId).get();
    assert.equal(requestDoc.data().status, 'awaiting_provider_confirmation');
    assert.equal(requestDoc.data().paymentConfirmed, false);
    const subscription = await adminDb.collection('merchantSubscriptions').doc(trialUid).get();
    assert.equal(subscription.data().status, 'trial');
    assert.equal(subscription.data().paidUntil, undefined);
    assert.equal(subscription.data().paymentRequestId, undefined);
  });



  it('creates supplier orders, records server-side decisions and applies partial receipts atomically to stock', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    await store.set({ name: 'Boutique A', status: 'active', currencyMode: 'GNF_AND_XOF' }, { merge: true });
    const productRef = store.collection('products').doc('supplier-rice');
    const oilRef = store.collection('products').doc('supplier-oil');
    await productRef.set({
      organizationId:orgId, storeId:'store-a', productId:'supplier-rice',
      name:'Riz 25 kg', quantity:4, salePrice:180000, purchasePrice:150000
    });
    await oilRef.set({
      organizationId:orgId, storeId:'store-a', productId:'supplier-oil',
      name:'Huile 5 L', quantity:1, salePrice:95000, purchasePrice:70000
    });
    await login(ownerUid);
    const orderPayload = {
      orgId, storeId:'store-a', orderId:'supplier-order-it-001',
      idempotencyKey:'supplier-order-create-key-001', supplierName:'Fournisseur test',
      supplierPhone:'+224600000001', notes:'Livraison en deux fois', currency:'XOF',
      lines:[{productId:'supplier-rice',quantity:5,unitCost:140000},{productId:'supplier-oil',quantity:2,unitCost:70000}]
    };
    const created = await callable('createSupplierOrder')(orderPayload);
    assert.equal(created.data.status,'submitted');
    let product = (await productRef.get()).data();
    assert.equal(product.quantity,4,'la création ne modifie pas le stock');
    assert.equal((await oilRef.get()).data().quantity,1,'la création ne modifie aucun stock');
    const accepted = await callable('transitionSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,
      transitionId:'supplier-transition-accept-001',
      idempotencyKey:'supplier-transition-key-accept-001',status:'supplier_accepted'
    });
    assert.equal(accepted.data.status,'supplier_accepted');

    const firstReceipt = await callable('receiveSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,
      receiptId:'supplier-receipt-it-001',idempotencyKey:'supplier-receipt-key-001',
      receivedLines:[{productId:'supplier-rice',quantity:2}]
    });
    assert.equal(firstReceipt.data.status,'partially_received');
    product = (await productRef.get()).data();
    assert.equal(product.quantity,6,'la réception partielle ajoute uniquement les unités reçues');
    let order = (await adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId).get()).data();
    assert.equal(order.lines[0].receivedQuantity,2);
    assert.equal(order.status,'partially_received');
    // Si la réponse réseau initiale est perdue, rejouer exactement la même
    // réception doit confirmer l'opération existante sans ajouter une seconde fois le stock.
    const replayReceipt = await callable('receiveSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,
      receiptId:'supplier-receipt-it-001',idempotencyKey:'supplier-receipt-key-001',
      receivedLines:[{productId:'supplier-rice',quantity:2}]
    });
    assert.equal(replayReceipt.data.alreadyApplied,true);
    assert.equal(replayReceipt.data.status,'partially_received');
    assert.equal((await productRef.get()).data().quantity,6,'une répétition identique ne doit pas doubler le stock');
    assert.equal((await store.collection('purchases').where('supplierReceiptId','==','supplier-receipt-it-001').get()).size,1);
    const firstPurchase=(await store.collection('purchases').doc('supplier_supplier-receipt-it-001_supplier-rice').get()).data();
    assert.equal(firstPurchase.currency,'XOF');
    const firstPurchaseLedger=(await adminDb.doc('organizations/'+orgId+'/financialLedger/purchase_supplier-receipt-it-001_supplier-rice').get()).data();
    assert.equal(firstPurchaseLedger.operationType,'purchase');
    assert.equal(firstPurchaseLedger.direction,'outflow');
    assert.equal(firstPurchaseLedger.amount,280000);
    assert.equal(firstPurchaseLedger.currency,'XOF');
    const firstPurchaseLedgerRef=adminDb.doc('organizations/'+orgId+'/financialLedger/purchase_supplier-receipt-it-001_supplier-rice');
    await firstPurchaseLedgerRef.update({ amount: 1 });
    await assert.rejects(callable('receiveSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,receiptId:'supplier-receipt-it-001',
      idempotencyKey:'supplier-receipt-key-001',receivedLines:[{productId:'supplier-rice',quantity:2}]
    }), error=>error.code==='functions/data-loss');
    await firstPurchaseLedgerRef.set(firstPurchaseLedger);

    await assert.rejects(callable('receiveSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,
      receiptId:'supplier-receipt-over-001',idempotencyKey:'supplier-receipt-over-key-001',
      receivedLines:[{productId:'supplier-rice',quantity:4}]
    }), error=>error.code==='functions/failed-precondition');

    const finalReceipt = await callable('receiveSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,
      receiptId:'supplier-receipt-it-002',idempotencyKey:'supplier-receipt-key-002',
      receivedLines:[{productId:'supplier-rice',quantity:3}]
    });
    assert.equal(finalReceipt.data.status,'partially_received','la commande reste partielle tant que la seconde ligne n’est pas reçue');
    product = (await productRef.get()).data();
    assert.equal(product.quantity,9,'le solde reçu est ajouté une seule fois');
    order = (await adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId).get()).data();
    assert.equal(order.lines[0].receivedQuantity,5);
    assert.equal(order.lines[1].receivedQuantity,0);
    assert.equal(order.status,'partially_received','une ligne non reçue empêche de clore la commande');
    const lastReceipt = await callable('receiveSupplierOrder')({
      orgId,storeId:'store-a',orderId:orderPayload.orderId,
      receiptId:'supplier-receipt-it-003',idempotencyKey:'supplier-receipt-key-003',
      receivedLines:[{productId:'supplier-oil',quantity:2}]
    });
    assert.equal(lastReceipt.data.status,'received');
    assert.equal((await oilRef.get()).data().quantity,3);
    order = (await adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId).get()).data();
    assert.equal(order.lines[1].receivedQuantity,2);
    assert.equal(order.status,'received');
    assert.equal((await store.collection('purchases').where('supplierOrderId','==',orderPayload.orderId).get()).size,3);
    assert.equal((await adminDb.doc('organizations/'+orgId+'/stockMovements/supplier_receipt_supplier-receipt-it-001_supplier-rice').get()).exists,true);

    const dashboard = await callable('getPatronDashboard')({orgId});
    assert.equal(dashboard.data.supplierOrders.some(o=>o.id===orderPayload.orderId),true,
      'le tableau patron renvoie la commande fournisseur et son statut');
    assert.equal(dashboard.data.supplierOrders.find(o=>o.id===orderPayload.orderId).status,'received');

    const refusedOrderId='supplier-order-refused-001';
    await callable('createSupplierOrder')({
      orgId,storeId:'store-a',orderId:refusedOrderId,idempotencyKey:'supplier-order-refused-create-key',
      supplierName:'Fournisseur refus test',
      lines:[{productId:'supplier-oil',quantity:1,unitCost:70000}]
    });
    const refused = await callable('transitionSupplierOrder')({
      orgId,storeId:'store-a',orderId:refusedOrderId,
      transitionId:'supplier-refused-event',idempotencyKey:'supplier-refused-key',
      status:'supplier_refused',reason:'Délai de livraison impossible'
    });
    assert.equal(refused.data.status,'supplier_refused');
    const resubmitted = await callable('transitionSupplierOrder')({
      orgId,storeId:'store-a',orderId:refusedOrderId,
      transitionId:'supplier-resubmitted-event',idempotencyKey:'supplier-resubmitted-key',
      status:'submitted'
    });
    assert.equal(resubmitted.data.status,'submitted');

    await Promise.all([
      productRef.delete(), oilRef.delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+refusedOrderId+'/transitions/created').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+refusedOrderId+'/transitions/supplier-refused-event').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+refusedOrderId+'/transitions/supplier-resubmitted-event').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+refusedOrderId).delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderIdempotency/supplier-order-refused-create-key').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderTransitionIdempotency/supplier-refused-key').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderTransitionIdempotency/supplier-resubmitted-key').delete(),
      store.collection('purchases').doc('supplier_supplier-receipt-it-001_supplier-rice').delete(),
      store.collection('purchases').doc('supplier_supplier-receipt-it-002_supplier-rice').delete(),
      store.collection('purchases').doc('supplier_supplier-receipt-it-003_supplier-oil').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId+'/transitions/created').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId+'/transitions/supplier-transition-accept-001').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId+'/transitions/receipt_supplier-receipt-it-001').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId+'/transitions/receipt_supplier-receipt-it-002').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId+'/transitions/receipt_supplier-receipt-it-003').delete(),
      adminDb.doc('organizations/'+orgId+'/orders/'+orderPayload.orderId).delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderIdempotency/supplier-order-create-key-001').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderTransitionIdempotency/supplier-transition-key-accept-001').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderReceiptIdempotency/supplier-receipt-key-001').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderReceiptIdempotency/supplier-receipt-key-002').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderReceiptIdempotency/supplier-receipt-key-003').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderReceipts/supplier-receipt-it-001').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderReceipts/supplier-receipt-it-002').delete(),
      adminDb.doc('organizations/'+orgId+'/supplierOrderReceipts/supplier-receipt-it-003').delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/supplier_receipt_supplier-receipt-it-001_supplier-rice').delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/supplier_receipt_supplier-receipt-it-002_supplier-rice').delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/supplier_receipt_supplier-receipt-it-003_supplier-oil').delete(),
       adminDb.doc('organizations/'+orgId+'/financialLedger/purchase_supplier-receipt-it-001_supplier-rice').delete(),
       adminDb.doc('organizations/'+orgId+'/financialLedger/purchase_supplier-receipt-it-002_supplier-rice').delete(),
       adminDb.doc('organizations/'+orgId+'/financialLedger/purchase_supplier-receipt-it-003_supplier-oil').delete()
    ]);
  });

  it('refuses to treat an in-transit transfer without its stock movement as successfully dispatched', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('transfer-integrity-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'transfer-integrity-product', quantity: 9
    });
    await login(ownerUid);
    const transfer = {
      orgId, transferId: 'transfer-integrity-check', idempotencyKey: 'transfer-integrity-key',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'transfer-integrity-product', quantity: 2
    };
    await callable('createStockTransfer')(transfer);
    // Simule une donnée incohérente : statut modifié sans mouvement comptable.
    await org.collection('transfers').doc(transfer.transferId).update({ status: 'in_transit' });
    await assert.rejects(
      callable('dispatchStockTransfer')({
        orgId, fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: transfer.idempotencyKey
      }),
      error => error.code === 'functions/data-loss'
    );
    const source = await org.collection('stores').doc('store-a')
      .collection('products').doc('transfer-integrity-product').get();
    assert.equal(source.data().quantity, 9);
    await Promise.all([
      org.collection('transfers').doc(transfer.transferId).delete(),
      org.collection('transferIdempotency').doc(transfer.idempotencyKey).delete(),
      org.collection('stores').doc('store-a').collection('products').doc('transfer-integrity-product').delete()
    ]);
  });

  it('detects a missing stock movement when an accepted receipt is retried', async () => {
    const org = adminDb.collection('organizations').doc(orgId);
    await org.collection('stores').doc('store-b').set({ name: 'Boutique B', status: 'active' });
    await org.collection('stores').doc('store-a').collection('products').doc('receipt-integrity-product').set({
      organizationId: orgId, storeId: 'store-a', productId: 'receipt-integrity-product', quantity: 8
    });
    await login(ownerUid);
    const transfer = {
      orgId, transferId: 'receipt-integrity-transfer', idempotencyKey: 'receipt-integrity-create',
      fromStoreId: 'store-a', toStoreId: 'store-b', productId: 'receipt-integrity-product', quantity: 3
    };
    await callable('createStockTransfer')(transfer);
    await callable('dispatchStockTransfer')({
      orgId, fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: transfer.idempotencyKey
    });
    const receipt = {
      orgId, toStoreId: 'store-b', fromStoreId: 'store-a', transferId: transfer.transferId, idempotencyKey: 'receipt-integrity-retry',
      acceptedQuantity: 2, refusedQuantity: 0, damagedQuantity: 0
    };
    await callable('receiveStockTransfer')(receipt);
    await org.collection('stockMovements').doc('receipt_' + receipt.idempotencyKey).delete();
    await assert.rejects(
      callable('receiveStockTransfer')(receipt),
      error => error.code === 'functions/data-loss'
    );
    const destination = await org.collection('stores').doc('store-b')
      .collection('products').doc('receipt-integrity-product').get();
    assert.equal(destination.data().quantity, 2);
    await Promise.all([
      org.collection('transfers').doc(transfer.transferId).delete(),
      org.collection('transferIdempotency').doc(transfer.idempotencyKey).delete(),
      org.collection('transferReceipts').doc(receipt.idempotencyKey).delete(),
      org.collection('stockMovements').doc('dispatch_' + transfer.transferId).delete(),
      org.collection('stores').doc('store-a').collection('products').doc('receipt-integrity-product').delete(),
      org.collection('stores').doc('store-b').collection('products').doc('receipt-integrity-product').delete()
    ]);
  });

  it('records multi-store expenses through a server transaction with currency checks and idempotency', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    await store.set({ name: 'Boutique A', status: 'active', currencyMode: 'GNF_AND_XOF' }, { merge: true });
    await adminDb.collection('organizations').doc(orgId).collection('members').doc(sellerAUid).set({
      uid: sellerAUid, organizationId: orgId, role: 'seller', status: 'active',
      storeIds: ['store-a'], permissions: ['expenses:create']
    });
    await login(sellerAUid);
    const payload = {
      orgId, storeId: 'store-a', expenseId: 'expense-it-001', idempotencyKey: 'expense-key-it-001',
      category: 'Transport', description: 'Livraison fournisseur', amount: 12500,
      currency: 'XOF', date: new Date().toISOString().slice(0, 10), method: 'Espèces', note: 'Course test'
    };
    const first = await callable('recordStoreExpense')(payload);
    assert.equal(first.data.ok, true);
    assert.equal(first.data.alreadyApplied, false);
    const expense = (await store.collection('expenses').doc(payload.expenseId).get()).data();
    assert.equal(expense.amount, 12500);
    assert.equal(expense.currency, 'XOF');
    assert.equal(expense.createdBy, sellerAUid);
    const ledger = (await adminDb.doc('organizations/'+orgId+'/financialLedger/expense_'+payload.expenseId).get()).data();
    assert.equal(ledger.direction, 'outflow');
    assert.equal(ledger.amount, 12500);
    const retry = await callable('recordStoreExpense')(payload);
    assert.equal(retry.data.alreadyApplied, true);
    const expenseLedgerRef=adminDb.doc('organizations/'+orgId+'/financialLedger/expense_'+payload.expenseId);
    const validExpenseLedger=(await expenseLedgerRef.get()).data();
    await expenseLedgerRef.update({ amount: 1 });
    await assert.rejects(callable('recordStoreExpense')(payload), error => error.code === 'functions/data-loss');
    await expenseLedgerRef.set(validExpenseLedger);
    await assert.rejects(callable('recordStoreExpense')({ ...payload, amount: 13000 }),
      error => error.code === 'functions/already-exists');
    await assert.rejects(callable('recordStoreExpense')({ ...payload, expenseId: 'expense-invalid-currency', idempotencyKey: 'expense-invalid-currency-key', currency: 'EUR' }),
      error => error.code === 'functions/invalid-argument');
    await Promise.all([
      store.collection('expenses').doc(payload.expenseId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/expense_'+payload.expenseId).delete(),
      adminDb.doc('organizations/'+orgId+'/expenseIdempotency/'+payload.idempotencyKey).delete()
    ]);
  });

  it('cancels only unpaid credit sales atomically and refuses cancellation after a repayment', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    await store.set({ name: 'Boutique A', status: 'active', currencyMode: 'GNF_AND_XOF' }, { merge: true });
    const productRef = store.collection('products').doc('cancel-product');
    await productRef.set({ organizationId: orgId, storeId: 'store-a', productId: 'cancel-product',
      name: 'Produit retour stock', quantity: 4, salePrice: 1000 });
    await adminDb.collection('organizations').doc(orgId).collection('members').doc(sellerAUid).set({
      uid: sellerAUid, organizationId: orgId, role: 'seller', status: 'active',
      storeIds: ['store-a'], permissions: ['sales:create','sales:read','sales:cancel','debts:create','payments:create']
    });
    await login(sellerAUid);
    const salePayload = {
      orgId, storeId: 'store-a', saleId: 'sale-cancel-it-001', idempotencyKey: 'sale-cancel-it-key-001',
      productId: 'cancel-product', quantity: 2, method: 'Crédit client',
      cashAmount: 0, mobileAmount: 0, clientName: 'Client annulation', clientPhone: ''
    };
    const saleResult = await callable('recordStoreSale')(salePayload);
    const eligible = await callable('getStoreCancellableCreditSales')({ orgId, storeId: 'store-a' });
    assert.equal(eligible.data.sales.some(item => item.saleId === salePayload.saleId), true);
    const cancelPayload = { orgId, storeId: 'store-a', saleId: salePayload.saleId, idempotencyKey: 'cancel-it-key-001' };
    const cancelled = await callable('cancelUnpaidStoreCreditSale')(cancelPayload);
    assert.equal(cancelled.data.stockRestored, 2);
    assert.equal((await productRef.get()).data().quantity, 4);
    assert.ok((await store.collection('sales').doc(salePayload.saleId).get()).data().cancelledAt);
    assert.equal((await store.collection('debts').doc(saleResult.data.debtId).get()).data().status, 'cancelled');
    assert.equal((await adminDb.doc('organizations/'+orgId+'/stockMovements/sale_cancel_'+salePayload.saleId).get()).data().quantityDelta, 2);
    const cancellationLedgerRef=adminDb.doc('organizations/'+orgId+'/financialLedger/sale_cancellation_'+salePayload.saleId);
    assert.equal((await cancellationLedgerRef.get()).data().operationType, 'sale_cancellation');
    assert.equal((await callable('cancelUnpaidStoreCreditSale')(cancelPayload)).data.alreadyApplied, true);
    const validCancellationLedger=(await cancellationLedgerRef.get()).data();
    await cancellationLedgerRef.update({ direction: 'outflow' });
    await assert.rejects(callable('cancelUnpaidStoreCreditSale')(cancelPayload), error => error.code === 'functions/data-loss');
    await cancellationLedgerRef.set(validCancellationLedger);

    const paidSalePayload = {
      ...salePayload, saleId: 'sale-cancel-paid-it-001', idempotencyKey: 'sale-cancel-paid-key-001',
      quantity: 1, clientName: 'Client remboursement'
    };
    const paidSale = await callable('recordStoreSale')(paidSalePayload);
    await callable('recordSharedDebtPayment')({
      orgId, storeId: 'store-a', debtStoreId: 'store-a', debtId: paidSale.data.debtId,
      paymentId: 'payment-cancel-paid-it-001', idempotencyKey: 'payment-cancel-paid-key-001',
      amount: 1000, method: 'Espèces'
    });
    await assert.rejects(callable('cancelUnpaidStoreCreditSale')({
      orgId, storeId: 'store-a', saleId: paidSalePayload.saleId, idempotencyKey: 'cancel-paid-it-key-001'
    }), error => error.code === 'functions/failed-precondition');
    assert.equal((await store.collection('sales').doc(paidSalePayload.saleId).get()).data().cancelledAt, null);
    assert.equal((await productRef.get()).data().quantity, 3);
    await Promise.all([
      store.collection('sales').doc(salePayload.saleId).delete(),
      store.collection('sales').doc(paidSalePayload.saleId).delete(),
      store.collection('debts').doc(saleResult.data.debtId).delete(),
      store.collection('debts').doc(paidSale.data.debtId).delete(),
      store.collection('products').doc('cancel-product').delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/sale_'+salePayload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/sale_'+paidSalePayload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/sale_'+salePayload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/sale_'+paidSalePayload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/payment_payment-cancel-paid-it-001').delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/sale_cancel_'+salePayload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/sale_cancellation_'+salePayload.saleId).delete(),
      adminDb.doc('organizations/'+orgId+'/saleIdempotency/'+salePayload.idempotencyKey).delete(),
      adminDb.doc('organizations/'+orgId+'/saleIdempotency/'+paidSalePayload.idempotencyKey).delete(),
      adminDb.doc('organizations/'+orgId+'/saleCancellationIdempotency/cancel-it-key-001').delete(),
      adminDb.doc('organizations/'+orgId+'/saleCancellationIdempotency/cancel-paid-it-key-001').delete(),
      store.collection('payments').doc('payment-cancel-paid-it-001').delete(),
      adminDb.doc('organizations/'+orgId+'/paymentIdempotency/payment-cancel-paid-key-001').delete()
    ]);
  });

  it('records supplier returns transactionally, limits cumulative quantity and refuses supplier credit', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    await store.set({ name: 'Boutique A', status: 'active', currencyMode: 'GNF_AND_XOF' }, { merge: true });
    const productRef = store.collection('products').doc('supplier-return-product');
    const purchaseRef = store.collection('purchases').doc('supplier_return_purchase_001');
    await productRef.set({ organizationId: orgId, storeId: 'store-a', productId: 'supplier-return-product',
      name: 'Huile', quantity: 10, salePrice: 1500 });
    await purchaseRef.set({ id: purchaseRef.id, organizationId: orgId, storeId: 'store-a',
      productId: 'supplier-return-product', item: 'Huile', supplier: 'Fournisseur test',
      quantity: 5, returnedQuantity: 0, unitPrice: 1000, amount: 5000, paidAmount: 5000,
      method: 'Mobile Money', currency: 'XOF' });
    await login(ownerUid);
    const listed = await callable('getStoreSupplierReturnablePurchases')({ orgId, storeId: 'store-a' });
    assert.equal(listed.data.purchases.some(p => p.purchaseId === purchaseRef.id && p.remainingQuantity === 5), true);

    const unpaidPurchaseRef = store.collection('purchases').doc('supplier-return-unpaid-purchase');
    await unpaidPurchaseRef.set({ id: unpaidPurchaseRef.id, organizationId: orgId, storeId: 'store-a',
      productId: 'supplier-return-product', quantity: 2, returnedQuantity: 0,
      unitPrice: 1000, amount: 2000, paidAmount: 0, method: 'Crédit fournisseur', currency: 'XOF' });
    const afterUnpaidList = await callable('getStoreSupplierReturnablePurchases')({ orgId, storeId: 'store-a' });
    assert.equal(afterUnpaidList.data.purchases.some(p => p.purchaseId === unpaidPurchaseRef.id), false);
    await assert.rejects(callable('recordSupplierReturn')({
      orgId, storeId: 'store-a', purchaseId: unpaidPurchaseRef.id,
      returnId: 'supplier-return-unpaid-op', idempotencyKey: 'supplier-return-unpaid-key',
      quantity: 1, method: 'Mobile Money', reason: 'Achat fournisseur non réglé'
    }), error => error.code === 'functions/failed-precondition');
    await unpaidPurchaseRef.delete();

    const malformedPurchaseRef = store.collection('purchases').doc('supplier-return-bad-total');
    await malformedPurchaseRef.set({ id: malformedPurchaseRef.id, organizationId: orgId, storeId: 'store-a',
      productId: 'supplier-return-product', quantity: 2, returnedQuantity: 0,
      unitPrice: 1000, amount: 1500, currency: 'XOF' });
    await assert.rejects(callable('recordSupplierReturn')({
      orgId, storeId: 'store-a', purchaseId: malformedPurchaseRef.id,
      returnId: 'supplier-return-bad-total-op', idempotencyKey: 'supplier-return-bad-total-key',
      quantity: 1, method: 'Mobile Money', reason: 'Contrôle du montant total'
    }), error => error.code === 'functions/failed-precondition');
    await malformedPurchaseRef.delete();

    const payload = { orgId, storeId: 'store-a', purchaseId: purchaseRef.id,
      returnId: 'supplier-return-it-001', idempotencyKey: 'supplier-return-key-it-001',
      quantity: 2, method: 'Mobile Money', reason: 'Marchandise défectueuse' };
    const first = await callable('recordSupplierReturn')(payload);
    assert.equal(first.data.ok, true);
    assert.equal(first.data.refundAmount, 2000);
    assert.equal(first.data.currency, 'XOF');
    assert.equal((await productRef.get()).data().quantity, 8);
    assert.equal((await purchaseRef.get()).data().returnedQuantity, 2);
    const returnDoc = (await store.collection('supplierReturns').doc(payload.returnId).get()).data();
    assert.equal(returnDoc.method, 'Mobile Money');
    assert.equal(returnDoc.refundAmount, 2000);
    const movementRef = adminDb.doc('organizations/'+orgId+'/stockMovements/supplier_return_'+payload.returnId);
    assert.equal((await movementRef.get()).data().quantityDelta, -2);
    const ledgerRef = adminDb.doc('organizations/'+orgId+'/financialLedger/supplier_return_'+payload.returnId);
    const ledger = (await ledgerRef.get()).data();
    assert.equal(ledger.direction, 'inflow');
    assert.equal(ledger.amount, 2000);
    assert.equal(ledger.currency, 'XOF');
    assert.equal((await callable('recordSupplierReturn')(payload)).data.alreadyApplied, true);
    assert.equal((await productRef.get()).data().quantity, 8);

    // Les agrégats d'achat doivent correspondre à la somme des justificatifs de retour.
    await purchaseRef.update({ returnedAmount: 1999 });
    await assert.rejects(callable('recordSupplierReturn')({
      ...payload, returnId: 'supplier-return-history-mismatch',
      idempotencyKey: 'supplier-return-history-mismatch-key', quantity: 1
    }), error => error.code === 'functions/failed-precondition');
    await purchaseRef.update({ returnedAmount: 2000 });

    // Deux retours concurrents ne peuvent pas dépasser le reliquat de quantité.
    const concurrent = await Promise.allSettled([
      callable('recordSupplierReturn')({ ...payload, returnId: 'supplier-return-race-a',
        idempotencyKey: 'supplier-return-race-key-a', quantity: 2 }),
      callable('recordSupplierReturn')({ ...payload, returnId: 'supplier-return-race-b',
        idempotencyKey: 'supplier-return-race-key-b', quantity: 2 })
    ]);
    assert.equal(concurrent.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(concurrent.filter(x => x.status === 'rejected').length, 1);
    assert.equal((await purchaseRef.get()).data().returnedQuantity, 4);
    assert.equal((await purchaseRef.get()).data().returnedAmount, 4000);
    assert.equal((await productRef.get()).data().quantity, 6);

    await assert.rejects(callable('recordSupplierReturn')({
      ...payload, returnId: 'supplier-return-overflow', idempotencyKey: 'supplier-return-overflow-key',
      quantity: 2
    }), error => error.code === 'functions/failed-precondition');
    await assert.rejects(callable('recordSupplierReturn')({
      ...payload, returnId: 'supplier-return-credit', idempotencyKey: 'supplier-return-credit-key',
      method: 'Crédit fournisseur'
    }), error => error.code === 'functions/invalid-argument');

    await ledgerRef.update({ direction: 'outflow' });
    await assert.rejects(callable('recordSupplierReturn')(payload), error => error.code === 'functions/data-loss');
    await Promise.all([
      purchaseRef.delete(), productRef.delete(),
      ...['supplier-return-it-001','supplier-return-race-a','supplier-return-race-b'].map(id => store.collection('supplierReturns').doc(id).delete()),
      ...['supplier_return_'+payload.returnId,'supplier_return_supplier-return-race-a','supplier_return_supplier-return-race-b'].map(id => adminDb.doc('organizations/'+orgId+'/stockMovements/'+id).delete()),
      ...['supplier_return_'+payload.returnId,'supplier_return_supplier-return-race-a','supplier_return_supplier-return-race-b'].map(id => adminDb.doc('organizations/'+orgId+'/financialLedger/'+id).delete()),
      ...[payload.idempotencyKey,'supplier-return-race-key-a','supplier-return-race-key-b'].map(id => adminDb.doc('organizations/'+orgId+'/supplierReturnIdempotency/'+id).delete())
    ]);
  });


  it('records customer returns transactionally and caps refunds at amounts actually paid', async () => {
    const store = adminDb.collection('organizations').doc(orgId).collection('stores').doc('store-a');
    await store.set({ name: 'Boutique A', status: 'active', currencyMode: 'GNF_AND_XOF' }, { merge: true });
    const productRef = store.collection('products').doc('customer-return-product');
    const saleRef = store.collection('sales').doc('customer-return-sale-001');
    await productRef.set({ organizationId: orgId, storeId: 'store-a', productId: productRef.id,
      name: 'Savon', quantity: 5, salePrice: 1000 });
    await saleRef.set({ id: saleRef.id, organizationId: orgId, storeId: 'store-a',
      productId: productRef.id, productName: 'Savon', quantity: 2, unitPrice: 1000,
      total: 2000, paidAmount: 2000, creditAmount: 0, currency: 'XOF',
      clientId: 'customer-return-client-001', clientName: 'Client test', cancelledAt: null });
    await login(ownerUid);

    const list = await callable('getStoreCustomerReturnableSales')({ orgId, storeId: 'store-a' });
    assert.equal(list.data.sales.some(s => s.saleId === saleRef.id && s.remainingQuantity === 2), true);

    const payload = { orgId, storeId: 'store-a', saleId: saleRef.id,
      returnId: 'customer-return-operation-001', idempotencyKey: 'customer-return-key-001',
      quantity: 1, method: 'Avoir client', reason: 'Article retourné par le client' };
    const first = await callable('recordStoreCustomerReturn')(payload);
    assert.equal(first.data.ok, true);
    assert.equal(first.data.refundAmount, 1000);
    assert.equal(first.data.currency, 'XOF');
    assert.equal((await productRef.get()).data().quantity, 6);
    assert.equal((await saleRef.get()).data().returnedQuantity, 1);
    const creditRef = store.collection('customerCredits').doc('return_'+payload.returnId);
    const credit = (await creditRef.get()).data();
    assert.equal(credit.type, 'issued');
    assert.equal(credit.amount, 1000);
    assert.equal(credit.clientId, 'customer-return-client-001');
    const ledgerRef = adminDb.doc('organizations/'+orgId+'/financialLedger/customer_return_'+payload.returnId);
    const ledger = (await ledgerRef.get()).data();
    assert.equal(ledger.operationType, 'customer_return_credit');
    assert.equal(ledger.direction, 'non_cash');
    assert.equal(ledger.amount, 1000);
    assert.equal((await callable('recordStoreCustomerReturn')(payload)).data.alreadyApplied, true);
    assert.equal((await productRef.get()).data().quantity, 6);

    const debtRef = store.collection('debts').doc('customer-credit-application-debt');
    await debtRef.set({ id: debtRef.id, organizationId: orgId, storeId: 'store-a',
      clientId: 'customer-return-client-001', amount: 1500, paidAmount: 0,
      remaining: 1500, currency: 'XOF', status: 'unpaid' });
    const creditApplication = { orgId, storeId: 'store-a', debtId: debtRef.id,
      creditId: creditRef.id, paymentId: 'customer-credit-application-payment',
      idempotencyKey: 'customer-credit-application-key', amount: 500 };
    const applied = await callable('applyStoreCustomerCreditToDebt')(creditApplication);
    assert.equal(applied.data.ok, true);
    assert.equal((await debtRef.get()).data().paidAmount, 500);
    assert.equal((await debtRef.get()).data().remaining, 1000);
    const appliedCreditRef = store.collection('customerCredits').doc('applied_'+creditApplication.paymentId);
    assert.equal((await appliedCreditRef.get()).data().sourceCreditId, creditRef.id);
    assert.equal((await callable('applyStoreCustomerCreditToDebt')(creditApplication)).data.ok, true);
    const creditApplicationLedger = adminDb.doc('organizations/'+orgId+'/financialLedger/customer_credit_applied_'+creditApplication.paymentId);
    assert.equal((await creditApplicationLedger.get()).data().direction, 'non_cash');

    const mobileSaleRef = store.collection('sales').doc('customer-return-mobile-sale');
    await mobileSaleRef.set({ id: mobileSaleRef.id, organizationId: orgId, storeId: 'store-a',
      productId: productRef.id, productName: 'Savon', quantity: 1, unitPrice: 1000,
      total: 1000, paidAmount: 1000, creditAmount: 0, currency: 'XOF',
      clientId: 'customer-return-client-003', cancelledAt: null });
    const mobilePayload = { orgId, storeId: 'store-a', saleId: mobileSaleRef.id,
      returnId: 'customer-return-mobile-001', idempotencyKey: 'customer-return-mobile-key-001',
      quantity: 1, method: 'Mobile Money', reason: 'Remboursement Mobile Money' };
    const mobileResult = await callable('recordStoreCustomerReturn')(mobilePayload);
    assert.equal(mobileResult.data.refundAmount, 1000);
    const mobileLedger = (await adminDb.doc('organizations/'+orgId+'/financialLedger/customer_return_'+mobilePayload.returnId).get()).data();
    assert.equal(mobileLedger.direction, 'outflow');
    assert.equal(mobileLedger.method, 'Mobile Money');
    assert.equal((await productRef.get()).data().quantity, 7);

    const partialSaleRef = store.collection('sales').doc('customer-return-partial-sale');
    await partialSaleRef.set({ id: partialSaleRef.id, organizationId: orgId, storeId: 'store-a',
      productId: productRef.id, productName: 'Savon', quantity: 2, unitPrice: 1000,
      total: 2000, paidAmount: 500, creditAmount: 1500, currency: 'XOF',
      clientId: 'customer-return-client-002', cancelledAt: null });
    const inconsistentSaleRef = store.collection('sales').doc('customer-return-inconsistent-sale');
    await inconsistentSaleRef.set({ id: inconsistentSaleRef.id, organizationId: orgId, storeId: 'store-a',
      productId: productRef.id, productName: 'Savon', quantity: 1, unitPrice: 1000,
      total: 1000, paidAmount: 1000, returnedQuantity: 0.5, refundedPaidAmount: 0,
      currency: 'XOF', clientId: 'customer-return-client-004', cancelledAt: null });
    await assert.rejects(callable('recordStoreCustomerReturn')({
      orgId, storeId: 'store-a', saleId: inconsistentSaleRef.id,
      returnId: 'customer-return-inconsistent-return', idempotencyKey: 'customer-return-inconsistent-key',
      quantity: 0.5, method: 'Espèces', reason: 'Historique de retour incohérent'
    }), error => error.code === 'functions/failed-precondition');
    const partialDebtRef = store.collection('debts').doc('debt_'+partialSaleRef.id);
    await partialDebtRef.set({ id: partialDebtRef.id, organizationId: orgId, storeId: 'store-a',
      saleId: partialSaleRef.id, clientId: 'customer-return-client-002',
      amount: 1500, paidAmount: 0, remaining: 1500, currency: 'XOF', status: 'unpaid' });
    const partialPayment = { orgId, storeId: 'store-a', debtId: partialDebtRef.id,
      paymentId: 'customer-return-later-payment', idempotencyKey: 'customer-return-later-payment-key',
      amount: 200, method: 'Espèces' };
    await callable('recordSharedDebtPayment')(partialPayment);
    const partialList = await callable('getStoreCustomerReturnableSales')({ orgId, storeId: 'store-a' });
    assert.equal(partialList.data.sales.find(item => item.saleId === partialSaleRef.id).maxReturnQuantity, 2);
    const firstCreditReturn = await callable('recordStoreCustomerReturn')({
      orgId, storeId: 'store-a', saleId: partialSaleRef.id,
      returnId: 'customer-return-credit-first', idempotencyKey: 'customer-return-credit-first-key',
      quantity: 1, method: 'Espèces', reason: 'Retour d’une vente à crédit'
    });
    assert.equal(firstCreditReturn.data.grossReturnAmount, 1000);
    assert.equal(firstCreditReturn.data.debtReductionAmount, 1000);
    assert.equal(firstCreditReturn.data.refundAmount, 0);
    assert.equal((await partialDebtRef.get()).data().remaining, 300);
    const secondCreditReturn = await callable('recordStoreCustomerReturn')({
      orgId, storeId: 'store-a', saleId: partialSaleRef.id,
      returnId: 'customer-return-credit-second', idempotencyKey: 'customer-return-credit-second-key',
      quantity: 1, method: 'Mobile Money', reason: 'Retour du solde après remboursement de dette'
    });
    assert.equal(secondCreditReturn.data.grossReturnAmount, 1000);
    assert.equal(secondCreditReturn.data.debtReductionAmount, 300);
    assert.equal(secondCreditReturn.data.refundAmount, 700);
    assert.equal((await partialDebtRef.get()).data().remaining, 0);
    assert.equal((await partialDebtRef.get()).data().amount, 200);
    await assert.rejects(callable('recordStoreCustomerReturn')({
      orgId, storeId: 'store-a', saleId: partialSaleRef.id,
      returnId: 'customer-return-overpaid-001', idempotencyKey: 'customer-return-overpaid-key-001',
      quantity: 0.5, method: 'Espèces', reason: 'Retour au-delà de la quantité restante'
    }), error => error.code === 'functions/failed-precondition');
    assert.equal((await productRef.get()).data().quantity, 9);
    // Deux retours distincts arrivent simultanément sur la même vente :
    // la transaction doit empêcher tout dépassement de quantité ou double remboursement.
    const concurrentProductRef = store.collection('products').doc('customer-return-concurrent-product');
    const concurrentSaleRef = store.collection('sales').doc('customer-return-concurrent-sale');
    await concurrentProductRef.set({ organizationId: orgId, storeId: 'store-a',
      productId: concurrentProductRef.id, name: 'Produit concurrent', quantity: 5, salePrice: 1000 });
    await concurrentSaleRef.set({ id: concurrentSaleRef.id, organizationId: orgId, storeId: 'store-a',
      productId: concurrentProductRef.id, productName: 'Produit concurrent', quantity: 2,
      unitPrice: 1000, total: 2000, paidAmount: 2000, creditAmount: 0,
      currency: 'XOF', clientId: 'customer-return-concurrent-client', cancelledAt: null });
    const concurrentPayloads = [
      { orgId, storeId: 'store-a', saleId: concurrentSaleRef.id,
        returnId: 'customer-return-concurrent-a', idempotencyKey: 'customer-return-concurrent-key-a',
        quantity: 1, method: 'Espèces', reason: 'Retour simultané A' },
      { orgId, storeId: 'store-a', saleId: concurrentSaleRef.id,
        returnId: 'customer-return-concurrent-b', idempotencyKey: 'customer-return-concurrent-key-b',
        quantity: 1, method: 'Mobile Money', reason: 'Retour simultané B' }
    ];
    const concurrentResults = await Promise.all(
      concurrentPayloads.map(item => callable('recordStoreCustomerReturn')(item))
    );
    assert.equal(concurrentResults.every(result => result.data.ok === true), true);
    assert.equal(concurrentResults.reduce((sum, result) => sum + result.data.grossReturnAmount, 0), 2000);
    assert.equal(concurrentResults.reduce((sum, result) => sum + result.data.refundAmount, 0), 2000);
    assert.equal(concurrentResults.reduce((sum, result) => sum + result.data.debtReductionAmount, 0), 0);
    assert.equal((await concurrentSaleRef.get()).data().returnedQuantity, 2);
    assert.equal((await concurrentSaleRef.get()).data().refundedPaidAmount, 2000);
    assert.equal((await concurrentProductRef.get()).data().quantity, 7);
    for (const item of concurrentPayloads) {
      const ledgerDoc = await adminDb.doc('organizations/'+orgId+'/financialLedger/customer_return_'+item.returnId).get();
      assert.equal(ledgerDoc.exists, true);
      assert.equal(ledgerDoc.data().grossReturnAmount, 1000);
      assert.equal(ledgerDoc.data().refundAmount, 1000);
    }
    assert.equal((await callable('recordStoreCustomerReturn')(concurrentPayloads[0])).data.alreadyApplied, true);
    assert.equal((await concurrentProductRef.get()).data().quantity, 7);

    await assert.rejects(callable('recordStoreCustomerReturn')({
      ...payload, returnId: 'customer-return-invalid-method',
      idempotencyKey: 'customer-return-invalid-method-key', method: 'Crédit fournisseur'
    }), error => error.code === 'functions/invalid-argument');

    await Promise.all([
      saleRef.delete(), mobileSaleRef.delete(), partialSaleRef.delete(), inconsistentSaleRef.delete(), concurrentSaleRef.delete(), concurrentProductRef.delete(), productRef.delete(), creditRef.delete(), debtRef.delete(), partialDebtRef.delete(),
      store.collection('payments').doc(creditApplication.paymentId).delete(), appliedCreditRef.delete(),
      adminDb.doc('organizations/'+orgId+'/customerCreditApplicationIdempotency/'+creditApplication.idempotencyKey).delete(),
      creditApplicationLedger.delete(),
      store.collection('payments').doc(partialPayment.paymentId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/payment_'+partialPayment.paymentId).delete(),
      adminDb.doc('organizations/'+orgId+'/paymentIdempotency/'+partialPayment.idempotencyKey).delete(),
      ...concurrentPayloads.flatMap(item => [
        store.collection('customerReturns').doc(item.returnId).delete(),
        adminDb.doc('organizations/'+orgId+'/stockMovements/customer_return_'+item.returnId).delete(),
        adminDb.doc('organizations/'+orgId+'/financialLedger/customer_return_'+item.returnId).delete(),
        adminDb.doc('organizations/'+orgId+'/customerReturnIdempotency/'+item.idempotencyKey).delete()
      ]),
      ...['customer-return-credit-first','customer-return-credit-second'].flatMap(id => [
        store.collection('customerReturns').doc(id).delete(),
        adminDb.doc('organizations/'+orgId+'/stockMovements/customer_return_'+id).delete(),
        adminDb.doc('organizations/'+orgId+'/financialLedger/customer_return_'+id).delete()
      ]),
      ...['customer-return-credit-first-key','customer-return-credit-second-key'].map(id =>
        adminDb.doc('organizations/'+orgId+'/customerReturnIdempotency/'+id).delete()),
      store.collection('customerReturns').doc(mobilePayload.returnId).delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/customer_return_'+mobilePayload.returnId).delete(),
      adminDb.doc('organizations/'+orgId+'/financialLedger/customer_return_'+mobilePayload.returnId).delete(),
      adminDb.doc('organizations/'+orgId+'/customerReturnIdempotency/'+mobilePayload.idempotencyKey).delete(),
      store.collection('customerReturns').doc(payload.returnId).delete(),
      adminDb.doc('organizations/'+orgId+'/stockMovements/customer_return_'+payload.returnId).delete(),
      ledgerRef.delete(),
      adminDb.doc('organizations/'+orgId+'/customerReturnIdempotency/'+payload.idempotencyKey).delete()
    ]);
  });

});