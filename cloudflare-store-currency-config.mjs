import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
import {
  authenticateFirebaseRequest, beginFirestoreTransaction, getFirestoreDocumentInTransaction,
  commitFirestoreTransaction, rollbackFirestoreTransaction, firestoreCollectionQuery
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, isComptivaCreatorPrincipal, decodeFields } from "./cloudflare-authorization.mjs";

export const COMPTIVA_STORE_CURRENCY_CONFIG_OPERATION = "store-currency-config";
const safeId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const str=value=>({stringValue:value});
const arr=values=>({arrayValue:{values:values.map(str)}});
const MODES=Object.freeze({
  GNF_ONLY:Object.freeze(["GNF"]),
  XOF_ONLY:Object.freeze(["XOF"]),
  GNF_AND_XOF:Object.freeze(["GNF","XOF"])
});

async function verifyStoreProductPrices(env,orgId,storeId,currencies,query,transaction) {
  const collection="organizations/"+orgId+"/stores/"+storeId+"/products";
  let pageToken,scanned=0;
  do {
    const docs=await query(env,collection,{limit:100,pagination:true,transaction,...(pageToken?{pageToken}:{})});
    if(!Array.isArray(docs))return {valid:false,reason:"catalog_unreadable"};
    for(const doc of docs) {
      const name=typeof doc?.name==="string"?doc.name:"";
      const productId=name.split("/").pop();
      const p=doc?.fields?decodeFields(doc.fields):null;
      if(!safeId(productId)||!p||p.organizationId!==orgId||p.storeId!==storeId||
        (p.productId&&p.productId!==productId))return {valid:false,reason:"product_record_invalid"};
      const prices=p.salePrices&&typeof p.salePrices==="object"&&!Array.isArray(p.salePrices)?p.salePrices:null;
      for(const currency of currencies) {
        const price=prices?prices[currency]:(currency==="GNF"&&
          (p.currency===undefined||p.currency===null||p.currency===""||p.currency==="GNF")?p.salePrice:null);
        if(!Number.isSafeInteger(price)||price<=0)
          return {valid:false,reason:"product_price_missing",productId,currency};
      }
      scanned++;
    }
    pageToken=docs.nextPageToken||undefined;
    if(pageToken&&scanned>=10000)return {valid:false,reason:"catalog_too_large_to_verify"};
  } while(pageToken);
  return {valid:true,productsChecked:scanned};
}

export function createComptivaStoreCurrencyConfigHandler(deps={}) {
  const auth=deps.authenticate||authenticateFirebaseRequest;
  const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"store:write"}));
  const begin=deps.begin||beginFirestoreTransaction;
  const get=deps.getInTransaction||getFirestoreDocumentInTransaction;
  const commit=deps.commit||commitFirestoreTransaction;
  const rollback=deps.rollback||rollbackFirestoreTransaction;
  const query=deps.query||firestoreCollectionQuery;
  const makeId=deps.makeId||(()=>crypto.randomUUID().replace(/-/g,""));
  return async function handle(request,env) {
    if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service indisponible pour cet environnement."},503);
    let body;
    try{const raw=await request.text();if(raw.length>2048)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}
    catch(_){return json({error:"Format de demande invalide."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||
      Object.keys(body).some(key=>!["orgId","storeId","mode","primaryCurrency"].includes(key))||
      !safeId(body.orgId)||!safeId(body.storeId)||!Object.prototype.hasOwnProperty.call(MODES,body.mode)||
      !["GNF","XOF"].includes(body.primaryCurrency)||!MODES[body.mode].includes(body.primaryCurrency))
      return json({error:"Configuration de devise invalide."},400);
    let principal;
    try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
    if(!principal||!safeId(principal.uid)||principal.claims?.sub!==principal.uid||isComptivaCreatorPrincipal(principal))
      return json({error:"Accès patron requis."},403);
    let access;
    try{access=await authorize(env,principal,body.orgId,body.storeId);}catch(_){return json({error:"Accès au magasin refusé."},403);}
    if(!access||access.uid!==principal.uid||access.role!=="owner"||access.orgId!==body.orgId||access.storeId!==body.storeId)
      return json({error:"Seul le patron peut modifier la devise du magasin."},403);

    // La lecture complète du catalogue et la mise à jour du magasin partagent
    // la même transaction Firestore : une activation ne peut pas valider un
    // catalogue vérifié hors transaction puis écrire une configuration périmée.
    const storePath="organizations/"+body.orgId+"/stores/"+body.storeId;
    const auditId=makeId();
    if(!safeId(auditId))return json({error:"Identifiant d’audit invalide."},500);
    const auditPath="organizations/"+body.orgId+"/auditLogs/"+auditId;
    let tx=null,done=false;
    try{
      tx=await begin(env);
      const storeDoc=await get(env,storePath,tx);
      if(!storeDoc||!storeDoc.fields)return json({error:"Magasin introuvable."},404);
      const currentStore=decodeFields(storeDoc.fields);
      if(currentStore.status!=="active")return json({error:"Magasin inactif : configuration de devise refusée."},409);

      let priceCheck;
      try{priceCheck=await verifyStoreProductPrices(env,body.orgId,body.storeId,MODES[body.mode],query,tx);}
      catch(_){return json({error:"Catalogue produits impossible à vérifier. Configuration inchangée."},503);}
      if(!priceCheck.valid) {
        const message=priceCheck.reason==="product_price_missing"
          ?"Configuration refusée : un produit ne possède pas de prix valide en "+priceCheck.currency+". Ajoutez ses prix avant d’activer cette devise."
          :"Configuration refusée : le catalogue produits contient des données invalides ou incomplètes.";
        return json({error:message,reason:priceCheck.reason},409);
      }

      const acceptedCurrencies=MODES[body.mode];
      const previousMode=currentStore.currencyMode||"GNF_ONLY";
      const previousPrimary=currentStore.primaryCurrency||"GNF";
      const previousAccepted=Array.isArray(currentStore.acceptedCurrencies)?currentStore.acceptedCurrencies:["GNF"];
      await commit(env,tx,[
        {type:"update",path:storePath,fields:{
          currencyMode:str(body.mode),
          primaryCurrency:str(body.primaryCurrency),
          acceptedCurrencies:arr(acceptedCurrencies)
        },updateMask:["currencyMode","primaryCurrency","acceptedCurrencies"]},
        {type:"create",path:auditPath,fields:{
          action:str("store_currency_config_updated"),
          organizationId:str(body.orgId),
          storeId:str(body.storeId),
          actorUid:str(principal.uid),
          previousCurrencyMode:str(previousMode),
          previousPrimaryCurrency:str(previousPrimary),
          previousAcceptedCurrencies:arr(previousAccepted),
          currencyMode:str(body.mode),
          primaryCurrency:str(body.primaryCurrency),
          acceptedCurrencies:arr(acceptedCurrencies),
          productsChecked:{integerValue:String(priceCheck.productsChecked)}
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
        {type:"create",path:"creatorAuditLog/"+auditId,fields:{
          action:str("store_currency_config_updated"),
          organizationId:str(body.orgId),
          storeId:str(body.storeId),
          actorUid:str(principal.uid),
          currencyMode:str(body.mode),
          primaryCurrency:str(body.primaryCurrency),
          acceptedCurrencies:arr(acceptedCurrencies),
          productsChecked:{integerValue:String(priceCheck.productsChecked)}
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      done=true;
      return json({ok:true,operation:COMPTIVA_STORE_CURRENCY_CONFIG_OPERATION,storeId:body.storeId,mode:body.mode,primaryCurrency:body.primaryCurrency,acceptedCurrencies,productsChecked:priceCheck.productsChecked,auditId},200);
    }catch(_){return json({error:"Enregistrement de la devise et de son audit impossible pour le moment."},503);}
    finally{if(tx&&!done)try{await rollback(env,tx);}catch(_){}}
  };
}

export const handleComptivaStoreCurrencyConfig=createComptivaStoreCurrencyConfigHandler();
