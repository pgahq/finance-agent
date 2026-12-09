// Fictional fixture for the last bill of an event order whose earlier payments already settled almost everything: the bill
// prints its charges, an administrative fee, sales tax, and a mixed beverage tax, subtracts the payments already received,
// and leaves a small amount due that is less than the printed taxes. Everything here (the amounts, the PO line, the email
// wording) is invented for the test and does not match any real invoice, supplier, or PO.
function row(description: string, quantity: number, unitCost: string, totalPrice: string) {
  return { description, descriptionCells: null, quantity, unitCost, totalPrice, hasDiscount: null, tableNumber: 1, sectionLabel: null };
}

// Charges $30,000.00 across 4 rows.
export const smallDueRows = [
  row('Buffet dinner', 150, '$100.00', '$15,000.00'),
  row('Hosted bar', 150, '$40.00', '$6,000.00'),
  row('Room rental', 1, '$6,000.00', '$6,000.00'),
  row('Event staffing', 1, '$3,000.00', '$3,000.00'),
];

// $30,000.00 + $4,000.00 service fee + $2,400.00 sales tax + $600.00 mixed beverage tax = $37,000.00; less $36,800.00 paid = $200.00.
export const smallDueHeader = {
  extractedAmountDue: '$200.00',
  extractedFreightAmount: null,
  extractedTaxAmount: '$2,400.00',
  extractedTaxLabel: 'Sales Tax',
  extractedLineSubtotal: { label: 'Charges', amount: '$30,000.00' },
  extractedPriorPayments: [{ label: 'Payments Received', amount: '($36,800.00)' }],
  extractedOtherCharges: [{ label: 'Mixed Beverage Tax', amount: '$600.00' }],
  extractedSummaryCharges: [{ label: 'Service Fee', amount: '$4,000.00' }],
};

export const smallDueEmailBody = 'Payment was received except for a remaining $200 because the gratuity increased for the champagne display.';
export const smallDueEmailBalance = { amount: '$200', phrase: 'a remaining $200', reason: 'gratuity increased' };

// The PO's one line, fully invoiced by the earlier bills.
export const smallDueConsumedPoLine = [
  { lineOrder: 1, purchaseOrderLineId: 'PL-SD1', description: 'Event venue and catering', extendedAmount: 37000, invoiceStatus: { id: 'Fully_Invoiced' }, availableForInvoicing: false },
] as any[];

export const smallDueOpenPoLine = [
  { lineOrder: 1, purchaseOrderLineId: 'PL-SD1', description: 'Event venue and catering', extendedAmount: 37000 },
] as any[];
