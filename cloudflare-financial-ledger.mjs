/**
 * TEST-only atomic financial ledger intake for legacy merchants.
 * Validated purchase/expense entries, canonical snapshot changes, purchase
 * stock increments and immutable audit records commit in one transaction.
 */
import {
  authenticateFirebaseRequest,
  beginFirestoreTransaction,
  getFirestoreDocumentInTransaction,
  commitFirestoreTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields, isComptivaCreatorPrincipal } from "./cloudflare-authorization.mjs";

const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const json = (data, status=200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" }
});
const encode = value => {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isSafeInteger(value)
    ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (value && typeof value === "object") return { mapValue: { fields:
    Object.fromEntries(Object.entries(value).map(([key,item]) => [key, encode(item)])) } };
  throw new Error("Valeur financière non prise en charge.");
};
const decode = document => document?.fields ? decodeFields(document.fields) : null;
const stable = value => Array.isArray(value) ? "["+value.map(stable).join(",")+"]" :
  value && typeof value === "object" ? "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+stable(value[key])).join(",")+"}" :
  JSON.stringify(value);
const validDate = (value, today) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value && value <= today;
};
const activeSubscription = (subscription, now) =>
  (subscription?.status === "trial" && Number.isFinite(subscription.trialEnd) && subscription.trialEnd > now) ||
  (["active","paid"].includes(subscription?.status) && Number.isFinite(subscription.paidUntil) && subscription.paidUntil > now);
const qtyOk = value => typeof value === "number" && Number.isFinite(value) && value >= 0 &&
  Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
function applyToSnapshot(type, record, current) {
  if (!current || typeof current !== "object" || Array.isArray(current) ||
      !Array.isArray(current.products) || !Array.isArray(current.purchases) ||
      !Array.isArray(current.expenses)) return { error:"snapshot-invalid" };
  const next = structuredClone(current);
  const target = type === "purchase" ? next.purchases : next.expenses;
  if (target.some(item => item && item.id === record.id)) return { error:"snapshot-duplicate" };
  if (type === "purchase" && record.productId) {
    const matches = next.products.filter(item => item && item.id === record.productId);
    if (matches.length !== 1) return { error:"product-missing-or-ambiguous" };
    const product = matches[0];
    if (String(product.name||"").trim().toLowerCase() !== record.item.trim().toLowerCase())
      return { error:"product-name-mismatch" };
    if (!qtyOk(product.quantity)) return { error:"stock-invalid" };
    const nextUnits = Math.round(product.quantity * 100) + Math.round(record.quantity * 100);
    if (!Number.isSafeInteger(nextUnits) || nextUnits > Number.MAX_SAFE_INTEGER)
      return { error:"stock-overflow" };
    product.quantity = nextUnits / 100;
  }
  target.push(record);
  return { db:next };
}

function validateEntry(type, record, today) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      !safeId(record.id) || !validDate(record.date, today) ||
      !Number.isSafeInteger(record.amount) || record.amount <= 0 ||
      typeof record.note !== "string" || record.note.length > 1000) return false;
  if (type === "purchase") {
    const allowed = ["id","item","supplier","quantity","amount","date","method","note","productId"];
    return Object.keys(record).every(key => allowed.includes(key)) &&
      typeof record.item === "string" && record.item.trim().length > 0 && record.item.trim().length <= 160 &&
      typeof (record.supplier ?? "") === "string" && (record.supplier ?? "").length <= 160 &&
      qtyOk(record.quantity) &&
      ["Espèces","Orange Money","Mobile Money","Crédit fournisseur","Autre"].includes(record.method) &&
      (record.productId === undefined || safeId(record.productId));
  }
  if (type === "expense") {
    const allowed = ["id","category","description","amount","date","method","note"];
    return Object.keys(record).every(key => allowed.includes(key)) &&
      typeof record.category === "string" && record.category.trim().length > 0 && record.category.length <= 100 &&
      typeof record.description === "string" && record.description.trim().length > 0 &&
      record.description.trim().length <= 500 &&
      ["Espèces","Orange Money","Mobile Money","Autre"].includes(record.method);
  }
  return false;
}

export function createComptivaFinancialLedgerHandler(deps={}) {
  const authenticate = deps.authenticate || authenticateFirebaseRequest;
  const begin = deps.begin || beginFirestoreTransaction;
  const get = deps.get || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;
  const now = deps.now || (() => Date.now());

  return async function handle(request, env) {
    if (env?.COMPTIVA_ENVIRONMENT !== "test" || env?.FIREBASE_PROJECT_ID !== "comptiva-test")
      return json({error:"Le registre financier sécurisé est actuellement limité à TEST."},503);
    if (request.method !== "POST") return json({error:"Méthode non autorisée."},405);
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 6000) return json({error:"Demande trop volumineuse."},413);
      body = JSON.parse(raw);
    } catch (_) { return json({error:"Format invalide."},400); }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["operationId","type","record"].includes(key)) ||
        !safeId(body.operationId) || !["purchase","expense"].includes(body.type) ||
        !body.record || body.record.id !== body.operationId)
      return json({error:"Identifiant ou type d’opération invalide."},400);

    const nowMs = now();
    if (!Number.isFinite(nowMs)) return json({error:"Horloge serveur indisponible."},503);
    const today = new Date(nowMs).toISOString().slice(0,10);
    if (!validateEntry(body.type, body.record, today))
      return json({error:"Écriture financière invalide. Aucun mouvement n’a été enregistré."},400);

    let principal;
    try { principal = await authenticate(request, env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({error:"Authentification requise."},401); }
    if (!principal || !safeId(principal.uid) || principal.claims?.sub !== principal.uid ||
        isComptivaCreatorPrincipal(principal))
      return json({error:"Accès commerçant refusé."},403);

    const uid = principal.uid;
    const entryPath = "merchantFinancialOperations/" + uid + "/entries/" + body.operationId;
    const mainPath = "users/" + uid + "/comptivaData/main";
    let tx = null, committed = false;
    try {
      tx = await begin(env);
      const [directoryDoc, subscriptionDoc, entryDoc, mainDoc] = await Promise.all([
        get(env,"merchantDirectory/"+uid,tx),
        get(env,"merchantSubscriptions/"+uid,tx),
        get(env,entryPath,tx),
        get(env,mainPath,tx)
      ]);
      const directory = decode(directoryDoc);
      const subscription = decode(subscriptionDoc);
      const existing = decode(entryDoc);
      const main = decode(mainDoc);
      if (!directory || directory.uid !== uid) return json({error:"Compte commerçant introuvable."},403);
      if (!activeSubscription(subscription, nowMs))
        return json({error:"Abonnement expiré ou inactif. Opération bloquée."},403);
      if (!main || !main.db) return json({error:"Le registre cloud doit être initialisé avant cette opération."},409);
      const signature = stable({type:body.type,record:body.record});
      if (existing) {
        const list = body.type === "purchase" ? main.db.purchases : main.db.expenses;
        const present = Array.isArray(list) && list.some(item => item && item.id === body.operationId &&
          stable(item) === stable(body.record));
        if (existing.signature === signature && present)
          return json({ok:true,operationId:body.operationId,alreadyApplied:true},200);
        return json({error:"Écriture déjà utilisée ou registre incohérent. Vérification requise."},409);
      }
      const applied = applyToSnapshot(body.type,body.record,main.db);
      if (applied.error)
        return json({error:"Registre ou stock incohérent ("+applied.error+"). Aucune écriture n’a été effectuée."},409);
      const fields = {
        operationId: encode(body.operationId),
        merchantUid: encode(uid),
        type: encode(body.type),
        record: encode(body.record),
        signature: encode(signature),
        createdBy: encode(uid)
      };
      await commit(env,tx,[
        {type:"update",path:mainPath,fields:{db:encode(applied.db)},updateMask:["db"],
          transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
        {type:"create",path:entryPath,fields,
          transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      committed = true;
      return json({ok:true,operationId:body.operationId,alreadyApplied:false},201);
    } catch (_) {
      return json({error:"Enregistrement financier impossible pour le moment."},500);
    } finally {
      if (tx && !committed) { try { await rollback(env,tx); } catch (_) {} }
    }
  };
}
export const handleComptivaFinancialLedger = createComptivaFinancialLedgerHandler();
