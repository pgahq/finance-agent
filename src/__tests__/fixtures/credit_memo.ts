// Fictional credit memo ("Lakeside Network Services", credit memo CM-20417) shaped like a supplier credit against
// an earlier invoice: one credit row, printed negative, and a negative amount due.
export const creditMemoRows = [
  {
    description: 'Credit for overbilled circuit - March',
    descriptionCells: null,
    quantity: '1',
    unitCost: '-$1,250.00',
    totalPrice: '-$1,250.00',
    hasDiscount: null,
    tableNumber: 1,
    sectionLabel: null,
  },
];

export const creditMemoHeader = {
  extractedInvoiceDate: '2026-11-17',
  extractedDueDate: null,
  extractedAmountDue: '-$1,250.00',
  extractedSuppliersInvoiceNumber: 'CM-20417',
  extractedPurchaseOrderNumber: null,
  extractedFreightAmount: null,
  extractedTaxAmount: null,
  extractedTaxLabel: null,
  invoiceLineQuantityDisplayed: false,
  extractedLineSubtotal: null,
  extractedOtherCharges: null,
  extractedSummaryCharges: null,
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  emailBalanceDue: null,
};

export const creditMemoOriginal = {
  workdayId: 'a'.repeat(32),
  invoiceNumber: 'SUPIN-400001',
  suppliersInvoiceNumber: 'LNS-90210',
};
