'use strict';

const baseAssert = require('node:assert/strict');
let assertionCount = 0;
const assert = Object.freeze({
  equal(...args) { assertionCount += 1; return baseAssert.equal(...args); },
  deepEqual(...args) { assertionCount += 1; return baseAssert.deepEqual(...args); },
  ok(...args) { assertionCount += 1; return baseAssert.ok(...args); }
});
const {
  validateOrganizationBundle,
  validatePatronStoreCount,
  authorizeStoreAction,
  validateOperationRecord,
  validateOperationUpdate,
  validateSellerInvitation,
  validateSellerSuspension,
  validateSellerReactivation,
  validateSellerStoreAssignment,
  authorizeWithCurrentMembership,
  validateStockTransferCreation,
  validateStockTransferDispatch,
  validateStockTransferReceipt,
  validateStockTransferReceiptEvent,
  validateStockTransferDispatchMovementLink,
  validateStockTransferReceiptMovementLink,
  buildStockTransferReminderSuggestion,
  classifyStoreStockAlert,
  projectOwnerSellerPresence,
  validateSaleStockDecrement,
  validateSaleStockDecrementMovementLink,
  validateSaleSettlement,
  validateDebtPayment,
  validateDebtPaymentReversal,
  validatePurchaseRecord,
  validatePurchaseStockReceipt,
  validateExpenseRecord,
  validateSaleCancellation,
  validateSaleCancellationStock,
  validateSaleCancellationMovementLink,
  validateSaleReturn,
  validatePurchaseReceiptMovementLink,
  validateSaleReturnMovementLink,
  validateAuditEvent,
  validateStockAdjustment,
  validateStockAdjustmentMovementLink,
  validateStockMovementRecord,
  projectSellerProduct,
  validateSellerOperationalProduct,
  validateSellerOperationalRecord,
  projectSellerSale,
  projectSellerDebt,
  projectSellerPayment,
  quantityToUnits,
  quantityFromUnits,
  isValidQuantity,
  addQuantities,
  subtractQuantities,
  quantitiesEqual
} = require('./multi-store-model');

const modelAcceptance = require('./multi-store-model').validateSellerInvitationAcceptance;
const modelRevoke = require('./multi-store-model').validateSellerInvitationRevocation;

const bundle = {
  organization: { id: 'org-1', ownerUid: 'owner-1', status: 'active' },
  stores: [
    { id: 'store-A', organizationId: 'org-1', status: 'active' },
    { id: 'store-B', organizationId: 'org-1', status: 'active' }
  ],
  members: [
    { uid: 'owner-1', organizationId: 'org-1', role: 'owner', status: 'active', storeIds: [] },
    { uid: 'seller-A', organizationId: 'org-1', role: 'seller', status: 'active', storeIds: ['store-A'] },
    { uid: 'seller-B', organizationId: 'org-1', role: 'seller', status: 'active', storeIds: ['store-B'] }
  ]
};

assert.equal(validateOrganizationBundle(bundle).valid, true, 'valid organization model');
assert.deepEqual(validatePatronStoreCount(1),
  { valid: false, reason: 'patron_requires_at_least_two_stores' },
  'Patron plan rejects one store without blocking standard merchants');
assert.deepEqual(validatePatronStoreCount(2),
  { valid: true, reason: 'patron_store_count_valid' },
  'Patron plan accepts two stores');
assert.deepEqual(validatePatronStoreCount(5),
  { valid: true, reason: 'patron_store_count_valid' },
  'Patron plan accepts five stores');
assert.deepEqual(validatePatronStoreCount(6),
  { valid: false, reason: 'patron_store_count_exceeds_five' },
  'Patron plan rejects more than five stores');
assert.deepEqual(validatePatronStoreCount(2.5),
  { valid: false, reason: 'patron_store_count_must_be_integer' },
  'Patron plan rejects fractional store counts');

const suspendedOwnerOrganization = structuredClone(bundle);
suspendedOwnerOrganization.members[0].status = 'suspended';
assert.equal(validateOrganizationBundle(suspendedOwnerOrganization).errors.includes('owner_member_not_active'), true,
  'active organization rejects a suspended owner membership');
const invitedOwnerOrganization = structuredClone(bundle);
invitedOwnerOrganization.members[0].status = 'invited';
assert.equal(validateOrganizationBundle(invitedOwnerOrganization).errors.includes('owner_member_not_active'), true,
  'active organization rejects an invited owner membership');
const oneStoreOrganization = structuredClone(bundle);
oneStoreOrganization.stores = oneStoreOrganization.stores.slice(0, 1);
oneStoreOrganization.members[2].storeIds = ['store-A'];
assert.equal(validateOrganizationBundle(oneStoreOrganization).valid, true,
  'a standard merchant organization can operate with one store');
const noStoreOrganization = structuredClone(bundle);
noStoreOrganization.stores = [];
assert.equal(validateOrganizationBundle(noStoreOrganization).errors.includes('organization_store_count_out_of_range'), true,
  'an organization must have at least one store');
const sixStoreOrganization = structuredClone(bundle);
sixStoreOrganization.stores.push(
  { id: 'store-C', organizationId: 'org-1', status: 'active' },
  { id: 'store-D', organizationId: 'org-1', status: 'active' },
  { id: 'store-E', organizationId: 'org-1', status: 'active' },
  { id: 'store-F', organizationId: 'org-1', status: 'active' }
);
assert.equal(validateOrganizationBundle(sixStoreOrganization).errors.includes('organization_store_count_out_of_range'), true,
  'patron organization cannot exceed five stores');

// Fixed-point quantity primitives: two decimal places, safe against binary-float drift.
assert.equal(quantityToUnits(1.5), 150, '1.5 units convert to fixed-point hundredths');
assert.equal(quantityToUnits(0.1 + 0.2), 30, 'binary 0.1 + 0.2 normalizes to 0.30');
assert.equal(quantityToUnits(0.001), null, 'precision beyond 0.01 is rejected');
assert.equal(quantityToUnits(Number.MAX_SAFE_INTEGER), null, 'quantity scaling overflow is rejected');
assert.equal(isValidQuantity(0), true, 'zero stock quantity is valid');
assert.equal(isValidQuantity(0, false), false, 'zero transaction quantity is invalid');
assert.equal(isValidQuantity(-0.01), false, 'negative physical quantity is invalid');
assert.equal(addQuantities(0.1, 0.2), 0.3, 'fixed-point addition avoids 0.30000000000000004');
assert.equal(subtractQuantities(1, 0.1), 0.9, 'fixed-point subtraction preserves hundredths');
assert.equal(quantitiesEqual(0.1 + 0.2, 0.3), true, 'fixed-point comparison treats 0.1 + 0.2 as 0.3');
assert.equal(quantityFromUnits(155), 1.55, 'fixed-point units convert back to decimal quantity');
assert.equal(quantityFromUnits(Number.MAX_SAFE_INTEGER + 1), null, 'unsafe fixed-point units are rejected');



assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-A', 'sales:read').allowed, true,
  'owner reads store A');
assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-B', 'stock:read').allowed, true,
  'owner reads store B and its distinct stock');
assert.equal(authorizeStoreAction(bundle, 'seller-A', 'store-A', 'sales:create').allowed, true,
  'seller creates sales in assigned store');
assert.equal(authorizeStoreAction(bundle, 'seller-A', 'store-A', 'stock:read').allowed, true,
  'seller shares assigned store stock');
assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-B', 'transfers:read').allowed, true,
  'patron can read transfer activity across all stores');
assert.equal(authorizeStoreAction(bundle, 'seller-B', 'store-B', 'transfers:read').allowed, true,
  'seller can read assigned-store incoming transfers');
assert.equal(authorizeStoreAction(bundle, 'seller-B', 'store-A', 'transfers:read').allowed, false,
  'seller cannot read transfers for another store');
assert.equal(authorizeStoreAction(bundle, 'seller-A', 'store-B', 'stock:read').allowed, false,
  'seller cannot read another store stock');
assert.equal(authorizeStoreAction(bundle, 'seller-A', 'store-A', 'sales:cancel').allowed, false,
  'seller cannot cancel a validated sale by default');
assert.equal(authorizeStoreAction(bundle, 'unknown-user', 'store-A', 'sales:read').allowed, false,
  'unknown user denied');

const suspended = structuredClone(bundle);
suspended.members[1].status = 'suspended';
assert.equal(authorizeStoreAction(suspended, 'seller-A', 'store-A', 'sales:read').allowed, false,
  'suspended seller denied');

const crossOrg = structuredClone(bundle);
crossOrg.stores[1].organizationId = 'org-other';
assert.equal(validateOrganizationBundle(crossOrg).valid, false,
  'cross-organization store rejected');

const duplicateStore = structuredClone(bundle);
duplicateStore.stores.push({ id: 'store-A', organizationId: 'org-1', status: 'active' });
assert.equal(validateOrganizationBundle(duplicateStore).valid, false,
  'duplicate store ID rejected');

const noOwner = structuredClone(bundle);
noOwner.members = noOwner.members.filter(member => member.role !== 'owner');
assert.equal(validateOrganizationBundle(noOwner).valid, false,
  'missing owner rejected');

const restrictedSeller = structuredClone(bundle);
restrictedSeller.members[1].permissions = ['sales:read'];
assert.equal(authorizeStoreAction(restrictedSeller, 'seller-A', 'store-A', 'sales:create').allowed, false,
  'explicit seller permission list restricts defaults');

const invalidMemberPermissions = structuredClone(bundle);
invalidMemberPermissions.members[1].permissions = ['sales:create', 'members:manage'];
assert.equal(validateOrganizationBundle(invalidMemberPermissions).valid, false,
  'organization model rejects elevated seller permissions even before authorization');
const duplicateMemberPermissions = structuredClone(bundle);
duplicateMemberPermissions.members[1].permissions = ['sales:create', 'sales:create'];
assert.equal(validateOrganizationBundle(duplicateMemberPermissions).valid, false,
  'organization model rejects duplicate seller permissions');

// Seller role must not expose owner financial controls or sensitive reports.
for (const action of ['dashboard:read', 'reports:read', 'purchases:read',
  'purchases:create', 'expenses:read', 'expenses:create']) {
  assert.equal(authorizeStoreAction(bundle, 'seller-A', 'store-A', action).allowed, false,
    'seller is denied owner-only action: ' + action);
}
assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-A', 'reports:read').allowed, true,
  'owner retains financial reporting access');
assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-A', 'expenses:read').allowed, true,
  'owner retains expense access');
assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-A', 'purchases:create').allowed, true,
  'owner retains purchase management');


const saleRecord = {
  id: 'sale-1',
  organizationId: 'org-1',
  storeId: 'store-A',
  createdBy: 'seller-A',
  createdAt: '2026-11-27T12:00:00.000Z'
};
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create', {
  ...saleRecord, createdAt: '2026-02-30T12:00:00.000Z'
}).reason, 'invalid_creation_timestamp',
  'shared operation provenance rejects impossible calendar creation dates');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create', saleRecord).valid, true,
  'seller operation has valid provenance');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create',
  { ...saleRecord, createdBy: 'seller-B' }).valid, false,
  'forged creator is rejected');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create',
  { ...saleRecord, organizationId: 'org-other' }).valid, false,
  'cross-organization operation is rejected');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create',
  { ...saleRecord, createdAt: 'not-a-date' }).valid, false,
  'invalid creation timestamp is rejected');
assert.equal(validateOperationRecord(bundle, 'owner-1', 'sales:update',
  { ...saleRecord, updatedBy: 'owner-1', updatedAt: '2027-02-30T12:05:00.000Z' }).reason,
  'invalid_update_provenance', 'impossible calendar update timestamp is rejected');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create',
  { ...saleRecord, updatedBy: 'seller-A' }).valid, false,
  'incomplete update provenance is rejected');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create',
  { ...saleRecord, updatedBy: 'seller-A', updatedAt: '2026-11-27T12:05:00.000Z' }).valid, false,
  'creation cannot claim update provenance');
assert.equal(validateOperationRecord(bundle, 'owner-1', 'sales:update',
  { ...saleRecord, updatedBy: 'owner-1', updatedAt: '2026-11-27T12:05:00.000Z' }).valid, true,
  'complete update provenance is accepted');
assert.equal(validateOperationRecord(bundle, 'seller-A', 'sales:create',
  { ...saleRecord, storeId: 'store-B' }).valid, false,
  'seller operation in an unassigned store is rejected');


const updatedSale = {
  ...saleRecord,
  total: 25000,
  updatedBy: 'owner-1',
  updatedAt: '2026-11-27T12:10:00.000Z'
};
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, updatedSale).valid, true,
  'owner update preserves original provenance');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:create', saleRecord, updatedSale).valid, false,
  'update validator rejects a creation action');
assert.equal(validateOperationUpdate(bundle, 'seller-A', 'sales:update', saleRecord, {
  ...updatedSale, updatedBy: 'seller-A'
}).valid, false, 'seller cannot update a validated sale');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, {
  ...updatedSale, createdBy: 'owner-1'
}).valid, false, 'update cannot rewrite original creator');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, {
  ...updatedSale, createdAt: '2026-11-27T12:09:00.000Z'
}).valid, false, 'update cannot rewrite original creation time');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, {
  ...updatedSale, storeId: 'store-B'
}).valid, false, 'update cannot move operation to another store');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, {
  ...updatedSale, organizationId: 'org-other'
}).valid, false, 'update cannot move operation to another organization');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, {
  ...updatedSale, updatedBy: 'seller-A'
}).valid, false, 'update actor must match authenticated owner');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord, {
  ...updatedSale, updatedAt: 'invalid-date'
}).valid, false, 'update timestamp must be valid');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', {
  ...saleRecord, updatedBy: 'owner-1', updatedAt: '2026-11-27T12:15:00.000Z'
}, {
  ...updatedSale, updatedAt: '2026-11-27T12:14:00.000Z'
}).reason, 'update_timestamp_regression', 'update timestamp cannot move backwards');
assert.equal(validateOperationRecord(bundle, 'owner-1', 'sales:update', {
  ...updatedSale, createdAt: '2026-11-27T12:20:00.000Z'
}).reason, 'update_timestamp_before_creation', 'update timestamp cannot precede creation');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord,
  { ...updatedSale, updatedAt: '2026-11-29T12:05:00.000Z' },
  '2026-11-29T12:00:00.000Z').reason, 'update_timestamp_in_future',
  'operation update cannot be dated in the future');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord,
  { ...updatedSale, updatedAt: '2026-11-29T11:59:00.000Z' },
  '2026-11-29T12:00:00.000Z').valid, true,
  'operation update timestamp at or before trusted current time is accepted');

assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update',
  { ...saleRecord, updatedAt: '2026-02-30T12:05:00.000Z' }, updatedSale)
  .reason, 'invalid_persisted_operation_timestamp',
  'operation update rejects impossible persisted timestamps');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord,
  { ...updatedSale, updatedAt: '2026-02-30T12:05:00.000Z' },
  '2026-11-29T12:00:00.000Z').reason, 'invalid_update_actor_or_timestamp',
  'operation update rejects impossible update calendar dates');
assert.equal(validateOperationUpdate(bundle, 'owner-1', 'sales:update', saleRecord,
  updatedSale, '2026-02-30T12:00:00.000Z').reason,
  'update_timestamp_in_future',
  'operation update requires a valid trusted current timestamp');



const suspendedOrg = structuredClone(bundle);
suspendedOrg.organization.status = 'suspended';
assert.equal(authorizeStoreAction(suspendedOrg, 'owner-1', 'store-A', 'sales:read').allowed, false,
  'suspended organization blocks even owner access');
assert.equal(authorizeStoreAction(bundle, 'owner-1', 'store-A', 'unknown:admin').allowed, false,
  'unknown owner action is denied');
const privilegeEscalation = structuredClone(bundle);
privilegeEscalation.members[1].permissions = ['sales:update', 'members:manage', 'sales:create'];
assert.equal(authorizeStoreAction(privilegeEscalation, 'seller-A', 'store-A', 'sales:update').allowed, false,
  'seller permissions cannot elevate role capabilities');
assert.equal(authorizeStoreAction(privilegeEscalation, 'seller-A', 'store-A', 'members:manage').allowed, false,
  'seller cannot manage members through custom permissions');


const validInvite = {
  id: 'invite-1',
  organizationId: 'org-1',
  email: 'seller.new@example.com',
  role: 'seller',
  status: 'pending',
  storeIds: ['store-A'],
  permissions: ['sales:read', 'sales:create'],
  createdBy: 'owner-1',
  createdAt: '2026-11-27T12:00:00.000Z',
  expiresAt: '2026-12-04T12:00:00.000Z'
};
assert.equal(validateSellerInvitation(bundle, 'owner-1', validInvite,
  '2026-11-27T13:00:00.000Z').valid, true, 'owner can prepare a valid seller invitation');
assert.equal(validateSellerInvitation(bundle, 'seller-A', validInvite,
  '2026-11-27T13:00:00.000Z').valid, false, 'seller cannot invite another seller');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, email: 'Seller.New@example.com'
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation email must be normalized');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, organizationId: 'org-other'
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation cannot cross organizations');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, storeIds: ['store-A', 'store-A']
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation cannot duplicate store assignments');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, storeIds: ['store-B', 'store-X']
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation cannot assign unknown stores');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, permissions: ['members:manage']
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation cannot grant owner permissions');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, expiresAt: '2026-12-10T12:00:00.000Z'
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation lifetime cannot exceed seven days');
assert.equal(validateSellerInvitation(bundle, 'owner-1', validInvite,
  '2026-12-05T12:00:00.000Z').valid, false, 'expired invitation is rejected');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, createdAt: '2026-02-30T12:00:00.000Z'
}, '2026-11-27T13:00:00.000Z').valid, false,
  'seller invitation rejects impossible creation date');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, expiresAt: '2026-02-30T12:00:00.000Z'
}, '2026-01-30T13:00:00.000Z').valid, false,
  'seller invitation rejects impossible expiry date');
assert.equal(validateSellerInvitation(bundle, 'owner-1', {
  ...validInvite, createdBy: 'seller-A'
}, '2026-11-27T13:00:00.000Z').valid, false, 'invitation creator cannot be forged');


const sellerProductView = projectSellerProduct({
  id: 'product-1', name: 'Riz', category: 'Alimentaire', sku: 'RIZ-1',
  quantity: 12, salePrice: 50000, alertAt: 3, purchasePrice: 42000,
  margin: 8000, profit: 96000, supplierCost: 41000, internalNotes: 'secret'
});
assert.equal(sellerProductView.purchasePrice, undefined, 'seller product view hides purchase price');
assert.equal(sellerProductView.margin, undefined, 'seller product view hides margin');
assert.equal(sellerProductView.profit, undefined, 'seller product view hides profit');
assert.equal(sellerProductView.supplierCost, undefined, 'seller product view hides supplier cost');
assert.equal(sellerProductView.internalNotes, undefined, 'seller product view hides internal notes');
assert.equal(sellerProductView.salePrice, 50000, 'seller retains customer-facing sale price');
assert.equal(sellerProductView.quantity, 12, 'seller retains assigned-store stock quantity');
assert.equal(projectSellerProduct(null), null, 'invalid product projection rejected');
const nestedSellerProductView = projectSellerProduct({
  id: 'product-nested-view', name: { label: 'Riz', purchasePrice: 42000 },
  category: 'Alimentaire', sku: ['RIZ-1'], quantity: 4, salePrice: 50000,
  alertAt: 2, metadata: { supplier: 'Secret fournisseur' }
});
assert.equal(nestedSellerProductView.name, undefined,
  'seller projection omits nested values hidden behind an allowed name key');
assert.equal(nestedSellerProductView.sku, undefined,
  'seller projection omits array values hidden behind an allowed SKU key');
assert.equal(nestedSellerProductView.salePrice, 50000,
  'seller projection retains valid scalar customer-facing fields');
const sellerSaleView = projectSellerSale({
  id: 'sale-nested', storeId: 'store-A', product: { name: 'Riz', purchasePrice: 42000 },
  total: 50000, unitPrice: 50000, quantity: 1, metadata: { internal: 'secret' }
});
assert.equal(sellerSaleView.product, undefined,
  'seller sale projection omits nested product metadata');
assert.equal(sellerSaleView.total, 50000,
  'seller sale projection retains scalar sale total');
const sellerDebtView = projectSellerDebt({
  id: 'debt-nested', storeId: 'store-A', amount: 50000,
  clientId: { id: 'client-1', privateNotes: 'secret' }, remaining: 20000
});
assert.equal(sellerDebtView.clientId, undefined,
  'seller debt projection omits nested client metadata');
assert.equal(sellerDebtView.remaining, 20000,
  'seller debt projection retains scalar remaining balance');
const sellerPaymentView = projectSellerPayment({
  id: 'payment-nested', storeId: 'store-A', amount: 10000,
  method: ['Espèces'], idempotencyKey: { private: 'secret' }
});
assert.equal(sellerPaymentView.method, undefined,
  'seller payment projection omits array values behind allowed keys');
assert.equal(sellerPaymentView.idempotencyKey, undefined,
  'seller payment projection omits nested idempotency metadata');
assert.equal(validateSellerOperationalProduct({
  id: 'product-safe', name: 'Riz', quantity: 5, salePrice: 50000, alertAt: 2
}).valid, true, 'seller operational product accepts only routine fields');
assert.equal(validateSellerOperationalProduct({
  id: 'product-leak', name: 'Riz', quantity: 5, salePrice: 50000,
  purchasePrice: 42000
}).valid, false, 'seller-readable product rejects purchase price at write boundary');
assert.equal(validateSellerOperationalProduct({
  id: 'product-nested-leak', name: 'Riz',
  metadata: { supplier: { unit_cost: 41000 } }
}).valid, false, 'seller-readable product rejects nested cost fields');
assert.equal(validateSellerOperationalProduct({
  id: 'product-profit-leak', name: 'Riz',
  analytics: [{ grossProfit: 9000 }]
}).valid, false, 'seller-readable product rejects nested profit fields');
assert.equal(validateSellerOperationalProduct({
  id: 'product-financials-leak', name: 'Riz',
  financials: { inventoryValue: 100000 }
}).valid, false, 'seller-readable product rejects bundled financial objects');
assert.equal(validateSellerOperationalProduct(null).valid, false,
  'invalid seller operational product rejected');
assert.equal(validateSellerOperationalProduct({
  id: 'product-margin-alias', name: 'Riz', metrics: { profit_margin: 18 }
}).valid, false, 'seller-readable product rejects profit margin aliases');
assert.equal(validateSellerOperationalProduct({
  id: 'product-cost-alias', name: 'Riz', details: { purchase_cost: 42000 }
}).valid, false, 'seller-readable product rejects purchase cost aliases');
assert.equal(validateSellerOperationalProduct({
  id: 'product-spaced-cost-alias', name: 'Riz', details: { 'purchase price': 42000 }
}).valid, false, 'seller-readable product rejects spaced purchase price aliases');
assert.equal(validateSellerOperationalProduct({
  id: 'product-dotted-profit-alias', name: 'Riz', metrics: { 'profit.margin': 18 }
}).valid, false, 'seller-readable product rejects dotted profit margin aliases');




const acceptanceInvite = { ...validInvite, tokenHash: 'sha256:example-hash' };
assert.equal(modelAcceptance(bundle, acceptanceInvite, {
  uid: 'seller-new', email: 'seller.new@example.com', emailVerified: true
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').valid, true,
  'matching authenticated identity and token can accept pending invitation');
assert.equal(modelAcceptance(bundle, acceptanceInvite, {
  uid: 'seller-unverified', email: 'seller.new@example.com', emailVerified: false
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').valid, false,
  'unverified email cannot accept seller invitation');
assert.equal(modelAcceptance(bundle, acceptanceInvite, {
  uid: 'seller-new', email: 'attacker@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').valid, false,
  'different authenticated email cannot accept invitation');
assert.equal(modelAcceptance(bundle, acceptanceInvite, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'wrong-hash', '2026-11-27T14:00:00.000Z').valid, false,
  'wrong one-time token hash is rejected');
assert.equal(modelAcceptance(bundle, acceptanceInvite, {
  uid: 'seller-A', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').valid, false,
  'existing member cannot accept another invitation as a new member');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, status: 'revoked' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').valid, false,
  'revoked invitation cannot be accepted');
assert.equal(modelRevoke(bundle, 'owner-1', validInvite).valid, true,
  'owner can revoke pending invitation');
assert.equal(modelRevoke(bundle, 'seller-A', validInvite).valid, false,
  'seller cannot revoke invitation');
assert.equal(modelRevoke(bundle, 'owner-1', { ...validInvite, status: 'accepted' }).valid, false,
  'accepted invitation cannot be revoked as pending');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, organizationId: 'org-other' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').reason,
  'invalid_invitation_identity_or_state', 'acceptance rejects invitation from another organization');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, role: 'owner' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').reason,
  'invalid_invitation_identity_or_state', 'acceptance cannot promote invitee to owner');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, createdBy: 'seller-A' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').reason,
  'invalid_invitation_identity_or_state', 'acceptance rejects invitation not created by owner');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, storeIds: ['store-A', 'store-X'] }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').reason,
  'invalid_invitation_email_or_store_assignment', 'acceptance revalidates store assignments');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, permissions: ['members:manage'] }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').reason,
  'invalid_or_elevated_seller_permissions', 'acceptance revalidates permission allowlist');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, createdAt: '2026-02-30T12:00:00.000Z' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').valid, false,
  'invitation acceptance rejects impossible creation date');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, expiresAt: '2026-02-30T12:00:00.000Z' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-01-30T14:00:00.000Z').valid, false,
  'invitation acceptance rejects impossible expiry date');
assert.equal(modelAcceptance(bundle, { ...acceptanceInvite, expiresAt: '2026-12-10T12:00:00.000Z' }, {
  uid: 'seller-new', email: 'seller.new@example.com'
}, 'sha256:example-hash', '2026-11-27T14:00:00.000Z').reason,
  'invitation_not_pending_or_expired', 'acceptance rejects invitation lifetime beyond seven days');
assert.equal(modelRevoke(bundle, 'owner-1', { ...validInvite, organizationId: 'org-other' }).valid, false,
  'owner cannot revoke invitation belonging to another organization');
assert.equal(modelRevoke(bundle, 'owner-1', { ...validInvite, createdBy: 'seller-A' }).valid, false,
  'owner cannot revoke invitation with forged creator provenance');




const activeSellerForLifecycle = bundle.members[1];
assert.equal(validateSellerSuspension(bundle, 'owner-1', 'seller-A',
  'Fin de contrat', '2026-11-27T15:00:00.000Z').valid, true,
  'owner can suspend an active seller with a reason');
assert.equal(validateSellerSuspension(bundle, 'seller-A', 'seller-B',
  'Motif', '2026-11-27T15:00:00.000Z').reason, 'owner_only',
  'seller cannot suspend another member');
assert.equal(validateSellerSuspension(bundle, 'owner-1', 'owner-1',
  'Motif', '2026-11-27T15:00:00.000Z').reason, 'seller_member_not_found',
  'owner account cannot be suspended as a seller');
assert.equal(validateSellerSuspension(bundle, 'owner-1', 'seller-A',
  '', '2026-11-27T15:00:00.000Z').reason, 'suspension_reason_required_or_too_long',
  'suspension requires an audit reason');
assert.equal(validateSellerSuspension(bundle, 'owner-1', 'seller-A',
  'Motif', 'invalid-date').valid, false, 'suspension requires a valid timestamp');
assert.equal(validateSellerSuspension(bundle, 'owner-1', 'seller-A',
  'Motif', '2026-02-30T15:00:00.000Z').valid, false,
  'suspension rejects impossible calendar timestamp');
const suspendedSellerBundle = structuredClone(bundle);
suspendedSellerBundle.members[1].status = 'suspended';
assert.equal(validateSellerReactivation(suspendedSellerBundle, 'owner-1', 'seller-A',
  '2026-11-27T15:05:00.000Z').valid, true,
  'owner can reactivate a suspended seller with valid store assignments');
assert.equal(validateSellerReactivation(bundle, 'owner-1', 'seller-A',
  '2026-11-27T15:05:00.000Z').reason, 'seller_not_suspended',
  'active seller cannot be reactivated twice');
assert.equal(validateSellerReactivation(suspendedSellerBundle, 'owner-1', 'seller-A',
  '2026-02-30T15:05:00.000Z').valid, false,
  'reactivation rejects impossible calendar timestamp');
assert.equal(validateSellerReactivation(suspendedSellerBundle, 'seller-B', 'seller-A',
  '2026-11-27T15:05:00.000Z').reason, 'owner_only',
  'seller cannot reactivate another seller');
const suspendedWithoutStore = structuredClone(suspendedSellerBundle);
suspendedWithoutStore.members[1].storeIds = [];
assert.equal(validateSellerReactivation(suspendedWithoutStore, 'owner-1', 'seller-A',
  '2026-11-27T15:05:00.000Z').reason, 'invalid_organization_model',
  'organization model rejects a seller without an assigned store');
assert.equal(validateSellerStoreAssignment(bundle, 'owner-1', 'seller-A', ['store-A', 'store-B'],
  '2026-11-27T15:10:00.000Z').valid, true,
  'owner can assign seller to multiple active stores');
assert.equal(validateSellerStoreAssignment(suspendedSellerBundle, 'owner-1', 'seller-A', ['store-A'],
  '2026-11-27T15:10:00.000Z').reason, 'seller_not_active',
  'owner cannot assign stores to a suspended seller');
assert.equal(validateSellerStoreAssignment(bundle, 'owner-1', 'seller-A', ['store-A'],
  '2026-02-30T15:10:00.000Z').valid, false,
  'store reassignment rejects impossible calendar timestamp');
assert.equal(validateSellerStoreAssignment(bundle, 'seller-A', 'seller-B', ['store-A'],
  '2026-11-27T15:10:00.000Z').reason, 'owner_only',
  'seller cannot change store assignments');
assert.equal(validateSellerStoreAssignment(bundle, 'owner-1', 'seller-A', ['store-X'],
  '2026-11-27T15:10:00.000Z').reason, 'invalid_seller_store_assignment',
  'assignment rejects unknown stores');
assert.equal(validateSellerStoreAssignment(bundle, 'owner-1', 'seller-A', ['store-A', 'store-A'],
  '2026-11-27T15:10:00.000Z').reason, 'invalid_seller_store_assignment',
  'assignment rejects duplicate stores');
assert.equal(validateSellerStoreAssignment(bundle, 'owner-1', 'seller-A', [],
  '2026-11-27T15:10:00.000Z').reason, 'invalid_seller_store_assignment',
  'seller must retain at least one assigned store');
assert.equal(authorizeWithCurrentMembership(bundle, 'seller-A', 'store-A', 'sales:read',
  bundle.members[1]).allowed, true, 'authorization accepts the matching current membership snapshot');
assert.equal(authorizeWithCurrentMembership(bundle, 'seller-A', 'store-A', 'sales:read',
  { ...bundle.members[1], status: 'suspended' }).reason, 'stale_membership_snapshot',
  'stale active client snapshot is denied after suspension');
assert.equal(authorizeWithCurrentMembership(bundle, 'seller-A', 'store-B', 'sales:read',
  bundle.members[1]).allowed, false, 'current membership still enforces store assignment');
assert.equal(authorizeWithCurrentMembership(bundle, 'seller-A', 'store-A', 'sales:read',
  { ...bundle.members[1], uid: 'seller-B' }).reason, 'current_membership_not_verified',
  'membership snapshot for a different UID is rejected');

const transfer = {
  id: 'transfer-1', idempotencyKey: 'transfer-key-1', organizationId: 'org-1', productId: 'product-1',
  fromStoreId: 'store-A', toStoreId: 'store-B', quantity: 5,
  status: 'pending_dispatch', createdBy: 'owner-1',
  createdAt: '2026-11-27T14:00:00.000Z'
};
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-11-27T14:01:00.000Z').valid, true,
  'owner can create a valid inter-store stock transfer');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, createdAt: '2026-02-30T14:00:00.000Z'
}, '2026-11-27T14:01:00.000Z').reason, 'invalid_transfer_timestamp',
  'transfer creation rejects impossible calendar date');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-02-30T14:01:00.000Z').reason, 'invalid_transfer_timestamp',
  'transfer validation rejects impossible current timestamp');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, status: 'in_transit'
}, '2026-11-27T14:01:00.000Z').valid, false,
  'transfer cannot be created already marked as dispatched');
assert.equal(validateStockTransferCreation(bundle, 'seller-A', transfer,
  '2026-11-27T14:01:00.000Z').valid, false,
  'seller cannot initiate stock transfers');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, toStoreId: 'store-A'
}, '2026-11-27T14:01:00.000Z').valid, false,
  'transfer cannot target its source store');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, quantity: -2
}, '2026-11-27T14:01:00.000Z').valid, false,
  'negative transfer quantity is rejected');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, toStoreId: 'store-X'
}, '2026-11-27T14:01:00.000Z').valid, false,
  'transfer cannot target unknown store');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, idempotencyKey: ''
}, '2026-11-27T14:01:00.000Z').valid, false,
  'transfer requires a stable idempotency key');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-11-27T14:01:00.000Z', { id: 'movement-existing' }).reason,
  'invalid_transfer_fields', 'duplicate transfer creation is rejected');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-11-27T14:01:00.000Z', null, [{
    id: 'transfer-1', idempotencyKey: 'older-key', organizationId: 'org-1'
  }]).reason, 'transfer_already_exists',
  'transfer creation rejects an ID already used in the same organization');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-11-27T14:01:00.000Z', null, [{
    id: 'older-transfer', idempotencyKey: 'transfer-key-1', organizationId: 'org-1'
  }]).reason, 'transfer_already_exists',
  'transfer creation rejects an idempotency key already used in the same organization');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-11-27T14:01:00.000Z', null, [{
    id: 'transfer-other-org', idempotencyKey: 'transfer-key-1', organizationId: 'org-other'
  }]).valid, true,
  'transfer identifiers may be reused in a different organization');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', transfer,
  '2026-11-27T14:01:00.000Z', null, [{ id: 'broken-history' }]).reason,
  'invalid_transfer_history',
  'malformed transfer history fails closed before creation');
assert.equal(validateStockTransferCreation(bundle, 'owner-1', {
  ...transfer, quantity: 1.5
}, '2026-11-27T14:01:00.000Z').valid, true,
  'fractional transfer quantity is accepted to 0.01 precision');
const sourceTransferStock = {
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-1', quantity: 9
};
const dispatchCheck = validateStockTransferDispatch(bundle, 'owner-1', transfer,
  sourceTransferStock, '2026-11-27T14:01:00.000Z');
assert.equal(dispatchCheck.valid, true, 'owner can prevalidate dispatch from source stock');
assert.equal(dispatchCheck.resultingSourceStockQuantity, 4,
  'dispatch prevalidation debits exactly the transferred quantity from source stock');
assert.equal(dispatchCheck.resultingStatus, 'in_transit',
  'successful dispatch advances the transfer to in_transit');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1',
  { ...transfer, quantity: 1.5 }, { ...sourceTransferStock, quantity: 2.5 },
  '2026-11-27T14:01:00.000Z').resultingSourceStockQuantity, 1,
  'decimal transfer dispatch uses fixed-point stock subtraction');
assert.equal(dispatchCheck.dispatchedAt, '2026-11-27T14:01:00.000Z',
  'dispatch result records the server-supplied dispatch timestamp');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1',
  { ...transfer, status: 'in_transit' }, sourceTransferStock,
  '2026-11-27T14:01:00.000Z').reason,
  'invalid_transfer_dispatch_fields',
  'already dispatched transfer cannot be dispatched a second time');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1', transfer,
  { ...sourceTransferStock, quantity: 4 }, '2026-11-27T14:01:00.000Z').reason,
  'insufficient_source_stock', 'transfer dispatch cannot exceed available source stock');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1', transfer,
  { ...sourceTransferStock, storeId: 'store-B' }, '2026-11-27T14:01:00.000Z').reason,
  'invalid_transfer_dispatch_fields', 'dispatch cannot debit destination or unrelated store stock');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1', transfer,
  sourceTransferStock, '2026-11-27T14:01:00.000Z',
  { id: 'dispatch-movement-existing' }).reason,
  'transfer_dispatch_already_applied', 'dispatch movement replay is rejected');
assert.equal(validateStockTransferDispatch(bundle, 'seller-A', transfer,
  sourceTransferStock, '2026-11-27T14:01:00.000Z').valid, false,
  'seller cannot dispatch owner-controlled inter-store transfers');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1', transfer,
  { ...sourceTransferStock, quantity: 1.5 }, '2026-11-27T14:01:00.000Z').reason,
  'insufficient_source_stock', 'fractional source stock is valid but insufficient for this transfer');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1', transfer,
  { ...sourceTransferStock, organizationId: 'org-other' },
  '2026-11-27T14:01:00.000Z').reason,
  'invalid_transfer_dispatch_fields', 'dispatch cannot debit stock from another organization');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1',
  { ...transfer, createdAt: '2026-11-27T13:00:00.000Z' }, sourceTransferStock,
  '2026-11-27T14:10:00.000Z').valid, true,
  'a pending transfer may be dispatched after waiting more than five minutes');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1',
  { ...transfer, createdAt: '2026-11-27T14:11:00.000Z' }, sourceTransferStock,
  '2026-11-27T14:10:00.000Z').reason,
  'invalid_transfer_dispatch_timestamp', 'future-dated transfer creation is rejected');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1',
  { ...transfer, createdAt: '2026-02-30T14:00:00.000Z' }, sourceTransferStock,
  '2026-11-27T14:10:00.000Z').reason,
  'invalid_transfer_dispatch_timestamp', 'dispatch rejects impossible transfer creation calendar dates');
assert.equal(validateStockTransferDispatch(bundle, 'owner-1', transfer, sourceTransferStock,
  '2026-02-30T14:10:00.000Z').reason,
  'invalid_transfer_dispatch_timestamp', 'dispatch rejects impossible reference calendar dates');

const dispatchMovement = {
  id: 'dispatch-move-1', idempotencyKey: 'dispatch-move-key-1',
  movementType: 'transfer_dispatch', operationId: transfer.id,
  organizationId: transfer.organizationId, storeId: transfer.fromStoreId,
  productId: transfer.productId, createdBy: transfer.createdBy,
  createdAt: '2026-11-27T14:00:00.000Z',
  quantityDelta: -transfer.quantity
};
const persistedDispatchedTransfer = {
  ...transfer, status: 'in_transit', dispatchedAt: '2026-11-27T14:00:00.000Z'
};
assert.equal(validateStockTransferDispatchMovementLink(persistedDispatchedTransfer, dispatchMovement).valid, true,
  'dispatch movement is linked only after persisted dispatch state is recorded');
assert.equal(validateStockTransferDispatchMovementLink(transfer, dispatchMovement).valid, false,
  'pending transfer cannot claim a persisted dispatch movement');
assert.equal(validateStockTransferDispatchMovementLink(
  { ...persistedDispatchedTransfer, dispatchedAt: '2026-11-27T14:01:00.000Z' },
  dispatchMovement).valid, false,
  'dispatch movement cannot predate persisted dispatch timestamp');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, createdAt: '2026-11-27T14:02:00.000Z' },
  '2026-11-27T14:01:00.000Z').valid, false,
  'dispatch movement cannot be dated in the future');
assert.equal(validateStockTransferDispatchMovementLink(
  { ...transfer, createdAt: '2026-11-27T14:02:00.000Z' }, dispatchMovement,
  '2026-11-27T14:01:00.000Z').valid, false,
  'transfer creation itself cannot be dated in the future');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, createdAt: '2026-11-27T13:59:59.000Z' }).valid, false,
  'dispatch movement cannot predate transfer creation');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, createdAt: 'not-a-date' }).valid, false,
  'dispatch movement requires a valid creation timestamp');
assert.equal(validateStockTransferDispatchMovementLink(
  { ...transfer, createdAt: '2026-02-30T14:00:00.000Z' }, dispatchMovement).valid, false,
  'dispatch link rejects an impossible transfer calendar date');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, createdAt: '2026-02-30T14:00:00.000Z' }).valid, false,
  'dispatch link rejects an impossible movement calendar date');
assert.equal(validateStockTransferDispatchMovementLink(transfer, dispatchMovement,
  '2026-02-30T14:01:00.000Z').valid, false,
  'dispatch link rejects an impossible reference calendar date');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, quantityDelta: -4 }).valid, false,
  'dispatch movement cannot debit a different quantity');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, storeId: 'store-B' }).valid, false,
  'dispatch movement cannot debit the destination store');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, operationId: 'another-transfer' }).valid, false,
  'dispatch movement cannot be linked to another transfer');
assert.equal(validateStockTransferDispatchMovementLink(transfer,
  { ...dispatchMovement, quantityDelta: 5 }).valid, false,
  'dispatch movement must be a negative stock delta');

const dispatchedTransfer = { ...transfer, status: 'in_transit', dispatchedAt: '2026-11-27T14:01:00.000Z' };

const receipt = {
  transferId: 'transfer-1', organizationId: 'org-1',
  storeId: 'store-B', fromStoreId: 'store-A', toStoreId: 'store-B',
  id: 'receipt-1', idempotencyKey: 'receipt-key-1', productId: 'product-1', quantity: 5,
  receivedBy: 'owner-1', receivedAt: '2026-11-27T14:02:00.000Z'
};
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, receipt,
  'invalid-now').reason, 'invalid_receipt_timestamp',
  'full receipt validator rejects an invalid reference timestamp');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, receipt,
  '2026-11-27T14:03:00.000Z').valid, true,
  'owner can validate receipt at destination store');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1',
  { ...dispatchedTransfer, dispatchedAt: '2026-02-30T14:01:00.000Z' }, receipt,
  '2026-11-27T14:03:00.000Z').reason, 'invalid_receipt_timestamp',
  'receipt validator rejects impossible dispatch calendar dates');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer,
  { ...receipt, receivedAt: '2026-11-27T14:00:30.000Z' },
  '2026-11-27T14:03:00.000Z').reason, 'invalid_receipt_timestamp',
  'receipt cannot be recorded before dispatch');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1',
  { ...dispatchedTransfer, createdAt: '2026-11-27T14:04:00.000Z' }, receipt,
  '2026-11-27T14:03:00.000Z').reason, 'invalid_receipt_timestamp',
  'receipt validator rejects a transfer created after its reference clock');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer,
  { ...receipt, receivedAt: '2026-02-30T14:02:00.000Z' },
  '2026-11-27T14:03:00.000Z').reason, 'invalid_receipt_timestamp',
  'full receipt validator rejects impossible receipt calendar dates');
assert.equal(validateStockTransferReceipt(bundle, 'seller-B', dispatchedTransfer, { ...receipt, receivedBy: 'seller-B' },
  '2026-11-27T14:03:00.000Z').valid, true,
  'seller can confirm receipt in their assigned destination store');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', {
  ...dispatchedTransfer, status: 'received'
}, receipt, '2026-11-27T14:03:00.000Z').valid, false,
  'already received transfer cannot be received twice');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, {
  ...receipt, quantity: 4
}, '2026-11-27T14:03:00.000Z').valid, false,
  'partial or altered quantity cannot silently complete transfer');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, {
  ...receipt, storeId: 'store-A'
}, '2026-11-27T14:03:00.000Z').valid, false,
  'receipt must credit the designated destination store');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, {
  ...receipt, fromStoreId: 'store-B'
}, '2026-11-27T14:03:00.000Z').valid, false,
  'receipt source store must match persisted transfer');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, {
  ...receipt, idempotencyKey: ''
}, '2026-11-27T14:03:00.000Z').valid, false,
  'receipt requires an idempotency key');
assert.equal(validateStockTransferReceipt(bundle, 'owner-1', dispatchedTransfer, receipt,
  '2026-11-27T14:03:00.000Z', { id: 'receipt-existing' }).reason,
  'transfer_receipt_already_applied', 'duplicate receipt is rejected even if transfer snapshot is stale');


// Red/green stock alerts and owner visibility of seller connection presence.
assert.deepEqual(classifyStoreStockAlert({ quantity: 0, alertAt: 3 }), {
  valid: true, level: 'red', code: 'out_of_stock', label: 'Rupture de stock'
}, 'zero stock displays a red out-of-stock alert');
assert.equal(classifyStoreStockAlert({ quantity: 2, alertAt: 3 }).level, 'red',
  'stock at or below threshold displays red low-stock alert');
assert.equal(classifyStoreStockAlert({ quantity: 4, alertAt: 3 }).level, 'green',
  'stock above threshold displays green sufficient-stock alert');
assert.equal(classifyStoreStockAlert({ quantity: -1, alertAt: 3 }).valid, false,
  'negative stock is invalid for alert display');
const sellerPresence = {
  uid: 'seller-B', organizationId: 'org-1', sessionState: 'active',
  heartbeatAt: '2026-11-28T15:00:00.000Z',
  lastSeenAt: '2026-11-28T15:00:00.000Z'
};
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B', sellerPresence, '2026-11-28T15:00:30.000Z'
).state, 'online', 'patron sees seller as connected with a fresh heartbeat');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, heartbeatAt: '2026-02-30T15:00:00.000Z' },
  '2026-11-28T15:00:30.000Z'
).state, 'connection_unconfirmed',
  'impossible heartbeat date cannot mark seller online');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, lastSeenAt: '2026-02-30T15:00:00.000Z' },
  '2026-11-28T15:00:30.000Z'
).lastSeenAt, null, 'impossible last-seen date is not displayed');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B', sellerPresence, '2026-02-30T15:00:30.000Z'
).reason, 'invalid_presence_clock', 'impossible current date invalidates presence projection');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, sessionState: 'signed_out', signedOutAt: '2026-11-28T15:00:20.000Z' }, '2026-11-28T15:00:30.000Z'
).state, 'offline', 'patron sees a timestamped explicit seller sign-out as offline');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, sessionState: 'signed_out' }, '2026-11-28T15:00:30.000Z'
).state, 'connection_unconfirmed',
  'signed-out flag without a server timestamp cannot prove seller is offline');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, sessionState: 'signed_out', heartbeatAt: undefined, signedOutAt: '2026-11-28T15:00:20.000Z' },
  '2026-11-28T15:00:30.000Z'
).state, 'connection_unconfirmed',
  'sign-out timestamp without a valid server heartbeat cannot prove seller is offline');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, sessionState: 'signed_out', signedOutAt: '2026-11-28T15:01:00.000Z' },
  '2026-11-28T15:00:30.000Z'
).state, 'connection_unconfirmed',
  'future sign-out timestamp cannot prove seller is offline');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, sessionState: 'signed_out', signedOutAt: '2026-11-28T14:59:00.000Z' },
  '2026-11-28T15:00:30.000Z'
).state, 'connection_unconfirmed',
  'sign-out timestamp cannot predate the latest heartbeat');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B', sellerPresence, '2026-11-28T15:10:00.000Z'
).state, 'connection_unconfirmed', 'stale heartbeat is not falsely labelled offline');
assert.equal(projectOwnerSellerPresence(
  bundle, 'seller-A', 'seller-B', sellerPresence, '2026-11-28T15:00:30.000Z'
).valid, false, 'seller cannot access owner-wide presence view');
assert.equal(projectOwnerSellerPresence(
  bundle, 'owner-1', 'seller-B',
  { ...sellerPresence, uid: 'seller-A' }, '2026-11-28T15:00:30.000Z'
).valid, false, 'presence record identity must match requested seller');
assert.equal(projectOwnerSellerPresence(
  { ...bundle, members: bundle.members.map(member => member.uid === 'seller-B' ? { ...member, status: 'suspended' } : member) },
  'owner-1', 'seller-B', sellerPresence, '2026-11-28T15:00:30.000Z'
).reason, 'seller_not_active', 'patron presence view rejects suspended sellers');


// Destination-store seller receipt lifecycle: partial, refused and damaged units.
const destinationStockSnapshot = {
  organizationId: 'org-1', storeId: 'store-B', productId: 'product-1', quantity: 10
};
const partialReceipt1 = {
  transferId: 'transfer-1', organizationId: 'org-1',
  storeId: 'store-B', fromStoreId: 'store-A', toStoreId: 'store-B',
  id: 'receipt-part-1', idempotencyKey: 'receipt-part-key-1', productId: 'product-1',
  quantity: 3, acceptedQuantity: 2, refusedQuantity: 1, damagedQuantity: 0,
  receivedBy: 'seller-B', receivedAt: '2026-11-27T14:02:00.000Z'
};

assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, dispatchedAt: undefined },
  { ...partialReceipt1, id: 'receipt-no-dispatch', idempotencyKey: 'receipt-no-dispatch-key' },
  [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'receipt event requires a persisted dispatch timestamp');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, createdAt: '2026-11-27T14:02:00.000Z' },
  { ...partialReceipt1, id: 'receipt-before-dispatch', idempotencyKey: 'receipt-before-dispatch-key' },
  [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'dispatch timestamp cannot predate transfer creation');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt1, [partialReceipt1],
  destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'transfer_status_receipt_history_mismatch',
  'in-transit transfer cannot already contain receipt history');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, status: 'partially_received' },
  partialReceipt1, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'transfer_status_receipt_history_mismatch',
  'partially received transfer requires a persisted prior receipt event');
const fullyAccountedPriorReceipt = {
  ...partialReceipt1, id: 'receipt-already-complete',
  idempotencyKey: 'receipt-already-complete-key', quantity: 5,
  acceptedQuantity: 5, refusedQuantity: 0, damagedQuantity: 0
};
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, status: 'partially_received' },
  partialReceipt1, [fullyAccountedPriorReceipt], destinationStockSnapshot,
  '2026-11-27T14:03:00.000Z'
).reason, 'transfer_status_receipt_history_mismatch',
  'partially received transfer cannot have a history that already accounts for the full dispatched quantity');

const fractionalTransferReceipt = validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, quantity: 1.5 },
  { ...partialReceipt1, id: 'receipt-decimal', idempotencyKey: 'receipt-decimal-key',
    quantity: 0.3, acceptedQuantity: 0.2, refusedQuantity: 0.1, damagedQuantity: 0 },
  [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z');
assert.equal(fractionalTransferReceipt.valid, true,
  'decimal partial transfer receipt is accepted with fixed-point totals');
assert.equal(fractionalTransferReceipt.remainingToAccountFor, 1.2,
  'decimal partial receipt computes remaining quantity without float drift');
assert.equal(fractionalTransferReceipt.resultingStockQuantity, 10.2,
  'only accepted decimal quantity is added to destination stock');

const impossibleCalendarReceipt = validateStockTransferReceiptEvent(
  bundle, 'seller-B',
  { ...dispatchedTransfer, createdAt: '2026-02-28T13:00:00.000Z',
    dispatchedAt: '2026-02-28T14:01:00.000Z', quantity: 1 },
  { ...partialReceipt1, id: 'receipt-impossible-date',
    idempotencyKey: 'receipt-impossible-date-key', quantity: 1,
    acceptedQuantity: 1, refusedQuantity: 0, damagedQuantity: 0,
    receivedAt: '2026-02-30T14:02:00.000Z' },
  [], destinationStockSnapshot, '2026-03-02T14:03:00.000Z');
assert.equal(impossibleCalendarReceipt.reason, 'invalid_receipt_timestamp',
  'partial receipt event rejects impossible calendar dates instead of accepting Date.parse normalization');
const receiptMovement = {
  id: 'receipt-move-1', idempotencyKey: 'receipt-move-key-1',
  movementType: 'transfer_receipt', operationId: partialReceipt1.id,
  organizationId: partialReceipt1.organizationId, storeId: partialReceipt1.storeId,
  productId: partialReceipt1.productId, createdBy: partialReceipt1.receivedBy,
  createdAt: '2026-11-27T14:02:00.000Z',
  quantityDelta: partialReceipt1.acceptedQuantity
};
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1, receiptMovement).valid, true,
  'receipt movement credits exactly the accepted quantity in destination store');
assert.equal(validateStockTransferReceiptMovementLink(
  { ...partialReceipt1, quantity: 5, acceptedQuantity: 2, refusedQuantity: 1, damagedQuantity: 1 },
  receiptMovement
).valid, false, 'receipt movement link rejects incomplete quantity accounting');
assert.equal(validateStockTransferReceiptMovementLink(
  { ...partialReceipt1, quantity: 5, acceptedQuantity: 2, refusedQuantity: -1, damagedQuantity: 2 },
  receiptMovement
).valid, false, 'receipt movement link rejects negative refused quantities');
assert.equal(validateStockTransferReceiptMovementLink(
  { ...partialReceipt1, fromStoreId: 'store-B' }, receiptMovement
).valid, false, 'receipt movement link rejects a transfer from a store to itself');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1, receiptMovement,
  '2026-11-27T14:01:00.000Z').valid, false,
  'receipt movement cannot be dated in the future');
assert.equal(validateStockTransferReceiptMovementLink(
  { ...partialReceipt1, receivedAt: '2026-11-27T14:04:00.000Z' }, receiptMovement,
  '2026-11-27T14:03:00.000Z').valid, false,
  'receipt event itself cannot be dated in the future');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1,
  { ...receiptMovement, createdAt: '2026-11-27T14:01:59.000Z' }).valid, false,
  'receipt movement cannot predate the receipt event');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1,
  { ...receiptMovement, createdAt: 'invalid-date' }).valid, false,
  'receipt movement requires a valid creation timestamp');
assert.equal(validateStockTransferReceiptMovementLink(
  { ...partialReceipt1, receivedAt: '2026-02-30T14:00:00.000Z' }, receiptMovement).valid, false,
  'receipt link rejects an impossible receipt calendar date');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1,
  { ...receiptMovement, createdAt: '2026-02-30T14:00:00.000Z' }).valid, false,
  'receipt link rejects an impossible movement calendar date');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1, receiptMovement,
  '2026-02-30T14:03:00.000Z').valid, false,
  'receipt link rejects an impossible reference calendar date');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1,
  { ...receiptMovement, quantityDelta: 3 }).valid, false,
  'receipt movement cannot credit refused or damaged units');
assert.equal(validateStockTransferReceiptMovementLink(
  { ...partialReceipt1, toStoreId: 'store-A' }, receiptMovement).valid, false,
  'receipt movement link rejects a receipt whose store is not its declared destination');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1,
  { ...receiptMovement, storeId: 'store-A' }).valid, false,
  'receipt movement cannot credit the source store');
assert.equal(validateStockTransferReceiptMovementLink(partialReceipt1,
  { ...receiptMovement, operationId: 'another-receipt' }).valid, false,
  'receipt movement must reference the exact receipt event');
const refusedReceipt = { ...partialReceipt1, id: 'receipt-refused',
  acceptedQuantity: 0, refusedQuantity: 3, damagedQuantity: 0 };
assert.equal(validateStockTransferReceiptMovementLink(refusedReceipt, null).valid, true,
  'fully refused receipt requires no stock movement');
assert.equal(validateStockTransferReceiptMovementLink(refusedReceipt, receiptMovement).valid, false,
  'fully refused receipt rejects any stock credit movement');

const partialCheck1 = validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt1, [], destinationStockSnapshot,
  '2026-11-27T14:03:00.000Z'
);
assert.equal(partialCheck1.valid, true, 'assigned destination seller can record partial receipt');
assert.equal(partialCheck1.resultingStatus, 'partially_received', 'partial delivery stays pending');
assert.equal(partialCheck1.remainingToAccountFor, 2, 'partial receipt exposes remaining quantity');
assert.equal(partialCheck1.resultingStockQuantity, 12, 'only accepted units enter destination stock');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, fromStoreId: 'store-unknown' },
  partialReceipt1, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_transfer_state',
  'receipt rejects a transfer whose source store is not in the organization');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, dispatchedAt: '2026-11-27T14:03:00.000Z' },
  partialReceipt1, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'receipt timestamp cannot predate the persisted dispatch timestamp');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, dispatchedAt: '2026-11-27T14:01:00.000Z' },
  partialReceipt1, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).valid, true,
  'receipt timestamp at or after dispatch remains valid');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, dispatchedAt: '2026-02-30T14:01:00.000Z' },
  partialReceipt1, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'receipt event rejects impossible dispatch calendar dates');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer,
  { ...partialReceipt1, receivedAt: '2026-02-30T14:02:00.000Z' },
  [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'receipt event rejects impossible receipt calendar dates');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt1, [],
  destinationStockSnapshot, '2026-02-30T14:03:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'receipt event rejects impossible reference calendar dates');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, fromStoreId: 'store-B' },
  partialReceipt1, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).reason, 'invalid_transfer_state',
  'receipt rejects a transfer whose source and destination stores are identical');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, fromStoreId: undefined },
  { ...partialReceipt1, fromStoreId: undefined }, [], destinationStockSnapshot,
  '2026-11-27T14:03:00.000Z'
).reason, 'invalid_transfer_state',
  'receipt rejects a transfer missing its source store reference');
const partialReceipt2 = {
  ...partialReceipt1, id: 'receipt-part-2', idempotencyKey: 'receipt-part-key-2',
  quantity: 2, acceptedQuantity: 1, refusedQuantity: 0, damagedQuantity: 1,
  receivedAt: '2026-11-27T14:04:00.000Z'
};
const partialCheck2 = validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, status: 'partially_received' }, partialReceipt2, [partialReceipt1],
  { ...destinationStockSnapshot, quantity: 12 }, '2026-11-27T14:05:00.000Z'
);
assert.equal(partialCheck2.valid, true, 'second receipt event can complete a partial transfer');
assert.equal(partialCheck2.resultingStatus, 'received_with_issues', 'damaged/refused delivery closes with issue status');
assert.equal(partialCheck2.totalAccepted, 3, 'receipt history accumulates accepted quantity');
assert.equal(partialCheck2.totalRefused, 1, 'receipt history accumulates refused quantity');
assert.equal(partialCheck2.totalDamaged, 1, 'receipt history accumulates damaged quantity');
assert.equal(partialCheck2.resultingStockQuantity, 13, 'damaged and refused units never enter stock');
const suspendedHistoricalSellerBundle = structuredClone(bundle);
suspendedHistoricalSellerBundle.members.find(member => member.uid === 'seller-B').status = 'suspended';
assert.equal(validateStockTransferReceiptEvent(
  suspendedHistoricalSellerBundle, 'owner-1',
  { ...dispatchedTransfer, status: 'partially_received' },
  { ...partialReceipt2, receivedBy: 'owner-1' }, [partialReceipt1],
  { ...destinationStockSnapshot, quantity: 12 }, '2026-11-27T14:05:00.000Z'
).valid, true,
  'suspending a seller does not invalidate their previously recorded partial receipt');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, status: 'partially_received' },
  { ...partialReceipt2, receivedAt: '2026-11-27T14:01:00.000Z' }, [partialReceipt1],
  { ...destinationStockSnapshot, quantity: 12 }, '2026-11-27T14:05:00.000Z'
).reason, 'invalid_receipt_timestamp',
  'new receipt cannot be backdated before an already persisted receipt');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', { ...dispatchedTransfer, status: 'partially_received' },
  partialReceipt2, [partialReceipt2, partialReceipt1],
  { ...destinationStockSnapshot, quantity: 12 }, '2026-11-27T14:05:00.000Z'
).reason, 'invalid_receipt_history',
  'persisted receipt history must be in chronological order');
const fullRefusal = validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, {
    ...partialReceipt1, id: 'receipt-refused-all', idempotencyKey: 'receipt-refused-all-key',
    quantity: 5, acceptedQuantity: 0, refusedQuantity: 5, damagedQuantity: 0
  }, [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
);
assert.equal(fullRefusal.valid, true, 'destination seller can report a fully refused delivery');
assert.equal(fullRefusal.resultingStatus, 'refused', 'fully refused delivery is explicitly marked refused');
assert.equal(fullRefusal.resultingStockQuantity, 10, 'fully refused delivery adds nothing to destination stock');
const sellerWithoutReceiptPermission = structuredClone(bundle);
sellerWithoutReceiptPermission.members[2].permissions = ['sales:read'];
assert.equal(validateStockTransferReceiptEvent(
  sellerWithoutReceiptPermission, 'seller-B', dispatchedTransfer, partialReceipt1, [],
  destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).valid, false, 'patron can explicitly remove receipt confirmation permission from a seller');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-A', dispatchedTransfer, partialReceipt1, [], destinationStockSnapshot,
  '2026-11-27T14:03:00.000Z'
).valid, false, 'seller assigned to another store cannot confirm destination receipt');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, { ...partialReceipt1, quantity: 6 },
  [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).valid, false, 'receipt event cannot exceed dispatched quantity');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, { ...partialReceipt1, acceptedQuantity: 3 },
  [], destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).valid, false, 'accepted refused damaged quantities must reconcile');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt1, [partialReceipt1],
  destinationStockSnapshot, '2026-11-27T14:03:00.000Z'
).valid, false, 'receipt ID and idempotency replay are rejected');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt2,
  [{ ...partialReceipt1, fromStoreId: 'store-unknown' }],
  { ...destinationStockSnapshot, quantity: 12 }, '2026-11-27T14:05:00.000Z'
).reason, 'invalid_receipt_history',
  'prior receipt history must preserve the transfer source store');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt2,
  [{ ...partialReceipt1, receivedAt: '2026-11-27T14:06:00.000Z' }],
  { ...destinationStockSnapshot, quantity: 12 }, '2026-11-27T14:05:00.000Z'
).reason, 'invalid_receipt_history',
  'future-dated prior receipt events are rejected');
assert.equal(validateStockTransferReceiptEvent(
  bundle, 'seller-B', dispatchedTransfer, partialReceipt1, [],
  { ...destinationStockSnapshot, quantity: Number.MAX_SAFE_INTEGER },
  '2026-11-27T14:03:00.000Z'
).reason, 'invalid_destination_stock_snapshot', 'stock above the safe 0.01 precision range is rejected');
const reminderTransfer = {
  ...dispatchedTransfer, expectedAt: '2026-11-27T13:00:00.000Z', status: 'in_transit'
};
const reminder = buildStockTransferReminderSuggestion(
  bundle, reminderTransfer, 'seller-B', '2026-11-27T15:00:00.000Z', 60
);
assert.equal(reminder.eligible, true, 'overdue transfer produces a reminder suggestion for assigned seller');
assert.ok(reminder.message.includes('confirmation de réception'), 'reminder proposes a clear receipt confirmation message');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, reminderTransfer, 'seller-A', '2026-11-27T15:00:00.000Z', 60
).eligible, false, 'reminder cannot target a seller outside destination store');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, { ...reminderTransfer, expectedAt: '2026-11-27T14:30:00.000Z' },
  'seller-B', '2026-11-27T15:00:00.000Z', 60
).eligible, false, 'reminder respects configured grace period');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, { ...reminderTransfer, organizationId: 'org-other' },
  'seller-B', '2026-11-27T15:00:00.000Z', 60
).reason, 'invalid_reminder_context', 'reminder rejects a transfer from another organization');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, { ...reminderTransfer, toStoreId: 'store-unrelated' },
  'seller-B', '2026-11-27T15:00:00.000Z', 60
).reason, 'invalid_reminder_context', 'reminder rejects a destination store outside the organization');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, { ...reminderTransfer, id: '' },
  'seller-B', '2026-11-27T15:00:00.000Z', 60
).reason, 'invalid_reminder_context', 'reminder requires a persisted transfer identifier');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, { ...reminderTransfer, expectedAt: '2026-02-30T13:00:00.000Z' },
  'seller-B', '2026-11-27T15:00:00.000Z', 60
).reason, 'transfer_not_pending_or_missing_due_date',
  'reminder rejects impossible calendar dates for the transfer due time');
assert.equal(buildStockTransferReminderSuggestion(
  bundle, reminderTransfer, 'seller-B', '2026-02-30T15:00:00.000Z', 60
).eligible, false, 'reminder rejects an impossible current calendar date');


// Sale stock decrement: pre-validation, replay protection and stock bounds.
const saleForStock = {
  id: 'sale-stock-1', idempotencyKey: 'sale-stock-key-1',
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-1',
  quantity: 3, createdBy: 'seller-A', createdAt: '2026-11-27T14:10:00.000Z'
};
const stockSnapshot = {
  organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-1', quantity: 8
};
const stockCheck = validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  stockSnapshot, null, '2026-11-27T14:11:00.000Z');
assert.equal(stockCheck.valid, true, 'assigned seller can prevalidate a sale stock decrement');
assert.equal(stockCheck.remainingQuantity, 5, 'prevalidation calculates expected remaining stock');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  stockSnapshot, { id: 'movement-existing' }, '2026-11-27T14:11:00.000Z').reason,
  'stock_operation_already_applied', 'duplicate idempotency operation is rejected');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  { ...stockSnapshot, quantity: 2 }, null, '2026-11-27T14:11:00.000Z').reason,
  'insufficient_stock', 'sale cannot consume more stock than available');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, storeId: 'store-B' }, stockSnapshot, null,
  '2026-11-27T14:11:00.000Z').valid, false, 'seller cannot decrement another store stock');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, createdBy: 'seller-B' }, stockSnapshot, null,
  '2026-11-27T14:11:00.000Z').valid, false, 'sale creator must match authenticated seller');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, idempotencyKey: '' }, stockSnapshot, null,
  '2026-11-27T14:11:00.000Z').reason, 'missing_idempotency_key',
  'stock-changing sale requires an idempotency key');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, quantity: 0 }, stockSnapshot, null,
  '2026-11-27T14:11:00.000Z').valid, false, 'zero-quantity sale cannot change stock');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  { ...stockSnapshot, organizationId: 'org-other' }, null,
  '2026-11-27T14:11:00.000Z').valid, false, 'stock from another organization is rejected');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  { ...stockSnapshot, quantity: -1 }, null,
  '2026-11-27T14:11:00.000Z').valid, false, 'negative persisted stock is rejected');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, quantity: 1.5 }, stockSnapshot, null,
  '2026-11-27T14:11:00.000Z').reason, 'sale_stock_decrement_prevalidated',
  'fractional sale quantities are accepted to 0.01 precision');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, quantity: 1.5 }, stockSnapshot, null,
  '2026-11-27T14:11:00.000Z').remainingQuantity, 6.5,
  'fractional sale uses fixed-point stock subtraction');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, quantity: 1.5 }, { ...stockSnapshot, quantity: 2.1 }, null,
  '2026-11-27T14:11:00.000Z').remainingQuantity, 0.6,
  'fractional sale decrements fractional stock using fixed-point arithmetic');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  { ...stockSnapshot, quantity: 2.125 }, null, '2026-11-27T14:11:00.000Z').reason,
  'invalid_sale_or_stock_fields', 'stock with precision finer than 0.01 is rejected');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  stockSnapshot, null, '2026-11-27T14:20:00.000Z').reason,
  'invalid_sale_timestamp', 'stale sale proposal is rejected');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A',
  { ...saleForStock, createdAt: '2026-02-30T14:10:00.000Z' },
  stockSnapshot, null, '2026-11-27T14:11:00.000Z').reason,
  'invalid_sale_timestamp', 'sale stock decrement rejects impossible calendar creation dates');
assert.equal(validateSaleStockDecrement(bundle, 'seller-A', saleForStock,
  stockSnapshot, null, '2026-02-30T14:11:00.000Z').reason,
  'invalid_sale_timestamp', 'sale stock decrement rejects impossible current dates');


// Financial ledger integrity: sale settlement and partial debt repayments.
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Espèces'
}).valid, true, 'fully paid sale settlement is coherent');
assert.equal(validateSaleSettlement({
  saleType: 'credit', total: 12000, paidAmount: 0, creditAmount: 12000,
  clientId: 'client-1', method: 'Crédit client'
}).valid, true, 'credit sale settlement requires a customer and full debt amount');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 7000, paidAmount: 7000, creditAmount: 0,
  method: 'Paiement mixte', cashPart: 4000, mobilePart: 3000
}).valid, true, 'mixed sale split reconciles to amount received');
assert.equal(validateSaleSettlement({
  saleType: 'credit', total: 12000, paidAmount: 7000, creditAmount: 5000,
  clientId: 'client-1', method: 'Mixte', cashAmount: 4000, mobileAmount: 3000
}).valid, true, 'server-format partially paid mixed sale reconciles payment and debt');
assert.equal(validateSaleSettlement({
  total: 12000, paidAmount: 7000, creditAmount: 5000,
  clientId: 'client-1', method: 'Mixte', cashAmount: 4000, mobileAmount: 3000
}).valid, true, 'legacy server-format mixed sale derives credit type safely');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Orange Money', cashAmount: 0, mobileAmount: 12000,
  cashPart: 0, mobilePart: 12000
}).valid, true, 'server payment amount aliases match canonical payment parts');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Orange Money', cashAmount: 12000, mobileAmount: 0,
  cashPart: 12000, mobilePart: 0
}).reason, 'invalid_payment_components', 'conflicting server and model payment splits are rejected');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Espèces', cashPart: 0, mobilePart: 0
}).valid, true, 'legacy cash sale zero placeholders remain compatible');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Espèces', cashPart: 12000, mobilePart: 0
}).valid, true, 'cash sale split matches the cash tender');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Espèces', cashPart: 0, mobilePart: 12000
}).reason, 'invalid_payment_components',
  'cash sale cannot be reported as mobile money');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Orange Money', cashPart: 12000, mobilePart: 0
}).reason, 'invalid_payment_components',
  'Orange Money sale cannot be reported as cash');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0,
  method: 'Mobile Money', cashPart: 0, mobilePart: 12000
}).valid, true, 'mobile money split matches a mobile tender');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 7000, creditAmount: 4000,
  method: 'Paiement mixte', cashPart: 4000, mobilePart: 3000
}).valid, false, 'sale paid plus credit must equal total');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 7000, paidAmount: 7000, creditAmount: 0,
  method: 'Paiement mixte', cashPart: 5000, mobilePart: 3000
}).valid, false, 'mixed tender components must equal amount received');
assert.equal(validateSaleSettlement({
  saleType: 'credit', total: 12000, paidAmount: 1000, creditAmount: 11000,
  clientId: 'client-1'
}).valid, false, 'credit-only sale cannot silently include a payment');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0
}).valid, true, 'legacy paid sale without method keeps the historical cash fallback');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0, method: ''
}).reason, 'invalid_sale_payment_method', 'explicit empty payment method is rejected');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0, method: 'Cheque'
}).reason, 'invalid_sale_payment_method', 'unsupported payment method is rejected');
assert.equal(validateSaleSettlement({
  saleType: 'credit', total: 12000, paidAmount: 0, creditAmount: 12000,
  clientId: 'client-1', method: 'Espèces'
}).reason, 'invalid_sale_payment_method', 'credit sale cannot be classified as cash');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000, paidAmount: 12000, creditAmount: 0, method: 'Crédit client'
}).reason, 'invalid_sale_payment_method', 'paid sale cannot be classified as customer credit');
assert.equal(validateSaleSettlement({
  saleType: 'paid', total: 12000.5, paidAmount: 12000.5, creditAmount: 0
}).valid, false, 'GNF ledger amounts must be safe integer values');

const debtForPayment = {
  id: 'debt-pay-1', clientId: 'client-1', organizationId: 'org-1',
  storeId: 'store-A', amount: 10000
};
const priorPayments = [
  { id: 'payment-old-1', idempotencyKey: 'payment-old-key-1', debtId: 'debt-pay-1', clientId: 'client-1', organizationId: 'org-1', storeId: 'store-A', amount: 3000, createdBy: 'seller-A', createdAt: '2026-11-27T14:00:00.000Z' }
];
const newPayment = {
  id: 'payment-new-1', idempotencyKey: 'payment-key-1',
  debtId: 'debt-pay-1', clientId: 'client-1',
  organizationId: 'org-1', storeId: 'store-A', amount: 4000,
  createdBy: 'seller-A', createdAt: '2026-11-27T14:20:00.000Z'
};
assert.equal(validateDebtPayment(null, 'seller-A', debtForPayment,
  newPayment, priorPayments, null, '2026-11-27T14:21:00.000Z').reason,
  'invalid_debt_payment_context', 'repayment validation rejects a missing organization context without throwing');
assert.equal(validateDebtPayment({ ...bundle, members: [null] }, 'seller-A', debtForPayment,
  newPayment, priorPayments, null, '2026-11-27T14:21:00.000Z').reason,
  'invalid_debt_payment_context', 'repayment validation rejects malformed membership entries without throwing');
const repaymentCheck = validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, priorPayments, null, '2026-11-27T14:21:00.000Z');
assert.equal(repaymentCheck.valid, true, 'assigned seller can record valid partial repayment');
assert.equal(repaymentCheck.paidAfter, 7000, 'partial repayment updates paid total accurately');
assert.equal(repaymentCheck.remainingAfter, 3000, 'partial repayment calculates remaining debt');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, createdAt: '2026-02-30T14:20:00.000Z' },
  priorPayments, null, '2026-11-27T14:21:00.000Z').reason,
  'invalid_payment_timestamp', 'new repayment rejects impossible calendar dates');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, priorPayments, null, '2026-02-30T14:21:00.000Z').reason,
  'invalid_payment_timestamp', 'repayment validation rejects impossible current dates');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment, newPayment,
  [{ ...priorPayments[0], createdAt: '2026-02-30T14:00:00.000Z' }],
  null, '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'repayment history rejects impossible calendar dates');
assert.equal(validateDebtPayment(bundle, 'seller-A',
  { ...debtForPayment, paidAmount: 4000 }, newPayment, priorPayments, null,
  '2026-11-27T14:21:00.000Z').reason,
  'debt_balance_mismatch', 'stored paid total must match trusted repayment history');
assert.equal(validateDebtPayment(bundle, 'seller-A',
  { ...debtForPayment, remaining: 8000 }, newPayment, priorPayments, null,
  '2026-11-27T14:21:00.000Z').reason,
  'debt_balance_mismatch', 'stored remaining balance must match trusted repayment history');
assert.equal(validateDebtPayment(bundle, 'seller-A',
  { ...debtForPayment, paidAmount: 3000, remaining: 7000 }, newPayment, priorPayments, null,
  '2026-11-27T14:21:00.000Z').valid,
  true, 'consistent stored debt totals remain accepted');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, createdAt: '2026-11-27T13:59:00.000Z' },
  priorPayments, null, '2026-11-27T14:03:00.000Z').reason,
  'invalid_existing_payment_history',
  'new repayment cannot be timestamped before an existing debt repayment');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment, newPayment,
  priorPayments, { id: 'payment-key-1' }, '2026-11-27T14:21:00.000Z').reason,
  'payment_already_applied', 'payment replay is rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, id: 'payment-old-1', idempotencyKey: 'different-new-key' },
  priorPayments, null, '2026-11-27T14:21:00.000Z').reason,
  'payment_already_applied',
  'repayment cannot reuse an existing payment id with a different idempotency key');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, amount: 8000 }, priorPayments, null,
  '2026-11-27T14:21:00.000Z').reason,
  'payment_exceeds_remaining_balance', 'repayment cannot exceed current debt balance');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, clientId: 'client-other' }, priorPayments, null,
  '2026-11-27T14:21:00.000Z').valid, false, 'payment must reference same debt customer');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, storeId: 'store-B' }, priorPayments, null,
  '2026-11-27T14:21:00.000Z').valid, false, 'cross-store repayment must explicitly identify the debt origin store');
assert.equal(validateDebtPayment(bundle, 'seller-B', debtForPayment,
  { ...newPayment, storeId: 'store-B', debtStoreId: 'store-A', createdBy: 'seller-B' },
  priorPayments, null, '2026-11-27T14:21:00.000Z').valid, true,
  'seller assigned to the collecting store can repay a debt owned by another store when the debt origin is explicit');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, storeId: 'store-B', debtStoreId: 'store-A', createdBy: 'seller-A' },
  priorPayments, null, '2026-11-27T14:21:00.000Z').valid, false,
  'seller cannot collect payment in a store they are not assigned to');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, createdBy: 'seller-B' }, priorPayments, null,
  '2026-11-27T14:21:00.000Z').valid, false, 'payment actor cannot be forged');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  { ...newPayment, idempotencyKey: '' }, priorPayments, null,
  '2026-11-27T14:21:00.000Z').valid, false, 'repayment requires idempotency key');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], amount: 11000 }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'existing_payments_exceed_debt', 'corrupt historical payments block new repayment');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], id: 'duplicate' }, { ...priorPayments[0], id: 'duplicate' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'duplicate payment IDs in history are rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, priorPayments, null, '2026-11-27T14:30:00.000Z').reason,
  'invalid_payment_timestamp', 'stale repayment proposal is rejected');
const suspendedSellerHistoryBundle = structuredClone(bundle);
suspendedSellerHistoryBundle.members.find(member => member.uid === 'seller-A').status = 'suspended';
assert.equal(validateDebtPayment(suspendedSellerHistoryBundle, 'owner-1', debtForPayment,
  { ...newPayment, createdBy: 'owner-1' }, priorPayments, null,
  '2026-11-27T14:21:00.000Z').valid, true,
  'owner can continue collecting a debt whose valid historical repayment was made by a now-suspended seller');


assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], organizationId: 'org-other' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'historical repayment from another organization is rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], storeId: 'store-B' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'historical repayment from another store is rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], clientId: 'client-other' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'historical repayment for another client is rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], idempotencyKey: '' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'historical repayment without idempotency key is rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], idempotencyKey: 'payment-key-1' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'payment_already_applied', 'duplicate historical idempotency keys are rejected');

assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], createdBy: 'seller-B' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'historical repayment author must have access to the debt store');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], createdAt: '2026-11-27T14:22:00.000Z' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'future-dated historical repayment is rejected');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], reversedAt: '2026-11-27T14:10:00.000Z' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'reversed repayment requires reconciled ledger before new payment');
assert.equal(validateDebtPayment(bundle, 'seller-A', debtForPayment,
  newPayment, [{ ...priorPayments[0], createdBy: '' }], null,
  '2026-11-27T14:21:00.000Z').reason,
  'invalid_existing_payment_history', 'historical repayment without actor provenance is rejected');



const reversalRecord = {
  id: 'reversal-1', originalPaymentId: 'payment-old-1',
  debtId: 'debt-pay-1', clientId: 'client-1',
  organizationId: 'org-1', storeId: 'store-A',
  amount: 3000, refundMethod: 'Orange Money',
  reason: 'Remboursement demandé par le client',
  idempotencyKey: 'reversal-key-1', createdBy: 'owner-1',
  createdAt: '2026-11-27T14:30:00.000Z'
};
assert.equal(validateDebtPaymentReversal(null, 'owner-1', debtForPayment,
  priorPayments[0], reversalRecord, [], '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_context',
  'refund validator rejects a missing organization context without throwing');
assert.equal(validateDebtPaymentReversal({ ...bundle, members: [null] }, 'owner-1',
  debtForPayment, priorPayments[0], reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_context',
  'refund validator rejects malformed membership entries without throwing');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], reversalRecord, [], '2026-11-27T14:31:00.000Z').valid, true,
  'owner can prevalidate exact repayment refund with explicit channel');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1',
  { ...debtForPayment, paidAmount: 2000, remaining: 8000 },
  priorPayments[0], reversalRecord, [], '2026-11-27T14:31:00.000Z').reason,
  'debt_payment_balance_mismatch',
  'refund is blocked when stored paid total does not include the refunded repayment');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1',
  { ...debtForPayment, paidAmount: 3000, remaining: 7000 },
  priorPayments[0], reversalRecord, [], '2026-11-27T14:31:00.000Z').valid, true,
  'refund accepts a consistent stored debt balance that includes the repayment');
const reversalSuspendedSellerBundle = { ...bundle, members: bundle.members.map(member =>
  member.uid === 'seller-A' ? { ...member, status: 'suspended' } : member
) };
assert.equal(validateDebtPaymentReversal(reversalSuspendedSellerBundle, 'owner-1', debtForPayment,
  priorPayments[0], reversalRecord, [], '2026-11-27T14:31:00.000Z').valid, true,
  'owner may reverse a valid payment after its seller is suspended');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], createdBy: 'seller-unknown' }, reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason, 'invalid_original_payment_actor',
  'refund rejects an original payment whose creator is not a member');
const sellerWithoutRepaymentPermissionBundle = { ...bundle, members: bundle.members.map(member =>
  member.uid === 'seller-A' ? { ...member, permissions: ['clients:read'] } : member
) };
assert.equal(validateDebtPaymentReversal(sellerWithoutRepaymentPermissionBundle, 'owner-1',
  debtForPayment, priorPayments[0], reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason, 'invalid_original_payment_actor',
  'refund rejects a historical seller payment without payments:create permission');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], createdAt: '2026-11-27T14:31:00.000Z' },
  { ...reversalRecord, createdAt: '2026-11-27T14:30:00.000Z' }, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_timestamp',
  'refund cannot be dated before the original repayment');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], { ...reversalRecord, createdAt: '2026-02-30T14:30:00.000Z' }, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_timestamp', 'refund rejects impossible calendar dates');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], reversalRecord, [], '2026-02-30T14:31:00.000Z').reason,
  'invalid_payment_reversal_timestamp', 'refund validation rejects impossible current dates');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], createdAt: '2026-02-30T14:00:00.000Z' },
  reversalRecord, [], '2026-11-27T14:31:00.000Z').reason,
  'invalid_original_payment', 'refund rejects impossible original repayment dates');
assert.equal(validateDebtPaymentReversal(bundle, 'seller-A', debtForPayment,
  priorPayments[0], reversalRecord, [], '2026-11-27T14:31:00.000Z').valid, false,
  'seller cannot reverse a customer repayment');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], { ...reversalRecord, amount: 2000 }, [], '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_fields', 'refund must equal the original repayment amount');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1',
  { ...debtForPayment, amount: 2000 },
  { ...priorPayments[0], amount: 3000 }, reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_original_payment',
  'a malformed historical repayment larger than the original debt cannot be refunded');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], { ...reversalRecord, refundMethod: 'Paiement mystère' }, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_fields', 'refund channel must be explicit and supported');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], { ...reversalRecord, originalPaymentId: 'other-payment' }, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_fields', 'refund must reference the exact original payment');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], reversalRecord, [{ id: 'prior-reversal' }],
  '2026-11-27T14:31:00.000Z').reason,
  'payment_already_reversed', 'a repayment cannot be refunded twice');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], status: 'reversed' }, reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_original_payment', 'payment marked reversed cannot be refunded when reversal history is missing');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], reversedAt: '2026-11-27T14:30:00.000Z' }, reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_original_payment', 'payment with a reversal timestamp cannot be refunded again');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], reversalId: 'reversal-existing' }, reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_original_payment', 'payment linked to a reversal record cannot be refunded again');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], { ...reversalRecord, createdBy: 'seller-A' }, [],
  '2026-11-27T14:31:00.000Z').valid, false, 'refund actor cannot be forged');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], { ...reversalRecord, reason: 'ok' }, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_payment_reversal_fields', 'refund requires a meaningful reason');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  priorPayments[0], reversalRecord, [], '2026-11-27T14:40:00.000Z').reason,
  'invalid_payment_reversal_timestamp', 'stale refund proposal is rejected');
assert.equal(validateDebtPaymentReversal(bundle, 'owner-1', debtForPayment,
  { ...priorPayments[0], storeId: 'store-B' }, reversalRecord, [],
  '2026-11-27T14:31:00.000Z').reason,
  'invalid_original_payment', 'original payment from another store cannot be refunded');


// Purchases, expenses and sale cancellation audit controls.
const purchaseRecord = {
  id: 'purchase-1', organizationId: 'org-1', storeId: 'store-A',
  createdBy: 'owner-1', createdAt: '2026-11-28T10:00:00.000Z',
  item: 'Rice', productId: 'product-rice', quantity: 20,
  amount: 500000, method: 'Espèces'
};
assert.equal(validatePurchaseRecord(bundle, 'owner-1', purchaseRecord,
  '2026-11-28T10:01:00.000Z').valid, true,
  'purchase timestamp not later than trusted clock is accepted');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', purchaseRecord,
  '2026-11-28T09:59:00.000Z').reason, 'operation_creation_in_future',
  'purchase creation cannot be future-dated against trusted clock');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', purchaseRecord).valid, true,
  'owner purchase with product reference and provenance is accepted');
assert.equal(validatePurchaseRecord(bundle, 'seller-A', purchaseRecord).valid, false,
  'seller cannot create purchases');

const priorPurchaseReceipt = {
  id: 'purchase-receipt-prior', idempotencyKey: 'purchase-receipt-prior-key',
  purchaseId: 'purchase-1', organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-rice', receivedBy: 'seller-A',
  receivedAt: '2026-11-28T10:30:00.000Z', quantity: 5
};
const nextPurchaseReceipt = {
  id: 'purchase-receipt-next', idempotencyKey: 'purchase-receipt-next-key',
  purchaseId: 'purchase-1', organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-rice', receivedBy: 'owner-1',
  receivedAt: '2026-11-28T10:40:00.000Z', quantity: 5
};
const purchaseStockSnapshot = {
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-rice', quantity: 5
};
const suspendedSellerBundleForPurchaseReceipt = {
  ...bundle,
  members: bundle.members.map(member => member.uid === 'seller-A'
    ? { ...member, status: 'suspended' } : member)
};
assert.equal(validatePurchaseStockReceipt(suspendedSellerBundleForPurchaseReceipt, 'owner-1',
  purchaseRecord, nextPurchaseReceipt, [priorPurchaseReceipt],
  purchaseStockSnapshot, '2026-11-28T10:41:00.000Z').valid, true,
  'valid historical purchase receipt remains accepted after its seller is suspended');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1',
  purchaseRecord, nextPurchaseReceipt,
  [{ ...priorPurchaseReceipt, receivedBy: 'seller-B' }],
  purchaseStockSnapshot, '2026-11-28T10:41:00.000Z').reason,
  'invalid_prior_purchase_receipt_actor',
  'purchase receipt history rejects a seller not assigned to the purchase store');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', {
  ...purchaseRecord, amount: 0
}).valid, false, 'zero-value purchase rejected');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', {
  ...purchaseRecord, quantity: -2
}).valid, false, 'negative purchase quantity rejected');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', {
  ...purchaseRecord, quantity: 0
}).valid, false, 'zero-quantity purchase rejected');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', {
  ...purchaseRecord, quantity: 1.5
}).valid, true, 'fractional purchase quantity accepted to 0.01 precision');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', {
  ...purchaseRecord, productId: ''
}).valid, false, 'empty linked product ID rejected');
assert.equal(validatePurchaseRecord(bundle, 'owner-1', {
  ...purchaseRecord, storeId: 'store-unknown'
}).valid, false, 'purchase outside organization stores rejected');

const expenseRecord = {
  id: 'expense-1', organizationId: 'org-1', storeId: 'store-A',
  createdBy: 'owner-1', createdAt: '2026-11-28T10:05:00.000Z',
  category: 'Transport', description: 'Livraison',
  amount: 25000, method: 'Espèces'
};
assert.equal(validateExpenseRecord(bundle, 'owner-1', expenseRecord,
  '2026-11-28T10:06:00.000Z').valid, true,
  'expense timestamp not later than trusted clock is accepted');
assert.equal(validateExpenseRecord(bundle, 'owner-1', expenseRecord,
  '2026-11-28T10:04:00.000Z').reason, 'operation_creation_in_future',
  'expense creation cannot be future-dated against trusted clock');
assert.equal(validateExpenseRecord(bundle, 'owner-1', expenseRecord).valid, true,
  'owner expense with complete provenance is accepted');
assert.equal(validateExpenseRecord(bundle, 'seller-A', expenseRecord).valid, false,
  'seller cannot create expenses');
assert.equal(validateExpenseRecord(bundle, 'owner-1', {
  ...expenseRecord, amount: -100
}).valid, false, 'negative expense amount rejected');
assert.equal(validateExpenseRecord(bundle, 'owner-1', {
  ...expenseRecord, description: ''
}).valid, false, 'expense description is mandatory');
assert.equal(validateExpenseRecord(bundle, 'owner-1', {
  ...expenseRecord, createdBy: 'seller-A'
}).valid, false, 'expense creator cannot be forged');

const persistedSaleForCancel = {
  id: 'sale-cancel-1', organizationId: 'org-1', storeId: 'store-A',
  quantity: 2, total: 40000, paidAmount: 40000, creditAmount: 0,
  saleType: 'paid', stockProductId: 'product-rice', status: 'validated',
  createdAt: '2026-11-28T10:00:00.000Z'
};
const cancellationRecord = {
  id: 'cancel-1', idempotencyKey: 'cancel-key-1',
  saleId: 'sale-cancel-1', organizationId: 'org-1', storeId: 'store-A',
  createdBy: 'owner-1', createdAt: '2026-11-28T10:10:00.000Z',
  reason: 'Erreur de saisie'
};
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, { ...cancellationRecord, createdAt: '2026-11-28T09:59:00.000Z' },
  null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_sale_cancellation_timestamp', 'cancellation cannot predate its source sale');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, { ...cancellationRecord, createdAt: '2026-11-28T10:12:00.000Z' },
  null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_sale_cancellation_timestamp', 'future-dated cancellation is rejected');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, createdAt: 'invalid-date' },
  cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_sale_cancellation_timestamp', 'invalid source sale date blocks cancellation');
assert.equal(validateSaleCancellation(bundle, 'owner-1', persistedSaleForCancel,
  { ...cancellationRecord, createdAt: '2026-02-30T10:10:00.000Z' },
  null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_sale_cancellation_timestamp', 'cancellation rejects impossible calendar dates');
assert.equal(validateSaleCancellation(bundle, 'owner-1', persistedSaleForCancel,
  cancellationRecord, null, [], [], '2026-02-30T10:11:00.000Z').reason,
  'invalid_sale_cancellation_timestamp', 'cancellation rejects impossible reference dates');
const cancellationCheck = validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z');
assert.equal(cancellationCheck.valid, true, 'owner can prevalidate a valid sale cancellation');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, createdAt: { toDate: () => new Date('2026-11-28T10:00:00.000Z') } },
  cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z').valid, true,
  'sale cancellation accepts the Firestore Timestamp shape written by the server sale callable');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, createdAt: { toDate: () => 'not-a-date' } },
  cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_sale_cancellation_timestamp', 'malformed Firestore Timestamp result is rejected');
assert.equal(cancellationCheck.stockToRestore, 2, 'cancellation signals stock quantity to restore');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, productId: 'product-rice', stockProductId: undefined },
  cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z').stockToRestore, 2,
  'cancellation restores stock using the canonical productId when stockProductId is absent');

assert.equal(cancellationCheck.cashToReverse, 40000, 'cancellation reports cash ledger amount to reverse');
const mixedPaidSaleForCancel = {
  ...persistedSaleForCancel, id: 'sale-cancel-mixed', method: 'Paiement mixte',
  cashPart: 15000, mobilePart: 25000
};
const mixedCancellation = {
  ...cancellationRecord, id: 'cancel-mixed', idempotencyKey: 'cancel-mixed-key',
  saleId: 'sale-cancel-mixed'
};
const mixedCancellationCheck = validateSaleCancellation(bundle, 'owner-1',
  mixedPaidSaleForCancel, mixedCancellation, null, [], [], '2026-11-28T10:11:00.000Z');
assert.equal(mixedCancellationCheck.valid, true,
  'mixed-payment sale cancellation passes settlement validation');
assert.equal(mixedCancellationCheck.cashToReverse, 40000,
  'mixed-payment cancellation preserves total collected amount');
assert.equal(mixedCancellationCheck.paymentMethodToReverse, 'Paiement mixte',
  'mixed-payment cancellation retains original payment method');
assert.equal(mixedCancellationCheck.cashPartToReverse, 15000,
  'mixed-payment cancellation exposes exact cash reversal component');
assert.equal(mixedCancellationCheck.mobilePartToReverse, 25000,
  'mixed-payment cancellation exposes exact mobile reversal component');

assert.equal(validateSaleCancellation(bundle, 'seller-A',
  persistedSaleForCancel, cancellationRecord, null, []).valid, false,
  'seller cannot cancel a validated sale');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, cancellationRecord, { id: 'cancel-previous' }, []).reason,
  'sale_already_cancelled', 'duplicate cancellation is rejected');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, status: 'cancelled' }, cancellationRecord, null, []).reason,
  'sale_already_cancelled', 'cancelled sale cannot be cancelled again');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, { ...cancellationRecord, reason: '' }, null, []).valid,
  false, 'cancellation requires a reason');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, { ...cancellationRecord, idempotencyKey: '' }, null, []).valid,
  false, 'cancellation requires idempotency key');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, cancellationRecord, null, [{ id: 'repayment-1', amount: 10000 }]).reason,
  'sale_has_repayments_requires_refund_workflow', 'sale with repayments requires explicit refund workflow');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, cancellationRecord, null, [], [{ id: 'return-prior' }]).reason,
  'sale_has_returns_requires_return_reversal_workflow',
  'sale with customer returns cannot be cancelled without a dedicated return reversal workflow');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, cancellationRecord, null, [], null).reason,
  'invalid_cancellation_context', 'cancellation requires a valid prior-return history array');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  persistedSaleForCancel, { ...cancellationRecord, storeId: 'store-B' }, null, []).valid,
  false, 'cancellation cannot move across stores');
const fractionalSaleCancellation = validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, quantity: 1.5 }, cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z');
assert.equal(fractionalSaleCancellation.valid, true,
  'fractional sale quantity can be prevalidated for cancellation');
assert.equal(fractionalSaleCancellation.stockToRestore, 1.5,
  'fractional cancellation preserves exact sold quantity');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, paidAmount: 30000 }, cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_persisted_sale_settlement', 'cancellation rejects inconsistent paid and credit totals');
assert.equal(validateSaleCancellation(bundle, 'owner-1',
  { ...persistedSaleForCancel, creditAmount: 5000 }, cancellationRecord, null, [], [], '2026-11-28T10:11:00.000Z').reason,
  'invalid_persisted_sale_settlement', 'cancellation rejects invalid paid-sale credit balance');


// Partial and final receipts for stock-linked purchases.
const stockPurchase = {
  id: 'purchase-stock-1', organizationId: 'org-1', storeId: 'store-A',
  createdBy: 'owner-1', createdAt: '2026-11-28T10:00:00.000Z',
  item: 'Riz', productId: 'product-rice', quantity: 20,
  amount: 200000, method: 'cash'
};
const stockPurchaseStockSnapshot = {
  organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-rice', quantity: 7
};
const firstPurchaseReceipt = {
  id: 'purchase-receipt-1', idempotencyKey: 'purchase-receipt-key-1',
  purchaseId: 'purchase-stock-1', organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-rice', quantity: 12, receivedBy: 'owner-1',
  receivedAt: '2026-11-28T10:05:00.000Z'
};
const firstReceiptCheck = validatePurchaseStockReceipt(bundle, 'owner-1',
  stockPurchase, firstPurchaseReceipt, [], stockPurchaseStockSnapshot,
  '2026-11-28T10:06:00.000Z');
assert.equal(firstReceiptCheck.valid, true, 'owner can receive part of a stock-linked purchase');
assert.equal(firstReceiptCheck.totalReceived, 12, 'partial receipt accumulates received quantity');
assert.equal(firstReceiptCheck.remainingToReceive, 8, 'partial receipt preserves outstanding quantity');
assert.equal(firstReceiptCheck.resultingStockQuantity, 19, 'partial receipt calculates stock increment');
assert.equal(firstReceiptCheck.fullyReceived, false, 'partial receipt does not mark order fully received');
const secondPurchaseReceipt = {
  ...firstPurchaseReceipt, id: 'purchase-receipt-2',
  idempotencyKey: 'purchase-receipt-key-2', quantity: 8,
  receivedAt: '2026-11-28T10:07:00.000Z'
};
const secondReceiptCheck = validatePurchaseStockReceipt(bundle, 'owner-1',
  stockPurchase, secondPurchaseReceipt, [firstPurchaseReceipt],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z');
assert.equal(secondReceiptCheck.valid, true, 'owner can complete a purchase in a second delivery');
assert.equal(secondReceiptCheck.remainingToReceive, 0, 'final receipt closes outstanding quantity');
assert.equal(secondReceiptCheck.fullyReceived, true, 'final receipt marks purchase fully received');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, quantity: 9 }, [firstPurchaseReceipt],
  stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'purchase_receipt_already_applied', 'receipt replay by ID or idempotency key is rejected');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, id: 'receipt-over', idempotencyKey: 'key-over', quantity: 9 },
  [firstPurchaseReceipt], stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'receipt_exceeds_ordered_quantity', 'cumulative receipt cannot exceed ordered quantity');
assert.equal(validatePurchaseStockReceipt(bundle, 'seller-A', stockPurchase,
  { ...firstPurchaseReceipt, receivedBy: 'seller-A' }, [], stockPurchaseStockSnapshot,
  '2026-11-28T10:06:00.000Z').valid, false, 'seller cannot receive owner-only purchases');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, quantity: 1.5 }, [], stockPurchaseStockSnapshot,
  '2026-11-28T10:06:00.000Z').reason,
  'purchase_stock_receipt_prevalidated', 'fractional receipt quantities are accepted to 0.01 precision');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, quantity: 1.5 }, [], stockPurchaseStockSnapshot,
  '2026-11-28T10:06:00.000Z').resultingStockQuantity,
  stockPurchaseStockSnapshot.quantity + 1.5,
  'fractional purchase receipt increments stock precisely');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1',
  { ...stockPurchase, productId: undefined }, firstPurchaseReceipt, [],
  stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'stock_linked_purchase_requires_product', 'stock receipt requires a stable product reference');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, storeId: 'store-B' }, [], stockPurchaseStockSnapshot,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_purchase_receipt_fields', 'receipt cannot be posted to another store');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  firstPurchaseReceipt, [], { ...stockPurchaseStockSnapshot, quantity: -1 },
  '2026-11-28T10:06:00.000Z').reason,
  'purchase_receipt_stock_mismatch', 'receipt refuses an invalid stock snapshot');

assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  secondPurchaseReceipt, [{ ...firstPurchaseReceipt, receivedAt: 'invalid-date' }],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_or_duplicate_prior_purchase_receipt', 'receipt history rejects invalid prior timestamps');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  secondPurchaseReceipt, [{ ...firstPurchaseReceipt, receivedAt: '2026-11-28T10:09:00.000Z' }],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_or_duplicate_prior_purchase_receipt', 'future-dated purchase receipt history is rejected');

assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, receivedAt: '2026-11-28T09:59:00.000Z' }, [],
  stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'invalid_purchase_receipt_timestamp', 'purchase receipt cannot predate its purchase order');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  secondPurchaseReceipt, [{ ...firstPurchaseReceipt, receivedAt: '2026-11-28T09:59:00.000Z' }],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_or_duplicate_prior_purchase_receipt', 'historical receipt cannot predate its purchase order');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...secondPurchaseReceipt, receivedAt: '2026-11-28T10:04:00.000Z' }, [firstPurchaseReceipt],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_purchase_receipt_timestamp', 'new partial receipt cannot be earlier than a prior delivery');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  secondPurchaseReceipt, [{ ...firstPurchaseReceipt, receivedBy: 'seller-B' }],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_prior_purchase_receipt_actor', 'purchase receipt history cannot be attributed to an unauthorized seller');

assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, receivedAt: '2026-02-30T10:05:00.000Z' }, [],
  stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'invalid_purchase_receipt_timestamp', 'impossible calendar date is rejected for a new receipt');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1',
  { ...stockPurchase, createdAt: '2026-11-28T10:07:00.000Z' }, firstPurchaseReceipt, [],
  stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'operation_creation_in_future', 'purchase creation is checked against the caller-supplied reference clock');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  secondPurchaseReceipt, [{ ...firstPurchaseReceipt, receivedAt: '2026-02-30T10:05:00.000Z' }],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_or_duplicate_prior_purchase_receipt', 'impossible calendar date is rejected in receipt history');

assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1',
  { ...stockPurchase, createdAt: '2026-01-01T10:00:00.000Z' },
  secondPurchaseReceipt, [{ ...firstPurchaseReceipt,
    receivedAt: '2026-02-30T10:05:00.000Z' }],
  { ...stockPurchaseStockSnapshot, quantity: 19 }, '2026-11-28T10:08:00.000Z').reason,
  'invalid_or_duplicate_prior_purchase_receipt',
  'prior receipt rejects impossible calendar dates even when normalized date fits chronology');

assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1',
  { ...stockPurchase, createdAt: '2026-02-30T10:00:00.000Z' }, firstPurchaseReceipt, [],
  stockPurchaseStockSnapshot, '2026-11-28T10:06:00.000Z').reason,
  'invalid_purchase_receipt_timestamp', 'impossible calendar date is rejected for purchase creation time');
assert.equal(validatePurchaseStockReceipt(bundle, 'owner-1', stockPurchase,
  { ...firstPurchaseReceipt, id: 'receipt-overflow', idempotencyKey: 'key-overflow' },
  [], { ...stockPurchaseStockSnapshot, quantity: Number.MAX_SAFE_INTEGER },
  '2026-11-28T10:06:00.000Z').reason,
  'purchase_receipt_stock_mismatch', 'stock above the safe 0.01 precision range is rejected');

// Cancellation after a later stock transfer restores the original sale store only.
const cancellableStockSale = {
  id: 'sale-cancel-stock', organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-1', quantity: 2, total: 20000,
  saleType: 'paid', paidAmount: 20000, creditAmount: 0,
  createdBy: 'seller-A', createdAt: '2026-11-28T10:00:00.000Z'
};
const cancellationForStock = {
  id: 'cancel-stock-1', idempotencyKey: 'cancel-stock-key-1',
  saleId: 'sale-cancel-stock', organizationId: 'org-1', storeId: 'store-A',
  createdBy: 'owner-1', createdAt: '2026-11-28T10:05:00.000Z',
  reason: 'Annulation validée'
};
const originalStoreStock = {
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-1', quantity: 4
};
const cancellationStockCheck = validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, originalStoreStock,
  null, [], '2026-11-28T10:07:00.000Z');
assert.equal(cancellationStockCheck.valid, true, 'owner can prevalidate stock restoration for cancellation');
assert.equal(cancellationStockCheck.restoredToStoreId, 'store-A',
  'cancelled sale stock returns to original sale store after later transfer');
assert.equal(cancellationStockCheck.resultingStockQuantity, 6,
  'cancellation restores exactly the sold quantity to original store');
const fractionalCancellationStock = validateSaleCancellationStock(bundle, 'owner-1',
  { ...cancellableStockSale, quantity: 1.5 }, cancellationForStock,
  { ...originalStoreStock, quantity: 4.25 }, null, [], '2026-11-28T10:07:00.000Z');
assert.equal(fractionalCancellationStock.valid, true,
  'fractional sale cancellation stock restoration is accepted');
assert.equal(fractionalCancellationStock.resultingStockQuantity, 5.75,
  'fractional cancellation restores stock using fixed-point arithmetic');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  { ...cancellableStockSale, status: 'cancelled' }, cancellationForStock,
  originalStoreStock).reason, 'sale_already_cancelled',
  'stock helper refuses a second restoration after sale cancellation');

assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, originalStoreStock,
  { id: 'movement-cancel-existing' }).reason,
  'sale_cancellation_stock_already_restored', 'cancellation stock cannot be restored twice');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, originalStoreStock, null,
  [{ id: 'return-already-restocked' }]).reason,
  'sale_has_returns_requires_return_reversal_workflow',
  'stock cancellation cannot restore sold quantity after a prior return');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, originalStoreStock, null, null).reason,
  'invalid_sale_cancellation_stock_context',
  'stock cancellation requires a valid prior-return history array');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, { ...cancellationForStock, storeId: 'store-B' },
  originalStoreStock, null, [], '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_stock_fields', 'cancellation cannot restore to a different store');
assert.equal(validateSaleCancellationStock(bundle, 'seller-A',
  cancellableStockSale, { ...cancellationForStock, createdBy: 'seller-A' },
  originalStoreStock).valid, false, 'seller cannot restore stock through owner cancellation');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  { ...cancellableStockSale, createdAt: '2026-02-30T10:00:00.000Z' },
  cancellationForStock, originalStoreStock, null, [], '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'cancellation stock check rejects impossible original sale dates');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, { ...cancellationForStock, createdAt: '2026-02-30T10:05:00.000Z' },
  originalStoreStock, null, [], '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'cancellation stock check rejects impossible cancellation dates');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, originalStoreStock, null, [],
  '2026-02-30T10:07:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'cancellation stock check rejects impossible reference dates');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, originalStoreStock, null, [],
  '2026-11-28T10:11:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'cancellation stock check rejects a stale cancellation event');
assert.equal(validateSaleCancellationStock(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...originalStoreStock, quantity: Number.MAX_SAFE_INTEGER },
  null, [], '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_stock_fields', 'stock above the safe 0.01 precision range is rejected');

// Cancellation stock journal must match the exact cancellation and original sale.
const cancellationMovement = {
  id: 'movement-cancel-1', idempotencyKey: 'movement-cancel-key-1',
  movementType: 'sale_cancellation', operationId: cancellationForStock.id,
  organizationId: cancellableStockSale.organizationId,
  storeId: cancellableStockSale.storeId, productId: cancellableStockSale.productId,
  quantityDelta: cancellableStockSale.quantity, createdBy: 'owner-1',
  createdAt: '2026-11-28T10:06:00.000Z'
};
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, cancellationMovement,
  '2026-11-28T10:07:00.000Z').valid, true,
  'sale cancellation requires its exact positive stock movement');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  { ...cancellableStockSale, createdAt: '2026-02-30T10:00:00.000Z' },
  cancellationForStock, cancellationMovement, '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'sale cancellation link rejects impossible original sale calendar dates');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, { ...cancellationForStock, createdAt: '2026-02-30T10:00:00.000Z' },
  cancellationMovement, '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'sale cancellation link rejects impossible cancellation calendar dates');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...cancellationMovement, createdAt: '2026-02-30T10:00:00.000Z' },
  '2026-11-28T10:07:00.000Z').reason,
  'sale_cancellation_stock_movement_mismatch',
  'sale cancellation link rejects impossible stock movement calendar dates');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  { ...cancellableStockSale, quantity: 1.5 }, cancellationForStock,
  { ...cancellationMovement, quantityDelta: 1.5 }, '2026-11-28T10:07:00.000Z').valid, true,
  'fractional cancellation movement matches the exact sold quantity');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, { ...cancellationForStock, createdAt: '2026-11-28T09:59:00.000Z' },
  cancellationMovement, '2026-11-28T10:07:00.000Z').reason,
  'invalid_sale_cancellation_movement_timestamp',
  'cancellation cannot predate the original sale');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...cancellationMovement, createdAt: '2026-11-28T10:04:00.000Z' },
  '2026-11-28T10:07:00.000Z').reason,
  'sale_cancellation_stock_movement_mismatch',
  'stock restoration cannot predate its cancellation');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...cancellationMovement, createdAt: '2026-11-28T10:08:00.000Z' },
  '2026-11-28T10:07:00.000Z').reason,
  'sale_cancellation_stock_movement_mismatch',
  'future-dated stock restoration is rejected');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock, null).reason,
  'sale_cancellation_stock_movement_mismatch',
  'cancellation cannot omit required stock restoration movement');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...cancellationMovement, quantityDelta: 1 }).reason,
  'sale_cancellation_stock_movement_mismatch',
  'cancellation movement quantity must equal original sold quantity');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...cancellationMovement, operationId: 'other-cancellation' }).reason,
  'sale_cancellation_stock_movement_mismatch',
  'cancellation movement must reference exact cancellation ID');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, cancellationForStock,
  { ...cancellationMovement, storeId: 'store-B' }).reason,
  'sale_cancellation_stock_movement_mismatch',
  'cancellation stock cannot be credited to another store');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  cancellableStockSale, { ...cancellationForStock, createdBy: 'seller-A' },
  cancellationMovement, '2026-11-28T10:07:00.000Z').reason, 'actor_provenance_mismatch',
  'cancellation movement link enforces authorized patron provenance');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  { ...cancellableStockSale, stockProductId: undefined, productId: undefined },
  cancellationForStock, null, '2026-11-28T10:07:00.000Z').valid, true,
  'sale without a stock product requires no stock movement');
assert.equal(validateSaleCancellationMovementLink(bundle, 'owner-1',
  { ...cancellableStockSale, stockProductId: undefined, productId: undefined },
  cancellationForStock, cancellationMovement).reason,
  'unexpected_sale_cancellation_stock_movement',
  'sale without a stock product cannot create a stock movement');

// The persisted sale must match its exact negative ledger movement.
const saleStockMovement = {
  id: 'movement-sale-link-1', idempotencyKey: 'movement-sale-link-key-1',
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-1',
  movementType: 'sale_decrement', operationId: saleForStock.id,
  quantityDelta: -saleForStock.quantity, createdBy: saleForStock.createdBy,
  createdAt: '2026-11-27T14:10:30.000Z'
};
assert.equal(validateSaleStockDecrementMovementLink(saleForStock, saleStockMovement,
  '2026-11-27T14:11:00.000Z').valid, true,
  'sale links to its exact negative stock movement');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, quantityDelta: -2 },
  '2026-11-27T14:11:00.000Z').valid, false,
  'sale movement quantity must exactly match sold quantity');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, operationId: 'another-sale' },
  '2026-11-27T14:11:00.000Z').valid, false,
  'sale movement must reference the exact sale ID');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, storeId: 'store-B' },
  '2026-11-27T14:11:00.000Z').valid, false,
  'sale movement cannot affect another store');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, createdAt: '2026-11-27T14:09:00.000Z' },
  '2026-11-27T14:11:00.000Z').valid, false,
  'sale movement cannot predate its source sale');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, createdAt: '2026-02-30T14:10:30.000Z' },
  '2026-11-27T14:11:00.000Z').valid, false,
  'sale stock movement rejects an impossible calendar date');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, createdBy: 'seller-B' },
  '2026-11-27T14:11:00.000Z').valid, false,
  'sale movement must preserve the sale actor');
assert.equal(validateSaleStockDecrementMovementLink(
  { ...saleForStock, createdAt: '2026-02-30T14:10:00.000Z' }, saleStockMovement,
  '2026-11-27T14:11:00.000Z').reason, 'invalid_sale_stock_movement_context',
  'sale movement link rejects impossible source-sale calendar dates');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock,
  { ...saleStockMovement, createdAt: '2026-02-30T14:10:30.000Z' },
  '2026-11-27T14:11:00.000Z').reason, 'sale_stock_movement_mismatch',
  'sale movement link rejects impossible ledger calendar dates');
assert.equal(validateSaleStockDecrementMovementLink(saleForStock, saleStockMovement,
  '2026-02-30T14:11:00.000Z').reason, 'invalid_sale_stock_movement_context',
  'sale movement link rejects impossible reference calendar dates');

// Customer returns: quantity, refund/credit reduction and restock are bounded.
const saleForReturn = {
  id: 'sale-return-1', organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-1', quantity: 3, total: 30000, unitPrice: 10000,
  saleType: 'paid', paidAmount: 30000, creditAmount: 0, method: 'Espèces',
  createdBy: 'seller-A', createdAt: '2026-11-28T10:00:00.000Z'
};
const returnStock = {
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-1', quantity: 5
};
const firstReturn = {
  id: 'return-1', idempotencyKey: 'return-key-1', saleId: 'sale-return-1',
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-1',
  quantity: 1, amount: 10000, cashRefundAmount: 10000, creditReductionAmount: 0,
  restockQuantity: 1, damagedQuantity: 0, reason: 'Produit retourné intact',
  createdBy: 'owner-1', createdAt: '2026-11-28T10:05:00.000Z'
};
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-future', idempotencyKey: 'prior-future-key',
    createdAt: '2026-11-28T10:07:00.000Z' }], [], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'future-dated prior sale returns are rejected');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-actor', idempotencyKey: 'prior-actor-key',
    createdBy: 'seller-A' }], [], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'prior return history must be attributed to an authorized owner');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [], [], returnStock, 'not-a-date').reason,
  'invalid_sale_return_timestamp', 'invalid reference time is rejected before history evaluation');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, createdAt: '2026-02-30T10:05:00.000Z' },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_timestamp', 'sale return rejects impossible calendar dates');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, createdAt: '2026-11-28T10:07:00.000Z' },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_timestamp', 'sale return cannot be dated in the future');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, createdAt: '2026-11-28T09:59:00.000Z' },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_timestamp', 'sale return cannot predate its source sale');
assert.equal(validateSaleReturn(bundle, 'owner-1',
  { ...saleForReturn, createdAt: '2026-02-30T10:00:00.000Z' },
  firstReturn, [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_timestamp', 'sale return rejects impossible source sale dates');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-impossible-date',
    idempotencyKey: 'prior-impossible-date-key', createdAt: '2026-02-30T10:04:00.000Z' }],
  [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'return history rejects impossible calendar dates');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, createdAt: '2026-11-28T09:59:00.000Z' },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_timestamp', 'a return cannot be dated before its source sale');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-after-current',
    idempotencyKey: 'prior-after-current-key', createdAt: '2026-11-28T10:05:30.000Z' }],
  [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history',
  'a prior return cannot be timestamped after the return currently being validated');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-before-sale',
    idempotencyKey: 'prior-before-sale-key', createdAt: '2026-11-28T09:59:00.000Z' }],
  [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'historical returns cannot predate their source sale');
const returnCheck = validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [], [], returnStock, '2026-11-28T10:06:00.000Z');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, amount: 20000, cashRefundAmount: 20000 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'return_exceeds_unreturned_sale_value', 'single-unit refund cannot exceed that unit sale price');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-unit-over', idempotencyKey: 'prior-unit-over-key',
    amount: 20000, cashRefundAmount: 20000 }],
  [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'historical return cannot exceed value of returned units');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-quantity-over', idempotencyKey: 'prior-quantity-over-key',
    quantity: 1, amount: 20000, cashRefundAmount: 20000, restockQuantity: 1 }],
  [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'historical return value must match returned quantity ceiling');
assert.equal(returnCheck.valid, true, 'owner can prevalidate a valid paid-sale return');
assert.equal(returnCheck.remainingReturnableQuantity, 2, 'return tracks remaining returnable quantity');
assert.equal(returnCheck.refundedAfter, 10000, 'return tracks cumulative cash refund');
assert.equal(returnCheck.resultingStockQuantity, 6, 'only resellable returned units re-enter stock');
const decimalBaselineReturn = validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [], [], { ...returnStock, quantity: 0.1 }, '2026-11-28T10:06:00.000Z');
assert.equal(decimalBaselineReturn.resultingStockQuantity, 1.1,
  'return stock restoration uses fixed-point arithmetic on decimal baseline stock');
assert.equal(returnCheck.fullyReturned, false, 'partial return leaves sale returnable balance');
const secondReturn = {
  ...firstReturn, id: 'return-2', idempotencyKey: 'return-key-2',
  quantity: 2, amount: 20000, cashRefundAmount: 20000,
  restockQuantity: 1, damagedQuantity: 1, createdAt: '2026-11-28T10:07:00.000Z'
};
const finalReturnCheck = validateSaleReturn(bundle, 'owner-1', saleForReturn,
  secondReturn, [firstReturn], [], { ...returnStock, quantity: 6 },
  '2026-11-28T10:08:00.000Z');
assert.equal(finalReturnCheck.valid, true, 'remaining items can be returned with one damaged unit');
assert.equal(finalReturnCheck.fullyReturned, true, 'all sold quantity can be returned once');
assert.equal(finalReturnCheck.resultingStockQuantity, 7, 'damaged returned unit is not restored to stock');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, id: 'return-over', idempotencyKey: 'return-key-over', quantity: 3, amount: 30000,
    cashRefundAmount: 30000, restockQuantity: 3 },
  [firstReturn], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'return_exceeds_sold_quantity', 'cumulative return quantity cannot exceed sold quantity');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, amount: 35000, cashRefundAmount: 35000 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'return_exceeds_unreturned_sale_value', 'return refund cannot exceed the original sale value');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, id: 'return-dup', idempotencyKey: 'return-key-1' },
  [firstReturn], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'sale_return_already_applied', 'return replay by idempotency key is rejected');
assert.equal(validateSaleReturn(bundle, 'seller-A', saleForReturn,
  { ...firstReturn, createdBy: 'seller-A' }, [], [], returnStock,
  '2026-11-28T10:06:00.000Z').valid, false, 'seller cannot perform owner-only sale returns');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [], [{ id: 'repayment-1' }], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'sale_has_repayments_requires_debt_refund_workflow', 'returns with prior repayments require dedicated debt workflow');
assert.equal(validateSaleReturn(bundle, 'owner-1',
  { ...saleForReturn, status: 'cancelled' }, firstReturn, [], [], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'cancelled_sale_cannot_be_returned', 'cancelled sale cannot be returned again');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, restockQuantity: 2, damagedQuantity: 0 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_fields', 'restocked and damaged quantities must equal returned quantity');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  { ...firstReturn, quantity: 1.5 }, [], [], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_fields', 'fractional return quantities are rejected');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [], [], { ...returnStock, quantity: Number.MAX_SAFE_INTEGER },
  '2026-11-28T10:06:00.000Z').reason,
  'sale_return_stock_mismatch', 'stock above the safe 0.01 precision range is rejected');
const creditSaleForReturn = {
  ...saleForReturn, id: 'sale-credit-return', saleType: 'credit',
  paidAmount: 0, creditAmount: 30000, method: 'Crédit client', clientId: 'client-1'
};
const creditReturn = {
  ...firstReturn, id: 'return-credit', idempotencyKey: 'return-credit-key',
  saleId: 'sale-credit-return', amount: 10000, cashRefundAmount: 0,
  creditReductionAmount: 10000, restockQuantity: 1
};
assert.equal(validateSaleReturn(bundle, 'owner-1', creditSaleForReturn,
  creditReturn, [], [], returnStock, '2026-11-28T10:06:00.000Z').valid,
  true, 'unpaid credit sale return reduces outstanding credit rather than paying cash');
assert.equal(validateSaleReturn(bundle, 'owner-1', creditSaleForReturn,
  { ...creditReturn, cashRefundAmount: 10000, creditReductionAmount: 0 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_credit_sale_return_allocation', 'credit return cannot create an unsupported cash refund');

assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-bad', idempotencyKey: 'prior-bad-key',
    cashRefundAmount: 5000 }], [], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'prior return allocations must match original sale type');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-over', idempotencyKey: 'prior-over-key',
    quantity: 4, amount: 30000, cashRefundAmount: 30000, restockQuantity: 4 }],
  [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_totals', 'inconsistent prior return totals are rejected');
assert.equal(validateSaleReturn(bundle, 'owner-1', saleForReturn,
  firstReturn, [{ ...firstReturn, id: 'prior-date', idempotencyKey: 'prior-date-key',
    createdAt: 'not-a-date' }], [], returnStock,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_existing_sale_return_history', 'prior return history requires a valid timestamp');
// Append-only audit evidence and owner-controlled stock corrections.
const stockSnapshotForAdjustment = {
  organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-rice', quantity: 12
};
const adjustment = {
  id: 'adjust-1', idempotencyKey: 'adjust-key-1',
  organizationId: 'org-1', storeId: 'store-A',
  productId: 'product-rice', delta: -2,
  reason: 'Inventaire physique', createdBy: 'owner-1', createdAt: new Date().toISOString()
};
const adjustmentCheck = validateStockAdjustment(bundle, 'owner-1',
  adjustment, stockSnapshotForAdjustment, null);
assert.equal(adjustmentCheck.valid, true, 'owner can validate a reasoned stock adjustment');
assert.equal(adjustmentCheck.resultingQuantity, 10, 'stock adjustment computes resulting quantity');
assert.equal(validateStockAdjustment(bundle, 'seller-A', adjustment,
  stockSnapshotForAdjustment, null).valid, false, 'seller cannot adjust stock');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, delta: -20 }, stockSnapshotForAdjustment, null).valid, false,
  'stock adjustment cannot make quantity negative');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, reason: '' }, stockSnapshotForAdjustment, null).valid, false,
  'stock adjustment requires a reason');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, delta: 0.5 }, stockSnapshotForAdjustment, null).valid, true,
  'fractional stock adjustments are accepted to 0.01 precision');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, delta: 0.5 }, stockSnapshotForAdjustment, null).resultingQuantity,
  stockSnapshotForAdjustment.quantity + 0.5,
  'fractional stock adjustment uses fixed-point addition');
assert.equal(validateStockAdjustment(bundle, 'owner-1', adjustment,
  stockSnapshotForAdjustment, { id: 'movement-existing' }).reason,
  'stock_adjustment_already_applied', 'stock adjustment replay is rejected');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, createdAt: 'not-a-date' }, stockSnapshotForAdjustment, null).reason,
  'invalid_creation_timestamp', 'stock adjustment requires a valid creation timestamp');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, createdAt: '2026-02-30T12:00:00.000Z' },
  stockSnapshotForAdjustment, null).reason,
  'invalid_stock_adjustment_timestamp',
  'stock adjustment rejects impossible calendar creation dates');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, createdAt: new Date(Date.now() + 60000).toISOString() },
  stockSnapshotForAdjustment, null).reason,
  'invalid_stock_adjustment_timestamp', 'future stock adjustment timestamp is rejected');
assert.equal(validateStockAdjustment(bundle, 'owner-1',
  { ...adjustment, delta: Number.MAX_SAFE_INTEGER },
  { ...stockSnapshotForAdjustment, quantity: 1 }, null).reason,
  'invalid_stock_adjustment_fields', 'stock adjustment resulting quantity must remain a safe integer');


const adjustmentMovement = {
  id: 'movement-adjust-1', idempotencyKey: 'movement-adjust-key-1',
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-rice',
  movementType: 'stock_adjustment', operationId: 'adjust-1',
  quantityDelta: -2, createdBy: 'owner-1', createdAt: adjustment.createdAt
};
assert.equal(validateStockAdjustmentMovementLink(adjustment, adjustmentMovement,
  new Date(Date.now() + 60000).toISOString()).valid, true,
  'stock adjustment links to its exact negative ledger movement');
assert.equal(validateStockAdjustmentMovementLink(adjustment,
  { ...adjustmentMovement, quantityDelta: 2 },
  new Date(Date.now() + 60000).toISOString()).valid, false,
  'stock adjustment movement cannot reverse the adjustment direction');
assert.equal(validateStockAdjustmentMovementLink(adjustment,
  { ...adjustmentMovement, quantityDelta: -3 },
  new Date(Date.now() + 60000).toISOString()).valid, false,
  'stock adjustment movement quantity must exactly match the adjustment');
assert.equal(validateStockAdjustmentMovementLink(adjustment,
  { ...adjustmentMovement, storeId: 'store-B' },
  new Date(Date.now() + 60000).toISOString()).valid, false,
  'stock adjustment movement cannot credit another store');
assert.equal(validateStockAdjustmentMovementLink(adjustment,
  { ...adjustmentMovement, createdAt: '2026-11-28T10:00:00.000Z' },
  new Date(Date.now() + 60000).toISOString()).valid, false,
  'stock adjustment movement cannot predate its adjustment');
assert.equal(validateStockAdjustmentMovementLink(adjustment,
  { ...adjustmentMovement, createdAt: '2026-02-30T10:00:00.000Z' },
  '2026-11-28T11:00:00.000Z').reason,
  'invalid_stock_adjustment_movement_context',
  'stock adjustment movement rejects impossible calendar dates');
assert.equal(validateStockAdjustmentMovementLink(
  { ...adjustment, createdAt: '2026-02-30T10:00:00.000Z' },
  adjustmentMovement, '2026-11-28T11:00:00.000Z').reason,
  'invalid_stock_adjustment_movement_context',
  'stock adjustment rejects impossible operation dates');


// Immutable stock ledger: movement direction, actor/store authorization and organization-wide replay protection.
const stockMovement = {
  id: 'movement-sale-1', idempotencyKey: 'movement-sale-key-1',
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-rice',
  movementType: 'sale_decrement', operationId: 'sale-stock-1',
  quantityDelta: -3, createdBy: 'seller-A', createdAt: '2026-11-28T11:00:00.000Z'
};
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement, [],
  '2026-11-28T11:01:00.000Z').valid, true,
  'assigned seller can append a sale stock-decrement movement');
assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, quantityDelta: '-3' }, [],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_fields',
  'new stock movement rejects numeric strings instead of numeric quantities');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'string-quantity-history', idempotencyKey: 'string-quantity-key',
    operationId: 'string-quantity-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: '-1',
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history',
  'historical stock movement rejects numeric strings');
assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, quantityDelta: 3 }, [], '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_fields', 'sale movement must decrement stock');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'old-movement', idempotencyKey: stockMovement.idempotencyKey,
    operationId: 'old-operation', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A', createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'stock_movement_replay', 'movement idempotency key cannot be reused in the organization');
assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, storeId: 'store-B' }, [], '2026-11-28T11:01:00.000Z').valid,
  false, 'seller cannot append stock movement to another store');
assert.equal(validateStockMovementRecord(bundle, 'seller-B',
  { ...stockMovement, createdBy: 'seller-B' }, [], '2026-11-28T11:01:00.000Z').valid,
  false, 'movement actor must have permission in its store');
assert.equal(validateStockMovementRecord(bundle, 'owner-1',
  { ...stockMovement, movementType: 'stock_adjustment', quantityDelta: 2,
    createdBy: 'owner-1' }, [], '2026-11-28T11:01:00.000Z').valid,
  true, 'owner can append a positive stock adjustment');
assert.equal(validateStockMovementRecord(bundle, 'owner-1',
  { ...stockMovement, movementType: 'stock_adjustment', quantityDelta: 0,
    createdBy: 'owner-1' }, [], '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_fields', 'zero-quantity movement is rejected');
assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, createdAt: '2026-11-28T12:00:00.000Z' }, [],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_timestamp', 'future ledger movement timestamp is rejected');
assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, createdAt: '2026-11-28T10:00:00.000Z' }, [],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_timestamp', 'stale new ledger movement timestamp is rejected');
assert.equal(validateStockMovementRecord(bundle, 'owner-1',
  { ...stockMovement, organizationId: 'org-2', createdBy: 'owner-1' }, [],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_fields', 'ledger movement cannot cross organizations');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'duplicate-history', idempotencyKey: 'other-key',
    operationId: 'old-operation-1', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A', createdAt: '2026-11-28T10:50:00.000Z' },
   { id: 'duplicate-history', idempotencyKey: 'another-key',
    operationId: 'old-operation-2', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A', createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'corrupt duplicate movement history is rejected');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'old-movement', idempotencyKey: 'old-key',
    movementType: 'sale_decrement', operationId: stockMovement.operationId,
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -3,
    organizationId: 'org-1', createdBy: 'seller-A', createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'stock_movement_replay', 'one operation cannot create a second movement of the same type');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'old-movement', idempotencyKey: 'old-key',
    movementType: 'sale_decrement', storeId: 'store-A',
    productId: 'product-rice', quantityDelta: -3, organizationId: 'org-1', createdBy: 'seller-A', createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'movement history requires source operation references');

assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'bad-direction', idempotencyKey: 'bad-direction-key',
    operationId: 'bad-direction-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: 1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'historical sale movement with positive delta is rejected');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'unknown-store', idempotencyKey: 'unknown-store-key',
    operationId: 'unknown-store-op', movementType: 'sale_decrement',
    storeId: 'store-X', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'historical movement for an unknown store is rejected');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'missing-actor', idempotencyKey: 'missing-actor-key',
    operationId: 'missing-actor-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'historical movement requires its actor');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'wrong-store-actor', idempotencyKey: 'wrong-store-actor-key',
    operationId: 'wrong-store-actor-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-B',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'historical seller must be assigned to the movement store');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'seller-adjustment', idempotencyKey: 'seller-adjustment-key',
    operationId: 'seller-adjustment-op', movementType: 'stock_adjustment',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: 1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'historical seller cannot author owner-only stock adjustments');
const suspendedHistoricalSeller = structuredClone(bundle);
suspendedHistoricalSeller.members[1].status = 'suspended';
assert.equal(validateStockMovementRecord(suspendedHistoricalSeller, 'owner-1',
  { ...stockMovement, createdBy: 'owner-1' },
  [{ id: 'suspended-seller-history', idempotencyKey: 'suspended-seller-history-key',
    operationId: 'suspended-seller-history-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').valid,
  true, 'valid historical seller movement remains recognized after seller suspension');
const permissionRevokedHistoricalSeller = structuredClone(bundle);
permissionRevokedHistoricalSeller.members[1].permissions = ['sales:read'];
assert.equal(validateStockMovementRecord(permissionRevokedHistoricalSeller, 'owner-1',
  { ...stockMovement, createdBy: 'owner-1' },
  [{ id: 'permission-revoked-history', idempotencyKey: 'permission-revoked-history-key',
    operationId: 'permission-revoked-history-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').valid,
  true, 'historical seller movement remains valid after current permissions are revoked');

assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, createdAt: '2026-02-30T11:00:00.000Z' }, [],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_fields', 'stock ledger rejects impossible calendar dates');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'impossible-date', idempotencyKey: 'impossible-date-key',
    operationId: 'impossible-date-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-02-30T10:50:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'stock ledger rejects impossible historical calendar dates');
assert.equal(validateStockMovementRecord(bundle, 'seller-A',
  { ...stockMovement, quantityDelta: -0.5 }, [],
  '2026-11-28T11:01:00.000Z').reason, 'stock_movement_valid',
  'fractional stock movements are accepted to 0.01 precision');

assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'future-history', idempotencyKey: 'future-history-key',
    operationId: 'future-history-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T11:02:00.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'invalid_stock_movement_history', 'future historical movement is rejected');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'later-same-stock', idempotencyKey: 'later-same-stock-key',
    operationId: 'later-same-stock-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-rice', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T11:00:30.000Z' }],
  '2026-11-28T11:01:00.000Z').reason,
  'stock_movement_timestamp_regression',
  'new movement cannot predate the latest movement for the same store and product');
assert.equal(validateStockMovementRecord(bundle, 'seller-A', stockMovement,
  [{ id: 'later-other-product', idempotencyKey: 'later-other-product-key',
    operationId: 'later-other-product-op', movementType: 'sale_decrement',
    storeId: 'store-A', productId: 'product-oil', quantityDelta: -1,
    organizationId: 'org-1', createdBy: 'seller-A',
    createdAt: '2026-11-28T11:00:30.000Z' }],
  '2026-11-28T11:01:00.000Z').valid,
  true, 'movement chronology is independent for another product');

// Each partial purchase receipt must credit stock exactly once and only in its store.
const purchaseReceiptForMovement = {
  id: 'purchase-receipt-1', purchaseId: 'purchase-stock-1',
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-rice',
  receivedBy: 'owner-1', quantity: 4,
  idempotencyKey: 'purchase-receipt-key-1',
  receivedAt: '2026-11-28T10:06:00.000Z'
};
const purchaseForMovement = {
  id: 'purchase-stock-1', organizationId: 'org-1',
  storeId: 'store-A', productId: 'product-rice'
};
const purchaseReceiptMovement = {
  id: 'purchase-receipt-move-1', idempotencyKey: 'purchase-receipt-move-key-1',
  movementType: 'purchase_receipt', operationId: purchaseReceiptForMovement.id,
  organizationId: 'org-1', storeId: 'store-A', productId: 'product-rice',
  createdBy: 'owner-1', quantityDelta: 4,
  createdAt: '2026-11-28T10:06:00.000Z'
};
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement, purchaseReceiptMovement).valid, true,
  'purchase receipt movement credits the exact received quantity');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, { ...purchaseReceiptForMovement, idempotencyKey: undefined },
  purchaseReceiptMovement).reason, 'invalid_purchase_receipt_movement_context',
  'purchase receipt movement link requires the receipt idempotency key');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, { ...purchaseReceiptForMovement, receivedAt: undefined },
  purchaseReceiptMovement).reason, 'invalid_purchase_receipt_movement_context',
  'purchase receipt movement link requires a valid receipt timestamp');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement,
  { ...purchaseReceiptMovement, createdAt: undefined }).reason,
  'purchase_receipt_movement_mismatch',
  'purchase receipt movement link requires a valid movement timestamp');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement,
  { ...purchaseReceiptMovement, quantityDelta: 5 }).reason,
  'purchase_receipt_movement_mismatch',
  'purchase receipt movement cannot credit more than the received quantity');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement,
  { ...purchaseReceiptMovement, operationId: purchaseForMovement.id }).valid,
  false, 'purchase receipt movement references the receipt event, not the parent purchase');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement,
  { ...purchaseReceiptMovement, storeId: 'store-B' }).valid,
  false, 'purchase receipt movement cannot credit another store');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, { ...purchaseReceiptForMovement, productId: 'product-other' },
  purchaseReceiptMovement).valid, false,
  'purchase receipt must match the purchased product');

assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement,
  { ...purchaseReceiptMovement, createdAt: '2026-11-28T10:05:00.000Z' },
  '2026-11-28T10:07:00.000Z').reason,
  'purchase_receipt_movement_mismatch',
  'purchase stock movement cannot predate the receipt event');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement,
  { ...purchaseReceiptMovement, createdAt: '2026-11-28T10:08:00.000Z' },
  '2026-11-28T10:07:00.000Z').reason,
  'purchase_receipt_movement_mismatch',
  'purchase stock movement cannot be future-dated');
assert.equal(validatePurchaseReceiptMovementLink(
  purchaseForMovement, purchaseReceiptForMovement, purchaseReceiptMovement,
  '2026-02-30T10:07:00.000Z').reason,
  'invalid_purchase_receipt_movement_context',
  'purchase receipt movement rejects an impossible reference calendar date');


// Fractional sale returns use the same 0.01-unit precision as the stock ledger.
// GNF amounts remain safe integers and fractional values that produce sub-GNF
// amounts are rejected instead of being rounded silently.
const fractionalSale = {
  ...saleForReturn, id: 'sale-return-fractional', quantity: 1.5,
  total: 15000, paidAmount: 15000, unitPrice: 10000
};
const audit80FractionalReturn = {
  ...firstReturn, id: 'return-fractional-1', idempotencyKey: 'return-fractional-key-1',
  saleId: fractionalSale.id, quantity: 0.25, amount: 2500,
  cashRefundAmount: 2500, restockQuantity: 0.2, damagedQuantity: 0.05
};
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  audit80FractionalReturn, [], [], returnStock, '2026-11-28T10:06:00.000Z').valid,
  true, 'fractional sale return of 0.25 units is accepted');
const oddPriceFractionalSale = { ...fractionalSale, unitPrice: 9999,
  total: 14998, paidAmount: 14998 };
const oddPricePriorReturn = { ...audit80FractionalReturn,
  id: 'return-odd-price-prior', idempotencyKey: 'return-odd-price-prior-key',
  saleId: oddPriceFractionalSale.id, quantity: 0.25, amount: 2499,
  cashRefundAmount: 2499, restockQuantity: 0.25, damagedQuantity: 0 };
assert.equal(validateSaleReturn(bundle, 'owner-1', oddPriceFractionalSale,
  { ...oddPricePriorReturn, id: 'return-odd-price-current',
    idempotencyKey: 'return-odd-price-current-key',
    createdAt: '2026-11-28T10:06:00.000Z' },
  [oddPricePriorReturn], [], returnStock, '2026-11-28T10:06:00.000Z').valid,
  true, 'prior fractional return with a fractional theoretical GNF value remains valid');
const priorFractionalReturn = {
  ...audit80FractionalReturn, id: 'return-fractional-prior',
  idempotencyKey: 'return-fractional-prior-key', quantity: 0.5,
  amount: 5000, cashRefundAmount: 5000, restockQuantity: 0.5, damagedQuantity: 0
};
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.75, amount: 7500,
    cashRefundAmount: 7500, restockQuantity: 0.75, damagedQuantity: 0 },
  [priorFractionalReturn], [], returnStock, '2026-11-28T10:06:00.000Z').returnedQuantityAfter,
  1.25, 'fractional prior and current returns aggregate without binary precision drift');
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.26, amount: 2600,
    cashRefundAmount: 2600, restockQuantity: 0.26, damagedQuantity: 0 },
  [priorFractionalReturn], [], returnStock, '2026-11-28T10:06:00.000Z').remainingReturnableQuantity,
  0.74, 'fractional remaining returnable quantity is calculated in integer hundredths');
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.25, amount: 2501,
    cashRefundAmount: 2501, restockQuantity: 0.25, damagedQuantity: 0 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'return_exceeds_unreturned_sale_value', 'fractional return cannot refund above its GNF unit-price value');
assert.equal(validateSaleReturn(bundle, 'owner-1',
  { ...fractionalSale, quantity: 0.0001 },
  audit80FractionalReturn, [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_persisted_sale_for_return', 'sale quantity finer than 0.01 is rejected');
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.255, amount: 2550,
    cashRefundAmount: 2550, restockQuantity: 0.255, damagedQuantity: 0 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_fields', 'return quantity finer than 0.01 is rejected');
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.25, amount: 2500,
    cashRefundAmount: 2500, restockQuantity: 0.15, damagedQuantity: 0.05 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_fields', 'fractional restock and damaged quantities must exactly sum to returned quantity');
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.25, amount: 2500,
    cashRefundAmount: 2500, restockQuantity: 0.25, damagedQuantity: 0 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').valid,
  true, 'fully resellable fractional return is accepted');
assert.equal(validateSaleReturn(bundle, 'owner-1', fractionalSale,
  { ...audit80FractionalReturn, quantity: 0.25, amount: 2500,
    cashRefundAmount: 2500, restockQuantity: 0, damagedQuantity: 0.25 },
  [], [], returnStock, '2026-11-28T10:06:00.000Z').valid,
  true, 'fully damaged fractional return is accepted without restoring stock');

// A customer return must map to exactly its resellable stock quantity.
const returnMovement = {
  id: 'movement-return-1', idempotencyKey: 'movement-return-key-1',
  movementType: 'sale_return', operationId: firstReturn.id,
  organizationId: firstReturn.organizationId, storeId: firstReturn.storeId,
  productId: firstReturn.productId, quantityDelta: firstReturn.restockQuantity,
  createdBy: firstReturn.createdBy,
  createdAt: firstReturn.createdAt
};
assert.equal(validateSaleReturnMovementLink(firstReturn, returnMovement).valid, true,
  'resellable returned units require one matching positive stock movement');
const fractionalLinkFixture80 = { ...firstReturn, id: 'return-fractional',
  restockQuantity: 0.25, damagedQuantity: 0, quantity: 0.25 };
const fractionalLinkMovement80 = { ...returnMovement, id: 'return-movement-fractional',
  operationId: fractionalLinkFixture80.id, quantityDelta: 0.25 };
assert.equal(validateSaleReturnMovementLink(fractionalLinkFixture80,
  fractionalLinkMovement80, '2026-11-28T10:06:00.000Z').valid, true,
  'fractional resellable return quantity links to its stock movement');
assert.equal(validateSaleReturnMovementLink(
  { ...fractionalLinkFixture80, restockQuantity: 0.001 }, fractionalLinkMovement80,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_movement_context',
  'sale return movement link rejects precision below one hundredth');
assert.equal(validateSaleReturnMovementLink(firstReturn,
  { ...returnMovement, createdAt: '2026-11-28T10:04:59.000Z' },
  '2026-11-28T10:06:00.000Z').reason,
  'sale_return_stock_movement_mismatch',
  'stock movement cannot predate its customer return');
assert.equal(validateSaleReturnMovementLink(firstReturn,
  { ...returnMovement, createdAt: '2026-02-30T10:00:00.000Z' },
  '2026-11-28T10:06:00.000Z').reason,
  'sale_return_stock_movement_mismatch',
  'sale return movement rejects impossible calendar dates');
assert.equal(validateSaleReturnMovementLink(firstReturn,
  { ...returnMovement, createdAt: '2026-11-28T10:06:01.000Z' },
  '2026-11-28T10:06:00.000Z').reason,
  'sale_return_stock_movement_mismatch',
  'stock movement cannot be dated in the future');
assert.equal(validateSaleReturnMovementLink(
  { ...firstReturn, createdBy: '' }, returnMovement,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_movement_context',
  'return movement link requires an identified return actor');
assert.equal(validateSaleReturnMovementLink(
  { ...firstReturn, createdAt: undefined }, returnMovement).reason,
  'invalid_sale_return_movement_context',
  'return movement link requires a valid return timestamp');
assert.equal(validateSaleReturnMovementLink(
  firstReturn, { ...returnMovement, createdAt: undefined }).reason,
  'sale_return_stock_movement_mismatch',
  'return movement link requires a valid movement timestamp');
assert.equal(validateSaleReturnMovementLink(firstReturn, null).reason,
  'sale_return_stock_movement_mismatch', 'resellable return cannot omit its stock movement');
assert.equal(validateSaleReturnMovementLink(firstReturn,
  { ...returnMovement, quantityDelta: returnMovement.quantityDelta + 1 }).reason,
  'sale_return_stock_movement_mismatch', 'return movement quantity must equal resellable returned quantity');
assert.equal(validateSaleReturnMovementLink(firstReturn,
  { ...returnMovement, operationId: 'another-return' }).reason,
  'sale_return_stock_movement_mismatch', 'return movement must reference the exact return record');
assert.equal(validateSaleReturnMovementLink(firstReturn,
  { ...returnMovement, storeId: 'store-B' }).reason,
  'sale_return_stock_movement_mismatch', 'return movement cannot credit another store');
assert.equal(validateSaleReturnMovementLink(
  { ...firstReturn, restockQuantity: 0, damagedQuantity: firstReturn.quantity }, null).valid,
  true, 'fully damaged return requires no stock movement');
assert.equal(validateSaleReturnMovementLink(
  { ...firstReturn, restockQuantity: 0, damagedQuantity: firstReturn.quantity,
    createdAt: '2026-11-28T10:06:01.000Z' }, null,
  '2026-11-28T10:06:00.000Z').reason,
  'invalid_sale_return_movement_context',
  'fully damaged return cannot have a future timestamp even without a stock movement');
assert.equal(validateSaleReturnMovementLink(
  { ...firstReturn, restockQuantity: 0, damagedQuantity: firstReturn.quantity },
  returnMovement).reason, 'unexpected_sale_return_stock_movement',
  'fully damaged return cannot create a stock increase');

const auditEvent = {
  id: 'audit-1', organizationId: 'org-1', storeId: 'store-A',
  actorUid: 'seller-A', action: 'sale.created',
  targetType: 'sale', targetId: 'sale-1', operationId: 'sale-op-1',
  createdAt: '2026-11-28T11:00:00.000Z'
};
assert.equal(validateAuditEvent(bundle, 'seller-A', auditEvent,
  '2026-11-28T11:00:30.000Z').valid, true,
  'assigned seller event for an allowed sale operation is accepted');
assert.equal(validateAuditEvent(bundle, 'seller-B', auditEvent,
  '2026-11-28T11:00:30.000Z').valid, false,
  'audit actor cannot be forged across seller identities');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, storeId: 'store-B' }, '2026-11-28T11:00:30.000Z').valid,
  false, 'seller cannot write audit events into another store');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, action: 'expense.created' }, '2026-11-28T11:00:30.000Z').valid,
  false, 'seller cannot create expense audit evidence');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, createdAt: 'not-a-date' }, '2026-11-28T11:00:30.000Z').valid,
  false, 'audit event timestamp must be valid');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, createdAt: '2026-02-30T11:00:00.000Z' }, '2026-11-28T11:00:30.000Z').reason,
  'invalid_audit_event_timestamp', 'audit event rejects impossible calendar dates');
assert.equal(validateAuditEvent(bundle, 'seller-A', auditEvent,
  '2026-02-30T11:00:30.000Z').reason,
  'invalid_audit_event_timestamp', 'audit validator rejects impossible current timestamps');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, operationId: '' }, '2026-11-28T11:00:30.000Z').valid,
  false, 'audit event must reference its originating operation');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, action: 'untrusted.admin' }, '2026-11-28T11:00:30.000Z').valid,
  false, 'unknown audit action is rejected');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'expense.created', targetType: 'expense' },
  '2026-11-28T11:00:30.000Z').valid, true,
  'owner expense event is accepted');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'purchase.created', targetType: 'purchase' },
  '2026-11-28T11:00:30.000Z').valid, true,
  'owner purchase creation event requires and receives purchases:create');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'debt.created', targetType: 'debt' },
  '2026-11-28T11:00:30.000Z').valid, true,
  'owner debt event must target a debt record');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'debt.created', targetType: 'sale' },
  '2026-11-28T11:00:30.000Z').reason,
  'invalid_audit_event_fields', 'debt audit event cannot target an unrelated sale record');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'payment.reversed', targetType: 'debt' },
  '2026-11-28T11:00:30.000Z').reason,
  'invalid_audit_event_fields', 'payment reversal audit event must target a payment record');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, action: 'purchase.created', targetType: 'purchase' },
  '2026-11-28T11:00:30.000Z').valid, false,
  'seller cannot write purchase creation audit evidence');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'sale.returned' },
  '2026-11-28T11:00:30.000Z').valid, true,
  'owner sale-return audit event requires sales:return');
assert.equal(validateAuditEvent(bundle, 'seller-A',
  { ...auditEvent, action: 'sale.returned' },
  '2026-11-28T11:00:30.000Z').valid, false,
  'seller cannot write sale-return audit evidence without sales:return');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'expense.created', targetType: 'expense' },
  '2026-11-28T11:00:30.000Z').valid, true,
  'owner expense creation event requires and receives expenses:create');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'expense.created', targetType: 'sale' },
  '2026-11-28T11:00:30.000Z').reason,
  'invalid_audit_event_fields', 'expense audit event cannot target a sale record');
assert.equal(validateAuditEvent(bundle, 'owner-1',
  { ...auditEvent, actorUid: 'owner-1', action: 'sale.returned', targetType: 'expense' },
  '2026-11-28T11:00:30.000Z').reason,
  'invalid_audit_event_fields', 'sale-return audit event cannot target an expense record');

 
// Seller views use positive field allowlists for sales, debts and repayments.
const sellerSale = projectSellerSale({
  id: 'sale-safe', organizationId: 'org-1', storeId: 'store-A',
  product: 'Riz', quantity: 2, unitPrice: 5000, total: 10000,
  date: '2026-11-28', saleType: 'cash', method: 'cash',
  paidAmount: 10000, creditAmount: 0, createdBy: 'seller-A',
  purchasePrice: 3000, grossProfit: 4000, internalNotes: 'secret'
});
assert.deepEqual(Object.keys(sellerSale).sort(),
  ['createdBy','creditAmount','date','id','method','organizationId','paidAmount','product','quantity','saleType','storeId','total','unitPrice'].sort(),
  'seller sale projection contains only operational allowlisted fields');
assert.equal(Object.hasOwn(sellerSale, 'purchasePrice'), false,
  'seller sale projection excludes purchase cost');
assert.equal(Object.hasOwn(sellerSale, 'grossProfit'), false,
  'seller sale projection excludes gross profit');

const sellerDebt = projectSellerDebt({
  id: 'debt-safe', organizationId: 'org-1', storeId: 'store-A',
  clientId: 'client-1', saleId: 'sale-safe', amount: 10000,
  paidAmount: 2000, remaining: 8000, status: 'partial',
  supplierCost: 5000, margin: 3000
});
assert.equal(sellerDebt.remaining, 8000, 'seller can see debt balance needed for collection');
assert.equal(Object.hasOwn(sellerDebt, 'supplierCost'), false,
  'seller debt projection excludes supplier cost');
assert.equal(Object.hasOwn(sellerDebt, 'margin'), false,
  'seller debt projection excludes margin');

const sellerPayment = projectSellerPayment({
  id: 'payment-safe', organizationId: 'org-1', storeId: 'store-A',
  debtId: 'debt-safe', clientId: 'client-1', amount: 2000,
  method: 'cash', date: '2026-11-28', createdBy: 'seller-A',
  costSnapshot: 1500, netProfit: 500
});
assert.equal(sellerPayment.amount, 2000, 'seller can see received repayment amount');
assert.equal(Object.hasOwn(sellerPayment, 'costSnapshot'), false,
  'seller payment projection excludes cost snapshot');
assert.equal(Object.hasOwn(sellerPayment, 'netProfit'), false,
  'seller payment projection excludes net profit');

assert.equal(validateSellerOperationalRecord({
  id: 'sale-1', details: [{ payment: { profit_margin: 15 } }]
}).valid, false, 'seller operational records reject nested profit fields');
assert.equal(validateSellerOperationalRecord({
  id: 'sale-2', total: 10000, paidAmount: 10000, method: 'cash'
}).valid, true, 'seller operational records allow ordinary settlement fields');
assert.equal(validateSellerOperationalRecord(null).valid, false,
  'seller operational record validator rejects missing objects');

assert.equal(validateSellerOperationalRecord({
  id: 'sale-3', details: [{ 'profit.margin': 15 }]
}).valid, false, 'seller operational records reject dotted profit field aliases');
assert.equal(validateSellerOperationalRecord({
  id: 'sale-4', details: [{ 'purchase price': 1200 }]
}).valid, false, 'seller operational records reject spaced purchase cost field aliases');


// Patron-to-seller work orders, supplier orders and store transfers remain distinct.
const { validateBusinessOrderTransition } = require('./multi-store-model');
const taskBase = {
  id: 'task-1', workflowType: 'patron_task', organizationId: 'org-1',
  storeId: 'store-A', status: 'assigned', assignedSellerUid: 'seller-A',
  createdBy: 'owner-1', createdAt: '2026-11-28T11:00:00.000Z'
};
const taskAccept = {
  orderId: 'task-1', workflowType: 'patron_task', organizationId: 'org-1',
  storeId: 'store-A', createdBy: 'owner-1', transitionId: 'task-event-1',
  idempotencyKey: 'task-key-1', status: 'accepted', assignedSellerUid: 'seller-A', updatedBy: 'seller-A',
  updatedAt: '2026-11-28T12:00:00.000Z'
};
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskBase,
  taskAccept, [], '2026-11-28T12:01:00.000Z').valid, true,
  'assigned seller can accept patron work order');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A',
  { ...taskBase, createdAt: undefined }, taskAccept, [],
  '2026-11-28T12:01:00.000Z').reason,
  'invalid_order_transition_timestamp',
  'order transition requires a trusted persisted creation timestamp');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A',
  taskBase, { ...taskAccept, updatedAt: '2026-11-28T10:59:00.000Z' }, [],
  '2026-11-28T12:01:00.000Z').reason,
  'invalid_order_transition_timestamp',
  'order transition cannot predate order creation');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-B', taskBase,
  { ...taskAccept, updatedBy: 'seller-B' }, [], '2026-11-28T12:01:00.000Z').valid, false,
  'seller from another store cannot accept work order');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskBase,
  { ...taskAccept, status: 'refused', reason: '' }, [], '2026-11-28T12:01:00.000Z').reason,
  'refusal_reason_required', 'seller refusal requires a reason');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskBase,
  { ...taskAccept, status: 'completed' }, [], '2026-11-28T12:01:00.000Z').valid, false,
  'seller cannot skip acceptance and complete assigned work');
const taskAccepted = { ...taskBase, status: 'accepted' };
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskAccepted,
  { ...taskAccept, status: 'completed', transitionId: 'task-event-skip',
    idempotencyKey: 'task-key-skip' }, [], '2026-11-28T12:01:00.000Z').valid,
  false, 'seller cannot skip the in-progress stage after acceptance');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskAccepted,
  { ...taskAccept, status: 'in_progress', transitionId: 'task-event-start',
    idempotencyKey: 'task-key-start' }, [], '2026-11-28T12:01:00.000Z').valid,
  true, 'assigned seller can start accepted work');
const taskInProgress = { ...taskBase, status: 'in_progress' };
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskInProgress,
  { ...taskAccept, status: 'completed', transitionId: 'task-event-done',
    idempotencyKey: 'task-key-done' }, [], '2026-11-28T12:01:00.000Z').valid,
  true, 'assigned seller can complete work after it is in progress');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskBase,
  taskAccept, ['task-event-1'], '2026-11-28T12:01:00.000Z').reason,
  'invalid_order_transition_fields', 'replayed transition ID is rejected');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...taskBase, status: 'draft' },
  { ...taskAccept, status: 'assigned', assignedSellerUid: 'seller-A',
    updatedBy: 'owner-1', transitionId: 'task-event-2', idempotencyKey: 'task-key-2' },
  [], '2026-11-28T12:01:00.000Z').valid, true,
  'owner can assign a work order to a seller assigned to the store');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...taskBase, status: 'draft' },
  { ...taskAccept, status: 'assigned', assignedSellerUid: 'seller-A',
    updatedBy: 'owner-1', transitionId: 'task-event-3', idempotencyKey: 'task-key-3' },
  [], '2026-11-28T12:01:00.000Z').valid, true,
  'owner can assign work to seller assigned to store A');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...taskBase, status: 'draft' },
  { ...taskAccept, status: 'assigned', assignedSellerUid: 'seller-B',
    updatedBy: 'owner-1', transitionId: 'task-event-4', idempotencyKey: 'task-key-4' },
  [], '2026-11-28T12:01:00.000Z').valid, false,
  'owner cannot assign a store A task to seller assigned only to store B');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...taskBase, status: 'unknown_state' },
  { ...taskAccept, status: 'cancelled', assignedSellerUid: 'seller-A',
    updatedBy: 'owner-1', transitionId: 'task-event-invalid-from',
    idempotencyKey: 'task-key-invalid-from' },
  [], '2026-11-28T12:01:00.000Z').valid, false,
  'owner cannot cancel a work order whose persisted status is unknown');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...taskBase, status: 'draft' },
  { ...taskAccept, status: 'unknown_state', assignedSellerUid: 'seller-A',
    updatedBy: 'owner-1', transitionId: 'task-event-invalid-to',
    idempotencyKey: 'task-key-invalid-to' },
  [], '2026-11-28T12:01:00.000Z').valid, false,
  'work order cannot transition into an unknown status');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskBase,
  { ...taskAccept, updatedAt: '2026-02-30T12:00:00.000Z' }, [],
  '2026-11-28T12:01:00.000Z').valid, false,
  'order transition rejects impossible calendar dates');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', taskBase,
  { ...taskAccept, transitionId: 'task-event-bad-now', idempotencyKey: 'task-key-bad-now' }, [],
  '2026-02-30T12:01:00.000Z').valid, false,
  'order transition rejects impossible reference-clock dates');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A',
  { ...taskBase, updatedAt: '2026-02-30T11:00:00.000Z' },
  { ...taskAccept, transitionId: 'task-event-bad-prior', idempotencyKey: 'task-key-bad-prior' }, [],
  '2026-11-28T12:01:00.000Z').valid, false,
  'order transition rejects impossible persisted prior timestamps');

const supplierOrder = {
  id: 'supplier-order-1', workflowType: 'supplier_order',
  organizationId: 'org-1', storeId: 'store-A', status: 'submitted',
  createdBy: 'owner-1', createdAt: '2026-11-28T11:00:00.000Z'
};
const supplierAccepted = {
  orderId: 'supplier-order-1', workflowType: 'supplier_order',
  organizationId: 'org-1', storeId: 'store-A', createdBy: 'owner-1',
  transitionId: 'supplier-event-1', idempotencyKey: 'supplier-key-1',
  status: 'supplier_accepted', updatedBy: 'owner-1',
  updatedAt: '2026-11-28T12:00:00.000Z'
};
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1', supplierOrder,
  supplierAccepted, [], '2026-11-28T12:01:00.000Z').valid, true,
  'owner records supplier acceptance');
assert.equal(validateBusinessOrderTransition(bundle, 'seller-A', supplierOrder,
  { ...supplierAccepted, updatedBy: 'seller-A' }, [], '2026-11-28T12:01:00.000Z').valid, false,
  'seller cannot manage supplier purchase orders');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1', supplierOrder,
  { ...supplierAccepted, status: 'supplier_refused', reason: '' },
  [], '2026-11-28T12:01:00.000Z').reason,
  'refusal_reason_required', 'supplier refusal requires a recorded reason');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...supplierOrder, status: 'received' },
  { ...supplierAccepted, status: 'submitted', transitionId: 'supplier-event-2',
    idempotencyKey: 'supplier-key-2' }, [], '2026-11-28T12:01:00.000Z').valid,
  false, 'received supplier order cannot be reopened as submitted');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1', supplierOrder,
  { ...supplierAccepted, updatedAt: 'not-a-date' }, [], '2026-11-28T12:01:00.000Z').valid,
  false, 'order transition requires a valid timestamp');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...supplierOrder, updatedAt: '2026-11-28T12:00:30.000Z' },
  { ...supplierAccepted, updatedAt: '2026-11-28T12:00:00.000Z' },
  [], '2026-11-28T12:01:00.000Z').reason,
  'order_transition_timestamp_regression',
  'order transition cannot be dated before the previous persisted order update');
assert.equal(validateBusinessOrderTransition(bundle, 'owner-1',
  { ...supplierOrder, updatedAt: '2026-11-28T12:00:00.000Z' },
  { ...supplierAccepted, updatedAt: '2026-11-28T12:00:00.000Z' },
  [], '2026-11-28T12:01:00.000Z').valid,
  true, 'order transition may retain the same timestamp precision as prior state');

console.log(`PASS: ${assertionCount} multi-store model, permission, provenance, seller lifecycle, seller-data, debt-payment-reversal, purchase-receipt, cancellation-stock, sale-stock-link, sale-return and stock-transfer assertions`);
