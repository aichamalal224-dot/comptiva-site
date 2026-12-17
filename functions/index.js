'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { buildSubscriptionReminderEvents } = require('./subscription-reminders');
const { isCreatorAuth } = require('./creator-auth');
const { isPaymentProviderConfigured } = require('./payment-provider-config');

initializeApp();
const db = getFirestore();
const REGION = 'europe-west9';
const nowIso = () => new Date().toISOString();
const snapshotVersion = snapshot => snapshot.updateTime.seconds + ':' + snapshot.updateTime.nanoseconds;
const fail = (code, message) => { throw new HttpsError(code, message); };
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const positiveInt = value => Number.isSafeInteger(value) && value > 0;

const crypto = require('crypto');

// Les références saisies par le commerçant ne prouvent jamais un paiement.
// Au lancement, seul le compte Créateur peut confirmer manuellement un encaissement
// réellement vérifié sur le compte Orange Money / MTN MoMo du bénéficiaire.
exports.submitMerchantPaymentRequest = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  if (isCreatorAuth(request.auth)) fail('permission-denied', 'Le compte Créateur ne peut pas soumettre une demande commerçant.');
  const data = request.data || {};
  const business = typeof data.business === 'string' ? data.business.trim() : '';
  const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
  const reference = typeof data.reference === 'string' ? data.reference.trim() : '';
  const method = data.method;
  const allowedMethods = ['Orange Money', 'MTN MoMo', 'Virement', 'Autre'];
  if (!business || business.length > 80 || phone.length > 30 ||
      !reference || reference.length > 80 || !allowedMethods.includes(method)) {
    fail('invalid-argument', 'Informations de demande de paiement invalides.');
  }
  const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  const paymentConfigSnap = await db.doc('systemConfig/paymentProviders').get();
  const paymentConfig = paymentConfigSnap.exists ? paymentConfigSnap.data() : null;
  if (!isPaymentProviderConfigured(paymentConfig, method, projectId)) {
    fail('failed-precondition', 'Moyen de paiement non configuré côté serveur.');
  }
  const directoryRef = db.collection('merchantDirectory').doc(uid);
  const directorySnap = await directoryRef.get();
  if (!directorySnap.exists || (directorySnap.data() || {}).uid !== uid) {
    fail('failed-precondition', 'Le compte commerçant doit être enregistré.');
  }
  const normalizedReference = reference.toLocaleLowerCase('en-US');
  const referenceHash = crypto.createHash('sha256').update(normalizedReference).digest('hex');
  const dedupeRef = db.collection('merchantPaymentRequestRefs').doc(uid)
    .collection('references').doc(referenceHash);
  const requestRef = db.collection('merchantPaymentRequests').doc();
  let duplicateId = null;
  await db.runTransaction(async tx => {
    const duplicateSnap = await tx.get(dedupeRef);
    if (duplicateSnap.exists) {
      duplicateId = duplicateSnap.data().requestId;
      return;
    }
    tx.create(requestRef, {
      merchantUid: uid,
      merchantEmail: request.auth.token && request.auth.token.email || '',
      business, phone, reference, referenceHash, method,
      amount: 75000, currency: 'GNF',
      status: 'pending_manual_verification',
      paymentConfirmed: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(dedupeRef, {
      requestId: requestRef.id,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  return { ok: true, requestId: duplicateId || requestRef.id, duplicate: !!duplicateId,
    status: 'pending_manual_verification', paymentConfirmed: false };
});

exports.getMerchantPaymentRequests = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const isCreator = isCreatorAuth(request.auth);
  if (!isCreator) {
    const directorySnap = await db.collection('merchantDirectory').doc(uid).get();
    if (!directorySnap.exists || (directorySnap.data() || {}).uid !== uid) {
      fail('failed-precondition', 'Compte commerçant introuvable.');
    }
  }
  let query = db.collection('merchantPaymentRequests');
  if (!isCreator) query = query.where('merchantUid', '==', uid);
  const snapshot = await query.limit(200).get();
  const requests = snapshot.docs.map(doc => {
    const data = doc.data() || {};
    const millis = data.createdAt && typeof data.createdAt.toMillis === 'function'
      ? data.createdAt.toMillis() : null;
    return {
      id: doc.id, merchantUid: data.merchantUid || '',
      merchantEmail: data.merchantEmail || '', business: data.business || '',
      phone: data.phone || '', reference: data.reference || '',
      method: data.method || '', amount: data.amount || 75000,
      currency: data.currency || 'GNF', status: data.status || 'unknown',
      paymentConfirmed: data.paymentConfirmed === true,
      reviewNote: data.reviewNote || '',
      createdAt: millis ? new Date(millis).toISOString() : null
    };
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return { ok: true, requests };
});

exports.reviewMerchantPaymentRequest = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  if (!isCreatorAuth(request.auth)) fail('permission-denied', 'Réservé au compte Créateur COMPTIVA.');
  const data = request.data || {};
  const requestId = data.requestId;
  const decision = data.decision;
  const note = typeof data.note === 'string' ? data.note.trim() : '';
  if (!safeId(requestId) || !['reject', 'verify_with_provider', 'confirm_manual'].includes(decision) || note.length > 500) {
    fail('invalid-argument', 'Décision ou référence de demande invalide.');
  }
  if (decision === 'confirm_manual' && !note) {
    fail('invalid-argument', 'Ajoute une note confirmant que le paiement a été vérifié sur le compte bénéficiaire.');
  }
  const requestRef = db.collection('merchantPaymentRequests').doc(requestId);
  let resultStatus = '';
  await db.runTransaction(async tx => {
    const snap = await tx.get(requestRef);
    if (!snap.exists) fail('not-found', 'Demande de paiement introuvable.');
    const current = snap.data() || {};
    if (current.status !== 'pending_manual_verification' &&
        current.status !== 'awaiting_provider_confirmation') {
      fail('failed-precondition', 'Cette demande a déjà été traitée.');
    }

    if (decision === 'confirm_manual') {
      const merchantUid = current.merchantUid;
      if (!safeId(merchantUid) || current.amount !== 75000 || current.currency !== 'GNF' ||
          !['Orange Money', 'MTN MoMo'].includes(current.method)) {
        fail('failed-precondition', 'Seuls les paiements Orange Money ou MTN MoMo de 75 000 GNF peuvent être activés.');
      }
      const directoryRef = db.collection('merchantDirectory').doc(merchantUid);
      const subscriptionRef = db.collection('merchantSubscriptions').doc(merchantUid);
      const [directorySnap, subscriptionSnap] = await Promise.all([
        tx.get(directoryRef), tx.get(subscriptionRef)
      ]);
      if (!directorySnap.exists || (directorySnap.data() || {}).uid !== merchantUid) {
        fail('failed-precondition', 'Le compte commerçant associé est introuvable.');
      }
      const subscription = subscriptionSnap.exists ? (subscriptionSnap.data() || {}) : {};
      if (subscriptionSnap.exists && subscription.uid !== merchantUid) {
        fail('failed-precondition', 'La fiche d’abonnement ne correspond pas au commerçant.');
      }
      const now = Date.now();
      const existingPaidUntil = subscription.paidUntil &&
        typeof subscription.paidUntil.toMillis === 'function'
        ? subscription.paidUntil.toMillis() : 0;
      const paidUntil = Timestamp.fromMillis(Math.max(now, existingPaidUntil) + 30 * 24 * 60 * 60 * 1000);

      const subscriptionUpdate = {
        uid: merchantUid,
        status: 'paid',
        paidUntil,
        trialStart: FieldValue.delete(),
        trialEnd: FieldValue.delete(),
        lastPaymentMethod: current.method,
        lastPaymentRequestId: requestId,
        lastPaymentReference: current.reference || '',
        lastPaymentAmount: current.amount,
        lastPaymentCurrency: current.currency,
        lastPaymentConfirmedAt: FieldValue.serverTimestamp(),
        lastPaymentConfirmedBy: uid,
        updatedAt: FieldValue.serverTimestamp()
      };
      if (subscriptionSnap.exists) {
        tx.update(subscriptionRef, subscriptionUpdate);
      } else {
        tx.create(subscriptionRef, {
          ...subscriptionUpdate,
          createdAt: FieldValue.serverTimestamp()
        });
      }
      tx.update(requestRef, {
        status: 'paid',
        paymentConfirmed: true,
        confirmationMode: 'manual_creator',
        reviewNote: note,
        reviewedBy: uid,
        reviewedAt: FieldValue.serverTimestamp(),
        confirmedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
      resultStatus = 'paid';
    } else {
      resultStatus = decision === 'reject' ? 'rejected' : 'awaiting_provider_confirmation';
      tx.update(requestRef, {
        status: resultStatus,
        reviewNote: note,
        reviewedBy: uid,
        reviewedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        paymentConfirmed: false
      });
    }

    const auditRef = db.collection('creatorAuditLog').doc();
    tx.create(auditRef, {
      action: decision === 'confirm_manual'
        ? 'merchant_payment_manually_confirmed_and_subscription_activated'
        : 'merchant_payment_request_reviewed',
      requestId,
      merchantUid: current.merchantUid || '',
      decision,
      resultingStatus: resultStatus,
      actorUid: uid,
      reviewNote: note,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  return {
    ok: true,
    status: resultStatus,
    paymentConfirmed: decision === 'confirm_manual',
    subscriptionActivated: decision === 'confirm_manual'
  };
});

// Création de l'essai marchand avec une échéance calculée exclusivement côté serveur.
exports.startMerchantTrial = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  if (isCreatorAuth(request.auth)) fail('permission-denied', 'Le compte Créateur ne peut pas démarrer un essai marchand.');
  const directoryRef = db.collection('merchantDirectory').doc(uid);
  const subscriptionRef = db.collection('merchantSubscriptions').doc(uid);
  const result = await db.runTransaction(async tx => {
    const [directorySnap, subscriptionSnap] = await Promise.all([
      tx.get(directoryRef), tx.get(subscriptionRef)
    ]);
    if (!directorySnap.exists || (directorySnap.data() || {}).uid !== uid) {
      fail('failed-precondition', 'Le compte marchand doit être enregistré avant de démarrer un essai.');
    }
    if (subscriptionSnap.exists) {
      return { created: false };
    }
    const startedAt = Date.now();
    const trialStart = Timestamp.fromMillis(startedAt);
    const trialEnd = Timestamp.fromMillis(startedAt + 14 * 24 * 60 * 60 * 1000);
    const subscription = {
      uid, status: 'trial', trialStart, trialEnd,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    };
    tx.create(subscriptionRef, subscription);
    return { created: true, uid, status: 'trial' };
  });
  return result;
});
const nonNegativeQty = value => typeof value === 'number' && Number.isFinite(value) &&
  value >= 0 && Number.isSafeInteger(Math.round(value * 100)) &&
  Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;

async function actorFor(orgId, storeId, action) {
  const uid = this && this.auth && this.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  if (!safeId(orgId) || !safeId(storeId)) fail('invalid-argument', 'Organisation ou magasin invalide.');
  const orgRef = db.collection('organizations').doc(orgId);
  const orgSnap = await orgRef.get();
  if (!orgSnap.exists || orgSnap.data().status !== 'active') fail('not-found', 'Organisation introuvable ou inactive.');
  const org = orgSnap.data();
  const subSnap = await db.collection('merchantSubscriptions').doc(org.ownerUid).get();
  const sub = subSnap.exists ? subSnap.data() : {};
  const active = (sub.status === 'trial' && sub.trialEnd && sub.trialEnd.toMillis() > Date.now()) ||
    (['active','paid'].includes(sub.status) && sub.paidUntil && sub.paidUntil.toMillis() > Date.now());
  if (!active) fail('permission-denied', 'Abonnement du patron inactif.');
  const storeRef = orgRef.collection('stores').doc(storeId);
  const storeSnap = await storeRef.get();
  if (!storeSnap.exists || storeSnap.data().status !== 'active') {
    fail('not-found', 'Magasin introuvable ou inactif.');
  }
  if (uid === org.ownerUid) return { uid, org, orgRef, storeRef, role:'owner' };
  const memberRef = orgRef.collection('members').doc(uid);
  const memberSnap = await memberRef.get();
  if (!memberSnap.exists) fail('permission-denied', 'Adhésion introuvable.');
  const member = memberSnap.data();
  if (member.uid !== uid || member.organizationId && member.organizationId !== orgId ||
      member.role !== 'seller' || member.status !== 'active' ||
      !Array.isArray(member.storeIds) || !member.storeIds.includes(storeId)) {
    fail('permission-denied', 'Accès à ce magasin refusé.');
  }
  // Refuser par défaut toute permission absente ou mal formée :
  // une adhésion ancienne/incomplète ne doit jamais recevoir des droits implicites.
  const permissions = Array.isArray(member.permissions) ? member.permissions : [];
  if (!permissions.includes(action)) fail('permission-denied', 'Permission insuffisante.');
  return { uid, org, orgRef, storeRef, role:'seller', member };
}

function quantity(value) {
  if (!nonNegativeQty(value)) fail('invalid-argument', 'Quantité invalide.');
  return Math.round(value * 100);
}
function fromUnits(value) { return value / 100; }


exports.createStockTransfer = onCall({ region: REGION }, async function(request) {
  const { orgId, transferId, idempotencyKey, fromStoreId, toStoreId, productId, quantity: qty } = request.data || {};
  if (!safeId(transferId)||!safeId(idempotencyKey)||!safeId(fromStoreId)||!safeId(toStoreId)||!safeId(productId)||
      fromStoreId===toStoreId||!nonNegativeQty(qty)||qty<=0) fail('invalid-argument','Données de transfert invalides.');
  const actor=await actorFor.call(request,orgId,fromStoreId,'transfers:create');
  if(actor.role!=='owner') fail('permission-denied','Seul le patron peut créer un transfert.');
  const destinationRef=actor.orgRef.collection('stores').doc(toStoreId);
  const sourceProductRef=actor.storeRef.collection('products').doc(productId);
  const ref=actor.orgRef.collection('transfers').doc(transferId);
  // La clé est unique à l'organisation, pas seulement au document de transfert :
  // une répétition réseau ne peut pas créer un second transfert avec un nouvel ID.
  const idemRef=actor.orgRef.collection('transferIdempotency').doc(idempotencyKey);
  await db.runTransaction(async tx=>{
    const [existing,destination,idem,sourceProduct]=await Promise.all([
      tx.get(ref),tx.get(destinationRef),tx.get(idemRef),tx.get(sourceProductRef)
    ]);
    if(existing.exists || idem.exists) fail('already-exists','Ce transfert ou sa clé d’idempotence existe déjà.');
    if(!destination.exists || destination.data().status!=='active') {
      fail('failed-precondition','Le magasin destinataire est introuvable ou inactif.');
    }
    if(!sourceProduct.exists) fail('not-found','Produit introuvable dans le magasin source.');
    const source=sourceProduct.data();
    if(source.organizationId!==orgId||source.storeId!==fromStoreId||
       source.productId&&source.productId!==productId||!nonNegativeQty(source.quantity)){
      fail('failed-precondition','Fiche produit source invalide.');
    }
    if(quantity(source.quantity)<quantity(qty))
      fail('failed-precondition','Stock source insuffisant pour créer ce transfert.');
    const productSnapshot={...source};
    delete productSnapshot.quantity;
    delete productSnapshot.createdAt;
    delete productSnapshot.updatedAt;
    tx.create(ref,{id:transferId,idempotencyKey,organizationId:orgId,fromStoreId,toStoreId,productId,
      productSnapshot,quantity:qty,accountedQuantity:0,acceptedQuantity:0,refusedQuantity:0,damagedQuantity:0,
      status:'pending_dispatch',createdBy:actor.uid,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
    tx.create(idemRef,{transferId,fromStoreId,toStoreId,productId,createdBy:actor.uid,createdAt:FieldValue.serverTimestamp()});
  });
  return {ok:true,status:'pending_dispatch'};
});

exports.getStoreTransferProducts = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'transfers:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut consulter le catalogue pour préparer un transfert.');
  const snapshot = await actor.storeRef.collection('products').limit(200).get();
  const products = snapshot.docs.map(doc => {
    const p = doc.data();
    if (p.organizationId !== orgId || p.storeId !== storeId ||
        (p.productId && p.productId !== doc.id) || !nonNegativeQty(p.quantity)) return null;
    return { productId: doc.id, name: typeof p.name === 'string' ? p.name : doc.id,
      sku: typeof p.sku === 'string' ? p.sku : '', quantity: p.quantity };
  }).filter(Boolean);
  return { products, truncated: snapshot.size === 200 };
});


exports.getStoreIncomingTransfers = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'transfers:receive');
  const snapshot = await actor.orgRef.collection('transfers')
    .where('toStoreId', '==', storeId).where('status', 'in', ['in_transit', 'partially_received'])
    .limit(100).get();
  const transfers = snapshot.docs.map(doc => {
    const t = doc.data();
    if (t.organizationId !== orgId || t.toStoreId !== storeId ||
        !safeId(t.fromStoreId) || !safeId(t.productId) ||
        !nonNegativeQty(t.quantity) || !nonNegativeQty(t.accountedQuantity || 0) ||
        !['in_transit', 'partially_received'].includes(t.status)) return null;
    const product = t.productSnapshot || {};
    return { transferId: doc.id, fromStoreId: t.fromStoreId, productId: t.productId,
      productName: typeof product.name === 'string' ? product.name : t.productId,
      quantity: t.quantity, accountedQuantity: t.accountedQuantity || 0, status: t.status };
  }).filter(Boolean);
  return { transfers, truncated: snapshot.size === 100 };
});


// Commandes fournisseurs : documents dédiés, journal append-only et réception transactionnelle.
// Le fournisseur est externe : seul le patron consigne sa réponse (aucun faux compte fournisseur).
exports.createSupplierOrder = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, orderId, idempotencyKey, supplierName, supplierPhone='', notes='', lines, currency='GNF' } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(orderId) || !safeId(idempotencyKey) ||
      typeof supplierName !== 'string' || !supplierName.trim() || supplierName.trim().length > 120 ||
      typeof supplierPhone !== 'string' || supplierPhone.length > 30 ||
      typeof notes !== 'string' || notes.length > 1000 || !['GNF','XOF'].includes(currency) ||
      !Array.isArray(lines) || lines.length < 1 || lines.length > 50) {
    fail('invalid-argument', 'Informations de commande fournisseur invalides.');
  }
  const normalized = [];
  const seen = new Set();
  for (const line of lines) {
    if (!line || !safeId(line.productId) || !nonNegativeQty(line.quantity) || line.quantity <= 0 ||
        !positiveInt(line.unitCost) || seen.has(line.productId)) {
      fail('invalid-argument', 'Chaque ligne doit avoir un produit unique, une quantité positive et un coût unitaire entier.');
    }
    seen.add(line.productId);
    normalized.push({ productId: line.productId, quantity: line.quantity, unitCost: line.unitCost });
  }
  const actor = await actorFor.call(request, orgId, storeId, 'purchases:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut créer une commande fournisseur.');
  const orderRef = actor.orgRef.collection('orders').doc(orderId);
  const idemRef = actor.orgRef.collection('supplierOrderIdempotency').doc(idempotencyKey);
  const productRefs = normalized.map(line => actor.storeRef.collection('products').doc(line.productId));
  await db.runTransaction(async tx => {
    const [orderSnap, idemSnap, storeSnap, ...productSnaps] = await Promise.all([
      tx.get(orderRef), tx.get(idemRef), tx.get(actor.storeRef), ...productRefs.map(ref => tx.get(ref))
    ]);
    if (orderSnap.exists || idemSnap.exists) fail('already-exists', 'Cette commande ou sa clé existe déjà.');
    const store = storeSnap.data() || {};
    const acceptedCurrencies = store.currencyMode === 'XOF_ONLY' ? ['XOF'] :
      store.currencyMode === 'GNF_AND_XOF' ? ['GNF','XOF'] : ['GNF'];
    if (!storeSnap.exists || store.status !== 'active' || !acceptedCurrencies.includes(currency))
      fail('failed-precondition', 'Devise non autorisée ou magasin inactif pour cette commande.');
    const safeLines = normalized.map((line, index) => {
      const snap = productSnaps[index];
      if (!snap.exists) fail('not-found', 'Un produit de la commande est introuvable.');
      const product = snap.data() || {};
      if (product.organizationId !== orgId || product.storeId !== storeId ||
          (product.productId && product.productId !== line.productId) || !nonNegativeQty(product.quantity)) {
        fail('failed-precondition', 'Une fiche produit ne correspond pas au magasin choisi.');
      }
      return { ...line, productName: typeof product.name === 'string' ? product.name : line.productId,
        receivedQuantity: 0 };
    });
    tx.create(orderRef, {
      id: orderId, workflowType: 'supplier_order', organizationId: orgId, storeId,
      supplierName: supplierName.trim(), supplierPhone: supplierPhone.trim(), notes: notes.trim(), currency,
      lines: safeLines, status: 'submitted', createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(idemRef, { orderId, createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    const eventRef = orderRef.collection('transitions').doc('created');
    tx.create(eventRef, { transitionId: 'created', fromStatus: 'draft', toStatus: 'submitted',
      updatedBy: actor.uid, reason: '', createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, orderId, status: 'submitted' };
});

exports.transitionSupplierOrder = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, orderId, transitionId, idempotencyKey, status, reason='' } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(orderId) || !safeId(transitionId) ||
      !safeId(idempotencyKey) || !['supplier_accepted', 'supplier_refused', 'submitted'].includes(status) ||
      typeof reason !== 'string' || reason.length > 500 ||
      (status === 'supplier_refused' && reason.trim().length < 3)) {
    fail('invalid-argument', 'Transition fournisseur invalide ou motif de refus manquant.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'purchases:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut enregistrer la réponse du fournisseur.');
  const orderRef = actor.orgRef.collection('orders').doc(orderId);
  const idemRef = actor.orgRef.collection('supplierOrderTransitionIdempotency').doc(idempotencyKey);
  const eventRef = orderRef.collection('transitions').doc(transitionId);
  await db.runTransaction(async tx => {
    const [orderSnap, idemSnap, eventSnap] = await Promise.all([tx.get(orderRef), tx.get(idemRef), tx.get(eventRef)]);
    if (!orderSnap.exists) fail('not-found', 'Commande fournisseur introuvable.');
    if (idemSnap.exists || eventSnap.exists) fail('already-exists', 'Cette transition a déjà été enregistrée.');
    const order = orderSnap.data() || {};
    if (order.workflowType !== 'supplier_order' || order.organizationId !== orgId || order.storeId !== storeId) {
      fail('permission-denied', 'Commande hors de cette organisation ou de ce magasin.');
    }
    const allowed = (order.status === 'submitted' && ['supplier_accepted','supplier_refused'].includes(status)) ||
      (order.status === 'supplier_refused' && status === 'submitted');
    if (!allowed) fail('failed-precondition', 'Cette transition n’est pas autorisée depuis le statut actuel.');
    tx.update(orderRef, { status, updatedAt: FieldValue.serverTimestamp(),
      lastTransitionBy: actor.uid, lastTransitionAt: FieldValue.serverTimestamp() });
    tx.create(eventRef, { transitionId, fromStatus: order.status, toStatus: status,
      reason: reason.trim(), updatedBy: actor.uid, idempotencyKey,
      createdAt: FieldValue.serverTimestamp() });
    tx.create(idemRef, { orderId, transitionId, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, status };
});

exports.receiveSupplierOrder = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, orderId, receiptId, idempotencyKey, receivedLines, method='Crédit fournisseur' } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(orderId) || !safeId(receiptId) ||
      !safeId(idempotencyKey) || !Array.isArray(receivedLines) || receivedLines.length < 1 ||
      receivedLines.length > 50 || !['Espèces','Orange Money','Mobile Money','Crédit fournisseur','Autre'].includes(method)) {
    fail('invalid-argument', 'Données de réception fournisseur invalides.');
  }
  const incoming = new Map();
  for (const line of receivedLines) {
    if (!line || !safeId(line.productId) || !nonNegativeQty(line.quantity) || line.quantity <= 0 ||
        incoming.has(line.productId)) fail('invalid-argument', 'Quantités reçues invalides ou dupliquées.');
    incoming.set(line.productId, line.quantity);
  }
  const actor = await actorFor.call(request, orgId, storeId, 'purchases:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut confirmer une réception fournisseur.');
  const orderRef = actor.orgRef.collection('orders').doc(orderId);
  const receiptRef = actor.orgRef.collection('supplierOrderReceipts').doc(receiptId);
  const idemRef = actor.orgRef.collection('supplierOrderReceiptIdempotency').doc(idempotencyKey);
  const movementRefs = [...incoming.keys()].map(productId =>
    actor.orgRef.collection('stockMovements').doc('supplier_receipt_' + receiptId + '_' + productId));
  const purchaseRefs = [...incoming.keys()].map(productId =>
    actor.storeRef.collection('purchases').doc('supplier_' + receiptId + '_' + productId));
  const ledgerRefs = [...incoming.keys()].map(productId =>
    actor.orgRef.collection('financialLedger').doc('purchase_' + receiptId + '_' + productId));
  let resultingStatus = '';
  let alreadyApplied = false;
  await db.runTransaction(async tx => {
    const orderSnap = await tx.get(orderRef);
    const [receiptSnap, idemSnap, storeSnap, ...relatedSnaps] = await Promise.all([
      tx.get(receiptRef), tx.get(idemRef), tx.get(actor.storeRef),
      ...[...incoming.keys()].map(productId => tx.get(actor.storeRef.collection('products').doc(productId))),
      ...purchaseRefs.map(ref => tx.get(ref)), ...ledgerRefs.map(ref => tx.get(ref)), ...movementRefs.map(ref => tx.get(ref))
    ]);
    const lineCount = incoming.size;
    const productSnaps = relatedSnaps.slice(0, lineCount);
    const purchaseSnaps = relatedSnaps.slice(lineCount, lineCount * 2);
    const ledgerSnaps = relatedSnaps.slice(lineCount * 2, lineCount * 3);
    const movementSnaps = relatedSnaps.slice(lineCount * 3, lineCount * 4);
    if (!orderSnap.exists) fail('not-found', 'Commande fournisseur introuvable.');
    if (receiptSnap.exists || idemSnap.exists) {
      const priorReceipt = receiptSnap.exists ? receiptSnap.data() : null;
      const priorIdem = idemSnap.exists ? idemSnap.data() : null;
      const priorLines = priorReceipt && Array.isArray(priorReceipt.receivedLines)
        ? priorReceipt.receivedLines.map(line => ({ productId: line.productId, quantity: line.quantity }))
          .sort((a, b) => a.productId.localeCompare(b.productId))
        : [];
      const requestedLines = [...incoming.entries()]
        .map(([productId, receivedQuantity]) => ({ productId, quantity: receivedQuantity }))
        .sort((a, b) => a.productId.localeCompare(b.productId));
      const sameLines = priorLines.length === requestedLines.length &&
        priorLines.every((line, index) => line.productId === requestedLines[index].productId &&
          line.quantity === requestedLines[index].quantity);
      if (receiptSnap.exists && idemSnap.exists && priorReceipt.organizationId === orgId &&
          priorReceipt.storeId === storeId && priorReceipt.orderId === orderId &&
          priorIdem.orderId === orderId && priorIdem.receiptId === receiptId && sameLines) {
        const completeHistory = purchaseSnaps.every(snap => snap.exists) &&
          ledgerSnaps.every(snap => snap.exists) && movementSnaps.every(snap => snap.exists);
        if (!completeHistory) fail('data-loss', 'Réception enregistrée mais registre d’achat, mouvement de stock ou journal financier incomplet. Vérification requise.');
        for (let i = 0; i < lineCount; i++) {
          const purchase = purchaseSnaps[i].data() || {}, ledger = ledgerSnaps[i].data() || {}, movement = movementSnaps[i].data() || {};
          const productId = [...incoming.keys()][i], receivedQty = incoming.get(productId);
          if (purchase.organizationId !== orgId || purchase.storeId !== storeId || purchase.productId !== productId ||
              purchase.supplierReceiptId !== receiptId || purchase.supplierOrderId !== orderId ||
              purchase.quantity !== receivedQty || ledger.operationType !== 'purchase' ||
              ledger.operationId !== receiptId || ledger.productId !== productId || ledger.direction !== 'outflow' ||
              ledger.amount !== purchase.amount || ledger.currency !== (purchase.currency || 'GNF') ||
              movement.movementType !== 'supplier_receipt' || movement.operationId !== receiptId ||
              movement.productId !== productId || movement.quantityDelta !== receivedQty) {
            fail('data-loss', 'Historique de réception, achat ou journal financier incohérent. Vérification requise.');
          }
        }
        resultingStatus = orderSnap.data().status;
        alreadyApplied = true;
        return;
      }
      fail('already-exists', 'Cette référence ou cette clé de réception a déjà servi pour une autre opération.');
    }
    const order = orderSnap.data() || {};
    const store = storeSnap.data() || {};
    const orderCurrency = order.currency || 'GNF';
    const acceptedCurrencies = store.currencyMode === 'XOF_ONLY' ? ['XOF'] :
      store.currencyMode === 'GNF_AND_XOF' ? ['GNF','XOF'] : ['GNF'];
    if (!storeSnap.exists || store.status !== 'active' || !acceptedCurrencies.includes(orderCurrency))
      fail('failed-precondition', 'Devise de commande non autorisée ou magasin inactif.');
    if (order.workflowType !== 'supplier_order' || order.organizationId !== orgId || order.storeId !== storeId ||
        !['supplier_accepted','partially_received'].includes(order.status) || !Array.isArray(order.lines)) {
      fail('failed-precondition', 'La commande doit être acceptée avant toute réception.');
    }
    const linesByProduct = new Map(order.lines.map((line, index) => [line.productId, { line, index }]));
    if (incoming.size !== receivedLines.length) fail('invalid-argument', 'Lignes de réception invalides.');
    const nextLines = order.lines.map(line => ({ ...line }));
    const applied = [];
    let complete = true;
    for (let i = 0; i < [...incoming.keys()].length; i++) {
      const productId = [...incoming.keys()][i], receivedQty = incoming.get(productId);
      const entry = linesByProduct.get(productId), productSnap = productSnaps[i];
      if (!entry || !productSnap.exists) fail('failed-precondition', 'Produit absent de la commande ou du magasin.');
      const line = entry.line, product = productSnap.data() || {};
      if (product.organizationId !== orgId || product.storeId !== storeId ||
          (product.productId && product.productId !== productId) || !nonNegativeQty(product.quantity) ||
          !nonNegativeQty(line.quantity) || !nonNegativeQty(line.receivedQuantity || 0) ||
          quantity(line.receivedQuantity || 0) + quantity(receivedQty) > quantity(line.quantity)) {
        fail('failed-precondition', 'Quantité reçue supérieure au restant ou fiche produit invalide.');
      }
      const updatedReceived = fromUnits(quantity(line.receivedQuantity || 0) + quantity(receivedQty));
      nextLines[entry.index].receivedQuantity = updatedReceived;
      const amount = Math.round(receivedQty * line.unitCost);
      if (!positiveInt(amount)) fail('failed-precondition', 'Montant de réception invalide.');
      applied.push({ productId, receivedQty, product, amount, line });
    }
    // Une réception peut ne couvrir qu'une partie des lignes : vérifier toutes les lignes,
    // y compris celles absentes de ce lot, avant de déclarer la commande totalement reçue.
    complete = nextLines.every(line => quantity(line.receivedQuantity || 0) >= quantity(line.quantity));
    // Toutes les lectures sont terminées avant les écritures de la transaction.
    for (let i = 0; i < applied.length; i++) {
      const item = applied[i], productRef = actor.storeRef.collection('products').doc(item.productId);
      tx.update(productRef, { quantity: fromUnits(quantity(item.product.quantity) + quantity(item.receivedQty)),
        updatedAt: FieldValue.serverTimestamp() });
      tx.create(movementRefs[i], { id: movementRefs[i].id, organizationId: orgId, storeId, productId: item.productId,
        movementType: 'supplier_receipt', operationId: receiptId, quantityDelta: item.receivedQty,
        idempotencyKey: 'supplier_receipt_' + idempotencyKey, createdBy: actor.uid,
        createdAt: FieldValue.serverTimestamp() });
      tx.create(purchaseRefs[i], { id: purchaseRefs[i].id, organizationId: orgId, storeId,
        item: item.line.productName || item.product.name || item.productId, supplier: order.supplierName,
        productId: item.productId, quantity: item.receivedQty, unitPrice: item.line.unitCost,
        amount: item.amount, paidAmount: ['Espèces', 'Orange Money', 'Mobile Money'].includes(method) ? item.amount : 0,
        currency: orderCurrency, method, date: new Date().toISOString().slice(0,10),
        supplierOrderId: orderId, supplierReceiptId: receiptId, createdBy: actor.uid,
        createdAt: FieldValue.serverTimestamp() });
      tx.create(ledgerRefs[i], { id: ledgerRefs[i].id, organizationId: orgId, storeId,
        operationType: 'purchase', operationId: receiptId, productId: item.productId,
        direction: 'outflow', amount: item.amount, currency: orderCurrency, method,
        supplierName: order.supplierName, idempotencyKey: 'supplier_receipt_' + idempotencyKey,
        createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    }
    resultingStatus = complete ? 'received' : 'partially_received';
    tx.update(orderRef, { lines: nextLines, status: resultingStatus,
      updatedAt: FieldValue.serverTimestamp(), lastReceiptId: receiptId });
    tx.create(receiptRef, { id: receiptId, orderId, organizationId: orgId, storeId,
      receivedLines: [...incoming.entries()].map(([productId, quantity]) => ({ productId, quantity })),
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(idemRef, { receiptId, orderId, createdAt: FieldValue.serverTimestamp() });
    const eventRef = orderRef.collection('transitions').doc('receipt_' + receiptId);
    tx.create(eventRef, { transitionId: 'receipt_' + receiptId, fromStatus: order.status,
      toStatus: resultingStatus, reason: 'Réception fournisseur enregistrée',
      updatedBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, status: resultingStatus, receiptId, alreadyApplied };
});


/**
 * Retour fournisseur : transaction unique sur le stock, la pièce d'achat,
 * le reçu de retour, le mouvement et le journal financier.
 * Aucun avoir fournisseur n'est accepté.
 */
exports.getStoreSupplierReturnablePurchases = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'purchases:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut consulter les achats à retourner.');
  const snapshot = await actor.storeRef.collection('purchases').limit(200).get();
  const purchases = snapshot.docs.map(doc => {
    const p = doc.data() || {};
    const returned = p.returnedQuantity === undefined ? 0 : p.returnedQuantity;
    const paidAmount = p.paidAmount === undefined
      ? (['Espèces', 'Orange Money', 'Mobile Money'].includes(p.method) ? p.amount : 0)
      : p.paidAmount;
    const returnedAmount = p.returnedAmount === undefined ? 0 : p.returnedAmount;
    if (p.organizationId !== orgId || p.storeId !== storeId || p.id !== doc.id ||
        !safeId(p.productId) || !nonNegativeQty(p.quantity) || p.quantity <= 0 ||
        !nonNegativeQty(returned) || returned > p.quantity || !positiveInt(p.unitPrice) ||
        !positiveInt(p.amount) || !Number.isSafeInteger(paidAmount) || paidAmount <= 0 ||
        paidAmount > p.amount || !Number.isSafeInteger(returnedAmount) || returnedAmount < 0 ||
        returnedAmount >= paidAmount || quantity(returned) >= quantity(p.quantity)) return null;
    return { purchaseId: doc.id, productId: p.productId, item: p.item || p.productId,
      supplier: p.supplier || '', quantity: p.quantity, returnedQuantity: returned,
      remainingQuantity: fromUnits(quantity(p.quantity) - quantity(returned)),
      unitPrice: p.unitPrice, paidAmount, currency: p.currency || 'GNF' };
  }).filter(Boolean);
  return { purchases, truncated: snapshot.size === 200 };
});

exports.recordSupplierReturn = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, purchaseId, returnId, idempotencyKey, quantity: returnQty,
    method, reason } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(purchaseId) ||
      !safeId(returnId) || !safeId(idempotencyKey) ||
      !nonNegativeQty(returnQty) || returnQty <= 0 ||
      !['Espèces', 'Orange Money', 'Mobile Money'].includes(method) ||
      typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) {
    fail('invalid-argument', 'Retour fournisseur invalide : quantité, mode de remboursement ou motif incorrect.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'purchases:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut enregistrer un retour fournisseur.');
  const purchaseRef = actor.storeRef.collection('purchases').doc(purchaseId);
  const returnRef = actor.storeRef.collection('supplierReturns').doc(returnId);
  const idemRef = actor.orgRef.collection('supplierReturnIdempotency').doc(idempotencyKey);
  const returnHistoryQuery = actor.storeRef.collection('supplierReturns').where('purchaseId', '==', purchaseId);
  let response = null;
  await db.runTransaction(async tx => {
    const [purchaseSnap, returnSnap, idemSnap, returnHistorySnap] = await Promise.all([
      tx.get(purchaseRef), tx.get(returnRef), tx.get(idemRef), tx.get(returnHistoryQuery)
    ]);
    if (!purchaseSnap.exists) fail('not-found', 'Pièce d’achat fournisseur introuvable.');
    const purchase = purchaseSnap.data() || {};
    if (purchase.organizationId !== orgId || purchase.storeId !== storeId ||
        purchase.id !== purchaseId || !safeId(purchase.productId) ||
        !nonNegativeQty(purchase.quantity) || purchase.quantity <= 0 ||
        !positiveInt(purchase.unitPrice) || !positiveInt(purchase.amount) ||
        purchase.amount !== Math.round(purchase.quantity * purchase.unitPrice) ||
        (purchase.currency !== undefined && !['GNF', 'XOF'].includes(purchase.currency))) {
      fail('failed-precondition', 'Pièce d’achat incohérente : quantité, devise ou montant total non concordant.');
    }
    const paidAmount = purchase.paidAmount === undefined
      ? (['Espèces', 'Orange Money', 'Mobile Money'].includes(purchase.method) ? purchase.amount : 0)
      : purchase.paidAmount;
    if (!Number.isSafeInteger(paidAmount) || paidAmount <= 0 || paidAmount > purchase.amount) {
      fail('failed-precondition', 'Retour fournisseur refusé : aucun montant payé vérifiable sur cette pièce d’achat.');
    }
    const actualProductRef = actor.storeRef.collection('products').doc(purchase.productId);
    const movementRef = actor.orgRef.collection('stockMovements').doc('supplier_return_' + returnId);
    const ledgerRef = actor.orgRef.collection('financialLedger').doc('supplier_return_' + returnId);
    const [productSnap, movementSnap, ledgerSnap] = await Promise.all([
      tx.get(actualProductRef), tx.get(movementRef), tx.get(ledgerRef)
    ]);
    const signature = JSON.stringify({ orgId, storeId, purchaseId, returnId, returnQty, method, reason: reason.trim() });
    if (returnSnap.exists || idemSnap.exists || movementSnap.exists || ledgerSnap.exists) {
      const prior = returnSnap.exists ? returnSnap.data() || {} : {};
      const idem = idemSnap.exists ? idemSnap.data() || {} : {};
      const movement = movementSnap.exists ? movementSnap.data() || {} : {};
      const ledger = ledgerSnap.exists ? ledgerSnap.data() || {} : {};
      if (returnSnap.exists && idemSnap.exists && movementSnap.exists && ledgerSnap.exists &&
          idem.signature === signature && prior.purchaseId === purchaseId &&
          prior.quantity === returnQty && prior.method === method &&
          movement.movementType === 'supplier_return' && movement.operationId === returnId &&
          movement.productId === purchase.productId && movement.quantityDelta === -returnQty &&
          ledger.operationType === 'supplier_return' && ledger.operationId === returnId &&
          positiveInt(prior.refundAmount) && prior.refundAmount <= paidAmount &&
          ledger.direction === 'inflow' && ledger.amount === prior.refundAmount &&
          ledger.currency === (purchase.currency || 'GNF')) {
        response = { ok: true, returnId, refundAmount: prior.refundAmount, currency: purchase.currency || 'GNF', alreadyApplied: true };
        return;
      }
      fail('data-loss', 'Retour déjà référencé mais historique de stock ou financier incomplet/incohérent.');
    }
    if (!productSnap.exists) fail('not-found', 'Produit du retour introuvable dans ce magasin.');
    const product = productSnap.data() || {};
    if (product.organizationId !== orgId || product.storeId !== storeId ||
        (product.productId && product.productId !== purchase.productId) ||
        !nonNegativeQty(product.quantity)) {
      fail('failed-precondition', 'Fiche produit ou stock invalide.');
    }
    const alreadyReturned = purchase.returnedQuantity === undefined ? 0 : purchase.returnedQuantity;
    const recordedReturnedAmount = purchase.returnedAmount === undefined ? 0 : purchase.returnedAmount;
    let historyQty = 0, historyAmount = 0;
    const seenReturnIds = new Set();
    for (const returnDoc of returnHistorySnap.docs) {
      const row = returnDoc.data() || {};
      if (row.id !== returnDoc.id || row.organizationId !== orgId || row.storeId !== storeId ||
          row.purchaseId !== purchaseId || row.productId !== purchase.productId ||
          !nonNegativeQty(row.quantity) || row.quantity <= 0 || !positiveInt(row.refundAmount) ||
          row.refundAmount !== Math.round(row.quantity * purchase.unitPrice) ||
          row.currency !== (purchase.currency || 'GNF') || seenReturnIds.has(row.id)) {
        fail('failed-precondition', 'Historique des retours fournisseur incohérent : vérification nécessaire.');
      }
      seenReturnIds.add(row.id);
      historyQty += quantity(row.quantity);
      historyAmount += row.refundAmount;
      if (!Number.isSafeInteger(historyQty) || !Number.isSafeInteger(historyAmount)) {
        fail('failed-precondition', 'Cumul des retours fournisseur invalide.');
      }
    }
    if (!nonNegativeQty(alreadyReturned) || alreadyReturned > purchase.quantity ||
        !Number.isSafeInteger(recordedReturnedAmount) || recordedReturnedAmount < 0 ||
        historyQty !== quantity(alreadyReturned) || historyAmount !== recordedReturnedAmount ||
        historyQty > quantity(purchase.quantity) ||
        historyAmount > paidAmount ||
        historyQty + quantity(returnQty) > quantity(purchase.quantity)) {
      fail('failed-precondition', 'Le cumul des retours ne correspond pas aux pièces justificatives ou dépasse la quantité reçue.');
    }
    if (quantity(product.quantity) < quantity(returnQty)) {
      fail('failed-precondition', 'Stock insuffisant : les articles retournés ne sont plus disponibles.');
    }
    const refundAmount = Math.round(returnQty * purchase.unitPrice);
    if (!positiveInt(refundAmount) || historyAmount + refundAmount > paidAmount) {
      fail('failed-precondition', 'Le remboursement cumulé dépasserait le montant réellement payé au fournisseur.');
    }
    const nextReturned = fromUnits(quantity(alreadyReturned) + quantity(returnQty));
    tx.update(actualProductRef, { quantity: fromUnits(quantity(product.quantity) - quantity(returnQty)),
      updatedAt: FieldValue.serverTimestamp() });
    tx.update(purchaseRef, { returnedQuantity: nextReturned,
      returnedAmount: (purchase.returnedAmount || 0) + refundAmount,
      updatedAt: FieldValue.serverTimestamp() });
    tx.create(returnRef, { id: returnId, organizationId: orgId, storeId, purchaseId,
      productId: purchase.productId, supplierName: purchase.supplier || '',
      quantity: returnQty, refundAmount, currency: purchase.currency || 'GNF',
      method, reason: reason.trim(), createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(movementRef, { id: movementRef.id, organizationId: orgId, storeId,
      productId: purchase.productId, movementType: 'supplier_return', operationId: returnId,
      quantityDelta: -returnQty, idempotencyKey: 'supplier_return_' + idempotencyKey,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(ledgerRef, { id: ledgerRef.id, organizationId: orgId, storeId,
      operationType: 'supplier_return', operationId: returnId, direction: 'inflow',
      amount: refundAmount, currency: purchase.currency || 'GNF', method,
      purchaseId, supplierName: purchase.supplier || '',
      idempotencyKey, createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(idemRef, { returnId, signature, purchaseId, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp() });
    response = { ok: true, returnId, refundAmount, currency: purchase.currency || 'GNF', alreadyApplied: false };
  });
  return response;
});


// Retour client transactionnel : le montant remboursé ne peut jamais dépasser
// les sommes réellement encaissées sur la vente. La partie encore à crédit
// n'est pas remboursable en espèces ou Mobile Money.
exports.getStoreCustomerReturnableSales = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'sales:cancel');
  const snapshot = await actor.storeRef.collection('sales').limit(200).get();
  const sales = snapshot.docs.map(doc => {
    const sale = doc.data() || {};
    const returned = sale.returnedQuantity === undefined ? 0 : sale.returnedQuantity;
    const paidAmount = sale.paidAmount === undefined ? 0 : sale.paidAmount;
    if (sale.organizationId !== orgId || sale.storeId !== storeId || sale.id !== doc.id ||
        sale.cancelledAt || !safeId(sale.productId) || !nonNegativeQty(sale.quantity) ||
        sale.quantity <= 0 || !positiveInt(sale.unitPrice) || !positiveInt(sale.total) ||
        sale.total !== Math.round(sale.quantity * sale.unitPrice) ||
        !nonNegativeQty(returned) || returned >= sale.quantity ||
        !Number.isSafeInteger(paidAmount) || paidAmount < 0 || paidAmount > sale.total) return null;
    const remainingQuantity = fromUnits(quantity(sale.quantity) - quantity(returned));
    return { saleId: doc.id, productId: sale.productId,
      productName: typeof sale.productName === 'string' ? sale.productName : sale.productId,
      quantity: sale.quantity, returnedQuantity: returned,
      remainingQuantity, maxReturnQuantity: remainingQuantity,
      unitPrice: sale.unitPrice, total: sale.total, paidAmount,
      currency: sale.currency || 'GNF', clientId: sale.clientId || null,
      clientName: sale.clientName || '' };
  }).filter(Boolean);
  return { sales, truncated: snapshot.size === 200 };
});

exports.recordStoreCustomerReturn = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, saleId, returnId, idempotencyKey, quantity: returnQty,
    method, reason } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(saleId) ||
      !safeId(returnId) || !safeId(idempotencyKey) ||
      !nonNegativeQty(returnQty) || returnQty <= 0 ||
      !['Espèces', 'Orange Money', 'Mobile Money', 'Avoir client'].includes(method) ||
      typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) {
    fail('invalid-argument', 'Retour client invalide : quantité, mode ou motif incorrect.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'sales:cancel');
  const saleRef = actor.storeRef.collection('sales').doc(saleId);
  const returnRef = actor.storeRef.collection('customerReturns').doc(returnId);
  const idemRef = actor.orgRef.collection('customerReturnIdempotency').doc(idempotencyKey);
  const historyQuery = actor.storeRef.collection('customerReturns').where('saleId', '==', saleId);
  let response = null;
  await db.runTransaction(async tx => {
    const [saleSnap, returnSnap, idemSnap, historySnap] = await Promise.all([
      tx.get(saleRef), tx.get(returnRef), tx.get(idemRef), tx.get(historyQuery)
    ]);
    if (!saleSnap.exists) fail('not-found', 'Vente introuvable.');
    const sale = saleSnap.data() || {};
    const salePaid = sale.paidAmount === undefined ? 0 : sale.paidAmount;
    const originalCredit = sale.creditAmount === undefined ? Math.max(0, sale.total - salePaid) : sale.creditAmount;
    if (sale.organizationId !== orgId || sale.storeId !== storeId || sale.id !== saleId ||
        sale.cancelledAt || !safeId(sale.productId) || !nonNegativeQty(sale.quantity) ||
        sale.quantity <= 0 || !positiveInt(sale.unitPrice) || !positiveInt(sale.total) ||
        sale.total !== Math.round(sale.quantity * sale.unitPrice) ||
        !Number.isSafeInteger(salePaid) || salePaid < 0 || salePaid > sale.total ||
        !Number.isSafeInteger(originalCredit) || originalCredit < 0 ||
        salePaid + originalCredit !== sale.total) {
      fail('failed-precondition', 'Vente ou ventilation entre montant encaissé et crédit incohérente : retour refusé.');
    }
    const signature = JSON.stringify({ orgId, storeId, saleId, returnId, qty: quantity(returnQty), method, reason: reason.trim() });
    const productRef = actor.storeRef.collection('products').doc(sale.productId);
    const debtId = originalCredit > 0 ? (sale.debtId || 'debt_' + saleId) : null;
    if (originalCredit > 0 && !safeId(debtId)) fail('failed-precondition', 'Référence de dette invalide.');
    const debtRef = debtId ? actor.storeRef.collection('debts').doc(debtId) : null;
    const paymentHistoryQuery = debtId ? db.collectionGroup('payments')
      .where('organizationId', '==', orgId).where('debtId', '==', debtId) : null;
    const [productSnap, debtSnap, paymentHistorySnap] = await Promise.all([
      tx.get(productRef), debtRef ? tx.get(debtRef) : Promise.resolve(null),
      paymentHistoryQuery ? tx.get(paymentHistoryQuery) : Promise.resolve(null)
    ]);
    const movementRef = actor.orgRef.collection('stockMovements').doc('customer_return_' + returnId);
    const ledgerRef = actor.orgRef.collection('financialLedger').doc('customer_return_' + returnId);
    const creditRef = actor.storeRef.collection('customerCredits').doc('return_' + returnId);
    const creditSnap = method === 'Avoir client' ? await tx.get(creditRef) : null;
    if (returnSnap.exists || idemSnap.exists) {
      const prior = returnSnap.exists ? returnSnap.data() : null;
      const idem = idemSnap.exists ? idemSnap.data() : null;
      if (!prior || !idem || idem.returnId !== returnId || idem.signature !== signature ||
          prior.signature !== signature || prior.saleId !== saleId ||
          prior.quantity !== returnQty || prior.method !== method) {
        fail('already-exists', 'Cette référence de retour ou sa clé d’idempotence est déjà utilisée.');
      }
      const [movementSnap, ledgerSnap] = await Promise.all([tx.get(movementRef), tx.get(ledgerRef)]);
      const movement = movementSnap.exists ? movementSnap.data() : {};
      const ledger = ledgerSnap.exists ? ledgerSnap.data() : {};
      const expectedLedgerAmount = prior.refundAmount > 0 ? prior.refundAmount : prior.debtReductionAmount;
      const expectedOperation = prior.refundAmount > 0
        ? (method === 'Avoir client' ? 'customer_return_credit' : 'customer_return_refund')
        : 'customer_return_debt_reduction';
      if (!movementSnap.exists || !ledgerSnap.exists ||
          movement.movementType !== 'customer_return' || movement.operationId !== returnId ||
          movement.organizationId !== orgId || movement.storeId !== storeId ||
          movement.productId !== sale.productId || movement.quantityDelta !== returnQty ||
          ledger.operationType !== expectedOperation || ledger.operationId !== returnId ||
          ledger.amount !== expectedLedgerAmount || ledger.grossReturnAmount !== prior.grossReturnAmount ||
          ledger.debtReductionAmount !== prior.debtReductionAmount ||
          ledger.refundAmount !== prior.refundAmount || ledger.method !== method || ledger.saleId !== saleId ||
          (prior.refundAmount > 0 && method === 'Avoir client' &&
            (!creditSnap || !creditSnap.exists || creditSnap.data().type !== 'issued' ||
             creditSnap.data().sourceReturnId !== returnId ||
             creditSnap.data().clientId !== sale.clientId ||
             creditSnap.data().amount !== prior.refundAmount))) {
        fail('data-loss', 'Retour référencé mais justificatif, avoir, mouvement ou journal financier incomplet.');
      }
      response = { ok: true, returnId, refundAmount: prior.refundAmount,
        grossReturnAmount: prior.grossReturnAmount,
        debtReductionAmount: prior.debtReductionAmount,
        currency: prior.currency, alreadyApplied: true };
      return;
    }
    if (!productSnap.exists) fail('failed-precondition', 'Produit lié à la vente introuvable.');
    const product = productSnap.data() || {};
    if (product.organizationId !== orgId || product.storeId !== storeId ||
        !nonNegativeQty(product.quantity)) {
      fail('failed-precondition', 'Fiche produit ou stock incohérent.');
    }
    let returnedUnits = 0, refundedPaid = 0, grossReturned = 0, priorDebtReductions = 0;
    for (const doc of historySnap.docs) {
      const prior = doc.data() || {};
      const priorGross = prior.grossReturnAmount === undefined ? prior.refundAmount : prior.grossReturnAmount;
      const priorDebtReduction = prior.debtReductionAmount === undefined ? 0 : prior.debtReductionAmount;
      if (prior.organizationId !== orgId || prior.storeId !== storeId ||
          prior.saleId !== saleId || !nonNegativeQty(prior.quantity) || prior.quantity <= 0 ||
          !positiveInt(priorGross) || !Number.isSafeInteger(prior.refundAmount) || prior.refundAmount < 0 ||
          !Number.isSafeInteger(priorDebtReduction) || priorDebtReduction < 0 ||
          priorGross !== Math.round(prior.quantity * sale.unitPrice) ||
          prior.refundAmount + priorDebtReduction !== priorGross ||
          !['Espèces', 'Orange Money', 'Mobile Money', 'Avoir client'].includes(prior.method)) {
        fail('failed-precondition', 'Historique des retours client incohérent.');
      }
      returnedUnits += quantity(prior.quantity);
      refundedPaid += prior.refundAmount;
      grossReturned += priorGross;
      priorDebtReductions += priorDebtReduction;
      if (![returnedUnits, refundedPaid, grossReturned, priorDebtReductions].every(Number.isSafeInteger)) {
        fail('failed-precondition', 'Historique des retours dépasse les limites autorisées.');
      }
    }
    const storedReturnedQuantity = sale.returnedQuantity === undefined ? 0 : sale.returnedQuantity;
    const storedRefundedPaidAmount = sale.refundedPaidAmount === undefined ? 0 : sale.refundedPaidAmount;
    const storedGrossReturned = sale.returnedGrossAmount === undefined ? grossReturned : sale.returnedGrossAmount;
    const storedDebtReduction = sale.debtReducedAmount === undefined ? priorDebtReductions : sale.debtReducedAmount;
    if (!nonNegativeQty(storedReturnedQuantity) ||
        !Number.isSafeInteger(storedRefundedPaidAmount) || storedRefundedPaidAmount < 0 ||
        quantity(storedReturnedQuantity) !== returnedUnits ||
        storedRefundedPaidAmount !== refundedPaid ||
        storedGrossReturned !== grossReturned || storedDebtReduction !== priorDebtReductions ||
        (sale.returnedAmount !== undefined && sale.returnedAmount !== refundedPaid)) {
      fail('failed-precondition', 'Les cumuls de retour de la vente ne correspondent pas aux justificatifs enregistrés. Retour bloqué.');
    }
    if (returnedUnits + quantity(returnQty) > quantity(sale.quantity)) {
      fail('failed-precondition', 'La quantité retournée dépasse la quantité vendue restante.');
    }
    const grossReturnAmount = Math.round(returnQty * sale.unitPrice);
    if (!positiveInt(grossReturnAmount)) fail('failed-precondition', 'Valeur totale du retour invalide.');
    let debtReductionAmount = 0, debtPaid = 0, debtRemaining = 0;
    if (debtId) {
      if (!debtSnap || !debtSnap.exists) fail('failed-precondition', 'Dette liée à la vente introuvable : retour bloqué.');
      const debt = debtSnap.data() || {};
      if (debt.organizationId !== orgId || debt.storeId !== storeId ||
          debt.saleId !== saleId || debt.clientId !== sale.clientId ||
          !positiveInt(debt.amount)) fail('failed-precondition', 'Dette liée à la vente incohérente.');
      const seenPaymentIds = new Set(), seenPaymentKeys = new Set();
      for (const paymentDoc of paymentHistorySnap.docs) {
        const payment = paymentDoc.data() || {};
        const paymentStoreId = paymentDoc.ref.parent.parent && paymentDoc.ref.parent.parent.id;
        if (payment.organizationId !== orgId || payment.debtId !== debtId ||
            payment.clientId !== debt.clientId || (payment.debtStoreId || payment.storeId) !== storeId ||
            !safeId(payment.storeId) || payment.storeId !== paymentStoreId ||
            !safeId(payment.id) || seenPaymentIds.has(payment.id) ||
            !safeId(payment.idempotencyKey) || seenPaymentKeys.has(payment.idempotencyKey) ||
            !positiveInt(payment.amount) || !safeId(payment.createdBy) ||
            payment.status === 'reversed' || payment.reversedAt !== undefined || payment.reversalId !== undefined) {
          fail('failed-precondition', 'Historique des paiements de la dette invalide : retour bloqué.');
        }
        seenPaymentIds.add(payment.id); seenPaymentKeys.add(payment.idempotencyKey);
        debtPaid += payment.amount;
        if (!Number.isSafeInteger(debtPaid)) fail('failed-precondition', 'Total des paiements de dette invalide.');
      }
      if (debt.amount !== originalCredit - priorDebtReductions || debtPaid > debt.amount ||
          (debt.paidAmount !== undefined && debt.paidAmount !== debtPaid) ||
          (debt.remaining !== undefined && debt.remaining !== debt.amount - debtPaid)) {
        fail('failed-precondition', 'Le solde de la dette ne correspond pas à ses paiements et retours précédents.');
      }
      debtRemaining = debt.amount - debtPaid;
      debtReductionAmount = Math.min(grossReturnAmount, debtRemaining);
    }
    const refundAmount = grossReturnAmount - debtReductionAmount;
    if (!Number.isSafeInteger(refundAmount) || refundAmount < 0 ||
        refundedPaid + refundAmount > salePaid + debtPaid) {
      fail('failed-precondition', 'Le remboursement dépasserait les sommes réellement encaissées.');
    }
    const nextStock = quantity(product.quantity) + quantity(returnQty);
    if (!Number.isSafeInteger(nextStock)) fail('failed-precondition', 'Quantité de stock restaurée invalide.');
    const currency = sale.currency || 'GNF';
    if (!['GNF', 'XOF'].includes(currency)) fail('failed-precondition', 'Devise de vente non prise en charge.');
    if (method === 'Avoir client' && refundAmount > 0 && !safeId(sale.clientId)) {
      fail('failed-precondition', 'Un avoir exige un client identifié sur la vente.');
    }
    if (creditSnap && creditSnap.exists) fail('already-exists', 'Avoir de retour déjà existant sans retour correspondant.');
    tx.update(productRef, { quantity: fromUnits(nextStock), updatedAt: FieldValue.serverTimestamp() });
    if (debtId && debtReductionAmount > 0) {
      const debtAmountAfter = debtSnap.data().amount - debtReductionAmount;
      const debtRemainingAfter = debtAmountAfter - debtPaid;
      tx.update(debtRef, { amount: debtAmountAfter, paidAmount: debtPaid,
        remaining: debtRemainingAfter, status: debtRemainingAfter === 0 ? 'paid' : (debtPaid ? 'partially_paid' : 'unpaid'),
        updatedAt: FieldValue.serverTimestamp() });
    }
    tx.update(saleRef, { returnedQuantity: fromUnits(returnedUnits + quantity(returnQty)),
      returnedAmount: refundedPaid + refundAmount,
      refundedPaidAmount: refundedPaid + refundAmount,
      returnedGrossAmount: grossReturned + grossReturnAmount,
      debtReducedAmount: priorDebtReductions + debtReductionAmount,
      updatedAt: FieldValue.serverTimestamp() });
    tx.create(returnRef, { id: returnId, organizationId: orgId, storeId, saleId,
      productId: sale.productId, clientId: sale.clientId || null,
      quantity: returnQty, grossReturnAmount, debtReductionAmount, refundAmount,
      currency, method, reason: reason.trim(), signature,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(movementRef, { id: movementRef.id, organizationId: orgId, storeId,
      productId: sale.productId, movementType: 'customer_return', operationId: returnId,
      quantityDelta: returnQty, idempotencyKey: 'customer_return_' + idempotencyKey,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(ledgerRef, { id: ledgerRef.id, organizationId: orgId, storeId,
      operationType: refundAmount === 0 ? 'customer_return_debt_reduction' :
        (method === 'Avoir client' ? 'customer_return_credit' : 'customer_return_refund'),
      operationId: returnId, direction: refundAmount === 0 || method === 'Avoir client' ? 'non_cash' : 'outflow',
      amount: refundAmount > 0 ? refundAmount : debtReductionAmount,
      grossReturnAmount, debtReductionAmount, refundAmount,
      currency, method, saleId, clientId: sale.clientId || null,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    if (method === 'Avoir client' && refundAmount > 0) {
      tx.create(creditRef, { id: creditRef.id, organizationId: orgId, storeId,
        clientId: sale.clientId, type: 'issued', amount: refundAmount, currency,
        date: new Date().toISOString().slice(0, 10), sourceReturnId: returnId,
        createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    }
    tx.create(idemRef, { returnId, signature, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp() });
    response = { ok: true, returnId, grossReturnAmount, debtReductionAmount,
      refundAmount, currency, alreadyApplied: false,
      creditId: method === 'Avoir client' && refundAmount > 0 ? creditRef.id : null };
  });
  return response;
});

exports.getStoreOpenDebts = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'debts:read');
  const snapshot = await actor.storeRef.collection('debts').limit(200).get();
  const debts = snapshot.docs.map(doc => {
    const d = doc.data();
    if (d.organizationId !== orgId || d.storeId !== storeId || d.cancelledAt ||
        !safeId(d.clientId) || !positiveInt(d.amount)) return null;
    const paid = d.paidAmount === undefined ? 0 : d.paidAmount;
    const remaining = d.remaining === undefined ? d.amount - paid : d.remaining;
    if (!Number.isSafeInteger(paid) || paid < 0 || paid > d.amount ||
        !Number.isSafeInteger(remaining) || remaining !== d.amount - paid || remaining <= 0 ||
        !['unpaid', 'partial', undefined].includes(d.status)) return null;
    return { debtId: doc.id, clientId: d.clientId, amount: d.amount,
      paidAmount: paid, remaining, status: d.status || (paid ? 'partial' : 'unpaid') };
  }).filter(Boolean);
  return { debts, truncated: snapshot.size === 200 };
});


exports.getStoreSaleCatalog = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'products:read');
  const snapshot = await actor.storeRef.collection('products').limit(200).get();
  const products = snapshot.docs.map(doc => {
    const p = doc.data() || {};
    if (p.organizationId !== orgId || p.storeId !== storeId ||
        (p.productId && p.productId !== doc.id) ||
        !nonNegativeQty(p.quantity) || !positiveInt(p.salePrice)) return null;
    return { productId: doc.id, name: typeof p.name === 'string' ? p.name : doc.id,
      sku: typeof p.sku === 'string' ? p.sku : '', quantity: p.quantity, salePrice: p.salePrice };
  }).filter(Boolean);
  return { products, truncated: snapshot.size === 200 };
});

exports.recordStoreSale = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, saleId, idempotencyKey, productId, quantity: qty,
    method, cashAmount=0, mobileAmount=0, clientName='', clientPhone='' } = request.data || {};
  if (!safeId(saleId) || !safeId(idempotencyKey) || !safeId(productId) ||
      !nonNegativeQty(qty) || qty <= 0 ||
      !['Espèces','Orange Money','Mobile Money','Crédit client','Mixte'].includes(method) ||
      !Number.isSafeInteger(cashAmount) || cashAmount < 0 ||
      !Number.isSafeInteger(mobileAmount) || mobileAmount < 0 ||
      typeof clientName !== 'string' || clientName.trim().length > 120 ||
      typeof clientPhone !== 'string' || clientPhone.trim().length > 30) {
    fail('invalid-argument', 'Informations de vente invalides.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'sales:create');
  const productRef = actor.storeRef.collection('products').doc(productId);
  const saleRef = actor.storeRef.collection('sales').doc(saleId);
  const debtRef = actor.storeRef.collection('debts').doc('debt_' + saleId);
  const idemRef = actor.orgRef.collection('saleIdempotency').doc(idempotencyKey);
  const movementRef = actor.orgRef.collection('stockMovements').doc('sale_' + saleId);
  const ledgerRef = actor.orgRef.collection('financialLedger').doc('sale_' + saleId);
  const qtyUnits = quantity(qty);
  const clientRef = clientName.trim() ? actor.storeRef.collection('clients').doc() : null;
  let response = null;
  await db.runTransaction(async tx => {
    const [productSnap, saleSnap, debtSnap, idemSnap, movementSnap, ledgerSnap] = await Promise.all([
      tx.get(productRef), tx.get(saleRef), tx.get(debtRef), tx.get(idemRef), tx.get(movementRef), tx.get(ledgerRef)
    ]);
    const signature = JSON.stringify({orgId,storeId,saleId,productId,qtyUnits,method,cashAmount,mobileAmount,
      clientName:clientName.trim(),clientPhone:clientPhone.trim()});
    if (idemSnap.exists || saleSnap.exists || movementSnap.exists || ledgerSnap.exists) {
      const prior = idemSnap.exists ? idemSnap.data() : {};
      const priorLedger = ledgerSnap.exists ? ledgerSnap.data() : {};
      if (prior.signature === signature && saleSnap.exists && movementSnap.exists && ledgerSnap.exists &&
          priorLedger.operationType === 'sale' && priorLedger.operationId === saleId &&
          priorLedger.amount === prior.total && priorLedger.currency === 'GNF') {
        response = { ok:true, saleId, total:prior.total, debtId:prior.debtId || null, alreadyApplied:true };
        return;
      }
      fail('already-exists', 'Cette vente ou sa clé d’idempotence est déjà utilisée.');
    }
    if (!productSnap.exists) fail('not-found', 'Produit introuvable dans ce magasin.');
    const product = productSnap.data() || {};
    if (product.organizationId !== orgId || product.storeId !== storeId ||
        (product.productId && product.productId !== productId) ||
        !nonNegativeQty(product.quantity) || !positiveInt(product.salePrice)) {
      fail('failed-precondition', 'Fiche produit ou stock invalide.');
    }
    const availableUnits = quantity(product.quantity);
    if (qtyUnits > availableUnits) fail('failed-precondition', 'Stock insuffisant pour cette vente.');
    const unitPrice = product.salePrice;
    const total = Math.round((qtyUnits / 100) * unitPrice);
    if (!positiveInt(total)) fail('failed-precondition', 'Montant total de vente invalide.');
    let paidAmount = 0;
    if (method === 'Espèces' || method === 'Orange Money' || method === 'Mobile Money') paidAmount = total;
    else if (method === 'Mixte') paidAmount = cashAmount + mobileAmount;
    if (paidAmount > total || (method === 'Mixte' && paidAmount <= 0)) {
      fail('invalid-argument', 'Le montant encaissé est supérieur au total ou invalide.');
    }
    const creditAmount = total - paidAmount;
    if (creditAmount > 0) {
      if (!clientName.trim()) fail('invalid-argument', 'Le nom du client est obligatoire pour une vente à crédit.');
      if (actor.role === 'seller' && !(actor.member.permissions || []).includes('debts:create')) {
        fail('permission-denied', 'Permission de créer une dette manquante.');
      }
      if (debtSnap.exists) fail('already-exists', 'La dette liée à cette vente existe déjà.');
      tx.create(clientRef, { id:clientRef.id, organizationId:orgId, storeId,
        name:clientName.trim(), phone:clientPhone.trim(), createdBy:actor.uid,
        createdAt:FieldValue.serverTimestamp() });
      tx.create(debtRef, { id:debtRef.id, organizationId:orgId, storeId, saleId,
        clientId:clientRef.id, clientName:clientName.trim(), amount:creditAmount,
        paidAmount:0, remaining:creditAmount, status:'unpaid',
        description:'Crédit lié à la vente '+saleId, createdBy:actor.uid,
        createdAt:FieldValue.serverTimestamp(), updatedAt:FieldValue.serverTimestamp() });
    }
    tx.update(productRef, { quantity:fromUnits(availableUnits-qtyUnits), updatedAt:FieldValue.serverTimestamp() });
    const recordedCashAmount = method==='Mixte'?cashAmount:(method==='Espèces'?total:0);
    const recordedMobileAmount = method==='Mixte'?mobileAmount:(['Orange Money','Mobile Money'].includes(method)?total:0);
    tx.create(saleRef, { id:saleId, organizationId:orgId, storeId, productId,
      productName:product.name || productId, quantity:qty, unitPrice, total, method,
      saleType:creditAmount>0?'credit':'paid',
      paidAmount, creditAmount, debtId:creditAmount>0?debtRef.id:null,
      clientId:creditAmount>0?clientRef.id:null, clientName:creditAmount>0?clientName.trim():null,
      cashAmount:recordedCashAmount, mobileAmount:recordedMobileAmount,
      cashPart:recordedCashAmount, mobilePart:recordedMobileAmount,
      createdBy:actor.uid, createdAt:FieldValue.serverTimestamp(), cancelledAt:null });
    tx.create(movementRef, { id:movementRef.id, organizationId:orgId, storeId, productId,
      movementType:'sale', operationId:saleId, quantityDelta:-qty,
      idempotencyKey:'sale_'+idempotencyKey, createdBy:actor.uid,
      createdAt:FieldValue.serverTimestamp() });
    tx.create(ledgerRef, { id:ledgerRef.id, organizationId:orgId, storeId,
      operationType:'sale', operationId:saleId, direction:'sale', amount:total,
      grossAmount:total, paidAmount, creditAmount, currency:'GNF', method,
      cashAmount:recordedCashAmount, mobileAmount:recordedMobileAmount,
      createdBy:actor.uid, createdAt:FieldValue.serverTimestamp() });
    tx.create(idemRef, { saleId, signature, total, debtId:creditAmount>0?debtRef.id:null,
      createdBy:actor.uid, createdAt:FieldValue.serverTimestamp() });
    response = { ok:true, saleId, total, debtId:creditAmount>0?debtRef.id:null, alreadyApplied:false };
  });
  return response;
});

exports.recordStoreExpense = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, expenseId, idempotencyKey } = request.data || {};
  const { normalizeStoreExpense } = require('./financial-ledger');
  if (!safeId(orgId) || !safeId(storeId) || !safeId(expenseId) || !safeId(idempotencyKey)) {
    fail('invalid-argument', 'Référence de dépense invalide.');
  }
  let expense;
  try {
    expense = normalizeStoreExpense(request.data || {});
  } catch (error) {
    fail('invalid-argument', error.message || 'Données de dépense invalides.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'expenses:create');
  const expenseRef = actor.storeRef.collection('expenses').doc(expenseId);
  const idemRef = actor.orgRef.collection('expenseIdempotency').doc(idempotencyKey);
  const ledgerRef = actor.orgRef.collection('financialLedger').doc('expense_' + expenseId);
  let response = null;
  await db.runTransaction(async tx => {
    const [storeSnap, expenseSnap, idemSnap, ledgerSnap] = await Promise.all([
      tx.get(actor.storeRef), tx.get(expenseRef), tx.get(idemRef), tx.get(ledgerRef)
    ]);
    if (!storeSnap.exists || storeSnap.data().status !== 'active') {
      fail('failed-precondition', 'Magasin inactif : dépense refusée.');
    }
    const store = storeSnap.data() || {};
    const acceptedCurrencies = store.currencyMode === 'XOF_ONLY' ? ['XOF'] :
      store.currencyMode === 'GNF_AND_XOF' ? ['GNF', 'XOF'] : ['GNF'];
    if (!acceptedCurrencies.includes(expense.currency)) {
      fail('failed-precondition', 'La devise de cette dépense n’est pas autorisée pour ce magasin.');
    }
    const signature = JSON.stringify({ orgId, storeId, ...expense });
    if (expenseSnap.exists || idemSnap.exists || ledgerSnap.exists) {
      const prior = idemSnap.exists ? idemSnap.data() : {};
      const priorExpense = expenseSnap.exists ? expenseSnap.data() : {};
      const priorLedger = ledgerSnap.exists ? ledgerSnap.data() : {};
      if (prior.signature === signature && expenseSnap.exists && ledgerSnap.exists) {
        const expenseMatches = priorExpense.organizationId === orgId && priorExpense.storeId === storeId &&
          priorExpense.id === expenseId && priorExpense.amount === expense.amount &&
          priorExpense.currency === expense.currency && priorExpense.description === expense.description;
        const ledgerMatches = priorLedger.organizationId === orgId && priorLedger.storeId === storeId &&
          priorLedger.operationType === 'expense' && priorLedger.operationId === expenseId &&
          priorLedger.direction === 'outflow' && priorLedger.amount === expense.amount &&
          priorLedger.currency === expense.currency && priorLedger.idempotencyKey === idempotencyKey;
        if (!expenseMatches || !ledgerMatches) fail('data-loss', 'Dépense déjà référencée mais registre financier incohérent. Vérification requise.');
        response = { ok: true, expenseId, alreadyApplied: true };
        return;
      }
      fail('already-exists', 'Cette dépense ou sa clé d’idempotence est déjà utilisée.');
    }
    tx.create(expenseRef, {
      id: expenseId, organizationId: orgId, storeId, ...expense,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp()
    });
    tx.create(ledgerRef, {
      id: ledgerRef.id, organizationId: orgId, storeId,
      operationType: 'expense', operationId: expenseId, direction: 'outflow',
      amount: expense.amount, currency: expense.currency, category: expense.category,
      method: expense.method, idempotencyKey, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp()
    });
    tx.create(idemRef, {
      expenseId, signature, storeId, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp()
    });
    response = { ok: true, expenseId, alreadyApplied: false };
  });
  return response;
});

exports.getStoreCancellableCreditSales = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  const actor = await actorFor.call(request, orgId, storeId, 'sales:read');
  const snapshot = await actor.storeRef.collection('sales').limit(200).get();
  const sales = snapshot.docs.map(doc => {
    const sale = doc.data() || {};
    if (sale.organizationId !== orgId || sale.storeId !== storeId ||
        sale.saleType !== 'credit' || sale.paidAmount !== 0 || sale.cancelledAt ||
        !safeId(sale.id) || sale.id !== doc.id || !safeId(sale.debtId) ||
        !safeId(sale.productId) || !nonNegativeQty(sale.quantity)) return null;
    return { saleId: doc.id, productName: typeof sale.productName === 'string' ? sale.productName : doc.id,
      quantity: sale.quantity, total: sale.total, creditAmount: sale.creditAmount, date: sale.date || null };
  }).filter(Boolean);
  return { sales, truncated: snapshot.size === 200 };
});

exports.cancelUnpaidStoreCreditSale = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, saleId, idempotencyKey } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(saleId) || !safeId(idempotencyKey)) {
    fail('invalid-argument', 'Référence d’annulation invalide.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'sales:cancel');
  const saleRef = actor.storeRef.collection('sales').doc(saleId);
  const initialSaleSnap = await saleRef.get();
  if (!initialSaleSnap.exists) fail('not-found', 'Vente introuvable.');
  const initialSale = initialSaleSnap.data() || {};
  if (!safeId(initialSale.debtId) || !safeId(initialSale.productId)) {
    fail('failed-precondition', 'Vente non éligible à cette annulation sécurisée.');
  }
  const debtRef = actor.storeRef.collection('debts').doc(initialSale.debtId);
  const productRef = actor.storeRef.collection('products').doc(initialSale.productId);
  const idemRef = actor.orgRef.collection('saleCancellationIdempotency').doc(idempotencyKey);
  const movementRef = actor.orgRef.collection('stockMovements').doc('sale_cancel_' + saleId);
  const ledgerRef = actor.orgRef.collection('financialLedger').doc('sale_cancellation_' + saleId);
  const paymentHistory = db.collectionGroup('payments')
    .where('organizationId', '==', orgId).where('debtId', '==', initialSale.debtId);
  const signature = JSON.stringify({ orgId, storeId, saleId });
  let response = null;
  await db.runTransaction(async tx => {
    const [saleSnap, debtSnap, productSnap, idemSnap, movementSnap, ledgerSnap, paymentsSnap] = await Promise.all([
      tx.get(saleRef), tx.get(debtRef), tx.get(productRef), tx.get(idemRef),
      tx.get(movementRef), tx.get(ledgerRef), tx.get(paymentHistory)
    ]);
    if (!saleSnap.exists) fail('not-found', 'Vente introuvable.');
    const sale = saleSnap.data() || {};
    if (idemSnap.exists || movementSnap.exists || ledgerSnap.exists) {
      const prior = idemSnap.exists ? idemSnap.data() : {};
      const priorDebt = debtSnap.exists ? debtSnap.data() : {};
      const priorMovement = movementSnap.exists ? movementSnap.data() : {};
      const priorLedger = ledgerSnap.exists ? ledgerSnap.data() : {};
      if (prior.signature === signature && sale.cancelledAt && debtSnap.exists && movementSnap.exists && ledgerSnap.exists) {
        const historyMatches = sale.cancellationId === 'sale_cancel_' + saleId &&
          priorDebt.status === 'cancelled' && priorDebt.cancellationId === 'sale_cancel_' + saleId &&
          priorMovement.movementType === 'sale_cancellation' && priorMovement.operationId === saleId &&
          priorMovement.quantityDelta === sale.quantity && priorLedger.operationType === 'sale_cancellation' &&
          priorLedger.operationId === saleId && priorLedger.direction === 'reversal' &&
          priorLedger.amount === sale.creditAmount;
        if (!historyMatches) fail('data-loss', 'Annulation référencée mais historique financier ou stock incohérent. Vérification requise.');
        response = { ok: true, saleId, alreadyApplied: true };
        return;
      }
      fail('already-exists', 'Cette annulation ou sa clé d’idempotence a déjà servi.');
    }
    if (sale.organizationId !== orgId || sale.storeId !== storeId || sale.id !== saleId ||
        sale.saleType !== 'credit' || sale.paidAmount !== 0 || sale.cancelledAt ||
        sale.debtId !== initialSale.debtId || sale.productId !== initialSale.productId ||
        !safeId(sale.clientId) || !positiveInt(sale.total) || sale.creditAmount !== sale.total ||
        !nonNegativeQty(sale.quantity) || sale.quantity <= 0) {
      fail('failed-precondition', 'Seule une vente à crédit entièrement impayée et non annulée peut être annulée.');
    }
    if (!debtSnap.exists || !productSnap.exists) fail('failed-precondition', 'Dette ou produit lié introuvable.');
    const debt = debtSnap.data() || {}, product = productSnap.data() || {};
    if (debt.organizationId !== orgId || debt.storeId !== storeId || debt.saleId !== saleId ||
        debt.amount !== sale.creditAmount || debt.clientId !== sale.clientId || debt.paidAmount !== 0 ||
        debt.remaining !== debt.amount || debt.status !== 'unpaid' ||
        product.organizationId !== orgId || product.storeId !== storeId ||
        (product.productId && product.productId !== sale.productId) ||
        !nonNegativeQty(product.quantity)) {
      fail('failed-precondition', 'Dette ou stock incohérent : annulation refusée.');
    }
    if (!paymentsSnap.empty) fail('failed-precondition', 'Des remboursements existent pour cette dette : annulation refusée.');
    const nextUnits = quantity(product.quantity) + quantity(sale.quantity);
    if (!Number.isSafeInteger(nextUnits) || nextUnits > Number.MAX_SAFE_INTEGER) {
      fail('failed-precondition', 'Le stock restauré dépasserait la limite représentable.');
    }
    tx.update(productRef, { quantity: fromUnits(nextUnits), updatedAt: FieldValue.serverTimestamp() });
    tx.update(debtRef, { status: 'cancelled', remaining: 0, cancelledAt: FieldValue.serverTimestamp(),
      cancellationId: 'sale_cancel_' + saleId, updatedAt: FieldValue.serverTimestamp() });
    tx.update(saleRef, { cancelledAt: FieldValue.serverTimestamp(), cancellationId: 'sale_cancel_' + saleId,
      cancellationReason: 'unpaid_credit_sale', updatedAt: FieldValue.serverTimestamp() });
    tx.create(movementRef, { id: movementRef.id, organizationId: orgId, storeId,
      productId: sale.productId, movementType: 'sale_cancellation', operationId: saleId,
      quantityDelta: sale.quantity, idempotencyKey: 'sale_cancel_' + idempotencyKey,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(ledgerRef, { id: ledgerRef.id, organizationId: orgId, storeId,
      operationType: 'sale_cancellation', operationId: saleId, direction: 'reversal',
      amount: sale.creditAmount, currency: sale.currency || null, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp() });
    tx.create(idemRef, { saleId, signature, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp() });
    response = { ok: true, saleId, stockRestored: sale.quantity, alreadyApplied: false };
  });
  return response;
});

exports.dispatchStockTransfer = onCall({ region: REGION }, async function(request) {
  const { orgId, fromStoreId, transferId, idempotencyKey } = request.data || {};
  if (!safeId(orgId) || !safeId(fromStoreId) || !safeId(transferId) || !safeId(idempotencyKey)) {
    fail('invalid-argument', 'Référence de transfert invalide.');
  }
  // Autoriser le magasin source avant de lire le document de transfert :
  // un utilisateur d'une autre organisation ne peut pas sonder son existence.
  const actor = await actorFor.call(request, orgId, fromStoreId, 'transfers:create');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut expédier un transfert.');
  const transferRef = actor.orgRef.collection('transfers').doc(transferId);
  const first = await transferRef.get();
  if (!first.exists) fail('not-found', 'Transfert introuvable.');
  const initial = first.data() || {};
  if (initial.fromStoreId !== fromStoreId) fail('permission-denied', 'Accès à ce transfert refusé.');
  if (initial.idempotencyKey !== idempotencyKey || initial.organizationId !== orgId ||
      !safeId(initial.fromStoreId) || !safeId(initial.toStoreId) ||
      !safeId(initial.productId) || initial.fromStoreId === initial.toStoreId ||
      !nonNegativeQty(initial.quantity) || initial.quantity <= 0) {
    fail('failed-precondition', 'Transfert invalide ou clé incorrecte.');
  }

  const productRef = actor.storeRef.collection('products').doc(initial.productId);
  const movementRef = db.collection('organizations').doc(orgId)
    .collection('stockMovements').doc('dispatch_' + transferId);
  let alreadyApplied = false;
  await db.runTransaction(async tx => {
    alreadyApplied = false;
    const [tr, product, movement] = await Promise.all([
      tx.get(transferRef), tx.get(productRef), tx.get(movementRef)
    ]);
    if (!tr.exists) fail('not-found', 'Transfert introuvable.');
    const current = tr.data() || {};
    if (current.organizationId !== orgId || current.id !== transferId ||
        current.fromStoreId !== initial.fromStoreId || current.toStoreId !== initial.toStoreId ||
        current.productId !== initial.productId || current.idempotencyKey !== idempotencyKey ||
        !nonNegativeQty(current.quantity) || current.quantity <= 0) {
      fail('failed-precondition', 'Le transfert a changé ou ne correspond plus à la demande.');
    }

    // Un rejeu n'est accepté que si le mouvement comptable correspondant existe
    // et correspond exactement au transfert : un statut seul ne prouve pas l'expédition.
    if (current.status === 'in_transit') {
      if (!movement.exists) {
        fail('data-loss', 'Transfert marqué expédié sans mouvement de stock correspondant.');
      }
      const prior = movement.data() || {};
      if (prior.organizationId !== orgId || prior.storeId !== current.fromStoreId ||
          prior.productId !== current.productId || prior.movementType !== 'transfer_dispatch' ||
          prior.operationId !== transferId || prior.quantityDelta !== -current.quantity ||
          prior.idempotencyKey !== 'dispatch_' + idempotencyKey) {
        fail('data-loss', 'Le mouvement de stock ne correspond pas au transfert.');
      }
      alreadyApplied = true;
      return;
    }
    if (current.status !== 'pending_dispatch' || movement.exists) {
      fail('failed-precondition', 'Transfert non expédiable ou mouvement déjà présent.');
    }
    if (!product.exists) fail('not-found', 'Produit source introuvable.');
    const p = product.data() || {};
    if (p.organizationId !== orgId || p.storeId !== current.fromStoreId ||
        (p.productId && p.productId !== current.productId) || !nonNegativeQty(p.quantity) ||
        quantity(p.quantity) < quantity(current.quantity)) {
      fail('failed-precondition', 'Stock insuffisant ou fiche produit source invalide.');
    }
    tx.update(productRef, {
      quantity: fromUnits(quantity(p.quantity) - quantity(current.quantity)),
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(movementRef, {
      id: movementRef.id, organizationId: orgId, storeId: current.fromStoreId,
      productId: current.productId, movementType: 'transfer_dispatch',
      operationId: transferId, quantityDelta: -current.quantity,
      idempotencyKey: 'dispatch_' + idempotencyKey, createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp()
    });
    tx.update(transferRef, {
      status: 'in_transit', dispatchedBy: actor.uid,
      dispatchedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { ok: true, status: 'in_transit', ...(alreadyApplied ? { alreadyApplied: true } : {}) };
});

exports.receiveStockTransfer = onCall({ region: REGION }, async function(request) {
  const { orgId, toStoreId, transferId, idempotencyKey, acceptedQuantity, refusedQuantity=0, damagedQuantity=0 } = request.data || {};
  if (!safeId(orgId) || !safeId(toStoreId) || !safeId(transferId) || !safeId(idempotencyKey)) fail('invalid-argument', 'Référence de réception invalide.');
  // Vérifier l'accès au magasin destinataire avant toute lecture du transfert.
  const actor=await actorFor.call(request,orgId,toStoreId,'transfers:receive');
  const transferRef=db.collection('organizations').doc(orgId).collection('transfers').doc(transferId);
  const snap=await transferRef.get(); if(!snap.exists) fail('not-found','Transfert introuvable.');
  const t=snap.data();
  if (t.toStoreId !== toStoreId) fail('permission-denied','Accès à ce transfert refusé.');
  const a=quantity(acceptedQuantity), r=quantity(refusedQuantity), d=quantity(damagedQuantity);
  const total=a+r+d;
  if(total<=0 || !Number.isSafeInteger(total)) fail('invalid-argument','Répartition des quantités invalide.');
  const receiptRef=db.collection('organizations').doc(orgId).collection('transferReceipts').doc(idempotencyKey);
  const productRef=actor.storeRef.collection('products').doc(t.productId);
  const sourceProductRef=actor.orgRef.collection('stores').doc(t.fromStoreId).collection('products').doc(t.productId);
  const movementRef=db.collection('organizations').doc(orgId).collection('stockMovements').doc('receipt_'+idempotencyKey);
  await db.runTransaction(async tx=>{
    const [tr,product,receipt,movement,sourceProduct]=await Promise.all([
      tx.get(transferRef),tx.get(productRef),tx.get(receiptRef),tx.get(movementRef),tx.get(sourceProductRef)
    ]);
    if(!tr.exists) fail('not-found','Transfert introuvable.');
    const current=tr.data();
    if(receipt.exists){
      const prior=receipt.data();
      const same=prior.organizationId===orgId&&prior.transferId===transferId&&prior.toStoreId===t.toStoreId&&
        prior.acceptedQuantity===fromUnits(a)&&prior.refusedQuantity===fromUnits(r)&&prior.damagedQuantity===fromUnits(d);
      if(same) {
        // Une répétition réseau n'est confirmée que si le mouvement de stock
        // attendu existe et correspond au reçu original.
        if (fromUnits(a) > 0) {
          if (!movement.exists) fail('data-loss', 'Réception enregistrée sans mouvement de stock correspondant.');
          const priorMovement = movement.data() || {};
          if (priorMovement.organizationId !== orgId || priorMovement.storeId !== current.toStoreId ||
              priorMovement.productId !== current.productId || priorMovement.movementType !== 'transfer_receipt' ||
              priorMovement.operationId !== idempotencyKey ||
              priorMovement.quantityDelta !== fromUnits(a) ||
              priorMovement.idempotencyKey !== 'receipt_' + idempotencyKey) {
            fail('data-loss', 'Le mouvement de stock ne correspond pas au reçu enregistré.');
          }
        } else if (movement.exists) {
          fail('data-loss', 'Un mouvement de stock inattendu est associé à cette réception.');
        }
        return;
      }
      fail('already-exists','Cette clé de réception a déjà servi pour une autre opération.');
    }
    if(movement.exists) fail('already-exists','Mouvement de stock déjà appliqué sans reçu correspondant.');
    const p=product.exists?product.data():null;
    const productBase=current.productSnapshot||(sourceProduct.exists?sourceProduct.data():null);
    if(product.exists&&(p.organizationId!==orgId||p.storeId!==t.toStoreId||
       p.productId&&p.productId!==t.productId||!nonNegativeQty(p.quantity))){
      fail('failed-precondition','Fiche produit destinataire invalide.');
    }
    if(!product.exists&&a>0&&(!productBase||productBase.organizationId!==orgId||
       productBase.storeId!==current.fromStoreId||
       productBase.productId&&productBase.productId!==current.productId)){
      fail('not-found','Fiche produit source indisponible pour créer le produit dans le magasin destinataire.');
    }
    const targetQty=nonNegativeQty(current.quantity)?quantity(current.quantity):-1;
    const accountedQty=nonNegativeQty(current.accountedQuantity||0)?quantity(current.accountedQuantity||0):-1;
    const acceptedQty=nonNegativeQty(current.acceptedQuantity||0)?quantity(current.acceptedQuantity||0):-1;
    const refusedQty=nonNegativeQty(current.refusedQuantity||0)?quantity(current.refusedQuantity||0):-1;
    const damagedQty=nonNegativeQty(current.damagedQuantity||0)?quantity(current.damagedQuantity||0):-1;
    if(!['in_transit','partially_received'].includes(current.status) ||
      current.organizationId!==orgId || current.toStoreId!==t.toStoreId ||
      current.fromStoreId!==t.fromStoreId || current.productId!==t.productId ||
      targetQty<=0 || accountedQty<0 || acceptedQty<0 || refusedQty<0 || damagedQty<0 ||
      accountedQty!==acceptedQty+refusedQty+damagedQty ||
      total > targetQty-accountedQty ||
      (product.exists&&(p.organizationId!==orgId||p.storeId!==t.toStoreId||!nonNegativeQty(p.quantity)))) {
      fail('failed-precondition','Réception incompatible avec le transfert ou son historique.');
    }
    const acceptedTotal=quantity(current.acceptedQuantity||0)+a;
    const refusedTotal=quantity(current.refusedQuantity||0)+r;
    const damagedTotal=quantity(current.damagedQuantity||0)+d;
    const accounted=quantity(current.accountedQuantity||0)+total;
    const target=quantity(current.quantity);
    const status=accounted<target?'partially_received':
      (acceptedTotal===0&&damagedTotal===0?'refused':(refusedTotal+damagedTotal>0?'received_with_issues':'received'));
    tx.create(receiptRef,{id:idempotencyKey,idempotencyKey,organizationId:orgId,transferId,
      fromStoreId:current.fromStoreId,toStoreId:current.toStoreId,storeId:current.toStoreId,
      productId:current.productId,quantity:fromUnits(total),acceptedQuantity:fromUnits(a),
      refusedQuantity:fromUnits(r),damagedQuantity:fromUnits(d),receivedBy:actor.uid,receivedAt:FieldValue.serverTimestamp()});
    if(a>0){
      if(product.exists){
        tx.update(productRef,{quantity:fromUnits(quantity(p.quantity)+a),updatedAt:FieldValue.serverTimestamp()});
      }else{
        const newProduct={...productBase,organizationId:orgId,storeId:current.toStoreId,
          productId:current.productId,quantity:fromUnits(a),createdAt:FieldValue.serverTimestamp(),
          updatedAt:FieldValue.serverTimestamp()};
        tx.create(productRef,newProduct);
      }
      tx.create(movementRef,{id:movementRef.id,organizationId:orgId,storeId:t.toStoreId,productId:t.productId,
        movementType:'transfer_receipt',operationId:idempotencyKey,quantityDelta:fromUnits(a),
        idempotencyKey:'receipt_'+idempotencyKey,createdBy:actor.uid,createdAt:FieldValue.serverTimestamp()});
    }
    tx.update(transferRef,{accountedQuantity:fromUnits(accounted),acceptedQuantity:fromUnits(acceptedTotal),
      refusedQuantity:fromUnits(refusedTotal),
      damagedQuantity:fromUnits(damagedTotal),
      status,updatedAt:FieldValue.serverTimestamp()});
  });
  return {ok:true};
});


// Utilisation serveur d'un avoir client : le solde est recalculé depuis les
// pièces émises et consommées, puis dette, paiement, avoir et journal sont
// modifiés dans une transaction unique.
exports.applyStoreCustomerCreditToDebt = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, debtId, creditId, paymentId, idempotencyKey, amount } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || !safeId(debtId) || !safeId(creditId) ||
      !safeId(paymentId) || !safeId(idempotencyKey) || !positiveInt(amount)) {
    fail('invalid-argument', 'Références ou montant d’utilisation de l’avoir invalides.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'payments:create');
  const debtRef = actor.storeRef.collection('debts').doc(debtId);
  const paymentRef = actor.storeRef.collection('payments').doc(paymentId);
  const creditRef = actor.storeRef.collection('customerCredits').doc(creditId);
  const appliedRef = actor.storeRef.collection('customerCredits').doc('applied_' + paymentId);
  const creditsQuery = actor.storeRef.collection('customerCredits').limit(501);
  const idemRef = actor.orgRef.collection('customerCreditApplicationIdempotency').doc(idempotencyKey);
  const ledgerRef = actor.orgRef.collection('financialLedger').doc('customer_credit_applied_' + paymentId);
  await db.runTransaction(async tx => {
    const [debtSnap, creditSnap, paymentSnap, appliedSnap, idemSnap, creditsSnap, ledgerSnap] = await Promise.all([
      tx.get(debtRef), tx.get(creditRef), tx.get(paymentRef), tx.get(appliedRef),
      tx.get(idemRef), tx.get(creditsQuery), tx.get(ledgerRef)
    ]);
    if (!debtSnap.exists || !creditSnap.exists) fail('not-found', 'Dette ou avoir introuvable.');
    const debt = debtSnap.data() || {}, selected = creditSnap.data() || {};
    if (debt.organizationId !== orgId || debt.storeId !== storeId || !safeId(debt.clientId) ||
        selected.organizationId !== orgId || selected.storeId !== storeId ||
        selected.type !== 'issued' || selected.clientId !== debt.clientId ||
        !positiveInt(selected.amount) || (selected.currency || 'GNF') !== (debt.currency || 'GNF')) {
      fail('failed-precondition', 'Cet avoir ne correspond pas au client, au magasin ou à la devise de la dette.');
    }
    const signature = JSON.stringify({ orgId, storeId, debtId, creditId, paymentId, idempotencyKey, amount });
    if (paymentSnap.exists || appliedSnap.exists || idemSnap.exists || ledgerSnap.exists) {
      const prior = paymentSnap.exists ? paymentSnap.data() : {};
      const applied = appliedSnap.exists ? appliedSnap.data() : {};
      const idem = idemSnap.exists ? idemSnap.data() : {};
      const ledger = ledgerSnap.exists ? ledgerSnap.data() : {};
      if (prior.status !== 'posted' || prior.method !== 'Avoir client' ||
          prior.debtId !== debtId || prior.amount !== amount ||
          applied.type !== 'applied' || applied.sourceCreditId !== creditId ||
          applied.paymentId !== paymentId || applied.amount !== amount ||
          idem.signature !== signature || ledger.operationType !== 'customer_credit_applied' ||
          ledger.direction !== 'non_cash' || ledger.amount !== amount || ledger.method !== 'Avoir client') {
        fail('data-loss', 'Utilisation d’avoir référencée mais historique incomplet ou incohérent.');
      }
      return;
    }
    if (debt.clientId !== selected.clientId || !positiveInt(debt.amount)) {
      fail('failed-precondition', 'Dette client invalide.');
    }
    if (creditsSnap.size >= 501) fail('resource-exhausted', 'Trop de mouvements d’avoirs : vérification paginée nécessaire.');
    let issued = 0, consumed = 0;
    for (const doc of creditsSnap.docs) {
      const item = doc.data() || {};
      if (item.clientId !== debt.clientId) continue;
      if (item.organizationId !== orgId || item.storeId !== storeId ||
          !positiveInt(item.amount) || (item.currency || 'GNF') !== (debt.currency || 'GNF') ||
          !['issued', 'applied'].includes(item.type)) {
        fail('failed-precondition', 'Historique des avoirs client incohérent.');
      }
      if (item.type === 'issued') issued += item.amount;
      else consumed += item.amount;
      if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(consumed) || consumed > issued) {
        fail('failed-precondition', 'Solde des avoirs client incohérent.');
      }
    }
    const selectedAvailable = creditsSnap.docs.reduce((balance, doc) => {
      const item = doc.data() || {};
      if (item.type === 'issued' && doc.id === creditId) return balance + item.amount;
      if (item.type === 'applied' && item.sourceCreditId === creditId) return balance - item.amount;
      return balance;
    }, 0);
    if (selectedAvailable < amount || issued - consumed < amount) {
      fail('failed-precondition', 'Le montant dépasse le solde disponible de cet avoir.');
    }
    const paymentHistory = await tx.get(actor.storeRef.collection('payments').where('debtId', '==', debtId));
    let paid = 0;
    for (const doc of paymentHistory.docs) {
      const item = doc.data() || {};
      if (item.organizationId !== orgId || item.storeId !== storeId || item.debtId !== debtId ||
          !positiveInt(item.amount) || item.status === 'reversed') {
        fail('failed-precondition', 'Historique des règlements de dette incohérent.');
      }
      paid += item.amount;
      if (!Number.isSafeInteger(paid) || paid > debt.amount) fail('failed-precondition', 'Les règlements dépassent la dette.');
    }
    if ((debt.paidAmount !== undefined && debt.paidAmount !== paid) ||
        (debt.remaining !== undefined && debt.remaining !== debt.amount - paid) ||
        amount > debt.amount - paid) {
      fail('failed-precondition', 'Le solde de la dette ne permet pas cette utilisation d’avoir.');
    }
    tx.create(paymentRef, { id: paymentId, organizationId: orgId, storeId, debtId,
      clientId: debt.clientId, amount, method: 'Avoir client', status: 'posted',
      idempotencyKey, createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    tx.create(appliedRef, { id: appliedRef.id, organizationId: orgId, storeId,
      clientId: debt.clientId, type: 'applied', amount, currency: debt.currency || 'GNF',
      sourceCreditId: creditId, debtId, paymentId, createdBy: actor.uid,
      date: new Date().toISOString().slice(0, 10), createdAt: FieldValue.serverTimestamp() });
    tx.create(idemRef, { signature, paymentId, creditId, debtId, createdAt: FieldValue.serverTimestamp() });
    tx.create(ledgerRef, { id: ledgerRef.id, organizationId: orgId, storeId,
      operationType: 'customer_credit_applied', operationId: paymentId,
      direction: 'non_cash', amount, currency: debt.currency || 'GNF',
      method: 'Avoir client', debtId, clientId: debt.clientId,
      createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
    const paidAfter = paid + amount, remainingAfter = debt.amount - paidAfter;
    tx.update(debtRef, { paidAmount: paidAfter, remaining: remainingAfter,
      status: remainingAfter === 0 ? 'paid' : 'partially_paid',
      updatedAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, paymentId, amount, method: 'Avoir client' };
});

exports.recordSharedDebtPayment = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, debtStoreId=storeId, debtId, paymentId, idempotencyKey, amount, method } = request.data || {};
  if(!safeId(debtId)||!safeId(paymentId)||!safeId(idempotencyKey)||!safeId(storeId)||!safeId(debtStoreId)||!positiveInt(amount) ||
    !['Espèces','Orange Money','Mobile Money','Mixte','Autre'].includes(method)) fail('invalid-argument','Informations de remboursement invalides.');
  // Le remboursement peut être encaissé dans un magasin différent de celui
  // qui porte la dette. Un vendeur doit avoir les droits dans les deux magasins.
  const paymentActor=await actorFor.call(request,orgId,storeId,'payments:create');
  const debtActor=debtStoreId===storeId ? paymentActor :
    await actorFor.call(request,orgId,debtStoreId,'payments:create');
  const debtRef=debtActor.storeRef.collection('debts').doc(debtId);
  const paymentRef=paymentActor.storeRef.collection('payments').doc(paymentId);
  const ledgerRef=paymentActor.orgRef.collection('financialLedger').doc('payment_'+paymentId);
  // Clé globale à l'organisation : empêche le même encaissement d'être rejoué
  // depuis deux magasins différents avec deux documents de paiement distincts.
  const idemRef=paymentActor.orgRef.collection('paymentIdempotency').doc(idempotencyKey);
  const historyQuery=db.collectionGroup('payments')
    .where('organizationId','==',orgId).where('debtId','==',debtId);
  await db.runTransaction(async tx=>{
    const [debtSnap,paymentSnap,idemSnap,historySnap,ledgerSnap]=await Promise.all([
      tx.get(debtRef),tx.get(paymentRef),tx.get(idemRef),tx.get(historyQuery),tx.get(ledgerRef)
    ]);
    if(!debtSnap.exists) fail('not-found','Dette introuvable dans le magasin d’origine.');
    const debt=debtSnap.data();
    // Une réponse réseau perdue après validation doit être rejouable sans doubler le paiement.
    if(paymentSnap.exists||idemSnap.exists||ledgerSnap.exists){
      const prior=paymentSnap.exists?paymentSnap.data():null;
      const idem=idemSnap.exists?idemSnap.data():null;
      const priorLedger=ledgerSnap.exists?ledgerSnap.data():null;
      const same=!!prior&&!!idem&&idem.paymentId===paymentId&&idem.debtId===debtId&&
        idem.debtStoreId===debtStoreId&&prior.id===paymentId&&prior.idempotencyKey===idempotencyKey&&
        prior.organizationId===orgId&&prior.storeId===storeId&&prior.debtStoreId===debtStoreId&&
        prior.debtId===debtId&&prior.clientId===debt.clientId&&prior.amount===amount&&
        prior.method===method&&prior.createdBy===paymentActor.uid&&prior.status==='posted';
      if(same){
        if(!priorLedger||priorLedger.operationType!=='debt_payment'||priorLedger.operationId!==paymentId||
           priorLedger.direction!=='inflow'||priorLedger.amount!==amount||priorLedger.currency!==(debt.currency||'GNF')||
           priorLedger.debtId!==debtId) fail('data-loss','Remboursement référencé mais journal financier incomplet ou incohérent.');
        return;
      }
      fail('already-exists','Cette clé ou référence de remboursement a déjà servi pour une autre opération.');
    }
    if(debt.organizationId!==orgId||debt.storeId!==debtStoreId||
       !safeId(debt.clientId)||!positiveInt(debt.amount)) fail('failed-precondition','Dette invalide.');
    // Le solde est recalculé à partir de tous les paiements des magasins de
    // l'organisation. Ne jamais supposer paidAmount=0 si le registre existe.
    const seenIds=new Set(),seenKeys=new Set();
    let paid=0;
    for(const paymentDoc of historySnap.docs){
      const prior=paymentDoc.data(),priorStoreId=paymentDoc.ref.parent.parent&&paymentDoc.ref.parent.parent.id;
      if(prior.organizationId!==orgId||prior.debtId!==debtId||
         prior.clientId!==debt.clientId||(prior.debtStoreId||prior.storeId)!==debtStoreId||
         !safeId(prior.storeId)||prior.storeId!==priorStoreId||
         !safeId(prior.id)||seenIds.has(prior.id)||
         !safeId(prior.idempotencyKey)||seenKeys.has(prior.idempotencyKey)||
         !positiveInt(prior.amount)||!safeId(prior.createdBy)||
         prior.status==='reversed'||prior.reversedAt!==undefined||prior.reversalId!==undefined){
        fail('failed-precondition','Historique des remboursements invalide : vérification nécessaire.');
      }
      seenIds.add(prior.id);seenKeys.add(prior.idempotencyKey);
      paid+=prior.amount;
      if(!Number.isSafeInteger(paid)||paid>debt.amount)
        fail('failed-precondition','Les remboursements enregistrés dépassent le montant de la dette.');
    }
    if((debt.paidAmount!==undefined&&(!Number.isSafeInteger(debt.paidAmount)||debt.paidAmount!==paid))||
       (debt.remaining!==undefined&&(!Number.isSafeInteger(debt.remaining)||debt.remaining!==debt.amount-paid))){
      fail('failed-precondition','Le solde de la dette ne correspond pas à son historique de remboursements.');
    }
    if(seenIds.has(paymentId)||seenKeys.has(idempotencyKey))
      fail('already-exists','Ce remboursement figure déjà dans l’historique.');
    const remaining=debt.amount-paid;
    if(amount>remaining) fail('failed-precondition','Le remboursement dépasse le solde restant.');
    const paidAfter=paid+amount, remainingAfter=debt.amount-paidAfter;
    tx.create(paymentRef,{id:paymentId,idempotencyKey,debtId,clientId:debt.clientId,organizationId:orgId,
      storeId,debtStoreId,paymentStoreId:storeId,amount,method,createdBy:paymentActor.uid,
      createdAt:FieldValue.serverTimestamp(),status:'posted'});
    tx.create(idemRef,{paymentId,debtId,debtStoreId,createdAt:FieldValue.serverTimestamp()});
    tx.create(ledgerRef,{id:ledgerRef.id,organizationId:orgId,storeId,debtStoreId,
      operationType:'debt_payment',operationId:paymentId,direction:'inflow',amount,
      currency:debt.currency||'GNF',method,debtId,clientId:debt.clientId,
      createdBy:paymentActor.uid,createdAt:FieldValue.serverTimestamp()});
    tx.update(debtRef,{paidAmount:paidAfter,remaining:remainingAfter,
      status:remainingAfter===0?'paid':'partially_paid',updatedAt:FieldValue.serverTimestamp()});
  });
  return {ok:true,debtStoreId,paymentStoreId:storeId};
});


// Commandes de travail patron -> vendeur. Toutes les écritures passent par
// ces fonctions Admin SDK ; les clients ne choisissent jamais createdBy/updatedBy.
// Création d'un magasin contrôlée côté serveur : le compteur déclaré ne suffit pas,
// on compare le nombre réel de magasins actifs dans la transaction.
exports.setMerchantMultiStoreEntitlement = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  if (!isCreatorAuth(request.auth)) fail('permission-denied', 'Réservé au compte Créateur COMPTIVA.');
  const { merchantUid, enabled } = request.data || {};
  if (!safeId(merchantUid) || typeof enabled !== 'boolean') {
    fail('invalid-argument', 'Commerçant ou autorisation multi-magasins invalide.');
  }
  const directoryRef = db.collection('merchantDirectory').doc(merchantUid);
  const subscriptionRef = db.collection('merchantSubscriptions').doc(merchantUid);
  await db.runTransaction(async tx => {
    const [directorySnap, subscriptionSnap] = await Promise.all([
      tx.get(directoryRef), tx.get(subscriptionRef)
    ]);
    if (!directorySnap.exists) fail('not-found', 'Commerçant introuvable dans le répertoire.');
    if (!subscriptionSnap.exists) fail('failed-precondition', 'La fiche d’abonnement du commerçant doit exister.');
    const current = subscriptionSnap.data() || {};
    tx.set(subscriptionRef, {
      multiStoreEnabled: enabled,
      multiStoreEntitlementUpdatedAt: FieldValue.serverTimestamp(),
      multiStoreEntitlementUpdatedBy: uid
    }, { merge: true });
    const auditRef = db.collection('creatorAuditLog').doc();
    tx.create(auditRef, {
      action: 'merchant_multi_store_entitlement_changed',
      merchantUid, previousValue: current.multiStoreEnabled === true,
      newValue: enabled, actorUid: uid, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { ok: true, merchantUid, multiStoreEnabled: enabled };
});

exports.createOrganizationStore = onCall({ region: REGION }, async function(request) {
  const { orgId, name } = request.data || {};
  if (!safeId(orgId) || typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    fail('invalid-argument', 'Nom du magasin ou organisation invalide.');
  }
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const orgRef = db.collection('organizations').doc(orgId);
  const subRef = db.collection('merchantSubscriptions').doc(uid);
  const storeRef = orgRef.collection('stores').doc();
  let createdStoreCount = 0;
  await db.runTransaction(async tx => {
    const [orgSnap, subSnap, storesSnap] = await Promise.all([
      tx.get(orgRef), tx.get(subRef), tx.get(orgRef.collection('stores').where('status', '==', 'active'))
    ]);
    if (!orgSnap.exists || orgSnap.data().ownerUid !== uid || orgSnap.data().status !== 'active') {
      fail('permission-denied', 'Réservé au patron de cette organisation active.');
    }
    const sub = subSnap.exists ? subSnap.data() : {};
    const active = (sub.status === 'trial' && sub.trialEnd && sub.trialEnd.toMillis() > Date.now()) ||
      (['active', 'paid'].includes(sub.status) && sub.paidUntil && sub.paidUntil.toMillis() > Date.now());
    if (!active) fail('permission-denied', 'Abonnement du patron inactif.');
    // Le droit multi-magasins est une autorisation explicite attribuée côté serveur.
    // L'absence du champ reste restrictive : un abonnement standard ne crée pas de magasin supplémentaire.
    if (sub.multiStoreEnabled !== true) {
      fail('permission-denied', 'Le forfait actuel ne permet pas la gestion de plusieurs magasins.');
    }
    const actualCount = storesSnap.size;
    if (!Number.isInteger(orgSnap.data().storeCount) || orgSnap.data().storeCount !== actualCount) {
      fail('failed-precondition', 'Le compteur des magasins ne correspond pas aux magasins actifs. Une vérification est nécessaire.');
    }
    if (actualCount < 1 || actualCount >= 5) fail('resource-exhausted', 'Votre organisation peut gérer au maximum cinq magasins.');
    createdStoreCount = actualCount + 1;
    tx.create(storeRef, { name: name.trim(), status: 'active', createdAt: FieldValue.serverTimestamp() });
    tx.update(orgRef, { storeCount: createdStoreCount });
  });
  return { ok: true, storeId: storeRef.id, storeCount: createdStoreCount };
});

exports.createPatronTask = onCall({ region: REGION }, async function(request) {
  const { orgId, orderId, idempotencyKey, storeId, assignedSellerUid, title, description='' } = request.data || {};
  if (!safeId(orderId) || !safeId(idempotencyKey) || !safeId(storeId) ||
      !safeId(assignedSellerUid) || typeof title !== 'string' || !title.trim() ||
      title.trim().length > 120 || typeof description !== 'string' || description.length > 2000) {
    fail('invalid-argument', 'Informations de commande invalides.');
  }
  const actor = await actorFor.call(request, orgId, storeId, 'store:read');
  if (actor.role !== 'owner') fail('permission-denied', 'Seul le patron peut créer et attribuer une commande.');
  const orderRef = actor.orgRef.collection('orders').doc(orderId);
  const idemRef = actor.orgRef.collection('orderIdempotency').doc(idempotencyKey);
  const sellerRef = actor.orgRef.collection('members').doc(assignedSellerUid);
  await db.runTransaction(async tx => {
    const [orderSnap, idemSnap, sellerSnap, storeSnap] = await Promise.all([
      tx.get(orderRef), tx.get(idemRef), tx.get(sellerRef), tx.get(actor.storeRef)
    ]);
    if (orderSnap.exists || idemSnap.exists) fail('already-exists', 'Cette commande ou sa clé existe déjà.');
    if (!sellerSnap.exists) fail('not-found', 'Vendeur introuvable.');
    const seller = sellerSnap.data();
    if (!storeSnap.exists || storeSnap.data().status !== 'active' ||
        seller.uid !== assignedSellerUid || seller.organizationId && seller.organizationId !== orgId ||
        seller.role !== 'seller' || seller.status !== 'active' || !Array.isArray(seller.storeIds) ||
        !seller.storeIds.includes(storeId) || !Array.isArray(seller.permissions) ||
        !seller.permissions.includes('store:read')) {
      fail('failed-precondition', 'Le vendeur doit être actif et affecté à ce magasin.');
    }
    tx.create(orderRef, {
      id: orderId, workflowType: 'patron_task', organizationId: orgId, storeId,
      assignedSellerUid, title: title.trim(), description: description.trim(),
      status: 'assigned', createdBy: actor.uid, createdAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid, updatedAt: FieldValue.serverTimestamp(),
      lastTransitionId: idempotencyKey
    });
    tx.create(idemRef, { orderId, createdBy: actor.uid, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, orderId, status: 'assigned' };
});

exports.setSellerPresence = onCall({ region: REGION }, async function(request) {
  const { orgId, online } = request.data || {};
  if (!safeId(orgId) || typeof online !== 'boolean') {
    fail('invalid-argument', 'Informations de présence invalides.');
  }
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const orgRef = db.collection('organizations').doc(orgId);
  const memberRef = orgRef.collection('members').doc(uid);
  const [orgSnap, memberSnap] = await Promise.all([orgRef.get(), memberRef.get()]);
  if (!orgSnap.exists || orgSnap.data().status !== 'active') {
    fail('failed-precondition', 'Organisation inactive.');
  }
  if (!memberSnap.exists) fail('permission-denied', 'Adhésion vendeur introuvable.');
  const member = memberSnap.data() || {};
  if (member.uid !== uid || member.role !== 'seller' || member.status !== 'active' ||
      (member.organizationId && member.organizationId !== orgId) ||
      !Array.isArray(member.storeIds) || !member.storeIds.some(safeId)) {
    fail('permission-denied', 'Seul un vendeur actif peut signaler sa présence.');
  }
  const storeIds = [...new Set(member.storeIds.filter(safeId))];
  let authorized = false;
  for (const storeId of storeIds) {
    try {
      await actorFor.call(request, orgId, storeId, 'store:read');
      authorized = true;
      break;
    } catch (error) {
      if (!error || !['not-found', 'permission-denied'].includes(error.code)) throw error;
    }
  }
  if (!authorized) fail('permission-denied', 'Aucun magasin actif autorisé pour ce vendeur.');
  await memberRef.update({
    online,
    lastSeenAt: FieldValue.serverTimestamp()
  });
  return { ok: true, online };
});

exports.getSellerPatronTasks = onCall({ region: REGION }, async function(request) {
  const { orgId } = request.data || {};
  if (!safeId(orgId)) fail('invalid-argument', 'Organisation invalide.');
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const orgRef = db.collection('organizations').doc(orgId);
  const memberSnap = await orgRef.collection('members').doc(uid).get();
  if (!memberSnap.exists) fail('permission-denied', 'Adhésion vendeur introuvable.');
  const member = memberSnap.data();
  if (member.role !== 'seller' || member.status !== 'active' ||
      !Array.isArray(member.storeIds) || !member.storeIds.some(safeId)) {
    fail('permission-denied', 'Adhésion vendeur inactive.');
  }
  const candidateStoreIds = [...new Set(member.storeIds.filter(safeId))];
  const candidateStores = await Promise.all(candidateStoreIds.map(id => orgRef.collection('stores').doc(id).get()));
  const activeStoreIds = new Set(candidateStores
    .filter(snap => snap.exists && snap.data().status === 'active')
    .map(snap => snap.id));
  if (!activeStoreIds.size) fail('failed-precondition', 'Aucun magasin affecté et actif pour ce vendeur.');
  // Vérifier l'accès serveur pour chaque magasin actif : une seule vérification
  // sur le premier magasin ne doit pas autoriser la lecture des autres magasins.
  for (const storeId of activeStoreIds) {
    await actorFor.call(request, orgId, storeId, 'store:read');
  }
  const ordersSnap = await orgRef.collection('orders')
    .where('assignedSellerUid', '==', uid).limit(100).get();
  return { ordersTruncated: ordersSnap.size === 100, orders: ordersSnap.docs.map(doc => {
    const o = doc.data() || {};
    if (o.workflowType !== 'patron_task' || !activeStoreIds.has(o.storeId)) return null;
    return { id: doc.id, storeId: o.storeId, title: o.title || '',
      description: o.description || '', status: o.status || 'unknown',
      createdAt: o.createdAt && typeof o.createdAt.toMillis === 'function'
        ? new Date(o.createdAt.toMillis()).toISOString() : null };
  }).filter(Boolean).filter(o => !['completed', 'cancelled', 'refused'].includes(o.status)) };
});

exports.transitionPatronTask = onCall({ region: REGION }, async function(request) {
  const { orgId, orderId, transitionId, idempotencyKey, status, reason='' } = request.data || {};
  if (!safeId(orgId) || !safeId(orderId) || !safeId(transitionId) ||
      !safeId(idempotencyKey) ||
      !['accepted', 'refused', 'in_progress', 'completed', 'cancelled'].includes(status) ||
      typeof reason !== 'string' || reason.length > 500 ||
      (status === 'cancelled' && reason.trim().length < 3)) {
    fail('invalid-argument', 'Transition de commande invalide ou motif d’annulation manquant.');
  }
  const orgRef = db.collection('organizations').doc(orgId);
  const orderRef = orgRef.collection('orders').doc(orderId);
  const first = await orderRef.get();
  if (!first.exists) fail('not-found', 'Commande introuvable.');
  const initial = first.data();
  if (initial.workflowType !== 'patron_task' || !safeId(initial.storeId)) {
    fail('failed-precondition', 'Cette commande ne correspond pas à une tâche patron-vendeur.');
  }
  const actor = await actorFor.call(request, orgId, initial.storeId, 'store:read');
  const eventRef = orderRef.collection('transitions').doc(transitionId);
  const idemRef = orgRef.collection('orderIdempotency').doc(idempotencyKey);
  const actorMemberRef = orgRef.collection('members').doc(actor.uid);
  await db.runTransaction(async tx => {
    const [orderSnap, eventSnap, idemSnap, memberSnap, storeSnap] = await Promise.all([
      tx.get(orderRef), tx.get(eventRef), tx.get(idemRef), tx.get(actorMemberRef), tx.get(actor.storeRef)
    ]);
    if (!orderSnap.exists) fail('not-found', 'Commande introuvable.');
    if (eventSnap.exists || idemSnap.exists) fail('already-exists', 'Cette transition a déjà été traitée.');
    const order = orderSnap.data();
    if (order.workflowType !== 'patron_task' || order.organizationId !== orgId ||
        order.storeId !== initial.storeId || order.id !== orderId ||
        !['assigned', 'accepted', 'refused', 'in_progress'].includes(order.status)) {
      fail('failed-precondition', 'État de commande invalide ou déjà clôturé.');
    }
    const member = memberSnap.exists ? memberSnap.data() : null;
    const owner = actor.uid === actor.org.ownerUid;
    const seller = !!member && member.uid === actor.uid &&
      (!member.organizationId || member.organizationId === orgId) &&
      member.role === 'seller' && member.status === 'active' &&
      Array.isArray(member.storeIds) && member.storeIds.includes(order.storeId) &&
      Array.isArray(member.permissions) && member.permissions.includes('store:read');
    if (!storeSnap.exists || storeSnap.data().status !== 'active') fail('failed-precondition', 'Magasin inactif.');
    if (!owner && !seller) fail('permission-denied', 'Adhésion active requise.');
    if (owner) {
      if (status !== 'cancelled' || ['completed', 'cancelled'].includes(order.status)) {
        fail('permission-denied', 'Le patron peut uniquement annuler une tâche encore ouverte.');
      }
    } else {
      if (order.assignedSellerUid !== actor.uid) fail('permission-denied', 'Cette tâche ne vous est pas attribuée.');
      const allowed = (order.status === 'assigned' && ['accepted', 'refused'].includes(status)) ||
        (order.status === 'accepted' && status === 'in_progress') ||
        (order.status === 'in_progress' && status === 'completed');
      if (!allowed) fail('failed-precondition', 'Cette étape ne suit pas le statut actuel de la commande.');
    }
    if (status === 'refused' && reason.trim().length < 3) {
      fail('invalid-argument', 'Un motif de refus d’au moins trois caractères est obligatoire.');
    }
    const now = FieldValue.serverTimestamp();
    tx.create(eventRef, {
      id: transitionId, idempotencyKey, orderId, organizationId: orgId,
      storeId: order.storeId, fromStatus: order.status, toStatus: status,
      reason: reason.trim(), updatedBy: actor.uid, createdAt: now
    });
    tx.create(idemRef, { orderId, transitionId, createdBy: actor.uid, createdAt: now });
    tx.update(orderRef, {
      status, updatedBy: actor.uid, updatedAt: now,
      lastTransitionId: transitionId,
      ...(status === 'refused' ? { refusalReason: reason.trim() } : {}),
      ...(status === 'completed' ? { completedAt: now } : {}),
      ...(status === 'cancelled' ? { cancelledAt: now, cancellationReason: reason.trim() } : {})
    });
  });
  return { ok: true, orderId, status };
});

// Prévisualisation sans écriture de la migration des données historiques.
// Aucun document source n'est modifié et aucune donnée métier n'est copiée.
exports.previewLegacyDataMigration = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId)) fail('invalid-argument', 'Organisation ou magasin invalide.');
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const orgRef = db.collection('organizations').doc(orgId);
  const [orgSnap, subSnap, storeSnap, legacySnap] = await Promise.all([
    orgRef.get(), db.collection('merchantSubscriptions').doc(uid).get(),
    orgRef.collection('stores').doc(storeId).get(),
    db.collection('users').doc(uid).collection('comptivaData').doc('main').get()
  ]);
  if (!orgSnap.exists || orgSnap.data().ownerUid !== uid || orgSnap.data().status !== 'active')
    fail('permission-denied', 'Réservé au patron de cette organisation active.');
  const sub = subSnap.exists ? subSnap.data() : {};
  const active = (sub.status === 'trial' && sub.trialEnd && sub.trialEnd.toMillis() > Date.now()) ||
    (['active', 'paid'].includes(sub.status) && sub.paidUntil && sub.paidUntil.toMillis() > Date.now());
  if (!active) fail('permission-denied', 'Abonnement du patron inactif.');
  if (!storeSnap.exists || storeSnap.data().status !== 'active') fail('not-found', 'Magasin cible introuvable ou inactif.');
  if (!legacySnap.exists || !legacySnap.data() || !legacySnap.data().db)
    return { status: 'no_legacy_data', writable: false, tables: {}, blockers: [], profilePresent: false };
  const source = legacySnap.data().db;
  const profileInvalid = source.profile !== undefined &&
    (!source.profile || typeof source.profile !== 'object' || Array.isArray(source.profile) ||
     Object.keys(source.profile).some(key => !['name', 'phone', 'address', 'updatedAt'].includes(key)) ||
     ['name', 'phone', 'address', 'updatedAt'].some(key =>
       source.profile[key] !== undefined && typeof source.profile[key] !== 'string'));
  const tableNames = ['clients', 'sales', 'debts', 'payments', 'customerCredits', 'purchases', 'expenses', 'products'];
  const blockers = [], tables = {};
  if (profileInvalid) blockers.push('profile:invalid_shape');
  const requiredTables = new Set(['clients', 'sales', 'debts']);
  for (const table of tableNames) {
    // Le schéma historique autorise l'absence des tableaux facultatifs ;
    // ils représentent alors zéro ligne, tandis que les trois tableaux cœur sont requis.
    const rows = source[table] === undefined && !requiredTables.has(table) ? [] : source[table];
    if (!Array.isArray(rows)) {
      blockers.push(table + ':table_missing_or_invalid'); tables[table] = { count: 0, collisions: 0, invalidRows: 0 };
      continue;
    }
    const seen = new Set(); let invalidRows = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !safeId(row.id) || seen.has(row.id)) {
        invalidRows++; continue;
      }
      seen.add(row.id);
    }
    const refs = rows.filter(row => row && typeof row === 'object' && safeId(row.id)).map(row => row.id);
    let collisions = 0;
    for (let offset = 0; offset < refs.length; offset += 200) {
      const snapshots = await Promise.all(refs.slice(offset, offset + 200).map(id =>
        orgRef.collection('stores').doc(storeId).collection(table).doc(id).get()));
      collisions += snapshots.filter(snap => snap.exists).length;
    }
    tables[table] = { count: rows.length, collisions, invalidRows };
    if (invalidRows) blockers.push(table + ':rows_without_unique_safe_ids');
    if (collisions) blockers.push(table + ':destination_id_collisions');
  }
  if (!Array.isArray(source.clients) || !Array.isArray(source.sales) || !Array.isArray(source.debts))
    blockers.push('legacy_core_tables_missing');

  // Contrôles de cohérence entre registres, alignés sur les règles de restauration
  // de l'application. La prévisualisation reste strictement en lecture seule.
  const rows = table => Array.isArray(source[table]) ? source[table] : [];
  const clients = new Set(rows('clients').filter(x => x && safeId(x.id)).map(x => x.id));
  const products = new Set(rows('products').filter(x => x && safeId(x.id)).map(x => x.id));
  const sales = new Map(rows('sales').filter(x => x && safeId(x.id)).map(x => [x.id, x]));
  const debts = new Map(rows('debts').filter(x => x && safeId(x.id)).map(x => [x.id, x]));
  const linkedSales = new Set();
  const paidByDebt = new Map();
  const validDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const finite = (value, min = 0) => typeof value === 'number' && Number.isFinite(value) && value >= min;
  const validStockQuantity = value => Number.isFinite(value) && value >= 0 &&
    Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
  const today = new Date().toISOString().slice(0, 10);
  for (const sale of rows('sales')) {
    if (!sale || typeof sale !== 'object' || Array.isArray(sale)) continue;
    if ((sale.saleType !== undefined && !['paid', 'credit'].includes(sale.saleType)) ||
        !finite(sale.total, Number.MIN_VALUE) || !Number.isSafeInteger(sale.total) ||
        !validDate(sale.date) || sale.date > today ||
        !finite(sale.quantity, Number.MIN_VALUE) || !validStockQuantity(sale.quantity) ||
        !finite(sale.unitPrice, Number.MIN_VALUE) || !Number.isSafeInteger(sale.unitPrice) ||
        ['paidAmount', 'creditAmount'].some(field => sale[field] !== undefined &&
          sale[field] !== null && sale[field] !== '' && typeof sale[field] !== 'number')) {
      blockers.push('financial:sale_amount_or_date_invalid');
    } else {
      const total = sale.total;
      // Les anciennes ventes peuvent omettre saleType : un creditAmount positif
      // doit alors déterminer le reliquat payé, comme dans le validateur client.
      const isCredit = sale.saleType === 'credit' ||
        (sale.creditAmount !== undefined && Number(sale.creditAmount) > 0);
      const credit = Number(sale.creditAmount !== undefined ? sale.creditAmount :
        (isCredit ? sale.total : 0));
      const paid = Number(sale.paidAmount !== undefined ? sale.paidAmount :
        (isCredit ? sale.total - credit : sale.total));
      const calculated = Math.round(sale.quantity * sale.unitPrice);
      if (!Number.isSafeInteger(credit) || credit < 0 || !Number.isSafeInteger(paid) || paid < 0 ||
          !Number.isSafeInteger(paid + credit) || paid + credit !== total ||
          !Number.isSafeInteger(calculated) || calculated !== total ||
          (sale.saleType === 'credit' && (paid !== 0 || credit !== total)) ||
          (sale.saleType === 'paid' && credit !== 0)) {
        blockers.push('financial:sale_amounts_inconsistent');
      }
    }
    const isCredit = sale.saleType === 'credit' ||
      (sale.creditAmount !== undefined && Number(sale.creditAmount) > 0);
    if (sale.clientId !== undefined && sale.clientId !== null && sale.clientId !== '' &&
        (typeof sale.clientId !== 'string' || !clients.has(sale.clientId)))
      blockers.push('financial:sale_client_reference_invalid');
    if (isCredit && (!sale.clientId || !clients.has(sale.clientId)))
      blockers.push('financial:credit_sale_client_required');
    if (sale.stockProductId !== undefined && sale.stockProductId !== null && sale.stockProductId !== '' &&
        (typeof sale.stockProductId !== 'string' || !products.has(sale.stockProductId)))
      blockers.push('financial:sale_product_reference_invalid');
  }
  for (const debt of rows('debts')) {
    if (!debt || typeof debt !== 'object' || Array.isArray(debt)) continue;
    if (!debt.clientId || !clients.has(debt.clientId))
      blockers.push('financial:debt_client_reference_invalid');
    if (debt.saleId !== undefined && debt.saleId !== null && debt.saleId !== '') {
      const sale = sales.get(debt.saleId);
      const creditAmount = sale && (sale.creditAmount !== undefined
        ? Number(sale.creditAmount) : (sale.saleType === 'credit' ? Number(sale.total) : 0));
      const isCredit = sale && (sale.saleType === 'credit' ||
        (sale.creditAmount !== undefined && Number(sale.creditAmount) > 0));
      if (!sale || !isCredit || sale.clientId !== debt.clientId ||
          !Number.isSafeInteger(creditAmount) || Number(debt.amount) !== creditAmount ||
          linkedSales.has(debt.saleId)) {
        blockers.push('financial:debt_sale_reference_invalid');
      } else {
        linkedSales.add(debt.saleId);
      }
    }
    if (!validDate(debt.date) || debt.date > today ||
        (debt.due !== undefined && debt.due !== '' && (!validDate(debt.due) || debt.due < debt.date)) ||
        !finite(debt.amount, Number.MIN_VALUE) || !Number.isSafeInteger(debt.amount))
      blockers.push('financial:debt_amount_or_date_invalid');
  }
  for (const payment of rows('payments')) {
    if (!payment || typeof payment !== 'object' || Array.isArray(payment)) continue;
    const debt = debts.get(payment.debtId);
    if (!debt) {
      blockers.push('financial:payment_debt_reference_invalid');
      continue;
    }
    const amount = payment.amount;
    if (!finite(amount, Number.MIN_VALUE) || !Number.isSafeInteger(amount) ||
        !validDate(debt.date) || !validDate(payment.date) ||
        payment.date < debt.date || payment.date > today) {
      blockers.push('financial:payment_amount_or_date_invalid');
      continue;
    }
    if (payment.method !== undefined &&
        !['Espèces', 'Orange Money', 'Mobile Money', 'Virement', 'Autre'].includes(payment.method))
      blockers.push('financial:payment_method_invalid');
    paidByDebt.set(payment.debtId, (paidByDebt.get(payment.debtId) || 0) + amount);
  }
  for (const [debtId, totalPaid] of paidByDebt) {
    if (!Number.isSafeInteger(totalPaid) || totalPaid > Number(debts.get(debtId).amount))
      blockers.push('financial:payments_exceed_debt');
  }
  const customerCreditRows = rows('customerCredits');
  const customerCreditsById = new Map(customerCreditRows.filter(row => row && safeId(row.id)).map(row => [row.id, row]));
  const appliedByCredit = new Map();
  for (const credit of customerCreditRows) {
    if (!credit || typeof credit !== 'object' || Array.isArray(credit)) continue;
    const currency = credit.currency === undefined || credit.currency === '' ? 'GNF' : credit.currency;
    if (!clients.has(credit.clientId)) blockers.push('financial:customer_credit_client_reference_invalid');
    if (!positiveInt(credit.amount) || !['GNF', 'XOF'].includes(currency) ||
        !['issued', 'applied'].includes(credit.type)) {
      blockers.push('financial:customer_credit_amount_or_type_invalid');
      continue;
    }
    if (credit.type === 'applied') {
      const issued = customerCreditsById.get(credit.sourceCreditId);
      const debt = debts.get(credit.debtId);
      const payment = rows('payments').find(row => row && row.id === credit.paymentId);
      if (!issued || issued.type !== 'issued' || issued.clientId !== credit.clientId ||
          (issued.currency || 'GNF') !== currency || !debt || debt.clientId !== credit.clientId ||
          !payment || payment.debtId !== credit.debtId) {
        blockers.push('financial:customer_credit_application_reference_invalid');
        continue;
      }
      appliedByCredit.set(issued.id, (appliedByCredit.get(issued.id) || 0) + credit.amount);
    }
  }
  for (const [creditId, usedAmount] of appliedByCredit) {
    const issued = customerCreditsById.get(creditId);
    if (!Number.isSafeInteger(usedAmount) || !issued || usedAmount > issued.amount)
      blockers.push('financial:customer_credit_applications_exceed_issued');
  }
  for (const purchase of rows('purchases')) {
    if (!purchase || !validDate(purchase.date) || purchase.date > today ||
        !finite(purchase.amount, Number.MIN_VALUE) || !Number.isSafeInteger(purchase.amount) ||
        (purchase.method !== undefined && !['Espèces', 'Orange Money', 'Mobile Money', 'Crédit fournisseur', 'Autre'].includes(purchase.method)) ||
        (purchase.quantity !== undefined && purchase.quantity !== null && purchase.quantity !== '' &&
          (typeof purchase.quantity !== 'number' || !validStockQuantity(purchase.quantity))))
      blockers.push('financial:purchase_amount_or_date_invalid');
    if (purchase && purchase.productId !== undefined && purchase.productId !== null && purchase.productId !== '' &&
        (typeof purchase.productId !== 'string' || !products.has(purchase.productId)))
      blockers.push('financial:purchase_product_reference_invalid');
  }
  for (const expense of rows('expenses')) {
    if (!expense || !validDate(expense.date) || expense.date > today ||
        !finite(expense.amount, Number.MIN_VALUE) || !Number.isSafeInteger(expense.amount) ||
        (expense.method !== undefined && !['Espèces', 'Orange Money', 'Mobile Money', 'Autre'].includes(expense.method)))
      blockers.push('financial:expense_amount_or_date_invalid');
  }
  for (const product of rows('products')) {
    for (const field of ['quantity', 'purchasePrice', 'salePrice', 'alertAt']) {
      const value = product && product[field];
      if (value !== undefined && value !== null && value !== '' && !finite(value))
        blockers.push('financial:product_numeric_field_invalid');
    }
    for (const field of ['purchasePrice', 'salePrice']) {
      const value = product && product[field];
      if (value !== undefined && value !== null && value !== '' && !Number.isSafeInteger(value))
        blockers.push('financial:product_price_invalid');
    }
    for (const field of ['quantity', 'alertAt']) {
      const value = product && product[field];
      if (value !== undefined && value !== null && value !== '' && !validStockQuantity(value))
        blockers.push('financial:product_stock_field_invalid');
    }
  }
  const profilePresent = !!(source.profile && typeof source.profile === 'object' && !Array.isArray(source.profile));
  let profileCollision = false;
  if (profilePresent) {
    const profileSnap = await orgRef.collection('stores').doc(storeId)
      .collection('settings').doc('profile').get();
    profileCollision = profileSnap.exists;
    if (profileCollision) blockers.push('profile:destination_collision');
  }
  const uniqueBlockers = [...new Set(blockers)];
  return { status: uniqueBlockers.length ? 'blocked' : 'preview_ready', writable: false,
    sourcePath: 'users/' + uid + '/comptivaData/main', targetStoreId: storeId,
    tables, blockers: uniqueBlockers, sourceVersion: snapshotVersion(legacySnap),
    profile: { present: profilePresent, collision: profileCollision },
    profilePresent };
});


// Copie réelle, explicite et reprenable de l'ancien snapshot vers un magasin.
// Une invocation traite au plus 200 lignes ; la source reste strictement intacte.
exports.migrateLegacyData = onCall({ region: REGION }, async function(request) {
  const { orgId, storeId, confirm } = request.data || {};
  if (!safeId(orgId) || !safeId(storeId) || confirm !== true)
    fail('invalid-argument', 'Confirmez explicitement la migration et vérifiez les identifiants.');
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const orgRef = db.collection('organizations').doc(orgId);
  const storeRef = orgRef.collection('stores').doc(storeId);
  const sourceRef = db.collection('users').doc(uid).collection('comptivaData').doc('main');
  const subscriptionRef = db.collection('merchantSubscriptions').doc(uid);
  const jobRef = storeRef.collection('migrationJobs').doc('legacy-main-v1');
  const existingJob = await jobRef.get();

  // La validation complète est obligatoire au démarrage. Une migration déjà
  // commencée reprend son curseur sans re-prévisualiser ses propres écritures.
  let validatedSourceVersion = null;
  if (!existingJob.exists) {
    const preview = await exports.previewLegacyDataMigration.run({
      data: { orgId, storeId }, auth: { uid }
    });
    if (preview.status !== 'preview_ready' || preview.writable !== false || !preview.sourceVersion)
      fail('failed-precondition', 'La prévisualisation est bloquée. Corrigez les données avant toute copie.');
    validatedSourceVersion = preview.sourceVersion;
  }

  const sourceSnap = await sourceRef.get();
  if (!sourceSnap.exists || !sourceSnap.data() || !sourceSnap.data().db)
    fail('not-found', 'Aucune donnée historique à migrer.');
  const sourceVersion = snapshotVersion(sourceSnap);
  if (validatedSourceVersion && validatedSourceVersion !== sourceVersion)
    fail('aborted', 'Les données ont changé après la prévisualisation. Relancez la vérification avant la copie.');
  const sourceDb = sourceSnap.data().db;
  const tables = ['clients', 'sales', 'debts', 'payments', 'customerCredits', 'purchases', 'expenses', 'products'];
  const records = [];
  for (const table of tables) {
    const rows = sourceDb[table] === undefined && ['payments','customerCredits','purchases','expenses','products'].includes(table)
      ? [] : sourceDb[table];
    if (!Array.isArray(rows)) fail('failed-precondition', 'Le tableau historique ' + table + ' est invalide.');
    for (const row of rows) records.push({ table, id: row.id, data: row });
  }
  // Le profil du commerce est migré séparément des registres métier.
  // Il est conservé dans settings/profile afin de ne pas écraser le nom du magasin.
  if (sourceDb.profile !== undefined) {
    if (!sourceDb.profile || typeof sourceDb.profile !== 'object' || Array.isArray(sourceDb.profile))
      fail('failed-precondition', 'Le profil historique est invalide.');
    records.push({ table: 'settings', id: 'profile', data: sourceDb.profile });
  }
  const total = records.length;
  const CHUNK_SIZE = 200;
  let result = null;

  await db.runTransaction(async tx => {
    const [currentSource, jobSnap, orgSnap, storeSnap, subSnap] = await Promise.all([
      tx.get(sourceRef), tx.get(jobRef), tx.get(orgRef), tx.get(storeRef),
      tx.get(db.collection('merchantSubscriptions').doc(uid))
    ]);
    if (!currentSource.exists || snapshotVersion(currentSource) !== sourceVersion)
      fail('aborted', 'Les données historiques ont changé pendant la migration. Relancez une prévisualisation.');
    if (!orgSnap.exists || orgSnap.data().ownerUid !== uid || orgSnap.data().status !== 'active')
      fail('permission-denied', 'Réservé au patron de cette organisation active.');
    const sub = subSnap.exists ? subSnap.data() : {};
    const active = (sub.status === 'trial' && sub.trialEnd && sub.trialEnd.toMillis() > Date.now()) ||
      (['active','paid'].includes(sub.status) && sub.paidUntil && sub.paidUntil.toMillis() > Date.now());
    if (!active) fail('permission-denied', 'Abonnement du patron inactif.');
    if (!storeSnap.exists || storeSnap.data().status !== 'active')
      fail('not-found', 'Magasin cible introuvable ou inactif.');

    let cursor = 0;
    if (jobSnap.exists) {
      const job = jobSnap.data();
      if (job.status === 'completed') {
        if (job.sourceVersion !== sourceVersion || job.organizationId !== orgId || job.storeId !== storeId) {
          fail('data-loss', 'Le marqueur de migration terminée ne correspond plus à la source ou au magasin.');
        }
        if (subSnap.data().legacyMigrationStatus !== 'completed') {
          tx.update(subscriptionRef, {
            legacyMigrationStatus: 'completed',
            legacyMigrationJobId: 'legacy-main-v1',
            legacyMigrationCompletedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
          });
        }
        result = { status: 'completed', alreadyCompleted: true, migrated: job.migrated, total: job.total };
        return;
      }
      if (job.sourceVersion !== sourceVersion || job.total !== total || job.migrationId !== 'legacy-main-v1')
        fail('failed-precondition', 'La source ou le périmètre ne correspond plus à la migration en cours.');
      if (!Number.isSafeInteger(job.cursor) || job.cursor < 0 || job.cursor > total)
        fail('data-loss', 'Curseur de migration invalide.');
      cursor = job.cursor;
    }

    const chunk = records.slice(cursor, cursor + CHUNK_SIZE);
    const destinationRefs = chunk.map(record => storeRef.collection(record.table).doc(record.id));
    const destinationSnaps = await Promise.all(destinationRefs.map(ref => tx.get(ref)));
    if (destinationSnaps.some(snap => snap.exists))
      fail('already-exists', 'Un identifiant existe déjà dans le magasin cible. Aucune ligne de ce lot n’a été copiée.');

    for (let i = 0; i < chunk.length; i++) {
      const record = chunk[i];
      tx.create(destinationRefs[i], {
        ...record.data,
        organizationId: orgId,
        storeId,
        legacyMigrationId: 'legacy-main-v1',
        migratedAt: FieldValue.serverTimestamp()
      });
    }
    const nextCursor = cursor + chunk.length;
    const completed = nextCursor >= total;
    const jobData = {
      migrationId: 'legacy-main-v1', organizationId: orgId, storeId, sourcePath: sourceRef.path,
      sourceVersion, total, cursor: nextCursor, migrated: nextCursor,
      status: completed ? 'completed' : 'in_progress',
      updatedAt: FieldValue.serverTimestamp()
    };
    if (!jobSnap.exists) {
      tx.create(jobRef, { ...jobData, createdBy: uid, createdAt: FieldValue.serverTimestamp() });
    } else {
      tx.update(jobRef, jobData);
    }
    // La bascule de sécurité et le statut completed sont engagés dans la même
    // transaction que le dernier lot : aucun état protégé avant copie complète.
    if (completed) {
      tx.update(subscriptionRef, {
        legacyMigrationStatus: 'completed',
        legacyMigrationJobId: 'legacy-main-v1',
        legacyMigrationCompletedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    result = { status: jobData.status, migrated: nextCursor, total, remaining: total - nextCursor,
      chunkSize: chunk.length, sourcePreserved: true };
  });
  return result;
});

exports.getPatronDashboard = onCall({ region: REGION }, async function(request) {
  const {orgId}=request.data||{};
  if(!safeId(orgId)) fail('invalid-argument','Organisation invalide.');
  const uid=request.auth&&request.auth.uid;
  if(!uid) fail('unauthenticated','Connexion requise.');
  const orgRef=db.collection('organizations').doc(orgId), orgSnap=await orgRef.get();
  if(!orgSnap.exists||orgSnap.data().ownerUid!==uid||orgSnap.data().status!=='active') fail('permission-denied','Réservé au patron de cette organisation active.');
  const subSnap=await db.collection('merchantSubscriptions').doc(uid).get(), sub=subSnap.exists?subSnap.data():{};
  const active=(sub.status==='trial'&&sub.trialEnd&&sub.trialEnd.toMillis()>Date.now())||
    (['active','paid'].includes(sub.status)&&sub.paidUntil&&sub.paidUntil.toMillis()>Date.now());
  if(!active) fail('permission-denied','Abonnement inactif.');
  const [storesSnap,legacySnap,membersSnap,ordersSnap,supplierOrdersSnap]=await Promise.all([
    orgRef.collection('stores').get(),
    db.collection('users').doc(uid).collection('comptivaData').doc('main').get(),
    orgRef.collection('members').limit(500).get(),
    orgRef.collection('orders').where('workflowType','==','patron_task').limit(100).get(),
    orgRef.collection('orders').where('workflowType','==','supplier_order').limit(100).get()
  ]);
  const legacyDb=legacySnap.exists&&legacySnap.data()&&legacySnap.data().db;
  // Détecter toutes les familles métier historiques, pas seulement celles
  // affichées sur le tableau de bord : les clients, achats et dépenses doivent
  // aussi être migrés avant de considérer le compte comme raccordé.
  const legacyDataDetected=!!(legacyDb&&typeof legacyDb==='object'&&
    ['clients','sales','debts','payments','customerCredits','products','purchases','expenses']
      .some(key=>Array.isArray(legacyDb[key])&&legacyDb[key].length>0));
  const sellers=membersSnap.docs.map(doc=>{
    const member=doc.data()||{};
    if(member.role!=='seller')return null;
    const lastSeenMs=member.lastSeenAt&&typeof member.lastSeenAt.toMillis==='function'
      ?member.lastSeenAt.toMillis():0;
    const online=member.status==='active'&&member.online===true&&lastSeenMs>0&&
      lastSeenMs<=Date.now()&&(Date.now()-lastSeenMs)<180000;
    return {uid:doc.id,firstName:typeof member.firstName==='string'?member.firstName:'',
      lastName:typeof member.lastName==='string'?member.lastName:'',
      status:typeof member.status==='string'?member.status:'unknown',
      storeIds:Array.isArray(member.storeIds)?member.storeIds.filter(safeId):[],
      online,lastSeenAt:lastSeenMs?new Date(lastSeenMs).toISOString():null};
  }).filter(Boolean);
  const activeStoreDocs=storesSnap.docs.filter(doc=>doc.data().status==='active');
  const stores=await Promise.all(activeStoreDocs.map(async doc=>{
    const base=doc.ref;
    const [sales,debts,payments,products]=await Promise.all([
      base.collection('sales').limit(1000).get(),base.collection('debts').limit(1000).get(),
      base.collection('payments').limit(1000).get(),base.collection('products').limit(1000).get()
    ]);
    const sum=(rows,key)=>rows.docs.reduce((n,d)=>n+(Number.isSafeInteger(d.data()[key])?d.data()[key]:0),0);
    const activeDebts=debts.docs.filter(d=>{const debt=d.data()||{};return !debt.cancelledAt&&debt.status!=='cancelled';});
    const lowStock=products.docs.filter(d=>{const p=d.data();return nonNegativeQty(p.quantity)&&nonNegativeQty(p.alertAt)&&p.quantity<=p.alertAt;}).length;
    return {storeId:doc.id,name:doc.data().name||'Magasin',salesCount:sales.size,
      salesTotal:sum(sales,'total'),debtCount:activeDebts.length,debtRemaining:activeDebts.reduce((n,d)=>n+(Number.isSafeInteger(d.data().remaining)?d.data().remaining:0),0),
      repaymentsTotal:sum(payments,'amount'),productCount:products.size,lowStockCount:lowStock,
      metricsTruncated:sales.size===1000||debts.size===1000||payments.size===1000||products.size===1000};
  }));
  const orders=(await Promise.all(ordersSnap.docs.map(async doc=>{const o=doc.data()||{};const historySnap=await doc.ref.collection('transitions').get();const history=historySnap.docs.map(eventDoc=>{const e=eventDoc.data()||{};return {id:eventDoc.id,fromStatus:e.fromStatus||'',toStatus:e.toStatus||'',reason:e.reason||'',updatedBy:e.updatedBy||'',createdAt:e.createdAt&&typeof e.createdAt.toMillis==='function'?new Date(e.createdAt.toMillis()).toISOString():null};}).sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||''));return {id:doc.id,storeId:o.storeId||'',assignedSellerUid:o.assignedSellerUid||'',title:o.title||'',description:o.description||'',status:o.status||'unknown',createdBy:o.createdBy||'',createdAt:o.createdAt&&typeof o.createdAt.toMillis==='function'?new Date(o.createdAt.toMillis()).toISOString():null,updatedAt:o.updatedAt&&typeof o.updatedAt.toMillis==='function'?new Date(o.updatedAt.toMillis()).toISOString():null,cancellationReason:o.cancellationReason||'',history};}))).sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||''));
  const supplierOrders=(await Promise.all(supplierOrdersSnap.docs.map(async doc=>{
    const o=doc.data()||{}, historySnap=await doc.ref.collection('transitions').get();
    const history=historySnap.docs.map(eventDoc=>{const e=eventDoc.data()||{};return {
      id:eventDoc.id,fromStatus:e.fromStatus||'',toStatus:e.toStatus||'',reason:e.reason||'',
      updatedBy:e.updatedBy||'',createdAt:e.createdAt&&typeof e.createdAt.toMillis==='function'
        ?new Date(e.createdAt.toMillis()).toISOString():null
    };}).sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||''));
    return {id:doc.id,storeId:o.storeId||'',supplierName:o.supplierName||'',
      supplierPhone:o.supplierPhone||'',notes:o.notes||'',status:o.status||'unknown',
      lines:Array.isArray(o.lines)?o.lines.map(line=>({productId:line.productId||'',
        productName:line.productName||line.productId||'',quantity:line.quantity||0,
        receivedQuantity:line.receivedQuantity||0,unitCost:line.unitCost||0})):[],
      createdAt:o.createdAt&&typeof o.createdAt.toMillis==='function'?new Date(o.createdAt.toMillis()).toISOString():null,
      updatedAt:o.updatedAt&&typeof o.updatedAt.toMillis==='function'?new Date(o.updatedAt.toMillis()).toISOString():null,
      history};
  }))).sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||''));
  return {organizationId:orgId,generatedAt:nowIso(),stores,sellers,orders,supplierOrders,
    ordersTruncated:ordersSnap.size===100,supplierOrdersTruncated:supplierOrdersSnap.size===100,
    sellersTruncated:membersSnap.size===500,
    metricsTruncated:stores.some(store=>store.metricsTruncated),
    sellerTotals:{total:sellers.length,active:sellers.filter(s=>s.status==='active').length,
      online:sellers.filter(s=>s.online).length},
    migration:{status:legacyDataDetected?'legacy_data_pending':
        (stores.some(s=>s.salesCount||s.debtCount||s.repaymentsTotal||s.productCount)?'multi_store_data':'no_store_data'),
      legacyDataDetected,message:legacyDataDetected?
        'Des données historiques existent encore dans le compte principal ; elles ne sont pas incluses dans ces totaux tant que la migration contrôlée n’est pas effectuée.':
        'Aucune donnée historique détectée dans le document principal.'},
    totals:stores.reduce((t,s)=>({
    salesCount:t.salesCount+s.salesCount,salesTotal:t.salesTotal+s.salesTotal,
    debtCount:t.debtCount+s.debtCount,debtRemaining:t.debtRemaining+s.debtRemaining,
    repaymentsTotal:t.repaymentsTotal+s.repaymentsTotal,productCount:t.productCount+s.productCount,
    lowStockCount:t.lowStockCount+s.lowStockCount
  }),{salesCount:0,salesTotal:0,debtCount:0,debtRemaining:0,repaymentsTotal:0,productCount:0,lowStockCount:0})};
});


// Rappels d'abonnement créés côté serveur chaque jour à 09:00 (heure de Conakry).
// Les IDs déterministes rendent chaque rappel idempotent : une relance ne le duplique pas.
exports.processSubscriptionReminders = onSchedule({
  schedule: 'every day 09:00',
  timeZone: 'Africa/Conakry',
  region: REGION,
  maxInstances: 1
}, async function() {
  const pageSize = 400;
  let cursor = null;
  let scanned = 0;
  let created = 0;
  while (true) {
    let query = db.collection('merchantSubscriptions').orderBy('__name__').limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    for (const subscriptionDoc of page.docs) {
      const uid = subscriptionDoc.id;
      if (!safeId(uid) || uid === CREATOR_UID) continue;
      const events = buildSubscriptionReminderEvents(subscriptionDoc.data() || {}, Date.now());
      for (const event of events) {
        const notificationRef = db.collection('users').doc(uid)
          .collection('notifications').doc(event.id);
        const result = await db.runTransaction(async tx => {
          const existing = await tx.get(notificationRef);
          if (existing.exists) return false;
          tx.create(notificationRef, {
            type: 'subscription',
            event: event.type,
            title: event.title,
            message: event.message,
            status: 'unread',
            subscriptionExpiry: Timestamp.fromMillis(event.expiryMillis),
            createdAt: FieldValue.serverTimestamp()
          });
          return true;
        });
        if (result) created++;
      }
      scanned++;
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < pageSize) break;
  }
  console.log('[COMPTIVA] Subscription reminders processed', { scanned, created });
});


// Assistance COMPTIVA : toutes les lectures et écritures passent par ces callables.
// Les règles Firestore interdisent l'accès direct aux tickets et aux messages.
const supportStatusLabel = status => status === 'answered' ? 'Répondu' : status === 'resolved' ? 'Résolu' : 'En cours';
exports.sendSupportMessage = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const data = request.data || {};
  const body = typeof data.body === 'string' ? data.body.trim() : '';
  if (!body || body.length > 3000) fail('invalid-argument', 'Le message doit contenir entre 1 et 3 000 caractères.');
  const ticketId = typeof data.ticketId === 'string' ? data.ticketId : '';
  const isCreator = isCreatorAuth(request.auth);
  if (!ticketId) {
    if (isCreator) fail('permission-denied', 'Le Créateur ne peut pas ouvrir une demande commerçant.');
    const subject = typeof data.subject === 'string' ? data.subject.trim() : '';
    const category = typeof data.category === 'string' ? data.category.trim() : '';
    if (!subject || subject.length > 120 || !category || category.length > 80) fail('invalid-argument', 'Titre ou catégorie invalide.');
    const directory = await db.collection('merchantDirectory').doc(uid).get();
    if (!directory.exists || (directory.data() || {}).uid !== uid) fail('failed-precondition', 'Compte commerçant introuvable.');
    const ticketRef = db.collection('supportTickets').doc();
    const messageRef = ticketRef.collection('messages').doc();
    const merchant = directory.data() || {};
    const batch = db.batch();
    batch.create(ticketRef, { merchantUid: uid, merchantEmail: merchant.email || request.auth.token.email || '',
      merchantName: merchant.displayName || '', subject, category, status: 'open',
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), lastMessageAt: FieldValue.serverTimestamp() });
    batch.create(messageRef, { authorUid: uid, authorRole: 'merchant', body,
      createdAt: FieldValue.serverTimestamp() });
    await batch.commit();
    return { ok: true, ticketId: ticketRef.id };
  }
  if (!safeId(ticketId)) fail('invalid-argument', 'Identifiant de demande invalide.');
  const ticketRef = db.collection('supportTickets').doc(ticketId);
  const messageRef = ticketRef.collection('messages').doc();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ticketRef);
    if (!snap.exists) fail('not-found', 'Demande introuvable.');
    const ticket = snap.data() || {};
    if (!isCreator && ticket.merchantUid !== uid) fail('permission-denied', 'Cette demande ne vous appartient pas.');
    tx.create(messageRef, { authorUid: uid, authorRole: isCreator ? 'creator' : 'merchant', body,
      createdAt: FieldValue.serverTimestamp() });
    tx.update(ticketRef, { status: isCreator ? 'answered' : 'open',
      updatedAt: FieldValue.serverTimestamp(), lastMessageAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, ticketId };
});
exports.getSupportTickets = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  let query = db.collection('supportTickets');
  if (!isCreatorAuth(request.auth)) query = query.where('merchantUid', '==', uid);
  const snap = await query.orderBy('updatedAt', 'desc').limit(100).get();
  return { ok: true, tickets: snap.docs.map(doc => {
    const d = doc.data() || {};
    const time = d.updatedAt && typeof d.updatedAt.toMillis === 'function' ? d.updatedAt.toMillis() : null;
    return { id: doc.id, subject: d.subject || '', category: d.category || '',
      status: d.status || 'open', statusLabel: supportStatusLabel(d.status),
      merchantUid: d.merchantUid || '', merchantEmail: d.merchantEmail || '',
      updatedAt: time ? new Date(time).toLocaleString('fr-FR') : '' };
  }) };
});
exports.getSupportConversation = onCall({ region: REGION }, async function(request) {
  const uid = request.auth && request.auth.uid;
  if (!uid) fail('unauthenticated', 'Connexion requise.');
  const ticketId = request.data && request.data.ticketId;
  if (!safeId(ticketId)) fail('invalid-argument', 'Identifiant de demande invalide.');
  const ticket = await db.collection('supportTickets').doc(ticketId).get();
  if (!ticket.exists) fail('not-found', 'Demande introuvable.');
  if (!isCreatorAuth(request.auth) && ticket.data().merchantUid !== uid) fail('permission-denied', 'Cette conversation est privée.');
  const snap = await ticket.ref.collection('messages').orderBy('createdAt', 'asc').limit(200).get();
  return { ok: true, messages: snap.docs.map(doc => {
    const d = doc.data() || {}, ms = d.createdAt && typeof d.createdAt.toMillis === 'function' ? d.createdAt.toMillis() : null;
    return { authorRole: d.authorRole === 'creator' ? 'creator' : 'merchant', body: d.body || '',
      createdAt: ms ? new Date(ms).toLocaleString('fr-FR') : '' };
  }) };
});
