import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Transition a patron task in the isolated TEST Worker.
 * Enforces the same owner cancellation / assigned-seller state machine as Firebase.
 */
import { authenticateFirebaseRequest,firestoreDocumentRequest,beginFirestoreTransaction,commitFirestoreTransaction,getFirestoreDocumentInTransaction,rollbackFirestoreTransaction } from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer,decodeFields } from "./cloudflare-authorization.mjs";
const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const encode=v=>{if(v===null)return{nullValue:null};if(typeof v==="string")return{stringValue:v};if(typeof v==="boolean")return{booleanValue:v};if(typeof v==="number")return Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v};return{nullValue:null};};
const decode=doc=>doc&&doc.fields?decodeFields(doc.fields):null;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export function createComptivaPatronTaskTransitionHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest,read=deps.read||firestoreDocumentRequest;
 const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"store:read"}));
 const begin=deps.begin||beginFirestoreTransaction,getTx=deps.getTx||getFirestoreDocumentInTransaction;
 const commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
 return async function handle(request,env){
  if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  const url=new URL(request.url),orgId=url.searchParams.get("orgId");let b;
  try{const raw=await request.text();if(raw.length>5000)return json({error:"Demande trop volumineuse."},413);b=JSON.parse(raw);}catch(_){return json({error:"Format invalide."},400);}
  if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).some(k=>!["orderId","transitionId","idempotencyKey","status","reason"].includes(k)))return json({error:"Transition de commande invalide."},400);
  const {orderId,transitionId,idempotencyKey,status,reason=""}=b;
  if(!safeId(orgId)||!safeId(orderId)||!safeId(transitionId)||!safeId(idempotencyKey)||!["accepted","refused","in_progress","completed","cancelled"].includes(status)||typeof reason!=="string"||reason.length>500||(status==="cancelled"&&reason.trim().length<3)||(status==="refused"&&reason.trim().length<3))return json({error:"Transition invalide ou motif obligatoire."},400);
  let principal;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  let initial;try{initial=decode(await read(env,"organizations/"+orgId+"/orders/"+orderId));}catch(_){return json({error:"Commande introuvable."},404);}
  if(!initial)return json({error:"Commande introuvable."},404);
  if(initial.workflowType!=="patron_task"||!safeId(initial.storeId))return json({error:"Cette commande ne correspond pas à une tâche patron-vendeur."},409);
  let actor;try{actor=await authorize(env,principal,orgId,initial.storeId);}catch(_){return json({error:"Accès au magasin refusé."},403);}
  if(!actor||actor.uid!==principal.uid)return json({error:"Accès au magasin refusé."},403);
  const root="organizations/"+orgId,orderPath=root+"/orders/"+orderId,eventPath=orderPath+"/transitions/"+transitionId,idemPath=root+"/orderIdempotency/"+idempotencyKey,memberPath=root+"/members/"+actor.uid,storePath=root+"/stores/"+initial.storeId;
  let tx=null,done=false;
  try{
   tx=await begin(env);
   const [orderDoc,eventDoc,idemDoc,memberDoc,storeDoc]=await Promise.all([getTx(env,orderPath,tx),getTx(env,eventPath,tx),getTx(env,idemPath,tx),getTx(env,memberPath,tx),getTx(env,storePath,tx)]);
   const order=decode(orderDoc),member=decode(memberDoc),store=decode(storeDoc);
   if(!order)return json({error:"Commande introuvable."},404);
   if(eventDoc||idemDoc)return json({error:"Cette transition a déjà été traitée."},409);
   if(order.workflowType!=="patron_task"||order.organizationId!==orgId||order.storeId!==initial.storeId||order.id!==orderId||!["assigned","accepted","refused","in_progress"].includes(order.status))return json({error:"État de commande invalide ou déjà clôturé."},409);
   const owner=actor.uid===actor.ownerUid;
   const seller=!!member&&member.uid===actor.uid&&(!member.organizationId||member.organizationId===orgId)&&member.role==="seller"&&member.status==="active"&&Array.isArray(member.storeIds)&&member.storeIds.includes(order.storeId)&&Array.isArray(member.permissions)&&member.permissions.includes("store:read");
   if(!store||store.status!=="active")return json({error:"Magasin inactif."},409);
   if(!owner&&!seller)return json({error:"Adhésion active requise."},403);
   if(owner){if(status!=="cancelled"||["completed","cancelled"].includes(order.status))return json({error:"Le patron peut uniquement annuler une tâche encore ouverte."},403);}
   else{
    if(order.assignedSellerUid!==actor.uid)return json({error:"Cette tâche ne vous est pas attribuée."},403);
    const allowed=(order.status==="assigned"&&["accepted","refused"].includes(status))||(order.status==="accepted"&&status==="in_progress")||(order.status==="in_progress"&&status==="completed");
    if(!allowed)return json({error:"Cette étape ne suit pas le statut actuel de la commande."},409);
   }
   const fields={id:encode(transitionId),idempotencyKey:encode(idempotencyKey),orderId:encode(orderId),organizationId:encode(orgId),storeId:encode(order.storeId),fromStatus:encode(order.status),toStatus:encode(status),reason:encode(reason.trim()),updatedBy:encode(actor.uid)};
   const eventTransforms=[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}];
   const idemFields={orderId:encode(orderId),transitionId:encode(transitionId),createdBy:encode(actor.uid)};
   const orderFields={status:encode(status),updatedBy:encode(actor.uid),lastTransitionId:encode(transitionId)};
   if(status==="refused")orderFields.refusalReason=encode(reason.trim());
   if(status==="completed"){} 
   if(status==="cancelled"){orderFields.cancellationReason=encode(reason.trim());}
   const orderTransforms=[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}];
   if(status==="completed")orderTransforms.push({fieldPath:"completedAt",setToServerValue:"REQUEST_TIME"});
   if(status==="cancelled")orderTransforms.push({fieldPath:"cancelledAt",setToServerValue:"REQUEST_TIME"});
   await commit(env,tx,[
    {type:"create",path:eventPath,fields,transforms:eventTransforms},
    {type:"create",path:idemPath,fields:idemFields,transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
    {type:"update",path:orderPath,fields:orderFields,updateMask:Object.keys(orderFields),transforms:orderTransforms}
   ]);
   done=true;return json({ok:true,orderId,status});
  }catch(_){return json({error:"Transition de commande impossible pour le moment."},500);}
  finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaTransitionPatronTask=createComptivaPatronTaskTransitionHandler();
