import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Create a stock transfer in the isolated TEST Worker.
 * Source stock is not deducted until dispatch; the transfer and idempotency
 * marker are created atomically after owner and destination checks.
 */
import {
  authenticateFirebaseRequest, beginFirestoreTransaction,
  commitFirestoreTransaction, getFirestoreDocumentInTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const qtyOk=v=>typeof v==="number"&&Number.isFinite(v)&&v>0&&
  Number.isSafeInteger(Math.round(v*100))&&Math.abs(v*100-Math.round(v*100))<1e-8;
const nonNegativeQty=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&
  Number.isSafeInteger(Math.round(v*100))&&Math.abs(v*100-Math.round(v*100))<1e-8;
const units=v=>Math.round(v*100);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{
  "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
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

export function createComptivaStockTransferHandler(deps={}) {
  const auth=deps.authenticate||authenticateFirebaseRequest;
  const authorize=deps.authorize||((env,principal,orgId,storeId)=>
    createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"transfers:create"}));
  const begin=deps.begin||beginFirestoreTransaction,getTx=deps.getTx||getFirestoreDocumentInTransaction;
  const commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
  return async function handle(request,env){
    if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))
      return json({error:"Service TEST indisponible."},503);
    const url=new URL(request.url),orgId=url.searchParams.get("orgId"),fromStoreId=url.searchParams.get("fromStoreId");
    let body;
    try{const raw=await request.text();if(raw.length>8000)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}
    catch(_){return json({error:"Format invalide."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||
      Object.keys(body).some(k=>!["transferId","idempotencyKey","toStoreId","productId","quantity"].includes(k)))
      return json({error:"Données de transfert invalides."},400);
    const {transferId,idempotencyKey,toStoreId,productId,quantity}=body;
    if(!safeId(orgId)||!safeId(fromStoreId)||!safeId(transferId)||!safeId(idempotencyKey)||
      !safeId(toStoreId)||!safeId(productId)||fromStoreId===toStoreId||!qtyOk(quantity))
      return json({error:"Données de transfert invalides."},400);
    let principal,access;
    try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}
    catch(_){return json({error:"Authentification requise."},401);}
    try{access=await authorize(env,principal,orgId,fromStoreId);}
    catch(_){return json({error:"Accès au magasin source refusé."},403);}
    if(!access||access.role!=="owner"||access.uid!==principal.uid)
      return json({error:"Seul le patron peut créer un transfert."},403);
    const root="organizations/"+orgId,transferPath=root+"/transfers/"+transferId;
    const destPath=root+"/stores/"+toStoreId,productPath=root+"/stores/"+fromStoreId+"/products/"+productId;
    const idemPath=root+"/transferIdempotency/"+idempotencyKey;
    let tx=null,done=false;
    try{
      tx=await begin(env);
      const [existing,destination,idem,productDoc]=await Promise.all([
        getTx(env,transferPath,tx),getTx(env,destPath,tx),getTx(env,idemPath,tx),getTx(env,productPath,tx)
      ]);
      if(existing||idem)return json({error:"Ce transfert ou sa clé d’idempotence existe déjà."},409);
      const dest=decode(destination),product=decode(productDoc);
      if(!dest||dest.status!=="active")return json({error:"Magasin destinataire introuvable ou inactif."},409);
      if(!product||product.organizationId!==orgId||product.storeId!==fromStoreId||
        (product.productId&&product.productId!==productId)||!nonNegativeQty(product.quantity))
        return json({error:"Fiche produit source invalide."},409);
      if(units(product.quantity)<units(quantity))return json({error:"Stock source insuffisant."},409);
      const snapshot={...product};delete snapshot.quantity;delete snapshot.createdAt;delete snapshot.updatedAt;
      await commit(env,tx,[
        {type:"create",path:transferPath,fields:{
          id:encode(transferId),idempotencyKey:encode(idempotencyKey),organizationId:encode(orgId),
          fromStoreId:encode(fromStoreId),toStoreId:encode(toStoreId),productId:encode(productId),
          productSnapshot:encode(snapshot),quantity:encode(quantity),accountedQuantity:encode(0),
          acceptedQuantity:encode(0),refusedQuantity:encode(0),damagedQuantity:encode(0),
          status:encode("pending_dispatch"),createdBy:encode(access.uid)
        },transforms:["createdAt","updatedAt"].map(fieldPath=>({fieldPath,setToServerValue:"REQUEST_TIME"}))},
        {type:"create",path:idemPath,fields:{transferId:encode(transferId),fromStoreId:encode(fromStoreId),
          toStoreId:encode(toStoreId),productId:encode(productId),createdBy:encode(access.uid)},
          transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      done=true;return json({ok:true,status:"pending_dispatch"},201);
    }catch(_){return json({error:"Création du transfert impossible pour le moment."},500);}
    finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
  };
}
export const handleComptivaCreateStockTransfer=createComptivaStockTransferHandler();
