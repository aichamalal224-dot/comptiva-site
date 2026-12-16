/**
 * COMPTIVA support and payment-request reads/writes on isolated TEST Worker.
 * All identity comes from verified Firebase ID tokens; Firestore service-account
 * access is preceded by explicit ownership/Creator checks.
 */
import {
  authenticateFirebaseRequest, firestoreDocumentRequest, firestoreCollectionQuery,
  beginFirestoreTransaction, commitFirestoreTransaction, getFirestoreDocumentInTransaction,
  rollbackFirestoreTransaction
} from "./cloudflare-firebase.mjs";
import { decodeFields } from "./cloudflare-authorization.mjs";
import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";

const CREATOR_UID = "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2";
const CREATOR_EMAIL = "mamadoumalald214@gmail.com";
const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const s = value => ({ stringValue: String(value ?? "") });
const b = value => ({ booleanValue: !!value });
const json = (data, status=200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" }
});
const decode = doc => doc && doc.fields ? decodeFields(doc.fields) : null;
const isCreator = p => !!p && !!p.claims && p.claims.sub === p.uid &&
  (p.uid === CREATOR_UID || (p.claims.email_verified === true &&
   String(p.claims.email || "").trim().toLowerCase() === CREATOR_EMAIL));
const envOk = isSupportedComptivaEnvironment;
const firestoreDiagnosticReason = error => {
  const reason = error && (error.reason || error.details || error.message);
  return typeof reason === "string" ? reason.replace(/[\r\n\t]/g, " ").slice(0, 200) : null;
};

function supportNotificationWrite({recipientUid, messageId, ticketId, event, title, message}) {
  const notificationId = "support_" + messageId;
  if (!safeId(recipientUid) || !safeId(notificationId) || !safeId(ticketId)) {
    throw new Error("Identifiant de notification invalide.");
  }
  return {
    type: "create",
    path: "userNotifications/" + recipientUid + "/items/" + notificationId,
    fields: {
      type: s("support"), event: s(event), title: s(title),
      message: s(String(message || "").slice(0, 180)),
      status: s("unread"), ticketId: s(ticketId)
    },
    transforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  };
}
async function principalFor(request, env) {
  return authenticateFirebaseRequest(request, env.FIREBASE_PROJECT_ID);
}
async function runAtomic(env, writes, transaction = {}) {
  const begin = transaction.begin || beginFirestoreTransaction;
  const commit = transaction.commit || commitFirestoreTransaction;
  const rollback = transaction.rollback || rollbackFirestoreTransaction;
  const tx = await begin(env);
  let committed = false;
  try {
    await commit(env, tx, writes);
    committed = true;
  } finally {
    if (!committed) { try { await rollback(env, tx); } catch (_) {} }
  }
}

export function createComptivaSupportHandlers(deps={}) {
  const auth = deps.authenticate || principalFor;
  const read = deps.readDocument || (async (env,path) => decode(await firestoreDocumentRequest(env,path,{method:"GET"})));
  const query = deps.query || firestoreCollectionQuery;
  const uuid = deps.uuid || (() => crypto.randomUUID());
  const begin = deps.begin || beginFirestoreTransaction;
  const getTx = deps.getTx || getFirestoreDocumentInTransaction;
  const commit = deps.commit || commitFirestoreTransaction;
  const rollback = deps.rollback || rollbackFirestoreTransaction;

  async function send(request, env) {
    if (request.method !== "POST" || !envOk(env)) return json({error:"Service Assistance indisponible ou environnement Firebase incompatible."},503);
    let body; try { const raw=await request.text(); if(raw.length>5000) return json({error:"Demande trop volumineuse."},413); body=JSON.parse(raw); } catch (_) { return json({error:"Format invalide."},400); }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(k=>!["body","ticketId","subject","category"].includes(k))) return json({error:"Informations invalides."},400);
    const message = typeof body.body==="string" ? body.body.trim() : "";
    const ticketId = body.ticketId === undefined ? "" : body.ticketId;
    if (!message || message.length>3000 || (ticketId && !safeId(ticketId))) return json({error:"Message ou ticket invalide."},400);
    let p; try { p=await auth(request,env); } catch (_) { return json({error:"Authentification requise."},401); }
    const creator = isCreator(p);
    if (!ticketId) {
      if (creator) return json({error:"Le Créateur ne peut pas ouvrir une demande commerçant."},403);
      const subject=typeof body.subject==="string"?body.subject.trim():"";
      const category=typeof body.category==="string"?body.category.trim():"";
      if (!subject || subject.length>120 || !category || category.length>80) return json({error:"Titre ou catégorie invalide."},400);
      let directory;
      try {
        directory=await read(env,"merchantDirectory/"+p.uid);
      } catch (error) {
        // A missing directory entry is an account-provisioning problem, not a
        // Firestore outage. Keep operational diagnostics free of merchant data.
        if (error && error.status === 404) {
          directory = null;
        } else {
          console.error("COMPTIVA_SUPPORT_DIRECTORY_READ_FAILED", JSON.stringify({
            environment: env.COMPTIVA_ENVIRONMENT,
            projectId: env.FIREBASE_PROJECT_ID,
            errorName: error && error.name || "Error",
            firestoreStatus: Number.isInteger(error && error.status) ? error.status : null,
            firestoreCode: typeof (error && error.code) === "string" ? error.code : "UNKNOWN",
            firestoreReason: typeof (error && error.reason) === "string"
              ? error.reason.replace(/[\r\n\t]/g, " ").slice(0, 200) : null
          }));
          return json({error:"Vérification du compte commerçant temporairement indisponible."},503);
        }
      }
      if (!directory || directory.uid!==p.uid) return json({error:"Compte commerçant introuvable."},403);
      const id=uuid(), messageId=uuid();
      if(!safeId(id)||!safeId(messageId)) return json({error:"Identifiant invalide."},500);
      const ticketPath="supportTickets/"+id;
      try {
        await runAtomic(env,[
          {type:"create",path:ticketPath,fields:{
            merchantUid:s(p.uid),merchantEmail:s(directory.email || p.claims.email || ""),
            merchantName:s(directory.displayName || ""),subject:s(subject),category:s(category),status:s("open")
          },transforms:["createdAt","updatedAt","lastMessageAt"].map(fieldPath=>({fieldPath,setToServerValue:"REQUEST_TIME"}))},
          {type:"create",path:ticketPath+"/messages/"+messageId,fields:{
            authorUid:s(p.uid),authorRole:s("merchant"),body:s(message)
          },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
          supportNotificationWrite({
            recipientUid:CREATOR_UID,messageId,ticketId:id,event:"support_message",
            title:"Nouveau message commerçant",message:subject+" — "+message
          })
        ], {begin,commit,rollback});
        return json({ok:true,ticketId:id},201);
      } catch (_) { return json({error:"Envoi impossible pour le moment."},500); }
    }
    const ticketPath="supportTickets/"+ticketId;
    let tx=null, done=false;
    try {
      tx=await begin(env);
      const ticket=decode(await getTx(env,ticketPath,tx));
      if(!ticket) return json({error:"Demande introuvable."},404);
      if(!creator && ticket.merchantUid!==p.uid) return json({error:"Accès refusé."},403);
      const messageId=uuid(); if(!safeId(messageId)) return json({error:"Identifiant invalide."},500);
      await commit(env,tx,[
        {type:"create",path:ticketPath+"/messages/"+messageId,fields:{
          authorUid:s(p.uid),authorRole:s(creator?"creator":"merchant"),body:s(message)
        },transforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]},
        {type:"update",path:ticketPath,fields:{status:s(creator?"answered":"open")},updateMask:["status"],
          transforms:["updatedAt","lastMessageAt"].map(fieldPath=>({fieldPath,setToServerValue:"REQUEST_TIME"}))},
        supportNotificationWrite({
          recipientUid:creator?ticket.merchantUid:CREATOR_UID,messageId,ticketId,event:creator?"support_reply":"support_message",
          title:creator?"Réponse du support COMPTIVA":"Nouveau message commerçant",
          message:(creator?"":(String(ticket.subject||"Assistance")+" — "))+message
        })
      ]);
      done=true;
      return json({ok:true,ticketId},200);
    } catch (_) { return json({error:"Envoi impossible pour le moment."},500); }
    finally { if(tx&&!done) try{await rollback(env,tx);}catch(_){} }
  }

  async function tickets(request,env) {
    if(request.method!=="GET" || !envOk(env)) return json({error:"Service Assistance indisponible ou environnement Firebase incompatible."},503);
    let p; try{p=await auth(request,env);}catch(_){return json({error:"Authentification requise."},401);}
    const creator=isCreator(p);
    if(!creator) {
      let directory;
      try { directory=await read(env,"merchantDirectory/"+p.uid); }
      catch (error) {
        // Keep history-read diagnostics aligned with first-message diagnostics.
        // Never log merchant identifiers, tokens, or document contents.
        console.error("COMPTIVA_SUPPORT_DIRECTORY_READ_FAILED", JSON.stringify({
          operation: "tickets",
          environment: env.COMPTIVA_ENVIRONMENT,
          projectId: env.FIREBASE_PROJECT_ID,
          errorName: error && error.name || "Error",
          firestoreStatus: Number.isInteger(error && error.status) ? error.status : null,
          firestoreCode: typeof (error && error.code) === "string" ? error.code : "UNKNOWN",
          firestoreReason: typeof (error && error.reason) === "string"
            ? error.reason.replace(/[\\r\\n\\t]/g, " ").slice(0, 200) : null
        }));
        return json({error:"Vérification du compte commerçant temporairement indisponible."},503);
      }
      if(!directory || directory.uid!==p.uid) return json({error:"Compte commerçant introuvable."},403);
    }
    try {
      const docs=await query(env,"supportTickets",{
        ...(creator?{}:{where:{fieldPath:"merchantUid",op:"EQUAL",value:s(p.uid)}}),
        limit:100
      });
      const rows=docs.map(d=>{
        const v=decode(d)||{};
        return {id:d.name.split("/").pop(),subject:v.subject||"",category:v.category||"",
          status:v.status||"open",
          statusLabel:v.status==="answered"?"Répondu":v.status==="resolved"?"Résolu":"En cours",
          merchantUid:v.merchantUid||"",merchantEmail:v.merchantEmail||"",
          updatedAt:Number.isFinite(v.updatedAt)&&v.updatedAt?new Date(v.updatedAt).toLocaleString("fr-FR"):"",
          _sortUpdatedAt:Number.isFinite(v.updatedAt)?v.updatedAt:0};
      }).sort((a,b)=>b._sortUpdatedAt-a._sortUpdatedAt)
        .map(({_sortUpdatedAt,...ticket})=>ticket);
      return json({ok:true,tickets:rows});
    } catch(_){return json({error:"Lecture des demandes impossible."},500);}
  }

  async function conversation(request,env) {
    if(request.method!=="GET" || !envOk(env)) return json({error:"Service Assistance indisponible ou environnement Firebase incompatible."},503);
    const id=new URL(request.url).searchParams.get("ticketId");
    if(!safeId(id)) return json({error:"Identifiant de demande invalide."},400);
    let p; try{p=await auth(request,env);}catch(_){return json({error:"Authentification requise."},401);}
    try {
      const ticket=await read(env,"supportTickets/"+id);
      if(!ticket) return json({error:"Demande introuvable."},404);
      if(!isCreator(p) && ticket.merchantUid!==p.uid) return json({error:"Accès refusé."},403);
      const docs=await query(env,"supportTickets/"+id+"/messages",{orderBy:[{fieldPath:"createdAt",direction:"ASCENDING"}],limit:100});
      const messages=docs.map(d=>{
        const v=decode(d)||{};
        return {authorRole:v.authorRole==="creator"?"creator":"merchant",body:v.body||"",
          createdAt:Number.isFinite(v.createdAt)&&v.createdAt?new Date(v.createdAt).toLocaleString("fr-FR"):""};
      });
      return json({ok:true,messages});
    }catch(_){return json({error:"Lecture de la conversation impossible."},500);}
  }
  return Object.freeze({send,tickets,conversation});
}

export function createComptivaPaymentRequestListHandler(deps={}) {
  const auth=deps.authenticate||principalFor;
  const read=deps.readDocument||(async(env,path)=>decode(await firestoreDocumentRequest(env,path,{method:"GET"})));
  const query=deps.query||firestoreCollectionQuery;
  return async function handle(request,env) {
    if(request.method!=="GET" || !envOk(env)) return json({error:"Service Assistance indisponible ou environnement Firebase incompatible."},503);
    let p; try{p=await auth(request,env);}catch(_){return json({error:"Authentification requise."},401);}
    const creator=isCreator(p);
    if(!creator) {
      const directory=await read(env,"merchantDirectory/"+p.uid);
      if(!directory || directory.uid!==p.uid) return json({error:"Compte commerçant introuvable."},403);
    }
    try {
      const docs=await query(env,"merchantPaymentRequests",{
        ...(creator?{}:{where:{fieldPath:"merchantUid",op:"EQUAL",value:s(p.uid)}}),
        limit:100
      });
      const requests=docs.map(d=>{
        const v=decode(d)||{};
        return {id:d.name.split("/").pop(),merchantUid:v.merchantUid||"",merchantEmail:v.merchantEmail||"",
          business:v.business||"",phone:v.phone||"",reference:v.reference||"",method:v.method||"",
          amount:v.amount||75000,currency:v.currency||"GNF",status:v.status||"unknown",
          paymentConfirmed:v.paymentConfirmed===true,reviewNote:v.reviewNote||"",
          createdAt:Number.isFinite(v.createdAt)?new Date(v.createdAt).toISOString():null};
      }).sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
      return json({ok:true,requests},200);
    }catch(_){return json({error:"Lecture des demandes de paiement impossible."},500);}
  };
}

const support=createComptivaSupportHandlers();
export const handleComptivaSendSupportMessage=support.send;
export const handleComptivaGetSupportTickets=support.tickets;
export const handleComptivaGetSupportConversation=support.conversation;
export const handleComptivaGetMerchantPaymentRequests=createComptivaPaymentRequestListHandler();
