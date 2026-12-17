import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSubscriptionHandlers } from "../cloudflare-subscriptions.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const merchant = { uid: "merchant-1", claims: { sub: "merchant-1" } };
const creator = { uid: "creator-1", claims: {
  sub: "creator-1", email: "mamadoumalald214@gmail.com", email_verified: true
} };
function req(body = {}) {
  return new Request("https://worker.test", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
}

test("legacy Worker endpoint cannot start or restart a trial", async () => {
  let authCalls = 0, transactionCalls = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => { authCalls++; return merchant; },
    beginTransaction: async () => { transactionCalls++; return "tx"; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 410);
  assert.match((await response.json()).error, /automatiquement/);
  assert.equal(authCalls, 0);
  assert.equal(transactionCalls, 0);
});

test("Creator can change multi-store entitlement atomically with an audit record", async () => {
  let committed;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => creator,
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path.endsWith("merchantDirectory/merchant-1")
      ? { fields: { uid: { stringValue: "merchant-1" } } }
      : { fields: { uid: { stringValue: "merchant-1" }, multiStoreEnabled: { booleanValue: false } } },
    commitTransaction: async (_env, tx, writes) => { committed = writes; },
    uuid: () => "audit-1"
  });
  const response = await handlers.setMultiStoreEntitlement(req({
    merchantUid: "merchant-1", enabled: true
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, merchantUid: "merchant-1", multiStoreEnabled: true });
  assert.equal(committed.length, 2);
  assert.equal(committed[0].fields.multiStoreEnabled.booleanValue, true);
  assert.equal(committed[1].fields.previousValue.booleanValue, false);
  assert.equal(committed[1].fields.newValue.booleanValue, true);
});

test("merchant cannot change multi-store entitlement", async () => {
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant
  });
  const response = await handlers.setMultiStoreEntitlement(req({
    merchantUid: "merchant-1", enabled: true
  }), env);
  assert.equal(response.status, 403);
});

test("subscription endpoints reject malformed and extra client-controlled fields", async () => {
  let authCalls = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => { authCalls++; return creator; }
  });
  const response = await handlers.setMultiStoreEntitlement(req({
    merchantUid: "merchant-1", enabled: true, actorUid: "spoofed"
  }), env);
  assert.equal(response.status, 400);
  assert.equal(authCalls, 0);
});
