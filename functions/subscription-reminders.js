'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

function timestampMillis(value) {
  if (!value) return null;
  if (typeof value.toMillis === 'function') {
    const millis = value.toMillis();
    return Number.isFinite(millis) ? millis : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return null;
}

function buildSubscriptionReminderEvents(subscription, now = Date.now()) {
  if (!subscription || typeof subscription !== 'object' || !Number.isFinite(now)) return [];
  const isTrial = subscription.status === 'trial';
  const isPaid = subscription.status === 'active' || subscription.status === 'paid';
  const isExpired = subscription.status === 'expired';
  if (!isTrial && !isPaid && !isExpired) return [];
  const expiryValue = isTrial ? subscription.trialEnd
    : isPaid ? subscription.paidUntil
      : (subscription.trialEnd || subscription.paidUntil);
  const expiryMillis = timestampMillis(expiryValue);
  if (!expiryMillis) return [];
  const daysRemaining = Math.ceil((expiryMillis - now) / DAY_MS);
  const expiryKey = String(expiryMillis);
  if (isExpired || expiryMillis <= now) {
    return [{
      id: 'subscription_expired_' + expiryKey,
      type: 'expired',
      expiryMillis,
      title: 'Abonnement COMPTIVA expiré',
      message: 'Votre abonnement a expiré. Les nouvelles opérations restent bloquées jusqu’au renouvellement.'
    }];
  }
  if (![7, 3, 1].includes(daysRemaining)) return [];
  const label = daysRemaining === 1 ? 'demain' : 'dans ' + daysRemaining + ' jours';
  return [{
    id: 'subscription_expiring_' + daysRemaining + '_' + expiryKey,
    type: 'expiring',
    expiryMillis,
    title: 'Renouvellement de votre abonnement',
    message: 'Votre abonnement COMPTIVA expire ' + label + '. Pensez à le renouveler à temps.'
  }];
}

function subscriptionNotificationPath(uid, notificationId) {
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
      typeof notificationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(notificationId)) {
    throw new TypeError('Invalid notification recipient or identifier.');
  }
  return 'userNotifications/' + uid + '/items/' + notificationId;
}

module.exports = { buildSubscriptionReminderEvents, subscriptionNotificationPath };
