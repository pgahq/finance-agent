// A fictional subscription invoice from "Acme Cloud, Inc." whose rows print their own discounts. The printed Subtotal
// $1,225.00 is the sum of the discounted row amounts (800.00 + 0.00 + 225.00 + 200.00), state tax is $76.56 (6.25%),
// city tax is $24.50 (2%), and the amount due is $1,326.06. Booked at list price the rows total $1,450.00.
interface Row {
  description: string;
  descriptionCells: string[] | null;
  quantity: number | null;
  unitCost: string | null;
  totalPrice: string;
  hasDiscount: boolean | null;
  lineDiscount: string | null;
  tableNumber: number;
  sectionLabel: string | null;
}

function row(description: string, quantity: number, unitCost: string, totalPrice: string, hasDiscount: boolean, lineDiscount: string | null): Row {
  return { description, descriptionCells: null, quantity, unitCost, totalPrice, hasDiscount, lineDiscount, tableNumber: 1, sectionLabel: null };
}

/** What OCR returns when it follows the prompt: each discounted row carries the amount after its discount. */
export const acmeNetRows: Row[] = [
  row('Platform Seats (Pro)', 10, '$100.00', '$800.00', true, '20%'),
  row('Messages Sent - First 500', 500, '$0.00', '$0.00', true, '100% off'),
  row('Messages Sent - Next 501 to 1,000', 500, '$0.50', '$225.00', true, '10%'),
  row('Support Add-on', 1, '$200.00', '$200.00', false, ''),
];

/** What OCR returned for SUPIN-477266: the list amount (quantity x unit price) beside a printed discount. */
export const acmeListRows: Row[] = [
  row('Platform Seats (Pro)', 10, '$100.00', '$1,000.00', true, '20%'),
  row('Messages Sent - First 500', 500, '$0.00', '$0.00', true, '100% off'),
  row('Messages Sent - Next 501 to 1,000', 500, '$0.50', '$250.00', true, '10%'),
  row('Support Add-on', 1, '$200.00', '$200.00', false, ''),
];

/** The same list rows with the discount printed as an amount. */
export const acmeListRowsWithAmounts: Row[] = [
  row('Platform Seats (Pro)', 10, '$100.00', '$1,000.00', true, '-$200.00'),
  row('Messages Sent - First 500', 500, '$0.00', '$0.00', true, '100% off'),
  row('Messages Sent - Next 501 to 1,000', 500, '$0.50', '$250.00', true, '($25.00)'),
  row('Support Add-on', 1, '$200.00', '$200.00', false, ''),
];

export const acmeStateTax = { label: 'ST STATE TAX - EXAMPLE (6.25% on $1,225.00)', amount: '$76.56' };
export const acmeCityTax = { label: 'ST CITY TAX - EXAMPLEVILLE (2% on $1,225.00)', amount: '$24.50' };

export const acmeHeader = {
  extractedInvoiceDate: '2026-11-21',
  extractedDueDate: '2027-01-20',
  extractedAmountDue: '$1,326.06',
  extractedSuppliersInvoiceNumber: 'ACME-0042',
  extractedPurchaseOrderNumber: null,
  extractedFreightAmount: null,
  extractedTaxAmount: acmeStateTax.amount,
  extractedTaxLabel: acmeStateTax.label,
  invoiceLineQuantityDisplayed: true,
  extractedLineSubtotal: { label: 'Subtotal', amount: '$1,225.00' },
  extractedOtherCharges: [acmeCityTax],
  extractedSummaryCharges: null,
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  emailBalanceDue: null,
};
