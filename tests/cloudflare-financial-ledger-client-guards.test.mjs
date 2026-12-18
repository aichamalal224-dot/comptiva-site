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
