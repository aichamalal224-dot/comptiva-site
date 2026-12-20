import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaFinancialOperations } from "../cloudflare-financial-operations.mjs";

function enc(v) {
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "number") return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  return { nullValue: null };
}
function doc(v) { return { fields: Object.fromEntries(Object.entries(v).map(([k,x])=>[k,enc(x)])) }; }
function fixture(payments = []) {
  const root = "organizations/org1", store = root + "/stores/store1";
  const docs = new Map([
    [store + "/sales/sale1", doc({ id:"sale1", organizationId:"org1", storeId:"store1",
      saleType:"credit", paidAmount:0, debtId:"debt1", productId:"product1",
      clientId:"client1", total:20000, creditAmount:20000, quantity:2 })],
    [store + "/debts/debt1", doc({ organizationId:"org1", storeId:"store1", saleId:"sale1",
      amount:20000, clientId:"client1", paidAmount:0, remaining:20000, status:"unpaid" })],
    [store + "/products/product1", doc({ organizationId:"org1", storeId:"store1",
      productId:"product1", quantity:3 })]
  ]);
  let writes = [], rollbacks = 0, queryOptions = null;
  const ops = createComptivaFinancialOperations({
    isTestEnvironment:()=>true, begin:async()=>"tx",
    getInTransaction:async(_e,path)=>docs.get(path)||null,
    query:async(_env,_path,options)=>{queryOptions=options;return payments;},
    commit:async(_e,_tx,items)=>{writes=items;},
    rollback:async()=>{rollbacks++;}
  });
  const access={role:"owner",uid:"owner1",orgId:"org1",storeId:"store1"};
  const request=()=>new Request("https://worker.test",{method:"POST",
    body:JSON.stringify({saleId:"sale1",idempotencyKey:"cancel1"})});
  return {ops,access,request,get writes(){return writes;},get rollbacks(){return rollbacks;},get queryOptions(){return queryOptions;}};
}

test("unpaid credit sale cancellation restores stock and writes debt, sale, movement, ledger and idempotency atomically",async()=>{
  const f=fixture();
  const result=await f.ops["credit-sale-cancel"].execute({request:f.request(),env:{},orgId:"org1",storeId:"store1",access:f.access});
  assert.deepEqual(result,{ok:true,saleId:"sale1",stockRestored:2,alreadyApplied:false});
  assert.equal(f.writes.length,6);
  assert.equal(f.writes[0].fields.quantity.integerValue,"5");
  assert.equal(f.writes[1].fields.status.stringValue,"cancelled");
  assert.equal(f.writes[2].fields.cancellationReason.stringValue,"unpaid_credit_sale");
  assert.equal(f.queryOptions.allDescendants,undefined,"la recherche des paiements doit rester limitée au magasin de la vente");
});

test("unpaid credit sale cancellation refuses seller role and any debt repayment",async()=>{
  const f=fixture();
  await assert.rejects(f.ops["credit-sale-cancel"].execute({
    request:f.request(),env:{},orgId:"org1",storeId:"store1",access:{...f.access,role:"seller"}
  }),/patron/i);
  const paid=fixture([doc({id:"pay1",debtId:"debt1",amount:1000})]);
  await assert.rejects(paid.ops["credit-sale-cancel"].execute({
    request:paid.request(),env:{},orgId:"org1",storeId:"store1",access:paid.access
  }),/remboursements/i);
  assert.equal(paid.writes.length,0);
});
