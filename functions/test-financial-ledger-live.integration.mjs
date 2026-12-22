import { randomUUID } from "node:crypto";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const PROJECT = "comptiva-test";
const WORKER = process.env.COMPTIVA_TEST_WORKER_URL || "https://comptiva-business-test.aichamalal224.workers.dev";
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_COMPTIVA_TEST;
if (process.env.FIREBASE_PROJECT_ID !== PROJECT || !serviceAccountJson) {
  throw new Error("Identifiants Firebase TEST absents ou projet incorrect.");
}
const serviceAccount = JSON.parse(serviceAccountJson);
if (serviceAccount.project_id !== PROJECT ||
    !String(serviceAccount.client_email || "").endsWith("@comptiva-test.iam.gserviceaccount.com")) {
  throw new Error("Le compte de service ne correspond pas à Firebase TEST.");
}
const app = getApps()[0] || initializeApp({ credential: cert(serviceAccount), projectId: PROJECT });
const auth = getAuth(app);
const db = getFirestore(app);
const html = await (await import("node:fs/promises")).readFile(new URL("../index.html", import.meta.url), "utf8");
const apiKey = html.match(/apiKey:\s*"([^"]+)"/)?.[1];
if (!apiKey) throw new Error("Clé Web publique Firebase TEST introuvable.");
const runId = randomUUID().replace(/-/g, "");
const orgId = "finlive_" + runId.slice(0, 18);
const storeId = "store_main";
const clientId = "client_" + runId.slice(0, 10);
const productId = "product_" + runId.slice(0, 10);
const headers = token => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const report = [];
const identities = [];
let ownerUid = "";
let sellerUid = "";
let ownerToken = "";
let sellerToken = "";

async function createIdentity(label) {
  const email = "comptiva-financial-" + runId + "-" + label + "@example.com";
  const password = randomUUID() + "Aa1!";
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(apiKey), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  assert(response.ok && result.localId && result.idToken,
    "Création identité Firebase TEST impossible (HTTP " + response.status + ").");
  identities.push({ uid: result.localId, idToken: result.idToken });
  return { uid: result.localId, email, idToken: result.idToken };
}

async function call(operation, token, body) {
  const response = await fetch(WORKER + "/api/stores/" + orgId + "/" + storeId + "/" + operation, {
    method: "POST", headers: headers(token), body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function check(name, fn) {
  await fn();
  report.push(name);
  console.log("PASS — " + name);
}

async function cleanup() {
  await db.recursiveDelete(db.doc("organizations/" + orgId)).catch(() => {});
  for (const uid of [ownerUid, sellerUid].filter(Boolean)) {
    await Promise.all([
      db.doc("merchantDirectory/" + uid).delete().catch(() => {}),
      db.doc("merchantSubscriptions/" + uid).delete().catch(() => {})
    ]);
  }
  for (const identity of identities) {
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key=" + encodeURIComponent(apiKey), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: identity.idToken }), signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("Suppression d'une identité Firebase TEST impossible (HTTP " + response.status + ").");
  }
  const [org, directory, subscription] = ownerUid ? await Promise.all([
    db.doc("organizations/" + orgId).get(),
    db.doc("merchantDirectory/" + ownerUid).get(),
    db.doc("merchantSubscriptions/" + ownerUid).get()
  ]) : [];
  if (ownerUid && (org.exists || directory.exists || subscription.exists)) {
    throw new Error("Le nettoyage des fixtures financières TEST n'a pas été confirmé.");
  }
  console.log("NETTOYAGE FINANCIER TEST CONFIRMÉ — identités temporaires et organisation supprimées.");
}

try {
  const owner = await createIdentity("owner");
  const seller = await createIdentity("seller");
  ownerUid = owner.uid;
  sellerUid = seller.uid;
  ownerToken = owner.idToken;
  sellerToken = seller.idToken;

  const future = Timestamp.fromMillis(Date.now() + 30 * 86400000);
  await db.doc("merchantDirectory/" + ownerUid).set({ uid: ownerUid, email: owner.email, displayName: "COMPTIVA finance TEST" });
  await db.doc("merchantSubscriptions/" + ownerUid).set({ uid: ownerUid, status: "paid", paidUntil: future });
  await db.doc("organizations/" + orgId).set({ ownerUid, status: "active", storeCount: 1, testRunId: runId });
  await db.doc("organizations/" + orgId + "/stores/" + storeId).set({
    name: "Magasin financier TEST", status: "active", currencyMode: "GNF_ONLY", primaryCurrency: "GNF"
  });
  await db.doc("organizations/" + orgId + "/members/" + sellerUid).set({
    uid: sellerUid, role: "seller", status: "active", storeIds: [storeId], permissions: []
  });
  const productRef = db.doc("organizations/" + orgId + "/stores/" + storeId + "/products/" + productId);
  await productRef.set({ organizationId: orgId, storeId, productId, name: "Produit financier TEST", quantity: 10, salePrice: 1000 });

  // 1 — Expense recording: server authorization, validated GNF record, ledger and idempotent retry.
  const expenseBody = {
    expenseId: "expense_" + runId.slice(0, 12), idempotencyKey: "expensekey_" + runId.slice(0, 12),
    category: "Transport", description: "Dépense automatisée de certification TEST",
    amount: 1200, currency: "GNF", date: new Date().toISOString().slice(0, 10), method: "Espèces", note: "TEST uniquement"
  };
  await check("dépense — écriture atomique Firestore et registre financier", async () => {
    const r = await call("expense-record", ownerToken, expenseBody);
    assert(r.status === 200 && r.data.ok === true, "Dépense refusée : " + JSON.stringify(r.data));
    const [expense, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/expenses/" + expenseBody.expenseId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/expense_" + expenseBody.expenseId).get()
    ]);
    assert(expense.exists && expense.data().amount === 1200 && expense.data().currency === "GNF" &&
      ledger.exists && ledger.data().operationType === "expense" && ledger.data().amount === 1200,
      "Dépense ou écriture de journal absente/incohérente.");
  });
  await check("dépense — rejeu idempotent sans double écriture", async () => {
    const r = await call("expense-record", ownerToken, expenseBody);
    assert(r.status === 200 && r.data.data?.alreadyApplied === true, "Rejeu dépense non reconnu.");
    const snap = await db.collection("organizations/" + orgId + "/stores/" + storeId + "/expenses").get();
    assert(snap.size === 1, "Le rejeu a créé une seconde dépense.");
  });

  // 2 — Cancel an entirely unpaid credit sale; verify debt, stock, reversal ledger and idempotency.
  const cancelSaleId = "cancel_sale_" + runId.slice(0, 10);
  const cancelDebtId = "cancel_debt_" + runId.slice(0, 10);
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + cancelSaleId).set({
    id: cancelSaleId, organizationId: orgId, storeId, productId, clientId, debtId: cancelDebtId,
    saleType: "credit", quantity: 2, unitPrice: 1000, total: 2000, paidAmount: 0, creditAmount: 2000
  });
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + cancelDebtId).set({
    organizationId: orgId, storeId, saleId: cancelSaleId, clientId, amount: 2000, paidAmount: 0, remaining: 2000, status: "unpaid"
  });
  await check("annulation crédit — annulation atomique dette/vente, stock et journal de contrepassation", async () => {
    const body = { saleId: cancelSaleId, idempotencyKey: "cancelkey_" + runId.slice(0, 12) };
    const r = await call("credit-sale-cancel", ownerToken, body);
    assert(r.status === 200 && r.data.data?.ok === true, "Annulation refusée : " + JSON.stringify(r.data));
    const [sale, debt, product, movement, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + cancelSaleId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + cancelDebtId).get(),
      productRef.get(),
      db.doc("organizations/" + orgId + "/stockMovements/sale_cancel_" + cancelSaleId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/sale_cancellation_" + cancelSaleId).get()
    ]);
    assert(!!sale.data().cancelledAt && debt.data().status === "cancelled" &&
      debt.data().remaining === 0 && product.data().quantity === 12 &&
      movement.exists && movement.data().quantityDelta === 2 &&
      ledger.exists && ledger.data().direction === "reversal" && ledger.data().amount === 2000,
      "Annulation, dette, stock ou journal incohérent.");
  });
  await check("annulation crédit — rejeu idempotent", async () => {
    const [saleReplay, debtReplay, movementReplay, ledgerReplay, idemReplay] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + cancelSaleId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + cancelDebtId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/sale_cancel_" + cancelSaleId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/sale_cancellation_" + cancelSaleId).get(),
      db.doc("organizations/" + orgId + "/saleCancellationIdempotency/cancelkey_" + runId.slice(0, 12)).get()
    ]);
    const r = await call("credit-sale-cancel", ownerToken, {
      saleId: cancelSaleId, idempotencyKey: "cancelkey_" + runId.slice(0, 12)
    });
    const diagnostic = {
      status: r.status, response: r.data,
      sale: saleReplay.data(), debt: debtReplay.data(),
      movement: movementReplay.data(), ledger: ledgerReplay.data(), idempotency: idemReplay.data()
    };
    assert(r.status === 200 && r.data.data?.alreadyApplied === true,
      "Rejeu annulation non reconnu — diagnostic marqueurs TEST : " + JSON.stringify(diagnostic));
  });

  // 3 — Supplier return: refund capped by amount actually paid, stock/purchase/history/ledger consistent.
  const purchaseId = "purchase_" + runId.slice(0, 12);
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/purchases/" + purchaseId).set({
    id: purchaseId, organizationId: orgId, storeId, productId, item: "Produit financier TEST",
    supplier: "Fournisseur TEST", quantity: 2, unitPrice: 500, amount: 1000,
    paidAmount: 1000, currency: "GNF", method: "Espèces"
  });
  const supplierReturnBody = {
    purchaseId, returnId: "supplier_return_" + runId.slice(0, 10),
    idempotencyKey: "supplierkey_" + runId.slice(0, 10), quantity: 1,
    method: "Espèces", reason: "Retour fournisseur certification TEST"
  };
  await check("retour fournisseur — remboursement plafonné, stock et journal cohérents", async () => {
    const r = await call("supplier-return", ownerToken, supplierReturnBody);
    assert(r.status === 200 && r.data.data?.refundAmount === 500, "Retour fournisseur refusé : " + JSON.stringify(r.data));
    const [purchase, product, returned, movement, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/purchases/" + purchaseId).get(),
      productRef.get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/supplierReturns/" + supplierReturnBody.returnId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/supplier_return_" + supplierReturnBody.returnId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/supplier_return_" + supplierReturnBody.returnId).get()
    ]);
    assert(purchase.data().returnedQuantity === 1 && purchase.data().returnedAmount === 500 &&
      product.data().quantity === 11 && returned.exists && returned.data().refundAmount === 500 &&
      movement.exists && movement.data().quantityDelta === -1 &&
      ledger.exists && ledger.data().direction === "inflow" && ledger.data().amount === 500,
      "Retour fournisseur, stock ou journal incohérent.");
  });
  await check("retour fournisseur — rejeu idempotent sans nouvelle baisse de stock", async () => {
    const before = (await productRef.get()).data().quantity;
    const r = await call("supplier-return", ownerToken, supplierReturnBody);
    assert(r.status === 200 && r.data.data?.alreadyApplied === true &&
      (await productRef.get()).data().quantity === before, "Rejeu retour fournisseur incorrect.");
  });

  // 4 — Customer return creates an actual customer credit; verify gross/refund/stock/ledger.
  const returnSaleId = "return_sale_" + runId.slice(0, 10);
  const returnId = "customer_return_" + runId.slice(0, 10);
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + returnSaleId).set({
    id: returnSaleId, organizationId: orgId, storeId, productId, clientId,
    quantity: 2, unitPrice: 1000, total: 2000, paidAmount: 2000, creditAmount: 0, currency: "GNF"
  });
  const returnBody = {
    saleId: returnSaleId, returnId, idempotencyKey: "customerkey_" + runId.slice(0, 10),
    quantity: 1, method: "Avoir client", reason: "Retour client certification TEST"
  };
  await check("retour client — avoir émis, stock restauré et journal non monétaire", async () => {
    const r = await call("customer-return", ownerToken, returnBody);
    assert(r.status === 200 && r.data.data?.grossReturnAmount === 1000 &&
      r.data.data?.refundAmount === 1000 && r.data.data?.creditId === "return_" + returnId,
      "Retour client refusé ou ventilation incorrecte : " + JSON.stringify(r.data));
    const [sale, product, returned, credit, movement, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + returnSaleId).get(),
      productRef.get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/customerReturns/" + returnId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/customerCredits/return_" + returnId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/customer_return_" + returnId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/customer_return_" + returnId).get()
    ]);
    assert(sale.data().returnedQuantity === 1 && product.data().quantity === 12 &&
      returned.exists && returned.data().grossReturnAmount === 1000 &&
      credit.exists && credit.data().type === "issued" && credit.data().amount === 1000 &&
      movement.exists && movement.data().quantityDelta === 1 &&
      ledger.exists && ledger.data().direction === "non_cash" && ledger.data().operationType === "customer_return_credit",
      "Avoir, vente, stock ou journal de retour client incohérent.");
  });
  await check("retour client — rejeu idempotent sans double émission d'avoir ni mouvement", async () => {
    const before = (await productRef.get()).data().quantity;
    const r = await call("customer-return", ownerToken, returnBody);
    assert(r.status === 200 && r.data.data?.alreadyApplied === true &&
      (await productRef.get()).data().quantity === before, "Rejeu retour client incorrect.");
    const credits = await db.collection("organizations/" + orgId + "/stores/" + storeId + "/customerCredits").get();
    assert(credits.size === 1, "Le rejeu a émis un second avoir.");
  });

  // 5 — Apply part of the issued credit to a different open debt.
  const applyDebtId = "apply_debt_" + runId.slice(0, 10);
  const applyCreditId = "return_" + returnId;
  const paymentId = "credit_payment_" + runId.slice(0, 10);
  const creditApplyBody = {
    debtId: applyDebtId, creditId: applyCreditId, paymentId,
    idempotencyKey: "applykey_" + runId.slice(0, 10), amount: 600
  };
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + applyDebtId).set({
    organizationId: orgId, storeId, clientId, amount: 800, paidAmount: 0, remaining: 800, status: "unpaid"
  });
  await check("application avoir — paiement non monétaire, dette et registre mis à jour atomiquement", async () => {
    const r = await call("customer-credit-apply", ownerToken, creditApplyBody);
    assert(r.status === 200 && r.data.data?.ok === true &&
      r.data.data?.method === "Avoir client" && r.data.data?.amount === 600,
      "Application d'avoir refusée : " + JSON.stringify(r.data));
    const [debt, payment, applied, credit, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + applyDebtId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/payments/" + paymentId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/customerCredits/applied_" + paymentId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/customerCredits/" + applyCreditId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/customer_credit_applied_" + paymentId).get()
    ]);
    assert(debt.data().paidAmount === 600 && debt.data().remaining === 200 &&
      payment.exists && payment.data().status === "posted" && payment.data().method === "Avoir client" &&
      applied.exists && applied.data().sourceCreditId === applyCreditId && applied.data().amount === 600 &&
      credit.exists && ledger.exists && ledger.data().direction === "non_cash" &&
      ledger.data().amount === 600 && ledger.data().method === "Avoir client",
      "Paiement avoir, solde dette ou journal financier incohérent.");
  });
  await check("application avoir — rejeu idempotent sans second paiement", async () => {
    const r = await call("customer-credit-apply", ownerToken, creditApplyBody);
    assert(r.status === 200 && r.data.data?.alreadyApplied === true, "Rejeu application avoir non reconnu.");
    const payments = await db.collection("organizations/" + orgId + "/stores/" + storeId + "/payments")
      .where("debtId", "==", applyDebtId).get();
    assert(payments.size === 1, "Le rejeu a créé un second paiement.");
  });


  // Boundary 1 — supplier refund must never exceed the amount actually paid.
  const cappedPurchaseId = "purchase_cap_" + runId.slice(0, 10);
  const cappedReturnId = "supplier_cap_" + runId.slice(0, 10);
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/purchases/" + cappedPurchaseId).set({
    id: cappedPurchaseId, organizationId: orgId, storeId, productId, item: "Achat partiellement payé TEST",
    supplier: "Fournisseur TEST", quantity: 1, unitPrice: 500, amount: 500, paidAmount: 200,
    currency: "GNF", method: "Espèces"
  });
  await check("limite fournisseur — remboursement supérieur au montant payé refusé sans mutation", async () => {
    const beforeStock = (await productRef.get()).data().quantity;
    const r = await call("supplier-return", ownerToken, {
      purchaseId: cappedPurchaseId, returnId: cappedReturnId,
      idempotencyKey: "supplier_cap_key_" + runId.slice(0, 10), quantity: 1,
      method: "Espèces", reason: "Contrôle plafond de remboursement TEST"
    });
    assert(r.status >= 400, "Un remboursement supérieur au montant payé a été accepté.");
    const [purchase, returned, movement, ledger, afterProduct] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/purchases/" + cappedPurchaseId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/supplierReturns/" + cappedReturnId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/supplier_return_" + cappedReturnId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/supplier_return_" + cappedReturnId).get(),
      productRef.get()
    ]);
    assert(!returned.exists && !movement.exists && !ledger.exists &&
      purchase.data().returnedQuantity === undefined && purchase.data().returnedAmount === undefined &&
      afterProduct.data().quantity === beforeStock,
      "Le refus du remboursement excessif a laissé une mutation partielle.");
  });

  // Boundary 2 — selected credit balance is 400 after the earlier 600 application.
  const excessCreditDebtId = "credit_excess_debt_" + runId.slice(0, 10);
  const excessCreditPaymentId = "credit_excess_pay_" + runId.slice(0, 10);
  const excessCreditBody = {
    debtId: excessCreditDebtId, creditId: applyCreditId, paymentId: excessCreditPaymentId,
    idempotencyKey: "credit_excess_key_" + runId.slice(0, 10), amount: 401
  };
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + excessCreditDebtId).set({
    organizationId: orgId, storeId, clientId, amount: 800, paidAmount: 0, remaining: 800, status: "unpaid"
  });
  await check("limite avoir — dépassement du solde disponible refusé sans mutation", async () => {
    const r = await call("customer-credit-apply", ownerToken, excessCreditBody);
    assert(r.status >= 400, "Une utilisation supérieure au solde de l'avoir a été acceptée.");
    const [debt, payment, applied, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + excessCreditDebtId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/payments/" + excessCreditPaymentId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/customerCredits/applied_" + excessCreditPaymentId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/customer_credit_applied_" + excessCreditPaymentId).get()
    ]);
    assert(debt.data().paidAmount === 0 && debt.data().remaining === 800 &&
      !payment.exists && !applied.exists && !ledger.exists,
      "Le refus du dépassement d'avoir a laissé une mutation partielle.");
  });

  // Boundary 3 — available credit is sufficient, but the remaining debt is only 100.
  const debtLimitId = "debt_limit_" + runId.slice(0, 10);
  const debtLimitPaymentId = "debt_limit_pay_" + runId.slice(0, 10);
  const debtLimitExistingPaymentId = "debt_limit_existing_" + runId.slice(0, 10);
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + debtLimitId).set({
    organizationId: orgId, storeId, clientId, amount: 500, paidAmount: 400, remaining: 100, status: "partially_paid"
  });
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/payments/" + debtLimitExistingPaymentId).set({
    id: debtLimitExistingPaymentId, organizationId: orgId, storeId, debtId: debtLimitId,
    clientId, amount: 400, method: "Espèces", status: "posted", idempotencyKey: "existing_" + runId.slice(0, 10)
  });
  await check("limite dette — avoir supérieur au reste dû refusé sans mutation", async () => {
    const r = await call("customer-credit-apply", ownerToken, {
      debtId: debtLimitId, creditId: applyCreditId, paymentId: debtLimitPaymentId,
      idempotencyKey: "debt_limit_key_" + runId.slice(0, 10), amount: 200
    });
    assert(r.status >= 400, "Une application supérieure au reste dû a été acceptée.");
    const [debt, payment, applied, ledger] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + debtLimitId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/payments/" + debtLimitPaymentId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/customerCredits/applied_" + debtLimitPaymentId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/customer_credit_applied_" + debtLimitPaymentId).get()
    ]);
    assert(debt.data().paidAmount === 400 && debt.data().remaining === 100 &&
      !payment.exists && !applied.exists && !ledger.exists,
      "Le refus au-delà du reste dû a laissé une mutation partielle.");
  });

  // Boundary 4 — the current cancellation policy rejects any sale with prior payment.
  const partialSaleId = "partial_sale_" + runId.slice(0, 10);
  const partialDebtId = "partial_debt_" + runId.slice(0, 10);
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + partialSaleId).set({
    id: partialSaleId, organizationId: orgId, storeId, productId, clientId, debtId: partialDebtId,
    saleType: "credit", quantity: 1, unitPrice: 2000, total: 2000, paidAmount: 500, creditAmount: 1500
  });
  await db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + partialDebtId).set({
    organizationId: orgId, storeId, saleId: partialSaleId, clientId,
    amount: 1500, paidAmount: 0, remaining: 1500, status: "unpaid"
  });
  await check("limite annulation — vente déjà partiellement payée refusée sans mutation", async () => {
    const beforeStock = (await productRef.get()).data().quantity;
    const r = await call("credit-sale-cancel", ownerToken, {
      saleId: partialSaleId, idempotencyKey: "partial_cancel_" + runId.slice(0, 10)
    });
    assert(r.status >= 400, "Une vente déjà partiellement payée a été annulée.");
    const [sale, debt, movement, ledger, afterProduct] = await Promise.all([
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/sales/" + partialSaleId).get(),
      db.doc("organizations/" + orgId + "/stores/" + storeId + "/debts/" + partialDebtId).get(),
      db.doc("organizations/" + orgId + "/stockMovements/sale_cancel_" + partialSaleId).get(),
      db.doc("organizations/" + orgId + "/financialLedger/sale_cancellation_" + partialSaleId).get(),
      productRef.get()
    ]);
    assert(!sale.data().cancelledAt && debt.data().status === "unpaid" &&
      debt.data().remaining === 1500 && !movement.exists && !ledger.exists &&
      afterProduct.data().quantity === beforeStock,
      "Le refus d'annulation partielle a laissé une mutation partielle.");
  });

  // Owner-only policy: seller must be denied by the deployed Worker for every financial mutation.
  const cases = [
    ["expense-record", expenseBody],
    ["credit-sale-cancel", { saleId: cancelSaleId, idempotencyKey: "seller_cancel_" + runId.slice(0, 8) }],
    ["supplier-return", { ...supplierReturnBody, returnId: "seller_supplier_" + runId.slice(0, 8), idempotencyKey: "seller_supplier_key_" + runId.slice(0, 8) }],
    ["customer-return", { ...returnBody, returnId: "seller_return_" + runId.slice(0, 8), idempotencyKey: "seller_return_key_" + runId.slice(0, 8) }],
    ["customer-credit-apply", { ...creditApplyBody, paymentId: "seller_payment_" + runId.slice(0, 8), idempotencyKey: "seller_apply_" + runId.slice(0, 8) }]
  ];
  await check("sécurité — vendeur refusé sur les cinq opérations financières", async () => {
    for (const [operation, body] of cases) {
      const r = await call(operation, sellerToken, body);
      assert(r.status === 403, "Le vendeur a été autorisé sur " + operation + " (HTTP " + r.status + ").");
    }
  });

  console.log("BILAN FINANCIER WORKER TEST RÉEL : " + report.length + " contrôles réussis ; 0 ignoré.");
} finally {
  await cleanup();
}
