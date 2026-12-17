'use strict';

const METHODS = new Set(['Espèces', 'Orange Money', 'Mobile Money', 'Autre']);

function normalizeStoreExpense(input, options = {}) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const today = options.today || new Date().toISOString().slice(0, 10);
  const { category, description, amount, currency, date, method, note = '' } = value;
  if (typeof category !== 'string' || !category.trim() || category.trim().length > 80) {
    throw new Error('Catégorie de dépense invalide.');
  }
  if (typeof description !== 'string' || !description.trim() || description.trim().length > 240) {
    throw new Error('Description de dépense invalide.');
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('Le montant de la dépense doit être un entier positif.');
  }
  if (!['GNF', 'XOF'].includes(currency)) {
    throw new Error('Devise de dépense invalide.');
  }
  if (typeof date !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + 'T00:00:00.000Z')) ||
      new Date(date + 'T00:00:00.000Z').toISOString().slice(0, 10) !== date || date > today) {
    throw new Error('Date de dépense invalide ou future.');
  }
  if (!METHODS.has(method)) throw new Error('Mode de paiement de dépense invalide.');
  if (typeof note !== 'string' || note.length > 500) throw new Error('Note de dépense trop longue.');
  return {
    category: category.trim(),
    description: description.trim(),
    amount,
    currency,
    date,
    method,
    note: note.trim()
  };
}

module.exports = { normalizeStoreExpense };
