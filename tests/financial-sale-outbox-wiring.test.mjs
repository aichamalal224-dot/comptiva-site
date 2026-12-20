import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const ledger = readFileSync(new URL("../cloudflare-financial-ledger.mjs", import.meta.url), "utf8");
const outbox = readFileSync(new URL("../comptiva-financial-outbox.mjs", import.meta.url), "utf8");

test("les ventes payées et à crédit entrent dans la file financière TEST", () => {
  assert.match(html, /financialOperationForOutbox=\{operationId:sale\.id,type:'sale',record:sale\}/);
  assert.match(outbox, /new Set\(\["purchase", "expense", "sale", "saleReturn", "supplierReturn"\]\)/);
  assert.match(ledger, /function validateSale\(/);
  assert.match(ledger, /body\.type === "sale" \? !validateSale\(/);
});

test("une vente à crédit conserve le même identifiant de dette local et serveur", () => {
  assert.match(html, /sale\.debtId=id\('D'\)/);
  assert.match(html, /id:sale\.debtId,[^}]*saleId:sale\.id/);
  assert.match(ledger, /safeId\(record\.debtId\)/);
});

test("la vente est ajoutée au snapshot local avant son envoi dans la file", () => {
  const localIndex = html.indexOf("db.sales.push(sale);");
  const queueIndex = html.indexOf("financialOperationForOutbox={operationId:sale.id,type:'sale',record:sale}");
  assert.notEqual(localIndex, -1);
  assert.notEqual(queueIndex, -1);
  assert.ok(localIndex < queueIndex, "la vente doit être persistée localement avant la mise en file");
});
