import test from "node:test";
import assert from "node:assert/strict";
import { createFinancialOutbox, financialOutboxKey } from "../comptiva-financial-outbox.mjs";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
    raw: key => values.get(key)
  };
}
const purchase={id:"purchase-1",item:"Riz",supplier:"Fournisseur",quantity:2,amount:12000,date:"2026-12-17",method:"Espèces",note:""};
const operation={operationId:purchase.id,type:"purchase",record:purchase};

test("sépare strictement la file de chaque commerçant",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 outbox.enqueue("merchant-a",operation);
 assert.equal(outbox.count("merchant-a"),1);
 assert.equal(outbox.count("merchant-b"),0);
 assert.notEqual(financialOutboxKey("merchant-a"),financialOutboxKey("merchant-b"));
});

test("persiste avant confirmation et rend le même identifiant idempotent",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 assert.deepEqual(outbox.enqueue("merchant-a",operation),{queued:true,duplicate:false,count:1});
 assert.deepEqual(outbox.enqueue("merchant-a",operation),{queued:false,duplicate:true,count:1});
 assert.throws(()=>outbox.enqueue("merchant-a",{...operation,record:{...purchase,amount:999}}),/OUTBOX_IDEMPOTENCY_CONFLICT/);
});

test("conserve la file si le réseau échoue puis reprend après reconnexion",async()=>{
 const storage=memoryStorage();let online=false,calls=0;
 const outbox=createFinancialOutbox({storage,send:async()=>{calls++;if(!online)throw Error("offline");return{status:201};}});
 outbox.enqueue("merchant-a",operation);
 const offline=await outbox.flush("merchant-a");
 assert.equal(offline.blocked,true);assert.equal(offline.reason,"network");assert.equal(outbox.count("merchant-a"),1);
 online=true;const resumed=await outbox.flush("merchant-a");
 assert.deepEqual(resumed,{sent:1,remaining:0,blocked:false,reason:null});
 assert.equal(outbox.count("merchant-a"),0);assert.equal(calls,2);
});

test("conserve les opérations rejetées par le serveur pour intervention, sans les perdre",async()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:403})});
 outbox.enqueue("merchant-a",operation);
 const result=await outbox.flush("merchant-a");
 assert.equal(result.blocked,true);assert.equal(result.reason,"rejected");assert.equal(result.status,403);
 assert.equal(outbox.count("merchant-a"),1);
});

test("traite les opérations dans l'ordre et ne retire qu'après accusé serveur",async()=>{
 const storage=memoryStorage(),seen=[];
 const outbox=createFinancialOutbox({storage,send:async item=>{seen.push(item.operationId);return{status:201};}});
 outbox.enqueue("merchant-a",operation);
 const second={operationId:"expense-2",type:"expense",record:{id:"expense-2",category:"Transport",description:"Taxi",amount:1000,date:"2026-12-17",method:"Espèces",note:""}};
 outbox.enqueue("merchant-a",second);
 const result=await outbox.flush("merchant-a");
 assert.deepEqual(seen,["purchase-1","expense-2"]);assert.equal(result.remaining,0);
});

test("refuse un UID invalide et ne remplace jamais une file corrompue",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 assert.throws(()=>outbox.count("../other"),/OUTBOX_INVALID_UID/);
 storage.setItem(financialOutboxKey("merchant-a"),"{bad json");
 assert.throws(()=>outbox.count("merchant-a"),/OUTBOX_CORRUPT/);
});
