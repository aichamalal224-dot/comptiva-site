import test from "node:test";
import assert from "node:assert/strict";
import { authorizeComptivaStoreRequest } from "../cloudflare-request-auth.mjs";

const env = { FIREBASE_PROJECT_ID: "comptiva-6c3cb" };
const request = new Request("https://worker.example.test/api/store/sales");

function principal(uid = "seller-1") {
  return { uid, claims: { sub: uid, email: uid + "@example.test", email_verified: true } };
}

function documents(overrides = {}) {
  const values = {
    "organizations/org-1": { status: "active", ownerUid: "owner-1" },
    "merchantSubscriptions/owner-1": { status: "paid", paidUntil: Date.now() + 86400000 },
    "organizations/org-1/stores/store-1": { status: "active" },
    "organizations/org-1/members/seller-1": {
      uid: "seller-1", role: "seller", status: "active",
      storeIds: ["store-1"], permissions: ["sales:create"]
    },
    ...overrides
  };
  return async path => values[path] || null;
}

test("request authorization verifies Firebase identity before reading tenant data", async () => {
  let reads = 0;
  await assert.rejects(
    authorizeComptivaStoreRequest(request, env, {
      orgId: "org-1", storeId: "store-1", action: "sales:create",
      authenticate: async () => { throw new Error("Authentification requise."); },
      readDocument: async () => { reads++; return null; }
    }),
    /Authentification requise/
  );
  assert.equal(reads, 0);
});

test("request authorization composes verified identity, subscription, store and seller permission", async () => {
  const result = await authorizeComptivaStoreRequest(request, env, {
    orgId: "org-1", storeId: "store-1", action: "sales:create",
    authenticate: async () => principal(),
    readDocument: documents()
  });
  assert.equal(result.principal.uid, "seller-1");
  assert.equal(result.access.role, "seller");
  assert.equal(result.access.storeId, "store-1");
  assert.equal(Object.isFrozen(result), true);
});

test("request authorization refuses a seller without the requested permission", async () => {
  await assert.rejects(
    authorizeComptivaStoreRequest(request, env, {
      orgId: "org-1", storeId: "store-1", action: "stock:adjust",
      authenticate: async () => principal(),
      readDocument: documents()
    }),
    /Permission vendeur insuffisante/
  );
});

test("request authorization refuses missing Firebase project configuration", async () => {
  await assert.rejects(
    authorizeComptivaStoreRequest(request, {}, {
      orgId: "org-1", storeId: "store-1", action: "sales:create",
      authenticate: async () => principal(),
      readDocument: documents()
    }),
    /Configuration Firebase absente/
  );
});
