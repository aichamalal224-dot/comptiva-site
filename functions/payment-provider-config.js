'use strict';

const PROVIDER_KEYS = Object.freeze({
  'Orange Money': 'orange_money',
  'MTN MoMo': 'mtn_momo'
});

function isPaymentProviderConfigured(config, method, projectId) {
  const key = PROVIDER_KEYS[method];
  if (!key || !config || typeof config !== 'object' ||
      typeof projectId !== 'string' || !projectId ||
      config.projectId !== projectId || config.environment !== 'test') return false;
  const provider = config.providers && config.providers[key];
  if (!provider || provider.enabled !== true) return false;
  const number = typeof provider.number === 'string' ? provider.number.trim() : '';
  const beneficiaryName = typeof provider.beneficiaryName === 'string'
    ? provider.beneficiaryName.trim() : '';
  return Boolean(number && beneficiaryName &&
    /^[+0-9][0-9 ()-]{5,23}$/.test(number) &&
    number.replace(/\D/g, '').length >= 6);
}

module.exports = { isPaymentProviderConfigured };
