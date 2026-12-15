import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Dispatch an existing stock transfer in the isolated TEST Worker.
 * Mirrors Firebase dispatchStockTransfer: owner-only, atomic stock deduction,
 * movement ledger and transfer state transition with verified replay.
 */
import {
  authenticateFirebaseRequest, beginFirestoreTransaction,
  commitFirestoreTransaction, getFirestoreDocumentInTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const nonNegativeQty=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&Number.isSafeInteger(Math.round(v*100))&&Math.abs(v*100-Math.round(v*100))<1e-8;
const units=v=>Math.round(v*100);
const encode=v=>v===null?{nullValue:null}:typeof v==="string"?{stringValue:v}:typeof v==="boolean"?{booleanValue:v}:typeof v==="number"?(Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v}):{nullValue:null};
const decode=doc=>doc&&doc.fields?decodeFields(doc.fields):null;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export function createComptivaStockTransferDispatchHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest;
 const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"transfers:create"}));
 const begin=deps.begin||beginFirestoreTransaction,getTx=deps.getTx||getFirestoreDocumentInTransaction;
 const commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
 return async function handle(request,env) {
  if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  const url=new URL(request.url),orgId=url.searchParams.get("orgId"),fromStoreId=url.searchParams.get("fromStoreId");
  let body;try{const raw=await request.text();if(raw.length>4000)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}catch(_){return json({error:"Format invalide."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["transferId","idempotencyKey"].includes(k)))return json({error:"Référence de transfert invalide."},400);
  const {transferId,idempotencyKey}=body;
  if(!safeId(orgId)||!safeId(fromStoreId)||!safeId(transferId)||!safeId(idempotencyKey))return json({error:"Référence de transfert invalide."},400);
  let principal,access;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  try{access=await authorize(env,principal,orgId,fromStoreId);}catch(_){return json({error:"Accès au magasin source refusé."},403);}
  if(!access||access.role!=="owner"||access.uid!==principal.uid)return json({error:"Seul le patron peut expédier un transfert."},403);
  const root="organizations/"+orgId,transferPath=root+"/transfers/"+transferId;
  let tx=null,done=false;
  try{
   tx=await begin(env);
   const first=decode(await getTx(env,transferPath,tx));
   if(!first)return json({error:"Transfert introuvable."},404);
   if(first.fromStoreId!==fromStoreId)return json({error:"Accès à ce transfert refusé."},403);
   if(first.idempotencyKey!==idempotencyKey||first.organizationId!==orgId||!safeId(first.toStoreId)||!safeId(first.productId)||first.fromStoreId===first.toStoreId||!nonNegativeQty(first.quantity)||first.quantity<=0)return json({error:"Transfert invalide ou clé incorrecte."},409);
   const productPath=root+"/stores/"+fromStoreId+"/products/"+first.productId;
   const movementPath=root+"/stockMovements/dispatch_"+transferId;
   const [transferDoc,productDoc,movementDoc]=await Promise.all([getTx(env,transferPath,tx),getTx(env,productPath,tx),getTx(env,movementPath,tx)]);
   const current=decode(transferDoc),product=decode(productDoc),movement=decode(movementDoc);
   if(!current||current.id!==transferId||current.organizationId!==orgId||current.fromStoreId!==first.fromStoreId||current.toStoreId!==first.toStoreId||current.productId!==first.productId||current.idempotencyKey!==idempotencyKey||!nonNegativeQty(current.quantity)||current.quantity<=0)return json({error:"Le transfert a changé ou ne correspond plus à la demande."},409);
   if(current.status==="in_transit"){
    if(!movement||movement.organizationId!==orgId||movement.storeId!==current.fromStoreId||movement.productId!==current.productId||movement.movementType!=="transfer_dispatch"||movement.operationId!==transferId||movement.quantityDelta!==-current.quantity||movement.idempotencyKey!=="dispatch_"+idempotencyKey)return json({error:"Transfert expédié sans mouvement de stock conforme."},409);
    return json({ok:true,status:"in_transit",alreadyApplied:true});
   }
   if(current.status!=="pending_dispatch"||movement)return json({error:"Transfert non expédiable ou mouvement déjà présent."},409);
   if(!product||product.organizationId!==orgId||product.storeId!==current.fromStoreId||(product.productId&&product.productId!==current.productId)||!nonNegativeQty(product.quantity)||units(product.quantity)<units(current.quantity))return json({error:"Stock insuffisant ou fiche produit source invalide."},409);
   await commit(env,tx,[
    {type:"update",path:productPath,fields:{quantity:encode((units(product.quantity)-units(current.quantity))/100)},updateMask:["quantity"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]},
    {type:"create",path:movementPath,fields:{id:encode("dispatch_"+transferId),organizationId:encode(orgId),storeId:encode(current.fromStoreId),productId:encode(current.productId),movementType:encode("transfer_dispatch"),operationId:encode(transferId),quantityDelta:encode(-current.quantity),idempotencyKey:encode("dispatch_"+idempotencyKey),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
    {type:"update",path:transferPath,fields:{status:encode("in_transit"),dispatchedBy:encode(access.uid)},updateMask:["status","dispatchedBy"],transforms:[{fieldPath:"dispatchedAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}
   ]);
   done=true;return json({ok:true,status:"in_transit"});
  }catch(_){return json({error:"Expédition impossible pour le moment."},500);}
  finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaDispatchStockTransfer=createComptivaStockTransferDispatchHandler();
