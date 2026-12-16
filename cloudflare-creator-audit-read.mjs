/**
 * Creator-only audit log reads through the isolated COMPTIVA Worker.
 * No client-supplied identity or Firestore path is trusted.
 */
import { authenticateFirebaseRequest, firestoreCollectionQuery } from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";
const json = (data, status=200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" }
});
const decode = doc => doc && doc.fields ? decodeFields(doc.fields) : null;
const isCreator = p => !!p && !!p.claims && p.claims.sub === p.uid &&
  (p.uid === CREATOR_UID || (p.claims.email_verified === true &&
   String(p.claims.email || "").trim().toLowerCase() === CREATOR_EMAIL));

export function createComptivaCreatorAuditReadHandler(deps={}) {
  const authenticate = deps.authenticate || authenticateFirebaseRequest;
  const query = deps.query || firestoreCollectionQuery;
  return async function handle(request, env) {
    if (request.method !== "GET") return json({error:"Méthode non autorisée."},405);
    if (!isSupportedComptivaEnvironment(env)) return json({error:"Service d’audit indisponible pour cet environnement."},503);
    let principal;
    try { principal = await authenticate(request, env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({error:"Authentification requise."},401); }
    if (!isCreator(principal)) return json({error:"Réservé au compte Créateur COMPTIVA."},403);
    try {
      const docs = await query(env,"creatorAuditLog",{
        orderBy:[{fieldPath:"createdAt",direction:"DESCENDING"}],limit:100
      });
      const entries = docs.map(doc => {
        const data = decode(doc) || {};
        const millis = Number.isFinite(data.createdAt) ? data.createdAt : null;
        const action = data.action || "";
        return {
          id:doc.name ? String(doc.name).split("/").pop() : "",
          action,
          actionLabel: action === "merchant_subscription_manually_activated"
            ? "Abonnement activé manuellement"
            : action === "merchant_payment_manually_confirmed_and_subscription_activated"
              ? "Paiement confirmé et abonnement activé"
              : action || "Action Créateur",
          merchantUid:data.merchantUid || "",
          paymentMethod:data.paymentMethod || "",
          paymentReference:data.paymentReference || data.reference || "",
          verificationNote:data.verificationNote || data.reviewNote || "",
          actorUid:data.actorUid || data.reviewedBy || "",
          createdAt:millis ? new Date(millis).toISOString() : null
        };
      });
      return json({ok:true,entries});
    } catch (_) {
      return json({error:"Historique d’audit indisponible pour le moment."},503);
    }
  };
}
export const handleComptivaGetCreatorAuditLog = createComptivaCreatorAuditReadHandler();
