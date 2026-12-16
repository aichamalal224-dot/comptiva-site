import test from "node:test";
import assert from "node:assert/strict";
import {
  buildComptivaSubscriptionReminderEvents,
  createComptivaSubscriptionReminderProcessor
} from "../cloudflare-subscription-reminders.mjs";

test("rappels 7, 3, 1 jour et expiration", () => {
  const now = Date.UTC(2026, 11, 7);
  for (const days of [7, 3, 1]) {
    const events = buildComptivaSubscriptionReminderEvents({ status: "trial", trialEnd: now + days * 86400000 }, now);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "expiring");
  }
  assert.equal(buildComptivaSubscriptionReminderEvents({ status: "paid", paidUntil: now - 1 }, now)[0].type, "expired");
  assert.deepEqual(buildComptivaSubscriptionReminderEvents({ status: "cancelled", paidUntil: now + 86400000 }, now), []);
});

test("rappels TEST idempotents, saute le compte Créateur et refuse la production", async () => {
  const writes = new Set();
  let rolledBack = 0;
  const processor = createComptivaSubscriptionReminderProcessor({
    now: () => 1000,
    query: async (_env, _path, options) => {
      if (options.pageToken) return Object.assign([], { nextPageToken: null });
      return Object.assign([
        { name: "projects/comptiva-test/databases/(default)/documents/merchantSubscriptions/merchant-1",
          fields: { status: { stringValue: "trial" }, trialEnd: { integerValue: String(1000 + 86400000) } } },
        { name: "projects/comptiva-test/databases/(default)/documents/merchantSubscriptions/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",
          fields: { status: { stringValue: "trial" }, trialEnd: { integerValue: String(1000 + 86400000) } } }
      ], { nextPageToken: null });
    },
    begin: async () => "tx",
    get: async (_env, path) => writes.has(path) ? { exists: true } : null,
    commit: async (_env, _tx, operations) => { writes.add(operations[0].path); },
    rollback: async () => { rolledBack++; }
  });
  const result = await processor({ COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" });
  assert.deepEqual(result, { scanned: 1, created: 1 });
  assert.equal(writes.size, 1);
  assert.equal(rolledBack, 0);
  await assert.rejects(() => processor({ COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva" }));
});

test("parcourt plusieurs pages et ne recrée pas une notification existante", async () => {
  const expiryA=1000+3*86400000, expiryB=1000+7*86400000;
  const paths=new Set();
  let calls=0, commits=0;
  const processor=createComptivaSubscriptionReminderProcessor({
    now:()=>1000,
    query:async(_env,_path,options)=>{
      calls++;
      if(!options.pageToken) return Object.assign([
        {name:"projects/comptiva-test/databases/(default)/documents/merchantSubscriptions/a",
         fields:{status:{stringValue:"trial"},trialEnd:{integerValue:String(expiryA)}}}
      ],{nextPageToken:"cursor-2"});
      return Object.assign([
        {name:"projects/comptiva-test/databases/(default)/documents/merchantSubscriptions/b",
         fields:{status:{stringValue:"paid"},paidUntil:{integerValue:String(expiryB)}}}
      ],{nextPageToken:null});
    },
    begin:async()=> "tx",
    get:async(_env,path)=>paths.has(path)?{exists:true}:null,
    commit:async(_env,_tx,ops)=>{paths.add(ops[0].path);commits++;},
    rollback:async()=>{}
  });
  const result=await processor({COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"});
  assert.deepEqual(result,{scanned:2,created:2});
  assert.deepEqual([...paths], [
    "userNotifications/a/items/subscription_expiring_3_"+expiryA,
    "userNotifications/b/items/subscription_expiring_7_"+expiryB
  ]);
  assert.equal(calls,2);
  assert.equal(commits,2);
  const replay=await processor({COMPTIVA_ENVIRONMENT:"test",FIREBASE_PROJECT_ID:"comptiva-test"});
  assert.deepEqual(replay,{scanned:2,created:0});
  assert.equal(commits,2);
});

test("rappels aussi une fiche déjà marquée expired", () => {
  const now = Date.UTC(2026, 11, 7);
  const events = buildComptivaSubscriptionReminderEvents({
    status: "expired",
    trialEnd: now - 86400000
  }, now);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "expired");
});

test("rappels Production acceptés uniquement avec le couple environment/projet Production", async () => {
  const writes = [];
  const processor = createComptivaSubscriptionReminderProcessor({
    now: () => 1000,
    query: async () => Object.assign([
      { name: "projects/comptiva-6c3cb/databases/(default)/documents/merchantSubscriptions/merchant-prod",
        fields: { status: { stringValue: "expired" }, paidUntil: { integerValue: "999" } } }
    ], { nextPageToken: null }),
    begin: async () => "tx",
    get: async () => null,
    commit: async (_env, _tx, operations) => writes.push(operations[0]),
    rollback: async () => {}
  });
  const result = await processor({ COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-6c3cb" });
  assert.deepEqual(result, { scanned: 1, created: 1 });
  assert.equal(writes[0].path, "userNotifications/merchant-prod/items/subscription_expired_999");
  await assert.rejects(() => processor({
    COMPTIVA_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "comptiva-test"
  }), /Configuration de rappels/);
});
