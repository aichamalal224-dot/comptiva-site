import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaFinancialOperations } from "../cloudflare-financial-operations.mjs";

function encode(value) {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return { integerValue: String(value) };
  if (typeof value === "boolean") return { booleanValue: value };
  if (value && typeof value === "object") return { mapValue: { fields: Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, encode(v)])) } };
  return { nullValue: null };
}
function doc(value) { return { fields: Object.fromEntries(Object.entries(value).map(([k,v])=>[k,encode(v)])) }; }
function fixture(currencyMode = "GNF_ONLY") {
  const documents = new Map([
    ["organizations/org1/stores/store1", doc({ status: "active", currencyMode })]
  ]);
  let commits = 0, rollbacks = 0;
  const ops = createComptivaFinancialOperations({
    isTestEnvironment: () => true,
    clock: () => new Date("2026-12-19T12:00:00.000Z"),
    begin: async () => "tx",
    getInTransaction: async (_env, path) => documents.get(path) || null,
    commit: async (_env, _tx, writes) => {
      commits++;
      for (const w of writes) documents.set(w.path, { fields: w.fields });
    },
    rollback: async () => { rollbacks++; }
  });
  const access = { role: "owner", uid: "owner1", orgId: "org1", storeId: "store1" };
  const body = { expenseId: "expense1", idempotencyKey: "idem1", category: "Transport",
    description: "Livraison", amount: 12000, currency: "GNF", date: "2026-12-18",
    method: "Espèces", note: "Course fournisseur" };
  const request = () => new Request("https://test.invalid", { method: "POST",
    body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  return { ops, access, body, request, get commits() { return commits; }, get rollbacks() { return rollbacks; } };
}

test("expense Worker operation atomically creates expense, ledger and idempotency records", async () => {
  const f = fixture();
  const result = await f.ops["expense-record"].execute({ request: f.request(), env: {}, orgId: "org1", storeId: "store1", access: f.access });
  assert.deepEqual(result, { ok: true, expenseId: "expense1", alreadyApplied: false });
  assert.equal(f.commits, 1);
});

test("expense Worker operation accepts exact retry without creating duplicate records", async () => {
  const f = fixture();
  await f.ops["expense-record"].execute({ request: f.request(), env: {}, orgId: "org1", storeId: "store1", access: f.access });
  const retry = await f.ops["expense-record"].execute({ request: f.request(), env: {}, orgId: "org1", storeId: "store1", access: f.access });
  assert.equal(retry.alreadyApplied, true);
  assert.equal(f.commits, 1);
});

test("expense Worker operation rejects sellers and currencies not enabled by the store", async () => {
  const f = fixture();
  await assert.rejects(f.ops["expense-record"].execute({
    request: f.request(), env: {}, orgId: "org1", storeId: "store1",
    access: { ...f.access, role: "seller" }
  }), /patron/i);
  const xof = fixture("GNF_ONLY");
  xof.body.currency = "XOF";
  const request = () => new Request("https://test.invalid", { method: "POST", body: JSON.stringify(xof.body) });
  await assert.rejects(xof.ops["expense-record"].execute({
    request: request(), env: {}, orgId: "org1", storeId: "store1", access: xof.access
  }), /devise/i);
  assert.equal(xof.commits, 0);
});
