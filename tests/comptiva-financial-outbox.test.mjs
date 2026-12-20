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
const saleReturn={id:"return-sale-1",saleId:"sale-1",quantity:1,date:"2026-12-17",reason:"Produit non conforme",restock:true,settlement:"Avoir client"};
const supplierReturn={id:"return-supplier-1",purchaseId:"purchase-1",quantity:1,date:"2026-12-17",reason:"Marchandise endommagée",settlement:"Avoir fournisseur"};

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
 assert.deepEqual(resumed,{sent:1,remaining:0,blocked:false,reason:null,confirmed:[]});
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


test("préserve une nouvelle opération ajoutée pendant qu'un envoi est en cours",async()=>{
 const storage=memoryStorage();let release;
 const waiting=new Promise(resolve=>{release=resolve});
 let first=true;
 const outbox=createFinancialOutbox({storage,send:async item=>{
  if(first){first=false;await waiting;}
  return{status:201};
 }});
 outbox.enqueue("merchant-a",operation);
 const flushing=outbox.flush("merchant-a");
 await Promise.resolve();
 const second={operationId:"expense-during-send",type:"expense",record:{id:"expense-during-send",category:"Transport",description:"Taxi",amount:1000,date:"2026-12-17",method:"Espèces",note:""}};
 outbox.enqueue("merchant-a",second);
 release();
 const result=await flushing;
 assert.equal(result.remaining,0);
 assert.equal(outbox.count("merchant-a"),0);
});

test("coalesce deux appels flush simultanés pour un même commerçant",async()=>{
 const storage=memoryStorage();let calls=0,release;
 const waiting=new Promise(resolve=>{release=resolve});
 const outbox=createFinancialOutbox({storage,send:async()=>{calls++;await waiting;return{status:201};}});
 outbox.enqueue("merchant-a",operation);
 const first=outbox.flush("merchant-a");
 const second=outbox.flush("merchant-a");
 assert.equal(first,second);
 await Promise.resolve();
 assert.equal(calls,1);
 release();
 const [a,b]=await Promise.all([first,second]);
 assert.equal(a.sent,1);assert.equal(b.sent,1);
 assert.equal(outbox.count("merchant-a"),0);
});


test("détecte une signature altérée dans une file persistée",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 outbox.enqueue("merchant-a",operation);
 const key=financialOutboxKey("merchant-a");
 const queue=JSON.parse(storage.getItem(key));queue[0].signature="tampered";
 storage.setItem(key,JSON.stringify(queue));
 assert.throws(()=>outbox.count("merchant-a"),/OUTBOX_CORRUPT/);
});


test("accepte et conserve les deux catégories de retours dans la file hors connexion",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 outbox.enqueue("merchant-a",{operationId:saleReturn.id,type:"saleReturn",record:saleReturn});
 outbox.enqueue("merchant-a",{operationId:supplierReturn.id,type:"supplierReturn",record:supplierReturn});
 assert.equal(outbox.count("merchant-a"),2);
});


test("retourne au client les confirmations calculées par le serveur",async()=>{
 const storage=memoryStorage(),confirmation={operationId:"return-sale-1",amount:3500,stockRestored:true,stockRestoredAt:"2026-12-17T12:00:00.000Z"};
 const outbox=createFinancialOutbox({storage,send:async()=>({status:201,result:confirmation})});
 outbox.enqueue("merchant-a",{operationId:saleReturn.id,type:"saleReturn",record:saleReturn});
 const result=await outbox.flush("merchant-a");
 assert.deepEqual(result.confirmed,[confirmation]);
});

test("accepte les ventes dans la file financière durable",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 const sale={id:"sale-queued-1",product:"Riz",quantity:1,unitPrice:7000,total:7000,date:"2026-12-17",saleType:"paid",clientId:"",method:"Espèces",paidAmount:7000,creditAmount:0,cashPart:0,mobilePart:0};
 outbox.enqueue("merchant-a",{operationId:sale.id,type:"sale",record:sale});
 assert.equal(outbox.count("merchant-a"),1);
});


test("accepte les paiements de dette et les utilisations d'avoir dans la file durable",()=>{
 const storage=memoryStorage(),outbox=createFinancialOutbox({storage,send:async()=>({status:201})});
 const payment={id:"payment-queued",debtId:"debt-1",amount:1000,date:"2026-12-17",method:"Espèces"};
 const application={id:"credit-apply-queued",debtId:"debt-1",creditId:"credit-1",amount:500,date:"2026-12-17"};
 outbox.enqueue("merchant-a",{operationId:payment.id,type:"debtPayment",record:payment});
 outbox.enqueue("merchant-a",{operationId:application.id,type:"creditApply",record:application});
 assert.equal(outbox.count("merchant-a"),2);
});
