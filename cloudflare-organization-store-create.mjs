import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Create an additional organization store. Mirrors the Firebase callable:
 * owner-only, active subscription, explicit multi-store entitlement, consistent
 * active-store counter, five-store cap; all checks and writes share one transaction.
 */
import {
 authenticateFirebaseRequest,beginFirestoreTransaction,getFirestoreDocumentInTransaction,
 firestoreCollectionQuery,commitFirestoreTransaction,rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import {decodeFields,isComptivaCreatorPrincipal} from "./cloudflare-authorization.mjs";
const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const decode=d=>d&&d.fields?decodeFields(d.fields):null;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const str=v=>({stringValue:v}),int=v=>({integerValue:String(v)}),arr=v=>({arrayValue:{values:v.map(str)}});
export function createComptivaOrganizationStoreHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest;
 const begin=deps.begin||beginFirestoreTransaction;
 const get=deps.get||getFirestoreDocumentInTransaction;
 const query=deps.query||firestoreCollectionQuery;
 const commit=deps.commit||commitFirestoreTransaction;
 const rollback=deps.rollback||rollbackFirestoreTransaction;
 const uuid=deps.uuid||(()=>crypto.randomUUID());
 const now=deps.now||(()=>Date.now());
 return async function handle(request,env) {
  if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  let body;try{const raw=await request.text();if(raw.length>2048)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}catch(_){return json({error:"Format de demande invalide."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["orgId","name"].includes(k))||
   !safeId(body.orgId)||typeof body.name!=="string"||!body.name.trim()||body.name.trim().length>80)
   return json({error:"Nom du magasin ou organisation invalide."},400);
  let principal;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  const uid=principal?.uid;if(!safeId(uid)||principal?.claims?.sub!==uid)return json({error:"Authentification requise."},401);
  if(isComptivaCreatorPrincipal(principal))return json({error:"Le compte Créateur ne peut pas créer de magasin commerçant."},403);
  const orgPath="organizations/"+body.orgId,subPath="merchantSubscriptions/"+uid,storeId=uuid();
  if(!safeId(storeId))return json({error:"Identifiant du magasin invalide."},500);
  let tx=null,committed=false;
  try {
   tx=await begin(env);
   const [orgDoc,subDoc,storeDocs]=await Promise.all([
    get(env,orgPath,tx),get(env,subPath,tx),
    query(env,orgPath+"/stores",{where:{fieldPath:"status",op:"EQUAL",value:str("active")},limit:100,transaction:tx})
   ]);
   const org=decode(orgDoc),sub=decode(subDoc),nowMs=now();
   if(!org||org.ownerUid!==uid||org.status!=="active")return json({error:"Réservé au patron de cette organisation active."},403);
   const active=(sub?.status==="trial"&&Number.isFinite(sub.trialEnd)&&sub.trialEnd>nowMs)||
    (["active","paid"].includes(sub?.status)&&Number.isFinite(sub.paidUntil)&&sub.paidUntil>nowMs);
   if(!active)return json({error:"Abonnement du patron inactif."},403);
   if(sub.multiStoreEnabled!==true)return json({error:"Le forfait actuel ne permet pas la gestion de plusieurs magasins."},403);
   const actualCount=storeDocs.length;
   if(!Number.isInteger(org.storeCount)||org.storeCount!==actualCount)
    return json({error:"Le compteur des magasins ne correspond pas aux magasins actifs. Une vérification est nécessaire."},409);
   if(actualCount<1||actualCount>=5)return json({error:"Votre organisation peut gérer au maximum cinq magasins."},409);
   const nextCount=actualCount+1;
   await commit(env,tx,[
    {type:"create",path:orgPath+"/stores/"+storeId,fields:{name:str(body.name.trim()),status:str("active"),currencyMode:str("GNF_ONLY"),primaryCurrency:str("GNF"),acceptedCurrencies:arr(["GNF"])},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
    {type:"update",path:orgPath,fields:{storeCount:int(nextCount)},updateMask:["storeCount"]}
   ]);
   committed=true;return json({ok:true,storeId,storeCount:nextCount},201);
  }catch(_){return json({error:"Création du magasin impossible pour le moment."},500);}
  finally{if(tx&&!committed)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaCreateOrganizationStore=createComptivaOrganizationStoreHandler();
