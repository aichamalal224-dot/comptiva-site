import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { normalizeStoreExpense } = require("../functions/financial-ledger.js");
const functionSource = readFileSync(new URL("../functions/index.js", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../multi-store-app.js", import.meta.url), "utf8");
const htmlSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");

const valid = {
  category: "Transport", description: "Livraison fournisseur", amount: 125000,
  currency: "GNF", date: "2026-12-16", method: "Espèces", note: "Course"
};

test("financial expense validation accepts and normalizes a valid expense", () => {
  assert.deepEqual(normalizeStoreExpense(valid, { today: "2026-12-17" }), valid);
});

test("financial expense validation rejects malformed amounts, dates, currencies and methods", () => {
  for (const patch of [
    { amount: 0 }, { amount: 1.25 }, { currency: "EUR" }, { method: "Crédit fournisseur" },
    { date: "2026-02-30" }, { date: "2026-12-18" }, { category: " " }, { description: "" }
  ]) assert.throws(() => normalizeStoreExpense({ ...valid, ...patch }, { today: "2026-12-17" }));
});

test("expense callable authorizes the store actor and writes expense, ledger and idempotency atomically", () => {
  const start = functionSource.indexOf("exports.recordStoreExpense = onCall");
  const end = functionSource.indexOf("exports.dispatchStockTransfer = onCall", start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const handler = functionSource.slice(start, end);
  assert.match(handler, /actorFor\.call\(request, orgId, storeId, 'expenses:create'\)/);
  assert.match(handler, /db\.runTransaction/);
  assert.match(handler, /tx\.create\(expenseRef/);
  assert.match(handler, /tx\.create\(ledgerRef/);
  assert.match(handler, /tx\.create\(idemRef/);
  assert.match(handler, /acceptedCurrencies\.includes\(expense\.currency\)/);
});

test("supplier receipts write purchase and financial ledger entries with currency validation", () => {
  const createStart = functionSource.indexOf("exports.createSupplierOrder = onCall");
  const receiveStart = functionSource.indexOf("exports.receiveSupplierOrder = onCall");
  const receiveEnd = functionSource.indexOf("exports.getStoreOpenDebts = onCall", receiveStart);
  const create = functionSource.slice(createStart, receiveStart);
  const receive = functionSource.slice(receiveStart, receiveEnd);
  assert.match(create, /!\['GNF','XOF'\]\.includes\(currency\)/);
  assert.match(create, /acceptedCurrencies\.includes\(currency\)/);
  assert.match(create, /currency,/);
  assert.match(receive, /const orderCurrency = order\.currency \|\| 'GNF'/);
  assert.match(receive, /purchaseRefs/);
  assert.match(receive, /ledgerRefs/);
  assert.match(receive, /tx\.create\(ledgerRefs\[i\]/);
  assert.match(receive, /completeHistory/);
  assert.match(receive, /functions\/data-loss|data-loss/);
  assert.match(htmlSource, /id="multiStoreSupplierCurrency"/);
  assert.match(appSource, /currency,lines\}\)/);
});

test("unpaid-credit sale cancellation is authorized and restores debt and stock in one transaction", () => {
  const start = functionSource.indexOf("exports.cancelUnpaidStoreCreditSale = onCall");
  const end = functionSource.indexOf("exports.dispatchStockTransfer = onCall", start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const handler = functionSource.slice(start, end);
  assert.match(handler, /actorFor\.call\(request, orgId, storeId, 'sales:cancel'\)/);
  assert.match(handler, /db\.runTransaction/);
  assert.match(handler, /collectionGroup\('payments'\)/);
  assert.match(handler, /tx\.update\(productRef/);
  assert.match(handler, /tx\.update\(debtRef/);
  assert.match(handler, /tx\.update\(saleRef/);
  assert.match(handler, /tx\.create\(movementRef/);
  assert.match(handler, /tx\.create\(ledgerRef/);
  assert.match(handler, /tx\.create\(idemRef/);
  assert.match(handler, /paymentsSnap\.empty/);
});

test("shared debt repayments append an inflow ledger event and verify it on retry", () => {
  const start = functionSource.indexOf("exports.recordSharedDebtPayment = onCall");
  const end = functionSource.indexOf("exports.", start + 10);
  const handler = functionSource.slice(start, end);
  assert.match(handler, /collection\('financialLedger'\)\.doc\('payment_'\+paymentId\)/);
  assert.match(handler, /tx\.create\(ledgerRef/);
  assert.match(handler, /operationType:'debt_payment'/);
  assert.match(handler, /direction:'inflow'/);
  assert.match(handler, /priorLedger\.operationType!=='debt_payment'/);
  assert.match(handler, /data-loss/);
});

test("owner cancellation UI loads eligible sales and invokes the server callable", () => {
  assert.match(htmlSource, /id="multiStoreOwnerCancellableSale"/);
  assert.match(appSource, /callComptivaStoreQueryOperation\(organization\.id,storeId,'cancellable-credit-sales'\)/);
  assert.match(appSource, /callComptivaStoreWriteOperation\(organization\.id,storeId,'credit-sale-cancel'/);
  assert.match(appSource, /pendingOperation\('multiStoreOwnerCancelSaleButton'/);
});

test("owner expense form uses the transactional Worker route and not the local database", () => {
  assert.match(htmlSource, /id="multiStoreOwnerExpenseCard"/);
  assert.match(htmlSource, /function openForm\(kind,extra=\{\}\)\{if\(kind==='expense'&&window\.comptivaOwnerStoreMode\)/);
  assert.match(appSource, /callComptivaStoreWriteOperation\(organization\.id,storeId,'expense-record'/);
  assert.match(appSource, /pendingOperation\('multiStoreOwnerExpenseButton'/);
});


test("supplier return UI uses the transactional Worker route", () => {
  assert.match(appSource, /callComptivaStoreWriteOperation\(organization\.id,storeId,'supplier-return'/);
  assert.doesNotMatch(appSource, /callComptivaTaskFunction\('recordSupplierReturn'/);
});

test("customer return UI preserves Orange Money as a supported refund method", () => {
  assert.match(appSource, /\['Espèces','Orange Money','Mobile Money','Avoir client'\]\.includes\(method\)/);
});


test("customer return and customer credit application UI use only the transactional Worker routes", () => {
  assert.match(appSource, /callComptivaStoreWriteOperation\(organization\.id,storeId,'customer-return'/);
  assert.match(appSource, /callComptivaStoreWriteOperation\(organization\.id,storeId,'customer-credit-apply'/);
  assert.doesNotMatch(appSource, /callComptivaTaskFunction\('recordStoreCustomerReturn'/);
  assert.doesNotMatch(appSource, /callComptivaTaskFunction\('applyStoreCustomerCreditToDebt'/);
});

test("classic owner credit-application shortcut is redirected before local form handling", () => {
  const start = htmlSource.indexOf("function openForm(kind,extra={}){");
  const end = htmlSource.indexOf("\nfunction ", start + 10);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const openForm = htmlSource.slice(start, end);
  const redirect = openForm.indexOf("if(kind==='creditApply'&&window.comptivaOwnerStoreMode)");
  const localForm = openForm.indexOf("currentForm=kind");
  assert.ok(redirect >= 0 && redirect < localForm,
    "owner credit application must reach the server-authoritative multi-store form before any local form can be opened");
  assert.match(openForm, /multiStoreCustomerCreditApplyCard/);
  assert.match(htmlSource, /id="multiStoreCustomerCreditApplyCard"/);
});
test("classic credit application cannot write locally in multi-store mode", () => {
  const start = htmlSource.indexOf("function saveForm(e){");
  const end = htmlSource.indexOf("\nfunction ", start + 10);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const saveForm = htmlSource.slice(start, end);
  const guard = saveForm.indexOf("if(currentForm==='creditApply'&&multiStoreFinancialMode)");
  const mutation = saveForm.indexOf("if(currentForm==='creditApply'){");
  assert.ok(guard >= 0 && mutation > guard,
    "multi-store credit application must be stopped before local credit/payment mutations");
  assert.match(saveForm, /Aucune écriture locale n’a été effectuée/);
});
