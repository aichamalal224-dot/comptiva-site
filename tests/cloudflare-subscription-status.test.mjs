import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSubscriptionStatusHandler } from "../cloudflare-subscription-status.mjs";
const env={COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"};
const creator={uid:"creator-1",claims:{sub:"creator-1",email:"mamadoumalald214@gmail.com",email_verified:true}};
function enc(data){return {fields:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,typeof v==="string"?{stringValue:v}:typeof v==="number"?{integerValue:String(v)}:{nullValue:null}]))}}
function request(body){return new Request("https://worker.test/api/admin/subscriptions/status",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})}
function fixture(subscription,principal=creator){
 const docs={"merchantDirectory/m1":enc({uid:"m1"}),"merchantSubscriptions/m1":enc(subscription)};
 let writes;
 const handler=createComptivaSubscriptionStatusHandler({authenticate:async()=>principal,beginTransaction:async()=>"tx",getDocument:async(_e,path)=>docs[path]||null,commitTransaction:async(_e,_t,w)=>{writes=w},rollbackTransaction:async()=>{},now:()=>Date.parse("2026-12-11T12:00:00Z"),uuid:()=>"audit-1"});
 return {handler,getWrites:()=>writes};
}
test("Creator suspends a current paid subscription and writes audit",async()=>{
 const {handler,getWrites}=fixture({uid:"m1",status:"paid",paidUntil:Date.parse("2027-01-01T00:00:00Z")});
 const r=await handler(request({merchantUid:"m1",action:"suspend",note:"Demande du commerçant."}),env);
 assert.equal(r.status,200);assert.equal((await r.json()).status,"suspended");
 assert.equal(getWrites().length,2);assert.equal(getWrites()[0].fields.suspendedFromStatus.stringValue,"paid");
 assert.equal(getWrites()[1].fields.action.stringValue,"merchant_subscription_suspended");
});
test("resume restores only a still-valid paid or trial subscription",async()=>{
 const paid=fixture({uid:"m1",status:"suspended",suspendedFromStatus:"paid",paidUntil:Date.parse("2027-01-01T00:00:00Z")});
 const p=await paid.handler(request({merchantUid:"m1",action:"resume",note:"Régularisé."}),env);
 assert.equal((await p.json()).status,"paid");
 const expired=fixture({uid:"m1",status:"suspended",suspendedFromStatus:"trial",trialEnd:Date.parse("2026-12-01T00:00:00Z")});
 const e=await expired.handler(request({merchantUid:"m1",action:"resume",note:"Contrôle."}),env);
 assert.equal((await e.json()).status,"expired");
});
test("rejects non-Creator, missing note and invalid transitions",async()=>{
 const bad=fixture({uid:"m1",status:"paid",paidUntil:Date.parse("2027-01-01T00:00:00Z")},{uid:"m1",claims:{sub:"m1"}});
 assert.equal((await bad.handler(request({merchantUid:"m1",action:"suspend",note:"x"}),env)).status,403);
 const {handler}=fixture({uid:"m1",status:"paid",paidUntil:Date.parse("2027-01-01T00:00:00Z")});
 assert.equal((await handler(request({merchantUid:"m1",action:"suspend",note:""}),env)).status,400);
 assert.equal((await handler(request({merchantUid:"m1",action:"resume",note:"x"}),env)).status,409);
});
