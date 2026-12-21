/**
 * Public payment destination settings for an isolated COMPTIVA environment.
 * Only beneficiary labels and receiving numbers are returned; provider secrets,
 * credentials and payment confirmation data are never exposed here.
 */
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const PROVIDERS = Object.freeze([
  {
    id: "orange_money", method: "Orange Money",
    GNF: { numberKey: "COMPTIVA_ORANGE_MONEY_NUMBER", nameKey: "COMPTIVA_ORANGE_MONEY_NAME" },
    XOF: { numberKey: "COMPTIVA_ORANGE_MONEY_XOF_NUMBER", nameKey: "COMPTIVA_ORANGE_MONEY_XOF_NAME" }
  },
  {
    id: "mtn_momo", method: "MTN MoMo",
    GNF: { numberKey: "COMPTIVA_MTN_MONEY_NUMBER", nameKey: "COMPTIVA_MTN_MONEY_NAME" },
    XOF: { numberKey: "COMPTIVA_MTN_MONEY_XOF_NUMBER", nameKey: "COMPTIVA_MTN_MONEY_XOF_NAME" }
  }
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
    if (!isSupportedComptivaEnvironment(env)) {
      return new Response(JSON.stringify({ error: "Configuration de paiement indisponible pour cet environnement." }), {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    const providers = PROVIDERS.map(provider => {
      const accounts = {};
      for (const currency of ["GNF", "XOF"]) {
        const keys = provider[currency];
        const number = clean(env[keys.numberKey], 30);
        const name = clean(env[keys.nameKey], 80);
        const configured = Boolean(number && name && validPhone(number));
        accounts[currency] = {
          configured,
          number: configured ? number : null,
          beneficiaryName: configured ? name : null
        };
      }
      // Keep the legacy top-level fields as GNF aliases for existing Creator tools.
      return {
        id: provider.id,
        method: provider.method,
        configured: accounts.GNF.configured,
        number: accounts.GNF.number,
        beneficiaryName: accounts.GNF.beneficiaryName,
        accounts
      };
    });
    return new Response(JSON.stringify({
      ok: true,
      environment: env.COMPTIVA_ENVIRONMENT,
      currency: "GNF",
      amount: 75000,
      prices: { GNF: 75000, XOF: 5000 },
      supportedCurrencies: ["GNF", "XOF"],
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
