import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Supplier order status transitions on the isolated TEST Worker.
 * Owner-only, validates current state, and atomically writes status, audit
 * transition and idempotency record.
 */
import {
  authenticateFirebaseRequest, beginFirestoreTransaction,
  commitFirestoreTransaction, getFirestoreDocumentInTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{
  "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const str=v=>({stringValue:String(v??"")});
const decode=doc=>doc&&doc.fields?decodeFields(doc.fields):null;

export function createComptivaSupplierTransitionHandler(deps={}) {
  const auth=deps.authenticate||authenticateFirebaseRequest;
  const authorize=deps.authorize||((env,principal,orgId,storeId)=>
    createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"purchases:create"}));
  const begin=deps.begin||beginFirestoreTransaction;
  const getTx=deps.getTx||getFirestoreDocumentInTransaction;
  const commit=deps.commit||commitFirestoreTransaction;
  const rollback=deps.rollback||rollbackFirestoreTransaction;

  return async function handle(request,env) {
    if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))
      return json({error:"Service TEST indisponible."},503);
    const url=new URL(request.url),orgId=url.searchParams.get("orgId"),storeId=url.searchParams.get("storeId");
    if(!safeId(orgId)||!safeId(storeId))return json({error:"Organisation ou magasin invalide."},400);
    let body;
    try{const raw=await request.text();if(raw.length>4096)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}
    catch(_){return json({error:"Format invalide."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||
      Object.keys(body).some(k=>!["orderId","transitionId","idempotencyKey","status","reason"].includes(k)))
      return json({error:"Transition fournisseur invalide."},400);
    const {orderId,transitionId,idempotencyKey,status}=body;
    const reason=body.reason===undefined?"":body.reason;
    if(!safeId(orderId)||!safeId(transitionId)||!safeId(idempotencyKey)||
      !["supplier_accepted","supplier_refused","submitted"].includes(status)||
      typeof reason!=="string"||reason.length>500||(status==="supplier_refused"&&reason.trim().length<3))
      return json({error:"Transition fournisseur invalide ou motif de refus manquant."},400);
    let principal,access;
    try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}
    catch(_){return json({error:"Authentification requise."},401);}
    try{access=await authorize(env,principal,orgId,storeId);}
    catch(_){return json({error:"Accès au magasin refusé."},403);}
    if(!access||access.role!=="owner"||access.uid!==principal.uid)
      return json({error:"Seul le patron peut enregistrer la réponse du fournisseur."},403);

    const orderPath="organizations/"+orgId+"/orders/"+orderId;
    const idemPath="organizations/"+orgId+"/supplierOrderTransitionIdempotency/"+idempotencyKey;
    const eventPath=orderPath+"/transitions/"+transitionId;
    let tx=null,done=false;
    try{
      tx=await begin(env);
      const [orderDoc,idemDoc,eventDoc]=await Promise.all([
        getTx(env,orderPath,tx),getTx(env,idemPath,tx),getTx(env,eventPath,tx)
      ]);
      if(!orderDoc)return json({error:"Commande fournisseur introuvable."},404);
      if(idemDoc||eventDoc)return json({error:"Cette transition a déjà été enregistrée."},409);
      const order=decode(orderDoc)||{};
      if(order.workflowType!=="supplier_order"||order.organizationId!==orgId||order.storeId!==storeId)
        return json({error:"Commande hors de cette organisation ou de ce magasin."},403);
      const allowed=(order.status==="submitted"&&["supplier_accepted","supplier_refused"].includes(status))||
        (order.status==="supplier_refused"&&status==="submitted");
      if(!allowed)return json({error:"Cette transition n’est pas autorisée depuis le statut actuel."},409);
      await commit(env,tx,[
        {type:"update",path:orderPath,fields:{status:str(status),lastTransitionBy:str(access.uid)},updateMask:["status","lastTransitionBy"],
          transforms:["updatedAt","lastTransitionAt"].map(fieldPath=>({fieldPath,setToServerValue:"REQUEST_TIME"}))},
        {type:"create",path:eventPath,fields:{transitionId:str(transitionId),fromStatus:str(order.status),
          toStatus:str(status),reason:str(reason.trim()),updatedBy:str(access.uid),idempotencyKey:str(idempotencyKey)},
          transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
        {type:"create",path:idemPath,fields:{orderId:str(orderId),transitionId:str(transitionId)},
          transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      done=true;
      return json({ok:true,status});
    }catch(_){return json({error:"Transition fournisseur impossible pour le moment."},500);}
    finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
  };
}

export const handleComptivaTransitionSupplierOrder=createComptivaSupplierTransitionHandler();
