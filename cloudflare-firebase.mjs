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
    const fields = options.body.fields;
    updateMask = options.updateMask;
    if (!fields || typeof fields !== "object" || Array.isArray(fields) ||
        Object.keys(options.body).some(key => key !== "fields") ||
        !Array.isArray(updateMask) || !updateMask.length ||
        updateMask.length > 50 ||
        updateMask.some(field => typeof field !== "string" ||
          !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(field) ||
          !Object.prototype.hasOwnProperty.call(fields, field.split(".")[0])) ||
        new Set(updateMask).size !== updateMask.length) {
      throw new Error("Masque de mise à jour Firestore invalide.");
    }
  }
  const token = await getFirestoreAccessToken(env);
  const encodedPath = segments.map(encodeURIComponent).join("/");
  let url = "https://firestore.googleapis.com/v1/projects/" +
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
    error.code = data && data.error && typeof data.error.status === "string" ? data.error.status : "UNKNOWN";
    error.reason = data && data.error && typeof data.error.message === "string"
      ? data.error.message.slice(0, 240) : undefined;
    throw error;
  }
  return data;
}

function firestoreDocumentName(env, documentPath) {
  const segments = typeof documentPath === "string" ? documentPath.split("/") : [];
  if (!segments.length || segments.length % 2 !== 0 ||
      segments.some(segment => !segment || segment === "." || segment === ".." || /[?#]/.test(segment))) {
    throw new Error("Chemin de document Firestore invalide.");
  }
  if (!env || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(env.FIREBASE_PROJECT_ID || "")) {
    throw new Error("Projet Firebase invalide.");
  }
  return "projects/" + encodeURIComponent(env.FIREBASE_PROJECT_ID) +
    "/databases/(default)/documents/" + segments.map(encodeURIComponent).join("/");
}

async function firestoreTransactionFetch(env, endpoint, body) {
  const token = await getFirestoreAccessToken(env);
  const url = "https://firestore.googleapis.com/v1/projects/" +
    encodeURIComponent(env.FIREBASE_PROJECT_ID) + "/databases/(default)/documents:" + endpoint;
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const status = response.status;
    const code = data && data.error && data.error.status;
    const error = new Error("Transaction Firestore refusée (HTTP " + status + ").");
    error.status = status;
    error.code = typeof code === "string" ? code : "UNKNOWN";
    throw error;
  }
  return data;
}

/**
 * Begin a Firestore read-write transaction. The returned transaction token is
 * opaque and must remain server-side; never send it to the browser or logs.
 */
/** Abort an open Firestore transaction when validation exits before commit. */
export async function rollbackFirestoreTransaction(env, transaction) {
  if (typeof transaction !== "string" || !transaction || transaction.length > 4096) {
    throw new Error("Jeton de transaction Firestore invalide.");
  }
  await firestoreTransactionFetch(env, "rollback", { transaction });
}

export async function beginFirestoreTransaction(env) {
  const result = await firestoreTransactionFetch(env, "beginTransaction", { options: { readWrite: {} } });
  if (!result || typeof result.transaction !== "string" || !result.transaction) {
    throw new Error("Firestore n'a pas ouvert de transaction.");
  }
  return result.transaction;
}

/** Read a document as part of an open Firestore transaction. */
export async function getFirestoreDocumentInTransaction(env, documentPath, transaction) {
  if (typeof transaction !== "string" || !transaction || transaction.length > 4096) {
    throw new Error("Jeton de transaction Firestore invalide.");
  }
  const name = firestoreDocumentName(env, documentPath);
  const token = await getFirestoreAccessToken(env);
  const query = new URLSearchParams({ transaction });
  const response = await fetch("https://firestore.googleapis.com/v1/" + name + "?" + query.toString(), {
    method: "GET",
    headers: { Authorization: "Bearer " + token }
  });
  const data = await response.json().catch(() => null);
  if (response.status === 404) return null;
  if (!response.ok) {
    const error = new Error("Lecture transactionnelle Firestore refusée (HTTP " + response.status + ").");
    error.status = response.status;
    error.code = data && data.error && data.error.status || "UNKNOWN";
    error.details = data && data.error ? String(data.error.message || JSON.stringify(data.error)).slice(0,240) : JSON.stringify(data).slice(0,240);
    throw error;
  }
  return data;
}

/**
 * Commit a bounded atomic set of Firestore writes. Supported operations are
 * create (must not exist), update (explicit field mask), and delete.
 * A failed/ABORTED commit is surfaced to the caller; business code must rerun
 * its complete read/decision sequence before retrying, never replay stale writes.
 */
export async function commitFirestoreTransaction(env, transaction, operations) {
  if (typeof transaction !== "string" || !transaction || transaction.length > 4096 ||
      !Array.isArray(operations) || operations.length < 1 || operations.length > 500) {
    throw new Error("Transaction ou opérations Firestore invalides.");
  }
  const writes = operations.map(operation => {
    if (!operation || typeof operation !== "object") throw new Error("Écriture Firestore invalide.");
    const name = firestoreDocumentName(env, operation.path);
    const transforms = operation.transforms;
    let updateTransforms;
    if (transforms !== undefined) {
      if (!Array.isArray(transforms) || transforms.length > 20 ||
          transforms.some(transform => !transform || typeof transform !== "object" ||
            typeof transform.fieldPath !== "string" ||
            !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(transform.fieldPath))) {
        throw new Error("Transformations Firestore invalides.");
      }
      updateTransforms = transforms.map(transform => {
        if (transform.setToServerValue === "REQUEST_TIME" &&
            Object.keys(transform).every(key => ["fieldPath", "setToServerValue"].includes(key))) {
          return { fieldPath: transform.fieldPath, setToServerValue: "REQUEST_TIME" };
        }
        if (transform.increment && typeof transform.increment === "object" &&
            Object.keys(transform).every(key => ["fieldPath", "increment"].includes(key)) &&
            (typeof transform.increment.integerValue === "string" ||
             typeof transform.increment.doubleValue === "number")) {
          return { fieldPath: transform.fieldPath, increment: transform.increment };
        }
        throw new Error("Transformation Firestore non autorisée.");
      });
    }
    const withTransforms = write => updateTransforms ? { ...write, updateTransforms } : write;
    if (operation.type === "create") {
      if (!operation.fields || typeof operation.fields !== "object" || Array.isArray(operation.fields)) {
        throw new Error("Document Firestore à créer invalide.");
      }
      return withTransforms({ update: { name, fields: operation.fields }, currentDocument: { exists: false } });
    }
    if (operation.type === "update") {
      const mask = operation.updateMask;
      const deleteFields = operation.deleteFields === undefined ? [] : operation.deleteFields;
      const validPath = field => typeof field === "string" &&
        /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(field);
      if (!operation.fields || typeof operation.fields !== "object" || Array.isArray(operation.fields) ||
          !Array.isArray(mask) || !mask.length || mask.length > 50 ||
          !Array.isArray(deleteFields) || deleteFields.length > 10 ||
          mask.some(field => !validPath(field) ||
            !Object.prototype.hasOwnProperty.call(operation.fields, field.split(".")[0])) ||
          deleteFields.some(field => !validPath(field)) ||
          new Set([...mask, ...deleteFields]).size !== mask.length + deleteFields.length) {
        throw new Error("Masque de mise à jour transactionnelle invalide.");
      }
      return withTransforms({
        update: { name, fields: operation.fields },
        updateMask: { fieldPaths: [...mask, ...deleteFields] }
      });
    }
    if (operation.type === "delete") {
      if (updateTransforms) throw new Error("Une suppression Firestore ne peut pas porter de transformation.");
      return { delete: name };
    }
    throw new Error("Type d'écriture Firestore non autorisé.");
  });
  const result = await firestoreTransactionFetch(env, "commit", { transaction, writes });
  return result;
}


function validateFirestoreFieldPath(fieldPath) {
  return typeof fieldPath === "string" &&
    /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(fieldPath);
}

function validateFirestoreValue(value, depth = 0) {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 10) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const key = keys[0];
  if (["stringValue", "booleanValue", "integerValue", "doubleValue", "timestampValue", "nullValue", "referenceValue", "bytesValue", "geoPointValue"].includes(key)) {
    const item = value[key];
    return key === "nullValue" ? item === null || item === "NULL_VALUE" :
      key === "booleanValue" ? typeof item === "boolean" :
      key === "doubleValue" ? typeof item === "number" && Number.isFinite(item) :
      key === "integerValue" ? typeof item === "string" && /^-?\d+$/.test(item) :
      key === "stringValue" || key === "timestampValue" || key === "referenceValue" || key === "bytesValue" ? typeof item === "string" :
      key === "geoPointValue" && item && Number.isFinite(item.latitude) && Number.isFinite(item.longitude) &&
        item.latitude >= -90 && item.latitude <= 90 && item.longitude >= -180 && item.longitude <= 180;
  }
  if (key === "arrayValue") return value.arrayValue && Array.isArray(value.arrayValue.values) &&
    value.arrayValue.values.length <= 100 && value.arrayValue.values.every(item => validateFirestoreValue(item, depth + 1));
  if (key === "mapValue") return value.mapValue && value.mapValue.fields &&
    typeof value.mapValue.fields === "object" && !Array.isArray(value.mapValue.fields) &&
    Object.keys(value.mapValue.fields).length <= 100 &&
    Object.values(value.mapValue.fields).every(item => validateFirestoreValue(item, depth + 1));
  return false;
}

async function firestoreCursorSignature(secret, payload) {
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 512) {
    throw new Error("Secret de pagination Firestore absent ou invalide.");
  }
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const encoded = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return { encoded, signature: encodeBase64Url(new Uint8Array(signature)) };
}

async function verifyFirestoreCursor(secret, token, collectionPath, queryHash, projectId) {
  if (typeof token !== "string" || token.length > 4096) throw new Error("Curseur Firestore invalide.");
  const parts = token.split(".");
  if (parts.length !== 2) throw new Error("Curseur Firestore invalide.");
  let payload;
  try { payload = decodeJsonPart(parts[0]); } catch (_) { throw new Error("Curseur Firestore invalide."); }
  if (!payload || payload.v !== 1 || payload.collectionPath !== collectionPath ||
      payload.queryHash !== queryHash || !Number.isSafeInteger(payload.exp) ||
      payload.exp <= Math.floor(Date.now() / 1000) ||
      typeof payload.documentName !== "string") {
    throw new Error("Curseur Firestore expiré ou incompatible.");
  }
  const prefix = "projects/" + projectId + "/databases/(default)/documents/" + collectionPath + "/";
  if (!payload.documentName.startsWith(prefix) ||
      payload.documentName.slice(prefix.length).includes("/")) {
    throw new Error("Curseur Firestore hors de la collection autorisée.");
  }
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  let signature;
  try { signature = decodeBase64Url(parts[1]); } catch (_) { throw new Error("Signature de curseur invalide."); }
  const valid = await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(parts[0]));
  if (!valid) throw new Error("Signature de curseur invalide.");
  return payload.documentName;
}

/**
 * Run a bounded Firestore collection query. collectionPath names a collection
 * (odd number of path segments); for nested collections, its parent document
 * is used in the REST URL. Call only after server-side tenant/store authorization.
 */
export async function firestoreCollectionQuery(env, collectionPath, options = {}) {
  const segments = typeof collectionPath === "string" ? collectionPath.split("/") : [];
  if (!segments.length || segments.length % 2 !== 1 ||
      segments.some(segment => !segment || segment === "." || segment === ".." || /[?#]/.test(segment))) {
    throw new Error("Chemin de collection Firestore invalide.");
  }
  if (!env || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(env.FIREBASE_PROJECT_ID || "")) {
    throw new Error("Projet Firebase invalide.");
  }
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("Options de requête Firestore invalides.");
  }
  if (options.transaction !== undefined && (typeof options.transaction !== "string" || !options.transaction || options.transaction.length > 4096)) {
    throw new Error("Jeton de transaction Firestore invalide.");
  }
  if (options.allDescendants !== undefined && options.allDescendants !== true) {
    throw new Error("Option de collection group Firestore invalide.");
  }
  const supportedOptions = new Set(["where", "orderBy", "limit", "pageToken", "pagination", "transaction", "allDescendants"]);
  if (Object.keys(options).some(key => !supportedOptions.has(key))) {
    throw new Error("Option de requête Firestore non prise en charge.");
  }
  const structuredQuery = { from: [{ collectionId: segments[segments.length - 1], ...(options.allDescendants ? { allDescendants: true } : {}) }] };
  if (options.where !== undefined) {
    const operators = ["EQUAL", "LESS_THAN", "LESS_THAN_OR_EQUAL", "GREATER_THAN", "GREATER_THAN_OR_EQUAL", "ARRAY_CONTAINS", "IN", "ARRAY_CONTAINS_ANY", "NOT_EQUAL", "NOT_IN"];
    const validFilter = where => {
      if (!where || typeof where !== "object" || Array.isArray(where) ||
          !validateFirestoreFieldPath(where.fieldPath) || !operators.includes(where.op) ||
          !validateFirestoreValue(where.value)) return false;
      if (["IN", "ARRAY_CONTAINS_ANY", "NOT_IN"].includes(where.op)) {
        const values = where.value.arrayValue && where.value.arrayValue.values;
        const maxValues = where.op === "NOT_IN" ? 10 : 30;
        if (!Array.isArray(values) || values.length < 1 || values.length > maxValues) return false;
      }
      return true;
    };
    const filters = Array.isArray(options.where) ? options.where : [options.where];
    if (!filters.length || filters.length > 5 || !filters.every(validFilter)) {
      throw new Error("Filtre de requête Firestore invalide.");
    }
    const disjunctionCount = filters.reduce((count, where) => {
      if (!["IN", "ARRAY_CONTAINS_ANY"].includes(where.op)) return count;
      return count * where.value.arrayValue.values.length;
    }, 1);
    if (disjunctionCount > 30) {
      throw new Error("Requête Firestore trop complexe : maximum 30 disjonctions.");
    }
    const fieldFilters = filters.map(where => ({ fieldFilter: {
      field: { fieldPath: where.fieldPath }, op: where.op, value: where.value
    } }));
    structuredQuery.where = fieldFilters.length === 1
      ? fieldFilters[0]
      : { compositeFilter: { op: "AND", filters: fieldFilters } };
  }
  if (options.orderBy !== undefined) {
    if (!Array.isArray(options.orderBy) || options.orderBy.length > 5 ||
        options.orderBy.some(item => !item || !validateFirestoreFieldPath(item.fieldPath) ||
          !["ASCENDING", "DESCENDING"].includes(item.direction))) {
      throw new Error("Tri de requête Firestore invalide.");
    }
    structuredQuery.orderBy = options.orderBy.map(item => ({
      field: { fieldPath: item.fieldPath }, direction: item.direction
    }));
  }
  const pageSize = options.limit === undefined ? 100 : options.limit;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new Error("Limite de requête Firestore invalide.");
  }
  if (options.pagination !== undefined && options.pagination !== true) {
    throw new Error("Option de pagination Firestore invalide.");
  }
  if (options.pageToken !== undefined && options.pagination !== true) {
    throw new Error("Le curseur Firestore exige la pagination activée.");
  }
  let queryHash = null;
  if (options.pagination === true) {
    if (options.orderBy !== undefined &&
        (options.orderBy.length !== 1 || options.orderBy[0].fieldPath !== "__name__")) {
      throw new Error("La pagination Firestore exige un tri stable par identifiant.");
    }
    structuredQuery.orderBy = [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }];
    queryHash = encodeBase64Url(new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(JSON.stringify({ structuredQuery, pageSize }))
    )));
    if (options.pageToken !== undefined) {
      const lastDocumentName = await verifyFirestoreCursor(
        env.FIRESTORE_CURSOR_SECRET, options.pageToken, collectionPath, queryHash, env.FIREBASE_PROJECT_ID
      );
      structuredQuery.startAt = { values: [{ referenceValue: lastDocumentName }], before: false };
    }
    structuredQuery.limit = pageSize + 1;
  } else if (options.limit !== undefined) {
    structuredQuery.limit = pageSize;
  }
  const parentSegments = segments.slice(0, -1);
  const parent = parentSegments.length
    ? parentSegments.map(encodeURIComponent).join("/")
    : "";
  const endpoint = "https://firestore.googleapis.com/v1/projects/" +
    encodeURIComponent(env.FIREBASE_PROJECT_ID) + "/databases/(default)/documents/" +
    (parent ? parent + ":runQuery" : ":runQuery");
  const token = await getFirestoreAccessToken(env);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery, ...(options.transaction ? { transaction: options.transaction } : {}) })
  });
  const rawResponse = await response.text();
  let data = null;
  try { data = rawResponse ? JSON.parse(rawResponse) : null; } catch (_) {}
  if (!response.ok) {
    const error = new Error("Requête de collection Firestore refusée (HTTP " + response.status + ").");
    error.status = response.status;
    error.code = data && data.error && data.error.status || "UNKNOWN";
    error.details = String(rawResponse || response.statusText || "Réponse Firestore vide").slice(0,240);
    throw error;
  }
  if (!Array.isArray(data)) throw new Error("Réponse de collection Firestore invalide.");
  const documents = data.filter(item => item && item.document).map(item => item.document);
  if (options.pagination !== true) return documents;
  const hasMore = documents.length > pageSize;
  const page = documents.slice(0, pageSize);
  if (hasMore) {
    const last = page[page.length - 1];
    if (!last || typeof last.name !== "string") throw new Error("Document de curseur Firestore invalide.");
    const payload = {
      v: 1, collectionPath, queryHash,
      documentName: last.name,
      exp: Math.floor(Date.now() / 1000) + 900
    };
    const signed = await firestoreCursorSignature(env.FIRESTORE_CURSOR_SECRET, payload);
    page.nextPageToken = signed.encoded + "." + signed.signature;
  } else {
    page.nextPageToken = null;
  }
  return page;
}
