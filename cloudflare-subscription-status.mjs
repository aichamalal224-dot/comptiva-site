/**
 * Creator-only subscription suspension and safe resumption.
 * Every change is transactional and written to creatorAuditLog.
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
const DAY_MS = 86400000;
function json(data,status){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}})}
function safeId(v){return typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)}
function decode(doc){return doc&&doc.fields?decodeFields(doc.fields):null}
function s(v){return {stringValue:String(v)}}
function ts(v){return {timestampValue:new Date(v).toISOString()}}
function isCreator(p){
 if(!p||!safeId(p.uid)||!p.claims||p.claims.sub!==p.uid)return false;
 const email=typeof p.claims.email==="string"?p.claims.email.trim().toLowerCase():"";
 return p.uid===CREATOR_UID||(p.claims.email_verified===true&&email===CREATOR_EMAIL);
}
function epoch(v){
 if(typeof v==="number"&&Number.isFinite(v))return v;
 if(typeof v==="string"){const n=Date.parse(v);return Number.isFinite(n)?n:0}
 return 0;
}
export function createComptivaSubscriptionStatusHandler(deps={}){
 const authenticate=deps.authenticate||authenticateFirebaseRequest;
 const begin=deps.beginTransaction||beginFirestoreTransaction;
 const get=deps.getDocument||getFirestoreDocumentInTransaction;
 const commit=deps.commitTransaction||commitFirestoreTransaction;
 const rollback=deps.rollbackTransaction||rollbackFirestoreTransaction;
 const now=deps.now||(()=>Date.now());
 const uuid=deps.uuid||(()=>crypto.randomUUID());
 return async function handle(request,env){
  if(request.method!=="POST")return json({error:"Méthode non autorisée."},405);
  if(!isSupportedComptivaEnvironment(env))return json({error:"Service d’abonnement indisponible pour cet environnement."},503);
  let body;
  try{const raw=await request.text();if(raw.length>2048)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw)}catch(_){return json({error:"Format de demande invalide."},400)}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["merchantUid","action","note"].includes(k))||!safeId(body.merchantUid)||!["suspend","resume"].includes(body.action)||typeof body.note!=="string"||!body.note.trim()||body.note.trim().length>500)return json({error:"Commerçant, action et motif obligatoire requis."},400);
  let principal;
  try{principal=await authenticate(request,env.FIREBASE_PROJECT_ID)}catch(_){return json({error:"Authentification requise."},401)}
  if(!isCreator(principal))return json({error:"Réservé au compte Créateur COMPTIVA."},403);
  let transaction=null,committed=false;
  try{
   transaction=await begin(env);
   const [directoryDoc,subDoc]=await Promise.all([
    get(env,"merchantDirectory/"+body.merchantUid,transaction),
    get(env,"merchantSubscriptions/"+body.merchantUid,transaction)
   ]);
   const directory=decode(directoryDoc),current=decode(subDoc);
   if(!directory||directory.uid!==body.merchantUid)return json({error:"Commerçant absent du répertoire sécurisé."},404);
   if(!current||current.uid!==body.merchantUid)return json({error:"Fiche d’abonnement introuvable ou incohérente."},404);
   const nowMs=now();if(!Number.isFinite(nowMs))return json({error:"Horloge serveur indisponible."},500);
   const status=String(current.status||"").toLowerCase();
   let nextStatus,previousStatus=status,restoredFrom="";
   const fields={status:s("")};
   if(body.action==="suspend"){
    if(status==="suspended")return json({error:"Cet abonnement est déjà suspendu."},409);
    if(!["trial","paid","active"].includes(status))return json({error:"Seuls les essais ou abonnements en cours peuvent être suspendus."},409);
    nextStatus="suspended";
    fields.status=s(nextStatus);
    fields.suspendedFromStatus=s(status);
    fields.suspensionNote=s(body.note.trim());
    fields.suspendedBy=s(principal.uid);
   }else{
    if(status!=="suspended")return json({error:"Cet abonnement n’est pas suspendu."},409);
    restoredFrom=String(current.suspendedFromStatus||"");
    if(["paid","active"].includes(restoredFrom)&&epoch(current.paidUntil)>nowMs)nextStatus="paid";
    else if(restoredFrom==="trial"&&epoch(current.trialEnd)>nowMs)nextStatus="trial";
    else nextStatus="expired";
    fields.status=s(nextStatus);
    fields.lastResumptionNote=s(body.note.trim());
    fields.resumedBy=s(principal.uid);
   }
   const auditId=uuid();if(!safeId(auditId))return json({error:"Identifiant d’audit invalide."},500);
   const writes=[{
    type:"update",path:"merchantSubscriptions/"+body.merchantUid,fields,
    updateMask:Object.keys(fields),
    transforms:[{fieldPath:body.action==="suspend"?"suspendedAt":"resumedAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]
   },{
    type:"create",path:"creatorAuditLog/"+auditId,
    fields:{action:s(body.action==="suspend"?"merchant_subscription_suspended":"merchant_subscription_resumed"),merchantUid:s(body.merchantUid),actorUid:s(principal.uid),previousStatus:s(previousStatus),resultingStatus:s(nextStatus),note:s(body.note.trim())},
    transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]
   }];
   await commit(env,transaction,writes);committed=true;
   return json({ok:true,merchantUid:body.merchantUid,status:nextStatus,restoredFrom:restoredFrom||null},200);
  }catch(_){return json({error:"Modification de l’abonnement impossible pour le moment."},500)}
  finally{if(transaction&&!committed){try{await rollback(env,transaction)}catch(_){}}}
 };
}
export const handleComptivaSubscriptionStatus=createComptivaSubscriptionStatusHandler();
