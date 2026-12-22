import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSubscriptionHandlers } from "../cloudflare-subscriptions.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const merchant = { uid: "merchant-1", claims: { sub: "merchant-1", email: "merchant@example.com", email_verified: true } };
const creator = { uid: "creator-1", claims: {
  sub: "creator-1", email: "mamadoumalald214@gmail.com", email_verified: true
} };
function req(body = {}) {
  return new Request("https://worker.test", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
}

test("merchant trial is created atomically for 14 days", async () => {
  let committed;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    beginTransaction: async () => "tx",
    getDocument: async () => null,
    commitTransaction: async (_env, tx, writes) => { committed = { tx, writes }; },
    now: () => Date.parse("2026-12-07T10:00:00.000Z")
  });
  const response = await handlers.startTrial(req({ displayName: "Boutique Test" }), env);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true, created: true, uid: "merchant-1", status: "trial", trialStart: "2026-12-07T10:00:00.000Z", trialEnd: "2026-12-21T10:00:00.000Z" });
  assert.equal(committed.writes.length, 3);
  const directory = committed.writes.find(write => write.path === "merchantDirectory/merchant-1");
  assert.equal(directory.fields.email.stringValue, "merchant@example.com");
  assert.equal(directory.fields.displayName.stringValue, "Boutique Test");
  const write = committed.writes.find(write => write.path === "merchantSubscriptions/merchant-1");
  assert.equal(write.fields.status.stringValue, "trial");
  assert.equal(write.fields.trialStart.timestampValue, "2026-12-07T10:00:00.000Z");
  assert.equal(write.fields.trialEnd.timestampValue, "2026-12-21T10:00:00.000Z");
  const welcome = committed.writes.find(write => write.path === "userNotifications/merchant-1/items/trial_started_1796637600000");
  assert.ok(welcome);
  assert.equal(welcome.fields.type.stringValue, "subscription");
  assert.equal(welcome.fields.event.stringValue, "trial_started");
  assert.equal(welcome.fields.status.stringValue, "unread");
  assert.equal(welcome.fields.title.stringValue, "Bienvenue dans COMPTIVA !");
  assert.equal(welcome.fields.subscriptionExpiry.timestampValue, "2026-12-21T10:00:00.000Z");
});

test("authenticated account creation starts the trial before email verification", async () => {
  let committed;
  const unverifiedMerchant = {
    uid: "merchant-unverified",
    claims: { sub: "merchant-unverified", email: "pending@example.com", email_verified: false }
  };
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => unverifiedMerchant,
    beginTransaction: async () => "tx",
    getDocument: async () => null,
    commitTransaction: async (_env, tx, writes) => { committed = { tx, writes }; },
    now: () => Date.parse("2026-12-07T10:00:00.000Z")
  });
  const response = await handlers.startTrial(req({ displayName: "Boutique Test" }), env);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {
    ok: true, created: true, uid: "merchant-unverified", status: "trial",
    trialStart: "2026-12-07T10:00:00.000Z",
    trialEnd: "2026-12-21T10:00:00.000Z"
  });
  assert.equal(committed.writes.length, 3);
  assert.ok(committed.writes.some(write => write.path === "merchantDirectory/merchant-unverified"));
  assert.ok(committed.writes.some(write => write.path === "merchantSubscriptions/merchant-unverified"));
  assert.ok(committed.writes.some(write => write.path === "userNotifications/merchant-unverified/items/trial_started_1796637600000"));
});

test("existing subscription prevents a second trial", async () => {
  let commits = 0, rollbacks = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path.endsWith("merchantDirectory/merchant-1")
      ? { fields: { uid: { stringValue: "merchant-1" } } } : { fields: { status: { stringValue: "expired" } } },
    commitTransaction: async () => { commits++; },
    rollbackTransaction: async () => { rollbacks++; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, created: false, uid: "merchant-1", status: "expired" });
  assert.equal(commits, 0);
  assert.equal(rollbacks, 1);
});


test("an existing merchant directory without a subscription cannot claim a first trial", async () => {
  let commits = 0, rollbacks = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => merchant,
    beginTransaction: async () => "tx",
    getDocument: async (_env, path) => path === "merchantDirectory/merchant-1"
      ? { fields: { uid: { stringValue: "merchant-1" } } } : null,
    commitTransaction: async () => { commits++; },
    rollbackTransaction: async () => { rollbacks++; }
  });
  const response = await handlers.startTrial(req(), env);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /compte commerçant est déjà initialisé/);
  assert.equal(commits, 0);
  assert.equal(rollbacks, 1);
});

test("trial registration rejects extra client-controlled fields before authentication", async () => {
  let authCalls = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => { authCalls++; return merchant; }
  });
  const response = await handlers.startTrial(req({ displayName: "Boutique", uid: "spoofed" }), env);
  assert.equal(response.status, 400);
  assert.equal(authCalls, 0);
});

test("Creator identity is rejected before any trial transaction", async () => {
  let transactions = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => creator,
    beginTransaction: async () => { transactions++; return "tx"; }
  });
  const response = await handlers.startTrial(req({ displayName: "Creator" }), env);
  assert.equal(response.status, 403);
  assert.equal(transactions, 0);
});

test("trial endpoint refuses production and cross-project environment pairings", async () => {
  let authCalls = 0;
  const handlers = createComptivaSubscriptionHandlers({
    authenticate: async () => { authCalls++; return merchant; }
  });
  for (const invalidEnv of [
    { COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-test" },
    { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-6c3cb" }
  ]) {
    const response = await handlers.startTrial(req({ displayName: "Boutique" }), invalidEnv);
    assert.equal(response.status, 503);
  }
  assert.equal(authCalls, 0);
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
