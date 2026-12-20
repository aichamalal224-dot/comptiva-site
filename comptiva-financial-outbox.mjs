/**
 * Durable, per-merchant outbox for TEST financial-ledger entries.
 * The caller must persist the local business snapshot before enqueueing and
 * must not sync that snapshot to Firestore while this outbox is non-empty.
 */
const SAFE_UID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_OPERATION = /^[A-Za-z0-9_-]{1,128}$/;
const TYPES = new Set(["purchase", "expense", "sale", "saleReturn", "supplierReturn", "debtPayment", "creditApply"]);

function readQueue(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error("OUTBOX_CORRUPT"); }
  if (!Array.isArray(parsed) || parsed.some(item =>
    !item || typeof item !== "object" || !SAFE_OPERATION.test(item.operationId || "") ||
    !TYPES.has(item.type) || !item.record || typeof item.record !== "object" ||
    Array.isArray(item.record) || item.record.id !== item.operationId ||
    typeof item.signature !== "string" ||
    item.signature !== JSON.stringify({ type: item.type, record: item.record })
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

  const activeFlushes = new Map();

  async function flushQueue(uid, key) {
    let sent = 0;
    const confirmed = [];
    while (true) {
      // Always re-read: an operation may have been enqueued while the previous
      // request was in flight. Never write back a stale snapshot of the queue.
      const queue = readQueue(storage, key);
      if (queue.length === 0) return { sent, remaining: 0, blocked: false, reason: null, confirmed };
      const item = queue[0];
      let response;
      try {
        response = await send({
          operationId: item.operationId,
          type: item.type,
          record: item.record
        });
      } catch (error) {
        return { sent, remaining: readQueue(storage, key).length, blocked: true, reason: "network", error, confirmed };
      }
      const status = Number(response?.status);
      if (!(status === 200 || status === 201)) {
        return {
          sent, remaining: readQueue(storage, key).length, blocked: true,
          reason: status >= 400 && status < 500 ? "rejected" : "server",
          status, confirmed
        };
      }

      if (response?.result && typeof response.result === "object") confirmed.push(response.result);

      // Remove only the exact acknowledged version. If persistence fails, keep
      // the operation for an idempotent retry rather than reporting it as cleared.
      try {
        const latest = readQueue(storage, key);
        const current = latest.find(candidate => candidate.operationId === item.operationId);
        if (current && current.signature === item.signature) {
          storage.setItem(key, JSON.stringify(latest.filter(candidate =>
            !(candidate.operationId === item.operationId && candidate.signature === item.signature)
          )));
        }
      } catch (error) {
        let remaining = null;
        try { remaining = readQueue(storage, key).length; } catch { /* preserve unknown count */ }
        return { sent, remaining, blocked: true, reason: "storage", error };
      }
      sent += 1;
    }
  }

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
    flush(uid) {
      const key = financialOutboxKey(uid);
      const active = activeFlushes.get(uid);
      if (active) return active;
      const task = flushQueue(uid, key).finally(() => {
        if (activeFlushes.get(uid) === task) activeFlushes.delete(uid);
      });
      activeFlushes.set(uid, task);
      return task;
    }
  };
}
