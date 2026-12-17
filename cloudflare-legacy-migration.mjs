/**
 * Controlled legacy migration. Preview is read-only; migration copies one
 * atomic chunk (maximum 200 records) and never deletes or edits the source.
 */
import {
  authenticateFirebaseRequest, firestoreDocumentRequest,
  beginFirestoreTransaction, getFirestoreDocumentInTransaction,
  commitFirestoreTransaction, rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields, isComptivaCreatorPrincipal } from "./cloudflare-authorization.mjs";

const safeId = v => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const decode = d => d?.fields ? decodeFields(d.fields) : null;
const str = v => ({ stringValue: v });
const integer = v => ({ integerValue: String(v) });
const DAY = 86400000;
const TABLES = ["clients","sales","debts","payments","purchases","expenses","products"];
const OPTIONAL = new Set(["payments","purchases","expenses","products"]);
const CORE = new Set(["clients","sales","debts"]);
const json = (v, status=200) => new Response(JSON.stringify(v), {status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const active = (s,n) => (s?.status==="trial" && Number.isFinite(s.trialEnd) && s.trialEnd>n) ||
  (["active","paid"].includes(s?.status) && Number.isFinite(s.paidUntil) && s.paidUntil>n);

function encodeValue(value, depth=0) {
  if (depth>10) throw new Error("Profondeur de donnée historique excessive.");
  if (value===null) return {nullValue:null};
  if (typeof value==="string") return {stringValue:value};
  if (typeof value==="boolean") return {booleanValue:value};
  if (typeof value==="number") {
    if (!Number.isFinite(value)) throw new Error("Valeur numérique historique invalide.");
    return Number.isSafeInteger(value) ? {integerValue:String(value)} : {doubleValue:value};
  }
  if (Array.isArray(value)) return {arrayValue:{values:value.map(v=>encodeValue(v,depth+1))}};
  if (value && typeof value==="object") return {mapValue:{fields:encodeFields(value,depth+1)}};
  throw new Error("Type de donnée historique non pris en charge.");
}
function encodeFields(value, depth=0) {
  const fields={};
  for (const [key,item] of Object.entries(value||{})) {
    if (item===undefined) continue;
    fields[key]=encodeValue(item,depth);
  }
  return fields;
}
function validDate(v) {
  if (typeof v!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d=new Date(v+"T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10)===v;
}
const finite=(v,min=0)=>typeof v==="number"&&Number.isFinite(v)&&v>=min;
const qty=v=>Number.isFinite(v)&&v>=0&&Number.isSafeInteger(Math.round(v*100))&&Math.abs(v*100-Math.round(v*100))<1e-8;

function validateLegacy(source, now) {
  const blockers=[];
  const profile=source.profile;
  if (profile!==undefined && (!profile||typeof profile!=="object"||Array.isArray(profile)||
    Object.keys(profile).some(k=>!["name","phone","address","updatedAt"].includes(k))||
    ["name","phone","address","updatedAt"].some(k=>profile[k]!==undefined&&typeof profile[k]!=="string")))
    blockers.push("profile:invalid_shape");
  const tables={};
  for (const table of TABLES) {
    const rows=source[table]===undefined&&OPTIONAL.has(table)?[]:source[table];
    if (!Array.isArray(rows)) { blockers.push(table+":table_missing_or_invalid"); tables[table]={count:0,collisions:0,invalidRows:0}; continue; }
    const ids=new Set(); let invalidRows=0;
    for (const row of rows) {
      if (!row||typeof row!=="object"||Array.isArray(row)||!safeId(row.id)||ids.has(row.id)) invalidRows++;
      else ids.add(row.id);
    }
    tables[table]={count:rows.length,collisions:0,invalidRows};
    if (invalidRows) blockers.push(table+":rows_without_unique_safe_ids");
  }
  if (TABLES.filter(t=>CORE.has(t)).some(t=>!Array.isArray(source[t]))) blockers.push("legacy_core_tables_missing");
  const rows=t=>Array.isArray(source[t])?source[t]:[];
  const clients=new Set(rows("clients").filter(x=>x&&safeId(x.id)).map(x=>x.id));
  const products=new Set(rows("products").filter(x=>x&&safeId(x.id)).map(x=>x.id));
  const sales=new Map(rows("sales").filter(x=>x&&safeId(x.id)).map(x=>[x.id,x]));
  const debts=new Map(rows("debts").filter(x=>x&&safeId(x.id)).map(x=>[x.id,x]));
  const linked=new Set(), paid=new Map(), today=new Date(now).toISOString().slice(0,10);
  for (const sale of rows("sales")) {
    if (!sale||typeof sale!=="object"||Array.isArray(sale)) continue;
    if ((sale.saleType!==undefined&&!["paid","credit"].includes(sale.saleType))||
      !finite(sale.total,Number.MIN_VALUE)||!Number.isSafeInteger(sale.total)||!validDate(sale.date)||sale.date>today||
      !finite(sale.quantity,Number.MIN_VALUE)||!qty(sale.quantity)||!finite(sale.unitPrice,Number.MIN_VALUE)||
      !Number.isSafeInteger(sale.unitPrice)||["paidAmount","creditAmount"].some(k=>sale[k]!==undefined&&sale[k]!==null&&sale[k]!==""&&typeof sale[k]!=="number")) {
      blockers.push("financial:sale_amount_or_date_invalid");
    } else {
      const credit=Number(sale.creditAmount!==undefined?sale.creditAmount:(sale.saleType==="credit"?sale.total:0));
      const paidAmount=Number(sale.paidAmount!==undefined?sale.paidAmount:sale.total-credit);
      if (!Number.isSafeInteger(credit)||credit<0||!Number.isSafeInteger(paidAmount)||paidAmount<0||
        !Number.isSafeInteger(credit+paidAmount)||credit+paidAmount!==sale.total||
        Math.round(sale.quantity*sale.unitPrice)!==sale.total||
        (sale.saleType==="credit"&&(paidAmount!==0||credit!==sale.total))||
        (sale.saleType==="paid"&&credit!==0)) blockers.push("financial:sale_amounts_inconsistent");
    }
    const isCredit=sale.saleType==="credit"||(sale.creditAmount!==undefined&&Number(sale.creditAmount)>0);
    if (sale.clientId!==undefined&&sale.clientId!==null&&sale.clientId!==""&&(typeof sale.clientId!=="string"||!clients.has(sale.clientId))) blockers.push("financial:sale_client_reference_invalid");
    if (isCredit&&(!sale.clientId||!clients.has(sale.clientId))) blockers.push("financial:credit_sale_client_required");
    if (sale.stockProductId!==undefined&&sale.stockProductId!==null&&sale.stockProductId!==""&&(typeof sale.stockProductId!=="string"||!products.has(sale.stockProductId))) blockers.push("financial:sale_product_reference_invalid");
  }
  for (const debt of rows("debts")) {
    if (!debt||typeof debt!=="object"||Array.isArray(debt)) continue;
    if (!debt.clientId||!clients.has(debt.clientId)) blockers.push("financial:debt_client_reference_invalid");
    if (debt.saleId!==undefined&&debt.saleId!==null&&debt.saleId!=="") {
      const sale=sales.get(debt.saleId), credit=sale&&(sale.creditAmount!==undefined?Number(sale.creditAmount):(sale.saleType==="credit"?Number(sale.total):0));
      const isCredit=sale&&(sale.saleType==="credit"||(sale.creditAmount!==undefined&&Number(sale.creditAmount)>0));
      if (!sale||!isCredit||sale.clientId!==debt.clientId||!Number.isSafeInteger(credit)||Number(debt.amount)!==credit||linked.has(debt.saleId)) blockers.push("financial:debt_sale_reference_invalid");
      else linked.add(debt.saleId);
    }
    if (!validDate(debt.date)||debt.date>today||(debt.due!==undefined&&debt.due!==""&&(!validDate(debt.due)||debt.due<debt.date))||!finite(debt.amount,Number.MIN_VALUE)||!Number.isSafeInteger(debt.amount)) blockers.push("financial:debt_amount_or_date_invalid");
  }
  for (const p of rows("payments")) {
    if (!p||typeof p!=="object"||Array.isArray(p)) continue;
    const debt=debts.get(p.debtId);
    if (!debt) { blockers.push("financial:payment_debt_reference_invalid"); continue; }
    if (!finite(p.amount,Number.MIN_VALUE)||!Number.isSafeInteger(p.amount)||!validDate(debt.date)||!validDate(p.date)||p.date<debt.date||p.date>today) { blockers.push("financial:payment_amount_or_date_invalid"); continue; }
    if (p.method!==undefined&&!["Espèces","Orange Money","Mobile Money","Virement","Autre"].includes(p.method)) blockers.push("financial:payment_method_invalid");
    paid.set(p.debtId,(paid.get(p.debtId)||0)+p.amount);
  }
  for (const [id,total] of paid) if (!Number.isSafeInteger(total)||total>Number(debts.get(id).amount)) blockers.push("financial:payments_exceed_debt");
  for (const p of rows("purchases")) {
    if (!p||!validDate(p.date)||p.date>today||!finite(p.amount,Number.MIN_VALUE)||!Number.isSafeInteger(p.amount)||
      (p.method!==undefined&&!["Espèces","Orange Money","Mobile Money","Crédit fournisseur","Autre"].includes(p.method))||
      (p.quantity!==undefined&&p.quantity!==null&&p.quantity!==""&&(typeof p.quantity!=="number"||!qty(p.quantity)))) blockers.push("financial:purchase_amount_or_date_invalid");
    if (p&&p.productId!==undefined&&p.productId!==null&&p.productId!==""&&(typeof p.productId!=="string"||!products.has(p.productId))) blockers.push("financial:purchase_product_reference_invalid");
  }
  for (const e of rows("expenses")) if (!e||!validDate(e.date)||e.date>today||!finite(e.amount,Number.MIN_VALUE)||!Number.isSafeInteger(e.amount)||(e.method!==undefined&&!["Espèces","Orange Money","Mobile Money","Autre"].includes(e.method))) blockers.push("financial:expense_amount_or_date_invalid");
  for (const p of rows("products")) {
    for (const f of ["quantity","purchasePrice","salePrice","alertAt"]) { const v=p&&p[f]; if(v!==undefined&&v!==null&&v!==""&&!finite(v)) blockers.push("financial:product_numeric_field_invalid"); }
    for (const f of ["purchasePrice","salePrice"]) { const v=p&&p[f]; if(v!==undefined&&v!==null&&v!==""&&!Number.isSafeInteger(v)) blockers.push("financial:product_price_invalid"); }
    for (const f of ["quantity","alertAt"]) { const v=p&&p[f]; if(v!==undefined&&v!==null&&v!==""&&!qty(v)) blockers.push("financial:product_stock_field_invalid"); }
  }
  return {tables,blockers:[...new Set(blockers)],profilePresent:!!(profile&&typeof profile==="object"&&!Array.isArray(profile))};
}

export function createComptivaLegacyMigrationHandlers(deps={}) {
  const auth=deps.authenticate||authenticateFirebaseRequest;
  const read=deps.read||((env,path)=>firestoreDocumentRequest(env,path));
  const readOptional=async(env,path)=>{try{return await read(env,path);}catch(error){if(error?.status===404)return null;throw error;}};
  const begin=deps.begin||beginFirestoreTransaction, get=deps.get||getFirestoreDocumentInTransaction;
  const commit=deps.commit||commitFirestoreTransaction, rollback=deps.rollback||rollbackFirestoreTransaction;
  const now=deps.now||(()=>Date.now());

  async function parsePostBody(request) {
    if (request?.method !== "POST") throw Object.assign(new Error("Méthode non autorisée."), { status: 405 });
    let raw;
    try { raw = await request.text(); } catch (_) {
      throw Object.assign(new Error("Format de demande invalide."), { status: 400 });
    }
    if (typeof raw !== "string" || raw.length > 8192) {
      throw Object.assign(new Error("Demande trop volumineuse."), { status: 413 });
    }
    try {
      const body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid body");
      return body;
    } catch (_) {
      throw Object.assign(new Error("Format de demande invalide."), { status: 400 });
    }
  }

  async function context(request,env,body) {
    if (env?.COMPTIVA_ENVIRONMENT!=="test"||env?.FIREBASE_PROJECT_ID!=="comptiva-test") throw Object.assign(new Error("Service TEST indisponible."),{status:503});
    if (!safeId(body?.orgId)||!safeId(body?.storeId)) throw Object.assign(new Error("Organisation ou magasin invalide."),{status:400});
    const principal=await auth(request,env.FIREBASE_PROJECT_ID), uid=principal?.uid;
    if (!safeId(uid)||principal?.claims?.sub!==uid) throw Object.assign(new Error("Authentification requise."),{status:401});
    if (isComptivaCreatorPrincipal(principal)) {
      throw Object.assign(new Error("Le compte Créateur ne peut pas accéder à la migration commerçant."), { status: 403 });
    }
    return {uid,orgId:body.orgId,storeId:body.storeId,principal};
  }

  async function preview(env,ctx) {
    const root="organizations/"+ctx.orgId, sourcePath="users/"+ctx.uid+"/comptivaData/main";
    const [orgDoc,subDoc,storeDoc,sourceDoc]=await Promise.all([
      read(env,root),read(env,"merchantSubscriptions/"+ctx.uid),read(env,root+"/stores/"+ctx.storeId),read(env,sourcePath)
    ]);
    const org=decode(orgDoc),sub=decode(subDoc),store=decode(storeDoc),legacy=decode(sourceDoc);
    if (!org||org.ownerUid!==ctx.uid||org.status!=="active") throw Object.assign(new Error("Réservé au patron de cette organisation active."),{status:403});
    if (!active(sub,now())) throw Object.assign(new Error("Abonnement du patron inactif."),{status:403});
    if (!store||store.status!=="active") throw Object.assign(new Error("Magasin cible introuvable ou inactif."),{status:404});
    if (!legacy?.db) return {status:"no_legacy_data",writable:false,tables:{},blockers:[],profilePresent:false};
    const result=validateLegacy(legacy.db,now()), source=result;
    for (const table of TABLES) {
      const rows=Array.isArray(legacy.db[table])?legacy.db[table]:[];
      const ids=rows.filter(r=>r&&safeId(r.id)).map(r=>r.id);
      let collisions=0;
      for(let offset=0;offset<ids.length;offset+=200) {
        const docs=await Promise.all(ids.slice(offset,offset+200).map(id=>readOptional(env,root+"/stores/"+ctx.storeId+"/"+table+"/"+id)));
        collisions+=docs.filter(Boolean).length;
      }
      source.tables[table].collisions=collisions;
      if(collisions) source.blockers.push(table+":destination_id_collisions");
    }
    let profileCollision=false;
    if(result.profilePresent) {
      profileCollision=!!await readOptional(env,root+"/stores/"+ctx.storeId+"/settings/profile");
      if(profileCollision) source.blockers.push("profile:destination_collision");
    }
    const blockers=[...new Set(source.blockers)];
    return {status:blockers.length?"blocked":"preview_ready",writable:false,sourcePath,targetStoreId:ctx.storeId,
      tables:source.tables,blockers,sourceVersion:sourceDoc?.updateTime||null,
      profile:{present:result.profilePresent,collision:profileCollision},profilePresent:result.profilePresent};
  }

  async function handlePreview(request,env) {
    let body;try{body=await parsePostBody(request);}catch(e){return json({error:e.message},e.status||400);}
    let ctx;try{ctx=await context(request,env,body);}catch(e){return json({error:e.message},e.status||401);}
    try{return json(await preview(env,ctx));}catch(e){return json({error:e.message||"Prévisualisation impossible."},e.status||500);}
  }

  async function handleMigrate(request,env) {
    let body;try{body=await parsePostBody(request);}catch(e){return json({error:e.message},e.status||400);}
    if(body?.confirm!==true) return json({error:"Confirmez explicitement la migration."},400);
    let ctx;try{ctx=await context(request,env,body);}catch(e){return json({error:e.message},e.status||401);}
    const root="organizations/"+ctx.orgId, storePath=root+"/stores/"+ctx.storeId;
    const sourcePath="users/"+ctx.uid+"/comptivaData/main", jobPath=storePath+"/migrationJobs/legacy-main-v1";
    const subscriptionPath="merchantSubscriptions/"+ctx.uid";
    let tx,committed=false;
    try {
      const jobBefore=decode(await readOptional(env,jobPath));
      let expectedVersion=jobBefore?.sourceVersion||null;
      if (!jobBefore) {
        const checked=await preview(env,ctx);
        if(checked.status!=="preview_ready"||!checked.sourceVersion) return json({error:"La prévisualisation est bloquée. Corrigez les données avant toute copie.",preview:checked},409);
        expectedVersion=checked.sourceVersion;
      }
      const sourceDoc=await read(env,sourcePath), source=decode(sourceDoc)?.db;
      if(!source||sourceDoc.updateTime!==expectedVersion) return json({error:"Les données ont changé depuis la prévisualisation. Relancez la vérification.",},409);
      const records=[];
      const rawDbFields=sourceDoc?.fields?.db?.mapValue?.fields;
      for(const table of TABLES) {
        const rows=source[table]===undefined&&OPTIONAL.has(table)?[]:source[table];
        if(!Array.isArray(rows)) return json({error:"Le tableau historique "+table+" est invalide."},409);
        const rawRows=rawDbFields?.[table]?.arrayValue?.values;
        for(let i=0;i<rows.length;i++) {
          const row=rows[i];
          const rawFields=rawRows?.[i]?.mapValue?.fields;
          if(!rawFields||typeof rawFields!=="object"||Array.isArray(rawFields)) {
            return json({error:"Structure Firestore historique invalide pour "+table+"."},409);
          }
          records.push({table,id:row.id,data:row,rawFields});
        }
      }
      if(source.profile!==undefined) {
        const rawProfileFields=rawDbFields?.profile?.mapValue?.fields;
        if(!rawProfileFields||typeof rawProfileFields!=="object"||Array.isArray(rawProfileFields))
          return json({error:"Structure Firestore du profil historique invalide."},409);
        records.push({table:"settings",id:"profile",data:source.profile,rawFields:rawProfileFields});
      }
      const total=records.length;
      tx=await begin(env);
      const [current,job,org,store,sub]=await Promise.all([
        get(env,sourcePath,tx),get(env,jobPath,tx),get(env,root,tx),get(env,storePath,tx),get(env,"merchantSubscriptions/"+ctx.uid,tx)
      ]);
      if(!current||current.updateTime!==expectedVersion) return json({error:"La source a changé pendant la migration."},409);
      const od=decode(org),sd=decode(store),subd=decode(sub);
      if(!od||od.ownerUid!==ctx.uid||od.status!=="active"||!active(subd,now())) return json({error:"Organisation ou abonnement inactif."},403);
      if(!sd||sd.status!=="active") return json({error:"Magasin cible inactif."},404);
      const jd=decode(job);let cursor=0;
      if(jd?.status==="completed") {
        if(jd.sourceVersion!==expectedVersion||jd.organizationId!==ctx.orgId||jd.storeId!==ctx.storeId)
          return json({error:"Le marqueur de migration terminée ne correspond plus à la source ou au magasin."},409);
        const subscriptionData=decode(sub)||{};
        if(subscriptionData.legacyMigrationStatus!=="completed") {
          await commit(env,tx,[{type:"update",path:subscriptionPath,
            fields:{legacyMigrationStatus:str("completed"),legacyMigrationJobId:str("legacy-main-v1")},
            updateMask:["legacyMigrationStatus","legacyMigrationJobId"],
            transforms:[{fieldPath:"legacyMigrationCompletedAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]}]);
          committed=true;
        } else {
          await rollback(env,tx);committed=true;
        }
        return json({status:"completed",alreadyCompleted:true,migrated:jd.migrated,total:jd.total});
      }
      if(jd) {
        if(jd.sourceVersion!==expectedVersion||jd.total!==total||jd.migrationId!=="legacy-main-v1"||!Number.isSafeInteger(jd.cursor)||jd.cursor<0||jd.cursor>total)
          return json({error:"La migration en cours ne correspond plus à la source."},409);
        cursor=jd.cursor;
      }
      const chunk=records.slice(cursor,cursor+200);
      const dest=await Promise.all(chunk.map(r=>get(env,storePath+"/"+r.table+"/"+r.id,tx)));
      if(dest.some(Boolean)) return json({error:"Collision dans le magasin cible. Le lot n’a pas été copié."},409);
      const next=cursor+chunk.length,done=next>=total;
      const fields={
        migrationId:str("legacy-main-v1"),organizationId:str(ctx.orgId),storeId:str(ctx.storeId),
        sourcePath:str(sourcePath),sourceVersion:str(expectedVersion),total:integer(total),cursor:integer(next),migrated:integer(next),
        status:str(done?"completed":"in_progress")
      };
      const ops=chunk.map((r)=>({type:"create",path:storePath+"/"+r.table+"/"+r.id,fields:{
        ...r.rawFields,organizationId:str(ctx.orgId),storeId:str(ctx.storeId),legacyMigrationId:str("legacy-main-v1")
      },transforms:[{fieldPath:"migratedAt",setToServerValue:"REQUEST_TIME"}]}));
      if(jd) ops.push({type:"update",path:jobPath,fields,updateMask:Object.keys(fields),transforms:[{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
      else ops.push({type:"create",path:jobPath,fields:{...fields,createdBy:str(ctx.uid)},transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
      // Close the legacy browser-write path only in the same commit as the final
      // migration batch. Partial batches leave the source document writable.
      if(done) ops.push({type:"update",path:subscriptionPath,
        fields:{legacyMigrationStatus:str("completed"),legacyMigrationJobId:str("legacy-main-v1")},
        updateMask:["legacyMigrationStatus","legacyMigrationJobId"],
        transforms:[{fieldPath:"legacyMigrationCompletedAt",setToServerValue:"REQUEST_TIME"},{fieldPath:"updatedAt",setToServerValue:"REQUEST_TIME"}]});
      await commit(env,tx,ops);committed=true;
      return json({status:done?"completed":"in_progress",migrated:next,total,remaining:total-next,chunkSize:chunk.length,sourcePreserved:true});
    } catch(error) {
      // Keep client responses generic; emit only bounded diagnostic metadata for TEST Worker observability.
      console.error("COMPTIVA_TEST_LEGACY_MIGRATION_FAILED", {
        status: Number.isInteger(error?.status) ? error.status : null,
        code: typeof error?.code === "string" ? error.code.slice(0, 80) : null,
        reason: typeof error?.reason === "string" ? error.reason.slice(0, 200) : null,
        details: typeof error?.details === "string" ? error.details.slice(0, 200) : null
      });
      return json({
        error:"Migration impossible pour le moment. La source historique est conservée.",
        diagnostic:{
          status:Number.isInteger(error?.status)?error.status:null,
          code:typeof error?.code==="string"?error.code.slice(0,80):null,
          reason:typeof error?.reason==="string"?error.reason.slice(0,200):null,
          details:typeof error?.details==="string"?error.details.slice(0,200):null,
          message:typeof error?.message==="string"?error.message.slice(0,200):null
        }
      },500);
    }
    finally { if(tx&&!committed) try{await rollback(env,tx);}catch(_){} }
  }
  return {handlePreview,handleMigrate};
}

const handlers=createComptivaLegacyMigrationHandlers();
export const handleComptivaPreviewLegacyMigration=handlers.handlePreview;
export const handleComptivaMigrateLegacyData=handlers.handleMigrate;
