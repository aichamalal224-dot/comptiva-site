import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("multi-store purchase and expense forms are blocked before local mutation", () => {
  const saveFormStart = html.indexOf("function saveForm(e)");
  const saveFormEnd = html.indexOf("function ", saveFormStart + 10);
  const saveForm = html.slice(saveFormStart, saveFormEnd < 0 ? undefined : saveFormEnd);
  const guard = saveForm.indexOf("multiStoreFinancialMode&&(currentForm==='purchase'||currentForm==='expense')");
  const localPurchaseWrite = saveForm.indexOf("db.purchases.push(purchaseRecord)");
  const localExpenseWrite = saveForm.indexOf("db.expenses.push(");
  assert.notEqual(guard, -1, "purchase/expense guard must exist");
  assert.notEqual(localPurchaseWrite, -1, "purchase write anchor must exist");
  assert.notEqual(localExpenseWrite, -1, "expense write anchor must exist");
  assert.ok(guard < localPurchaseWrite, "guard must run before purchase mutation");
  assert.ok(guard < localExpenseWrite, "guard must run before expense mutation");
});

test("multi-store unpaid-credit cancellation is blocked before touching the ledger", () => {
  const start = html.indexOf("function cancelUnpaidCreditSale(saleId)");
  assert.notEqual(start, -1, "cancellation handler must exist");
  const handler = html.slice(start, html.indexOf("\n}", start) < 0 ? undefined : html.indexOf("\n}", start));
  const guard = handler.indexOf("window.comptivaSellerStoreMode||window.comptivaOwnerStoreMode");
  const ledgerLookup = handler.indexOf("const sale=");
  const mutation = handler.indexOf("comptivaCancelUnpaidCreditSale(db,saleId");
  assert.notEqual(guard, -1, "multi-store cancellation guard must exist");
  assert.ok(guard < ledgerLookup, "guard must run before looking up and changing a sale");
  assert.ok(guard < mutation, "guard must run before cancellation mutation");
});
