import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaMarkNotificationReadHandler } from "../cloudflare-notifications.mjs";

const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"merchant-1",claims:{sub:"merchant-1",email:"merchant@example.test"}};
const request=body=>new Request("https://worker.test/api/notifications/read",{
 method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
});
const encoded=status=>({fields:{status:{stringValue:status},title:{stringValue:"Rappel"}}});

test("marks only the authenticated user's notification as read",async()=>{
 let readPath,writes;
 const handler=createComptivaMarkNotificationReadHandler({
  authenticate:async()=>principal,
  begin:async()=> "tx",
  get:async(_env,path)=>{readPath=path;return encoded("unread");},
  commit:async(_env,_tx,operations)=>{writes=operations;},
  rollback:async()=>{throw new Error("rollback should not run after commit");}
 });
 const response=await handler(request({notificationId:"event-1"}),env);
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,alreadyRead:false});
 assert.equal(readPath,"userNotifications/merchant-1/items/event-1");
 assert.equal(writes.length,1);
 assert.equal(writes[0].path,readPath);
 assert.deepEqual(writes[0].fields,{status:{stringValue:"read"}});
 assert.deepEqual(writes[0].updateMask,["status"]);
 assert.deepEqual(writes[0].transforms.map(item=>item.fieldPath),["readAt","updatedAt"]);
});

test("already-read notification is idempotent and does not write again",async()=>{
 let commits=0,rollbacks=0;
 const handler=createComptivaMarkNotificationReadHandler({
  authenticate:async()=>principal,begin:async()=> "tx",
  get:async()=>encoded("read"),
  commit:async()=>{commits++;},
  rollback:async()=>{rollbacks++;}
 });
 const response=await handler(request({notificationId:"event-1"}),env);
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,alreadyRead:true});
 assert.equal(commits,0);
 assert.equal(rollbacks,1);
});

test("rejects forged recipient IDs, client-selected status and production environment",async()=>{
 let authCalls=0;
 const handler=createComptivaMarkNotificationReadHandler({
  authenticate:async()=>{authCalls++;return principal;}
 });
 assert.equal((await handler(request({notificationId:"event-1",uid:"victim"}),env)).status,400);
 assert.equal((await handler(request({notificationId:"event-1",status:"unread"}),env)).status,400);
 assert.equal(authCalls,0);
 const productionHandler=createComptivaMarkNotificationReadHandler({
  authenticate:async()=>principal,
  begin:async()=> "tx-production",
  get:async()=>encoded("unread"),
  commit:async()=>{},
  rollback:async()=>{}
 });
 assert.equal((await productionHandler(request({notificationId:"event-1"}),{
  COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"
 })).status,200);
 assert.equal((await handler(request({notificationId:"event-1"}),{
  COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-test"
 })).status,503);
});

test("Creator identified by verified email marks notification under canonical Creator UID",async()=>{
 const creator={uid:"creator-email-uid",claims:{
  sub:"creator-email-uid",email:"mamadoumalald214@gmail.com",email_verified:true
 }};
 let readPath,writtenPath;
 const handler=createComptivaMarkNotificationReadHandler({
  authenticate:async()=>creator,
  begin:async()=> "tx-creator",
  get:async(_env,path)=>{readPath=path;return encoded("unread");},
  commit:async(_env,_tx,operations)=>{writtenPath=operations[0].path;},
  rollback:async()=>{}
 });
 const response=await handler(request({notificationId:"support_event"}),env);
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,alreadyRead:false});
 const expected="userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_event";
 assert.equal(readPath,expected);
 assert.equal(writtenPath,expected);
});
