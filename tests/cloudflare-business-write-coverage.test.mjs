import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaSupportHandlers } from "../cloudflare-support-payment-reads.mjs";
import { createComptivaPatronTaskHandler } from "../cloudflare-patron-task-write.mjs";
import { createComptivaSupplierOrderHandler } from "../cloudflare-supplier-order-create.mjs";
import { createComptivaSellerTasksHandler } from "../cloudflare-patron-task-reads.mjs";

const env = { COMPTIVA_ENVIRONMENT: "test", FIREBASE_PROJECT_ID: "comptiva-test" };
const sv = value => ({ stringValue: String(value) });
const arr = values => ({ arrayValue: { values: values.map(sv) } });
const fields = value => Object.fromEntries(Object.entries(value).map(([k,v]) => [k, typeof v === "string" ? sv(v) : v]));

test("support ticket creation uses injected TEST transaction and atomically creates ticket plus first message", async () => {
  const writes = [];
  let begins = 0;
  let id = 0;
  const handlers = createComptivaSupportHandlers({
    authenticate: async () => ({ uid: "merchant-1", claims: { sub: "merchant-1", email: "merchant@example.test" } }),
    readDocument: async (_env, path) => path === "merchantDirectory/merchant-1"
      ? { uid: "merchant-1", email: "merchant@example.test", displayName: "Boutique TEST" } : null,
    uuid: () => `test-id-${++id}`,
    begin: async () => { begins++; return "test-tx"; },
    commit: async (_env, tx, ops) => { assert.equal(tx, "test-tx"); writes.push(...ops); },
    rollback: async () => { throw new Error("rollback should not run after commit"); }
  });
  const response = await handlers.send(new Request("https://worker.test/api/support/messages", {
    method: "POST",
    body: JSON.stringify({ subject: "Aide", category: "Compte", body: "Bonjour" })
  }), env);
  const body = await response.json();
  assert.equal(response.status, 201);
  assert.equal(body.ok, true);
  assert.equal(begins, 1);
  assert.equal(writes.length, 3);
  assert.equal(writes[0].type, "create");
  assert.equal(writes[0].path, "supportTickets/test-id-1");
  assert.equal(writes[1].path, "supportTickets/test-id-1/messages/test-id-2");
  assert.equal(writes[2].path, "userNotifications/7w8Sc6k8pSahL4vhEgIu8BZ2UCs2/items/support_test-id-2");
  assert.equal(writes[2].fields.event.stringValue, "support_message");
  assert.equal(writes[2].fields.status.stringValue, "unread");
});

test("patron task creation rejects a seller before opening a Firestore transaction", async () => {
  let begins = 0;
  const handler = createComptivaPatronTaskHandler({
    authenticate: async () => ({ uid: "seller-1", claims: { sub: "seller-1" } }),
    authorize: async () => ({ uid: "seller-1", role: "seller" }),
    begin: async () => { begins++; return "unexpected"; }
  });
  const response = await handler(new Request("https://worker.test/api/orders/patron-task?orgId=org-1&storeId=store-1", {
    method: "POST",
    body: JSON.stringify({ orderId: "order-1", idempotencyKey: "key-1", assignedSellerUid: "seller-2", title: "Préparer commande" })
  }), env);
  assert.equal(response.status, 403);
  assert.equal(begins, 0);
});

test("supplier order creation rejects a seller before opening a Firestore transaction", async () => {
  let begins = 0;
  const handler = createComptivaSupplierOrderHandler({
    authenticate: async () => ({ uid: "seller-1", claims: { sub: "seller-1" } }),
    authorize: async () => ({ uid: "seller-1", role: "seller" }),
    begin: async () => { begins++; return "unexpected"; }
  });
  const response = await handler(new Request("https://worker.test/api/orders/supplier?orgId=org-1&storeId=store-1", {
    method: "POST",
    body: JSON.stringify({ orderId: "order-1", idempotencyKey: "key-1", supplierName: "Fournisseur TEST", lines: [{ productId: "product-1", quantity: 2, unitCost: 1000 }] })
  }), env);
  assert.equal(response.status, 403);
  assert.equal(begins, 0);
});

test("seller task read blocks the Creator identity before any merchant data read", async () => {
  let reads = 0;
  const handler = createComptivaSellerTasksHandler({
    authenticate: async () => ({ uid: "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2", claims: { sub: "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2" } }),
    readDocument: async () => { reads++; return null; },
    query: async () => []
  });
  const response = await handler(new Request("https://worker.test/api/orders/seller-tasks?orgId=org-1"), env);
  assert.equal(response.status, 403);
  assert.equal(reads, 0);
});


test("patron task creation by the owner validates active seller/store and atomically writes task plus idempotency", async () => {
  const writes = [];
  const doc = value => ({ fields: fields(value) });
  const handler = createComptivaPatronTaskHandler({
    authenticate: async () => ({ uid: "owner-1", claims: { sub: "owner-1" } }),
    authorize: async () => ({ uid: "owner-1", role: "owner" }),
    begin: async () => "task-tx",
    getTx: async (_env, path) => {
      if (path.endsWith("/members/seller-1")) return doc({
        uid: "seller-1", organizationId: "org-1", role: "seller", status: "active",
        storeIds: arr(["store-1"]), permissions: arr(["store:read"])
      });
      if (path.endsWith("/stores/store-1")) return doc({ status: "active" });
      return null;
    },
    commit: async (_env, tx, ops) => { assert.equal(tx, "task-tx"); writes.push(...ops); },
    rollback: async () => { throw new Error("rollback should not run after commit"); }
  });
  const response = await handler(new Request("https://worker.test/api/orders/patron-task?orgId=org-1&storeId=store-1", {
    method: "POST",
    body: JSON.stringify({ orderId: "order-2", idempotencyKey: "key-2", assignedSellerUid: "seller-1", title: "Préparer commande" })
  }), env);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true, orderId: "order-2", status: "assigned" });
  assert.equal(writes.length, 2);
  assert.equal(writes[0].path, "organizations/org-1/orders/order-2");
  assert.equal(writes[0].fields.status.stringValue, "assigned");
  assert.equal(writes[1].path, "organizations/org-1/orderIdempotency/key-2");
});

test("supplier order creation by the owner validates product/store and atomically writes order, idempotency and audit", async () => {
  const writes = [];
  const doc = value => ({ fields: fields(value) });
  const handler = createComptivaSupplierOrderHandler({
    authenticate: async () => ({ uid: "owner-1", claims: { sub: "owner-1" } }),
    authorize: async () => ({ uid: "owner-1", role: "owner" }),
    begin: async () => "supplier-tx",
    getTx: async (_env, path) => {
      if (path.endsWith("/products/product-1")) return doc({
        organizationId: "org-1", storeId: "store-1", productId: "product-1", name: "Riz TEST", quantity: 8
      });
      return null;
    },
    commit: async (_env, tx, ops) => { assert.equal(tx, "supplier-tx"); writes.push(...ops); },
    rollback: async () => { throw new Error("rollback should not run after commit"); }
  });
  const response = await handler(new Request("https://worker.test/api/orders/supplier?orgId=org-1&storeId=store-1", {
    method: "POST",
    body: JSON.stringify({ orderId: "supplier-2", idempotencyKey: "supplier-key-2", supplierName: "Fournisseur TEST", lines: [{ productId: "product-1", quantity: 2, unitCost: 1000 }] })
  }), env);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true, orderId: "supplier-2", status: "submitted" });
  assert.equal(writes.length, 3);
  assert.equal(writes[0].path, "organizations/org-1/orders/supplier-2");
  assert.equal(writes[0].fields.lines.arrayValue.values[0].mapValue.fields.quantity.doubleValue, 2);
  assert.equal(writes[1].path, "organizations/org-1/supplierOrderIdempotency/supplier-key-2");
  assert.equal(writes[2].path, "organizations/org-1/orders/supplier-2/transitions/created");
});

test("supplier order creation rejects a product belonging to another store without committing", async () => {
  let commits = 0;
  const doc = value => ({ fields: fields(value) });
  const handler = createComptivaSupplierOrderHandler({
    authenticate: async () => ({ uid: "owner-1", claims: { sub: "owner-1" } }),
    authorize: async () => ({ uid: "owner-1", role: "owner" }),
    begin: async () => "supplier-tx",
    getTx: async (_env, path) => path.endsWith("/products/product-1")
      ? doc({ organizationId: "org-1", storeId: "store-OTHER", productId: "product-1", quantity: 8 }) : null,
    commit: async () => { commits++; },
    rollback: async () => {}
  });
  const response = await handler(new Request("https://worker.test/api/orders/supplier?orgId=org-1&storeId=store-1", {
    method: "POST",
    body: JSON.stringify({ orderId: "supplier-3", idempotencyKey: "supplier-key-3", supplierName: "Fournisseur TEST", lines: [{ productId: "product-1", quantity: 2, unitCost: 1000 }] })
  }), env);
  assert.equal(response.status, 409);
  assert.equal(commits, 0);
});
