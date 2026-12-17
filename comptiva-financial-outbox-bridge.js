import { createFinancialOutbox } from "./comptiva-financial-outbox.mjs";

window.comptivaFinancialOutboxReady = Promise.resolve().then(() => {
  if (!window.localStorage || typeof window.comptivaWorkerRequest !== "function") {
    throw new Error("FILE_FINANCIERE_INDISPONIBLE");
  }
  const outbox = createFinancialOutbox({
    storage: window.localStorage,
    send: async operation => {
      try {
        const result = await window.comptivaWorkerRequest("/api/financial/entry", {
          method: "POST",
          body: operation
        });
        return { status: result && result.alreadyApplied ? 200 : 201, result };
      } catch (error) {
        if (Number.isInteger(error && error.status)) return { status: error.status };
        throw error;
      }
    }
  });
  window.comptivaFinancialOutbox = outbox;
  return outbox;
});
