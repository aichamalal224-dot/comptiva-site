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


test("new merchant support ticket creates a Creator notification atomically",async()=>{
 let writes;
 const ids=["ticket-1","message-1"];
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  readDocument:async()=>({uid:"merchant-1",email:"merchant@example.test",displayName:"Boutique A"}),
  uuid:()=>ids.shift(),
  begin:async()=> "tx",
  commit:async(_env,_tx,operations)=>{writes=operations;},
  rollback:async()=>{}
 });
 const response=await handlers.send(new Request("https://worker.test/api/support/messages",{
  method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({subject:"Problème de stock",category:"Assistance",body:"Bonjour, j’ai besoin d’aide."})
 }),env);
 assert.equal(response.status,201);
 assert.equal(writes.length,3);
 assert.equal(writes[2].path,"userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_message-1");
 assert.equal(writes[2].fields.type.stringValue,"support");
 assert.equal(writes[2].fields.event.stringValue,"support_message");
 assert.equal(writes[2].fields.status.stringValue,"unread");
 assert.equal(writes[2].fields.ticketId.stringValue,"ticket-1");
});

test("support replies notify the other participant without allowing merchant impersonation",async()=>{
 const creator={uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{
  sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",email_verified:true,email:"mamadoumalald214@gmail.com"
 }};
 let writes;
 const creatorHandlers=createComptivaSupportHandlers({
  authenticate:async()=>creator,
  uuid:()=>"message-creator",
  begin:async()=> "tx",
  getTx:async()=>doc("supportTickets/t-1",{merchantUid:"merchant-1",subject:"Commande"}),
  commit:async(_env,_tx,operations)=>{writes=operations;},
  rollback:async()=>{}
 });
 const creatorResponse=await creatorHandlers.send(new Request("https://worker.test/api/support/messages",{
  method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({ticketId:"t-1",body:"Nous avons bien reçu votre demande."})
 }),env);
 assert.equal(creatorResponse.status,200);
 assert.equal(writes.length,3);
 assert.equal(writes[2].path,"userNotifications/merchant-1/items/support_message-creator");
 assert.equal(writes[2].fields.event.stringValue,"support_reply");
 assert.equal(writes[2].fields.title.stringValue,"Réponse du support COMPTIVA");

 let merchantWrites;
 const merchantHandlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  uuid:()=>"message-merchant",
  begin:async()=> "tx",
  getTx:async()=>doc("supportTickets/t-1",{merchantUid:"merchant-1",subject:"Commande"}),
  commit:async(_env,_tx,operations)=>{merchantWrites=operations;},
  rollback:async()=>{}
 });
 const merchantResponse=await merchantHandlers.send(new Request("https://worker.test/api/support/messages",{
  method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({ticketId:"t-1",body:"Merci pour votre retour."})
 }),env);
 assert.equal(merchantResponse.status,200);
 assert.equal(merchantWrites[2].path,"userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_message-merchant");
 assert.equal(merchantWrites[2].fields.event.stringValue,"support_message");
});

 
test("missing merchant directory is reported as an unregistered account, not a Firestore outage",async()=>{
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  readDocument:async()=>{const error=new Error("not found");error.status=404;error.code="NOT_FOUND";throw error;}
 });
 const response=await handlers.send(new Request("https://worker.test/api/support/messages",{
  method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({subject:"Assistance",category:"Compte",body:"Bonjour"})
 }),env);
 assert.equal(response.status,403);
 assert.deepEqual(await response.json(),{error:"Compte commerçant introuvable."});
});

test("Firestore permission and service errors remain unavailable",async()=>{
 const handlers=createComptivaSupportHandlers({
  authenticate:async()=>principal,
  readDocument:async()=>{const error=new Error("forbidden");error.status=403;error.code="PERMISSION_DENIED";throw error;}
 });
 const response=await handlers.send(new Request("https://worker.test/api/support/messages",{
  method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({subject:"Assistance",category:"Compte",body:"Bonjour"})
 }),env);
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"Vérification du compte commerçant temporairement indisponible."});
});
