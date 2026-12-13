import { authenticateFirebaseRequest, beginFirestoreTransaction, getFirestoreDocumentInTransaction, commitFirestoreTransaction, rollbackFirestoreTransaction } from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
const safeId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export function createComptivaMarkNotificationReadHandler(deps={}){
 const auth=deps.authenticate||((request,env)=>authenticateFirebaseRequest(request,env.FIREBASE_PROJECT_ID));
 const begin=deps.begin||beginFirestoreTransaction,get=deps.get||getFirestoreDocumentInTransaction,commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
 return async function handle(request,env){
  if(request.method!=="POST")return json({error:"Méthode non autorisée."},405);
  if(env?.COMPTIVA_ENVIRONMENT!=="test"||env?.FIREBASE_PROJECT_ID!=="comptiva-test")return json({error:"Service de notifications indisponible pour cet environnement."},503);
  let body;try{const raw=await request.text();if(raw.length>1024)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}catch(_){return json({error:"Format invalide."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(key=>key!=="notificationId")||!safeId(body.notificationId))return json({error:"Identifiant de notification invalide."},400);
  let principal;try{principal=await auth(request,env);}catch(_){return json({error:"Authentification requise."},401);}
  if(!principal||!safeId(principal.uid)||!principal.claims||principal.claims.sub!==principal.uid)return json({error:"Authentification requise."},401);
  const path="userNotifications/"+principal.uid+"/items/"+body.notificationId;let tx=null,done=false;
  try{tx=await begin(env);const doc=await get(env,path,tx);const current=doc?.fields?decodeFields(doc.fields):null;if(!current)return json({error:"Notification introuvable."},404);
   if(current.status==="read"){await rollback(env,tx);done=true;return json({ok:true,alreadyRead:true});}
   await commit(env,tx,[{type:"update",path,fields:{status:{stringValue:"read"}},updateMask:["status"],transforms:[{fieldPath:"readAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}]);done=true;return json({ok:true,alreadyRead:false});
  }catch(_){return json({error:"Mise à jour de la notification impossible."},500);}finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaMarkNotificationRead=createComptivaMarkNotificationReadHandler();
