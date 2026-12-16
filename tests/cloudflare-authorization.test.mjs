import test from "node:test";
import assert from "node:assert/strict";
import { createComptivaAuthorizer, decodeFields, isComptivaCreatorPrincipal } from "../cloudflare-authorization.mjs";

const now = Date.now();
const principal = uid => ({ uid, claims: { sub: uid, aud: "comptiva-test" } });
function fixture(overrides = {}) {
  const docs = {
    "merchantDirectory/owner-1": { uid: "owner-1", business: "Boutique test" },
    "merchantSubscriptions/owner-1": { uid: "owner-1", status: "paid", paidUntil: now + 86400000 },
    "organizations/org-1": { ownerUid: "owner-1", status: "active" },
    "organizations/org-1/stores/store-a": { status: "active" },
    "organizations/org-1/members/seller-1": {
      uid: "seller-1", role: "seller", status: "active", storeIds: ["store-a"],
      permissions: ["sales:create", "stock:read"]
    },
    ...overrides
  };
  const reads = [];
  return { docs, reads, auth: createComptivaAuthorizer({}, async path => {
    reads.push(path);
    return docs[path] || null;
  }) };
}

test("Firestore REST values: decode timestamps, arrays and nested maps", () => {
  const decoded = decodeFields({
    status: { stringValue: "paid" },
    paidUntil: { timestampValue: "2030-01-01T00:00:00.000Z" },
    storeIds: { arrayValue: { values: [{ stringValue: "store-a" }] } },
    profile: { mapValue: { fields: { active: { booleanValue: true } } } }
  });
  assert.equal(decoded.status, "paid");
  assert.equal(decoded.paidUntil, Date.parse("2030-01-01T00:00:00.000Z"));
  assert.deepEqual(decoded.storeIds, ["store-a"]);
  assert.deepEqual(decoded.profile, { active: true });
});

test("authorization refuses raw UIDs and mismatched token subjects", async () => {
  const { auth, reads } = fixture();
  await assert.rejects(auth.requireMerchant("owner-1"), /Identité Firebase vérifiée/);
  await assert.rejects(auth.requireMerchant({ uid: "owner-1", claims: { sub: "other-user" } }), /Identité Firebase vérifiée/);
  assert.equal(reads.length, 0);
});

test("verified Creator identity cannot enter merchant or store authorization", async () => {
  const { auth, reads } = fixture();
  const creator = { uid: "creator-1", claims: {
    sub: "creator-1", email: "MAMADOUMALALD214@GMAIL.COM", email_verified: true
  } };
  await assert.rejects(auth.requireMerchant(creator), /Créateur/);
  await assert.rejects(auth.requireOrganizationStore({
    principal: creator, orgId: "org-1", storeId: "store-a", action: "sales:create"
  }), /Créateur/);

  const legacyCreator = { uid: "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2", claims: {
    sub: "7w8Sc6k8pSahL4vhEgIu8BZ2UCs2", email_verified: false
  } };
  await assert.rejects(auth.requireMerchant(legacyCreator), /Créateur/);
  await assert.rejects(auth.requireOrganizationStore({
    principal: legacyCreator, orgId: "org-1", storeId: "store-a", action: "sales:create"
  }), /Créateur/);
  assert.equal(reads.length, 0);
});

test("merchant access requires matching directory and active subscription", async () => {
  const { auth, docs } = fixture();
  assert.equal((await auth.requireMerchant(principal("owner-1"))).uid, "owner-1");
  docs["merchantDirectory/owner-1"].uid = "someone-else";
  await assert.rejects(auth.requireMerchant(principal("owner-1")), /introuvable/);
  docs["merchantDirectory/owner-1"].uid = "owner-1";
  docs["merchantSubscriptions/owner-1"].paidUntil = now - 1;
  await assert.rejects(auth.requireMerchant(principal("owner-1")), /inactif/);
});

test("owner may access only an active organization and store with active subscription", async () => {
  const { auth, docs } = fixture();
  const result = await auth.requireOrganizationStore({ principal: principal("owner-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" });
  assert.equal(result.role, "owner");
  docs["organizations/org-1/stores/store-a"].status = "disabled";
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("owner-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" }), /Magasin/);
});

test("seller requires active membership, assigned store and explicit permission", async () => {
  const { auth, docs } = fixture();
  const result = await auth.requireOrganizationStore({ principal: principal("seller-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" });
  assert.equal(result.role, "seller");
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("seller-1"), orgId: "org-1", storeId: "store-a", action: "sales:delete" }), /Permission/);
  docs["organizations/org-1/members/seller-1"].storeIds = ["store-b"];
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("seller-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" }), /refusé/);
  docs["organizations/org-1/members/seller-1"].storeIds = ["store-a"];
  docs["organizations/org-1/members/seller-1"].status = "suspended";
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("seller-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" }), /refusé/);
});

test("expired owner subscription blocks both owner and seller access", async () => {
  const { auth, docs } = fixture();
  docs["merchantSubscriptions/owner-1"].paidUntil = now - 1;
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("owner-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" }), /Abonnement/);
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("seller-1"), orgId: "org-1", storeId: "store-a", action: "sales:create" }), /Abonnement/);
});

test("malformed identities and resource identifiers are rejected before reads", async () => {
  const { auth, reads } = fixture();
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("../owner"), orgId: "org-1", storeId: "store-a", action: "sales:create" }), /Identité/);
  await assert.rejects(auth.requireOrganizationStore({ principal: principal("seller-1"), orgId: "org-1", storeId: "store-a", action: "not-an-action" }), /invalide/);
  assert.equal(reads.length, 0);
});

test("Creator account is identified consistently, including verified email aliases",()=>{
 assert.equal(isComptivaCreatorPrincipal({uid:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2",claims:{sub:"7w8Sc6k8pSahL4vhEgIu8BZ2UCs2"}}),true);
 assert.equal(isComptivaCreatorPrincipal({uid:"creator-alias",claims:{sub:"creator-alias",email:" MAMADOUMALALD214@GMAIL.COM ",email_verified:true}}),true);
 assert.equal(isComptivaCreatorPrincipal({uid:"merchant-1",claims:{sub:"merchant-1",email:"merchant@example.com",email_verified:true}}),false);
});

test("expired and explicitly expired trial states block owner and seller writes", async () => {
  const { auth, docs } = fixture();
  docs["merchantSubscriptions/owner-1"] = {
    uid: "owner-1", status: "trial", trialEnd: now - 1
  };
  for (const uid of ["owner-1", "seller-1"]) {
    await assert.rejects(auth.requireOrganizationStore({
      principal: principal(uid), orgId: "org-1", storeId: "store-a", action: "sales:create"
    }), /Abonnement/);
  }
  docs["merchantSubscriptions/owner-1"] = {
    uid: "owner-1", status: "expired", trialEnd: now - 1
  };
  await assert.rejects(auth.requireMerchant(principal("owner-1")), /inactif/);
  await assert.rejects(auth.requireOrganizationStore({
    principal: principal("owner-1"), orgId: "org-1", storeId: "store-a", action: "stock:read"
  }), /Abonnement/);
});
