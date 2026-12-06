/**
 * COMPTIVA Cloudflare <-> Firebase foundation.
 *
 * This module is deliberately not wired into the production Worker yet.
 * It verifies Firebase ID tokens and provides a narrowly scoped Firestore
 * REST transport. Every business operation must still enforce its own
 * merchant / organization / store / subscription authorization before writes.
 */
const FIREBASE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FIRESTORE_SCOPE = "https://www.googleapis.com/auth/datastore";
const MAX_ID_TOKEN_LENGTH = 12000;
let jwksCache = null;
let jwksFetchedAt = 0;
const accessTokenCache = new Map();

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("JWT invalide.");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const raw = atob(base64);
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}
function decodeJsonPart(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}
function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function encodeJsonPart(value) {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}
async function loadFirebaseJwks(force = false) {
  if (!force && jwksCache && Date.now() - jwksFetchedAt < 3600000) return jwksCache;
  const response = await fetch(FIREBASE_JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!response.ok) throw new Error("Vérification Firebase indisponible.");
  const keys = await response.json();
  if (!keys || !Array.isArray(keys.keys)) throw new Error("Clés Firebase invalides.");
  jwksCache = keys;
  jwksFetchedAt = Date.now();
  return keys;
}

/** Verify signature and all mandatory Firebase Secure Token claims. */
export async function verifyFirebaseIdToken(token, projectId) {
  if (typeof token !== "string" || token.length > MAX_ID_TOKEN_LENGTH || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId || "")) {
    throw new Error("Jeton ou projet Firebase invalide.");
  }
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Jeton Firebase invalide.");
  const header = decodeJsonPart(parts[0]);
  const claims = decodeJsonPart(parts[1]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Algorithme de jeton refusé.");
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== projectId ||
      claims.iss !== "https://securetoken.google.com/" + projectId ||
      typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128 ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
      !Number.isFinite(claims.auth_time) || claims.auth_time > now + 60) {
    throw new Error("Jeton Firebase expiré ou revendications incorrectes.");
  }
  let keys = await loadFirebaseJwks();
  let jwk = keys.keys.find(key => key.kid === header.kid && key.kty === "RSA" && key.use === "sig");
  if (!jwk) {
    keys = await loadFirebaseJwks(true);
    jwk = keys.keys.find(key => key.kid === header.kid && key.kty === "RSA" && key.use === "sig");
  }
  if (!jwk) throw new Error("Clé de signature Firebase inconnue.");
  const publicKey = await crypto.subtle.importKey("jwk", jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey,
    decodeBase64Url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!valid) throw new Error("Signature Firebase invalide.");
  return Object.freeze({ uid: claims.sub, claims });
}

/** Read the bearer token from an incoming Worker request and verify it. */
export async function authenticateFirebaseRequest(request, projectId) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([^\s]+)$/);
  if (!match) throw new Error("Authentification requise.");
  return verifyFirebaseIdToken(match[1], projectId);
}

function pemToBytes(pem) {
  if (typeof pem !== "string" || !pem.includes("BEGIN PRIVATE KEY")) throw new Error("Clé de service Firebase absente ou invalide.");
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const raw = atob(base64);
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}
async function createServiceAccountAssertion(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeJsonPart({ alg: "RS256", typ: "JWT" });
  const payload = encodeJsonPart({
    iss: serviceAccount.client_email,
    scope: FIRESTORE_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600
  });
  const signingInput = header + "." + payload;
  const privateKey = await crypto.subtle.importKey("pkcs8", pemToBytes(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(signingInput));
  return signingInput + "." + encodeBase64Url(new Uint8Array(signature));
}

/**
 * Obtain a short-lived Google OAuth token from a service-account JSON stored
 * as the Worker secret FIREBASE_SERVICE_ACCOUNT_JSON. Never place that JSON
 * in source control, Wrangler vars, browser code, logs, or error messages.
 */
export async function getFirestoreAccessToken(env) {
  if (!env || typeof env.FIREBASE_SERVICE_ACCOUNT_JSON !== "string") {
    throw new Error("Secret Firestore non configuré.");
  }
  let account;
  try { account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); }
  catch (_) { throw new Error("Secret Firestore mal formé."); }
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!account || !/^[^\s@]+@[^\s@]+$/.test(account.client_email || "") ||
      typeof account.private_key !== "string" ||
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId || "") ||
      account.project_id !== projectId) {
    throw new Error("Identité du compte de service incompatible avec le projet Firebase.");
  }
  const cacheKey = account.client_email + ":" + projectId;
  const cached = accessTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached.token;
  const assertion = await createServiceAccountAssertion(account);
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.access_token !== "string" || !Number.isFinite(result.expires_in)) {
    throw new Error("Google n'a pas délivré de jeton d'accès Firestore.");
  }
  accessTokenCache.set(cacheKey, { token: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 });
  return result.access_token;
}

/**
 * Perform a document-level Firestore REST request. This transport does NOT
 * decide who may access a document. Call only after explicit server-side
 * authorization for the merchant, organization, store and subscription.
 * documentPath must be a document path (an even number of safe segments).
 */
export async function firestoreDocumentRequest(env, documentPath, options = {}) {
  const segments = typeof documentPath === "string" ? documentPath.split("/") : [];
  if (!segments.length || segments.length % 2 !== 0 ||
      segments.some(segment => !segment || segment === "." || segment === ".." || /[?#]/.test(segment))) {
    throw new Error("Chemin de document Firestore invalide.");
  }
  const method = options.method || "GET";
  if (!["GET", "PATCH", "DELETE"].includes(method)) throw new Error("Méthode Firestore non autorisée.");
  if (method === "PATCH" && (!options.body || typeof options.body !== "object" || Array.isArray(options.body))) {
    throw new Error("Corps de document Firestore invalide.");
  }
  let updateMask = [];
  if (method === "PATCH") {
    updateMask = options.updateMask;
    if (!Array.isArray(updateMask) || !updateMask.length ||
        updateMask.length > 50 ||
        updateMask.some(field => typeof field !== "string" ||
          !/^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(field) ||
          !Object.prototype.hasOwnProperty.call(options.body, field.split(".")[0])) ||
        new Set(updateMask).size !== updateMask.length) {
      throw new Error("Masque de mise à jour Firestore invalide.");
    }
  }
  const token = await getFirestoreAccessToken(env);
  const encodedPath = segments.map(encodeURIComponent).join("/");
  const url = "https://firestore.googleapis.com/v1/projects/" +
    encodeURIComponent(env.FIREBASE_PROJECT_ID) + "/databases/(default)/documents/" + encodedPath;
  if (method === "PATCH") {
    const query = new URLSearchParams();
    for (const field of updateMask) query.append("updateMask.fieldPaths", field);
    url += "?" + query.toString();
  }
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const response = await fetch(url, {
    method,
    headers,
    ...(method === "PATCH" ? { body: JSON.stringify(options.body) } : {})
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error("Opération Firestore refusée (HTTP " + response.status + ").");
    error.status = response.status;
    throw error;
  }
  return data;
}
