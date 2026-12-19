/**
 * Public payment destination settings for the isolated COMPTIVA TEST Worker.
 * Only beneficiary labels and receiving numbers are returned; provider secrets,
 * credentials and payment confirmation data are never exposed here.
 */
const BILLING_PRICES = Object.freeze({ GNF: 75000, XOF: 5000 });
const PROVIDERS = Object.freeze([
  { id: "orange_money", method: "Orange Money", numberKey: "COMPTIVA_ORANGE_MONEY_NUMBER", nameKey: "COMPTIVA_ORANGE_MONEY_NAME" },
  { id: "mtn_momo", method: "MTN MoMo", numberKey: "COMPTIVA_MTN_MONEY_NUMBER", nameKey: "COMPTIVA_MTN_MONEY_NAME" }
]);

function clean(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validPhone(value) {
  return /^[+0-9][0-9 ()-]{5,23}$/.test(value) && value.replace(/\D/g, "").length >= 6;
}

export function createComptivaPaymentConfigHandler() {
  return async function handle(request, env) {
    if (request.method !== "GET") {
      return new Response(JSON.stringify({ error: "Méthode non autorisée." }), {
        status: 405,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    if (!env || env.COMPTIVA_ENVIRONMENT !== "test" || env.FIREBASE_PROJECT_ID !== "comptiva-test") {
      return new Response(JSON.stringify({ error: "Configuration de paiement TEST indisponible." }), {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    const providers = PROVIDERS.map(provider => {
      const number = clean(env[provider.numberKey], 30);
      const name = clean(env[provider.nameKey], 80);
      const configured = Boolean(number && name && validPhone(number));
      return {
        id: provider.id,
        method: provider.method,
        configured,
        number: configured ? number : null,
        beneficiaryName: configured ? name : null
      };
    });
    return new Response(JSON.stringify({
      ok: true,
      environment: "test",
      currency: "GNF",
      amount: BILLING_PRICES.GNF,
      prices: BILLING_PRICES,
      supportedCurrencies: Object.keys(BILLING_PRICES),
      durationDays: 30,
      manualVerificationRequired: true,
      automaticActivation: false,
      providers
    }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  };
}

export const handleComptivaPaymentConfig = createComptivaPaymentConfigHandler();
