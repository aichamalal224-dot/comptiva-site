    if ((sale.saleType !== undefined && !['paid', 'credit'].includes(sale.saleType)) ||
        !finite(sale.total, Number.MIN_VALUE) || !Number.isSafeInteger(sale.total) ||
        !validDate(sale.date) || sale.date > today ||
        !finite(sale.quantity, Number.MIN_VALUE) || !validStockQuantity(sale.quantity) ||
        !finite(sale.unitPrice, Number.MIN_VALUE) || !Number.isSafeInteger(sale.unitPrice) ||
        ['paidAmount', 'creditAmount'].some(field => sale[field] !== undefined &&
          sale[field] !== null && sale[field] !== '' && typeof sale[field] !== 'number')) {
      blockers.push('financial:sale_amount_or_date_invalid');
    } else {
      const total = sale.total;
      const credit = Number(sale.creditAmount !== undefined ? sale.creditAmount :
        (sale.saleType === 'credit' ? sale.total : 0));
      const paid = Number(sale.paidAmount !== undefined ? sale.paidAmount :
        (sale.saleType === 'credit' ? 0 : sale.total));
      const calculated = Math.round(sale.quantity * sale.unitPrice);
      if (!Number.isSafeInteger(credit) || credit < 0 || !Number.isSafeInteger(paid) || paid < 0 ||
          !Number.isSafeInteger(paid + credit) || paid + credit !== total ||
          !Number.isSafeInteger(calculated) || calculated !== total ||
          (sale.saleType === 'credit' && (paid !== 0 || credit !== total)) ||
          (sale.saleType === 'paid' && credit !== 0)) {
        blockers.push('financial:sale_amounts_inconsistent');
      }
    }
    const isCredit = sale.saleType === 'credit' ||
      (sale.creditAmount !== undefined && Number(sale.creditAmount) > 0);
    if (sale.clientId && !clients.has(sale.clientId)) blockers.push('financial:sale_client_reference_invalid');
    if (isCredit && (!sale.clientId || !clients.has(sale.clientId)))
      blockers.push('financial:credit_sale_client_required');
    if (sale.stockProductId && !products.has(sale.stockProductId))
      blockers.push('financial:sale_product_reference_invalid');
  }
  for (const debt of rows('debts')) {
    if (!debt || typeof debt !== 'object' || Array.isArray(debt)) continue;
    if (!debt.clientId || !clients.has(debt.clientId))
      blockers.push('financial:debt_client_reference_invalid');
    if (debt.saleId) {
      const sale = sales.get(debt.saleId);
      const creditAmount = sale && (sale.creditAmount !== undefined
        ? Number(sale.creditAmount) : (sale.saleType === 'credit' ? Number(sale.total) : 0));
      const isCredit = sale && (sale.saleType === 'credit' ||
        (sale.creditAmount !== undefined && Number(sale.creditAmount) > 0));
      if (!sale || !isCredit || sale.clientId !== debt.clientId ||
          !Number.isSafeInteger(creditAmount) || Number(debt.amount) !== creditAmount ||
          linkedSales.has(debt.saleId)) {
        blockers.push('financial:debt_sale_reference_invalid');
      } else {
        linkedSales.add(debt.saleId);
      }
    }
    if (!validDate(debt.date) || debt.date > today ||
        (debt.due !== undefined && debt.due !== '' && (!validDate(debt.due) || debt.due < debt.date)) ||
        !finite(debt.amount, Number.MIN_VALUE) || !Number.isSafeInteger(debt.amount))
      blockers.push('financial:debt_amount_or_date_invalid');
  }
  for (const payment of rows('payments')) {
    if (!payment || typeof payment !== 'object' || Array.isArray(payment)) continue;
    const debt = debts.get(payment.debtId);
    if (!debt) {
      blockers.push('financial:payment_debt_reference_invalid');
      continue;
    }
    const amount = payment.amount;
    if (!finite(amount, Number.MIN_VALUE) || !Number.isSafeInteger(amount) ||
        !validDate(debt.date) || !validDate(payment.date) ||
        payment.date < debt.date || payment.date > today) {
      blockers.push('financial:payment_amount_or_date_invalid');
      continue;
    }
    if (payment.method !== undefined &&
        !['Espèces', 'Orange Money', 'Mobile Money', 'Virement', 'Autre'].includes(payment.method))
      blockers.push('financial:payment_method_invalid');
    paidByDebt.set(payment.debtId, (paidByDebt.get(payment.debtId) || 0) + amount);
  }
  for (const [debtId, totalPaid] of paidByDebt) {
    if (!Number.isSafeInteger(totalPaid) || totalPaid > Number(debts.get(debtId).amount))
      blockers.push('financial:payments_exceed_debt');
  }
  for (const purchase of rows('purchases')) {
    if (!purchase || !validDate(purchase.date) || purchase.date > today ||
        !finite(purchase.amount, Number.MIN_VALUE) || !Number.isSafeInteger(purchase.amount) ||
        (purchase.method !== undefined && !['Espèces', 'Orange Money', 'Mobile Money', 'Crédit fournisseur', 'Autre'].includes(purchase.method)) ||
        (purchase.quantity !== undefined && purchase.quantity !== null && purchase.quantity !== '' &&
          (typeof purchase.quantity !== 'number' || !validStockQuantity(purchase.quantity))))
      blockers.push('financial:purchase_amount_or_date_invalid');
    if (purchase && purchase.productId && !products.has(purchase.productId))
      blockers.push('financial:purchase_product_reference_invalid');
  }
  for (const expense of rows('expenses')) {