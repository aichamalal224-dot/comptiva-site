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
