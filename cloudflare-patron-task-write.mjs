import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
/**
 * Patron -> seller task creation on the isolated TEST Worker.
 * Preserves owner-only creation, seller/store eligibility, idempotency and
 * atomic creation of the task plus its idempotency record.
 */
import {
  authenticateFirebaseRequest, beginFirestoreTransaction,
  commitFirestoreTransaction, getFirestoreDocumentInTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, decodeFields } from "./cloudflare-authorization.mjs";

const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const json = (data,status=200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" }
});
const decode = doc => doc && doc.fields ? decodeFields(doc.fields) : null;
const sf = value => ({stringValue:String(value ?? "")});

export function createComptivaPatronTaskHandler(deps={}) {
  const auth = deps.authenticate || authenticateFirebaseRequest;
  const authorize = deps.authorize || ((env,principal,orgId,storeId) =>
    createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"store:read"}));
  const begin = deps.begin || beginFirestoreTransaction;
  const getTx = deps.getTx || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;

  return async function handle(request,env) {
    if (request.method !== "POST" || !isSupportedComptivaEnvironment(env)) return json({error:"Service TEST indisponible."},503);
    const url = new URL(request.url);
    const orgId = url.searchParams.get("orgId");
    const storeId = url.searchParams.get("storeId");
    if (!safeId(orgId) || !safeId(storeId)) return json({error:"Organisation ou magasin invalide."},400);
    let body;
    try {
      const raw=await request.text();
      if(raw.length>8192) return json({error:"Demande trop volumineuse."},413);
      body=JSON.parse(raw);
    } catch (_) { return json({error:"Format invalide."},400); }
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).some(k=>!["orderId","idempotencyKey","assignedSellerUid","title","description"].includes(k))) {
      return json({error:"Informations de commande invalides."},400);
    }
    const {orderId,idempotencyKey,assignedSellerUid}=body;
    const title=typeof body.title==="string"?body.title.trim():"";
    const description=body.description===undefined?"":body.description;
    if(!safeId(orderId)||!safeId(idempotencyKey)||!safeId(assignedSellerUid)||
       !title||title.length>120||typeof description!=="string"||description.length>2000) {
      return json({error:"Informations de commande invalides."},400);
    }

    let principal,access;
    try { principal=await auth(request,env.FIREBASE_PROJECT_ID); }
    catch (_) { return json({error:"Authentification requise."},401); }
    try { access=await authorize(env,principal,orgId,storeId); }
    catch (_) { return json({error:"Accès au magasin refusé."},403); }
    if(!access||access.role!=="owner"||access.uid!==principal.uid) {
      return json({error:"Seul le patron peut créer et attribuer une commande."},403);
    }

    const orderPath="organizations/"+orgId+"/orders/"+orderId;
    const idemPath="organizations/"+orgId+"/orderIdempotency/"+idempotencyKey;
    const sellerPath="organizations/"+orgId+"/members/"+assignedSellerUid;
    const storePath="organizations/"+orgId+"/stores/"+storeId;
    let tx=null,done=false;
    try {
      tx=await begin(env);
      const [orderDoc,idemDoc,sellerDoc,storeDoc]=await Promise.all([
        getTx(env,orderPath,tx),getTx(env,idemPath,tx),
        getTx(env,sellerPath,tx),getTx(env,storePath,tx)
      ]);
      if(orderDoc||idemDoc) return json({error:"Cette commande ou sa clé existe déjà."},409);
      const seller=decode(sellerDoc);
      const store=decode(storeDoc);
      if(!seller||!store||store.status!=="active"||seller.uid!==assignedSellerUid||
         seller.organizationId&&seller.organizationId!==orgId||seller.role!=="seller"||
         seller.status!=="active"||!Array.isArray(seller.storeIds)||!seller.storeIds.includes(storeId)||
         !Array.isArray(seller.permissions)||!seller.permissions.includes("store:read")) {
        return json({error:"Le vendeur doit être actif et affecté à ce magasin."},409);
      }
      await commit(env,tx,[
        {type:"create",path:orderPath,fields:{
          id:sf(orderId),workflowType:sf("patron_task"),organizationId:sf(orgId),storeId:sf(storeId),
          assignedSellerUid:sf(assignedSellerUid),title:sf(title),description:sf(description.trim()),
          status:sf("assigned"),createdBy:sf(access.uid),updatedBy:sf(access.uid),
          lastTransitionId:sf(idempotencyKey)
        },transforms:["createdAt","updatedAt"].map(fieldPath=>({fieldPath,setToServerValue:"REQUEST_TIME"}))},
        {type:"create",path:idemPath,fields:{
          orderId:sf(orderId),createdBy:sf(access.uid)
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}
      ]);
      done=true;
      return json({ok:true,orderId,status:"assigned"},201);
    } catch (_) {
      return json({error:"Création de la commande impossible pour le moment."},500);
    } finally {
      if(tx&&!done) try{await rollback(env,tx);}catch(_){}
    }
  };
}

export const handleComptivaCreatePatronTask = createComptivaPatronTaskHandler();
