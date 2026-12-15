import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
import { authenticateFirebaseRequest,firestoreDocumentRequest,firestoreCollectionQuery } from "./cloudflare-firebase.mjs";
import { decodeFields, isComptivaCreatorPrincipal } from "./cloudflare-authorization.mjs";
const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const decode=d=>d&&d.fields?decodeFields(d.fields):null;
const idOf=d=>typeof d?.name==="string"?d.name.split("/").pop():"";
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const millis=v=>typeof v==="number"&&Number.isFinite(v)?v:0;
const iso=v=>millis(v)>0?new Date(v).toISOString():null;
const active=(s,n)=>(s.status==="trial"&&millis(s.trialEnd)>n)||(["active","paid"].includes(s.status)&&millis(s.paidUntil)>n);
export function createComptivaPatronDashboardHandler(deps={}) {
 const auth=deps.authenticate||authenticateFirebaseRequest;
 const read=deps.read|| (async(e,p)=>decode(await firestoreDocumentRequest(e,p)));
 const query=deps.query||firestoreCollectionQuery;
 async function rows(e,p,o={}){return query(e,p,{...o,limit:o.limit||100});}
 async function paged(e,p,limit=1000){const all=[];let token;while(all.length<limit){const page=await query(e,p,{limit:Math.min(100,limit-all.length),pagination:true,...(token?{pageToken:token}:{})});all.push(...page);token=page.nextPageToken;if(!token)break;}return{docs:all.slice(0,limit),truncated:all.length>=limit&&!!token};}
 async function allRows(e,p){const all=[];let token=null;do{const page=await query(e,p,{limit:100,pagination:true,...(token?{pageToken:token}:{})});if(!Array.isArray(page))throw new Error("Historique de transitions Firestore invalide.");all.push(...page);token=page.nextPageToken||null;}while(token);return all;}
 return async function handle(request,env){
  if(request.method!=="GET"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
  const url=new URL(request.url),orgId=url.searchParams.get("orgId");if(!safeId(orgId))return json({error:"Organisation invalide."},400);
  let principal;try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
  const uid=principal?.uid;if(!safeId(uid)||principal?.claims?.sub!==uid)return json({error:"Authentification requise."},401);
  if(isComptivaCreatorPrincipal(principal))return json({error:"Le compte Créateur ne peut pas accéder au tableau de bord commerçant."},403);
  try{
   const org=await read(env,"organizations/"+orgId);if(!org||org.ownerUid!==uid||org.status!=="active")return json({error:"Réservé au patron de cette organisation active."},403);
   const sub=await read(env,"merchantSubscriptions/"+uid);if(!active(sub||{},Date.now()))return json({error:"Abonnement inactif."},403);
   const root="organizations/"+orgId;
   const [storePage,memberPage,orderDocs,supplierDocs,legacy]=await Promise.all([
    paged(env,root+"/stores",1000),paged(env,root+"/members",500),
    rows(env,root+"/orders",{where:{fieldPath:"workflowType",op:"EQUAL",value:{stringValue:"patron_task"}},limit:100}),
    rows(env,root+"/orders",{where:{fieldPath:"workflowType",op:"EQUAL",value:{stringValue:"supplier_order"}},limit:100}),
    read(env,"users/"+uid+"/comptivaData/main").catch(error=>error?.status===404?null:Promise.reject(error))
   ]);
   const storeDocs=storePage.docs,memberDocs=memberPage.docs;
   const legacyDb=legacy?.db,legacyDataDetected=!!(legacyDb&&typeof legacyDb==="object"&&["clients","sales","debts","payments","products","purchases","expenses"].some(k=>Array.isArray(legacyDb[k])&&legacyDb[k].length));
   const sellers=memberDocs.map(d=>({id:idOf(d),data:decode(d)})).filter(x=>x.data?.role==="seller").map(x=>{const m=x.data,t=millis(m.lastSeenAt);return{uid:x.id,firstName:typeof m.firstName==="string"?m.firstName:"",lastName:typeof m.lastName==="string"?m.lastName:"",status:m.status||"unknown",storeIds:Array.isArray(m.storeIds)?m.storeIds.filter(safeId):[],online:m.status==="active"&&m.online===true&&t>0&&t<=Date.now()&&Date.now()-t<180000,lastSeenAt:iso(t)};});
   const stores=[];let metricsTruncated=false;
   for(const doc of storeDocs){const d=decode(doc);if(d?.status!=="active")continue;const storeId=idOf(doc),base=root+"/stores/"+storeId;
    const [sales,debts,payments,products]=await Promise.all([paged(env,base+"/sales"),paged(env,base+"/debts"),paged(env,base+"/payments"),paged(env,base+"/products")]);
    const sr=sales.docs.map(decode),dr=debts.docs.map(decode),pr=payments.docs.map(decode),xr=products.docs.map(decode);
    const sum=(a,k)=>a.reduce((n,x)=>n+(Number.isSafeInteger(x?.[k])?x[k]:0),0),activeDebts=dr.filter(x=>x&&!x.cancelledAt&&x.status!=="cancelled");
    const low=xr.filter(p=>p&&Number.isFinite(p.quantity)&&p.quantity>=0&&Number.isFinite(p.alertAt)&&p.alertAt>=0&&p.quantity<=p.alertAt).length;
    const trunc=[sales,debts,payments,products].some(x=>x.truncated);metricsTruncated||=trunc;
    stores.push({storeId,name:d.name||"Magasin",salesCount:sr.length,salesTotal:sum(sr,"total"),debtCount:activeDebts.length,debtRemaining:activeDebts.reduce((n,x)=>n+(Number.isSafeInteger(x.remaining)?x.remaining:0),0),repaymentsTotal:sum(pr,"amount"),productCount:xr.length,lowStockCount:low,metricsTruncated:trunc});
   }
   async function mapOrders(docs,supplier=false){const mapped=await Promise.all(docs.map(async doc=>{const id=idOf(doc),o=decode(doc)||{},events=await allRows(env,root+"/orders/"+id+"/transitions");const history=events.map(x=>{const e=decode(x)||{};return{id:idOf(x),fromStatus:e.fromStatus||"",toStatus:e.toStatus||"",reason:e.reason||"",updatedBy:e.updatedBy||"",createdAt:iso(e.createdAt)};}).sort((a,b)=>(a.createdAt||"").localeCompare(b.createdAt||""));const common={id,storeId:o.storeId||"",status:o.status||"unknown",createdAt:iso(o.createdAt),updatedAt:iso(o.updatedAt),history};return supplier?{...common,supplierName:o.supplierName||"",supplierPhone:o.supplierPhone||"",notes:o.notes||"",lines:Array.isArray(o.lines)?o.lines.map(l=>({productId:l.productId||"",productName:l.productName||l.productId||"",quantity:l.quantity||0,receivedQuantity:l.receivedQuantity||0,unitCost:l.unitCost||0})):[]}:{...common,assignedSellerUid:o.assignedSellerUid||"",title:o.title||"",description:o.description||"",createdBy:o.createdBy||"",cancellationReason:o.cancellationReason||""};}));return mapped.sort((a,b)=>(b.updatedAt||"").localeCompare(a.updatedAt||""));}
   const [orders,supplierOrders]=await Promise.all([mapOrders(orderDocs),mapOrders(supplierDocs,true)]);
   const totals=stores.reduce((t,s)=>({salesCount:t.salesCount+s.salesCount,salesTotal:t.salesTotal+s.salesTotal,debtCount:t.debtCount+s.debtCount,debtRemaining:t.debtRemaining+s.debtRemaining,repaymentsTotal:t.repaymentsTotal+s.repaymentsTotal,productCount:t.productCount+s.productCount,lowStockCount:t.lowStockCount+s.lowStockCount}),{salesCount:0,salesTotal:0,debtCount:0,debtRemaining:0,repaymentsTotal:0,productCount:0,lowStockCount:0});
   return json({organizationId:orgId,generatedAt:new Date().toISOString(),stores,sellers,orders,supplierOrders,ordersTruncated:orderDocs.length===100,supplierOrdersTruncated:supplierDocs.length===100,sellersTruncated:memberPage.truncated,metricsTruncated,sellerTotals:{total:sellers.length,active:sellers.filter(s=>s.status==="active").length,online:sellers.filter(s=>s.online).length},migration:{status:legacyDataDetected?"legacy_data_pending":(stores.some(s=>s.salesCount||s.debtCount||s.repaymentsTotal||s.productCount)?"multi_store_data":"no_store_data"),legacyDataDetected,message:legacyDataDetected?"Des données historiques existent encore dans le compte principal ; elles ne sont pas incluses dans ces totaux tant que la migration contrôlée n’est pas effectuée.":"Aucune donnée historique détectée dans le document principal."},totals});
  }catch(error){return json({error:"Lecture du tableau de bord impossible pour le moment.",diagnostic:String(error?.details||error?.message||error?.code||"UNKNOWN").slice(0,180)},500);}
 };
}
export const handleComptivaGetPatronDashboard=createComptivaPatronDashboardHandler();
