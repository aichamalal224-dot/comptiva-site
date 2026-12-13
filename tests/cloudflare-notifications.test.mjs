import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaMarkNotificationReadHandler } from "../cloudflare-notifications.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const principal={uid:"merchant-1",claims:{sub:"merchant-1"}};
const req=body=>new Request("https://worker.test/api/notifications/read",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
test("marks only authenticated user's notification as read",async()=>{let path,writes;const handler=createComptivaMarkNotificationReadHandler({authenticate:async()=>principal,begin:async()=>"tx",get:async(_e,p)=>{path=p;return {fields:{status:{stringValue:"unread"}}};},commit:async(_e,_tx,w)=>{writes=w;},rollback:async()=>{}});const response=await handler(req({notificationId:"event-1"}),env);assert.equal(response.status,200);assert.equal(path,"userNotifications/merchant-1/items/event-1");assert.equal(writes[0].fields.status.stringValue,"read");});
test("rejects forged fields and Production environment",async()=>{const handler=createComptivaMarkNotificationReadHandler({authenticate:async()=>principal});assert.equal((await handler(req({notificationId:"event-1",uid:"victim"}),env)).status,400);assert.equal((await handler(req({notificationId:"event-1"}),{COMPTIVA_ENVIRONMENT:"production",FIREBASE_PROJECT_ID:"comptiva-6c3cb"})).status,503);});
