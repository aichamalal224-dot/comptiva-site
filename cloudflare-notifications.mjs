/**
 * Mark one recipient-owned notification as read.
 * Notifications are server-created; clients can never mutate notification documents directly.
 */
import {
  authenticateFirebaseRequest,
  beginFirestoreTransaction,
  getFirestoreDocumentInTransaction,
  commitFirestoreTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";
const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const isCreator = principal => !!principal && !!principal.claims
  && principal.claims.sub === principal.uid
  && (principal.uid === CREATOR_UID
    || (principal.claims.email_verified === true
      && String(principal.claims.email || "").trim().toLowerCase() === CREATOR_EMAIL));
const json = (data, status=200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" }
});

export function createComptivaMarkNotificationReadHandler(deps={}) {
  const auth = deps.authenticate || ((request,env) => authenticateFirebaseRequest(request,env.FIREBASE_PROJECT_ID));
  const begin = deps.begin || beginFirestoreTransaction;
  const get = deps.get || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;

  return async function handle(request,env) {
    if(request.method!=="POST") return json({error:"Méthode non autorisée."},405);
    if(!isSupportedComptivaEnvironment(env)) return json({error:"Service de notifications indisponible pour cet environnement."},503);
    let body;
    try {
      const raw=await request.text();
      if(raw.length>1024) return json({error:"Demande trop volumineuse."},413);
      body=JSON.parse(raw);
    } catch(_) { return json({error:"Format invalide."},400); }
    if(!body || typeof body!=="object" || Array.isArray(body) ||
       Object.keys(body).some(key=>key!=="notificationId") || !safeId(body.notificationId)) {
      return json({error:"Identifiant de notification invalide."},400);
    }
    let principal;
    try { principal=await auth(request,env); }
    catch(_) { return json({error:"Authentification requise."},401); }
    if(!principal || !safeId(principal.uid) || !principal.claims || principal.claims.sub!==principal.uid) {
      return json({error:"Authentification requise."},401);
    }

    const notificationOwnerUid=isCreator(principal)?CREATOR_UID:principal.uid;
    const path="userNotifications/"+notificationOwnerUid+"/items/"+body.notificationId;
    let tx=null,committed=false;
    try {
      tx=await begin(env);
      const document=await get(env,path,tx);
      const current=document?.fields?decodeFields(document.fields):null;
      if(!current) return json({error:"Notification introuvable."},404);
      if(current.status==="read") {
        await rollback(env,tx);
        committed=true;
        return json({ok:true,alreadyRead:true},200);
      }
      await commit(env,tx,[{
        type:"update",path,fields:{status:{stringValue:"read"}},
        updateMask:["status"],
        transforms:[
          {fieldPath:"readAt",setToServerValue:"REQUEST_TIME"},
          {fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}
        ]
      }]);
      committed=true;
      return json({ok:true,alreadyRead:false},200);
    } catch(_) {
      return json({error:"Mise à jour de la notification impossible."},500);
    } finally {
      if(tx&&!committed) try{await rollback(env,tx);}catch(_){}
    }
  };
}

export const handleComptivaMarkNotificationRead=createComptivaMarkNotificationReadHandler();
