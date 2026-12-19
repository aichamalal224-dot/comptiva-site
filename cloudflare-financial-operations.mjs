/**
 * Server-side financial operations for the isolated COMPTIVA TEST Worker.
 * Every mutation uses a Firestore read-write transaction; browser input never
 * supplies identity, role, owner UID, or a Firestore path.
 */
import {
  beginFirestoreTransaction, getFirestoreDocumentInTransaction,
  commitFirestoreTransaction, rollbackFirestoreTransaction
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
      typeof date !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date) ||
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
  });
}
