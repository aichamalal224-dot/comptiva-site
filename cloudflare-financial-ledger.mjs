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
function applyToSnapshot(type, record, current, nowIso) {
  const today = typeof nowIso === "string" ? nowIso.slice(0,10) : "";
  if (!current || typeof current !== "object" || Array.isArray(current) ||
      !Array.isArray(current.products) || !Array.isArray(current.purchases) ||
      !Array.isArray(current.expenses) || !Array.isArray(current.sales) ||
      !Array.isArray(current.debts) || !Array.isArray(current.payments)) return { error:"snapshot-invalid" };
  const next = structuredClone(current);
  next.saleReturns = Array.isArray(next.saleReturns) ? next.saleReturns : [];
  next.supplierReturns = Array.isArray(next.supplierReturns) ? next.supplierReturns : [];
  next.customerCredits = Array.isArray(next.customerCredits) ? next.customerCredits : [];
  if (type === "sale") {
    if (next.sales.some(item => item && item.id === record.id)) return { error:"sale-duplicate" };
    const total = Math.round(record.quantity * record.unitPrice);
    if (!Number.isSafeInteger(total) || total !== record.total) return { error:"sale-total-invalid" };
    if (record.saleType === "credit") {
      const clients = (next.clients||[]).filter(item => item && item.id === record.clientId);
      if (clients.length !== 1 || !safeId(record.debtId) || next.debts.some(item => item && item.id === record.debtId))
        return { error:"sale-credit-client-or-debt-invalid" };
      next.debts.push({id:record.debtId,clientId:record.clientId,amount:total,date:record.date,due:"",
        description:"Vente à crédit : "+record.product,saleId:record.id});
    }
    if (record.stockProductId) {
      const products = next.products.filter(item => item && item.id === record.stockProductId);
      if (products.length !== 1 || String(products[0].name||"").trim().toLowerCase() !== record.product.trim().toLowerCase() ||
          !qtyOk(products[0].quantity) || products[0].quantity < record.quantity)
        return { error:"sale-stock-insufficient-or-unverifiable" };
      products[0].quantity = (Math.round(products[0].quantity*100)-Math.round(record.quantity*100))/100;
    }
    const sale = {...record}; next.sales.push(sale);
    return {db:next,result:{stockDeducted:!!record.stockProductId}};
  }
  if (type === "debtPayment" || type === "creditApply") {
    const debts = next.debts.filter(item => item && item.id === record.debtId);
    if (debts.length !== 1) return { error:"debt-not-unique" };
    const debt = debts[0];
    const linkedClients = (next.clients || []).filter(item => item && item.id === debt.clientId);
    if (debt.cancelledAt || !safeId(debt.id) || !Number.isSafeInteger(Number(debt.amount)) || debt.amount <= 0 ||
        !safeId(debt.clientId) || linkedClients.length !== 1 || !validDate(debt.date,today) ||
        record.date < debt.date) return { error:"debt-invalid" };
    if (next.payments.some(item => item && item.id === record.id))
      return { error:"payment-id-duplicate" };
    const history = next.payments.filter(item => item && item.debtId === debt.id);
    let paid = 0, latestDate = debt.date;
    for (const payment of history) {
      if (!safeId(payment.id) || !Number.isSafeInteger(payment.amount) || payment.amount <= 0 ||
          !validDate(payment.date, today) || payment.date < debt.date) return { error:"payment-history-invalid" };
      paid += payment.amount;
      if (!Number.isSafeInteger(paid) || paid > debt.amount) return { error:"payment-history-overpaid" };
      if (payment.date > latestDate) latestDate = payment.date;
    }
    if (record.date < latestDate) return { error:"payment-date-order-invalid" };
    const remaining = debt.amount - paid;
    if (remaining <= 0) return { error:"debt-already-settled" };
    if (type === "debtPayment") {
      const appliedAmount = Math.min(record.amount, remaining);
      const surplus = record.amount - appliedAmount;
      if (surplus > 0 && next.customerCredits.some(item => item && item.id === record.id+"_credit"))
        return { error:"credit-id-duplicate" };
      next.payments.push({id:record.id,debtId:debt.id,amount:appliedAmount,
        receivedAmount:record.amount,creditAmount:surplus,date:record.date,method:record.method});
      if (surplus > 0) next.customerCredits.push({id:record.id+"_credit",clientId:debt.clientId,
        type:"issued",amount:surplus,date:record.date,sourcePaymentId:record.id,sourceDebtId:debt.id});
      return {db:next,result:{appliedAmount,surplus,remainingAfter:remaining-appliedAmount}};
    }
    const credits = next.customerCredits.filter(item => item && item.id === record.creditId && item.type === "issued");
    if (credits.length !== 1 || credits[0].clientId !== debt.clientId) return { error:"credit-client-mismatch" };
    const credit = credits[0];
    if (!safeId(credit.id) || !safeId(credit.clientId) || !Number.isSafeInteger(credit.amount) ||
        credit.amount <= 0 || !validDate(credit.date,today) || record.date < credit.date)
      return { error:"credit-invalid-or-not-yet-issued" };
    if (next.customerCredits.some(item => item && item.id === record.id+"_applied"))
      return { error:"credit-application-id-duplicate" };
    const used = next.customerCredits.filter(item => item && item.type === "applied" && item.sourceCreditId === credit.id)
      .reduce((sum,item) => sum + (Number.isSafeInteger(item.amount) && item.amount > 0 ? item.amount : NaN),0);
    const available = credit.amount - used;
    if (!Number.isSafeInteger(available) || available <= 0 || record.amount > available || record.amount > remaining)
      return { error:"credit-or-debt-balance-exceeded" };
    next.payments.push({id:record.id,debtId:debt.id,amount:record.amount,date:record.date,method:"Avoir client"});
    next.customerCredits.push({id:record.id+"_applied",clientId:debt.clientId,type:"applied",
      amount:record.amount,date:record.date,sourceCreditId:credit.id,debtId:debt.id,paymentId:record.id});
    return {db:next,result:{appliedAmount:record.amount,remainingAfter:remaining-record.amount,creditRemaining:available-record.amount}};
  }
  if (type === "saleReturn") {
    const matches = next.sales.filter(item => item && item.id === record.saleId);
    if (matches.length !== 1) return { error:"sale-not-unique" };
    const sale = matches[0];
    if (sale.cancelledAt || sale.saleType !== "paid" ||
        !Number.isSafeInteger(Number(sale.unitPrice)) || sale.unitPrice <= 0 ||
        !qtyOk(sale.quantity) || sale.quantity <= 0 || !Number.isSafeInteger(Number(sale.total)) ||
        Number(sale.total) !== Math.round(Number(sale.unitPrice) * Number(sale.quantity)) ||
        !validDate(sale.date,today) || record.date < sale.date)
      return { error:"sale-not-returnable-or-date-invalid" };
    if ([...next.saleReturns,...next.supplierReturns,...next.customerCredits,...next.payments,
      ...next.sales,...next.purchases,...next.expenses].some(item => item && item.id === record.id))
      return { error:"return-id-duplicate" };
    const prior = next.saleReturns.filter(item => item && item.saleId === record.saleId);
    if (prior.some(item => !qtyOk(item.quantity) || item.quantity <= 0 ||
        !Number.isSafeInteger(item.amount) || item.amount <= 0 ||
        !validDate(item.date,today) || item.date < sale.date || item.date > record.date)) return { error:"return-history-invalid" };
    const alreadyReturned = prior.reduce((sum,item) => sum + item.quantity,0);
    const remaining = Math.round(Number(sale.quantity)*100)-Math.round(alreadyReturned*100);
    const requested = Math.round(Number(record.quantity)*100);
    if (!Number.isSafeInteger(requested) || requested <= 0 || requested > remaining)
      return { error:"return-quantity-exceeded" };
    const priorAmount = prior.reduce((sum,item) => sum + item.amount,0);
    const cumulativeQuantity = (Math.round(alreadyReturned*100)+requested)/100;
    const cumulativeAmount = Math.round(Number(sale.unitPrice)*cumulativeQuantity);
    const amount = cumulativeAmount-priorAmount;
    if (!Number.isSafeInteger(priorAmount) || priorAmount < 0 ||
        !Number.isSafeInteger(cumulativeAmount) || cumulativeAmount > Number(sale.total) ||
        !Number.isSafeInteger(amount) || amount <= 0) return { error:"return-amount-invalid" };
    let stockRestored = false;
    if (record.restock) {
      if (!sale.stockProductId) return { error:"sale-stock-untracked" };
      const products = next.products.filter(item => item && item.id === sale.stockProductId);
      if (products.length !== 1 || !qtyOk(products[0].quantity) ||
          String(products[0].name||"").trim().toLowerCase() !== String(sale.product||"").trim().toLowerCase())
        return { error:"stock-not-verifiable" };
      const units = Math.round(products[0].quantity*100)+requested;
      if (!Number.isSafeInteger(units)) return { error:"stock-overflow" };
      products[0].quantity = units/100; stockRestored = true;
    }
    const returnRecord = {...record,amount,stockRestoredAt:stockRestored?nowIso:null};
    next.saleReturns.push(returnRecord);
    if (record.settlement === "Avoir client") {
      if (!sale.clientId) return { error:"return-client-required" };
      next.customerCredits.push({id:record.id,clientId:sale.clientId,type:"issued",amount,date:record.date,sourceSaleReturnId:record.id});
    }
    return {db:next,result:{amount,stockRestored,stockRestoredAt:stockRestored?nowIso:null}};
  }
  if (type === "supplierReturn") {
    const matches = next.purchases.filter(item => item && item.id === record.purchaseId);
    if (matches.length !== 1) return { error:"purchase-not-unique" };
    const purchase = matches[0];
    if (!purchase.productId || !qtyOk(purchase.quantity) || purchase.quantity <= 0 ||
        !Number.isSafeInteger(Number(purchase.amount)) || purchase.amount <= 0 ||
        !validDate(purchase.date,today) || record.date < purchase.date)
      return { error:"purchase-stock-untracked-or-date-invalid" };
    if ([...next.saleReturns,...next.supplierReturns,...next.customerCredits,...next.payments,
      ...next.sales,...next.purchases,...next.expenses].some(item => item && item.id === record.id))
      return { error:"return-id-duplicate" };
    const prior = next.supplierReturns.filter(item => item && item.purchaseId === record.purchaseId);
    if (prior.some(item => !qtyOk(item.quantity) || item.quantity <= 0 ||
        !Number.isSafeInteger(item.amount) || item.amount <= 0 ||
        !validDate(item.date,today) || item.date < purchase.date || item.date > record.date)) return { error:"return-history-invalid" };
    const alreadyReturned = prior.reduce((sum,item) => sum + item.quantity,0);
    const remaining = Math.round(Number(purchase.quantity)*100)-Math.round(alreadyReturned*100);
    const requested = Math.round(Number(record.quantity)*100);
    if (!Number.isSafeInteger(requested) || requested <= 0 || requested > remaining)
      return { error:"return-quantity-exceeded" };
    const priorAmount = prior.reduce((sum,item) => sum + item.amount,0);
    const cumulativeUnits = Math.round(alreadyReturned*100)+requested;
    const cumulativeAmount = Math.round(Number(purchase.amount)*cumulativeUnits/Math.round(Number(purchase.quantity)*100));
    const amount = cumulativeAmount-priorAmount;
    if (!Number.isSafeInteger(priorAmount) || priorAmount < 0 ||
        !Number.isSafeInteger(cumulativeAmount) || cumulativeAmount > Number(purchase.amount) ||
        !Number.isSafeInteger(amount) || amount <= 0) return { error:"return-amount-invalid" };
    const products = next.products.filter(item => item && item.id === purchase.productId);
    if (products.length !== 1 || !qtyOk(products[0].quantity) || products[0].quantity < requested/100 ||
        String(products[0].name||"").trim().toLowerCase() !== String(purchase.item||"").trim().toLowerCase())
      return { error:"stock-insufficient-for-return" };
    products[0].quantity = (Math.round(products[0].quantity*100)-requested)/100;
    next.supplierReturns.push({...record,amount});
    return {db:next,result:{amount,stockReduced:true}};
  }
  if (type === "saleCancellation") {
    const sales = next.sales.filter(item => item && item.id === record.saleId);
    if (sales.length !== 1) return { error:"sale-not-unique" };
    const sale = sales[0];
    if (sale.cancelledAt) return { error:"already-cancelled" };
    if (sale.saleType !== "credit" || Number(sale.paidAmount) !== 0 ||
        Number(sale.creditAmount) !== Number(sale.total) || !Number.isSafeInteger(Number(sale.total)) ||
        Number(sale.total) <= 0) return { error:"refund-required" };
    const debts = next.debts.filter(item => item && item.saleId === record.saleId);
    if (debts.length !== 1) return { error:"linked-debt-not-unique" };
    const debt = debts[0];
    if (next.payments.some(item => item && item.debtId === debt.id))
      return { error:"repayments-exist" };
    let stockRestored = false;
    if (sale.stockProductId) {
      const products = next.products.filter(item => item && item.id === sale.stockProductId);
      if (products.length !== 1 || !qtyOk(products[0].quantity) ||
          !qtyOk(sale.quantity) || sale.quantity <= 0) return { error:"stock-not-verifiable" };
      const restored = Math.round(products[0].quantity * 100) + Math.round(sale.quantity * 100);
      if (!Number.isSafeInteger(restored) || !qtyOk(restored / 100)) return { error:"stock-overflow" };
      products[0].quantity = restored / 100;
      stockRestored = true;
    }
    sale.cancelledAt = nowIso;
    sale.cancellationReason = "Annulation de vente à crédit sans remboursement reçu";
    sale.stockRestoredAt = stockRestored ? nowIso : null;
    debt.cancelledAt = nowIso;
    return { db:next, result:{cancelledAt:nowIso,stockRestored} };
  }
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

function validateSale(record, today) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  const allowed=["id","product","quantity","unitPrice","total","date","saleType","clientId","method","paidAmount","creditAmount","cashPart","mobilePart","debtId","stockProductId"];
  if (!Object.keys(record).every(key=>allowed.includes(key)) || !safeId(record.id) || !validDate(record.date,today) ||
      typeof record.product!=="string" || !record.product.trim() || record.product.trim().length>160 ||
      !qtyOk(record.quantity) || record.quantity<=0 || !Number.isSafeInteger(record.unitPrice) || record.unitPrice<=0 ||
      !Number.isSafeInteger(record.total) || record.total<=0 || Math.round(record.quantity*record.unitPrice)!==record.total ||
      !["paid","credit"].includes(record.saleType) || typeof (record.clientId||"")!=="string" ||
      (record.clientId||"").length>128 || (record.stockProductId!==undefined && !safeId(record.stockProductId))) return false;
  if (record.saleType==="credit") return record.method==="Crédit client" && record.paidAmount===0 &&
    record.creditAmount===record.total && safeId(record.clientId) && safeId(record.debtId) &&
    record.cashPart===0 && record.mobilePart===0;
  if (record.debtId!==undefined || record.creditAmount!==0 || record.paidAmount!==record.total) return false;
  if (record.method==="Paiement mixte") return Number.isSafeInteger(record.cashPart) && record.cashPart>=0 &&
    Number.isSafeInteger(record.mobilePart) && record.mobilePart>=0 && record.cashPart+record.mobilePart===record.total;
  return ["Espèces","Orange Money","Mobile Money"].includes(record.method) && record.cashPart===0 && record.mobilePart===0;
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
        !safeId(body.operationId) || !["purchase","expense","sale","saleCancellation","saleReturn","supplierReturn","debtPayment","creditApply"].includes(body.type) ||
        !body.record || body.record.id !== body.operationId)
      return json({error:"Identifiant ou type d’opération invalide."},400);

    const nowMs = now();
    if (!Number.isFinite(nowMs)) return json({error:"Horloge serveur indisponible."},503);
    const today = new Date(nowMs).toISOString().slice(0,10);
    if (["saleCancellation","saleReturn","supplierReturn"].includes(body.type)) {
      const common = body.record && typeof body.record === "object" && !Array.isArray(body.record) &&
        safeId(body.record.id) && body.record.id === body.operationId &&
        validDate(body.record.date,today) && typeof body.record.reason === "string" &&
        body.record.reason.trim().length > 0 && body.record.reason.length <= 500;
      let allowed = false;
      if (body.type === "saleCancellation") allowed = body.record &&
        Object.keys(body.record).every(key => ["id","saleId"].includes(key)) &&
        safeId(body.record.id) && body.record.id === body.operationId && safeId(body.record.saleId);
      if (body.type === "saleReturn") allowed = common &&
        Object.keys(body.record).every(key => ["id","saleId","quantity","date","reason","restock","settlement"].includes(key)) &&
        safeId(body.record.saleId) && qtyOk(body.record.quantity) && body.record.quantity > 0 &&
        typeof body.record.restock === "boolean" &&
        ["Espèces","Orange Money","Mobile Money","Avoir client"].includes(body.record.settlement);
      if (body.type === "supplierReturn") allowed = common &&
        Object.keys(body.record).every(key => ["id","purchaseId","quantity","date","reason","settlement"].includes(key)) &&
        safeId(body.record.purchaseId) && qtyOk(body.record.quantity) && body.record.quantity > 0 &&
        ["Remboursement fournisseur","Avoir fournisseur"].includes(body.record.settlement);
      if (!allowed) return json({error:"Demande de retour ou d’annulation invalide."},400);
    } else if (["debtPayment","creditApply"].includes(body.type) ? (() => {
      const r=body.record, allowed=body.type==="debtPayment"
        ? ["id","debtId","amount","date","method"] : ["id","debtId","creditId","amount","date"];
      return !r || typeof r!=="object" || Array.isArray(r) || !Object.keys(r).every(k=>allowed.includes(k)) ||
        !safeId(r.id) || !safeId(r.debtId) || !Number.isSafeInteger(r.amount) || r.amount<=0 ||
        !validDate(r.date,today) || (body.type==="debtPayment" ? !["Espèces","Orange Money","Mobile Money","Virement","Autre"].includes(r.method) : !safeId(r.creditId));
    })() : body.type === "sale" ? !validateSale(body.record, today) : !validateEntry(body.type, body.record, today))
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
        const list = body.type === "sale" ? main.db.sales : body.type === "debtPayment" || body.type === "creditApply" ? main.db.payments : body.type === "purchase" ? main.db.purchases :
          body.type === "expense" ? main.db.expenses :
          body.type === "saleCancellation" ? main.db.sales :
          body.type === "saleReturn" ? (main.db.saleReturns||[]) : (main.db.supplierReturns||[]);
        const present = Array.isArray(list) && list.some(item => item &&
          (body.type === "saleCancellation" ? item.id === body.record.saleId && !!item.cancelledAt :
           (body.type === "saleReturn" || body.type === "supplierReturn") ? item.id === body.operationId && item.amount > 0 :
           (body.type === "debtPayment" || body.type === "creditApply") ? item.id === body.operationId : item.id === body.operationId && stable(item) === stable(body.record)));
        if (existing.signature === signature && present) {
          const priorResult = existing.result || {};
          return json({ok:true,operationId:body.operationId,alreadyApplied:true,...priorResult},200);
        }
        return json({error:"Écriture déjà utilisée ou registre incohérent. Vérification requise."},409);
      }
      const applied = applyToSnapshot(body.type,body.record,main.db,new Date(nowMs).toISOString());
      if (applied.error)
        return json({error:"Registre ou stock incohérent ("+applied.error+"). Aucune écriture n’a été effectuée."},409);
      const fields = {
        operationId: encode(body.operationId),
        merchantUid: encode(uid),
        type: encode(body.type),
        record: encode(body.record),
        signature: encode(signature),
        createdBy: encode(uid),
        result: encode(applied.result || {})
      };
      await commit(env,tx,[
        {type:"update",path:mainPath,fields:{db:encode(applied.db)},updateMask:["db"],
          transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
        {type:"create",path:entryPath,fields,
          transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      committed = true;
      return json({ok:true,operationId:body.operationId,alreadyApplied:false,...(applied.result||{})},201);
    } catch (_) {
      return json({error:"Enregistrement financier impossible pour le moment."},500);
    } finally {
      if (tx && !committed) { try { await rollback(env,tx); } catch (_) {} }
    }
  };
}
export const handleComptivaFinancialLedger = createComptivaFinancialLedgerHandler();
