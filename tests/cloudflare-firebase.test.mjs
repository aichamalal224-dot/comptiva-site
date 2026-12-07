import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyFirebaseIdToken, authenticateFirebaseRequest, firestoreDocumentRequest } from "../cloudflare-firebase.mjs";

const projectId = "comptiva-test";
const now = Math.floor(Date.now() / 1000);
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "test-kid";
jwk.use = "sig";
jwk.alg = "RS256";
function b64(value) { return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url"); }
function token(overrides = {}) {
  const head = b64({ alg: "RS256", typ: "JWT", kid: "test-kid" });
  const body = b64({ aud: projectId, iss: "https://securetoken.google.com/" + projectId,
    sub: "merchant-test-uid", iat: now, auth_time: now, exp: now + 3600, ...overrides });
  const input = head + "." + body;
  return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
}

test("Firebase ID token: vérifie signature et identité", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  try {
    const result = await verifyFirebaseIdToken(token(), projectId);
    assert.equal(result.uid, "merchant-test-uid");
    await assert.rejects(() => verifyFirebaseIdToken(token({ aud: "another-project" }), projectId));
    await assert.rejects(() => verifyFirebaseIdToken(token({ exp: now - 1 }), projectId));
    await assert.rejects(() => verifyFirebaseIdToken(token({ sub: "" }), projectId));
  } finally { globalThis.fetch = originalFetch; }
});

test("Authentification HTTP: refuse les requêtes sans bearer", async () => {
  const request = new Request("https://worker.test/api", { headers: { "X-Test": "1" } });
  await assert.rejects(() => authenticateFirebaseRequest(request, projectId), /Authentification requise/);
});

test("Firestore REST: refuse les chemins non document et les méthodes non autorisées avant tout accès réseau", async () => {
  await assert.rejects(() => firestoreDocumentRequest({}, "users/merchant/notes", { method: "GET" }), /Chemin de document/);
  await assert.rejects(() => firestoreDocumentRequest({}, "users/merchant/doc/item", { method: "POST" }), /Méthode Firestore/);
  await assert.rejects(() => firestoreDocumentRequest({}, "users/../private/doc", { method: "GET" }), /Chemin de document/);
  await assert.rejects(() => firestoreDocumentRequest({}, "users/merchant/doc/item", {
    method: "PATCH", body: { status: "active" }
  }), /Masque de mise à jour Firestore/);
  await assert.rejects(() => firestoreDocumentRequest({}, "users/merchant/doc/item", {
    method: "PATCH", body: { status: "active" }, updateMask: ["status;deleteAll"]
  }), /Masque de mise à jour Firestore/);
  await assert.rejects(() => firestoreDocumentRequest({}, "users/merchant/doc/item", {
    method: "PATCH", body: { fields: { settings: { mapValue: { fields: { name: { stringValue: "Boutique" } } } } }, updateMask: ["settings.name"] }
  }), /Secret Firestore/);
});

test("Firestore REST PATCH: signe le compte de service et transmet un masque ciblé", async () => {
  const originalFetch = globalThis.fetch;
  const serviceKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = serviceKeys.privateKey.export({ type: "pkcs8", format: "pem" });
  const env = {
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: "comptiva-test-worker@comptiva-test.iam.gserviceaccount.com",
      private_key: privatePem
    })
  };
  let firestoreRequest;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === "https://oauth2.googleapis.com/token") {
      assert.equal(options.method, "POST");
      assert.ok(options.body instanceof URLSearchParams);
      assert.match(options.body.toString(), /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/);
      assert.ok(options.body.get("assertion"));
      return new Response(JSON.stringify({ access_token: "test-access-token", expires_in: 3600 }), { status: 200 });
    }
    firestoreRequest = { url: String(url), options };
    return new Response(JSON.stringify({ name: "projects/comptiva-test/databases/(default)/documents/organizations/org-1" }), { status: 200 });
  };
  try {
    const result = await firestoreDocumentRequest(env, "organizations/org-1", {
      method: "PATCH",
      body: { fields: { settings: { mapValue: { fields: { name: { stringValue: "Boutique test" } } } } } },
      updateMask: ["settings.name"]
    });
    assert.match(firestoreRequest.url, /updateMask\.fieldPaths=settings\.name/);
    assert.equal(firestoreRequest.options.method, "PATCH");
    assert.equal(firestoreRequest.options.headers.Authorization, "Bearer test-access-token");
    assert.deepEqual(JSON.parse(firestoreRequest.options.body), { fields: { settings: { mapValue: { fields: { name: { stringValue: "Boutique test" } } } } } });
    assert.match(result.name, /organizations\/org-1$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Firestore REST transactions: begin, read in transaction and atomic commit", async () => {
  const originalFetch = globalThis.fetch;
  const serviceKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = serviceKeys.privateKey.export({ type: "pkcs8", format: "pem" });
  const env = {
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: "transaction-test-worker@comptiva-test.iam.gserviceaccount.com",
      private_key: privatePem
    })
  };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ target, options });
    if (target === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "transaction-access-token", expires_in: 3600 }), { status: 200 });
    }
    if (target.endsWith(":beginTransaction")) {
      return new Response(JSON.stringify({ transaction: "opaque-transaction-token" }), { status: 200 });
    }
    if (target.includes("/organizations/org-1?transaction=")) {
      return new Response(JSON.stringify({ name: "projects/comptiva-test/databases/(default)/documents/organizations/org-1", fields: { status: { stringValue: "active" } } }), { status: 200 });
    }
    if (target.endsWith(":commit")) {
      return new Response(JSON.stringify({ commitTime: "2026-12-06T12:00:00Z" }), { status: 200 });
    }
    throw new Error("Unexpected test URL: " + target);
  };
  try {
    const { beginFirestoreTransaction, getFirestoreDocumentInTransaction, commitFirestoreTransaction } =
      await import("../cloudflare-firebase.mjs");
    const transaction = await beginFirestoreTransaction(env);
    assert.equal(transaction, "opaque-transaction-token");
    const document = await getFirestoreDocumentInTransaction(env, "organizations/org-1", transaction);
    assert.equal(document.fields.status.stringValue, "active");
    const result = await commitFirestoreTransaction(env, transaction, [
      { type: "create", path: "organizations/org-1/transfers/transfer-1", fields: { status: { stringValue: "pending" } }, transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
      { type: "update", path: "organizations/org-1/stores/store-a", fields: { status: { stringValue: "active" } }, updateMask: ["status"], deleteFields: ["trialStart", "trialEnd"], transforms: [{ fieldPath: "stockVersion", increment: { integerValue: "1" } }] },
      { type: "delete", path: "organizations/org-1/idempotency/old-key" }
    ]);
    assert.equal(result.commitTime, "2026-12-06T12:00:00Z");
    const readCall = calls.find(call => call.target.includes("/organizations/org-1?transaction="));
    assert.equal(new URL(readCall.target).searchParams.get("transaction"), transaction);
    const commitCall = calls.find(call => call.target.endsWith(":commit"));
    const body = JSON.parse(commitCall.options.body);
    assert.equal(body.transaction, transaction);
    assert.equal(body.writes.length, 3);
    assert.deepEqual(body.writes[0].currentDocument, { exists: false });
    assert.deepEqual(body.writes[0].updateTransforms, [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]);
    assert.deepEqual(body.writes[1].updateMask.fieldPaths, ["status", "trialStart", "trialEnd"]);
    assert.deepEqual(body.writes[1].updateTransforms, [{ fieldPath: "stockVersion", increment: { integerValue: "1" } }]);
    assert.equal(body.writes[2].delete.endsWith("/idempotency/old-key"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Firestore REST transaction: rejects invalid writes before network calls", async () => {
  const { commitFirestoreTransaction } = await import("../cloudflare-firebase.mjs");
  await assert.rejects(() => commitFirestoreTransaction({ FIREBASE_PROJECT_ID: projectId }, "tx", [
    { type: "create", path: "organizations/org-1/doc/one", fields: {} }
  ]), /Secret Firestore/);
  await assert.rejects(() => commitFirestoreTransaction({ FIREBASE_PROJECT_ID: projectId }, "tx", [
    { type: "update", path: "organizations/org-1/doc/one", fields: { status: { stringValue: "ok" } }, updateMask: ["status;drop"] }
  ]), /Masque de mise à jour/);
  await assert.rejects(() => commitFirestoreTransaction({ FIREBASE_PROJECT_ID: projectId }, "tx", [
    { type: "overwrite", path: "organizations/org-1/doc/one", fields: {} }
  ]), /Type d'écriture/);
});


test("Firestore collection query: filtre, tri, limite et parent de sous-collection", async () => {
  const originalFetch = globalThis.fetch;
  const serviceKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = serviceKeys.privateKey.export({ type: "pkcs8", format: "pem" });
  const env = {
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: "collection-query-test@comptiva-test.iam.gserviceaccount.com",
      private_key: privatePem
    })
  };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ target, options });
    if (target === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "collection-query-token", expires_in: 3600 }), { status: 200 });
    }
    return new Response(JSON.stringify([
      { document: { name: "projects/comptiva-test/databases/(default)/documents/organizations/org-1/stores/store-1", fields: { status: { stringValue: "active" } } } },
      { readTime: "2026-12-06T12:00:00Z" }
    ]), { status: 200 });
  };
  try {
    const { firestoreCollectionQuery } = await import("../cloudflare-firebase.mjs");
    const docs = await firestoreCollectionQuery(env, "organizations/org-1/stores", {
      where: { fieldPath: "settings.status", op: "EQUAL", value: { stringValue: "active" } },
      orderBy: [{ fieldPath: "metadata.createdAt", direction: "DESCENDING" }],
      limit: 25
    });
    assert.equal(docs.length, 1);
    assert.match(calls[1].target, /documents\/organizations\/org-1:runQuery$/);
    assert.equal(calls[1].options.method, "POST");
    assert.equal(calls[1].options.headers.Authorization, "Bearer collection-query-token");
    const body = JSON.parse(calls[1].options.body);
    assert.deepEqual(body.structuredQuery.from, [{ collectionId: "stores" }]);
    assert.deepEqual(body.structuredQuery.where.fieldFilter, {
      field: { fieldPath: "settings.status" }, op: "EQUAL", value: { stringValue: "active" }
    });
    assert.deepEqual(body.structuredQuery.orderBy, [
      { field: { fieldPath: "metadata.createdAt" }, direction: "DESCENDING" }
    ]);
    assert.equal(body.structuredQuery.limit, 25);
    await assert.doesNotReject(() => firestoreCollectionQuery(env, "organizations/org-1/stores", {
      where: { fieldPath: "metrics.salesCount", op: "GREATER_THAN", value: { integerValue: "123" } }
    }));
    await assert.doesNotReject(() => firestoreCollectionQuery(env, "organizations/org-1/transfers", {
      where: [
        { fieldPath: "toStoreId", op: "EQUAL", value: { stringValue: "store-2" } },
        { fieldPath: "status", op: "IN", value: { arrayValue: { values: [
          { stringValue: "in_transit" }, { stringValue: "partially_received" }
        ] } } }
      ],
      limit: 100
    }));
    const compositeBody = JSON.parse(calls[3].options.body);
    assert.deepEqual(compositeBody.structuredQuery.where, {
      compositeFilter: { op: "AND", filters: [
        { fieldFilter: { field: { fieldPath: "toStoreId" }, op: "EQUAL", value: { stringValue: "store-2" } } },
        { fieldFilter: { field: { fieldPath: "status" }, op: "IN", value: { arrayValue: { values: [
          { stringValue: "in_transit" }, { stringValue: "partially_received" }
        ] } } } }
      ] }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Firestore collection query: refuse chemins et paramètres dangereux avant accès réseau", async () => {
  const { firestoreCollectionQuery } = await import("../cloudflare-firebase.mjs");
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("Unexpected network access"); };
  try {
  await assert.rejects(() => firestoreCollectionQuery({}, "organizations/org-1/stores/store-1"), /Chemin de collection/);
  await assert.rejects(() => firestoreCollectionQuery({}, "organizations/../stores"), /Chemin de collection/);
  await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
    where: { fieldPath: "status", op: "DELETE", value: { stringValue: "active" } }
  }), /Filtre de requête/);
  await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
    where: { fieldPath: "status", op: "EQUAL", value: { arbitraryPayload: "bad" } }
  }), /Filtre de requête/);
  await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", { limit: 101 }), /Limite de requête/);
  await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
    pagination: true, pageToken: "untrusted-cursor"
  }), /Curseur Firestore invalide/);
  await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
    orderBy: [{ fieldPath: "status", direction: "SIDEWAYS" }]
  }), /Tri de requête/);
  assert.equal(networkCalls, 0, "Invalid Firestore query options must be rejected before any network request");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Firestore collection query: applique les plafonds des filtres IN et NOT_IN avant le réseau", async () => {
  const { firestoreCollectionQuery } = await import("../cloudflare-firebase.mjs");
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("Unexpected network access"); };
  const values = count => ({ arrayValue: { values: Array.from({ length: count }, (_, index) => ({ stringValue: "v-" + index })) } });
  try {
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: { fieldPath: "status", op: "IN", value: values(31) }
    }), /Filtre de requête/);
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: { fieldPath: "status", op: "NOT_IN", value: values(11) }
    }), /Filtre de requête/);
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: { fieldPath: "status", op: "ARRAY_CONTAINS_ANY", value: values(31) }
    }), /Filtre de requête/);
    assert.equal(networkCalls, 0, "Invalid disjunctive filter sizes must be rejected before network access");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Firestore collection query: limite les disjonctions cumulées à 30 avant le réseau", async () => {
  const { firestoreCollectionQuery } = await import("../cloudflare-firebase.mjs");
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("Unexpected network access"); };
  const values = count => ({ arrayValue: { values: Array.from({ length: count }, (_, index) => ({ stringValue: "v-" + index })) } });
  try {
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: [
        { fieldPath: "status", op: "IN", value: values(6) },
        { fieldPath: "region", op: "IN", value: values(6) }
      ]
    }), /maximum 30 disjonctions/);
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: [
        { fieldPath: "status", op: "ARRAY_CONTAINS_ANY", value: values(6) },
        { fieldPath: "region", op: "IN", value: values(6) }
      ]
    }), /maximum 30 disjonctions/);
    assert.equal(networkCalls, 0, "Over-complex disjunctive queries must be rejected before network access");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Firestore collection query: refuse les GeoPoints hors des limites géographiques", async () => {
  const { firestoreCollectionQuery } = await import("../cloudflare-firebase.mjs");
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("Unexpected network access"); };
  try {
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: { fieldPath: "location", op: "EQUAL", value: { geoPointValue: { latitude: 91, longitude: 0 } } }
    }), /Filtre de requête/);
    await assert.rejects(() => firestoreCollectionQuery({ FIREBASE_PROJECT_ID: projectId }, "stores", {
      where: { fieldPath: "location", op: "EQUAL", value: { geoPointValue: { latitude: 0, longitude: -181 } } }
    }), /Filtre de requête/);
    assert.equal(networkCalls, 0, "Out-of-range GeoPoints must be rejected before network access");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Firestore collection pagination: curseur HMAC lié à la collection et sans doublon", async () => {
  const originalFetch = globalThis.fetch;
  const serviceKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = serviceKeys.privateKey.export({ type: "pkcs8", format: "pem" });
  const env = {
    FIREBASE_PROJECT_ID: projectId,
    FIRESTORE_CURSOR_SECRET: "test-only-cursor-secret-with-at-least-32-characters",
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: "pagination-test@comptiva-test.iam.gserviceaccount.com",
      private_key: privatePem
    })
  };
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "pagination-access-token", expires_in: 3600 }), { status: 200 });
    }
    const body = JSON.parse(options.body);
    requests.push(body.structuredQuery);
    if (body.structuredQuery.startAt) {
      return new Response(JSON.stringify([
        { document: { name: "projects/comptiva-test/databases/(default)/documents/organizations/org-1/stores/store-1/products/product-101" } }
      ]), { status: 200 });
    }
    return new Response(JSON.stringify(Array.from({ length: 101 }, (_, index) => ({
      document: {
        name: "projects/comptiva-test/databases/(default)/documents/organizations/org-1/stores/store-1/products/product-" + String(index + 1).padStart(3, "0")
      }
    }))), { status: 200 });
  };
  try {
    const { firestoreCollectionQuery } = await import("../cloudflare-firebase.mjs");
    const first = await firestoreCollectionQuery(env,
      "organizations/org-1/stores/store-1/products", { limit: 100, pagination: true });
    assert.equal(first.length, 100);
    assert.equal(typeof first.nextPageToken, "string");
    assert.equal(requests[0].limit, 101);
    assert.deepEqual(requests[0].orderBy, [
      { field: { fieldPath: "__name__" }, direction: "ASCENDING" }
    ]);

    const second = await firestoreCollectionQuery(env,
      "organizations/org-1/stores/store-1/products",
      { limit: 100, pagination: true, pageToken: first.nextPageToken });
    assert.equal(second.length, 1);
    assert.equal(second[0].name.endsWith("/product-101"), true);
    assert.equal(requests[1].startAt.before, false);
    assert.equal(requests[1].startAt.values[0].referenceValue.endsWith("/product-100"), true);
    await assert.rejects(() => firestoreCollectionQuery(env,
      "organizations/org-1/stores/store-1/products",
      { limit: 50, pagination: true, pageToken: first.nextPageToken }), /incompatible/);

    await assert.rejects(() => firestoreCollectionQuery(env,
      "organizations/org-1/stores/store-1/debts",
      { limit: 100, pagination: true, pageToken: first.nextPageToken }), /incompatible|invalide/);
    await assert.rejects(() => firestoreCollectionQuery({ ...env, FIRESTORE_CURSOR_SECRET: "different-secret-with-at-least-32-characters" },
      "organizations/org-1/stores/store-1/products",
      { limit: 100, pagination: true, pageToken: first.nextPageToken }), /Signature/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
