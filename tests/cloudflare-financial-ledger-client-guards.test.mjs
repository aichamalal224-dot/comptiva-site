import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("multi-store purchase and expense forms are blocked before local mutation", () => {
  const guard = html.indexOf("multiStoreFinancialMode&&(currentForm==='purchase'||currentForm==='expense')");
  const localPurchaseWrite = html.indexOf("db.purchases.push(purchaseRecord)");
  const localExpenseWrite = html.indexOf("db.expenses.push(");
  assert.notEqual(guard, -1, "purchase/expense guard must exist");
  assert.notEqual(localPurchaseWrite, -1, "purchase write anchor must exist");
  assert.notEqual(localExpenseWrite, -1, "expense write anchor must exist");
  assert.ok(guard < localPurchaseWrite, "guard must run before purchase mutation");
  assert.ok(guard < localExpenseWrite, "guard must run before expense mutation");
});

test("multi-store unpaid-credit cancellation is blocked before ledger mutation", () => {
  const start = html.indexOf("function cancelUnpaidCreditSale(saleId)");
  assert.notEqual(start, -1, "cancellation handler must exist");
  const handler = html.slice(start, start + 900);
  const guard = handler.indexOf("window.comptivaSellerStoreMode||window.comptivaOwnerStoreMode");
  const ledgerLookup = handler.indexOf("const sale=");
  const mutation = handler.indexOf("comptivaCancelUnpaidCreditSale(db,saleId");
  assert.notEqual(guard, -1, "multi-store cancellation guard must exist");
  assert.ok(guard < ledgerLookup, "guard must run before reading sale for mutation");
  assert.ok(guard < mutation, "guard must run before cancellation mutation");
});

test("completed legacy migration locks the classic register locally and prevents cloud sync", () => {
  const saveStart = html.indexOf("function saveDB()");
  const saveEnd = html.indexOf("function id(", saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart, "classic save handler must exist");
  const save = html.slice(saveStart, saveEnd);
  const localLock = save.indexOf("subscription.legacyMigrationStatus==='completed'");
  const localWrite = save.indexOf("localStorage.setItem(STORE");
  assert.ok(localLock >= 0 && localLock < localWrite,
    "completed migration must block local legacy writes before localStorage is changed");
  assert.match(save.slice(localLock, localWrite), /return false/);

  const queueStart = html.indexOf("function krediQueueCloudSave()");
  const queueEnd = html.indexOf("async function krediTestAuthNetwork()", queueStart);
  assert.ok(queueStart >= 0 && queueEnd > queueStart, "cloud save queue must exist");
  const queue = html.slice(queueStart, queueEnd);
  const cloudLock = queue.indexOf("subscription.legacyMigrationStatus==='completed'");
  const firestoreWrite = queue.indexOf("transaction.set(ref,");
  assert.ok(cloudLock >= 0 && cloudLock < firestoreWrite,
    "completed migration must stop the legacy Firestore write queue before transaction.set");

  const multiStore = readFileSync(new URL("../multi-store-app.js", import.meta.url), "utf8");
  const completion = multiStore.indexOf("result.status==='completed'&&typeof window.krediLoadMerchantSubscription");
  assert.ok(completion >= 0,
    "the migration UI must refresh the server subscription marker immediately after the final batch");
});
