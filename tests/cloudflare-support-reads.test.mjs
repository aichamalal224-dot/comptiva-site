import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSupportHandlers, createComptivaPaymentRequestListHandler } from "../cloudflare-support-payment-reads.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"merchant-1",claims:{sub:"merchant-1",email:"merchant@example.test"}};
const fields=value=>Object.fromEntries(Object.entries(value).map(([k,v])=>[k,
  typeof v==="string"?{stringValue:v}:typeof v==="number"?{integerValue:String(v)}:
  typeof v==="boolean"?{booleanValue:v}:{nullValue:null}]));
const doc=(name,value)=>({name,fields:fields(value)});
const req=url=>new Request(url,{method:"GET"});

test("support ticket list sorts in memory and preserves response shape",async()=>{
 let options;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  readDocument:async()=>({uid:"merchant-1"}),
  query:async(_env,path,opts)=>{assert.equal(path,"supportTickets");options=opts;return[
   doc("supportTickets/t-1",{subject:"Commande",category:"Stock",status:"answered",merchantUid:"merchant-1",merchantEmail:"m@test",updatedAt:1765000000000})
  ];}
 });
 const response=await handlers.tickets(req("https://worker.test/api/support/tickets"),env);
 const body=await response.json();
 assert.equal(response.status,200);
 assert.equal(options.orderBy,undefined);
 assert.equal(options.limit,100);
 assert.deepEqual(body,{ok:true,tickets:[{
  id:"t-1",subject:"Commande",category:"Stock",status:"answered",statusLabel:"Répondu",
  merchantUid:"merchant-1",merchantEmail:"m@test",updatedAt:new Date(1765000000000).toLocaleString("fr-FR")
 }]});
});

test("support conversation returns only Firebase-compatible message fields",async()=>{
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  readDocument:async()=>({merchantUid:"merchant-1",subject:"Commande"}),
  query:async(_env,path,opts)=>{
   assert.equal(path,"supportTickets/t-1/messages");
   assert.deepEqual(opts.orderBy,[{fieldPath:"createdAt",direction:"ASCENDING"}]);
   assert.equal(opts.limit,100);
   return[doc("supportTickets/t-1/messages/m-1",{authorRole:"creator",body:"Bien reçu",createdAt:1765000000000})];
  }
 });
 const response=await handlers.conversation(req("https://worker.test/api/support/conversation?ticketId=t-1"),env);
 const body=await response.json();
 assert.equal(response.status,200);
 assert.deepEqual(body,{ok:true,messages:[{
  authorRole:"creator",body:"Bien reçu",createdAt:new Date(1765000000000).toLocaleString("fr-FR")
 }]});
});

test("merchant payment request list respects Firestore 100-row query limit",async()=>{
 let options;
 const handler=createComptivaPaymentRequestListHandler({
  authenticate:async()=>principal,
  readDocument:async()=>({uid:"merchant-1"}),
  query:async(_env,path,opts)=>{
   assert.equal(path,"merchantPaymentRequests");options=opts;
   return[
    doc("merchantPaymentRequests/older",{merchantUid:"merchant-1",business:"Boutique A",amount:75000,currency:"GNF",status:"pending_manual_verification",createdAt:1765000000000}),
    doc("merchantPaymentRequests/newer",{merchantUid:"merchant-1",business:"Boutique B",amount:75000,currency:"GNF",status:"pending_manual_verification",createdAt:1766000000000})
   ];
  }
 });
 const response=await handler(req("https://worker.test/api/payments/requests"),env);
 const body=await response.json();
 assert.equal(response.status,200);
 assert.equal(options.limit,100);
 assert.equal(options.orderBy,undefined);
 assert.deepEqual(body,{ok:true,requests:[
  {id:"newer",merchantUid:"merchant-1",merchantEmail:"",business:"Boutique B",phone:"",reference:"",method:"",
   amount:75000,currency:"GNF",status:"pending_manual_verification",paymentConfirmed:false,reviewNote:"",
   createdAt:new Date(1766000000000).toISOString()},
  {id:"older",merchantUid:"merchant-1",merchantEmail:"",business:"Boutique A",phone:"",reference:"",method:"",
   amount:75000,currency:"GNF",status:"pending_manual_verification",paymentConfirmed:false,reviewNote:"",
   createdAt:new Date(1765000000000).toISOString()}
 ]});
});

const creatorPrincipal={uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",email:"mamadoumalald214@gmail.com",email_verified:true}};
const ticketFields=fields({merchantUid:"merchant-1",merchantEmail:"merchant@example.test",subject:"Stock",category:"Assistance",status:"open"});
const post=(url,body)=>new Request(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});

test("nouveau ticket commerçant notifie le Créateur dans la même transaction",async()=>{
 let committed;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,readDocument:async()=>({uid:"merchant-1",email:"merchant@example.test",displayName:"Boutique test"}),
  uuid:(()=>{const ids=["ticket-1","message-1"];return()=>ids.shift()})(),
  begin:async()=>"tx",commit:async(_env,_tx,writes)=>{committed=writes},rollback:async()=>{}
 });
 const response=await handlers.send(post("https://worker.test/api/support/messages",{subject:"Stock",category:"Assistance",body:"Besoin d'aide"}),env);
 assert.equal(response.status,201);
 assert.equal(committed.length,3);
 const notice=committed.find(write=>write.path==="userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_message-1");
 assert.equal(notice.fields.event.stringValue,"support_message_received");
 assert.equal(notice.fields.relatedId.stringValue,"ticket-1");
});

test("réponse commerçant notifie le Créateur atomiquement",async()=>{
 let committed;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,begin:async()=>"tx",
  getTx:async()=>({fields:ticketFields}),
  commit:async(_env,_tx,writes)=>{committed=writes},rollback:async()=>{},uuid:()=>"message-merchant"
 });
 const response=await handlers.send(post("https://worker.test/api/support/messages",{ticketId:"ticket-1",body:"Voici mon complément"}),env);
 assert.equal(response.status,200);
 const notice=committed.find(write=>write.path==="userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_message-merchant");
 assert.equal(notice.fields.event.stringValue,"support_message_received");
 assert.equal(notice.fields.relatedId.stringValue,"ticket-1");
});

test("réponse Créateur notifie uniquement le commerçant destinataire",async()=>{
 let committed;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>creatorPrincipal,begin:async()=>"tx",
  getTx:async()=>({fields:ticketFields}),
  commit:async(_env,_tx,writes)=>{committed=writes},rollback:async()=>{},uuid:()=>"message-creator"
 });
 const response=await handlers.send(post("https://worker.test/api/support/messages",{ticketId:"ticket-1",body:"Nous avons répondu"}),env);
 assert.equal(response.status,200);
 const notice=committed.find(write=>write.path==="userNotifications/merchant-1/items/support_message-creator");
 assert.equal(notice.fields.event.stringValue,"support_reply_received");
 assert.equal(notice.fields.relatedId.stringValue,"ticket-1");
 assert.equal(committed.some(write=>write.path.startsWith("userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/")),false);
});

test("new support ticket returns 403 only when merchant directory document is absent",async()=>{
 const handlers=createComptivaSupportHandlers({authenticate:async()=>principal,readDocument:async()=>null});
 const response=await handlers.send(post("https://worker.test/api/support/messages",{subject:"Stock",category:"Assistance",body:"Besoin d'aide"}),env);
 assert.equal(response.status,403);
 assert.deepEqual(await response.json(),{error:"Compte commerçant introuvable."});
});
test("new support ticket returns 503 when merchant directory verification fails operationally",async()=>{
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  readDocument:async()=>{const error=new Error("Firestore unavailable");error.status=503;error.code="UNAVAILABLE";throw error;}
 });
 const response=await handlers.send(post("https://worker.test/api/support/messages",{subject:"Stock",category:"Assistance",body:"Besoin d'aide"}),env);
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"Vérification du compte commerçant temporairement indisponible."});
});


test("merchant cannot read another merchant's support conversation",async()=>{
 let queried=false;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>({uid:"merchant-2",claims:{sub:"merchant-2",email:"other@example.test"}}),
  readDocument:async()=>({merchantUid:"merchant-1",subject:"Stock"}),
  query:async()=>{queried=true;return[];}
 });
 const response=await handlers.conversation(req("https://worker.test/api/support/conversation?ticketId=t-1"),env);
 assert.equal(response.status,403);
 assert.equal(queried,false);
});

test("merchant cannot reply to another merchant's support ticket",async()=>{
 let committed=false;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>({uid:"merchant-2",claims:{sub:"merchant-2",email:"other@example.test"}}),
  begin:async()=>"tx",
  getTx:async()=>({fields:ticketFields}),
  commit:async()=>{committed=true;},
  rollback:async()=>{}
 });
 const response=await handlers.send(post("https://worker.test/api/support/messages",{ticketId:"ticket-1",body:"Message non autorisé"}),env);
 assert.equal(response.status,403);
 assert.equal(committed,false);
});

test("unverified account cannot impersonate Creator by email",async()=>{
 let committed=false;
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>({uid:"intruder",claims:{sub:"intruder",email:"mamadoumalald214@gmail.com",email_verified:false}}),
  begin:async()=>"tx",
  getTx:async()=>({fields:ticketFields}),
  commit:async()=>{committed=true;},
  rollback:async()=>{}
 });
 const response=await handlers.send(post("https://worker.test/api/support/messages",{ticketId:"ticket-1",body:"Usurpation"}),env);
 assert.equal(response.status,403);
 assert.equal(committed,false);
});


test("support ticket endpoints reject unauthenticated requests",async()=>{
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>{throw new Error("invalid token");}
 });
 const listResponse=await handlers.tickets(req("https://worker.test/api/support/tickets"),env);
 const conversationResponse=await handlers.conversation(req("https://worker.test/api/support/conversation?ticketId=t-1"),env);
 const sendResponse=await handlers.send(post("https://worker.test/api/support/messages",{subject:"Stock",category:"Assistance",body:"Bonjour"}),env);
 assert.equal(listResponse.status,401);
 assert.equal(conversationResponse.status,401);
 assert.equal(sendResponse.status,401);
});
