// A fictional legal bill from "Harbor & Pike LLP". Three time entries print hours and no price; one timekeeper row
// prints 0.80 hours at $2,300.00 for $1,840.00. The totals block prints Fees $1,840.00 and "Less Negotiated Discount
// ($184.00)", and the amount due is $1,656.00.
export const harborPikeTimeEntries = [
  { description: 'A. Marlowe - Participate in strategy call.', descriptionCells: null, quantity: 0.3, unitCost: null, totalPrice: null, hasDiscount: null, lineDiscount: null, tableNumber: 1, sectionLabel: null },
  { description: 'A. Marlowe - Telecon with counsel re filing.', descriptionCells: null, quantity: 0.2, unitCost: null, totalPrice: null, hasDiscount: null, lineDiscount: null, tableNumber: 1, sectionLabel: null },
  { description: 'A. Marlowe - Participate in weekly call.', descriptionCells: null, quantity: 0.3, unitCost: null, totalPrice: null, hasDiscount: null, lineDiscount: null, tableNumber: 1, sectionLabel: null },
];

export const harborPikeTimekeeper = {
  description: 'Marlowe, A. - Partner', descriptionCells: null, quantity: 0.8, unitCost: '$2,300.00', totalPrice: '$1,840.00', hasDiscount: null, lineDiscount: null, tableNumber: 2, sectionLabel: null,
};

export const harborPikeRows = [...harborPikeTimeEntries, harborPikeTimekeeper];

export const harborPikeDiscount = { label: 'Less Negotiated Discount', amount: '($184.00)' };

export const harborPikeHeader = {
  extractedInvoiceDate: '2026-12-14',
  extractedDueDate: null,
  extractedAmountDue: '$1,656.00',
  extractedSuppliersInvoiceNumber: 'HP-7001',
  extractedPurchaseOrderNumber: null,
  extractedFreightAmount: null,
  extractedTaxAmount: null,
  extractedTaxLabel: null,
  invoiceLineQuantityDisplayed: true,
  extractedLineSubtotal: { label: 'Fees', amount: '$1,840.00' },
  extractedOtherCharges: null,
  extractedSummaryCharges: [harborPikeDiscount],
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  emailBalanceDue: null,
};
