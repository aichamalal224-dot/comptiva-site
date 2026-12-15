import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Seller view of active patron tasks on the isolated COMPTIVA TEST Worker.
 * Mirrors getSellerPatronTasks: validates membership, every assigned active
 * store, organization state, and the patron's server-side subscription.
 */
import {
  authenticateFirebaseRequest,
  firestoreDocumentRequest,
  firestoreCollectionQuery
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";
const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const json = (data,status=200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" }
});
const decode = doc => doc && doc.fields ? decodeFields(doc.fields) : null;
const isCreator = p => !!p && !!p.claims && p.claims.sub === p.uid &&
  (p.uid === CREATOR_UID || (p.claims.email_verified === true &&
   String(p.claims.email || "").trim().toLowerCase() === CREATOR_EMAIL));
const envOk = isSupportedComptivaEnvironment;
const activeAt = (sub, now) =>
  (sub.status === "trial" && Number.isFinite(sub.trialEnd) && sub.trialEnd > now) ||
  (["active","paid"].includes(sub.status) && Number.isFinite(sub.paidUntil) && sub.paidUntil > now);

export function createComptivaSellerTasksHandler(deps={}) {
  const auth = deps.authenticate || ((request,env) => authenticateFirebaseRequest(request,env.FIREBASE_PROJECT_ID));
  const read = deps.readDocument || (async (env,path) => decode(await firestoreDocumentRequest(env,path,{method:"GET"})));
  const query = deps.query || firestoreCollectionQuery;
  const now = deps.now || (() => Date.now());

  return async function handle(request,env) {
    if (request.method !== "GET" || !envOk(env)) return json({error:"Service TEST indisponible."},503);
    const url = new URL(request.url);
    const orgId = url.searchParams.get("orgId");
    if (!safeId(orgId)) return json({error:"Organisation invalide."},400);
    let principal;
    try { principal = await auth(request,env); }
    catch (_) { return json({error:"Authentification requise."},401); }
    if (isCreator(principal)) return json({error:"Accès réservé à un vendeur actif."},403);

    try {
      const org = await read(env,"organizations/"+orgId);
      if (!org || org.status !== "active") return json({error:"Organisation inactive."},403);
      const member = await read(env,"organizations/"+orgId+"/members/"+principal.uid);
      if (!member || member.uid !== principal.uid || member.role !== "seller" ||
          member.status !== "active" || member.organizationId && member.organizationId !== orgId ||
          !Array.isArray(member.storeIds) || !member.storeIds.some(safeId)) {
        return json({error:"Adhésion vendeur inactive."},403);
      }
      const storeIds = [...new Set(member.storeIds.filter(safeId))];
      const stores = await Promise.all(storeIds.map(id => read(env,"organizations/"+orgId+"/stores/"+id)));
      const activeStoreIds = new Set(storeIds.filter((id,index) => stores[index] && stores[index].status === "active"));
      if (!activeStoreIds.size) return json({error:"Aucun magasin affecté et actif pour ce vendeur."},403);

      const ownerUid = org.ownerUid;
      if (!safeId(ownerUid)) return json({error:"Organisation invalide."},403);
      const subscription = await read(env,"merchantSubscriptions/"+ownerUid);
      if (!subscription || !activeAt(subscription,now())) return json({error:"Abonnement du patron inactif."},403);

      // Match actorFor's per-store authorization: every active assigned store
      // must independently have an active membership with store:read.
      for (const storeId of activeStoreIds) {
        const storeMember = await read(env,"organizations/"+orgId+"/members/"+principal.uid);
        if (!storeMember || storeMember.uid !== principal.uid || storeMember.role !== "seller" ||
            storeMember.status !== "active" || !Array.isArray(storeMember.storeIds) ||
            !storeMember.storeIds.includes(storeId) || !Array.isArray(storeMember.permissions) ||
            !storeMember.permissions.includes("store:read")) {
          return json({error:"Accès à un magasin affecté refusé."},403);
        }
      }

      const docs = await query(env,"organizations/"+orgId+"/orders",{
        where:{fieldPath:"assignedSellerUid",op:"EQUAL",value:{stringValue:principal.uid}},
        limit:100
      });
      const orders = docs.map(doc => {
        const id = String(doc.name || "").split("/").pop();
        const order = decode(doc) || {};
        if (!safeId(id) || order.workflowType !== "patron_task" || !activeStoreIds.has(order.storeId)) return null;
        return {id,storeId:order.storeId,title:order.title || "",description:order.description || "",
          status:order.status || "unknown",
          createdAt:Number.isFinite(order.createdAt) ? new Date(order.createdAt).toISOString() : null};
      }).filter(Boolean).filter(order => !["completed","cancelled","refused"].includes(order.status));
      return json({ordersTruncated:docs.length===100,orders});
    } catch (_) {
      return json({error:"Lecture des commandes impossible."},500);
    }
  };
}

export const handleComptivaGetSellerPatronTasks = createComptivaSellerTasksHandler();
