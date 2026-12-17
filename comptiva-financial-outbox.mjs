/**
 * Durable, per-merchant outbox for TEST financial-ledger entries.
 * The caller must persist the local business snapshot before enqueueing and
 * must not sync that snapshot to Firestore while this outbox is non-empty.
 */
const SAFE_UID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_OPERATION = /^[A-Za-z0-9_-]{1,128}$/;
const TYPES = new Set(["purchase", "expense"]);

function readQueue(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error("OUTBOX_CORRUPT"); }
  if (!Array.isArray(parsed) || parsed.some(item =>
    !item || typeof item !== "object" || !SAFE_OPERATION.test(item.operationId || "") ||
    !TYPES.has(item.type) || !item.record || item.record.id !== item.operationId ||
    typeof item.signature !== "string"
  )) throw new Error("OUTBOX_CORRUPT");
  return parsed;
}

export function financialOutboxKey(uid) {
  if (typeof uid !== "string" || !SAFE_UID.test(uid)) throw new Error("OUTBOX_INVALID_UID");
  return "comptiva_financial_outbox_v1_" + uid;
}

export function createFinancialOutbox({ storage, send }) {
  if (!storage || typeof storage.getItem !== "function" ||
      typeof storage.setItem !== "function" || typeof send !== "function")
    throw new Error("OUTBOX_INVALID_DEPENDENCIES");

  return {
    count(uid) {
      return readQueue(storage, financialOutboxKey(uid)).length;
    },
    enqueue(uid, operation) {
      if (!operation || !SAFE_OPERATION.test(operation.operationId || "") ||
          !TYPES.has(operation.type) || !operation.record ||
          operation.record.id !== operation.operationId)
        throw new Error("OUTBOX_INVALID_OPERATION");
      const key = financialOutboxKey(uid);
      const queue = readQueue(storage, key);
      const signature = JSON.stringify({ type: operation.type, record: operation.record });
      const existing = queue.find(item => item.operationId === operation.operationId);
      if (existing) {
        if (existing.signature !== signature) throw new Error("OUTBOX_IDEMPOTENCY_CONFLICT");
        return { queued: false, duplicate: true, count: queue.length };
      }
      const next = [...queue, {
        operationId: operation.operationId,
        type: operation.type,
        record: operation.record,
        signature
      }];
      // Write the complete new queue before reporting success.
      storage.setItem(key, JSON.stringify(next));
      return { queued: true, duplicate: false, count: next.length };
    },
    async flush(uid) {
      const key = financialOutboxKey(uid);
      let queue = readQueue(storage, key);
      let sent = 0;
      for (const item of queue) {
        let response;
        try {
          response = await send({
            operationId: item.operationId,
            type: item.type,
            record: item.record
          });
        } catch (error) {
          return { sent, remaining: queue.length, blocked: true, reason: "network", error };
        }
        const status = Number(response?.status);
        if (!(status === 200 || status === 201)) {
          return {
            sent, remaining: queue.length, blocked: true,
            reason: status >= 400 && status < 500 ? "rejected" : "server",
            status
          };
        }
        // Remove only after the server acknowledges this idempotent operation.
        queue = queue.filter(candidate => candidate.operationId !== item.operationId);
        storage.setItem(key, JSON.stringify(queue));
        sent += 1;
      }
      return { sent, remaining: 0, blocked: false, reason: null };
    }
  };
}
