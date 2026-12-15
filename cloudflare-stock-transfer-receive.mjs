import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Receive a stock transfer in the isolated TEST Worker.
 * Mirrors Firebase receiveStockTransfer with partial receipts, exact
 * accounting, idempotency, and stock ledger verification.
 */
import {
 authenticateFirebaseRequest, beginFirestoreTransaction,
 commitFirestoreTransaction, getFirestoreDocumentInTransaction,
 rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";
const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const qtyOk=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&Number.isSafeInteger(Math.round(v*100))&&Math.abs(v*100-Math.round(v*100))<1e-8;
const units=v=>Math.round(v*100), fromUnits=v=>v/100;
const encode=v=>{
 if(v===null)return {nullValue:null};
 if(typeof v==="string")return {stringValue:v};
 if(typeof v==="boolean")return {booleanValue:v};
 if(typeof v==="number")return Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v};
 if(Array.isArray(v))return {arrayValue:{values:v.map(encode)}};
 if(v&&typeof v==="object")return {mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,encode(x)]))}};
 return {nullValue:null};
};
const decode=doc=>doc&&doc.fields?decodeFields(doc.fields):null;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export function createComptivaStockTransferReceiveHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest;
 const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"transfers:receive"}));
 const begin=deps.begin||beginFirestoreTransaction,getTx=deps.getTx||getFirestoreDocumentInTransaction;
 const commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
 return async function handle(request,env) {
  if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  const url=new URL(request.url),orgId=url.searchParams.get("orgId"),toStoreId=url.searchParams.get("toStoreId");
  let body;try{const raw=await request.text();if(raw.length>6000)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}catch(_){return json({error:"Format invalide."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["transferId","idempotencyKey","acceptedQuantity","refusedQuantity","damagedQuantity"].includes(k)))return json({error:"Répartition des quantités invalide."},400);
  const {transferId,idempotencyKey,acceptedQuantity,refusedQuantity=0,damagedQuantity=0}=body;
  if(!safeId(orgId)||!safeId(toStoreId)||!safeId(transferId)||!safeId(idempotencyKey)||!qtyOk(acceptedQuantity)||!qtyOk(refusedQuantity)||!qtyOk(damagedQuantity))return json({error:"Référence ou répartition invalide."},400);
  const a=units(acceptedQuantity),r=units(refusedQuantity),d=units(damagedQuantity),total=a+r+d;
  if(total<=0||!Number.isSafeInteger(total))return json({error:"Répartition des quantités invalide."},400);
  let principal,access;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  try{access=await authorize(env,principal,orgId,toStoreId);}catch(_){return json({error:"Accès au magasin destinataire refusé."},403);}
  if(!access||access.uid!==principal.uid)return json({error:"Accès au magasin destinataire refusé."},403);
  const root="organizations/"+orgId,transferPath=root+"/transfers/"+transferId;
  let tx=null,done=false;
  try {
   tx=await begin(env);
   const transferDoc=await getTx(env,transferPath,tx),first=decode(transferDoc);
   if(!first)return json({error:"Transfert introuvable."},404);
   if(first.toStoreId!==toStoreId)return json({error:"Accès à ce transfert refusé."},403);
   if(!safeId(first.fromStoreId)||!safeId(first.productId)||first.fromStoreId===toStoreId)return json({error:"Transfert invalide."},409);
   const receiptPath=root+"/transferReceipts/"+idempotencyKey;
   const movementPath=root+"/stockMovements/receipt_"+idempotencyKey;
   const productPath=root+"/stores/"+toStoreId+"/products/"+first.productId;
   const sourceProductPath=root+"/stores/"+first.fromStoreId+"/products/"+first.productId;
   const [trDoc,productDoc,receiptDoc,movementDoc,sourceDoc]=await Promise.all([
    getTx(env,transferPath,tx),getTx(env,productPath,tx),getTx(env,receiptPath,tx),getTx(env,movementPath,tx),getTx(env,sourceProductPath,tx)
   ]);
   const current=decode(trDoc),product=decode(productDoc),receipt=decode(receiptDoc),movement=decode(movementDoc),sourceProduct=decode(sourceDoc);
   if(!current)return json({error:"Transfert introuvable."},404);
   if(receipt){
    const same=receipt.organizationId===orgId&&receipt.transferId===transferId&&receipt.toStoreId===current.toStoreId&&receipt.acceptedQuantity===fromUnits(a)&&receipt.refusedQuantity===fromUnits(r)&&receipt.damagedQuantity===fromUnits(d);
    if(!same)return json({error:"Cette clé de réception a déjà servi pour une autre opération."},409);
    if(a>0){
     if(!movement||movement.organizationId!==orgId||movement.storeId!==current.toStoreId||movement.productId!==current.productId||movement.movementType!=="transfer_receipt"||movement.operationId!==idempotencyKey||movement.quantityDelta!==fromUnits(a)||movement.idempotencyKey!=="receipt_"+idempotencyKey)return json({error:"Réception enregistrée sans mouvement de stock conforme."},409);
    }else if(movement)return json({error:"Mouvement de stock inattendu pour cette réception."},409);
    return json({ok:true});
   }
   if(movement)return json({error:"Mouvement de stock déjà appliqué sans reçu correspondant."},409);
   if(product&& (product.organizationId!==orgId||product.storeId!==toStoreId||(product.productId&&product.productId!==current.productId)||!qtyOk(product.quantity)))return json({error:"Fiche produit destinataire invalide."},409);
   const base=current.productSnapshot||sourceProduct;
   if(!product&&a>0&&(!base||base.organizationId!==orgId||base.storeId!==current.fromStoreId||(base.productId&&base.productId!==current.productId)))return json({error:"Fiche produit source indisponible pour créer le produit destinataire."},404);
   const target=qtyOk(current.quantity)?units(current.quantity):-1;
   const accounted=qtyOk(current.accountedQuantity??0)?units(current.accountedQuantity??0):-1;
   const accepted=qtyOk(current.acceptedQuantity??0)?units(current.acceptedQuantity??0):-1;
   const refused=qtyOk(current.refusedQuantity??0)?units(current.refusedQuantity??0):-1;
   const damaged=qtyOk(current.damagedQuantity??0)?units(current.damagedQuantity??0):-1;
   if(!["in_transit","partially_received"].includes(current.status)||current.organizationId!==orgId||current.toStoreId!==toStoreId||current.fromStoreId!==first.fromStoreId||current.productId!==first.productId||target<=0||accounted<0||accepted<0||refused<0||damaged<0||accounted!==accepted+refused+damaged||total>target-accounted)return json({error:"Réception incompatible avec le transfert ou son historique."},409);
   const acceptedTotal=accepted+a,refusedTotal=refused+r,damagedTotal=damaged+d,accountedTotal=accounted+total;
   const status=accountedTotal<target?"partially_received":(acceptedTotal===0&&damagedTotal===0?"refused":(refusedTotal+damagedTotal>0?"received_with_issues":"received"));
   const ops=[{type:"create",path:receiptPath,fields:{
    id:encode(idempotencyKey),idempotencyKey:encode(idempotencyKey),organizationId:encode(orgId),transferId:encode(transferId),
    fromStoreId:encode(current.fromStoreId),toStoreId:encode(current.toStoreId),storeId:encode(current.toStoreId),
    productId:encode(current.productId),quantity:encode(fromUnits(total)),acceptedQuantity:encode(fromUnits(a)),
    refusedQuantity:encode(fromUnits(r)),damagedQuantity:encode(fromUnits(d)),receivedBy:encode(access.uid)
   },transforms:[{fieldPath:"receivedAt",setToServerValue:"REQUEST_TIME"}]}];
   if(a>0){
    if(product)ops.push({type:"update",path:productPath,fields:{quantity:encode(fromUnits(units(product.quantity)+a))},updateMask:["quantity"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
    else {
     const newProduct={...base,organizationId:orgId,storeId:toStoreId,productId:current.productId,quantity:fromUnits(a)};
     ops.push({type:"create",path:productPath,fields:Object.fromEntries(Object.entries(newProduct).filter(([k])=>!["createdAt","updatedAt"].includes(k)).map(([k,v])=>[k,encode(v)])),transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
    }
    ops.push({type:"create",path:movementPath,fields:{id:encode("receipt_"+idempotencyKey),organizationId:encode(orgId),storeId:encode(toStoreId),productId:encode(current.productId),movementType:encode("transfer_receipt"),operationId:encode(idempotencyKey),quantityDelta:encode(fromUnits(a)),idempotencyKey:encode("receipt_"+idempotencyKey),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
   }
   ops.push({type:"update",path:transferPath,fields:{accountedQuantity:encode(fromUnits(accountedTotal)),acceptedQuantity:encode(fromUnits(acceptedTotal)),refusedQuantity:encode(fromUnits(refusedTotal)),damagedQuantity:encode(fromUnits(damagedTotal)),status:encode(status)},updateMask:["accountedQuantity","acceptedQuantity","refusedQuantity","damagedQuantity","status"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
   await commit(env,tx,ops);done=true;return json({ok:true});
  }catch(_){return json({error:"Réception impossible pour le moment."},500);}
  finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaReceiveStockTransfer=createComptivaStockTransferReceiveHandler();
