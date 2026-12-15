import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Supplier order creation migrated to the isolated TEST Worker.
 * Owner-only, validates each product inside the same Firestore transaction,
 * and atomically creates the order, idempotency record and creation event.
 */
import {
  authenticateFirebaseRequest, beginFirestoreTransaction,
  commitFirestoreTransaction, getFirestoreDocumentInTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const safeId = v => typeof v==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const qtyOk = v => typeof v==="number" && Number.isFinite(v) && v>0 &&
  Number.isSafeInteger(Math.round(v*100)) && Math.abs(v*100-Math.round(v*100))<1e-8;
const nonNegativeQty = v => typeof v==="number" && Number.isFinite(v) && v>=0 &&
  Number.isSafeInteger(Math.round(v*100)) && Math.abs(v*100-Math.round(v*100))<1e-8;
const posInt = v => Number.isSafeInteger(v) && v>0;
const json = (data,status=200) => new Response(JSON.stringify(data),{
  status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}
});
const str = v => ({stringValue:String(v??"")});
const dbl = v => ({doubleValue:v});
const integer = v => ({integerValue:String(v)});
const map = fields => ({mapValue:{fields}});
const decode = doc => doc&&doc.fields?decodeFields(doc.fields):null;

export function createComptivaSupplierOrderHandler(deps={}) {
  const auth=deps.authenticate||authenticateFirebaseRequest;
  const authorize=deps.authorize||( (env,principal,orgId,storeId) =>
    createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"purchases:create"}) );
  const begin=deps.begin||beginFirestoreTransaction;
  const getTx=deps.getTx||getFirestoreDocumentInTransaction;
  const commit=deps.commit||commitFirestoreTransaction;
  const rollback=deps.rollback||rollbackFirestoreTransaction;

  return async function handle(request,env) {
    if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))
      return json({error:"Service TEST indisponible."},503);
    const url=new URL(request.url),orgId=url.searchParams.get("orgId"),storeId=url.searchParams.get("storeId");
    if(!safeId(orgId)||!safeId(storeId)) return json({error:"Organisation ou magasin invalide."},400);
    let body;
    try{const raw=await request.text();if(raw.length>16000)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}
    catch(_){return json({error:"Format invalide."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||
       Object.keys(body).some(k=>!["orderId","idempotencyKey","supplierName","supplierPhone","notes","lines"].includes(k)))
      return json({error:"Informations de commande fournisseur invalides."},400);
    const {orderId,idempotencyKey}=body;
    const supplierName=typeof body.supplierName==="string"?body.supplierName.trim():"";
    const supplierPhone=body.supplierPhone===undefined?"":body.supplierPhone;
    const notes=body.notes===undefined?"":body.notes;
    if(!safeId(orderId)||!safeId(idempotencyKey)||!supplierName||supplierName.length>120||
       typeof supplierPhone!=="string"||supplierPhone.length>30||typeof notes!=="string"||notes.length>1000||
       !Array.isArray(body.lines)||body.lines.length<1||body.lines.length>50)
      return json({error:"Informations de commande fournisseur invalides."},400);
    const seen=new Set(),lines=[];
    for(const line of body.lines){
      if(!line||!safeId(line.productId)||!qtyOk(line.quantity)||!posInt(line.unitCost)||seen.has(line.productId))
        return json({error:"Chaque ligne doit avoir un produit unique, une quantité positive et un coût unitaire entier."},400);
      seen.add(line.productId);lines.push({productId:line.productId,quantity:line.quantity,unitCost:line.unitCost});
    }
    let principal,access;
    try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}
    catch(_){return json({error:"Authentification requise."},401);}
    try{access=await authorize(env,principal,orgId,storeId);}
    catch(_){return json({error:"Accès au magasin refusé."},403);}
    if(!access||access.role!=="owner"||access.uid!==principal.uid)
      return json({error:"Seul le patron peut créer une commande fournisseur."},403);

    const orderPath="organizations/"+orgId+"/orders/"+orderId;
    const idemPath="organizations/"+orgId+"/supplierOrderIdempotency/"+idempotencyKey;
    let tx=null,done=false;
    try{
      tx=await begin(env);
      const [existing,idem,...products]=await Promise.all([
        getTx(env,orderPath,tx),getTx(env,idemPath,tx),
        ...lines.map(line=>getTx(env,"organizations/"+orgId+"/stores/"+storeId+"/products/"+line.productId,tx))
      ]);
      if(existing||idem) return json({error:"Cette commande ou sa clé existe déjà."},409);
      const safeLines=[];
      for(let i=0;i<lines.length;i++){
        const product=decode(products[i]),line=lines[i];
        if(!product||product.organizationId!==orgId||product.storeId!==storeId||
           product.productId&&product.productId!==line.productId||
           !nonNegativeQty(product.quantity))
          return json({error:"Une fiche produit ne correspond pas au magasin choisi."},409);
        safeLines.push(map({
          productId:str(line.productId),quantity:dbl(line.quantity),unitCost:integer(line.unitCost),
          productName:str(typeof product.name==="string"?product.name:line.productId),
          receivedQuantity:dbl(0)
        }));
      }
      const fields={
        id:str(orderId),workflowType:str("supplier_order"),organizationId:str(orgId),storeId:str(storeId),
        supplierName:str(supplierName),supplierPhone:str(supplierPhone.trim()),notes:str(notes.trim()),
        lines:{arrayValue:{values:safeLines}},status:str("submitted"),createdBy:str(access.uid)
      };
      await commit(env,tx,[
        {type:"create",path:orderPath,fields,transforms:["createdAt","updatedAt"].map(fieldPath=>({fieldPath,setToServerValue:"REQUEST_TIME"}))},
        {type:"create",path:idemPath,fields:{orderId:str(orderId),createdBy:str(access.uid)},
          transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
        {type:"create",path:orderPath+"/transitions/created",fields:{
          transitionId:str("created"),fromStatus:str("draft"),toStatus:str("submitted"),
          updatedBy:str(access.uid),reason:str("")
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      done=true;
      return json({ok:true,orderId,status:"submitted"},201);
    }catch(_){return json({error:"Création de la commande fournisseur impossible pour le moment."},500);}
    finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
  };
}

export const handleComptivaCreateSupplierOrder=createComptivaSupplierOrderHandler();
