import test from "node:test";
import assert from "node:assert/strict";
import { dispatchComptivaStoreRequest } from "../cloudflare-store-api.mjs";
import { createComptivaReadOnlyStoreOperations } from "../cloudflare-store-read.mjs";

const env = { FIREBASE_PROJECT_ID: "comptiva-6c3cb" };
const url = "https://worker.example.test/api/stores/org-1/store-1/create-sale";

function verifiedPrincipal(uid = "seller-1") {
  return { uid, claims: { sub: uid, email: uid + "@example.test", email_verified: true } };
}

function readDocs() {
  const values = {
    "organizations/org-1": { status: "active", ownerUid: "owner-1" },
    "merchantSubscriptions/owner-1": { status: "paid", paidUntil: Date.now() + 86400000 },
    "organizations/org-1/stores/store-1": { status: "active" },
    "organizations/org-1/members/seller-1": {
      uid: "seller-1", role: "seller", status: "active",
      storeIds: ["store-1"], permissions: ["sales:create"]
    }
  };
  return async path => values[path] || null;
}

test("store dispatcher refuses an unknown operation without authenticating or reading Firestore", async () => {
  let authenticated = false;
  let reads = 0;
  const response = await dispatchComptivaStoreRequest(new Request(url, { method: "POST" }), env, {
    operations: {},
    authenticate: async () => { authenticated = true; return verifiedPrincipal(); },
    readDocument: async () => { reads++; return null; }
  });
  assert.equal(response.status, 404);
  assert.equal(authenticated, false);
  assert.equal(reads, 0);
});

test("store dispatcher authorizes before executing a registered business operation", async () => {
  let executed = false;
  const response = await dispatchComptivaStoreRequest(new Request(url, { method: "POST" }), env, {
    operations: {
      "create-sale": {
        action: "sales:create",
        execute: async ({ access, orgId, storeId }) => {
          executed = true;
          assert.equal(access.role, "seller");
          return { orgId, storeId, accepted: true };
        }
      }
    },
    authenticate: async () => verifiedPrincipal(),
    readDocument: readDocs()
  });
  assert.equal(response.status, 200);
  assert.equal(executed, true);
  assert.deepEqual(await response.json(), {
    ok: true,
    data: { orgId: "org-1", storeId: "store-1", accepted: true }
  });
});

test("store dispatcher never executes a business operation when authentication fails", async () => {
  let executed = false;
  const response = await dispatchComptivaStoreRequest(new Request(url, { method: "POST" }), env, {
    operations: {
      "create-sale": {
        action: "sales:create",
        execute: async () => { executed = true; }
      }
    },
    authenticate: async () => { throw new Error("invalid token"); },
    readDocument: readDocs()
  });
  assert.equal(response.status, 403);
  assert.equal(executed, false);
  assert.deepEqual(await response.json(), { error: "Accès refusé." });
});

test("store dispatcher enforces seller permissions before business execution", async () => {
  let executed = false;
  const response = await dispatchComptivaStoreRequest(new Request(url, { method: "POST" }), env, {
    operations: {
      "create-sale": {
        action: "stock:adjust",
        execute: async () => { executed = true; }
      }
    },
    authenticate: async () => verifiedPrincipal(),
    readDocument: readDocs()
  });
  assert.equal(response.status, 403);
  assert.equal(executed, false);
});

test("store dispatcher rejects non-POST methods", async () => {
  const response = await dispatchComptivaStoreRequest(new Request(url, { method: "GET" }), env, {
    operations: { "create-sale": { action: "sales:create", execute: async () => ({}) } }
  });
  assert.equal(response.status, 405);
});


test("transfer product route passes authorized owner context to the owner-only operation", async () => {
  const ownerPrincipal = verifiedPrincipal("owner-1");
  const ownerRead = async path => {
    const values = {
      "organizations/org-1": { status: "active", ownerUid: "owner-1" },
      "merchantSubscriptions/owner-1": { status: "paid", paidUntil: Date.now() + 86400000 },
      "organizations/org-1/stores/store-1": { status: "active" }
    };
    return values[path] || null;
  };
  let queried = false;
  const operations = createComptivaReadOnlyStoreOperations(async () => {
    queried = true;
    return [];
  });
  const ownerResponse = await dispatchComptivaStoreRequest(
    new Request("https://worker.example.test/api/stores/org-1/store-1/transfer-products", { method: "POST" }),
    env,
    { operations, authenticate: async () => ownerPrincipal, readDocument: ownerRead }
  );
  assert.equal(ownerResponse.status, 200);
  assert.equal(queried, true);
});

test("transfer product route blocks a seller even when seller has transfer-create permission", async () => {
  const sellerRead = async path => {
    const values = {
      "organizations/org-1": { status: "active", ownerUid: "owner-1" },
      "merchantSubscriptions/owner-1": { status: "paid", paidUntil: Date.now() + 86400000 },
      "organizations/org-1/stores/store-1": { status: "active" },
      "organizations/org-1/members/seller-1": {
        uid: "seller-1", role: "seller", status: "active",
        storeIds: ["store-1"], permissions: ["transfers:create"]
      }
    };
    return values[path] || null;
  };
  let queried = false;
  const operations = createComptivaReadOnlyStoreOperations(async () => {
    queried = true;
    return [];
  });
  const response = await dispatchComptivaStoreRequest(
    new Request("https://worker.example.test/api/stores/org-1/store-1/transfer-products", { method: "POST" }),
    env,
    { operations, authenticate: async () => verifiedPrincipal(), readDocument: sellerRead }
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Accès refusé." });
  assert.equal(queried, false);
});


test("store dispatcher preserves the truncated signal and disables response caching", async () => {
  const ownerRead = async path => {
    const values = {
      "organizations/org-1": { status: "active", ownerUid: "owner-1" },
      "merchantSubscriptions/owner-1": { status: "paid", paidUntil: Date.now() + 86400000 },
      "organizations/org-1/stores/store-1": { status: "active" }
    };
    return values[path] || null;
  };
  const operations = createComptivaReadOnlyStoreOperations(async () =>
    Array.from({ length: 100 }, (_, index) => ({
      name: "projects/comptiva-6c3cb/databases/(default)/documents/organizations/org-1/stores/store-1/product-" + index,
      fields: {
        organizationId: { stringValue: "org-1" },
        storeId: { stringValue: "store-1" },
        name: { stringValue: "Product " + index },
        quantity: { integerValue: "1" },
        salePrice: { integerValue: "100" }
      }
    }))
  );
  const response = await dispatchComptivaStoreRequest(
    new Request("https://worker.example.test/api/stores/org-1/store-1/sale-catalog", { method: "POST" }),
    env,
    { operations, authenticate: async () => verifiedPrincipal("owner-1"), readDocument: ownerRead }
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.data.products.length, 100);
  assert.equal(body.data.truncated, true);
});
