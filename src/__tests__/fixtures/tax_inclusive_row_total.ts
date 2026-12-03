// Fictional equipment-lease invoice (Example Equipment Leasing, invoice 5000123). The line table prints one row with
// separate Amount ($1,000.00), Tax ($82.50), and Item Total ($1,082.50) columns, and the invoice's Subtotal column
// repeats the row total. Amount due is $1,082.50. OCR can read the Item Total as the line's total price while the
// $82.50 is also read as the invoice tax, which counts the tax twice.
function row(description: string, quantity: number | null, unitCost: string | null, totalPrice: string | null) {
  return { description, descriptionCells: null, quantity, unitCost, totalPrice, hasDiscount: null, tableNumber: 1, sectionLabel: null };
}

/** The lease row as OCR can read it: the tax-inclusive Item Total as the line's total price. */
export const taxInclusiveRow = row('Payment Amount - Model X100 copier', null, null, '1,082.50');

/** The same row as it should book: the Amount column, before tax. */
export const taxInclusiveCorrectedRow = row('Payment Amount - Model X100 copier', null, null, '$1,000.00');

/** The same row as OCR reads it when it takes the Amount column. */
export const preTaxRow = row('Payment Amount - Model X100 copier', null, null, '1,000.00');

export const taxInclusiveHeader = {
  extractedInvoiceDate: '2026-11-27',
  extractedAmountDue: '$1,082.50',
  extractedSuppliersInvoiceNumber: '5000123',
  extractedPurchaseOrderNumber: null,
  extractedFreightAmount: null,
  extractedTaxAmount: '82.50',
  extractedTaxLabel: 'Tax',
  invoiceLineQuantityDisplayed: false,
  extractedLineSubtotal: { label: 'Subtotal', amount: '$1,082.50' },
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  emailBalanceDue: null,
};
