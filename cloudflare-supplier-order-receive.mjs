import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Supplier order receiving on the isolated TEST Worker.
 * Stock, purchase rows, stock movements, receipt, idempotency and audit event
 * are committed atomically. Exact replays are acknowledged without restocking.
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
const fromUnits=v=>v/100;
const positiveInt=v=>Number.isSafeInteger(v)&&v>0;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{
  "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const str=v=>({stringValue:String(v??"")});
const dbl=v=>({doubleValue:v});
const integer=v=>({integerValue:String(v)});
const map=fields=>({mapValue:{fields}});
const array=values=>({arrayValue:{values}});
const decode=doc=>doc&&doc.fields?decodeFields(doc.fields):null;

export function createComptivaSupplierReceiptHandler(deps={}) {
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
    try{const raw=await request.text();if(raw.length>16000)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}
    catch(_){return json({error:"Format invalide."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||
      Object.keys(body).some(k=>!["orderId","receiptId","idempotencyKey","receivedLines","method"].includes(k)))
      return json({error:"Données de réception fournisseur invalides."},400);
    const {orderId,receiptId,idempotencyKey}=body;
    const method=body.method===undefined?"Crédit fournisseur":body.method;
    if(!safeId(orderId)||!safeId(receiptId)||!safeId(idempotencyKey)||
      !Array.isArray(body.receivedLines)||body.receivedLines.length<1||body.receivedLines.length>50||
      !["Espèces","Orange Money","Mobile Money","Crédit fournisseur","Autre"].includes(method))
      return json({error:"Données de réception fournisseur invalides."},400);
    const seen=new Set(),incoming=[];
    for(const line of body.receivedLines){
      if(!line||typeof line!=="object"||Array.isArray(line)||
        Object.keys(line).some(k=>!["productId","quantity"].includes(k))||
        !safeId(line.productId)||!qtyOk(line.quantity)||seen.has(line.productId))
        return json({error:"Quantités reçues invalides ou dupliquées."},400);
      seen.add(line.productId);incoming.push({productId:line.productId,quantity:line.quantity});
    }
    let principal,access;
    try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}
    catch(_){return json({error:"Authentification requise."},401);}
    try{access=await authorize(env,principal,orgId,storeId);}
    catch(_){return json({error:"Accès au magasin refusé."},403);}
    if(!access||access.role!=="owner"||access.uid!==principal.uid)
      return json({error:"Seul le patron peut confirmer une réception fournisseur."},403);

    const root="organizations/"+orgId;
    const orderPath=root+"/orders/"+orderId;
    const receiptPath=root+"/supplierOrderReceipts/"+receiptId;
    const idemPath=root+"/supplierOrderReceiptIdempotency/"+idempotencyKey;
    const productPaths=incoming.map(x=>root+"/stores/"+storeId+"/products/"+x.productId);
    const movementPaths=incoming.map(x=>root+"/stockMovements/supplier_receipt_"+receiptId+"_"+x.productId);
    const purchasePaths=incoming.map(x=>"organizations/"+orgId+"/stores/"+storeId+"/purchases/supplier_"+receiptId+"_"+x.productId);
    let tx=null,done=false;
    try{
      tx=await begin(env);
      const [orderDoc,receiptDoc,idemDoc,...productDocs]=await Promise.all([
        getTx(env,orderPath,tx),getTx(env,receiptPath,tx),getTx(env,idemPath,tx),
        ...productPaths.map(path=>getTx(env,path,tx))
      ]);
      if(!orderDoc)return json({error:"Commande fournisseur introuvable."},404);
      if(receiptDoc||idemDoc){
        const prior=decode(receiptDoc)||{},priorIdem=decode(idemDoc)||{};
        const priorLines=Array.isArray(prior.receivedLines)?prior.receivedLines.map(x=>({productId:x.productId,quantity:x.quantity})).sort((a,b)=>a.productId.localeCompare(b.productId)):[];
        const requested=[...incoming].sort((a,b)=>a.productId.localeCompare(b.productId));
        const same=priorLines.length===requested.length&&priorLines.every((x,i)=>x.productId===requested[i].productId&&units(x.quantity)===units(requested[i].quantity));
        const order=decode(orderDoc)||{};
        if(receiptDoc&&idemDoc&&prior.organizationId===orgId&&prior.storeId===storeId&&prior.orderId===orderId&&
          priorIdem.orderId===orderId&&priorIdem.receiptId===receiptId&&same&&order.workflowType==="supplier_order"&&order.organizationId===orgId&&order.storeId===storeId){
          return json({ok:true,status:order.status,receiptId,alreadyApplied:true});
        }
        return json({error:"Cette référence ou cette clé de réception a déjà servi pour une autre opération."},409);
      }
      const order=decode(orderDoc)||{};
      if(order.workflowType!=="supplier_order"||order.organizationId!==orgId||order.storeId!==storeId||
        !["supplier_accepted","partially_received"].includes(order.status)||!Array.isArray(order.lines))
        return json({error:"La commande doit être acceptée avant toute réception."},409);
      const lineIndex=new Map(order.lines.map((line,index)=>[line.productId,{line,index}]));
      const nextLines=order.lines.map(line=>({...line}));
      const writes=[],allApplied=[];
      for(let i=0;i<incoming.length;i++){
        const item=incoming[i],entry=lineIndex.get(item.productId),product=decode(productDocs[i])||{};
        if(!entry||!productDocs[i])return json({error:"Produit absent de la commande ou du magasin."},409);
        const line=entry.line;
        if(product.organizationId!==orgId||product.storeId!==storeId||
          (product.productId&&product.productId!==item.productId)||!nonNegativeQty(product.quantity)||
          !nonNegativeQty(line.quantity)||!nonNegativeQty(line.receivedQuantity??0)||
          !positiveInt(line.unitCost)||units(line.receivedQuantity??0)+units(item.quantity)>units(line.quantity))
          return json({error:"Quantité reçue supérieure au restant ou fiche produit invalide."},409);
        const amount=Math.round(item.quantity*line.unitCost);
        if(!positiveInt(amount))return json({error:"Montant de réception invalide."},409);
        nextLines[entry.index].receivedQuantity=fromUnits(units(line.receivedQuantity??0)+units(item.quantity));
        allApplied.push({item,line,product,amount});
      }
      const complete=nextLines.every(line=>nonNegativeQty(line.quantity)&&
        units(line.receivedQuantity??0)>=units(line.quantity));
      for(let i=0;i<allApplied.length;i++){
        const {item,line,product,amount}=allApplied[i];
        writes.push({type:"update",path:productPaths[i],fields:{quantity:dbl(fromUnits(units(product.quantity)+units(item.quantity)))},updateMask:["quantity"],
          transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
        writes.push({type:"create",path:movementPaths[i],fields:{
          id:str("supplier_receipt_"+receiptId+"_"+item.productId),organizationId:str(orgId),storeId:str(storeId),
          productId:str(item.productId),movementType:str("supplier_receipt"),operationId:str(receiptId),
          quantityDelta:dbl(item.quantity),idempotencyKey:str("supplier_receipt_"+idempotencyKey),createdBy:str(access.uid)
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
        writes.push({type:"create",path:purchasePaths[i],fields:{
          id:str("supplier_"+receiptId+"_"+item.productId),organizationId:str(orgId),storeId:str(storeId),
          item:str(line.productName||product.name||item.productId),supplier:str(order.supplierName||""),
          productId:str(item.productId),quantity:dbl(item.quantity),unitPrice:integer(line.unitCost),
          amount:integer(amount),method:str(method),date:str(new Date().toISOString().slice(0,10)),
          supplierOrderId:str(orderId),supplierReceiptId:str(receiptId),createdBy:str(access.uid)
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
      }
      const status=complete?"received":"partially_received";
      writes.push({type:"update",path:orderPath,fields:{
        lines:array(nextLines.map(line=>map({
          productId:str(line.productId),quantity:dbl(line.quantity),unitCost:integer(line.unitCost),
          productName:str(line.productName||line.productId),receivedQuantity:dbl(line.receivedQuantity??0)
        }))),status:str(status),lastReceiptId:str(receiptId)
      },updateMask:["lines","status","lastReceiptId"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
      writes.push({type:"create",path:receiptPath,fields:{
        id:str(receiptId),orderId:str(orderId),organizationId:str(orgId),storeId:str(storeId),
        receivedLines:array(incoming.map(x=>map({productId:str(x.productId),quantity:dbl(x.quantity)}))),
        createdBy:str(access.uid)
      },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
      writes.push({type:"create",path:idemPath,fields:{receiptId:str(receiptId),orderId:str(orderId)},
        transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
      const eventId="receipt_"+receiptId;
      writes.push({type:"create",path:orderPath+"/transitions/"+eventId,fields:{
        transitionId:str(eventId),fromStatus:str(order.status),toStatus:str(status),
        reason:str("Réception fournisseur enregistrée"),updatedBy:str(access.uid)
      },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
      await commit(env,tx,writes);
      done=true;
      return json({ok:true,status,receiptId,alreadyApplied:false});
    }catch(_){return json({error:"Réception fournisseur impossible pour le moment. Aucune confirmation ne doit être affichée."},500);}
    finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
  };
}

export const handleComptivaReceiveSupplierOrder=createComptivaSupplierReceiptHandler();
