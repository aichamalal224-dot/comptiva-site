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
    method: "PATCH", body: { settings: { name: "Boutique" } }, updateMask: ["settings.name"]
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
      body: { settings: { name: "Boutique test" } },
      updateMask: ["settings.name"]
    });
    assert.match(firestoreRequest.url, /updateMask\.fieldPaths=settings\.name/);
    assert.equal(firestoreRequest.options.method, "PATCH");
    assert.equal(firestoreRequest.options.headers.Authorization, "Bearer test-access-token");
    assert.deepEqual(JSON.parse(firestoreRequest.options.body), { settings: { name: "Boutique test" } });
    assert.match(result.name, /organizations\/org-1$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
