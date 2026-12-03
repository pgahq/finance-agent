// Fictional utility bill ("Harbor Gas & Electric") shaped like AP's SUPIN-478767 case: a charge group whose
// subtotal already contains a state tax refund, a pass-through row with no tax word, and a tax block with a state
// tax, a city tax, and the refund. Lines total $160.48; the printed taxes net to $12.40; the amount due is $172.88.
function row(description: string, totalPrice: string) {
  return { description, descriptionCells: null, quantity: null, unitCost: null, totalPrice, hasDiscount: null, tableNumber: 2, sectionLabel: null };
}

export const cityTaxRefundRows = [
  row('Base Charge', '$98.00'),
  row('Rate Rider A 41.000 @ 0.00098', '-$0.04'),
  row('Usage Charge 41.000 @ 0.34390', '$14.10'),
  row('Cost Recovery Rider 41.000 @ 0.94024', '$38.55'),
  row('Safety Program', '$1.02'),
  row('Franchise Rider @ 0.03580', '$5.75'),
  row('Reimbursement of MGRX', '$3.10'),
];

export const cityTaxRefundStateTax = { label: 'State Sales Tax', amount: '$9.70' };
export const cityTaxRefundCityTax = { label: 'City Sales Tax', amount: '$3.12' };
export const cityTaxRefundRefund = { label: 'State Tax Refund', amount: '-$0.42' };

export const cityTaxRefundHeader = {
  extractedInvoiceDate: '2026-12-01',
  extractedDueDate: '2026-12-16',
  extractedAmountDue: '$172.88',
  extractedSuppliersInvoiceNumber: null,
  extractedPurchaseOrderNumber: null,
  extractedFreightAmount: null,
  extractedTaxAmount: cityTaxRefundStateTax.amount,
  extractedTaxLabel: cityTaxRefundStateTax.label,
  invoiceLineQuantityDisplayed: false,
  extractedLineSubtotal: { label: 'CURRENT GAS CHARGE TOTAL', amount: '$151.21' },
  extractedOtherCharges: [cityTaxRefundCityTax, cityTaxRefundRefund],
  extractedSummaryCharges: null,
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  emailBalanceDue: null,
};
