/**
 * Server-side financial operations for the isolated COMPTIVA TEST Worker.
 * Every mutation uses a Firestore read-write transaction; browser input never
 * supplies identity, role, owner UID, or a Firestore path.
 */
import {
  beginFirestoreTransaction, getFirestoreDocumentInTransaction,
  commitFirestoreTransaction, rollbackFirestoreTransaction, firestoreCollectionQuery
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isComptivaFirebaseEnvironment } from "./cloudflare-environment.mjs";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const METHODS = new Set(["Espèces", "Orange Money", "Mobile Money", "Autre"]);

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
  const isTest = deps.isTestEnvironment || isComptivaFirebaseEnvironment;
  const query = deps.query || firestoreCollectionQuery;
  return Object.freeze({
    "expense-record": Object.freeze({
      action: "expenses:create",
      execute: async ({ request, env, orgId, storeId, access }) => {
        if (!isTest(env)) throw error("Opération financière indisponible hors TEST.", "permission-denied");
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
        if (!isTest(env)) throw error("Opération financière indisponible hors TEST.", "permission-denied");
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
              sale.saleType !== "credit" || sale.paidAmount !== 0 || sale.cancelledAt ||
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
            }, limit: 100, transaction, allDescendants: true })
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
        if (!isTest(env)) throw error("Opération financière indisponible hors TEST.", "permission-denied");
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
          if(purchase.organizationId!==orgId||purchase.storeId!==storeId||purchase.id!==body.purchaseId||
             !SAFE_ID.test(purchase.productId||"")||typeof purchase.quantity!=="number"||!Number.isFinite(purchase.quantity)||purchase.quantity<=0||
             !Number.isSafeInteger(Math.round(purchase.quantity*100))||!Number.isSafeInteger(purchase.unitPrice)||purchase.unitPrice<=0||
             !Number.isSafeInteger(purchase.amount)||purchase.amount!==Math.round(purchase.quantity*purchase.unitPrice)||
             (purchase.currency!==undefined&&!["GNF","XOF"].includes(purchase.currency)))
            throw error("Pièce d’achat incohérente : quantité, devise ou montant total non concordant.");
          const paid=purchase.paidAmount===undefined?
            (["Espèces","Orange Money","Mobile Money"].includes(purchase.method)?purchase.amount:0):purchase.paidAmount;
          if(!Number.isSafeInteger(paid)||paid<=0||paid>purchase.amount) throw error("Aucun montant payé vérifiable sur cette pièce d’achat.");
          if(history.length>=100) throw error("Historique des retours fournisseur trop volumineux : vérification paginée nécessaire.","resource-exhausted");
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
               row.currency!==(purchase.currency||"GNF")||seen.has(id)) throw error("Historique des retours fournisseur incohérent.");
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
            {type:"create",path:returnPath,fields:fields({id:body.returnId,organizationId:orgId,storeId,purchaseId:body.purchaseId,productId:purchase.productId,supplierName:purchase.supplier||"",quantity:body.quantity,refundAmount:refund,currency:purchase.currency||"GNF",method:body.method,reason:body.reason.trim(),createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:movementPath,fields:fields({id:"supplier_return_"+body.returnId,organizationId:orgId,storeId,productId:purchase.productId,movementType:"supplier_return",operationId:body.returnId,quantityDelta:-body.quantity,idempotencyKey:"supplier_return_"+body.idempotencyKey,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:ledgerPath,fields:fields({id:"supplier_return_"+body.returnId,organizationId:orgId,storeId,operationType:"supplier_return",operationId:body.returnId,direction:"inflow",amount:refund,currency:purchase.currency||"GNF",method:body.method,purchaseId:body.purchaseId,supplierName:purchase.supplier||"",idempotencyKey:body.idempotencyKey,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
            {type:"create",path:idemPath,fields:fields({returnId:body.returnId,signature,purchaseId:body.purchaseId,createdBy:access.uid}),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
          ]);
          committed=true;
          return {ok:true,returnId:body.returnId,refundAmount:refund,currency:purchase.currency||"GNF",alreadyApplied:false};
        } finally { if(transaction&&!committed){try{await rollback(env,transaction);}catch(_){}} }
      }
    })

  });
}
