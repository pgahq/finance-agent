// Fictional fixture for a remaining-balance invoice whose PO has several lines for exactly the amount due (twelve
// monthly retainer lines). Everything here — supplier, amounts, and PO line descriptions — is invented for the test
// and does not match any real invoice, supplier, or PO.
function row(description: string, quantity: number, unitCost: string, totalPrice: string) {
  return { description, descriptionCells: null, quantity, unitCost, totalPrice, hasDiscount: null, tableNumber: 1, sectionLabel: null };
}

// One installment line of $6,200.00, less $1,200.00 of payments and credits, leaves $5,000.00 due.
export const tiedBalanceRows = [
  row('Example Network Service - April 2026 Installment', 1, '6,200.00', '6,200.00'),
];

export const tiedBalancePriorPayments = [{ label: 'Payments/Credits', amount: '-$1,200.00' }];

export const tiedBalanceHeader = {
  extractedInvoiceDate: '2026-04-01',
  extractedAmountDue: '$5,000.00',
  extractedSuppliersInvoiceNumber: 'EX-TIE-0001',
  extractedPurchaseOrderNumber: 'PO-EXTIE1',
  extractedFreightAmount: null,
  extractedTaxAmount: '$0.00',
  invoiceLineQuantityDisplayed: true,
  extractedLineSubtotal: { label: 'Subtotal', amount: '$6,200.00' },
  extractedPartialPayment: null,
  extractedPriorPayments: tiedBalancePriorPayments,
  emailBalanceDue: null,
};

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

// Twelve monthly retainer lines, all $5,000.00. JANUARY is already fully invoiced.
export const tiedBalancePoLines = MONTHS.map((month, index) => ({
  lineOrder: index + 1,
  purchaseOrderLineId: `PL-TIE-${index + 1}`,
  description: `${month} 2026 - Retainer`,
  extendedAmount: 5000,
  ...(index === 0 ? { availableForInvoicing: false, invoiceStatus: { id: 'FULLY_INVOICED', descriptor: 'Fully Invoiced' } } : {}),
})) as any[];

export const TIED_APRIL_PO_LINE_ID = 'PL-TIE-4';
export const TIED_JANUARY_PO_LINE_ID = 'PL-TIE-1';
