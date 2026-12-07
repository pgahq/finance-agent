// Fictional figures shaped like SUPIN-479572 (the real supplier, PO, and amounts are not committed): Northfield Site Works LLC
// invoice 2210, "PAYAPP #2", against PO-900456. Three work rows, each with a progress percent printed under it
// (-10%, -25%, -40%; the Amount column is already the figure to bill), then a "5% Retainage" row, then the balance due.
// The document prints no contract sum, no completed-to-date total, and no line subtotal.
import type { PurchaseOrderLine } from '../../lib/workday.js';

function row(description: string, totalPrice: string, lineDiscount: string) {
  return { description, descriptionCells: null, quantity: 1, unitCost: totalPrice, totalPrice, hasDiscount: true, lineDiscount, tableNumber: 1, sectionLabel: null };
}

export const payAppNoContractSumRows = [
  row('Services - P1 SITE CLEARING AND GRADING', '1,205.34', '-10%'),
  row('Services - P2 DRAINAGE SWALE INSTALL', '5,000.00', '-25%'),
  row('Services - P3 BASE COURSE W/ GEOGRID', '210,000.00', '-40%'),
];

// 5% of $216,205.34 is $10,810.267, printed as $10,810.27.
export const payAppNoContractSumRetainage = { label: '5% Retainage', percent: '5%', amount: '-10,810.27' };

export const payAppNoContractSumHeader = {
  extractedInvoiceDate: '2026-11-30',
  extractedAmountDue: '$205,395.07',
  extractedSuppliersInvoiceNumber: '2210',
  extractedPurchaseOrderNumber: 'PO-900456',
  extractedFreightAmount: null,
  extractedTaxAmount: null,
  invoiceLineQuantityDisplayed: true,
  extractedLineSubtotal: null,
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  extractedRetainage: payAppNoContractSumRetainage,
  emailBalanceDue: null,
};

function poLine(lineOrder: number, purchaseOrderLineId: string, description: string, amount: number, extra: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine {
  return { lineOrder, purchaseOrderLineId, purchaseOrderDocumentNumber: 'PO-900456', description, quantity: 1, unitCost: amount, extendedAmount: amount, ...extra };
}

export const payAppNoContractSumPoLines = [
  poLine(1, 'POL-NORTH', 'Northfield Site Works compound (north lot)', 500000),
  poLine(2, 'POL-SOUTH', 'Northfield Site Works compound (south lot)', 300000),
];

export const payAppNoContractSumSinglePoLine = [poLine(1, 'POL-ONLY', 'Northfield Site Works compound', 700000)];
