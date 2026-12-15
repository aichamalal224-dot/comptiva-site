import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Shared debt repayment: one authenticated user must have payment permission
 * in both the collection store and debt-owning store. Recalculates the full
 * organization-wide payment history in the same Firestore transaction.
 */
import {
 authenticateFirebaseRequest,beginFirestoreTransaction,getFirestoreDocumentInTransaction,
 firestoreCollectionQuery,commitFirestoreTransaction,rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import {createComptivaAuthorizer,decodeFields} from "./cloudflare-authorization.mjs";
const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const positiveInt=v=>Number.isSafeInteger(v)&&v>0;
const decode=d=>d&&d.fields?decodeFields(d.fields):null;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const s=v=>({stringValue:v}),i=v=>({integerValue:String(v)});
export function createComptivaSharedDebtPaymentHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest;
 const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"payments:create"}));
 const begin=deps.begin||beginFirestoreTransaction,get=deps.get||getFirestoreDocumentInTransaction;
 const query=deps.query||firestoreCollectionQuery,commit=deps.commit||commitFirestoreTransaction,rollback=deps.rollback||rollbackFirestoreTransaction;
 return async function handle(request,env) {
  if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  let body;try{const raw=await request.text();if(raw.length>4096)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}catch(_){return json({error:"Format de demande invalide."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["orgId","storeId","debtStoreId","debtId","paymentId","idempotencyKey","amount","method"].includes(k)))
   return json({error:"Informations de remboursement invalides."},400);
  const {orgId,storeId,debtStoreId=storeId,debtId,paymentId,idempotencyKey,amount,method}=body;
  if(!safeId(orgId)||!safeId(storeId)||!safeId(debtStoreId)||!safeId(debtId)||!safeId(paymentId)||!safeId(idempotencyKey)||!positiveInt(amount)||
   !["Espèces","Orange Money","Mobile Money","Mixte","Autre"].includes(method))return json({error:"Informations de remboursement invalides."},400);
  let principal;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  let paymentActor,debtActor;
  try{paymentActor=await authorize(env,principal,orgId,storeId);debtActor=debtStoreId===storeId?paymentActor:await authorize(env,principal,orgId,debtStoreId);}
  catch(_){return json({error:"Accès aux deux magasins refusé."},403);}
  if(!paymentActor||!debtActor||paymentActor.uid!==principal.uid||debtActor.uid!==principal.uid||
    paymentActor.orgId!==orgId||debtActor.orgId!==orgId||!["owner","seller"].includes(paymentActor.role)||!["owner","seller"].includes(debtActor.role))
   return json({error:"Accès aux deux magasins refusé."},403);
  const root="organizations/"+orgId, debtPath=root+"/stores/"+debtStoreId+"/debts/"+debtId;
  const paymentPath=root+"/stores/"+storeId+"/payments/"+paymentId,idemPath=root+"/paymentIdempotency/"+idempotencyKey;
  let tx=null,committed=false;
  try {
   tx=await begin(env);
   const [debtDoc,paymentDoc,idemDoc]=await Promise.all([
    get(env,debtPath,tx),get(env,paymentPath,tx),get(env,idemPath,tx)
   ]);
   if(!debtDoc)return json({error:"Dette introuvable dans le magasin d’origine."},404);
   // Parcourir chaque magasin de l'organisation dans la même transaction.
   // Le chemin magasin + un seul filtre évite une dépendance à un index composite
   // collection-group et conserve l'historique complet de la dette.
   const history=[];
   const stores=[];
   let storePageToken=null;
   do {
    const page=await query(env,root+"/stores",{limit:100,transaction:tx,pagination:true,...(storePageToken?{pageToken:storePageToken}:{})});
    if(!Array.isArray(page))return json({error:"Liste des magasins illisible. Vérification nécessaire."},409);
    stores.push(...page);
    storePageToken=page.nextPageToken||null;
   } while(storePageToken);
   for(const storeDoc of stores){
    const path=typeof storeDoc.name==="string"?storeDoc.name.split("/documents/")[1]?.split("/"):[];
    const paymentStoreId=path.length===4&&path[0]==="organizations"&&path[1]===orgId&&path[2]==="stores"?path[3]:"";
    if(!safeId(paymentStoreId))return json({error:"Magasin invalide dans l'organisation."},409);
    let pageToken=null;
    do {
     const page=await query(env,root+"/stores/"+paymentStoreId+"/payments",{
      where:{fieldPath:"debtId",op:"EQUAL",value:s(debtId)},
      limit:100,transaction:tx,pagination:true,...(pageToken?{pageToken}:{})
     });
     if(!Array.isArray(page))return json({error:"Historique des remboursements illisible. Vérification nécessaire."},409);
     history.push(...page);
     pageToken=page.nextPageToken||null;
    } while(pageToken);
   }
   const debt=decode(debtDoc),prior=decode(paymentDoc),idem=decode(idemDoc);
   if(paymentDoc||idemDoc){
    const same=!!prior&&!!idem&&idem.paymentId===paymentId&&idem.debtId===debtId&&idem.debtStoreId===debtStoreId&&
     prior.id===paymentId&&prior.idempotencyKey===idempotencyKey&&prior.organizationId===orgId&&prior.storeId===storeId&&
     prior.debtStoreId===debtStoreId&&prior.debtId===debtId&&prior.clientId===debt.clientId&&prior.amount===amount&&
     prior.method===method&&prior.createdBy===paymentActor.uid&&prior.status==="posted";
    if(same){return json({ok:true,debtStoreId,paymentStoreId:storeId},200);}
    return json({error:"Cette clé ou référence de remboursement a déjà servi pour une autre opération."},409);
   }
   if(!debt||debt.organizationId!==orgId||debt.storeId!==debtStoreId||!safeId(debt.clientId)||!positiveInt(debt.amount))
    return json({error:"Dette invalide."},409);
   const seenIds=new Set(),seenKeys=new Set();let paid=0;
   for(const doc of history){
    const p=decode(doc),path=typeof doc.name==="string"?doc.name.split("/documents/")[1].split("/"):[],priorStoreId=path.length===6&&path[0]==="organizations"&&path[2]==="stores"&&path[4]==="payments"?path[3]:"";
    if(p.organizationId!==orgId||p.debtId!==debtId||p.clientId!==debt.clientId||(p.debtStoreId||p.storeId)!==debtStoreId||
      !safeId(p.storeId)||p.storeId!==priorStoreId||!safeId(p.id)||seenIds.has(p.id)||!safeId(p.idempotencyKey)||seenKeys.has(p.idempotencyKey)||
      !positiveInt(p.amount)||!safeId(p.createdBy)||p.status==="reversed"||p.reversedAt!==undefined||p.reversalId!==undefined)
      return json({error:"Historique des remboursements invalide : vérification nécessaire."},409);
    seenIds.add(p.id);seenKeys.add(p.idempotencyKey);paid+=p.amount;
    if(!Number.isSafeInteger(paid)||paid>debt.amount)return json({error:"Les remboursements enregistrés dépassent le montant de la dette."},409);
   }
   if((debt.paidAmount!==undefined&&(!Number.isSafeInteger(debt.paidAmount)||debt.paidAmount!==paid))||
      (debt.remaining!==undefined&&(!Number.isSafeInteger(debt.remaining)||debt.remaining!==debt.amount-paid)))
    return json({error:"Le solde de la dette ne correspond pas à son historique de remboursements."},409);
   if(seenIds.has(paymentId)||seenKeys.has(idempotencyKey))return json({error:"Ce remboursement figure déjà dans l’historique."},409);
   const remaining=debt.amount-paid;if(amount>remaining)return json({error:"Le remboursement dépasse le solde restant."},409);
   const paidAfter=paid+amount,remainingAfter=debt.amount-paidAfter;
   await commit(env,tx,[
    {type:"create",path:paymentPath,fields:{id:s(paymentId),idempotencyKey:s(idempotencyKey),debtId:s(debtId),clientId:s(debt.clientId),
      organizationId:s(orgId),storeId:s(storeId),debtStoreId:s(debtStoreId),paymentStoreId:s(storeId),amount:i(amount),method:s(method),createdBy:s(paymentActor.uid),status:s("posted")},
      transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
    {type:"create",path:idemPath,fields:{paymentId:s(paymentId),debtId:s(debtId),debtStoreId:s(debtStoreId)},
      transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
    {type:"update",path:debtPath,fields:{paidAmount:i(paidAfter),remaining:i(remainingAfter),status:s(remainingAfter===0?"paid":"partially_paid")},
      updateMask:["paidAmount","remaining","status"],transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}
   ]);
   committed=true;return json({ok:true,debtStoreId,paymentStoreId:storeId},200);
  }catch(error){return json({error:"Enregistrement du remboursement impossible pour le moment.",diagnostic:String(error?.details||error?.message||error?.code||error?.status||"UNKNOWN").slice(0,180)},500);}
  finally{if(tx&&!committed)try{await rollback(env,tx);}catch(_){}}
 };
}
export const handleComptivaRecordSharedDebtPayment=createComptivaSharedDebtPaymentHandler();
