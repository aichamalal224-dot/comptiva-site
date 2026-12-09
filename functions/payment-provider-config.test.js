'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isPaymentProviderConfigured } = require('./payment-provider-config');

const config = {
  projectId: 'comptiva-test',
  environment: 'test',
  providers: {
    orange_money: { enabled: true, number: '+224620000000', beneficiaryName: 'COMPTIVA TEST' },
    mtn_momo: { enabled: true, number: '+224660000000', beneficiaryName: 'COMPTIVA TEST' }
  }
};

test('seuls les deux fournisseurs activés avec numéro et bénéficiaire valides sont acceptés', () => {
  assert.equal(isPaymentProviderConfigured(config, 'Orange Money', 'comptiva-test'), true);
  assert.equal(isPaymentProviderConfigured(config, 'MTN MoMo', 'comptiva-test'), true);
  assert.equal(isPaymentProviderConfigured(config, 'Virement', 'comptiva-test'), false);
  assert.equal(isPaymentProviderConfigured(config, 'Autre', 'comptiva-test'), false);
});

test('refuse la configuration absente, désactivée, incomplète ou liée à un autre projet', () => {
  assert.equal(isPaymentProviderConfigured(null, 'Orange Money', 'comptiva-test'), false);
  assert.equal(isPaymentProviderConfigured(config, 'Orange Money', 'comptiva-production'), false);
  assert.equal(isPaymentProviderConfigured({ ...config, environment: 'production' }, 'Orange Money', 'comptiva-test'), false);
  assert.equal(isPaymentProviderConfigured({ ...config, providers: { orange_money: { ...config.providers.orange_money, enabled: false } } }, 'Orange Money', 'comptiva-test'), false);
  assert.equal(isPaymentProviderConfigured({ ...config, providers: { orange_money: { enabled: true, number: '', beneficiaryName: 'COMPTIVA' } } }, 'Orange Money', 'comptiva-test'), false);
  assert.equal(isPaymentProviderConfigured({ ...config, providers: { orange_money: { enabled: true, number: 'numéro-invalide', beneficiaryName: 'COMPTIVA' } } }, 'Orange Money', 'comptiva-test'), false);
  assert.equal(isPaymentProviderConfigured({ ...config, providers: { orange_money: { enabled: true, number: '+224620000000', beneficiaryName: ' ' } } }, 'Orange Money', 'comptiva-test'), false);
});
