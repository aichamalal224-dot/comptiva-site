import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Record a sale in the isolated TEST Worker.
 * Preserves Firebase sale semantics: atomic stock deduction, sale ledger,
 * optional client/debt creation, payment split and organization idempotency.
 */
import { authenticateFirebaseRequest,beginFirestoreTransaction,commitFirestoreTransaction,getFirestoreDocumentInTransaction,rollbackFirestoreTransaction } from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer,decodeFields } from "./cloudflare-authorization.mjs";

const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const qtyOk=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&Number.isSafeInteger(Math.round(v*100))&&Math.abs(v*100-Math.round(v*100))<1e-8;
const positiveInt=v=>Number.isSafeInteger(v)&&v>0,units=v=>Math.round(v*100),fromUnits=v=>v/100;
const normalizeCurrency=v=>typeof v==="string"&&["GNF","XOF"].includes(v.trim().toUpperCase())?v.trim().toUpperCase():null;
const CURRENCY_MODES={GNF_ONLY:["GNF"],XOF_ONLY:["XOF"],GNF_AND_XOF:["GNF","XOF"]};
const encode=v=>{if(v===null)return{nullValue:null};if(typeof v==="string")return{stringValue:v};if(typeof v==="boolean")return{booleanValue:v};if(typeof v==="number")return Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v};if(Array.isArray(v))return{arrayValue:{values:v.map(encode)}};if(v&&typeof v==="object")return{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,encode(x)]))}};return{nullValue:null};};
const decode=doc=>doc&&doc.fields?decodeFields(doc.fields):null;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export function createComptivaRecordSaleHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest;
 const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"sales:create"}));
 const begin=deps.begin||beginFirestoreTransaction,getTx=deps.getTx||getFirestoreDocumentInTransaction;
 const commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
 return async function handle(request,env){
  if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  const url=new URL(request.url),orgId=url.searchParams.get("orgId"),storeId=url.searchParams.get("storeId");
  let b;try{const raw=await request.text();if(raw.length>9000)return json({error:"Demande trop volumineuse."},413);b=JSON.parse(raw);}catch(_){return json({error:"Format invalide."},400);}
  const allowed=["saleId","idempotencyKey","productId","quantity","method","cashAmount","mobileAmount","clientName","clientPhone","currency"];
  if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).some(k=>!allowed.includes(k)))return json({error:"Informations de vente invalides."},400);
  const {saleId,idempotencyKey,productId,quantity:qty,method,cashAmount=0,mobileAmount=0,clientName="",clientPhone="",currency:requestedCurrency}=b;
  const currency=requestedCurrency===undefined?"GNF":normalizeCurrency(requestedCurrency);
  if(!currency||!safeId(orgId)||!safeId(storeId)||!safeId(saleId)||!safeId(idempotencyKey)||!safeId(productId)||!qtyOk(qty)||qty<=0||
    !["Espèces","Orange Money","Mobile Money","Crédit client","Mixte"].includes(method)||
    !Number.isSafeInteger(cashAmount)||cashAmount<0||!Number.isSafeInteger(mobileAmount)||mobileAmount<0||
    typeof clientName!=="string"||clientName.trim().length>120||typeof clientPhone!=="string"||clientPhone.trim().length>30)return json({error:"Informations de vente invalides."},400);
  let principal,access;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  try{access=await authorize(env,principal,orgId,storeId);}catch(_){return json({error:"Accès au magasin refusé."},403);}
  if(!access||access.uid!==principal.uid)return json({error:"Accès au magasin refusé."},403);
  const storeMode=access.store&&access.store.currencyMode;
  const acceptedCurrencies=storeMode===undefined?["GNF"]:CURRENCY_MODES[storeMode];
  if(!acceptedCurrencies||!Array.isArray(acceptedCurrencies)||
    (access.store?.acceptedCurrencies!==undefined&&JSON.stringify(access.store.acceptedCurrencies)!==JSON.stringify(acceptedCurrencies)))
    return json({error:"Configuration des devises du magasin invalide. Vérification du patron nécessaire."},409);
  if(!acceptedCurrencies.includes(currency))return json({error:"Cette devise n’est pas autorisée pour ce magasin."},409);
  const root="organizations/"+orgId,store=root+"/stores/"+storeId;
  const productPath=store+"/products/"+productId,salePath=store+"/sales/"+saleId,debtPath=store+"/debts/debt_"+saleId;
  const idemPath=root+"/saleIdempotency/"+idempotencyKey,movementPath=root+"/stockMovements/sale_"+saleId,ledgerPath=root+"/financialLedger/sale_"+saleId;
  const qtyUnits=units(qty),signature=JSON.stringify({orgId,storeId,saleId,productId,qtyUnits,method,cashAmount,mobileAmount,clientName:clientName.trim(),clientPhone:clientPhone.trim(),currency});
  const clientId=clientName.trim()?((deps.makeId&&deps.makeId())||crypto.randomUUID().replace(/-/g,"")):null;
  let tx=null,done=false;
  try{
   tx=await begin(env);
   const [productDoc,saleDoc,debtDoc,idemDoc,movementDoc,ledgerDoc]=await Promise.all([getTx(env,productPath,tx),getTx(env,salePath,tx),getTx(env,debtPath,tx),getTx(env,idemPath,tx),getTx(env,movementPath,tx),getTx(env,ledgerPath,tx)]);
   const product=decode(productDoc),sale=decode(saleDoc),debt=decode(debtDoc),idem=decode(idemDoc),movement=decode(movementDoc),ledger=decode(ledgerDoc);
   if(idem||sale||movement||ledger){
    if(idem&&idem.signature===signature&&sale&&movement&&ledger&&ledger.operationType==="sale"&&ledger.operationId===saleId&&ledger.amount===idem.total&&ledger.currency===currency){return json({ok:true,saleId,total:idem.total,currency,debtId:idem.debtId||null,alreadyApplied:true});}
    return json({error:"Cette vente ou sa clé d’idempotence est déjà utilisée."},409);
   }
   if(!product)return json({error:"Produit introuvable dans ce magasin."},404);
   const legacyCurrency=product.currency===undefined||product.currency===null||product.currency===""?"GNF":normalizeCurrency(product.currency);
   const configuredPrices=product.salePrices&&typeof product.salePrices==="object"&&!Array.isArray(product.salePrices)?product.salePrices:null;
   const unitPrice=configuredPrices&&Object.prototype.hasOwnProperty.call(configuredPrices,currency)?configuredPrices[currency]:(!configuredPrices&&legacyCurrency===currency?product.salePrice:null);
   if(product.organizationId!==orgId||product.storeId!==storeId||(product.productId&&product.productId!==productId)||!qtyOk(product.quantity)||!positiveInt(unitPrice)||
      (!configuredPrices&&legacyCurrency!==currency))return json({error:"Fiche produit, devise du prix ou stock invalide."},409);
   const available=units(product.quantity);if(qtyUnits>available)return json({error:"Stock insuffisant pour cette vente."},409);
   const total=Math.round((qtyUnits/100)*unitPrice);
   if(!positiveInt(total))return json({error:"Montant total de vente invalide."},409);
   let paidAmount=0;if(["Espèces","Orange Money","Mobile Money"].includes(method))paidAmount=total;else if(method==="Mixte")paidAmount=cashAmount+mobileAmount;
   if(paidAmount>total||(method==="Mixte"&&paidAmount<=0))return json({error:"Montant encaissé supérieur au total ou invalide."},400);
   const creditAmount=total-paidAmount;
   if(creditAmount>0){
    if(!clientName.trim())return json({error:"Le nom du client est obligatoire pour une vente à crédit."},400);
    if(access.role==="seller"&&!(access.permissions||[]).includes("debts:create"))return json({error:"Permission de créer une dette manquante."},403);
    if(debt)return json({error:"La dette liée à cette vente existe déjà."},409);
   }
   const cash=method==="Mixte"?cashAmount:(method==="Espèces"?total:0);
   const mobile=method==="Mixte"?mobileAmount:(["Orange Money","Mobile Money"].includes(method)?total:0);
   const ops=[{type:"update",path:productPath,fields:{quantity:encode(fromUnits(available-qtyUnits))},updateMask:["quantity"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}];
   if(creditAmount>0){
    ops.push({type:"create",path:store+"/clients/"+clientId,fields:{id:encode(clientId),organizationId:encode(orgId),storeId:encode(storeId),name:encode(clientName.trim()),phone:encode(clientPhone.trim()),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
    ops.push({type:"create",path:debtPath,fields:{id:encode("debt_"+saleId),organizationId:encode(orgId),storeId:encode(storeId),saleId:encode(saleId),clientId:encode(clientId),clientName:encode(clientName.trim()),currency:encode(currency),amount:encode(creditAmount),paidAmount:encode(0),remaining:encode(creditAmount),status:encode("unpaid"),description:encode("Crédit lié à la vente "+saleId),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
   }
   ops.push({type:"create",path:salePath,fields:{id:encode(saleId),organizationId:encode(orgId),storeId:encode(storeId),productId:encode(productId),productName:encode(product.name||productId),quantity:encode(qty),currency:encode(currency),unitPrice:encode(unitPrice),total:encode(total),method:encode(method),saleType:encode(creditAmount>0?"credit":"paid"),paidAmount:encode(paidAmount),creditAmount:encode(creditAmount),debtId:encode(creditAmount>0?"debt_"+saleId:null),clientId:encode(creditAmount>0?clientId:null),clientName:encode(creditAmount>0?clientName.trim():null),cashAmount:encode(cash),mobileAmount:encode(mobile),cashPart:encode(cash),mobilePart:encode(mobile),createdBy:encode(access.uid),cancelledAt:encode(null)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
   ops.push({type:"create",path:movementPath,fields:{id:encode("sale_"+saleId),organizationId:encode(orgId),storeId:encode(storeId),productId:encode(productId),movementType:encode("sale"),operationId:encode(saleId),quantityDelta:encode(-qty),idempotencyKey:encode("sale_"+idempotencyKey),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
   ops.push({type:"create",path:ledgerPath,fields:{id:encode("sale_"+saleId),organizationId:encode(orgId),storeId:encode(storeId),operationType:encode("sale"),operationId:encode(saleId),direction:encode("sale"),amount:encode(total),grossAmount:encode(total),paidAmount:encode(paidAmount),creditAmount:encode(creditAmount),currency:encode(currency),method:encode(method),cashAmount:encode(cash),mobileAmount:encode(mobile),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
   ops.push({type:"create",path:idemPath,fields:{saleId:encode(saleId),signature:encode(signature),total:encode(total),debtId:encode(creditAmount>0?"debt_"+saleId:null),createdBy:encode(access.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]});
   await commit(env,tx,ops);done=true;return json({ok:true,saleId,total,currency,debtId:creditAmount>0?"debt_"+saleId:null,alreadyApplied:false});
  }catch(_){return json({error:"Enregistrement de la vente impossible pour le moment."},500);}
  finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaRecordSale=createComptivaRecordSaleHandler();
