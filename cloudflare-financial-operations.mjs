/**
 * Server-side financial operations for the isolated COMPTIVA Worker.
 * Every mutation uses a Firestore read-write transaction; browser input never
 * supplies identity, role, owner UID, or a Firestore path.
 */
import {
  beginFirestoreTransaction, getFirestoreDocumentInTransaction,
  commitFirestoreTransaction, rollbackFirestoreTransaction, firestoreCollectionQuery
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const METHODS = new Set(["Espèces", "Orange Money", "Mobile Money", "Autre"]);
function validIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function error(message, code = "failed-precondition") {
  const value = new Error(message);
  value.code = code;
  return value;
}
function encoded(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (Number.isSafeInteger(value)) return { integerValue: String(value) };
  if (typeof value === "number" && Number.isFinite(value)) return { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encoded) } };
  if (value && typeof value === "object") {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encoded(v)])) } };
  }
  throw error("Valeur financière invalide.", "invalid-argument");
}
function fields(value) {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encoded(item)]));
}
async function bodyOf(request) {
  try {
    const raw = await request.text();
    if (raw.length > 8192) return null;
    return JSON.parse(raw);
  } catch (_) { return null; }
}
function normalizeExpense(input, today) {
  const v = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const { category, description, amount, currency, date, method } = v;
  const note = v.note === undefined ? "" : v.note;
  if (typeof category !== "string" || !category.trim() || category.trim().length > 80 ||
      typeof description !== "string" || !description.trim() || description.trim().length > 240 ||
      !Number.isSafeInteger(amount) || amount <= 0 ||
      !["GNF", "XOF"].includes(currency) ||
      typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + "T00:00:00.000Z")) ||
      new Date(date + "T00:00:00.000Z").toISOString().slice(0, 10) !== date || date > today ||
      !METHODS.has(method) || typeof note !== "string" || note.length > 500) {
    throw error("Données de dépense invalides.", "invalid-argument");
  }
  return { category: category.trim(), description: description.trim(), amount,
    currency, date, method, note: note.trim() };
}

export function createComptivaFinancialOperations(deps = {}) {
  const begin = deps.begin || beginFirestoreTransaction;
  const get = deps.getInTransaction || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;
  const clock = deps.clock || (() => new Date());
  const isSupportedEnvironment = deps.isTestEnvironment || isSupportedComptivaEnvironment;
  const query = deps.query || firestoreCollectionQuery;
  return Object.freeze({
    "expense-record": Object.freeze({
      action: "expenses:create",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isSupportedEnvironment(env)) throw error("Opération financière indisponible pour cet environnement.", "permission-denied");
        if (!access || access.role !== "owner" || access.orgId !== orgId ||
            access.storeId !== storeId || typeof access.uid !== "string") {
          throw error("Seul le patron peut enregistrer une dépense.", "permission-denied");
        }
        const body = await bodyOf(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(k => !["expenseId", "idempotencyKey", "category", "description", "amount", "currency", "date", "method", "note"].includes(k)) ||
            !SAFE_ID.test(body.expenseId || "") || !SAFE_ID.test(body.idempotencyKey || "")) {
          throw error("Référence de dépense invalide.", "invalid-argument");
        }
        const now = clock();
        if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw error("Horloge serveur indisponible.");
        const expense = normalizeExpense(body, now.toISOString().slice(0, 10));
        const root = "organizations/" + orgId;
        const storePath = root + "/stores/" + storeId;
        const expensePath = storePath + "/expenses/" + body.expenseId;
        const idemPath = root + "/expenseIdempotency/" + body.idempotencyKey;
        const ledgerPath = root + "/financialLedger/expense_" + body.expenseId;
        const signature = JSON.stringify({ orgId, storeId, ...expense });
        let transaction = null, committed = false;
        try {
          transaction = await begin(env);
          const [storeDoc, expenseDoc, idemDoc, ledgerDoc] = await Promise.all([
            get(env, storePath, transaction), get(env, expensePath, transaction),
            get(env, idemPath, transaction), get(env, ledgerPath, transaction)
          ]);
          if (!storeDoc || !storeDoc.fields) throw error("Magasin introuvable.");
          const store = decodeFields(storeDoc.fields);
          if (store.status !== "active") throw error("Magasin inactif : dépense refusée.");
          const accepted = store.currencyMode === "XOF_ONLY" ? ["XOF"] :
            store.currencyMode === "GNF_AND_XOF" ? ["GNF", "XOF"] : ["GNF"];
          if (!accepted.includes(expense.currency)) throw error("Devise de dépense non autorisée pour ce magasin.");
          if (expenseDoc || idemDoc || ledgerDoc) {
            const prior = idemDoc && idemDoc.fields ? decodeFields(idemDoc.fields) : {};
            const priorExpense = expenseDoc && expenseDoc.fields ? decodeFields(expenseDoc.fields) : {};
            const priorLedger = ledgerDoc && ledgerDoc.fields ? decodeFields(ledgerDoc.fields) : {};
            const expenseMatches = priorExpense.organizationId === orgId && priorExpense.storeId === storeId &&
              priorExpense.id === body.expenseId && priorExpense.amount === expense.amount &&
              priorExpense.currency === expense.currency && priorExpense.category === expense.category &&
              priorExpense.description === expense.description && priorExpense.date === expense.date &&
              priorExpense.method === expense.method && priorExpense.note === expense.note;
            const ledgerMatches = priorLedger.organizationId === orgId && priorLedger.storeId === storeId &&
              priorLedger.operationType === "expense" && priorLedger.operationId === body.expenseId &&
              priorLedger.direction === "outflow" && priorLedger.amount === expense.amount &&
              priorLedger.currency === expense.currency && priorLedger.category === expense.category &&
              priorLedger.method === expense.method && priorLedger.idempotencyKey === body.idempotencyKey;
            if (prior.signature === signature && expenseDoc && ledgerDoc && expenseMatches && ledgerMatches) {
              return { ok: true, expenseId: body.expenseId, alreadyApplied: true };
            }
            throw error("Dépense déjà référencée mais registre financier incohérent.", "already-exists");
          }
          await commit(env, transaction, [
            { type: "create", path: expensePath, fields: fields({ id: body.expenseId, organizationId: orgId,
              storeId, ...expense, createdBy: access.uid }), transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "create", path: ledgerPath, fields: fields({ id: "expense_" + body.expenseId,
              organizationId: orgId, storeId, operationType: "expense", operationId: body.expenseId,
              direction: "outflow", amount: expense.amount, currency: expense.currency,
              category: expense.category, method: expense.method, idempotencyKey: body.idempotencyKey,
              createdBy: access.uid }), transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "create", path: idemPath, fields: fields({ expenseId: body.expenseId, signature,
              storeId, createdBy: access.uid }), transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] }
          ]);
          committed = true;
          return { ok: true, expenseId: body.expenseId, alreadyApplied: false };
        } finally {
          if (transaction && !committed) { try { await rollback(env, transaction); } catch (_) {} }
        }
      }
    })
,

    "credit-sale-cancel": Object.freeze({
      action: "sales:cancel",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isSupportedEnvironment(env)) throw error("Opération financière indisponible pour cet environnement.", "permission-denied");
        if (!access || access.role !== "owner" || access.orgId !== orgId ||
            access.storeId !== storeId || typeof access.uid !== "string") {
          throw error("Seul le patron peut annuler une vente à crédit.", "permission-denied");
        }
        const body = await bodyOf(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(k => !["saleId", "idempotencyKey"].includes(k)) ||
            !SAFE_ID.test(body.saleId || "") || !SAFE_ID.test(body.idempotencyKey || "")) {
          throw error("Référence d’annulation invalide.", "invalid-argument");
        }
        const root = "organizations/" + orgId;
        const storePath = root + "/stores/" + storeId;
        let transaction = null, committed = false;
        try {
          transaction = await begin(env);
          const salePath = storePath + "/sales/" + body.saleId;
          const saleDoc = await get(env, salePath, transaction);
          if (!saleDoc || !saleDoc.fields) throw error("Vente introuvable.", "not-found");
          const sale = decodeFields(saleDoc.fields);
          if (!SAFE_ID.test(sale.debtId || "") || !SAFE_ID.test(sale.productId || "") ||
              sale.organizationId !== orgId || sale.storeId !== storeId || sale.id !== body.saleId ||
              sale.saleType !== "credit" || sale.paidAmount !== 0 ||
              !SAFE_ID.test(sale.clientId || "") || !Number.isSafeInteger(sale.total) || sale.total <= 0 ||
              sale.creditAmount !== sale.total || typeof sale.quantity !== "number" ||
              !Number.isFinite(sale.quantity) || sale.quantity <= 0 ||
              !Number.isSafeInteger(Math.round(sale.quantity * 100)) ||
              Math.abs(sale.quantity * 100 - Math.round(sale.quantity * 100)) > 1e-8) {
            throw error("Seule une vente à crédit entièrement impayée et non annulée peut être annulée.");
          }
          const debtPath = storePath + "/debts/" + sale.debtId;
          const productPath = storePath + "/products/" + sale.productId;
          const idemPath = root + "/saleCancellationIdempotency/" + body.idempotencyKey;
          const movementPath = root + "/stockMovements/sale_cancel_" + body.saleId;
          const ledgerPath = root + "/financialLedger/sale_cancellation_" + body.saleId;
          const paymentsPath = storePath + "/payments";
          const [debtDoc, productDoc, idemDoc, movementDoc, ledgerDoc, payments] = await Promise.all([
            get(env, debtPath, transaction), get(env, productPath, transaction),
            get(env, idemPath, transaction), get(env, movementPath, transaction),
            get(env, ledgerPath, transaction),
            query(env, paymentsPath, { where: {
              fieldPath: "debtId", op: "EQUAL", value: { stringValue: sale.debtId }
            }, limit: 100, transaction })
          ]);
          if (payments.length >= 100) throw error("Historique des paiements trop volumineux : vérification paginée nécessaire.", "resource-exhausted");
          const debt = debtDoc && debtDoc.fields ? decodeFields(debtDoc.fields) : {};
          const product = productDoc && productDoc.fields ? decodeFields(productDoc.fields) : {};
          const idem = idemDoc && idemDoc.fields ? decodeFields(idemDoc.fields) : {};
          const movement = movementDoc && movementDoc.fields ? decodeFields(movementDoc.fields) : {};
          const ledger = ledgerDoc && ledgerDoc.fields ? decodeFields(ledgerDoc.fields) : {};
          const signature = JSON.stringify({ orgId, storeId, saleId: body.saleId });
          if (idemDoc || movementDoc || ledgerDoc) {
            const matches = idem.signature === signature && payments.length === 0 && sale.cancelledAt &&
              debt.status === "cancelled" && debt.cancellationId === "sale_cancel_" + body.saleId &&
              sale.cancellationId === "sale_cancel_" + body.saleId &&
              movement.movementType === "sale_cancellation" && movement.operationId === body.saleId &&
              movement.quantityDelta === sale.quantity &&
              ledger.operationType === "sale_cancellation" && ledger.operationId === body.saleId &&
              ledger.direction === "reversal" && ledger.amount === sale.creditAmount;
            if (matches && debtDoc && productDoc && movementDoc && ledgerDoc) {
              return { ok: true, saleId: body.saleId, alreadyApplied: true };
            }
            throw error("Annulation déjà référencée mais historique financier ou stock incohérent.", "data-loss");
          }
          // Vérifier d'abord les marqueurs d'idempotence : une vente déjà annulée
          // doit permettre un rejeu identique sans répéter la mutation.
          if (sale.cancelledAt) throw error("Cette vente est déjà annulée.", "failed-precondition");
          if (!debtDoc || !productDoc) throw error("Dette ou produit lié introuvable.", "failed-precondition");
          if (debt.organizationId !== orgId || debt.storeId !== storeId || debt.saleId !== body.saleId ||
              debt.amount !== sale.creditAmount || debt.clientId !== sale.clientId || debt.paidAmount !== 0 ||
              debt.remaining !== debt.amount || debt.status !== "unpaid" ||
              product.organizationId !== orgId || product.storeId !== storeId ||
              (product.productId && product.productId !== sale.productId) ||
              typeof product.quantity !== "number" || !Number.isFinite(product.quantity) || product.quantity < 0 ||
              !Number.isSafeInteger(Math.round(product.quantity * 100)) ||
              Math.abs(product.quantity * 100 - Math.round(product.quantity * 100)) > 1e-8) {
            throw error("Dette ou stock incohérent : annulation refusée.");
          }
          if (payments.length) throw error("Des remboursements existent pour cette dette : annulation refusée.");
          const restoredUnits = Math.round(product.quantity * 100) + Math.round(sale.quantity * 100);
          if (!Number.isSafeInteger(restoredUnits)) throw error("Le stock restauré dépasserait la limite représentable.");
          await commit(env, transaction, [
            { type: "update", path: productPath, fields: fields({ quantity: restoredUnits / 100 }),
              updateMask: ["quantity"], transforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "update", path: debtPath, fields: fields({ status: "cancelled", remaining: 0,
              cancellationId: "sale_cancel_" + body.saleId }),
              updateMask: ["status", "remaining", "cancellationId"],
              transforms: [{ fieldPath: "cancelledAt", setToServerValue: "REQUEST_TIME" }, { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "update", path: salePath, fields: fields({ cancellationId: "sale_cancel_" + body.saleId,
              cancellationReason: "unpaid_credit_sale" }), updateMask: ["cancellationId", "cancellationReason"],
              transforms: [{ fieldPath: "cancelledAt", setToServerValue: "REQUEST_TIME" }, { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "create", path: movementPath, fields: fields({ id: "sale_cancel_" + body.saleId,
              organizationId: orgId, storeId, productId: sale.productId, movementType: "sale_cancellation",
              operationId: body.saleId, quantityDelta: sale.quantity, idempotencyKey: "sale_cancel_" + body.idempotencyKey,
              createdBy: access.uid }), transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "create", path: ledgerPath, fields: fields({ id: "sale_cancellation_" + body.saleId,
              organizationId: orgId, storeId, operationType: "sale_cancellation", operationId: body.saleId,
              direction: "reversal", amount: sale.creditAmount, currency: sale.currency || null,
              createdBy: access.uid }), transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
            { type: "create", path: idemPath, fields: fields({ saleId: body.saleId, signature, createdBy: access.uid }),
              transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] }
          ]);
          committed = true;
          return { ok: true, saleId: body.saleId, stockRestored: sale.quantity, alreadyApplied: false };
        } finally {
          if (transaction && !committed) { try { await rollback(env, transaction); } catch (_) {} }
        }
      }

    }),

    "supplier-return": Object.freeze({
      action: "purchases:create",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isSupportedEnvironment(env)) throw error("Opération financière indisponible pour cet environnement.", "permission-denied");
        if (!access || access.role !== "owner" || access.orgId !== orgId || access.storeId !== storeId || typeof access.uid !== "string")
          throw error("Seul le patron peut enregistrer un retour fournisseur.", "permission-denied");
        const body = await bodyOf(request);
        if (!body || Object.keys(body).some(k => !["purchaseId","returnId","idempotencyKey","quantity","method","reason"].includes(k)) ||
            !SAFE_ID.test(body.purchaseId || "") || !SAFE_ID.test(body.returnId || "") ||
            !SAFE_ID.test(body.idempotencyKey || "") || typeof body.quantity !== "number" ||
            !Number.isFinite(body.quantity) || body.quantity <= 0 ||
            !Number.isSafeInteger(Math.round(body.quantity * 100)) ||
            Math.abs(body.quantity * 100 - Math.round(body.quantity * 100)) > 1e-8 ||
            !["Espèces","Orange Money","Mobile Money"].includes(body.method) ||
            typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500)
          throw error("Retour fournisseur invalide.", "invalid-argument");
        const operationNow = clock();
        if (!(operationNow instanceof Date) || !Number.isFinite(operationNow.getTime()))
          throw error("Horloge serveur indisponible.");
        const returnDate = operationNow.toISOString().slice(0, 10);
        const root = "organizations/" + orgId, storePath = root + "/stores/" + storeId;
        const purchasePath = storePath + "/purchases/" + body.purchaseId;
        const returnPath = storePath + "/supplierReturns/" + body.returnId;
        const idemPath = root + "/supplierReturnIdempotency/" + body.idempotencyKey;
        const movementPath = root + "/stockMovements/supplier_return_" + body.returnId;
        const ledgerPath = root + "/financialLedger/supplier_return_" + body.returnId;
        let transaction = null, committed = false;
        try {
          transaction = await begin(env);
          const [purchaseDoc, returnDoc, idemDoc, movementDoc, ledgerDoc, history] = await Promise.all([
            get(env,purchasePath,transaction),get(env,returnPath,transaction),get(env,idemPath,transaction),
            get(env,movementPath,transaction),get(env,ledgerPath,transaction),
            query(env,storePath+"/supplierReturns",{where:{fieldPath:"purchaseId",op:"EQUAL",value:{stringValue:body.purchaseId}},limit:100,transaction})
          ]);
          if(!purchaseDoc || !purchaseDoc.fields) throw error("Pièce d’achat fournisseur introuvable.","not-found");
          const purchase=decodeFields(purchaseDoc.fields);
          const q=v=>Math.round(v*100);
          if ((purchase.date !== undefined && (!validIsoDate(purchase.date) || returnDate < purchase.date)) ||
              purchase.organizationId!==orgId||purchase.storeId!==storeId||purchase.id!==body.purchaseId||
             !SAFE_ID.test(purchase.productId||"")||typeof purchase.quantity!=="number"||!Number.isFinite(purchase.quantity)||purchase.quantity<=0||
             !Number.isSafeInteger(Math.round(purchase.quantity*100))||!Number.isSafeInteger(purchase.unitPrice)||purchase.unitPrice<=0||
             !Number.isSafeInteger(purchase.amount)||purchase.amount!==Math.round(purchase.quantity*purchase.unitPrice)||
             (purchase.currency!==undefined&&!["GNF","XOF"].includes(purchase.currency)))
            throw error("Pièce d’achat incohérente : quantité, devise ou montant total non concordant.");
          const paid=purchase.paidAmount===undefined?
            (["Espèces","Orange Money","Mobile Money"].includes(purchase.method)?purchase.amount:0):purchase.paidAmount;
          if(!Number.isSafeInteger(paid)||paid<=0||paid>purchase.amount) throw error("Aucun montant payé vérifiable sur cette pièce d’achat.");
          if(history.length>=100) throw error("Historique des retours fournisseur trop volumineux : vérification paginée nécessaire.","resource-exhausted");
          const duplicatePaths = [
            storePath+"/customerReturns/"+body.returnId,
            storePath+"/customerCredits/"+body.returnId,
            storePath+"/payments/"+body.returnId,
            storePath+"/sales/"+body.returnId,
            storePath+"/purchases/"+body.returnId,
            storePath+"/expenses/"+body.returnId
          ];
          const duplicateDocs = await Promise.all(duplicatePaths.map(path=>get(env,path,transaction)));
          if (duplicateDocs.some(Boolean)) throw error("Identifiant de retour déjà utilisé dans une autre opération financière.", "already-exists");
          const productPath=storePath+"/products/"+purchase.productId;
          const productDoc=await get(env,productPath,transaction);
          const product=productDoc&&productDoc.fields?decodeFields(productDoc.fields):{};
          const priorReturn=returnDoc&&returnDoc.fields?decodeFields(returnDoc.fields):{};
          const idem=idemDoc&&idemDoc.fields?decodeFields(idemDoc.fields):{};
          const movement=movementDoc&&movementDoc.fields?decodeFields(movementDoc.fields):{};
          const ledger=ledgerDoc&&ledgerDoc.fields?decodeFields(ledgerDoc.fields):{};
          const signature=JSON.stringify({orgId,storeId,purchaseId:body.purchaseId,returnId:body.returnId,returnQty:body.quantity,method:body.method,reason:body.reason.trim()});
          if(returnDoc||idemDoc||movementDoc||ledgerDoc){
            if(returnDoc&&idemDoc&&movementDoc&&ledgerDoc&&idem.signature===signature&&priorReturn.purchaseId===body.purchaseId&&
               priorReturn.quantity===body.quantity&&priorReturn.method===body.method&&movement.movementType==="supplier_return"&&
               movement.operationId===body.returnId&&movement.productId===purchase.productId&&movement.quantityDelta===-body.quantity&&
               ledger.operationType==="supplier_return"&&ledger.operationId===body.returnId&&ledger.direction==="inflow"&&
               ledger.amount===priorReturn.refundAmount&&ledger.currency===(purchase.currency||"GNF")&&priorReturn.refundAmount<=paid)
              return {ok:true,returnId:body.returnId,refundAmount:priorReturn.refundAmount,currency:purchase.currency||"GNF",alreadyApplied:true};
            throw error("Retour déjà référencé mais historique de stock ou financier incomplet/incohérent.","data-loss");
          }
          if(!productDoc||product.organizationId!==orgId||product.storeId!==storeId||
             (product.productId&&product.productId!==purchase.productId)||typeof product.quantity!=="number"||!Number.isFinite(product.quantity)||product.quantity<0)
            throw error("Fiche produit ou stock invalide.");
          let historyQty=0,historyAmount=0; const seen=new Set();
          for(const doc of history){
            const row=decodeFields(doc.fields||{}), id=(doc.name||"").split("/").pop();
            if(row.id!==id||row.organizationId!==orgId||row.storeId!==storeId||row.purchaseId!==body.purchaseId||
               row.productId!==purchase.productId||typeof row.quantity!=="number"||row.quantity<=0||
               !Number.isSafeInteger(row.refundAmount)||row.refundAmount!==Math.round(row.quantity*purchase.unitPrice)||
               row.currency!==(purchase.currency||"GNF")||seen.has(id)||
               (row.date !== undefined && (!validIsoDate(row.date) || row.date < (purchase.date || row.date) || row.date > returnDate)))
              throw error("Historique des retours fournisseur incohérent.");
            seen.add(id);historyQty+=q(row.quantity);historyAmount+=row.refundAmount;
          }
          const returned=purchase.returnedQuantity===undefined?0:purchase.returnedQuantity;
          const recorded=purchase.returnedAmount===undefined?0:purchase.returnedAmount;
          if(typeof returned!=="number"||returned<0||!Number.isSafeInteger(recorded)||recorded<0||
             historyQty!==q(returned)||historyAmount!==recorded||historyQty+q(body.quantity)>q(purchase.quantity)||
             historyAmount>paid||q(product.quantity)<q(body.quantity))
            throw error("Le cumul des retours ne correspond pas aux pièces justificatives ou dépasse la quantité disponible.");
          const refund=Math.round(body.quantity*purchase.unitPrice);
          if(!Number.isSafeInteger(refund)||refund<=0||historyAmount+refund>paid) throw error("Le remboursement dépasserait le montant réellement payé.");
          const next=q(returned)+q(body.quantity);
          await commit(env,transaction,[
            {type:"update",path:productPath,fields:fields({quantity:(q(product.quantity)-q(body.quantity))/100}),updateMask:["quantity"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"update",path:purchasePath,fields:fields({returnedQuantity:next/100,returnedAmount:recorded+refund}),updateMask:["returnedQuantity","returnedAmount"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:returnPath,fields:fields({id:body.returnId,organizationId:orgId,storeId,purchaseId:body.purchaseId,productId:purchase.productId,supplierName:purchase.supplier||"",quantity:body.quantity,refundAmount:refund,currency:purchase.currency||"GNF",method:body.method,reason:body.reason.trim(),date:returnDate,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:movementPath,fields:fields({id:"supplier_return_"+body.returnId,organizationId:orgId,storeId,productId:purchase.productId,movementType:"supplier_return",operationId:body.returnId,quantityDelta:-body.quantity,idempotencyKey:"supplier_return_"+body.idempotencyKey,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:ledgerPath,fields:fields({id:"supplier_return_"+body.returnId,organizationId:orgId,storeId,operationType:"supplier_return",operationId:body.returnId,direction:"inflow",amount:refund,currency:purchase.currency||"GNF",method:body.method,purchaseId:body.purchaseId,supplierName:purchase.supplier||"",idempotencyKey:body.idempotencyKey,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:idemPath,fields:fields({returnId:body.returnId,signature,purchaseId:body.purchaseId,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
          ]);
          committed=true;
          return {ok:true,returnId:body.returnId,refundAmount:refund,currency:purchase.currency||"GNF",alreadyApplied:false};
        } finally { if(transaction&&!committed){try{await rollback(env,transaction);}catch(_){}} }
      }
    })

,
    "customer-return": Object.freeze({
      action: "sales:cancel",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isSupportedEnvironment(env)) throw error("Opération financière indisponible pour cet environnement.", "permission-denied");
        if (!access || access.role !== "owner" || access.orgId !== orgId || access.storeId !== storeId || typeof access.uid !== "string")
          throw error("Seul le patron peut valider un retour client.", "permission-denied");
        const body = await bodyOf(request);
        if (!body || Object.keys(body).some(k => !["saleId","returnId","idempotencyKey","quantity","method","reason"].includes(k)) ||
            !SAFE_ID.test(body.saleId || "") || !SAFE_ID.test(body.returnId || "") ||
            !SAFE_ID.test(body.idempotencyKey || "") || !Number.isFinite(body.quantity) || body.quantity <= 0 ||
            !Number.isSafeInteger(Math.round(body.quantity * 100)) ||
            Math.abs(body.quantity * 100 - Math.round(body.quantity * 100)) > 1e-8 ||
            !["Espèces","Orange Money","Mobile Money","Avoir client"].includes(body.method) ||
            typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500)
          throw error("Retour client invalide : quantité, mode ou motif incorrect.", "invalid-argument");
        const operationNow = clock();
        if (!(operationNow instanceof Date) || !Number.isFinite(operationNow.getTime()))
          throw error("Horloge serveur indisponible.");
        const returnDate = operationNow.toISOString().slice(0, 10);
        const qtyUnits = Math.round(body.quantity * 100);
        const qty = qtyUnits / 100;
        const root = "organizations/" + orgId, store = root + "/stores/" + storeId;
        const salePath = store + "/sales/" + body.saleId;
        const returnPath = store + "/customerReturns/" + body.returnId;
        const idemPath = root + "/customerReturnIdempotency/" + body.idempotencyKey;
        const movementPath = root + "/stockMovements/customer_return_" + body.returnId;
        const ledgerPath = root + "/financialLedger/customer_return_" + body.returnId;
        let transaction = null, committed = false;
        try {
          transaction = await begin(env);
          const [saleDoc, returnDoc, idemDoc] = await Promise.all([
            get(env, salePath, transaction), get(env, returnPath, transaction), get(env, idemPath, transaction)
          ]);
          if (!saleDoc || !saleDoc.fields) throw error("Vente introuvable.", "not-found");
          const sale = decodeFields(saleDoc.fields);
          const salePaid = sale.paidAmount === undefined ? 0 : sale.paidAmount;
          const originalCredit = sale.creditAmount === undefined ? Math.max(0, sale.total - salePaid) : sale.creditAmount;
          if ((sale.date !== undefined && (!validIsoDate(sale.date) || returnDate < sale.date)) ||
              sale.organizationId !== orgId || sale.storeId !== storeId || sale.id !== body.saleId ||
              sale.cancelledAt || !SAFE_ID.test(sale.productId || "") ||
              !Number.isFinite(sale.quantity) || sale.quantity <= 0 ||
              !Number.isSafeInteger(sale.unitPrice) || sale.unitPrice <= 0 ||
              !Number.isSafeInteger(sale.total) || sale.total <= 0 ||
              sale.total !== Math.round(sale.quantity * sale.unitPrice) ||
              !Number.isSafeInteger(salePaid) || salePaid < 0 || salePaid > sale.total ||
              !Number.isSafeInteger(originalCredit) || originalCredit < 0 || salePaid + originalCredit !== sale.total)
            throw error("Vente ou ventilation entre montant encaissé et crédit incohérente : retour refusé.");
          const signature = JSON.stringify({orgId,storeId,saleId:body.saleId,returnId:body.returnId,qty,method:body.method,reason:body.reason.trim()});
          const productPath = store + "/products/" + sale.productId;
          const debtId = originalCredit > 0 ? (sale.debtId || "debt_" + body.saleId) : null;
          if (debtId && !SAFE_ID.test(debtId)) throw error("Référence de dette invalide.");
          const debtPath = debtId ? store + "/debts/" + debtId : null;
          const history = await query(env, store + "/customerReturns", {where:{fieldPath:"saleId",op:"EQUAL",value:{stringValue:body.saleId}},limit:100,transaction});
          if (history.length >= 100) throw error("Historique des retours trop volumineux : vérification paginée nécessaire.","resource-exhausted");
          const duplicatePaths = [
            store + "/supplierReturns/" + body.returnId,
            store + "/customerCredits/" + body.returnId,
            store + "/payments/" + body.returnId,
            store + "/sales/" + body.returnId,
            store + "/purchases/" + body.returnId,
            store + "/expenses/" + body.returnId
          ];
          const duplicateDocs = await Promise.all(duplicatePaths.map(path=>get(env,path,transaction)));
          if (duplicateDocs.some(Boolean)) throw error("Identifiant de retour déjà utilisé dans une autre opération financière.", "already-exists");
          const paymentHistory = debtId ? await query(env, root + "/payments", {
            where:[{fieldPath:"organizationId",op:"EQUAL",value:{stringValue:orgId}},{fieldPath:"debtId",op:"EQUAL",value:{stringValue:debtId}}],
            limit:100,transaction,allDescendants:true
          }) : [];
          if (paymentHistory.length >= 100) throw error("Historique des paiements trop volumineux : vérification paginée nécessaire.","resource-exhausted");
          const [productDoc,debtDoc,movementDoc,ledgerDoc,creditDoc] = await Promise.all([
            get(env,productPath,transaction), debtPath ? get(env,debtPath,transaction) : Promise.resolve(null),
            get(env,movementPath,transaction), get(env,ledgerPath,transaction),
            body.method === "Avoir client" ? get(env,store + "/customerCredits/return_" + body.returnId,transaction) : Promise.resolve(null)
          ]);
          const data = d => d && d.fields ? decodeFields(d.fields) : {};
          const priorReturn=data(returnDoc), idem=data(idemDoc), movement=data(movementDoc), ledger=data(ledgerDoc);
          if (returnDoc || idemDoc || movementDoc || ledgerDoc) {
            const expectedOperation = priorReturn.refundAmount > 0
              ? (body.method === "Avoir client" ? "customer_return_credit" : "customer_return_refund")
              : "customer_return_debt_reduction";
            const expectedAmount = priorReturn.refundAmount > 0 ? priorReturn.refundAmount : priorReturn.debtReductionAmount;
            const credit = data(creditDoc);
            if (!returnDoc || !idemDoc || idem.returnId !== body.returnId || idem.signature !== signature ||
                priorReturn.signature !== signature || priorReturn.saleId !== body.saleId || priorReturn.quantity !== qty ||
                priorReturn.method !== body.method || !movementDoc || movement.movementType !== "customer_return" ||
                movement.operationId !== body.returnId || movement.organizationId !== orgId || movement.storeId !== storeId ||
                movement.productId !== sale.productId || movement.quantityDelta !== qty || !ledgerDoc ||
                ledger.operationType !== expectedOperation || ledger.operationId !== body.returnId ||
                ledger.amount !== expectedAmount || ledger.grossReturnAmount !== priorReturn.grossReturnAmount ||
                ledger.debtReductionAmount !== priorReturn.debtReductionAmount || ledger.refundAmount !== priorReturn.refundAmount ||
                ledger.method !== body.method || ledger.saleId !== body.saleId ||
                (priorReturn.refundAmount > 0 && body.method === "Avoir client" &&
                  (!creditDoc || credit.type !== "issued" || credit.sourceReturnId !== body.returnId ||
                   credit.clientId !== sale.clientId || credit.amount !== priorReturn.refundAmount)))
              throw error("Retour référencé mais justificatif, avoir, mouvement ou journal financier incomplet.","data-loss");
            committed = true;
            return {ok:true,returnId:body.returnId,refundAmount:priorReturn.refundAmount,
              grossReturnAmount:priorReturn.grossReturnAmount,debtReductionAmount:priorReturn.debtReductionAmount,
              currency:priorReturn.currency,alreadyApplied:true};
          }
          if (!productDoc || !productDoc.fields) throw error("Produit lié à la vente introuvable.");
          const product=data(productDoc);
          if (product.organizationId !== orgId || product.storeId !== storeId ||
              !Number.isFinite(product.quantity) || product.quantity < 0 ||
              Math.abs(product.quantity*100-Math.round(product.quantity*100))>1e-8)
            throw error("Fiche produit ou stock incohérent.");
          let returnedUnits=0, refundedPaid=0, grossReturned=0, priorDebtReductions=0;
          for (const doc of history) {
            const prior=data(doc), gross=prior.grossReturnAmount===undefined?prior.refundAmount:prior.grossReturnAmount;
            const reduction=prior.debtReductionAmount===undefined?0:prior.debtReductionAmount;
            if (prior.organizationId!==orgId || prior.storeId!==storeId || prior.saleId!==body.saleId ||
                !Number.isFinite(prior.quantity) || prior.quantity<=0 || !Number.isSafeInteger(gross) || gross<=0 ||
                !Number.isSafeInteger(prior.refundAmount) || prior.refundAmount<0 ||
                !Number.isSafeInteger(reduction) || reduction<0 || gross!==Math.round(prior.quantity*sale.unitPrice) ||
                prior.refundAmount+reduction!==gross || !["Espèces","Orange Money","Mobile Money","Avoir client"].includes(prior.method) ||
                (prior.date !== undefined && (!validIsoDate(prior.date) || prior.date < (sale.date || prior.date) || prior.date > returnDate)))
              throw error("Historique des retours client incohérent.");
            returnedUnits+=Math.round(prior.quantity*100); refundedPaid+=prior.refundAmount;
            grossReturned+=gross; priorDebtReductions+=reduction;
          }
          if (![returnedUnits,refundedPaid,grossReturned,priorDebtReductions].every(Number.isSafeInteger))
            throw error("Historique des retours dépasse les limites autorisées.");
          const storedQty=sale.returnedQuantity===undefined?0:sale.returnedQuantity;
          const storedRefund=sale.refundedPaidAmount===undefined?0:sale.refundedPaidAmount;
          const storedGross=sale.returnedGrossAmount===undefined?grossReturned:sale.returnedGrossAmount;
          const storedReduction=sale.debtReducedAmount===undefined?priorDebtReductions:sale.debtReducedAmount;
          if (!Number.isFinite(storedQty) || Math.round(storedQty*100)!==returnedUnits ||
              !Number.isSafeInteger(storedRefund) || storedRefund!==refundedPaid ||
              storedGross!==grossReturned || storedReduction!==priorDebtReductions ||
              (sale.returnedAmount!==undefined && sale.returnedAmount!==refundedPaid))
            throw error("Les cumuls de retour de la vente ne correspondent pas aux justificatifs enregistrés. Retour bloqué.");
          if (returnedUnits+qtyUnits>Math.round(sale.quantity*100))
            throw error("La quantité retournée dépasse la quantité vendue restante.");
          const grossReturn=Math.round(qty*sale.unitPrice);
          if (!Number.isSafeInteger(grossReturn)||grossReturn<=0) throw error("Valeur totale du retour invalide.");
          let debtPaid=0, debtReduction=0;
          if (debtId) {
            if (!debtDoc || !debtDoc.fields) throw error("Dette liée à la vente introuvable : retour bloqué.");
            const debt=data(debtDoc);
            if (debt.organizationId!==orgId || debt.storeId!==storeId || debt.saleId!==body.saleId ||
                debt.clientId!==sale.clientId || !Number.isSafeInteger(debt.amount) || debt.amount<=0)
              throw error("Dette liée à la vente incohérente.");
            const ids=new Set(), keys=new Set();
            for (const doc of paymentHistory) {
              const payment=data(doc);
              const path=typeof doc.name==="string"?doc.name.split("/"):[], paymentStore=path.length>=4?path[path.length-3]:null;
              if (payment.organizationId!==orgId || payment.debtId!==debtId || payment.clientId!==debt.clientId ||
                  (payment.debtStoreId||payment.storeId)!==storeId || !SAFE_ID.test(payment.storeId||"") ||
                  payment.storeId!==paymentStore || !SAFE_ID.test(payment.id||"") || ids.has(payment.id) ||
                  !SAFE_ID.test(payment.idempotencyKey||"") || keys.has(payment.idempotencyKey) ||
                  !Number.isSafeInteger(payment.amount)||payment.amount<=0 || !SAFE_ID.test(payment.createdBy||"") ||
                  payment.status==="reversed" || payment.reversedAt!==undefined || payment.reversalId!==undefined)
                throw error("Historique des paiements de la dette invalide : retour bloqué.");
              ids.add(payment.id); keys.add(payment.idempotencyKey); debtPaid+=payment.amount;
            }
            if (!Number.isSafeInteger(debtPaid) || debt.amount!==originalCredit-priorDebtReductions ||
                debtPaid>debt.amount || (debt.paidAmount!==undefined&&debt.paidAmount!==debtPaid) ||
                (debt.remaining!==undefined&&debt.remaining!==debt.amount-debtPaid))
              throw error("Le solde de la dette ne correspond pas à ses paiements et retours précédents.");
            debtReduction=Math.min(grossReturn,debt.amount-debtPaid);
          }
          const refund=grossReturn-debtReduction;
          if (!Number.isSafeInteger(refund)||refund<0||refundedPaid+refund>salePaid+debtPaid)
            throw error("Le remboursement dépasserait les sommes réellement encaissées.");
          const stockUnits=Math.round(product.quantity*100)+qtyUnits;
          if (!Number.isSafeInteger(stockUnits)) throw error("Quantité de stock restaurée invalide.");
          const currency=sale.currency||"GNF";
          if (!["GNF","XOF"].includes(currency)) throw error("Devise de vente non prise en charge.");
          if (body.method==="Avoir client"&&refund>0&&!SAFE_ID.test(sale.clientId||""))
            throw error("Un avoir exige un client identifié sur la vente.");
          if (creditDoc) throw error("Avoir de retour déjà existant sans retour correspondant.","already-exists");
          const writes=[
            {type:"update",path:productPath,fields:fields({quantity:stockUnits/100}),updateMask:["quantity"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
            ...(debtId&&debtReduction>0?[{type:"update",path:debtPath,fields:fields({
              amount:data(debtDoc).amount-debtReduction,paidAmount:debtPaid,
              remaining:data(debtDoc).amount-debtReduction-debtPaid,
              status:data(debtDoc).amount-debtReduction-debtPaid===0?"paid":(debtPaid?"partially_paid":"unpaid")
            }),updateMask:["amount","paidAmount","remaining","status"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}]:[]),
            {type:"update",path:salePath,fields:fields({returnedQuantity:(returnedUnits+qtyUnits)/100,
              returnedAmount:refundedPaid+refund,refundedPaidAmount:refundedPaid+refund,
              returnedGrossAmount:grossReturned+grossReturn,debtReducedAmount:priorDebtReductions+debtReduction}),
              updateMask:["returnedQuantity","returnedAmount","refundedPaidAmount","returnedGrossAmount","debtReducedAmount"],
              transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:returnPath,fields:fields({id:body.returnId,organizationId:orgId,storeId,saleId:body.saleId,
              productId:sale.productId,clientId:sale.clientId||null,quantity:qty,grossReturnAmount:grossReturn,
              debtReductionAmount:debtReduction,refundAmount:refund,currency,method:body.method,
              reason:body.reason.trim(),signature,date:returnDate,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:movementPath,fields:fields({id:"customer_return_"+body.returnId,organizationId:orgId,storeId,
              productId:sale.productId,movementType:"customer_return",operationId:body.returnId,quantityDelta:qty,
              idempotencyKey:"customer_return_"+body.idempotencyKey,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:ledgerPath,fields:fields({id:"customer_return_"+body.returnId,organizationId:orgId,storeId,
              operationType:refund===0?"customer_return_debt_reduction":(body.method==="Avoir client"?"customer_return_credit":"customer_return_refund"),
              operationId:body.returnId,direction:refund===0||body.method==="Avoir client"?"non_cash":"outflow",
              amount:refund>0?refund:debtReduction,grossReturnAmount:grossReturn,debtReductionAmount:debtReduction,
              refundAmount:refund,currency,method:body.method,saleId:body.saleId,clientId:sale.clientId||null,
              createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            ...(body.method==="Avoir client"&&refund>0?[{type:"create",path:store+"/customerCredits/return_"+body.returnId,
              fields:fields({id:"return_"+body.returnId,organizationId:orgId,storeId,clientId:sale.clientId,type:"issued",
                amount:refund,currency,date:returnDate,sourceReturnId:body.returnId,createdBy:access.uid}),
              transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}]:[]),
            {type:"create",path:idemPath,fields:fields({returnId:body.returnId,signature,createdBy:access.uid}),
              transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
          ];
          await commit(env,transaction,writes); committed=true;
          return {ok:true,returnId:body.returnId,grossReturnAmount:grossReturn,debtReductionAmount:debtReduction,
            refundAmount:refund,currency,alreadyApplied:false,creditId:body.method==="Avoir client"&&refund>0?"return_"+body.returnId:null};
        } finally { if(transaction&&!committed){try{await rollback(env,transaction);}catch(_){}} }
      }
    }),
    "customer-credit-apply": Object.freeze({
      action: "payments:create",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isSupportedEnvironment(env)) throw error("Opération financière indisponible pour cet environnement.", "permission-denied");
        if (!access || access.role !== "owner" || access.orgId !== orgId || access.storeId !== storeId || typeof access.uid !== "string")
          throw error("Seul le patron peut appliquer un avoir à une dette.", "permission-denied");
        const body=await bodyOf(request);
        if (!body || Object.keys(body).some(k=>!["debtId","creditId","paymentId","idempotencyKey","amount"].includes(k)) ||
            !SAFE_ID.test(body.debtId||"") || !SAFE_ID.test(body.creditId||"") ||
            !SAFE_ID.test(body.paymentId||"") || !SAFE_ID.test(body.idempotencyKey||"") ||
            !Number.isSafeInteger(body.amount) || body.amount<=0)
          throw error("Références ou montant d’utilisation de l’avoir invalides.","invalid-argument");
        const root="organizations/"+orgId, store=root+"/stores/"+storeId;
        const debtPath=store+"/debts/"+body.debtId, creditPath=store+"/customerCredits/"+body.creditId;
        const paymentPath=store+"/payments/"+body.paymentId, appliedPath=store+"/customerCredits/applied_"+body.paymentId;
        const idemPath=root+"/customerCreditApplicationIdempotency/"+body.idempotencyKey;
        const ledgerPath=root+"/financialLedger/customer_credit_applied_"+body.paymentId;
        const signature=JSON.stringify({orgId,storeId,debtId:body.debtId,creditId:body.creditId,paymentId:body.paymentId,idempotencyKey:body.idempotencyKey,amount:body.amount});
        let transaction=null,committed=false;
        try {
          transaction=await begin(env);
          const [debtDoc,creditDoc,paymentDoc,appliedDoc,idemDoc,ledgerDoc,credits,payments]=await Promise.all([
            get(env,debtPath,transaction),get(env,creditPath,transaction),get(env,paymentPath,transaction),
            get(env,appliedPath,transaction),get(env,idemPath,transaction),get(env,ledgerPath,transaction),
            query(env,store+"/customerCredits",{limit:100,transaction}),
            query(env,store+"/payments",{where:{fieldPath:"debtId",op:"EQUAL",value:{stringValue:body.debtId}},limit:100,transaction})
          ]);
          if(!debtDoc||!creditDoc) throw error("Dette ou avoir introuvable.","not-found");
          const data=d=>d&&d.fields?decodeFields(d.fields):{};
          const debt=data(debtDoc),credit=data(creditDoc),priorPayment=data(paymentDoc),applied=data(appliedDoc),idem=data(idemDoc),ledger=data(ledgerDoc);
          if(debt.organizationId!==orgId||debt.storeId!==storeId||!SAFE_ID.test(debt.clientId||"")||
             credit.organizationId!==orgId||credit.storeId!==storeId||credit.type!=="issued"||
             credit.clientId!==debt.clientId||!Number.isSafeInteger(credit.amount)||credit.amount<=0||
             (credit.currency||"GNF")!==(debt.currency||"GNF"))
            throw error("Cet avoir ne correspond pas au client, au magasin ou à la devise de la dette.");
          if(paymentDoc||appliedDoc||idemDoc||ledgerDoc){
            if(priorPayment.status!=="posted"||priorPayment.method!=="Avoir client"||priorPayment.organizationId!==orgId||
               priorPayment.storeId!==storeId||priorPayment.debtId!==body.debtId||priorPayment.clientId!==debt.clientId||
               priorPayment.amount!==body.amount||applied.type!=="applied"||applied.organizationId!==orgId||
               applied.storeId!==storeId||applied.sourceCreditId!==body.creditId||applied.paymentId!==body.paymentId||
               applied.amount!==body.amount||(applied.currency||"GNF")!==(debt.currency||"GNF")||
               idem.signature!==signature||ledger.operationType!=="customer_credit_applied"||
               ledger.direction!=="non_cash"||ledger.amount!==body.amount||ledger.method!=="Avoir client"||
               ledger.debtId!==body.debtId||ledger.clientId!==debt.clientId)
              throw error("Utilisation d’avoir référencée mais historique incomplet ou incohérent.","data-loss");
            return {ok:true,paymentId:body.paymentId,amount:body.amount,method:"Avoir client",alreadyApplied:true};
          }
          if(debt.clientId!==credit.clientId||!Number.isSafeInteger(debt.amount)||debt.amount<=0)
            throw error("Dette client invalide.");
          if(credits.length>=100) throw error("Historique des avoirs trop volumineux : vérification paginée nécessaire.","resource-exhausted");
          let issued=0,consumed=0,selectedAvailable=0;
          for(const doc of credits){
            const item=data(doc);
            if(item.clientId!==debt.clientId) continue;
            if(item.organizationId!==orgId||item.storeId!==storeId||!Number.isSafeInteger(item.amount)||item.amount<=0||
               (item.currency||"GNF")!==(debt.currency||"GNF")||!["issued","applied"].includes(item.type))
              throw error("Historique des avoirs client incohérent.");
            if(item.type==="issued"){issued+=item.amount;if(doc.name&&doc.name.endsWith("/"+body.creditId))selectedAvailable+=item.amount;}
            else {consumed+=item.amount;if(item.sourceCreditId===body.creditId)selectedAvailable-=item.amount;}
            if(!Number.isSafeInteger(issued)||!Number.isSafeInteger(consumed)||consumed>issued)
              throw error("Solde des avoirs client incohérent.");
          }
          if(selectedAvailable<body.amount||issued-consumed<body.amount)
            throw error("Le montant dépasse le solde disponible de cet avoir.");
          if(payments.length>=100) throw error("Historique des règlements trop volumineux : vérification paginée nécessaire.","resource-exhausted");
          let paid=0;
          for(const doc of payments){
            const item=data(doc);
            if(item.organizationId!==orgId||item.storeId!==storeId||item.debtId!==body.debtId||
               !Number.isSafeInteger(item.amount)||item.amount<=0||item.status==="reversed")
              throw error("Historique des règlements de dette incohérent.");
            paid+=item.amount;
            if(!Number.isSafeInteger(paid)||paid>debt.amount) throw error("Les règlements dépassent la dette.");
          }
          if((debt.paidAmount!==undefined&&debt.paidAmount!==paid)||
             (debt.remaining!==undefined&&debt.remaining!==debt.amount-paid)||body.amount>debt.amount-paid)
            throw error("Le solde de la dette ne permet pas cette utilisation d’avoir.");
          const paidAfter=paid+body.amount,remaining=debt.amount-paidAfter;
          const date=clock();
          if(!(date instanceof Date)||!Number.isFinite(date.getTime())) throw error("Horloge serveur indisponible.");
          await commit(env,transaction,[
            {type:"create",path:paymentPath,fields:fields({id:body.paymentId,organizationId:orgId,storeId,debtId:body.debtId,
              clientId:debt.clientId,amount:body.amount,method:"Avoir client",status:"posted",idempotencyKey:body.idempotencyKey,createdBy:access.uid}),
              transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:appliedPath,fields:fields({id:"applied_"+body.paymentId,organizationId:orgId,storeId,
              clientId:debt.clientId,type:"applied",amount:body.amount,currency:debt.currency||"GNF",sourceCreditId:body.creditId,
              debtId:body.debtId,paymentId:body.paymentId,createdBy:access.uid,date:date.toISOString().slice(0,10)}),
              transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:idemPath,fields:fields({signature,paymentId:body.paymentId,creditId:body.creditId,debtId:body.debtId}),
              transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:ledgerPath,fields:fields({id:"customer_credit_applied_"+body.paymentId,organizationId:orgId,storeId,
              operationType:"customer_credit_applied",operationId:body.paymentId,direction:"non_cash",amount:body.amount,
              currency:debt.currency||"GNF",method:"Avoir client",debtId:body.debtId,clientId:debt.clientId,createdBy:access.uid}),
              transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"update",path:debtPath,fields:fields({paidAmount:paidAfter,remaining,status:remaining===0?"paid":"partially_paid"}),
              updateMask:["paidAmount","remaining","status"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}
          ]);
          committed=true;
          return {ok:true,paymentId:body.paymentId,amount:body.amount,method:"Avoir client",alreadyApplied:false};
        } finally {if(transaction&&!committed){try{await rollback(env,transaction);}catch(_){}}}
      }
    })

  });
}
