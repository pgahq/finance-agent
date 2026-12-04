// Fictional fixture for the final bill of an event order: the bill prints its charges, an administrative fee, sales tax,
// and a mixed beverage tax, then subtracts the payments already received. Everything here (the venue, amounts, and PO
// line) is invented for the test and does not match any real invoice, supplier, or PO.
function row(description: string, quantity: number, unitCost: string, totalPrice: string) {
  return { description, descriptionCells: null, quantity, unitCost, totalPrice, hasDiscount: null, tableNumber: 1, sectionLabel: null };
}

// Charges $41,300.00 across 5 rows.
export const eventFinalBalanceRows = [
  row('Plated dinner', 200, '$75.00', '$15,000.00'),
  row('Cocktail reception', 200, '$30.00', '$6,000.00'),
  row('Open bar', 200, '$40.00', '$8,000.00'),
  row('Ballroom rental', 1, '$9,500.00', '$9,500.00'),
  row('AV package', 1, '$2,800.00', '$2,800.00'),
];

// $41,300.00 + $5,900.00 administrative fee + $3,400.00 sales tax + $700.00 mixed beverage tax - $20,000.00 paid = $31,300.00.
// The label is misspelled on purpose: nothing may depend on the words of an administrative charge.
export const eventFinalBalanceHeader = {
  extractedInvoiceDate: '2026-11-20',
  extractedAmountDue: '$31,300.00',
  extractedSuppliersInvoiceNumber: 'EX-FB-0001',
  extractedPurchaseOrderNumber: 'PO-EXFB01',
  extractedFreightAmount: null,
  extractedTaxAmount: '$3,400.00',
  extractedTaxLabel: 'Sales Tax',
  invoiceLineQuantityDisplayed: true,
  extractedLineSubtotal: { label: 'Charges', amount: '$41,300.00' },
  extractedPartialPayment: null,
  extractedPriorPayments: [{ label: 'Payments Received', amount: '($20,000.00)' }],
  extractedOtherCharges: [{ label: 'Mixed Beverage Tax', amount: '$700.00' }],
  extractedSummaryCharges: [{ label: 'Administratve Fee', amount: '$5,900.00' }],
  emailBalanceDue: null,
};

// The PO's one line, not described as a final payment and larger than the balance line.
export const eventFinalBalancePoLine = [
  { lineOrder: 1, purchaseOrderLineId: 'PL-FB1', description: 'Venue and catering - holiday event', extendedAmount: 45000 },
] as any[];

// The line the agent must book: the amount due less $4,100.00 of taxes.
export const eventFinalBalanceLineAmount = 27200;
