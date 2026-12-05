'use strict';

/**
 * COMPTIVA multi-store domain prototype.
 * Pure validation/authorization helpers; not wired to Firebase or the UI.
 * Server-side Firestore rules must independently enforce the same policy.
 */

const SELLER_DEFAULT_ACTIONS = Object.freeze([
  'store:read',
  'clients:read',
  'clients:create',
  'products:read',
  'stock:read',
  'sales:read',
  'sales:create',
  'debts:read',
  'debts:create',
  'payments:read',
  'payments:create',
  'transfers:read',
  'transfers:receive',
  // Seller defaults are deliberately limited to daily store operations.
  // Financial reporting, purchases, expenses and profit remain owner-only.
]);

const OWNER_ACTIONS = Object.freeze([
  ...SELLER_DEFAULT_ACTIONS,
  'dashboard:read',
  'reports:read',
  'purchases:read',
  'purchases:create',
  'expenses:read',
  'expenses:create',
  'expenses:update',
  'expenses:delete',
  'stores:manage',
  'members:manage',
  'products:manage',
  'stock:adjust',
  'sales:update',
  'sales:cancel',
  'sales:return',
  'debts:update',
  'payments:reverse',
  'purchases:update',
  'expenses:update',
  'audit:read',
  'transfers:create',
  'transfers:receive'
]);

/**
 * Quantités physiques : précision fixe de 0,01 unité.
 * Les montants financiers restent des entiers en GNF.
 * Convertir en unités entières avant toute addition/soustraction pour éviter
 * les erreurs binaires (ex. 0.1 + 0.2).
 */
const QUANTITY_SCALE = 100;
function quantityToUnits(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const scaled = value * QUANTITY_SCALE;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 1e-7) return null;
  return rounded;
}
function isValidQuantity(value, allowZero = true) {
  const units = quantityToUnits(value);
  return units !== null && (allowZero ? units >= 0 : units > 0);
}
function quantityFromUnits(units) {
  if (!Number.isSafeInteger(units)) return null;
  return units / QUANTITY_SCALE;
}
function addQuantities(left, right) {
  const a = quantityToUnits(left), b = quantityToUnits(right);
  return a === null || b === null ? null : quantityFromUnits(a + b);
}
function subtractQuantities(left, right) {
  const a = quantityToUnits(left), b = quantityToUnits(right);
  return a === null || b === null ? null : quantityFromUnits(a - b);
}
function quantitiesEqual(left, right) {
  const a = quantityToUnits(left), b = quantityToUnits(right);
  return a !== null && b !== null && a === b;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// Date.parse normalizes impossible calendar dates (for example February 30).
// Persisted receipt timestamps must be real ISO-8601 calendar timestamps.
function timestampMillis(value) {
  if (typeof value === 'string') return isValidIsoTimestamp(value) ? Date.parse(value) : NaN;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
  // Firestore Admin/Client Timestamp objects expose toDate(); accept only a real Date result.
  if (isRecord(value) && typeof value.toDate === 'function') {
    try {
      const date = value.toDate();
      return date instanceof Date && Number.isFinite(date.getTime()) ? date.getTime() : NaN;
    } catch (_) { return NaN; }
  }
  return NaN;
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day &&
    Number.isFinite(Date.parse(value));
}

function uniqueBy(items, key) {
  const seen = new Set();
  for (const item of items) {
    const value = item && item[key];
    if (!nonEmptyString(value) || seen.has(value)) return false;
    seen.add(value);
  }
  return true;
}

/**
 * Patron plan requires at least two and at most five active stores.
 * Keep this separate from validateOrganizationBundle: standard merchants
 * are allowed to operate a single store.
 */
function validatePatronStoreCount(storeCount) {
  if (!Number.isInteger(storeCount)) {
    return { valid: false, reason: 'patron_store_count_must_be_integer' };
  }
  if (storeCount < 2) {
    return { valid: false, reason: 'patron_requires_at_least_two_stores' };
  }
  if (storeCount > 5) {
    return { valid: false, reason: 'patron_store_count_exceeds_five' };
  }
  return { valid: true, reason: 'patron_store_count_valid' };
}

/**
 * Expected input:
 * {
 *   organization: { id, ownerUid, status: 'active' },
 *   stores: [{ id, organizationId, status: 'active' }],
 *   members: [{ uid, organizationId, role: 'owner'|'seller',
 *               status: 'active'|'invited'|'suspended',
 *               storeIds: string[], permissions?: string[] }]
 * }
 */
function validateOrganizationBundle(bundle) {
  const errors = [];
  if (!isRecord(bundle)) return { valid: false, errors: ['bundle_not_object'] };

  const org = bundle.organization;
  const stores = bundle.stores;
  const members = bundle.members;

  if (!isRecord(org) || !nonEmptyString(org.id) || !nonEmptyString(org.ownerUid)) {
    errors.push('invalid_organization');
  } else if (org.status !== 'active') {
    errors.push('organization_not_active');
  }

  if (!Array.isArray(stores) || !Array.isArray(members)) {
    errors.push('stores_and_members_must_be_arrays');
    return { valid: false, errors };
  }

  if (stores.length < 1 || stores.length > 5) {
    errors.push('organization_store_count_out_of_range');
  }

  if (!uniqueBy(stores, 'id')) errors.push('invalid_or_duplicate_store_ids');
  if (!uniqueBy(members, 'uid')) errors.push('invalid_or_duplicate_member_uids');

  const storeIds = new Set(stores.map(s => s && s.id).filter(nonEmptyString));
  for (const store of stores) {
    if (!isRecord(store) || !nonEmptyString(store.id) ||
        !org || store.organizationId !== org.id || store.status !== 'active') {
      errors.push('invalid_or_cross_organization_store');
      break;
    }
  }

  let ownerCount = 0;
  for (const member of members) {
    if (!isRecord(member) || !nonEmptyString(member.uid) ||
        !org || member.organizationId !== org.id ||
        !['owner', 'seller'].includes(member.role) ||
        !['active', 'invited', 'suspended'].includes(member.status) ||
        !Array.isArray(member.storeIds)) {
      errors.push('invalid_member');
      break;
    }

    if (member.role === 'owner') {
      ownerCount++;
      if (member.uid !== org.ownerUid) errors.push('owner_uid_mismatch');
      if (member.status !== 'active') errors.push('owner_member_not_active');
    } else {
      if (member.uid === org.ownerUid) errors.push('owner_cannot_be_seller');
      if (member.storeIds.length === 0) errors.push('seller_without_store_assignment');
    }

    if (new Set(member.storeIds).size !== member.storeIds.length ||
        member.storeIds.some(id => !storeIds.has(id))) {
      errors.push('invalid_member_store_assignment');
    }

    if (member.permissions !== undefined &&
        (!Array.isArray(member.permissions) ||
         member.permissions.some(p => typeof p !== 'string' || !p.trim()) ||
         new Set(member.permissions).size !== member.permissions.length ||
         (member.role === 'seller' &&
          member.permissions.some(p => !SELLER_DEFAULT_ACTIONS.includes(p))))) {
      errors.push('invalid_member_permissions');
    }
  }

  if (ownerCount !== 1) errors.push('exactly_one_owner_required');
  return { valid: errors.length === 0, errors: [...new Set(errors)] };
}

/**
 * Authorization decision for a single organization/store/action.
 * The caller must obtain actorUid from the verified Firebase Auth session,
 * never from a client-supplied request body.
 */
function authorizeStoreAction(bundle, actorUid, storeId, action) {
  const validation = validateOrganizationBundle(bundle);
  if (!validation.valid) {
    return { allowed: false, reason: 'invalid_organization_model', errors: validation.errors };
  }
  if (!nonEmptyString(actorUid) || !nonEmptyString(storeId) || !nonEmptyString(action)) {
    return { allowed: false, reason: 'missing_context' };
  }

  const org = bundle.organization;
  const store = bundle.stores.find(item => item.id === storeId);
  if (!store || store.organizationId !== org.id || store.status !== 'active') {
    return { allowed: false, reason: 'store_not_in_organization' };
  }

  const member = bundle.members.find(item => item.uid === actorUid);
  if (!member || member.organizationId !== org.id || member.status !== 'active') {
    return { allowed: false, reason: 'not_an_active_member' };
  }

  if (member.role === 'owner') {
    if (member.uid !== org.ownerUid) return { allowed: false, reason: 'owner_identity_mismatch' };
    return {
      allowed: OWNER_ACTIONS.includes(action),
      reason: OWNER_ACTIONS.includes(action) ? 'owner_allowed' : 'unknown_or_forbidden_action'
    };
  }

  if (member.role !== 'seller' || !member.storeIds.includes(storeId)) {
    return { allowed: false, reason: 'store_not_assigned_to_seller' };
  }

  const granted = Array.isArray(member.permissions)
    ? member.permissions
    : SELLER_DEFAULT_ACTIONS;
  const allowed = SELLER_DEFAULT_ACTIONS.includes(action) && granted.includes(action);
  return { allowed, reason: allowed ? 'seller_allowed' : 'seller_permission_denied' };
}


/**
 * Validate mandatory provenance before a business operation is accepted.
 * This is a client-independent contract only; the trusted server must stamp
 * createdBy/createdAt and prevent clients from rewriting original provenance.
 */
function validateOperationRecord(bundle, actorUid, action, record) {
  if (!isRecord(record)) return { valid: false, reason: 'operation_not_object' };
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  const required = ['id', 'organizationId', 'storeId', 'createdBy', 'createdAt'];
  if (required.some(key => !nonEmptyString(record[key]))) {
    return { valid: false, reason: 'missing_provenance' };
  }
  if (record.organizationId !== bundle?.organization?.id) {
    return { valid: false, reason: 'organization_mismatch' };
  }
  if (!bundle.stores.some(store => store.id === record.storeId)) {
    return { valid: false, reason: 'store_mismatch' };
  }
  if (!isValidIsoTimestamp(record.createdAt)) {
    return { valid: false, reason: 'invalid_creation_timestamp' };
  }
  const createdAtMs = Date.parse(record.createdAt);
  const hasUpdatedBy = record.updatedBy !== undefined;
  const hasUpdatedAt = record.updatedAt !== undefined;
  if (hasUpdatedBy !== hasUpdatedAt) {
    return { valid: false, reason: 'incomplete_update_provenance' };
  }
  if (typeof action === 'string' && action.endsWith(':create') && hasUpdatedBy) {
    return { valid: false, reason: 'creation_cannot_claim_update_provenance' };
  }
  if (hasUpdatedBy &&
      (!nonEmptyString(record.updatedBy) || !isValidIsoTimestamp(record.updatedAt))) {
    return { valid: false, reason: 'invalid_update_provenance' };
  }
  if (hasUpdatedBy && Date.parse(record.updatedAt) < createdAtMs) {
    return { valid: false, reason: 'update_timestamp_before_creation' };
  }
  if ((hasUpdatedBy ? record.updatedBy : record.createdBy) !== actorUid) {
    return { valid: false, reason: 'actor_provenance_mismatch' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, record.storeId, action);
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  return { valid: true, reason: 'operation_provenance_valid' };
}


/**
 * Validate an update against the persisted version. Original identity and
 * provenance fields are immutable; the caller must load previousRecord from
 * trusted storage and must not accept it from the request body.
 */
function validateOperationUpdate(bundle, actorUid, action, previousRecord, nextRecord, now = new Date().toISOString()) {
  if (typeof action !== 'string' || !action.endsWith(':update')) {
    return { valid: false, reason: 'update_action_required' };
  }
  if (!isRecord(previousRecord) || !isRecord(nextRecord)) {
    return { valid: false, reason: 'missing_persisted_or_next_record' };
  }
  const immutableFields = ['id', 'organizationId', 'storeId', 'createdBy', 'createdAt'];
  for (const field of immutableFields) {
    if (previousRecord[field] !== nextRecord[field]) {
      return { valid: false, reason: 'immutable_provenance_changed' };
    }
  }
  if (nextRecord.updatedBy !== actorUid ||
      !isValidIsoTimestamp(nextRecord.updatedAt) ||
      !isValidIsoTimestamp(nextRecord.createdAt)) {
    return { valid: false, reason: 'invalid_update_actor_or_timestamp' };
  }
  const previousTimestamp = previousRecord.updatedAt ?? previousRecord.createdAt;
  if (!isValidIsoTimestamp(previousRecord.createdAt) ||
      !isValidIsoTimestamp(previousTimestamp)) {
    return { valid: false, reason: 'invalid_persisted_operation_timestamp' };
  }
  const updatedMs = Date.parse(nextRecord.updatedAt);
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  if (!Number.isFinite(nowMs) || updatedMs > nowMs) {
    return { valid: false, reason: 'update_timestamp_in_future' };
  }
  if (updatedMs < Date.parse(previousTimestamp)) {
    return { valid: false, reason: 'update_timestamp_regression' };
  }
  return validateOperationRecord(bundle, actorUid, action, nextRecord);
}


/**
 * Validate a pending seller invitation before a trusted backend persists it.
 * The backend must generate/store a one-time token hash, send the invitation,
 * and independently enforce all checks. This helper is not an invitation sender
 * or a security boundary.
 */
function validateSellerInvitation(bundle, actorUid, invitation, now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(invitation)) return { valid: false, reason: 'invitation_not_object' };

  const owner = bundle.members.find(member =>
    member.uid === actorUid && member.role === 'owner' && member.status === 'active'
  );
  if (!owner || actorUid !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'owner_only' };
  }

  const email = invitation.email;
  if (typeof email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      email !== email.trim().toLowerCase()) {
    return { valid: false, reason: 'invalid_normalized_email' };
  }
  if (invitation.organizationId !== bundle.organization.id ||
      invitation.role !== 'seller' ||
      invitation.status !== 'pending' ||
      invitation.createdBy !== actorUid ||
      !nonEmptyString(invitation.id)) {
    return { valid: false, reason: 'invalid_invitation_identity_or_state' };
  }
  if (!Array.isArray(invitation.storeIds) || invitation.storeIds.length === 0 ||
      new Set(invitation.storeIds).size !== invitation.storeIds.length ||
      invitation.storeIds.some(id => !bundle.stores.some(store =>
        store.id === id && store.status === 'active'
      ))) {
    return { valid: false, reason: 'invalid_invitation_store_assignment' };
  }
  if (invitation.permissions !== undefined &&
      (!Array.isArray(invitation.permissions) ||
       invitation.permissions.some(permission =>
         !SELLER_DEFAULT_ACTIONS.includes(permission)
       ) ||
       new Set(invitation.permissions).size !== invitation.permissions.length)) {
    return { valid: false, reason: 'invalid_or_elevated_seller_permissions' };
  }

  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(invitation.createdAt) ? Date.parse(invitation.createdAt) : NaN;
  const expiresMs = isValidIsoTimestamp(invitation.expiresAt) ? Date.parse(invitation.expiresAt) : NaN;
  const maxLifetimeMs = 7 * 24 * 60 * 60 * 1000;
  if (![nowMs, createdMs, expiresMs].every(Number.isFinite) ||
      createdMs > nowMs || expiresMs <= nowMs ||
      expiresMs <= createdMs || expiresMs - createdMs > maxLifetimeMs) {
    return { valid: false, reason: 'invalid_or_expired_invitation_window' };
  }
  return { valid: true, reason: 'seller_invitation_valid' };
}


/**
 * Reject a product document that is about to be made directly readable by a
 * seller when it contains purchase-cost, margin, profit or valuation fields.
 * This is a schema guard for trusted write paths, not a Firestore security rule.
 */
function validateSellerOperationalProduct(product) {
  if (!isRecord(product)) return { valid: false, reason: 'product_not_object' };
  const forbidden = new Set([
    'purchaseprice', 'purchasecost', 'unitpurchaseprice', 'buyprice', 'buyingprice',
    'unitcost', 'costperunit', 'costprice', 'suppliercost', 'costamount',
    'cost', 'costtotal', 'totalcost', 'costsnapshot', 'averagecost', 'lastpurchaseprice', 'stockcost',
    'margin', 'profitmargin', 'grossmargin', 'netmargin', 'profit', 'profitamount', 'grossprofit', 'netprofit',
    'inventoryvalue', 'stockvalue', 'financials'
  ]);
  const found = [];
  const visited = new Set();
  function inspect(value, path) {
    if (value === null || typeof value !== 'object') return;
    if (visited.has(value)) {
      found.push(path || '<root>');
      return;
    }
    visited.add(value);
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      const childPath = path ? path + '.' + key : key;
      if (forbidden.has(normalized)) found.push(childPath);
      else inspect(child, childPath);
    }
    visited.delete(value);
  }
  inspect(product, '');
  return found.length
    ? { valid: false, reason: 'sensitive_product_fields_present', fields: found }
    : { valid: true, reason: 'seller_product_schema_safe' };
}

/**
 * Return only fields a seller may need for routine product/stock operations.
 * Firestore rules cannot hide selected fields inside a readable document:
 * production must store sensitive cost/profit fields separately or expose a
 * server-maintained safe projection. This helper is not a data-access boundary.
 */
function projectSellerProduct(product) {
  if (!isRecord(product)) return null;
  const allowedFields = ['id', 'name', 'category', 'sku', 'quantity', 'salePrice', 'alertAt'];
  const safe = {};
  for (const field of allowedFields) {
    if (!Object.prototype.hasOwnProperty.call(product, field)) continue;
    const value = product[field];
    // A whitelisted key must not smuggle nested metadata into the seller view.
    // Product view fields are scalar values; nested objects/arrays are omitted.
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      safe[field] = value;
    }
  }
  return safe;
}


/**
 * Validate acceptance using the authenticated identity and a backend-verified
 * one-time token hash. The caller must atomically consume the invitation and
 * create membership; this pure helper cannot prevent replay by itself.
 */
function validateSellerInvitationAcceptance(bundle, invitation, identity, suppliedTokenHash, now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(invitation) || !isRecord(identity)) {
    return { valid: false, reason: 'invalid_acceptance_context' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(invitation.createdAt) ? Date.parse(invitation.createdAt) : NaN;
  const expiresMs = isValidIsoTimestamp(invitation.expiresAt) ? Date.parse(invitation.expiresAt) : NaN;
  const email = typeof identity.email === 'string' ? identity.email.trim().toLowerCase() : '';
  if (invitation.status !== 'pending' || !Number.isFinite(nowMs) ||
      !Number.isFinite(createdMs) || !Number.isFinite(expiresMs) ||
      createdMs > nowMs || expiresMs <= nowMs || expiresMs <= createdMs ||
      expiresMs - createdMs > 7 * 24 * 60 * 60 * 1000) {
    return { valid: false, reason: 'invitation_not_pending_or_expired' };
  }
  if (!nonEmptyString(invitation.id) ||
      invitation.organizationId !== bundle.organization.id ||
      invitation.role !== 'seller' ||
      invitation.createdBy !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'invalid_invitation_identity_or_state' };
  }
  if (typeof invitation.email !== 'string' ||
      invitation.email !== invitation.email.trim().toLowerCase() ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invitation.email) ||
      !Array.isArray(invitation.storeIds) || invitation.storeIds.length === 0 ||
      new Set(invitation.storeIds).size !== invitation.storeIds.length ||
      invitation.storeIds.some(id => !bundle.stores.some(store =>
        store.id === id && store.status === 'active'
      ))) {
    return { valid: false, reason: 'invalid_invitation_email_or_store_assignment' };
  }
  if (invitation.permissions !== undefined &&
      (!Array.isArray(invitation.permissions) ||
       new Set(invitation.permissions).size !== invitation.permissions.length ||
       invitation.permissions.some(permission => !SELLER_DEFAULT_ACTIONS.includes(permission)))) {
    return { valid: false, reason: 'invalid_or_elevated_seller_permissions' };
  }
  if (!nonEmptyString(identity.uid) || identity.uid === bundle.organization.ownerUid ||
      bundle.members.some(member => member.uid === identity.uid)) {
    return { valid: false, reason: 'identity_already_member_or_invalid' };
  }
  if (identity.emailVerified !== true || !email || email !== invitation.email ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, reason: 'authenticated_email_mismatch' };
  }
  if (!nonEmptyString(invitation.tokenHash) ||
      !nonEmptyString(suppliedTokenHash) ||
      invitation.tokenHash !== suppliedTokenHash) {
    return { valid: false, reason: 'invalid_invitation_token' };
  }
  return { valid: true, reason: 'seller_invitation_acceptance_valid' };
}

/** Only the active owner may revoke a still-pending invitation. */
function validateSellerInvitationRevocation(bundle, actorUid, invitation) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  const owner = bundle.members.find(member =>
    member.uid === actorUid && member.role === 'owner' && member.status === 'active'
  );
  if (!owner || actorUid !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'owner_only' };
  }
  if (!isRecord(invitation) || !nonEmptyString(invitation.id) ||
      invitation.organizationId !== bundle.organization.id ||
      invitation.createdBy !== bundle.organization.ownerUid ||
      invitation.role !== 'seller' || invitation.status !== 'pending') {
    return { valid: false, reason: 'invitation_not_revocable' };
  }
  return { valid: true, reason: 'seller_invitation_revocation_valid' };
}


/**
 * Validate owner-initiated suspension of an active seller. The backend must
 * persist status and audit event atomically; all requests must re-read current
 * membership so suspension takes effect immediately on subsequent requests.
 */
function validateSellerSuspension(bundle, actorUid, targetUid, reason, now = new Date().toISOString()) {
  const check = validateOrganizationBundle(bundle);
  if (!check.valid) return { valid: false, reason: 'invalid_organization_model' };
  const owner = bundle.members.find(member =>
    member.uid === actorUid && member.role === 'owner' && member.status === 'active'
  );
  if (!owner || actorUid !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'owner_only' };
  }
  const target = bundle.members.find(member => member.uid === targetUid);
  if (!target || target.organizationId !== bundle.organization.id || target.role !== 'seller') {
    return { valid: false, reason: 'seller_member_not_found' };
  }
  if (target.status !== 'active') {
    return { valid: false, reason: 'seller_not_active' };
  }
  if (!nonEmptyString(reason) || reason.trim().length > 500) {
    return { valid: false, reason: 'suspension_reason_required_or_too_long' };
  }
  if (!isValidIsoTimestamp(now)) return { valid: false, reason: 'invalid_membership_change_timestamp' };
  return {
    valid: true, reason: 'seller_suspension_valid',
    nextStatus: 'suspended', memberUid: target.uid,
    changedBy: actorUid, changedAt: now, changeReason: reason.trim()
  };
}

/** Only the active owner may reactivate a suspended seller. */
function validateSellerReactivation(bundle, actorUid, targetUid, now = new Date().toISOString()) {
  const check = validateOrganizationBundle(bundle);
  if (!check.valid) return { valid: false, reason: 'invalid_organization_model' };
  const owner = bundle.members.find(member =>
    member.uid === actorUid && member.role === 'owner' && member.status === 'active'
  );
  if (!owner || actorUid !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'owner_only' };
  }
  const target = bundle.members.find(member => member.uid === targetUid);
  if (!target || target.organizationId !== bundle.organization.id || target.role !== 'seller') {
    return { valid: false, reason: 'seller_member_not_found' };
  }
  if (target.status !== 'suspended') return { valid: false, reason: 'seller_not_suspended' };
  if (!Array.isArray(target.storeIds) || target.storeIds.length === 0 ||
      target.storeIds.some(id => !bundle.stores.some(store => store.id === id && store.status === 'active'))) {
    return { valid: false, reason: 'seller_store_assignment_invalid' };
  }
  if (!isValidIsoTimestamp(now)) return { valid: false, reason: 'invalid_membership_change_timestamp' };
  return {
    valid: true, reason: 'seller_reactivation_valid',
    nextStatus: 'active', memberUid: target.uid,
    changedBy: actorUid, changedAt: now
  };
}

/**
 * Change the stores assigned to an existing seller. The owner must use a
 * trusted transaction and increment a membership version so cached clients
 * cannot keep using stale assignments.
 */
function validateSellerStoreAssignment(bundle, actorUid, targetUid, nextStoreIds, now = new Date().toISOString()) {
  const check = validateOrganizationBundle(bundle);
  if (!check.valid) return { valid: false, reason: 'invalid_organization_model' };
  const owner = bundle.members.find(member =>
    member.uid === actorUid && member.role === 'owner' && member.status === 'active'
  );
  if (!owner || actorUid !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'owner_only' };
  }
  const target = bundle.members.find(member => member.uid === targetUid);
  if (!target || target.organizationId !== bundle.organization.id || target.role !== 'seller') {
    return { valid: false, reason: 'seller_member_not_found' };
  }
  if (target.status !== 'active') {
    return { valid: false, reason: 'seller_not_active' };
  }
  if (!Array.isArray(nextStoreIds) || nextStoreIds.length === 0 ||
      nextStoreIds.some(id => !nonEmptyString(id)) ||
      new Set(nextStoreIds).size !== nextStoreIds.length ||
      nextStoreIds.some(id => !bundle.stores.some(store => store.id === id && store.status === 'active'))) {
    return { valid: false, reason: 'invalid_seller_store_assignment' };
  }
  if (!isValidIsoTimestamp(now)) return { valid: false, reason: 'invalid_membership_change_timestamp' };
  return {
    valid: true, reason: 'seller_store_assignment_valid',
    memberUid: target.uid, previousStoreIds: [...target.storeIds],
    nextStoreIds: [...nextStoreIds], changedBy: actorUid, changedAt: now
  };
}

/**
 * This decision is only as fresh as the membership bundle supplied to it.
 * Production must fetch the current membership from trusted storage on every
 * protected server operation (or use an equally strong revocation mechanism).
 */
function authorizeWithCurrentMembership(bundle, actorUid, storeId, action, currentMember) {
  if (!isRecord(currentMember) || currentMember.uid !== actorUid) {
    return { allowed: false, reason: 'current_membership_not_verified' };
  }
  const embedded = bundle?.members?.find(member => member.uid === actorUid);
  if (!embedded || embedded.status !== currentMember.status ||
      embedded.role !== currentMember.role ||
      embedded.organizationId !== currentMember.organizationId ||
      JSON.stringify(embedded.storeIds) !== JSON.stringify(currentMember.storeIds) ||
      JSON.stringify(embedded.permissions || []) !== JSON.stringify(currentMember.permissions || [])) {
    return { allowed: false, reason: 'stale_membership_snapshot' };
  }
  return authorizeStoreAction(bundle, actorUid, storeId, action);
}


/**
 * Validate a stock transfer creation. Production must execute the stock
 * decrement and transfer creation in one trusted database transaction.
 */
function validateStockTransferCreation(bundle, actorUid, transfer, now = new Date().toISOString(), existingMovement = null, existingTransfers = []) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(transfer)) return { valid: false, reason: 'transfer_not_object' };
  if (!Array.isArray(existingTransfers)) return { valid: false, reason: 'invalid_transfer_history' };
  const seenTransferIds = new Set(), seenIdempotencyKeys = new Set();
  for (const existing of existingTransfers) {
    if (!isRecord(existing) || !nonEmptyString(existing.id) ||
        !nonEmptyString(existing.idempotencyKey) || !nonEmptyString(existing.organizationId)) {
      return { valid: false, reason: 'invalid_transfer_history' };
    }
    if (existing.organizationId !== bundle.organization.id) continue;
    if (seenTransferIds.has(existing.id) || seenIdempotencyKeys.has(existing.idempotencyKey)) {
      return { valid: false, reason: 'invalid_transfer_history' };
    }
    seenTransferIds.add(existing.id);
    seenIdempotencyKeys.add(existing.idempotencyKey);
    if (existing.id === transfer.id || existing.idempotencyKey === transfer.idempotencyKey) {
      return { valid: false, reason: 'transfer_already_exists' };
    }
  }
  const from = bundle.stores.find(store => store.id === transfer.fromStoreId);
  const to = bundle.stores.find(store => store.id === transfer.toStoreId);
  if (!from || !to || from.id === to.id ||
      from.organizationId !== bundle.organization.id ||
      to.organizationId !== bundle.organization.id) {
    return { valid: false, reason: 'invalid_transfer_stores' };
  }
  if (!nonEmptyString(transfer.id) ||
      !nonEmptyString(transfer.idempotencyKey) ||
      (existingMovement !== null && existingMovement !== undefined) ||
      transfer.organizationId !== bundle.organization.id ||
      !nonEmptyString(transfer.productId) ||
      !isValidQuantity(transfer.quantity, false) ||
      transfer.status !== 'pending_dispatch' || transfer.createdBy !== actorUid) {
    return { valid: false, reason: 'invalid_transfer_fields' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(transfer.createdAt) ? Date.parse(transfer.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(createdMs) ||
      createdMs > nowMs || nowMs - createdMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_transfer_timestamp' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, from.id, 'transfers:create');
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  return { valid: true, reason: 'stock_transfer_creation_valid' };
}

/**
 * Prevalidate the source-stock debit when a transfer is dispatched.
 * The trusted backend must atomically re-read the transfer, current owner
 * membership, source inventory and dispatch movement, then write the debit,
 * immutable movement and transfer state in one Firestore transaction.
 */
function validateStockTransferDispatch(bundle, actorUid, transfer, sourceStock, now = new Date().toISOString(), existingMovement = null) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(transfer) || !isRecord(sourceStock)) {
    return { valid: false, reason: 'invalid_transfer_dispatch_context' };
  }
  if (existingMovement !== null && existingMovement !== undefined) {
    return { valid: false, reason: 'transfer_dispatch_already_applied' };
  }
  const sourceStore = bundle.stores.find(store => store.id === transfer.fromStoreId);
  const destinationStore = bundle.stores.find(store => store.id === transfer.toStoreId);
  if (!nonEmptyString(transfer.id) || !nonEmptyString(transfer.idempotencyKey) ||
      transfer.organizationId !== bundle.organization.id ||
      !sourceStore || !destinationStore || sourceStore.id === destinationStore.id ||
      sourceStore.organizationId !== bundle.organization.id ||
      destinationStore.organizationId !== bundle.organization.id ||
      !nonEmptyString(transfer.productId) ||
      !isValidQuantity(transfer.quantity, false) ||
      transfer.status !== 'pending_dispatch' || transfer.createdBy !== actorUid ||
      sourceStock.organizationId !== transfer.organizationId ||
      sourceStock.storeId !== transfer.fromStoreId ||
      sourceStock.productId !== transfer.productId ||
      !isValidQuantity(sourceStock.quantity)) {
    return { valid: false, reason: 'invalid_transfer_dispatch_fields' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(transfer.createdAt) ? Date.parse(transfer.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(createdMs) || createdMs > nowMs) {
    return { valid: false, reason: 'invalid_transfer_dispatch_timestamp' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, transfer.fromStoreId, 'transfers:create');
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  if (sourceStock.quantity < transfer.quantity) {
    return { valid: false, reason: 'insufficient_source_stock' };
  }
  return {
    valid: true,
    reason: 'stock_transfer_dispatch_prevalidated',
    debitedQuantity: transfer.quantity,
    resultingSourceStockQuantity: subtractQuantities(sourceStock.quantity, transfer.quantity),
    resultingStatus: 'in_transit',
    dispatchedAt: now
  };
}

/**
 * Validate receipt against the persisted in-transit transfer. A trusted
 * transaction must atomically credit destination stock and mark it received.
 */
function validateStockTransferReceipt(bundle, actorUid, previousTransfer, receipt, now = new Date().toISOString(), existingReceipt = null) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(previousTransfer) || !isRecord(receipt)) {
    return { valid: false, reason: 'invalid_transfer_receipt_context' };
  }
  if (existingReceipt !== null && existingReceipt !== undefined) {
    return { valid: false, reason: 'transfer_receipt_already_applied' };
  }
  if (!nonEmptyString(previousTransfer.id) ||
      !nonEmptyString(previousTransfer.idempotencyKey) ||
      !nonEmptyString(receipt.id) || !nonEmptyString(receipt.idempotencyKey) ||
      receipt.fromStoreId !== previousTransfer.fromStoreId ||
      receipt.toStoreId !== previousTransfer.toStoreId ||
      previousTransfer.status !== 'in_transit' ||
      previousTransfer.organizationId !== bundle.organization.id ||
      receipt.transferId !== previousTransfer.id ||
      receipt.organizationId !== previousTransfer.organizationId ||
      receipt.storeId !== previousTransfer.toStoreId ||
      receipt.productId !== previousTransfer.productId ||
      receipt.quantity !== previousTransfer.quantity ||
      receipt.receivedBy !== actorUid) {
    return { valid: false, reason: 'transfer_receipt_mismatch_or_replay' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const transferCreatedMs = isValidIsoTimestamp(previousTransfer.createdAt)
    ? Date.parse(previousTransfer.createdAt) : NaN;
  const dispatchedMs = previousTransfer.dispatchedAt === undefined
    ? NaN
    : (isValidIsoTimestamp(previousTransfer.dispatchedAt)
      ? Date.parse(previousTransfer.dispatchedAt) : NaN);
  if (!Number.isFinite(nowMs) || !Number.isFinite(transferCreatedMs) ||
      transferCreatedMs > nowMs || !Number.isFinite(dispatchedMs) ||
      dispatchedMs < transferCreatedMs || dispatchedMs > nowMs) {
    return { valid: false, reason: 'invalid_receipt_timestamp' };
  }
  const receivedMs = isValidIsoTimestamp(receipt.receivedAt) ? Date.parse(receipt.receivedAt) : NaN;
  if (!Number.isFinite(receivedMs) ||
      receivedMs < dispatchedMs || receivedMs > nowMs ||
      nowMs - receivedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_receipt_timestamp' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, previousTransfer.toStoreId, 'transfers:receive');
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  return { valid: true, reason: 'stock_transfer_receipt_valid' };
}


/**
 * Classify store stock for the UI. The patron can run this for every store;
 * sellers may only see the assigned store projection. Threshold is per
 * product/store and must be maintained by an authorized owner.
 */
function classifyStoreStockAlert(stock) {
  if (!isRecord(stock) || !isValidQuantity(stock.quantity) || !isValidQuantity(stock.alertAt)) {
    return { valid: false, level: 'unknown', label: 'Donnée de stock à vérifier' };
  }
  if (stock.quantity === 0) {
    return { valid: true, level: 'red', code: 'out_of_stock', label: 'Rupture de stock' };
  }
  if (stock.quantity <= stock.alertAt) {
    return { valid: true, level: 'red', code: 'low_stock', label: 'Stock faible' };
  }
  return { valid: true, level: 'green', code: 'sufficient_stock', label: 'Stock suffisant' };
}

/**
 * Owner-facing seller presence summary. A fresh server heartbeat indicates
 * online. Explicit sign-out indicates offline. A stale/missing heartbeat is
 * deliberately "unknown", not offline: network loss must not be misreported
 * as a deliberate logout. Presence must be written by trusted server logic.
 */
function projectOwnerSellerPresence(
  bundle, viewerUid, sellerUid, presence,
  now = new Date().toISOString(), heartbeatFreshSeconds = 120
) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  const viewer = bundle.members.find(member => member.uid === viewerUid);
  const seller = bundle.members.find(member => member.uid === sellerUid);
  if (!viewer || viewer.status !== 'active' || viewer.role !== 'owner' ||
      viewer.uid !== bundle.organization.ownerUid) {
    return { valid: false, reason: 'owner_access_required' };
  }
  if (!seller || seller.role !== 'seller' || seller.organizationId !== bundle.organization.id) {
    return { valid: false, reason: 'seller_not_found' };
  }
  if (seller.status !== 'active') {
    return { valid: false, reason: 'seller_not_active' };
  }
  if (!isRecord(presence) || presence.uid !== sellerUid ||
      presence.organizationId !== bundle.organization.id) {
    return { valid: false, reason: 'invalid_presence_record' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const heartbeatMs = isValidIsoTimestamp(presence.heartbeatAt) ? Date.parse(presence.heartbeatAt) : NaN;
  const lastSeenMs = isValidIsoTimestamp(presence.lastSeenAt) ? Date.parse(presence.lastSeenAt) : NaN;
  const signedOutMs = isValidIsoTimestamp(presence.signedOutAt) ? Date.parse(presence.signedOutAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(heartbeatFreshSeconds) ||
      heartbeatFreshSeconds < 1) {
    return { valid: false, reason: 'invalid_presence_clock' };
  }
  let state = 'unknown';
  if (presence.sessionState === 'signed_out' && Number.isFinite(heartbeatMs) &&
      Number.isFinite(signedOutMs) && heartbeatMs <= nowMs &&
      signedOutMs <= nowMs && signedOutMs >= heartbeatMs) {
    state = 'offline';
  } else if (presence.sessionState === 'signed_out') {
    state = 'connection_unconfirmed';
  } else if (presence.sessionState === 'active' && Number.isFinite(heartbeatMs) &&
      heartbeatMs <= nowMs && nowMs - heartbeatMs <= heartbeatFreshSeconds * 1000) {
    state = 'online';
  } else if (presence.sessionState === 'active') state = 'connection_unconfirmed';
  return {
    valid: true, sellerUid, state,
    label: state === 'online' ? 'Connecté' :
      state === 'offline' ? 'Déconnecté' :
      state === 'connection_unconfirmed' ? 'Connexion non confirmée' : 'Présence inconnue',
    storeIds: [...seller.storeIds],
    lastSeenAt: Number.isFinite(lastSeenMs) && lastSeenMs <= nowMs
      ? presence.lastSeenAt : null,
    heartbeatAt: Number.isFinite(heartbeatMs) && heartbeatMs <= nowMs
      ? presence.heartbeatAt : null
  };
}


/**
 * Validate one delivery-receipt event, including partial, refused and damaged
 * quantities. Sellers may confirm only at a store assigned to them. The owner
 * can confirm at any organization store. A trusted transaction must re-read
 * transfer, receipt history and destination stock, then atomically append
 * event, credit only accepted units, update transfer status and append audit.
 */
function validateStockTransferReceiptEvent(
  bundle, actorUid, previousTransfer, receipt, priorReceipts = [],
  destinationStock = null, now = new Date().toISOString()
) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(previousTransfer) || !isRecord(receipt) || !Array.isArray(priorReceipts)) {
    return { valid: false, reason: 'invalid_transfer_receipt_context' };
  }
  const transfer = previousTransfer;
  const sourceStore = bundle.stores.find(store => store.id === transfer.fromStoreId);
  const destinationStore = bundle.stores.find(store => store.id === transfer.toStoreId);
  if (!nonEmptyString(transfer.id) || !nonEmptyString(transfer.idempotencyKey) ||
      transfer.organizationId !== bundle.organization.id ||
      !sourceStore || !destinationStore || sourceStore.id === destinationStore.id ||
      sourceStore.organizationId !== bundle.organization.id ||
      destinationStore.organizationId !== bundle.organization.id ||
      !nonEmptyString(transfer.productId) ||
      !isValidQuantity(transfer.quantity, false) ||
      !['in_transit', 'partially_received'].includes(transfer.status)) {
    return { valid: false, reason: 'invalid_transfer_state' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, transfer.toStoreId, 'transfers:receive');
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  if (!isRecord(destinationStock) ||
      destinationStock.organizationId !== transfer.organizationId ||
      destinationStock.storeId !== transfer.toStoreId ||
      destinationStock.productId !== transfer.productId ||
      !isValidQuantity(destinationStock.quantity)) {
    return { valid: false, reason: 'invalid_destination_stock_snapshot' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const transferCreatedMs = isValidIsoTimestamp(transfer.createdAt) ? Date.parse(transfer.createdAt) : NaN;
  const dispatchedMs = isValidIsoTimestamp(transfer.dispatchedAt) ? Date.parse(transfer.dispatchedAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(transferCreatedMs) ||
      !Number.isFinite(dispatchedMs) || transferCreatedMs > dispatchedMs ||
      dispatchedMs > nowMs) {
    return { valid: false, reason: 'invalid_receipt_timestamp' };
  }
  const seenIds = new Set();
  const seenKeys = new Set();
  let priorAccounted = 0, priorAccepted = 0, priorRefused = 0, priorDamaged = 0;
  let lastPriorReceivedMs = -Infinity;
  for (const event of priorReceipts) {
    if (!isRecord(event) || event.transferId !== transfer.id ||
        event.organizationId !== transfer.organizationId ||
        event.storeId !== transfer.toStoreId ||
        event.fromStoreId !== transfer.fromStoreId ||
        event.toStoreId !== transfer.toStoreId ||
        event.productId !== transfer.productId ||
        !nonEmptyString(event.id) || !nonEmptyString(event.idempotencyKey) ||
        seenIds.has(event.id) || seenKeys.has(event.idempotencyKey) ||
        !isValidQuantity(event.quantity, false) ||
        !isValidQuantity(event.acceptedQuantity) ||
        !isValidQuantity(event.refusedQuantity) ||
        !isValidQuantity(event.damagedQuantity) ||
        !quantitiesEqual(addQuantities(addQuantities(event.acceptedQuantity, event.refusedQuantity), event.damagedQuantity), event.quantity) ||
        !nonEmptyString(event.receivedBy) || !isValidIsoTimestamp(event.receivedAt) ||
        Date.parse(event.receivedAt) > nowMs ||
        (dispatchedMs !== null && Date.parse(event.receivedAt) < dispatchedMs) ||
        Date.parse(event.receivedAt) < lastPriorReceivedMs) {
      return { valid: false, reason: 'invalid_receipt_history' };
    }
    // Historical receipts remain valid evidence after a seller is suspended
    // or their current permissions change. Verify the recorded identity, role,
    // organization and store assignment without re-authorizing a past action.
    const historicalActor = bundle.members.find(member =>
      member.uid === event.receivedBy &&
      member.organizationId === transfer.organizationId &&
      (member.role === 'owner'
        ? member.uid === bundle.organization.ownerUid
        : member.role === 'seller' &&
          member.storeIds.includes(transfer.toStoreId) &&
          ['active', 'suspended'].includes(member.status))
    );
    if (!historicalActor) return { valid: false, reason: 'invalid_receipt_history_actor' };
    seenIds.add(event.id); seenKeys.add(event.idempotencyKey);
    lastPriorReceivedMs = Date.parse(event.receivedAt);
    priorAccounted = addQuantities(priorAccounted, event.quantity);
    priorAccepted = addQuantities(priorAccepted, event.acceptedQuantity);
    priorRefused = addQuantities(priorRefused, event.refusedQuantity);
    priorDamaged = addQuantities(priorDamaged, event.damagedQuantity);
    if ([priorAccounted, priorAccepted, priorRefused, priorDamaged].some(value => quantityToUnits(value) === null)) {
      return { valid: false, reason: 'receipt_history_overflow' };
    }
  }
  if ((transfer.status === 'in_transit' && priorAccounted !== 0) ||
      (transfer.status === 'partially_received' &&
       (priorAccounted === 0 || quantityToUnits(priorAccounted) >= quantityToUnits(transfer.quantity)))) {
    return { valid: false, reason: 'transfer_status_receipt_history_mismatch' };
  }
  if (!nonEmptyString(receipt.id) || !nonEmptyString(receipt.idempotencyKey) ||
      seenIds.has(receipt.id) || seenKeys.has(receipt.idempotencyKey) ||
      receipt.transferId !== transfer.id || receipt.organizationId !== transfer.organizationId ||
      receipt.storeId !== transfer.toStoreId || receipt.fromStoreId !== transfer.fromStoreId ||
      receipt.toStoreId !== transfer.toStoreId || receipt.productId !== transfer.productId ||
      !isValidQuantity(receipt.quantity, false) ||
      !isValidQuantity(receipt.acceptedQuantity) ||
      !isValidQuantity(receipt.refusedQuantity) ||
      !isValidQuantity(receipt.damagedQuantity) ||
      !quantitiesEqual(addQuantities(addQuantities(receipt.acceptedQuantity, receipt.refusedQuantity), receipt.damagedQuantity), receipt.quantity) ||
      receipt.receivedBy !== actorUid) {
    return { valid: false, reason: 'transfer_receipt_mismatch_or_replay' };
  }
  const receivedMs = Date.parse(receipt.receivedAt);
  if (!isValidIsoTimestamp(receipt.receivedAt) || !Number.isFinite(receivedMs) ||
      receivedMs > nowMs ||
      (dispatchedMs !== null && receivedMs < dispatchedMs) ||
      receivedMs < lastPriorReceivedMs ||
      nowMs - receivedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_receipt_timestamp' };
  }
  const accounted = addQuantities(priorAccounted, receipt.quantity);
  const accepted = addQuantities(priorAccepted, receipt.acceptedQuantity);
  const refused = addQuantities(priorRefused, receipt.refusedQuantity);
  const damaged = addQuantities(priorDamaged, receipt.damagedQuantity);
  if ([accounted, accepted, refused, damaged].some(value => quantityToUnits(value) === null) ||
      quantityToUnits(accounted) > quantityToUnits(transfer.quantity)) {
    return { valid: false, reason: 'receipt_exceeds_transfer_quantity' };
  }
  const resultingStockQuantity = addQuantities(destinationStock.quantity, receipt.acceptedQuantity);
  if (resultingStockQuantity === null) {
    return { valid: false, reason: 'destination_stock_overflow' };
  }
  const remainingToAccountFor = subtractQuantities(transfer.quantity, accounted);
  const resultingStatus = remainingToAccountFor > 0 ? 'partially_received' :
    (accepted === 0 && refused > 0 ? 'refused' :
      (refused > 0 || damaged > 0 ? 'received_with_issues' : 'received'));
  return {
    valid: true, reason: 'stock_transfer_receipt_event_valid',
    acceptedQuantityToAdd: receipt.acceptedQuantity,
    totalAccounted: accounted, totalAccepted: accepted,
    totalRefused: refused, totalDamaged: damaged,
    remainingToAccountFor, resultingStatus, resultingStockQuantity
  };
}


/**
 * Link the source-stock debit to the exact persisted transfer.
 * The backend must atomically write this movement, stock debit and transfer state.
 */
function validateStockTransferDispatchMovementLink(transfer, movement, now = new Date().toISOString()) {
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  if (!isRecord(transfer) || !nonEmptyString(transfer.id) ||
      !nonEmptyString(transfer.organizationId) || !nonEmptyString(transfer.fromStoreId) ||
      !nonEmptyString(transfer.productId) || !nonEmptyString(transfer.createdBy) ||
      !isValidQuantity(transfer.quantity, false) ||
      !isValidIsoTimestamp(transfer.createdAt) ||
      !['in_transit', 'partially_received', 'received'].includes(transfer.status) ||
      !isValidIsoTimestamp(transfer.dispatchedAt) ||
      !Number.isFinite(nowMs) || Date.parse(transfer.createdAt) > nowMs ||
      Date.parse(transfer.dispatchedAt) < Date.parse(transfer.createdAt) ||
      Date.parse(transfer.dispatchedAt) > nowMs) {
    return { valid: false, reason: 'invalid_transfer_dispatch_movement_context' };
  }
  if (!isRecord(movement) || !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'transfer_dispatch' ||
      movement.operationId !== transfer.id ||
      movement.organizationId !== transfer.organizationId ||
      movement.storeId !== transfer.fromStoreId ||
      movement.productId !== transfer.productId ||
      movement.createdBy !== transfer.createdBy ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < Date.parse(transfer.dispatchedAt) ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, -transfer.quantity)) {
    return { valid: false, reason: 'transfer_dispatch_movement_mismatch' };
  }
  return { valid: true, reason: 'transfer_dispatch_movement_linked' };
}

/**
 * Link only accepted receipt units to destination stock. Refused/damaged units
 * must never create a positive stock movement.
 */
function validateStockTransferReceiptMovementLink(receipt, movement, now = new Date().toISOString()) {
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  if (!isRecord(receipt) || !nonEmptyString(receipt.id) ||
      !nonEmptyString(receipt.transferId) || !nonEmptyString(receipt.organizationId) ||
      !nonEmptyString(receipt.fromStoreId) || !nonEmptyString(receipt.toStoreId) ||
      receipt.fromStoreId === receipt.toStoreId ||
      receipt.storeId !== receipt.toStoreId || !nonEmptyString(receipt.storeId) ||
      !nonEmptyString(receipt.productId) || !nonEmptyString(receipt.receivedBy) ||
      !isValidIsoTimestamp(receipt.receivedAt) ||
      !Number.isFinite(nowMs) || Date.parse(receipt.receivedAt) > nowMs ||
      !isValidQuantity(receipt.quantity, false) ||
      !isValidQuantity(receipt.acceptedQuantity) ||
      !isValidQuantity(receipt.refusedQuantity) ||
      !isValidQuantity(receipt.damagedQuantity) ||
      !quantitiesEqual(
        addQuantities(addQuantities(receipt.acceptedQuantity, receipt.refusedQuantity), receipt.damagedQuantity),
        receipt.quantity
      )) {
    return { valid: false, reason: 'invalid_transfer_receipt_movement_context' };
  }
  if (receipt.acceptedQuantity === 0) {
    return movement == null
      ? { valid: true, reason: 'no_stock_movement_required' }
      : { valid: false, reason: 'unexpected_transfer_receipt_stock_movement' };
  }
  if (!isRecord(movement) || !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'transfer_receipt' ||
      movement.operationId !== receipt.id ||
      movement.organizationId !== receipt.organizationId ||
      movement.storeId !== receipt.storeId ||
      movement.productId !== receipt.productId ||
      movement.createdBy !== receipt.receivedBy ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < Date.parse(receipt.receivedAt) ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, receipt.acceptedQuantity)) {
    return { valid: false, reason: 'transfer_receipt_movement_mismatch' };
  }
  return { valid: true, reason: 'transfer_receipt_movement_linked' };
}

/**
 * Prepare (do not send) a reminder suggestion for a destination-store seller.
 * A trusted scheduled backend must re-check current membership and transfer
 * state, deduplicate reminders and deliver it after the due date + grace period.
 */
function buildStockTransferReminderSuggestion(
  bundle, transfer, sellerUid, now = new Date().toISOString(), graceMinutes = 60
) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) {
    return { eligible: false, reason: 'invalid_organization_model' };
  }
  if (!isRecord(transfer) || !nonEmptyString(transfer.id) ||
      transfer.organizationId !== bundle.organization.id ||
      !nonEmptyString(transfer.fromStoreId) ||
      !nonEmptyString(transfer.toStoreId) ||
      transfer.fromStoreId === transfer.toStoreId ||
      !bundle.stores.some(store => store.id === transfer.fromStoreId &&
        store.organizationId === bundle.organization.id) ||
      !bundle.stores.some(store => store.id === transfer.toStoreId &&
        store.organizationId === bundle.organization.id) ||
      !nonEmptyString(transfer.productId) ||
      !Number.isSafeInteger(graceMinutes) || graceMinutes < 0) {
    return { eligible: false, reason: 'invalid_reminder_context' };
  }
  if (!['in_transit', 'partially_received'].includes(transfer.status) ||
      !isValidIsoTimestamp(transfer.expectedAt)) {
    return { eligible: false, reason: 'transfer_not_pending_or_missing_due_date' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const dueMs = Date.parse(transfer.expectedAt) + graceMinutes * 60 * 1000;
  if (!Number.isFinite(nowMs) || nowMs < dueMs) {
    return { eligible: false, reason: 'reminder_not_due' };
  }
  const permission = authorizeStoreAction(bundle, sellerUid, transfer.toStoreId, 'transfers:receive');
  if (!permission.allowed || bundle.members.find(m => m.uid === sellerUid)?.role !== 'seller') {
    return { eligible: false, reason: permission.reason || 'destination_seller_required' };
  }
  return {
    eligible: true, recipientUid: sellerUid, transferId: transfer.id,
    message: 'Bonjour, la commande attend toujours votre confirmation de réception dans COMPTIVA. Merci d’indiquer si elle est bien reçue, partiellement reçue ou non reçue, avec les quantités et un motif si nécessaire.'
  };
}


/**
 * Validate a proposed sale stock decrement against a trusted stock snapshot.
 * This is only pre-validation: production MUST repeat the read, idempotency
 * check, decrement and movement creation atomically in a Firestore transaction.
 */
function validateSaleStockDecrement(bundle, actorUid, sale, stock, existingMovement, now = new Date().toISOString()) {
  if (!isRecord(sale) || !isRecord(stock)) {
    return { valid: false, reason: 'invalid_sale_stock_context' };
  }
  if (!nonEmptyString(sale.id) || !nonEmptyString(sale.productId) ||
      !isValidQuantity(sale.quantity, false) ||
      !isValidQuantity(stock.quantity) ||
      sale.organizationId !== bundle?.organization?.id ||
      stock.organizationId !== sale.organizationId ||
      stock.storeId !== sale.storeId || stock.productId !== sale.productId ||
      !Number.isFinite(stock.quantity) || stock.quantity < 0) {
    return { valid: false, reason: 'invalid_sale_or_stock_fields' };
  }
  if (!nonEmptyString(sale.idempotencyKey)) {
    return { valid: false, reason: 'missing_idempotency_key' };
  }
  if (existingMovement !== null && existingMovement !== undefined) {
    return { valid: false, reason: 'stock_operation_already_applied' };
  }
  if (stock.quantity < sale.quantity) {
    return { valid: false, reason: 'insufficient_stock' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(sale.createdAt) ? Date.parse(sale.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(createdMs) ||
      createdMs > nowMs || nowMs - createdMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_sale_timestamp' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'sales:create', sale);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  return {
    valid: true,
    reason: 'sale_stock_decrement_prevalidated',
    remainingQuantity: subtractQuantities(stock.quantity, sale.quantity)
  };
}


/**
 * Link a persisted sale to exactly one negative stock-ledger movement.
 * This verifies provenance and quantity agreement; atomic persistence remains
 * the responsibility of the trusted Firestore transaction.
 */
function validateSaleStockDecrementMovementLink(sale, movement, now = new Date().toISOString()) {
  if (!isRecord(sale) ||
      !nonEmptyString(sale.id) ||
      !nonEmptyString(sale.idempotencyKey) ||
      !nonEmptyString(sale.organizationId) ||
      !nonEmptyString(sale.storeId) ||
      !nonEmptyString(sale.productId) ||
      !nonEmptyString(sale.createdBy) ||
      !isValidQuantity(sale.quantity, false) ||
      !isValidIsoTimestamp(sale.createdAt) ||
      !isValidIsoTimestamp(now)) {
    return { valid: false, reason: 'invalid_sale_stock_movement_context' };
  }
  const nowMs = Date.parse(now);
  const saleCreatedMs = Date.parse(sale.createdAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(saleCreatedMs) || saleCreatedMs > nowMs) {
    return { valid: false, reason: 'invalid_sale_stock_movement_context' };
  }
  if (!isRecord(movement) ||
      !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'sale_decrement' ||
      movement.operationId !== sale.id ||
      movement.organizationId !== sale.organizationId ||
      movement.storeId !== sale.storeId ||
      movement.productId !== sale.productId ||
      movement.createdBy !== sale.createdBy ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < saleCreatedMs ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, -sale.quantity)) {
    return { valid: false, reason: 'sale_stock_movement_mismatch' };
  }
  return { valid: true, reason: 'sale_stock_movement_linked' };
}


/**
 * Validate the financial split of a sale before persistence.
 * Amounts are GNF integers; this does not replace server-side validation.
 */
function validateSaleSettlement(sale) {
  if (!isRecord(sale)) return { valid: false, reason: 'sale_not_object' };
  const total = sale.total, paid = sale.paidAmount, credit = sale.creditAmount;
  if (![total, paid, credit].every(Number.isSafeInteger) ||
      total <= 0 || paid < 0 || credit < 0 || paid + credit !== total) {
    return { valid: false, reason: 'invalid_sale_settlement_totals' };
  }

  // The trusted multi-store sale function records the debt remainder separately.
  // Derive the effective type for older rows, but reject contradictory explicit types.
  const effectiveType = credit > 0 ? 'credit' : 'paid';
  if (sale.saleType !== undefined && sale.saleType !== effectiveType) {
    return { valid: false, reason: 'invalid_sale_type' };
  }
  if (credit > 0 && !nonEmptyString(sale.clientId)) {
    return { valid: false, reason: 'invalid_credit_sale_settlement' };
  }

  const effectiveMethod = sale.method === undefined
    ? (effectiveType === 'credit' && paid === 0 ? 'Crédit client' : 'Espèces')
    : sale.method;
  const mixedMethods = ['Paiement mixte', 'Mixte'];
  const isMixed = mixedMethods.includes(effectiveMethod);
  const allowedMethods = effectiveType === 'credit'
    ? ['Crédit client', ...mixedMethods]
    : ['Espèces', 'Orange Money', 'Mobile Money', ...mixedMethods];
  if (!allowedMethods.includes(effectiveMethod) ||
      (effectiveMethod === 'Crédit client' && paid !== 0) ||
      (effectiveType === 'credit' && paid > 0 && !isMixed)) {
    return { valid: false, reason: 'invalid_sale_payment_method' };
  }

  // Accept both the older model names (cashPart/mobilePart) and the
  // server's original names (cashAmount/mobileAmount) while keeping values equal.
  const cash = sale.cashPart !== undefined ? sale.cashPart : sale.cashAmount;
  const mobile = sale.mobilePart !== undefined ? sale.mobilePart : sale.mobileAmount;
  if (sale.cashPart !== undefined && sale.cashAmount !== undefined &&
      sale.cashPart !== sale.cashAmount) {
    return { valid: false, reason: 'invalid_payment_components' };
  }
  if (sale.mobilePart !== undefined && sale.mobileAmount !== undefined &&
      sale.mobilePart !== sale.mobileAmount) {
    return { valid: false, reason: 'invalid_payment_components' };
  }
  if (isMixed) {
    if (![cash, mobile].every(Number.isSafeInteger) ||
        cash < 0 || mobile < 0 || cash + mobile !== paid || paid <= 0) {
      return { valid: false, reason: 'invalid_mixed_payment_split' };
    }
  } else if (cash !== undefined || mobile !== undefined) {
    if (![cash, mobile].every(Number.isSafeInteger) || cash < 0 || mobile < 0) {
      return { valid: false, reason: 'invalid_payment_components' };
    }
    const emptyPlaceholders = cash === 0 && mobile === 0;
    const matchesSelectedMethod =
      (effectiveMethod === 'Espèces' && cash === paid && mobile === 0) ||
      ((effectiveMethod === 'Orange Money' || effectiveMethod === 'Mobile Money') &&
        cash === 0 && mobile === paid) ||
      (effectiveMethod === 'Crédit client' && cash === 0 && mobile === 0);
    if (!emptyPlaceholders && !matchesSelectedMethod) {
      return { valid: false, reason: 'invalid_payment_components' };
    }
  }
  return { valid: true, reason: 'sale_settlement_valid' };
}

/**
 * Pre-validate a partial debt repayment against trusted persisted debt and
 * payment history. Production must repeat this inside a transaction, reading
 * the debt and idempotency record before writing payment + updated balance.
 */
function validateDebtPayment(bundle, actorUid, debt, payment, existingPayments, existingIdempotencyRecord, now = new Date().toISOString()) {
  if (!isRecord(bundle) || !isRecord(bundle.organization) || !Array.isArray(bundle.members) ||
      !bundle.members.every(isRecord) || !isRecord(debt) || !isRecord(payment) ||
      !Array.isArray(existingPayments)) {
    return { valid: false, reason: 'invalid_debt_payment_context' };
  }
  if (!nonEmptyString(debt.id) || !nonEmptyString(debt.clientId) ||
      debt.organizationId !== bundle?.organization?.id ||
      !nonEmptyString(debt.storeId) || !Number.isSafeInteger(debt.amount) ||
      debt.amount <= 0) {
    return { valid: false, reason: 'invalid_debt_record' };
  }
  if (payment.debtId !== debt.id || payment.clientId !== debt.clientId ||
      payment.organizationId !== debt.organizationId ||
      (payment.debtStoreId || payment.storeId) !== debt.storeId ||
      !nonEmptyString(payment.storeId) ||
      !Number.isSafeInteger(payment.amount) || payment.amount <= 0 ||
      !nonEmptyString(payment.idempotencyKey)) {
    return { valid: false, reason: 'invalid_payment_fields_or_reference' };
  }
  if (existingIdempotencyRecord !== null && existingIdempotencyRecord !== undefined) {
    return { valid: false, reason: 'payment_already_applied' };
  }
  const nowMs = Date.parse(now), createdMs = Date.parse(payment.createdAt);
  if (!isValidIsoTimestamp(now) || !isValidIsoTimestamp(payment.createdAt) ||
      !Number.isFinite(nowMs) || !Number.isFinite(createdMs) ||
      createdMs > nowMs || nowMs - createdMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_payment_timestamp' };
  }
  const seen = new Set();
  const seenIdempotencyKeys = new Set();
  let paid = 0;
  for (const prior of existingPayments) {
    if (!isRecord(prior) || prior.debtId !== debt.id ||
        prior.clientId !== debt.clientId ||
        prior.organizationId !== debt.organizationId ||
        (prior.debtStoreId || prior.storeId) !== debt.storeId ||
        !nonEmptyString(prior.storeId) ||
        !nonEmptyString(prior.id) || seen.has(prior.id) ||
        !nonEmptyString(prior.idempotencyKey) ||
        seenIdempotencyKeys.has(prior.idempotencyKey) ||
        !Number.isSafeInteger(prior.amount) || prior.amount <= 0 ||
        !nonEmptyString(prior.createdBy) ||
        !isValidIsoTimestamp(prior.createdAt) ||
        prior.reversedAt !== undefined || prior.reversalId !== undefined ||
        prior.status === 'reversed') {
      return { valid: false, reason: 'invalid_existing_payment_history' };
    }
    const priorCreatedMs = Date.parse(prior.createdAt);
    const nowForHistoryMs = Date.parse(now);
    if (!Number.isFinite(nowForHistoryMs) || priorCreatedMs > nowForHistoryMs ||
        priorCreatedMs > createdMs ||
        !(() => {
          const historicalActor = bundle.members.find(member => member.uid === prior.createdBy &&
            member.organizationId === debt.organizationId);
          if (!historicalActor) return false;
          if (historicalActor.role === 'owner') {
            return historicalActor.uid === bundle.organization.ownerUid &&
              historicalActor.status === 'active' && OWNER_ACTIONS.includes('payments:create');
          }
          if (historicalActor.role !== 'seller' ||
              !['active', 'suspended'].includes(historicalActor.status) ||
              !Array.isArray(historicalActor.storeIds) ||
              !historicalActor.storeIds.includes(prior.storeId)) return false;
          const historicalPermissions = Array.isArray(historicalActor.permissions)
            ? historicalActor.permissions : SELLER_DEFAULT_ACTIONS;
          return SELLER_DEFAULT_ACTIONS.includes('payments:create') &&
            historicalPermissions.includes('payments:create');
        })()) {
      return { valid: false, reason: 'invalid_existing_payment_history' };
    }
    seen.add(prior.id);
    seenIdempotencyKeys.add(prior.idempotencyKey);
    paid += prior.amount;
    if (!Number.isSafeInteger(paid) || paid > debt.amount) {
      return { valid: false, reason: 'existing_payments_exceed_debt' };
    }
  }
  if ((debt.paidAmount !== undefined &&
       (!Number.isSafeInteger(debt.paidAmount) || debt.paidAmount !== paid)) ||
      (debt.remaining !== undefined &&
       (!Number.isSafeInteger(debt.remaining) || debt.remaining !== debt.amount - paid))) {
    return { valid: false, reason: 'debt_balance_mismatch' };
  }
  if (seen.has(payment.id) || seenIdempotencyKeys.has(payment.idempotencyKey)) {
    return { valid: false, reason: 'payment_already_applied' };
  }
  if (paid + payment.amount > debt.amount) {
    return { valid: false, reason: 'payment_exceeds_remaining_balance' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'payments:create', payment);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  return {
    valid: true,
    reason: 'debt_payment_prevalidated',
    paidAfter: paid + payment.amount,
    remainingAfter: debt.amount - paid - payment.amount
  };
}


/**
 * Prevalidate an owner-only reversal/refund of one persisted debt payment.
 * The payment itself remains immutable. A trusted backend must atomically
 * append this reversal and the cash-out/audit records; this helper does not
 * update the debt ledger or enable new repayments after a reversal.
 */
function validateDebtPaymentReversal(bundle, actorUid, debt, payment, reversal, priorReversals = [], now = new Date().toISOString()) {
  if (!isRecord(bundle) || !isRecord(bundle.organization) ||
      !Array.isArray(bundle.members) || !bundle.members.every(isRecord) ||
      !isRecord(debt) || !isRecord(payment) || !isRecord(reversal) ||
      !Array.isArray(priorReversals)) {
    return { valid: false, reason: 'invalid_payment_reversal_context' };
  }
  if (!nonEmptyString(debt.id) || !nonEmptyString(debt.clientId) ||
      debt.organizationId !== bundle?.organization?.id ||
      !nonEmptyString(debt.storeId) || !Number.isSafeInteger(debt.amount) || debt.amount <= 0 ||
      payment.debtId !== debt.id || payment.clientId !== debt.clientId ||
      payment.organizationId !== debt.organizationId ||
      (payment.debtStoreId || payment.storeId) !== debt.storeId || !nonEmptyString(payment.storeId) ||
      !nonEmptyString(payment.id) || !nonEmptyString(payment.idempotencyKey) ||
      !Number.isSafeInteger(payment.amount) || payment.amount <= 0 || payment.amount > debt.amount ||
      !nonEmptyString(payment.createdBy) || !isValidIsoTimestamp(payment.createdAt) ||
      payment.reversedAt !== undefined || payment.reversalId !== undefined ||
      payment.status === 'reversed') {
    return { valid: false, reason: 'invalid_original_payment' };
  }
  // When the persisted debt carries materialized balances, they must
  // include this repayment and agree with each other before money is refunded.
  if (debt.paidAmount !== undefined &&
      (!Number.isSafeInteger(debt.paidAmount) || debt.paidAmount < payment.amount ||
       debt.paidAmount > debt.amount)) {
    return { valid: false, reason: 'debt_payment_balance_mismatch' };
  }
  if (debt.remaining !== undefined &&
      (!Number.isSafeInteger(debt.remaining) || debt.remaining < 0 ||
       debt.remaining > debt.amount ||
       debt.amount - debt.remaining < payment.amount ||
       (debt.paidAmount !== undefined &&
        debt.remaining !== debt.amount - debt.paidAmount))) {
    return { valid: false, reason: 'debt_payment_balance_mismatch' };
  }

  const historicalPaymentActor = bundle.members.find(member => {
    if (member.uid !== payment.createdBy || member.organizationId !== debt.organizationId) {
      return false;
    }
    if (member.role === 'owner') {
      return member.uid === bundle.organization.ownerUid;
    }
    if (member.role !== 'seller' ||
        !Array.isArray(member.storeIds) || !member.storeIds.includes(payment.storeId) ||
        !['active', 'suspended'].includes(member.status)) {
      return false;
    }
    const historicalPermissions = Array.isArray(member.permissions)
      ? member.permissions : SELLER_DEFAULT_ACTIONS;
    return SELLER_DEFAULT_ACTIONS.includes('payments:create') &&
      historicalPermissions.includes('payments:create');
  });
  if (!historicalPaymentActor) {
    return { valid: false, reason: 'invalid_original_payment_actor' };
  }
  if (priorReversals.length > 0) {
    return { valid: false, reason: 'payment_already_reversed' };
  }
  const allowedRefundMethods = ['Espèces', 'Orange Money', 'Mobile Money', 'Virement', 'Autre'];
  if (reversal.originalPaymentId !== payment.id || reversal.debtId !== debt.id ||
      reversal.clientId !== debt.clientId || reversal.organizationId !== debt.organizationId ||
      reversal.storeId !== debt.storeId || !nonEmptyString(reversal.id) ||
      !nonEmptyString(reversal.idempotencyKey) || reversal.amount !== payment.amount ||
      !allowedRefundMethods.includes(reversal.refundMethod) ||
      !nonEmptyString(reversal.reason) || reversal.reason.trim().length < 3 ||
      reversal.createdBy !== actorUid) {
    return { valid: false, reason: 'invalid_payment_reversal_fields' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(reversal.createdAt) ? Date.parse(reversal.createdAt) : NaN;
  const paymentCreatedMs = Date.parse(payment.createdAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(createdMs) ||
      !Number.isFinite(paymentCreatedMs) ||
      createdMs < paymentCreatedMs || createdMs > nowMs ||
      nowMs - createdMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_payment_reversal_timestamp' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'payments:reverse', reversal);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  return {
    valid: true,
    reason: 'debt_payment_reversal_prevalidated',
    reversedPaymentId: payment.id,
    refundedAmount: payment.amount,
    refundMethod: reversal.refundMethod
  };
}

/** Validate an owner-only purchase before a trusted write. */
function validatePurchaseRecord(bundle, actorUid, purchase, now = new Date().toISOString()) {
  if (!isRecord(purchase)) return { valid: false, reason: 'purchase_not_object' };
  if (!nonEmptyString(purchase.item) ||
      !Number.isSafeInteger(purchase.amount) || purchase.amount <= 0 ||
      !isValidQuantity(purchase.quantity, false) ||
      !nonEmptyString(purchase.method)) {
    return { valid: false, reason: 'invalid_purchase_fields' };
  }
  if (purchase.productId !== undefined && !nonEmptyString(purchase.productId)) {
    return { valid: false, reason: 'invalid_purchase_product_reference' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'purchases:create', purchase);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  if (!isValidIsoTimestamp(now) || Date.parse(purchase.createdAt) > Date.parse(now)) {
    return { valid: false, reason: 'operation_creation_in_future' };
  }
  return { valid: true, reason: 'purchase_record_valid' };
}

/**
 * Prevalidate a partial or final receipt of a stock-linked purchase.
 * The purchase and receipt history must be loaded from trusted storage.
 * A server transaction must re-read both, append the receipt, increment stock
 * and update received totals atomically; this helper does not write anything.
 */
function validatePurchaseStockReceipt(bundle, actorUid, purchase, receipt, priorReceipts = [], stock, now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(purchase) || !isRecord(receipt) || !Array.isArray(priorReceipts) || !isRecord(stock)) {
    return { valid: false, reason: 'invalid_purchase_receipt_context' };
  }
  if (typeof purchase.createdAt === 'string' &&
      Number.isFinite(Date.parse(purchase.createdAt)) &&
      !isValidIsoTimestamp(purchase.createdAt)) {
    return { valid: false, reason: 'invalid_purchase_receipt_timestamp' };
  }
  const purchaseCheck = validatePurchaseRecord(bundle, actorUid, purchase, now);
  if (!purchaseCheck.valid) return { valid: false, reason: purchaseCheck.reason };
  if (!nonEmptyString(purchase.productId)) {
    return { valid: false, reason: 'stock_linked_purchase_requires_product' };
  }
  if (!nonEmptyString(receipt.id) || !nonEmptyString(receipt.idempotencyKey) ||
      receipt.purchaseId !== purchase.id ||
      receipt.organizationId !== purchase.organizationId ||
      receipt.storeId !== purchase.storeId ||
      receipt.productId !== purchase.productId ||
      receipt.receivedBy !== actorUid ||
      !isValidQuantity(receipt.quantity, false)) {
    return { valid: false, reason: 'invalid_purchase_receipt_fields' };
  }
  if (stock.organizationId !== purchase.organizationId ||
      stock.storeId !== purchase.storeId || stock.productId !== purchase.productId ||
      !isValidQuantity(stock.quantity)) {
    return { valid: false, reason: 'purchase_receipt_stock_mismatch' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const purchaseCreatedMs = isValidIsoTimestamp(purchase.createdAt) ? Date.parse(purchase.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(purchaseCreatedMs) || purchaseCreatedMs > nowMs) {
    return { valid: false, reason: 'invalid_purchase_receipt_timestamp' };
  }
  const seenIds = new Set();
  const seenKeys = new Set();
  let alreadyReceived = 0;
  let lastPriorReceivedMs = -Infinity;
  for (const prior of priorReceipts) {
    if (!isRecord(prior) || prior.purchaseId !== purchase.id ||
        prior.organizationId !== purchase.organizationId ||
        prior.storeId !== purchase.storeId || prior.productId !== purchase.productId ||
        !nonEmptyString(prior.id) || !nonEmptyString(prior.idempotencyKey) ||
        !nonEmptyString(prior.receivedBy) ||
        !isValidIsoTimestamp(prior.receivedAt) ||
        Date.parse(prior.receivedAt) < purchaseCreatedMs ||
        Date.parse(prior.receivedAt) < lastPriorReceivedMs ||
        Date.parse(prior.receivedAt) > nowMs ||
        !isValidQuantity(prior.quantity, false) ||
        seenIds.has(prior.id) || seenKeys.has(prior.idempotencyKey)) {
      return { valid: false, reason: 'invalid_or_duplicate_prior_purchase_receipt' };
    }
    // Historical receipts remain valid evidence after the recorded seller is
    // suspended. Verify the recorded identity and store assignment without
    // re-authorizing a completed action against the member's current status.
    const historicalActor = bundle.members.find(member =>
      member.uid === prior.receivedBy &&
      member.organizationId === purchase.organizationId &&
      (member.role === 'owner'
        ? member.uid === bundle.organization.ownerUid
        : member.role === 'seller' &&
          member.storeIds.includes(purchase.storeId) &&
          ['active', 'suspended'].includes(member.status))
    );
    if (!historicalActor) {
      return { valid: false, reason: 'invalid_prior_purchase_receipt_actor' };
    }
    seenIds.add(prior.id);
    seenKeys.add(prior.idempotencyKey);
    lastPriorReceivedMs = Date.parse(prior.receivedAt);
    alreadyReceived = addQuantities(alreadyReceived, prior.quantity);
    if (quantityToUnits(alreadyReceived) === null || quantityToUnits(alreadyReceived) > quantityToUnits(purchase.quantity)) {
      return { valid: false, reason: 'prior_receipts_exceed_purchase_quantity' };
    }
  }
  if (seenIds.has(receipt.id) || seenKeys.has(receipt.idempotencyKey)) {
    return { valid: false, reason: 'purchase_receipt_already_applied' };
  }
  if (quantityToUnits(addQuantities(alreadyReceived, receipt.quantity)) > quantityToUnits(purchase.quantity)) {
    return { valid: false, reason: 'receipt_exceeds_ordered_quantity' };
  }
  const receivedMs = isValidIsoTimestamp(receipt.receivedAt) ? Date.parse(receipt.receivedAt) : NaN;
  if (!Number.isFinite(receivedMs) || !Number.isFinite(nowMs) ||
      receivedMs < purchaseCreatedMs || receivedMs < lastPriorReceivedMs ||
      receivedMs > nowMs || nowMs - receivedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_purchase_receipt_timestamp' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, purchase.storeId, 'purchases:create');
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  const totalReceived = addQuantities(alreadyReceived, receipt.quantity);
  const resultingStockQuantity = addQuantities(stock.quantity, receipt.quantity);
  if (quantityToUnits(totalReceived) === null || resultingStockQuantity === null) {
    return { valid: false, reason: 'purchase_receipt_quantity_overflow' };
  }
  return {
    valid: true,
    reason: 'purchase_stock_receipt_prevalidated',
    totalReceived,
    remainingToReceive: subtractQuantities(purchase.quantity, totalReceived),
    resultingStockQuantity,
    fullyReceived: quantitiesEqual(totalReceived, purchase.quantity)
  };
}

/** Validate an owner-only expense before a trusted write. */
function validateExpenseRecord(bundle, actorUid, expense, now = new Date().toISOString()) {
  if (!isRecord(expense)) return { valid: false, reason: 'expense_not_object' };
  if (!nonEmptyString(expense.description) ||
      !nonEmptyString(expense.category) ||
      !Number.isSafeInteger(expense.amount) || expense.amount <= 0 ||
      !nonEmptyString(expense.method)) {
    return { valid: false, reason: 'invalid_expense_fields' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'expenses:create', expense);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  if (!isValidIsoTimestamp(now) || Date.parse(expense.createdAt) > Date.parse(now)) {
    return { valid: false, reason: 'operation_creation_in_future' };
  }
  return { valid: true, reason: 'expense_record_valid' };
}

/**
 * Validate a sale cancellation request against a persisted sale. A trusted
 * transaction must atomically mark the sale cancelled and reverse stock,
 * debt and ledger entries. If repayments exist, a separate refund workflow
 * is mandatory; this validator rejects rather than silently erase them.
 */
function validateSaleCancellation(bundle, actorUid, persistedSale, cancellation, existingCancellation, linkedPayments = [], priorReturns = [], now = new Date().toISOString()) {
  if (!isRecord(persistedSale) || !isRecord(cancellation) || !Array.isArray(linkedPayments) || !Array.isArray(priorReturns)) {
    return { valid: false, reason: 'invalid_cancellation_context' };
  }
  if (existingCancellation !== null && existingCancellation !== undefined) {
    return { valid: false, reason: 'sale_already_cancelled' };
  }
  if (persistedSale.cancelledAt || persistedSale.status === 'cancelled') {
    return { valid: false, reason: 'sale_already_cancelled' };
  }
  if (linkedPayments.length > 0) {
    return { valid: false, reason: 'sale_has_repayments_requires_refund_workflow' };
  }
  if (priorReturns.length > 0) {
    return { valid: false, reason: 'sale_has_returns_requires_return_reversal_workflow' };
  }
  const nowMs = timestampMillis(now);
  const saleCreatedMs = timestampMillis(persistedSale.createdAt);
  const cancellationCreatedMs = timestampMillis(cancellation.createdAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(saleCreatedMs) ||
      !Number.isFinite(cancellationCreatedMs) ||
      !Number.isFinite(nowMs) || !Number.isFinite(saleCreatedMs) ||
      !Number.isFinite(cancellationCreatedMs) ||
      saleCreatedMs > nowMs || cancellationCreatedMs < saleCreatedMs ||
      cancellationCreatedMs > nowMs || nowMs - cancellationCreatedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_sale_cancellation_timestamp' };
  }
  if (!nonEmptyString(persistedSale.id) ||
      persistedSale.organizationId !== bundle?.organization?.id ||
      !nonEmptyString(persistedSale.storeId) ||
      !isValidQuantity(persistedSale.quantity, false) ||
      !Number.isSafeInteger(persistedSale.total) || persistedSale.total <= 0) {
    return { valid: false, reason: 'invalid_persisted_sale' };
  }
  const settlement = validateSaleSettlement(persistedSale);
  if (!settlement.valid) return { valid: false, reason: 'invalid_persisted_sale_settlement' };
  if (cancellation.saleId !== persistedSale.id ||
      cancellation.organizationId !== persistedSale.organizationId ||
      cancellation.storeId !== persistedSale.storeId ||
      !nonEmptyString(cancellation.id) ||
      !nonEmptyString(cancellation.idempotencyKey) ||
      !nonEmptyString(cancellation.reason) ||
      cancellation.createdBy !== actorUid) {
    return { valid: false, reason: 'invalid_cancellation_fields' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'sales:cancel', cancellation);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  return {
    valid: true,
    reason: 'sale_cancellation_prevalidated',
    stockToRestore: (persistedSale.productId || persistedSale.stockProductId) ? persistedSale.quantity : 0,
    debtToReverse: persistedSale.saleType === 'credit' ? persistedSale.creditAmount : 0,
    cashToReverse: persistedSale.paidAmount,
    paymentMethodToReverse: persistedSale.method || null,
    cashPartToReverse: persistedSale.method === 'Paiement mixte' ? persistedSale.cashPart : null,
    mobilePartToReverse: persistedSale.method === 'Paiement mixte' ? persistedSale.mobilePart : null
  };
}


/**
 * Prevalidate the stock side of a sale cancellation. Stock is restored to the
 * store where the sale originally consumed it, not to a later transfer target.
 * The caller must load the persisted sale, cancellation and stock movement
 * from trusted storage; the backend must atomically write cancellation,
 * refund/debt reversal, stock increment and audit event.
 */
function validateSaleCancellationStock(bundle, actorUid, persistedSale, cancellation, stock, existingMovement = null, priorReturns = [], now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(persistedSale) || !isRecord(cancellation) || !isRecord(stock)) {
    return { valid: false, reason: 'invalid_sale_cancellation_stock_context' };
  }
  if (!Array.isArray(priorReturns)) {
    return { valid: false, reason: 'invalid_sale_cancellation_stock_context' };
  }
  if (priorReturns.length > 0) {
    return { valid: false, reason: 'sale_has_returns_requires_return_reversal_workflow' };
  }
  if (existingMovement !== null && existingMovement !== undefined) {
    return { valid: false, reason: 'sale_cancellation_stock_already_restored' };
  }
  if (persistedSale.cancelledAt || persistedSale.status === 'cancelled') {
    return { valid: false, reason: 'sale_already_cancelled' };
  }
  const productId = persistedSale.productId || persistedSale.stockProductId;
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const saleCreatedMs = isValidIsoTimestamp(persistedSale.createdAt) ? Date.parse(persistedSale.createdAt) : NaN;
  const cancellationCreatedMs = isValidIsoTimestamp(cancellation.createdAt) ? Date.parse(cancellation.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(saleCreatedMs) ||
      !Number.isFinite(cancellationCreatedMs) || saleCreatedMs > nowMs ||
      cancellationCreatedMs < saleCreatedMs || cancellationCreatedMs > nowMs ||
      nowMs - cancellationCreatedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_sale_cancellation_movement_timestamp' };
  }
  if (!nonEmptyString(persistedSale.id) ||
      persistedSale.organizationId !== bundle.organization.id ||
      !nonEmptyString(persistedSale.storeId) || !nonEmptyString(productId) ||
      cancellation.saleId !== persistedSale.id ||
      cancellation.organizationId !== persistedSale.organizationId ||
      cancellation.storeId !== persistedSale.storeId ||
      !nonEmptyString(cancellation.id) || !nonEmptyString(cancellation.idempotencyKey) ||
      cancellation.createdBy !== actorUid ||
      stock.organizationId !== persistedSale.organizationId ||
      stock.storeId !== persistedSale.storeId || stock.productId !== productId ||
      !isValidQuantity(stock.quantity) ||
      !isValidQuantity(persistedSale.quantity, false)) {
    return { valid: false, reason: 'invalid_sale_cancellation_stock_fields' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'sales:cancel', cancellation);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  const resultingStockQuantity = addQuantities(stock.quantity, persistedSale.quantity);
  if (resultingStockQuantity === null) {
    return { valid: false, reason: 'sale_cancellation_stock_overflow' };
  }
  return {
    valid: true,
    reason: 'sale_cancellation_stock_prevalidated',
    restoredToStoreId: persistedSale.storeId,
    resultingStockQuantity
  };
}

/**
 * Prevalidate a customer return against a persisted sale, prior returns and
 * stock snapshot. Returns linked to prior repayments are deliberately refused
 * until a dedicated debt/refund transaction exists. A server transaction must
 * re-read all inputs and atomically append the return and restore eligible stock.
 */
function validateSaleReturn(bundle, actorUid, persistedSale, returnRecord, priorReturns = [], linkedPayments = [], stock, now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(persistedSale) || !isRecord(returnRecord) ||
      !Array.isArray(priorReturns) || !Array.isArray(linkedPayments) || !isRecord(stock)) {
    return { valid: false, reason: 'invalid_sale_return_context' };
  }
  const nowMs = Date.parse(now);
  const saleCreatedMs = Date.parse(persistedSale.createdAt);
  const returnCreatedMs = Date.parse(returnRecord.createdAt);
  if (!isValidIsoTimestamp(now) || !isValidIsoTimestamp(persistedSale.createdAt) ||
      !isValidIsoTimestamp(returnRecord.createdAt) ||
      !Number.isFinite(nowMs) || !Number.isFinite(saleCreatedMs) ||
      !Number.isFinite(returnCreatedMs) || saleCreatedMs > nowMs ||
      returnCreatedMs < saleCreatedMs || returnCreatedMs > nowMs) {
    return { valid: false, reason: 'invalid_sale_return_timestamp' };
  }
  if (persistedSale.cancelledAt || persistedSale.status === 'cancelled') {
    return { valid: false, reason: 'cancelled_sale_cannot_be_returned' };
  }
  if (linkedPayments.length > 0) {
    return { valid: false, reason: 'sale_has_repayments_requires_debt_refund_workflow' };
  }
  const settlement = validateSaleSettlement(persistedSale);
  const soldUnits = quantityToUnits(persistedSale.quantity);
  const saleValue = soldUnits === null ? null : soldUnits / QUANTITY_SCALE * persistedSale.unitPrice;
  if (!settlement.valid || !nonEmptyString(persistedSale.id) ||
      persistedSale.organizationId !== bundle.organization.id ||
      !nonEmptyString(persistedSale.storeId) || !nonEmptyString(persistedSale.productId) ||
      soldUnits === null || soldUnits <= 0 ||
      !Number.isSafeInteger(persistedSale.unitPrice) || persistedSale.unitPrice <= 0 ||
      !Number.isFinite(saleValue) || saleValue > Number.MAX_SAFE_INTEGER ||
      persistedSale.total > saleValue) {
    return { valid: false, reason: 'invalid_persisted_sale_for_return' };
  }
  const returnUnits = quantityToUnits(returnRecord.quantity);
  const restockUnits = quantityToUnits(returnRecord.restockQuantity);
  const damagedUnits = quantityToUnits(returnRecord.damagedQuantity);
  if (returnRecord.saleId !== persistedSale.id ||
      returnRecord.organizationId !== persistedSale.organizationId ||
      returnRecord.storeId !== persistedSale.storeId ||
      returnRecord.productId !== persistedSale.productId ||
      !nonEmptyString(returnRecord.id) || !nonEmptyString(returnRecord.idempotencyKey) ||
      returnUnits === null || returnUnits <= 0 ||
      !Number.isSafeInteger(returnRecord.amount) || returnRecord.amount <= 0 ||
      !Number.isSafeInteger(returnRecord.cashRefundAmount) || returnRecord.cashRefundAmount < 0 ||
      !Number.isSafeInteger(returnRecord.creditReductionAmount) || returnRecord.creditReductionAmount < 0 ||
      returnRecord.cashRefundAmount + returnRecord.creditReductionAmount !== returnRecord.amount ||
      restockUnits === null || restockUnits < 0 ||
      damagedUnits === null || damagedUnits < 0 ||
      restockUnits + damagedUnits !== returnUnits ||
      !Number.isFinite(returnUnits / QUANTITY_SCALE * persistedSale.unitPrice) ||
      returnUnits / QUANTITY_SCALE * persistedSale.unitPrice > Number.MAX_SAFE_INTEGER ||
      !nonEmptyString(returnRecord.reason) || returnRecord.createdBy !== actorUid) {
    return { valid: false, reason: 'invalid_sale_return_fields' };
  }
  const returnValue = returnUnits / QUANTITY_SCALE * persistedSale.unitPrice;
  if (persistedSale.saleType === 'paid' &&
      (returnRecord.cashRefundAmount !== returnRecord.amount || returnRecord.creditReductionAmount !== 0)) {
    return { valid: false, reason: 'invalid_paid_sale_return_allocation' };
  }
  if (persistedSale.saleType === 'credit' &&
      (returnRecord.cashRefundAmount !== 0 || returnRecord.creditReductionAmount !== returnRecord.amount)) {
    return { valid: false, reason: 'invalid_credit_sale_return_allocation' };
  }
  if (stock.organizationId !== persistedSale.organizationId ||
      stock.storeId !== persistedSale.storeId || stock.productId !== persistedSale.productId ||
      !isValidQuantity(stock.quantity)) {
    return { valid: false, reason: 'sale_return_stock_mismatch' };
  }
  const seenIds = new Set(), seenKeys = new Set();
  let returnedUnits = 0, returnedAmount = 0, cashRefunded = 0, creditReduced = 0;
  for (const prior of priorReturns) {
    const priorUnits = isRecord(prior) ? quantityToUnits(prior.quantity) : null;
    const priorRestockUnits = isRecord(prior) ? quantityToUnits(prior.restockQuantity) : null;
    const priorDamagedUnits = isRecord(prior) ? quantityToUnits(prior.damagedQuantity) : null;
    const priorValue = priorUnits === null ? null : priorUnits / QUANTITY_SCALE * persistedSale.unitPrice;
    if (!isRecord(prior) || prior.saleId !== persistedSale.id ||
        prior.organizationId !== persistedSale.organizationId ||
        prior.storeId !== persistedSale.storeId || prior.productId !== persistedSale.productId ||
        !nonEmptyString(prior.id) || !nonEmptyString(prior.idempotencyKey) ||
        priorUnits === null || priorUnits <= 0 ||
        !Number.isSafeInteger(prior.amount) || prior.amount <= 0 ||
        !Number.isSafeInteger(prior.cashRefundAmount) || prior.cashRefundAmount < 0 ||
        !Number.isSafeInteger(prior.creditReductionAmount) || prior.creditReductionAmount < 0 ||
        prior.cashRefundAmount + prior.creditReductionAmount !== prior.amount ||
        priorRestockUnits === null || priorRestockUnits < 0 ||
        priorDamagedUnits === null || priorDamagedUnits < 0 ||
        priorRestockUnits + priorDamagedUnits !== priorUnits ||
        !nonEmptyString(prior.reason) || !nonEmptyString(prior.createdBy) ||
        !Number.isFinite(priorValue) || priorValue > Number.MAX_SAFE_INTEGER || prior.amount > priorValue ||
        !isValidIsoTimestamp(prior.createdAt) ||
        Date.parse(prior.createdAt) < saleCreatedMs ||
        Date.parse(prior.createdAt) > returnCreatedMs ||
        Date.parse(prior.createdAt) > nowMs ||
        !authorizeStoreAction(bundle, prior.createdBy, persistedSale.storeId, 'sales:return').allowed ||
        (persistedSale.saleType === 'paid' &&
          (prior.cashRefundAmount !== prior.amount || prior.creditReductionAmount !== 0)) ||
        (persistedSale.saleType === 'credit' &&
          (prior.cashRefundAmount !== 0 || prior.creditReductionAmount !== prior.amount)) ||
        seenIds.has(prior.id) || seenKeys.has(prior.idempotencyKey)) {
      return { valid: false, reason: 'invalid_existing_sale_return_history' };
    }
    seenIds.add(prior.id);
    seenKeys.add(prior.idempotencyKey);
    returnedUnits += priorUnits;
    returnedAmount += prior.amount;
    cashRefunded += prior.cashRefundAmount;
    creditReduced += prior.creditReductionAmount;
    if (![returnedUnits, returnedAmount, cashRefunded, creditReduced].every(Number.isSafeInteger)) {
      return { valid: false, reason: 'sale_return_history_overflow' };
    }
  }
  if (seenIds.has(returnRecord.id) || seenKeys.has(returnRecord.idempotencyKey)) {
    return { valid: false, reason: 'sale_return_already_applied' };
  }
  if (returnedUnits > soldUnits || returnedAmount > persistedSale.total ||
      returnedAmount > returnedUnits / QUANTITY_SCALE * persistedSale.unitPrice ||
      cashRefunded > persistedSale.paidAmount || creditReduced > persistedSale.creditAmount) {
    return { valid: false, reason: 'invalid_existing_sale_return_totals' };
  }
  if (returnedUnits + returnUnits > soldUnits) {
    return { valid: false, reason: 'return_exceeds_sold_quantity' };
  }
  if (returnRecord.amount > returnValue ||
      returnedAmount + returnRecord.amount > persistedSale.total ||
      returnedAmount + returnRecord.amount >
        (returnedUnits + returnUnits) / QUANTITY_SCALE * persistedSale.unitPrice ||
      cashRefunded + returnRecord.cashRefundAmount > persistedSale.paidAmount ||
      creditReduced + returnRecord.creditReductionAmount > persistedSale.creditAmount) {
    return { valid: false, reason: 'return_exceeds_unreturned_sale_value' };
  }
  const resultingStockQuantity = addQuantities(stock.quantity, returnRecord.restockQuantity);
  if (resultingStockQuantity === null) {
    return { valid: false, reason: 'sale_return_stock_overflow' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'sales:return', returnRecord);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  if (!Number.isFinite(returnCreatedMs) || returnCreatedMs < saleCreatedMs ||
      returnCreatedMs > nowMs || nowMs - returnCreatedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_sale_return_timestamp' };
  }
  const returnedAfterUnits = returnedUnits + returnUnits;
  return {
    valid: true,
    reason: 'sale_return_prevalidated',
    returnedQuantityAfter: quantityFromUnits(returnedAfterUnits),
    remainingReturnableQuantity: quantityFromUnits(soldUnits - returnedAfterUnits),
    refundedAfter: cashRefunded + returnRecord.cashRefundAmount,
    creditReducedAfter: creditReduced + returnRecord.creditReductionAmount,
    resultingStockQuantity,
    fullyReturned: returnedAfterUnits === soldUnits
  };
}

function validateSaleCancellationMovementLink(bundle, actorUid, persistedSale, cancellation, movement, now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(persistedSale) || !isRecord(cancellation)) {
    return { valid: false, reason: 'invalid_sale_cancellation_movement_context' };
  }
  const productId = persistedSale.productId || persistedSale.stockProductId;
  if (!nonEmptyString(persistedSale.id) ||
      persistedSale.organizationId !== bundle.organization.id ||
      !nonEmptyString(persistedSale.storeId) ||
      !isValidQuantity(persistedSale.quantity, false) ||
      cancellation.saleId !== persistedSale.id ||
      cancellation.organizationId !== persistedSale.organizationId ||
      cancellation.storeId !== persistedSale.storeId ||
      !nonEmptyString(cancellation.id) ||
      !nonEmptyString(cancellation.idempotencyKey)) {
    return { valid: false, reason: 'invalid_sale_cancellation_movement_context' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const saleCreatedMs = isValidIsoTimestamp(persistedSale.createdAt) ? Date.parse(persistedSale.createdAt) : NaN;
  const cancellationCreatedMs = isValidIsoTimestamp(cancellation.createdAt) ? Date.parse(cancellation.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(saleCreatedMs) ||
      !Number.isFinite(cancellationCreatedMs) || saleCreatedMs > cancellationCreatedMs ||
      cancellationCreatedMs > nowMs) {
    return { valid: false, reason: 'invalid_sale_cancellation_movement_timestamp' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'sales:cancel', cancellation);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  if (!nonEmptyString(productId)) {
    return movement == null
      ? { valid: true, reason: 'no_stock_movement_required' }
      : { valid: false, reason: 'unexpected_sale_cancellation_stock_movement' };
  }
  if (!isRecord(movement) ||
      !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'sale_cancellation' ||
      movement.operationId !== cancellation.id ||
      movement.organizationId !== persistedSale.organizationId ||
      movement.storeId !== persistedSale.storeId ||
      movement.productId !== productId ||
      movement.createdBy !== actorUid ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < cancellationCreatedMs ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, persistedSale.quantity)) {
    return { valid: false, reason: 'sale_cancellation_stock_movement_mismatch' };
  }
  return { valid: true, reason: 'sale_cancellation_stock_movement_linked' };
}


/**
 * Link a purchase receipt to exactly one positive stock-ledger movement.
 * The purchase receipt is the source operation; its parent purchase is not
 * used as the movement operationId because one purchase may be received in
 * multiple partial deliveries.
 */
function validatePurchaseReceiptMovementLink(purchase, receipt, movement, now = new Date().toISOString()) {
  if (!isRecord(purchase) || !isRecord(receipt) ||
      !nonEmptyString(purchase.id) || !nonEmptyString(purchase.organizationId) ||
      !nonEmptyString(purchase.storeId) || !nonEmptyString(purchase.productId) ||
      !nonEmptyString(receipt.id) || !nonEmptyString(receipt.purchaseId) ||
      receipt.purchaseId !== purchase.id ||
      receipt.organizationId !== purchase.organizationId ||
      receipt.storeId !== purchase.storeId ||
      receipt.productId !== purchase.productId ||
      !nonEmptyString(receipt.receivedBy) ||
      !nonEmptyString(receipt.idempotencyKey) ||
      !isValidIsoTimestamp(receipt.receivedAt) ||
      !isValidQuantity(receipt.quantity, false)) {
    return { valid: false, reason: 'invalid_purchase_receipt_movement_context' };
  }
  const receiptMs = Date.parse(receipt.receivedAt);
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  if (!Number.isFinite(nowMs)) {
    return { valid: false, reason: 'invalid_purchase_receipt_movement_context' };
  }
  if (!isRecord(movement) || !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'purchase_receipt' ||
      movement.operationId !== receipt.id ||
      movement.organizationId !== receipt.organizationId ||
      movement.storeId !== receipt.storeId ||
      movement.productId !== receipt.productId ||
      movement.createdBy !== receipt.receivedBy ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < receiptMs ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, receipt.quantity)) {
    return { valid: false, reason: 'purchase_receipt_movement_mismatch' };
  }
  return { valid: true, reason: 'purchase_receipt_movement_linked' };
}


function validateSaleReturnMovementLink(returnRecord, movement, now = new Date().toISOString()) {
  if (!isRecord(returnRecord) ||
      !nonEmptyString(returnRecord.id) ||
      !nonEmptyString(returnRecord.organizationId) ||
      !nonEmptyString(returnRecord.storeId) ||
      !nonEmptyString(returnRecord.productId) ||
      !nonEmptyString(returnRecord.createdBy) ||
      !isValidIsoTimestamp(returnRecord.createdAt) ||
      !isValidQuantity(returnRecord.restockQuantity) ||
      returnRecord.restockQuantity < 0) {
    return { valid: false, reason: 'invalid_sale_return_movement_context' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const returnCreatedMs = isValidIsoTimestamp(returnRecord.createdAt) ? Date.parse(returnRecord.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(returnCreatedMs) ||
      returnCreatedMs > nowMs) {
    return { valid: false, reason: 'invalid_sale_return_movement_context' };
  }
  if (returnRecord.restockQuantity === 0) {
    return movement == null
      ? { valid: true, reason: 'no_stock_movement_required' }
      : { valid: false, reason: 'unexpected_sale_return_stock_movement' };
  }
  if (!isRecord(movement) ||
      !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'sale_return' ||
      movement.operationId !== returnRecord.id ||
      movement.organizationId !== returnRecord.organizationId ||
      movement.storeId !== returnRecord.storeId ||
      movement.productId !== returnRecord.productId ||
      movement.createdBy !== returnRecord.createdBy ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < returnCreatedMs ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, returnRecord.restockQuantity)) {
    return { valid: false, reason: 'sale_return_stock_movement_mismatch' };
  }
  return { valid: true, reason: 'sale_return_stock_movement_linked' };
}


/**
 * Audit events are append-only evidence. The trusted backend must stamp
 * actorUid/server timestamp, derive action from the authorized operation,
 * and deny client update/delete. This helper validates the event envelope.
 */
function validateAuditEvent(bundle, actorUid, event, now = new Date().toISOString()) {
  if (!isRecord(event)) return { valid: false, reason: 'audit_event_not_object' };
  const allowedActions = new Set([
    'sale.created', 'sale.updated', 'sale.cancelled', 'sale.returned',
    'purchase.created', 'expense.created',
    'stock.adjusted', 'stock.transfer.created', 'stock.transfer.received',
    'debt.created', 'payment.created', 'payment.reversed',
    'product.created', 'product.updated',
    'member.invited', 'member.suspended', 'member.reactivated'
  ]);
  const requiredTargetType = {
    'sale.created': 'sale',
    'sale.updated': 'sale',
    'sale.cancelled': 'sale',
    'sale.returned': 'sale',
    'purchase.created': 'purchase',
    'expense.created': 'expense',
    'stock.adjusted': 'stock_adjustment',
    'stock.transfer.created': 'stock_transfer',
    'stock.transfer.received': 'stock_transfer',
    'debt.created': 'debt',
    'payment.created': 'payment',
    'payment.reversed': 'payment',
    'product.created': 'product',
    'product.updated': 'product',
    'member.invited': 'member',
    'member.suspended': 'member',
    'member.reactivated': 'member'
  }[event.action];
  if (!allowedActions.has(event.action) ||
      (requiredTargetType && event.targetType !== requiredTargetType) ||
      !nonEmptyString(event.id) ||
      event.organizationId !== bundle?.organization?.id ||
      !nonEmptyString(event.storeId) ||
      !nonEmptyString(event.targetId) ||
      !nonEmptyString(event.targetType) ||
      event.actorUid !== actorUid ||
      !nonEmptyString(event.operationId)) {
    return { valid: false, reason: 'invalid_audit_event_fields' };
  }
  const createdMs = isValidIsoTimestamp(event.createdAt) ? Date.parse(event.createdAt) : NaN;
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs) ||
      createdMs > nowMs || nowMs - createdMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_audit_event_timestamp' };
  }
  const permissionAction = event.action.startsWith('purchase.')
    ? (event.action === 'purchase.created' ? 'purchases:create' : 'purchases:read')
    : event.action.startsWith('expense.')
      ? (event.action === 'expense.created' ? 'expenses:create' : 'expenses:read')
      : event.action.startsWith('stock.adjusted')
        ? 'stock:adjust'
        : event.action === 'sale.returned'
          ? 'sales:return'
          : event.action.startsWith('sale.cancelled')
            ? 'sales:cancel'
          : event.action.startsWith('sale.updated')
            ? 'sales:update'
            : event.action.startsWith('product.')
              ? 'products:manage'
              : event.action.startsWith('member.')
                ? 'members:manage'
                : event.action.startsWith('stock.transfer')
                  ? (event.action.endsWith('received') ? 'transfers:receive' : 'transfers:create')
                  : event.action.startsWith('payment.reversed')
                    ? 'payments:reverse'
                    : event.action.startsWith('payment.')
                      ? 'payments:create'
                      : event.action.startsWith('debt.')
                        ? 'debts:create'
                        : 'sales:create';
  const permission = authorizeStoreAction(bundle, actorUid, event.storeId, permissionAction);
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  return { valid: true, reason: 'audit_event_valid' };
}

/**
 * Validate one immutable stock-ledger movement and its organization-wide
 * idempotency uniqueness against the trusted movement history supplied by the
 * caller. The backend must query that history and atomically append this event
 * with the corresponding inventory mutation.
 */
function validateStockMovementRecord(bundle, actorUid, movement, priorMovements = [], now = new Date().toISOString()) {
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  if (!isRecord(movement) || !Array.isArray(priorMovements)) {
    return { valid: false, reason: 'invalid_stock_movement_context' };
  }
  const actionByType = {
    sale_decrement: { action: 'sales:create', sign: -1 },
    sale_return: { action: 'sales:return', sign: 1 },
    sale_cancellation: { action: 'sales:cancel', sign: 1 },
    stock_adjustment: { action: 'stock:adjust', sign: 0 },
    transfer_dispatch: { action: 'transfers:create', sign: -1 },
    transfer_receipt: { action: 'transfers:receive', sign: 1 },
    purchase_receipt: { action: 'purchases:create', sign: 1 }
  };
  const definition = actionByType[movement.movementType];
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  if (!Number.isFinite(nowMs) || !definition || !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      !nonEmptyString(movement.operationId) ||
      movement.organizationId !== bundle.organization.id ||
      !bundle.stores.some(store => store.id === movement.storeId &&
        store.organizationId === movement.organizationId) ||
      !nonEmptyString(movement.productId) ||
      typeof movement.quantityDelta !== 'number' ||
      !Number.isFinite(movement.quantityDelta) ||
      !isValidQuantity(Math.abs(movement.quantityDelta), false) ||
      (definition.sign !== 0 && Math.sign(movement.quantityDelta) !== definition.sign) ||
      !nonEmptyString(movement.createdBy) || movement.createdBy !== actorUid ||
      !isValidIsoTimestamp(movement.createdAt)) {
    return { valid: false, reason: 'invalid_stock_movement_fields' };
  }
  const seenIds = new Set(), seenKeys = new Set(), seenOperations = new Set();
  let latestSameStockMovementMs = -Infinity;
  for (const prior of priorMovements) {
    const priorDefinition = isRecord(prior) ? actionByType[prior.movementType] : null;
    const priorCreatedMs = isRecord(prior) && isValidIsoTimestamp(prior.createdAt)
      ? Date.parse(prior.createdAt) : NaN;
    if (!isRecord(prior) || !priorDefinition || !nonEmptyString(prior.id) ||
        !nonEmptyString(prior.idempotencyKey) ||
        !nonEmptyString(prior.operationId) ||
        !bundle.stores.some(store => store.id === prior.storeId &&
          store.organizationId === prior.organizationId) ||
        !nonEmptyString(prior.productId) ||
        prior.organizationId !== movement.organizationId ||
        typeof prior.quantityDelta !== 'number' ||
        !Number.isFinite(prior.quantityDelta) ||
        !isValidQuantity(Math.abs(prior.quantityDelta), false) ||
        (priorDefinition.sign !== 0 && Math.sign(prior.quantityDelta) !== priorDefinition.sign) ||
        !nonEmptyString(prior.createdBy) ||
        !Number.isFinite(priorCreatedMs) || priorCreatedMs > nowMs ||
        seenIds.has(prior.id) || seenKeys.has(prior.idempotencyKey)) {
      return { valid: false, reason: 'invalid_stock_movement_history' };
    }
    const historicalActor = bundle.members.find(member => member.uid === prior.createdBy &&
      member.organizationId === prior.organizationId);
    const historicalActorAuthorized = historicalActor && (
      (historicalActor.role === 'owner' &&
        historicalActor.uid === bundle.organization.ownerUid &&
        historicalActor.status === 'active' &&
        OWNER_ACTIONS.includes(priorDefinition.action)) ||
      (historicalActor.role === 'seller' &&
        ['active', 'suspended'].includes(historicalActor.status) &&
        Array.isArray(historicalActor.storeIds) &&
        historicalActor.storeIds.includes(prior.storeId) &&
        SELLER_DEFAULT_ACTIONS.includes(priorDefinition.action))
    );
    if (!historicalActorAuthorized) {
      return { valid: false, reason: 'invalid_stock_movement_history' };
    }
    const priorOperationKey = prior.movementType + ':' + prior.operationId;
    if (seenOperations.has(priorOperationKey)) {
      return { valid: false, reason: 'invalid_stock_movement_history' };
    }
    seenIds.add(prior.id);
    seenKeys.add(prior.idempotencyKey);
    seenOperations.add(priorOperationKey);
    if (prior.storeId === movement.storeId && prior.productId === movement.productId) {
      latestSameStockMovementMs = Math.max(latestSameStockMovementMs, priorCreatedMs);
    }
  }
  const operationKey = movement.movementType + ':' + movement.operationId;
  if (seenIds.has(movement.id) || seenKeys.has(movement.idempotencyKey) ||
      seenOperations.has(operationKey)) {
    return { valid: false, reason: 'stock_movement_replay' };
  }
  const permission = authorizeStoreAction(bundle, actorUid, movement.storeId, definition.action);
  if (!permission.allowed) return { valid: false, reason: permission.reason };
  const createdMs = Date.parse(movement.createdAt);
  if (createdMs > nowMs || nowMs - createdMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_stock_movement_timestamp' };
  }
  if (createdMs < latestSameStockMovementMs) {
    return { valid: false, reason: 'stock_movement_timestamp_regression' };
  }
  return { valid: true, reason: 'stock_movement_valid' };
}

/** Stock corrections require an owner, a reason and a replay-safe movement ID. */
function validateStockAdjustment(bundle, actorUid, adjustment, stock, existingMovement = null, now = new Date().toISOString()) {
  if (!isRecord(adjustment) || !isRecord(stock)) {
    return { valid: false, reason: 'invalid_stock_adjustment_context' };
  }
  if (existingMovement !== null && existingMovement !== undefined) {
    return { valid: false, reason: 'stock_adjustment_already_applied' };
  }
  if (!nonEmptyString(adjustment.id) ||
      !nonEmptyString(adjustment.idempotencyKey) ||
      adjustment.organizationId !== bundle?.organization?.id ||
      adjustment.storeId !== stock.storeId ||
      adjustment.productId !== stock.productId ||
      stock.organizationId !== adjustment.organizationId ||
      !isValidQuantity(Math.abs(adjustment.delta), false) ||
      !isValidQuantity(stock.quantity) ||
      addQuantities(stock.quantity, adjustment.delta) === null ||
      addQuantities(stock.quantity, adjustment.delta) < 0 ||
      !nonEmptyString(adjustment.reason) ||
      adjustment.createdBy !== actorUid) {
    return { valid: false, reason: 'invalid_stock_adjustment_fields' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const createdMs = isValidIsoTimestamp(adjustment.createdAt) ? Date.parse(adjustment.createdAt) : NaN;
  if (!Number.isFinite(nowMs) ||
      (Number.isFinite(Date.parse(adjustment.createdAt)) && !Number.isFinite(createdMs)) ||
      (Number.isFinite(createdMs) &&
       (createdMs > nowMs || nowMs - createdMs > 5 * 60 * 1000))) {
    return { valid: false, reason: 'invalid_stock_adjustment_timestamp' };
  }
  const provenance = validateOperationRecord(bundle, actorUid, 'stock:adjust', adjustment);
  if (!provenance.valid) return { valid: false, reason: provenance.reason };
  return {
    valid: true,
    reason: 'stock_adjustment_valid',
    resultingQuantity: addQuantities(stock.quantity, adjustment.delta)
  };
}


/**
 * Bind an inventory adjustment to its one immutable ledger movement.
 * Both validators must pass; this link prevents a valid adjustment record
 * from being paired with a different quantity or direction in the stock ledger.
 */
function validateStockAdjustmentMovementLink(adjustment, movement, now = new Date().toISOString()) {
  if (!isRecord(adjustment) ||
      !nonEmptyString(adjustment.id) ||
      !nonEmptyString(adjustment.idempotencyKey) ||
      !nonEmptyString(adjustment.organizationId) ||
      !nonEmptyString(adjustment.storeId) ||
      !nonEmptyString(adjustment.productId) ||
      !nonEmptyString(adjustment.createdBy) ||
      !isValidIsoTimestamp(adjustment.createdAt) ||
      typeof adjustment.delta !== 'number' ||
      !isValidQuantity(Math.abs(adjustment.delta), false)) {
    return { valid: false, reason: 'invalid_stock_adjustment_movement_context' };
  }
  const nowMs = isValidIsoTimestamp(now) ? Date.parse(now) : NaN;
  const adjustmentMs = isValidIsoTimestamp(adjustment.createdAt) ? Date.parse(adjustment.createdAt) : NaN;
  if (!Number.isFinite(nowMs) || !Number.isFinite(adjustmentMs) || adjustmentMs > nowMs) {
    return { valid: false, reason: 'invalid_stock_adjustment_movement_context' };
  }
  if (!isRecord(movement) ||
      !nonEmptyString(movement.id) ||
      !nonEmptyString(movement.idempotencyKey) ||
      movement.movementType !== 'stock_adjustment' ||
      movement.operationId !== adjustment.id ||
      movement.organizationId !== adjustment.organizationId ||
      movement.storeId !== adjustment.storeId ||
      movement.productId !== adjustment.productId ||
      movement.createdBy !== adjustment.createdBy ||
      !isValidIsoTimestamp(movement.createdAt) ||
      Date.parse(movement.createdAt) < adjustmentMs ||
      Date.parse(movement.createdAt) > nowMs ||
      !quantitiesEqual(movement.quantityDelta, adjustment.delta)) {
    return { valid: false, reason: 'stock_adjustment_movement_mismatch' };
  }
  return { valid: true, reason: 'stock_adjustment_movement_linked' };
}


/**
 * Validate a seller-readable operational record. Financial cost/profit fields
 * are forbidden at every nesting level; this is a schema guard, not access control.
 */
function validateSellerOperationalRecord(record) {
  if (!isRecord(record)) return { valid: false, reason: 'record_not_object' };
  const forbidden = new Set([
    'purchaseprice', 'purchasecost', 'unitpurchaseprice', 'buyprice', 'buyingprice',
    'unitcost', 'costperunit', 'costprice', 'suppliercost', 'costamount',
    'cost', 'costtotal', 'totalcost', 'costsnapshot', 'averagecost', 'lastpurchaseprice', 'stockcost',
    'margin', 'profitmargin', 'grossmargin', 'netmargin', 'profit', 'profitamount',
    'grossprofit', 'netprofit', 'inventoryvalue', 'stockvalue', 'financials'
  ]);
  const found = [];
  const visited = new Set();
  function inspect(value, path) {
    if (value === null || typeof value !== 'object') return;
    if (visited.has(value)) { found.push(path || '<root>'); return; }
    visited.add(value);
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      const childPath = path ? path + '.' + key : key;
      if (forbidden.has(normalized)) found.push(childPath);
      else inspect(child, childPath);
    }
    visited.delete(value);
  }
  inspect(record, '');
  return found.length
    ? { valid: false, reason: 'sensitive_financial_fields_present', fields: found }
    : { valid: true, reason: 'seller_record_schema_safe' };
}

function projectSellerRecord(record, allowedFields) {
  if (!isRecord(record)) return null;
  const safe = {};
  for (const field of allowedFields) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
    const value = record[field];
    // These projections are flat operational records, not arbitrary metadata
    // containers. Do not pass nested objects/arrays through an allowed key.
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      safe[field] = value;
    }
  }
  return safe;
}

// Sales, debts and repayments expose only fields required for store operations.
// Profit, cost, supplier and internal financial-analysis fields are never projected.
function projectSellerSale(sale) {
  return projectSellerRecord(sale, [
    'id', 'organizationId', 'storeId', 'product', 'productId', 'quantity',
    'unitPrice', 'total', 'date', 'saleType', 'clientId', 'method',
    'paidAmount', 'creditAmount', 'cashPart', 'mobilePart', 'createdBy', 'createdAt'
  ]);
}

function projectSellerDebt(debt) {
  return projectSellerRecord(debt, [
    'id', 'organizationId', 'storeId', 'clientId', 'saleId', 'amount',
    'total', 'paidAmount', 'remaining', 'status', 'date', 'createdBy', 'createdAt'
  ]);
}

function projectSellerPayment(payment) {
  return projectSellerRecord(payment, [
    'id', 'organizationId', 'storeId', 'debtId', 'clientId', 'amount',
    'method', 'date', 'createdBy', 'createdAt', 'idempotencyKey'
  ]);
}

/**
 * Validate a single transition for patron-to-seller work orders or supplier orders.
 * This deliberately does not handle inter-store transfers, which have their own
 * stock-aware lifecycle. The trusted backend must load the persisted previous
 * state, re-check current membership, and commit transition + audit event atomically.
 */
function validateBusinessOrderTransition(bundle, actorUid, previous, next,
  existingTransitionIds = [], now = new Date().toISOString()) {
  if (!isRecord(previous) || !isRecord(next) || !Array.isArray(existingTransitionIds)) {
    return { valid: false, reason: 'invalid_order_transition_context' };
  }
  const modelCheck = validateOrganizationBundle(bundle);
  if (!modelCheck.valid) return { valid: false, reason: 'invalid_organization_model' };
  const type = previous.workflowType;
  const validStatuses = type === 'patron_task'
    ? ['draft', 'assigned', 'accepted', 'refused', 'in_progress', 'completed', 'cancelled']
    : type === 'supplier_order'
      ? ['draft', 'submitted', 'supplier_accepted', 'supplier_refused', 'partially_received', 'received']
      : [];
  if (!['patron_task', 'supplier_order'].includes(type) ||
      !validStatuses.includes(previous.status) || !validStatuses.includes(next.status) ||
      next.workflowType !== type ||
      !nonEmptyString(previous.id) || next.orderId !== previous.id ||
      previous.organizationId !== bundle.organization.id ||
      next.organizationId !== previous.organizationId ||
      !nonEmptyString(previous.storeId) || next.storeId !== previous.storeId ||
      !bundle.stores.some(s => s.id === previous.storeId) ||
      !nonEmptyString(previous.createdBy) || next.createdBy !== previous.createdBy ||
      !nonEmptyString(next.transitionId) || !nonEmptyString(next.idempotencyKey) ||
      existingTransitionIds.includes(next.transitionId) ||
      existingTransitionIds.includes(next.idempotencyKey) ||
      !nonEmptyString(next.updatedBy) || next.updatedBy !== actorUid ||
      !isValidIsoTimestamp(next.updatedAt)) {
    return { valid: false, reason: 'invalid_order_transition_fields' };
  }
  const nowMs = Date.parse(now), updatedMs = Date.parse(next.updatedAt);
  const previousCreatedMs = isValidIsoTimestamp(previous.createdAt)
    ? Date.parse(previous.createdAt) : NaN;
  const previousUpdatedMs = previous.updatedAt === undefined
    ? previousCreatedMs
    : (isValidIsoTimestamp(previous.updatedAt) ? Date.parse(previous.updatedAt) : NaN);
  if (!isValidIsoTimestamp(now) || !isValidIsoTimestamp(next.updatedAt) ||
      !Number.isFinite(previousCreatedMs) || !Number.isFinite(previousUpdatedMs) ||
      previousUpdatedMs < previousCreatedMs ||
      updatedMs < previousCreatedMs ||
      updatedMs > nowMs || nowMs - updatedMs > 5 * 60 * 1000) {
    return { valid: false, reason: 'invalid_order_transition_timestamp' };
  }
  const previousMs = previousUpdatedMs;
  if (previousMs !== null && updatedMs < previousMs) {
    return { valid: false, reason: 'order_transition_timestamp_regression' };
  }
  const actor = bundle.members.find(m => m.uid === actorUid && m.status === 'active');
  if (!actor) return { valid: false, reason: 'not_an_active_member' };
  const owner = actor.role === 'owner' && actorUid === bundle.organization.ownerUid;
  const assignedSeller = actor.role === 'seller' &&
    actor.storeIds.includes(previous.storeId) &&
    previous.assignedSellerUid === actorUid;
  const from = previous.status, to = next.status;
  const mayReassign = type === 'patron_task' && owner && to === 'assigned' &&
    ['draft', 'refused'].includes(from);
  if (!mayReassign && next.assignedSellerUid !== previous.assignedSellerUid) {
    return { valid: false, reason: 'assigned_seller_is_immutable_for_transition' };
  }
  let allowed = false;
  if (type === 'patron_task') {
    allowed = (owner && from === 'draft' && to === 'assigned') ||
      (assignedSeller && from === 'assigned' && ['accepted', 'refused'].includes(to)) ||
      (assignedSeller && from === 'accepted' && to === 'in_progress') ||
      (assignedSeller && from === 'in_progress' && to === 'completed') ||
      (owner && from === 'refused' && to === 'assigned') ||
      (owner && !['completed', 'cancelled'].includes(from) && to === 'cancelled');
    if (owner && to === 'assigned') {
      const target = bundle.members.find(m => m.uid === next.assignedSellerUid &&
        m.role === 'seller' && m.status === 'active' && m.storeIds.includes(previous.storeId));
      if (!target) allowed = false;
    }
  } else {
    allowed = owner &&
      ((from === 'draft' && to === 'submitted') ||
       (from === 'submitted' && ['supplier_accepted', 'supplier_refused'].includes(to)) ||
       (from === 'supplier_refused' && to === 'submitted') ||
       (from === 'supplier_accepted' && ['partially_received', 'received'].includes(to)) ||
       (from === 'partially_received' && ['partially_received', 'received'].includes(to)));
  }
  if (!allowed) return { valid: false, reason: 'order_transition_not_allowed' };
  if ((to === 'refused' || to === 'supplier_refused') &&
      (!nonEmptyString(next.reason) || next.reason.trim().length < 3)) {
    return { valid: false, reason: 'refusal_reason_required' };
  }
  if (type === 'patron_task' && to === 'accepted' &&
      (!nonEmptyString(previous.assignedSellerUid) || previous.assignedSellerUid !== actorUid)) {
    return { valid: false, reason: 'only_assigned_seller_can_accept' };
  }
  return { valid: true, reason: 'order_transition_valid', workflowType: type,
    fromStatus: from, toStatus: to };
}

const api = {
  QUANTITY_SCALE,
  quantityToUnits,
  quantityFromUnits,
  isValidQuantity,
  addQuantities,
  subtractQuantities,
  quantitiesEqual,
  SELLER_DEFAULT_ACTIONS,
  OWNER_ACTIONS,
  validateOrganizationBundle,
  validatePatronStoreCount,
  authorizeStoreAction,
  validateOperationRecord,
  validateOperationUpdate,
  validateSellerInvitation,
  validateSellerInvitationAcceptance,
  validateSellerInvitationRevocation,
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
  validateStockMovementRecord,
  validateStockAdjustment,
  validateStockAdjustmentMovementLink,
  validateBusinessOrderTransition,
  classifyStoreStockAlert,
  projectOwnerSellerPresence,
  projectSellerProduct,
  validateSellerOperationalProduct,
  validateSellerOperationalRecord,
  projectSellerSale,
  projectSellerDebt,
  projectSellerPayment
};

// Export Node pour les tests et API navigateur pour l'intégration progressive.
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'ComptivaMultiStoreModel', {
    value: Object.freeze(api),
    configurable: false,
    enumerable: false,
    writable: false
  });
}
