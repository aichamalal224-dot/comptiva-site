'use strict';

const TRIAL_MS = 14 * 24 * 60 * 60 * 1000;

function trialWindowFromAuthCreation(user) {
  if (!user || typeof user.uid !== 'string' || !user.uid) {
    throw new Error('Firebase Auth user is required.');
  }
  const createdAt = Date.parse(user.metadata && user.metadata.creationTime || '');
  if (!Number.isFinite(createdAt)) {
    throw new Error('Firebase Auth creationTime is missing or invalid.');
  }
  return {
    uid: user.uid,
    startMs: createdAt,
    endMs: createdAt + TRIAL_MS
  };
}

function createMerchantTrialProvisioner({ db, Timestamp, FieldValue, isCreator }) {
  if (!db || !Timestamp || !FieldValue || typeof isCreator !== 'function') {
    throw new TypeError('Merchant trial provisioner dependencies are required.');
  }
  return async function provisionMerchantTrial(user) {
    if (isCreator(user)) return { created: false, skipped: 'creator' };
    const trial = trialWindowFromAuthCreation(user);
    const directoryRef = db.collection('merchantDirectory').doc(trial.uid);
    const subscriptionRef = db.collection('merchantSubscriptions').doc(trial.uid);
    return db.runTransaction(async transaction => {
      const [directorySnap, subscriptionSnap] = await Promise.all([
        transaction.get(directoryRef),
        transaction.get(subscriptionRef)
      ]);
      if (subscriptionSnap.exists) return { created: false, skipped: 'subscription-exists' };
      if (directorySnap.exists && (directorySnap.data() || {}).uid !== trial.uid) {
        throw new Error('Merchant directory identity mismatch.');
      }
      if (!directorySnap.exists) {
        const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
        const displayName = typeof user.displayName === 'string' && user.displayName.trim()
          ? user.displayName.trim().slice(0, 120)
          : (email ? email.split('@')[0] : 'Commerçant');
        transaction.create(directoryRef, {
          uid: trial.uid,
          email,
          displayName,
          createdAt: Timestamp.fromMillis(trial.startMs),
          updatedAt: FieldValue.serverTimestamp()
        });
      }
      transaction.create(subscriptionRef, {
        uid: trial.uid,
        status: 'trial',
        trialStart: Timestamp.fromMillis(trial.startMs),
        trialEnd: Timestamp.fromMillis(trial.endMs),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
      return {
        created: true,
        uid: trial.uid,
        trialStart: new Date(trial.startMs).toISOString(),
        trialEnd: new Date(trial.endMs).toISOString()
      };
    });
  };
}

module.exports = { TRIAL_MS, trialWindowFromAuthCreation, createMerchantTrialProvisioner };
