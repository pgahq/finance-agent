// A fictional staging invoice from "Acme Staging & Events". The labor table prints an extended amount on every row
// but the last, a day rate with no days or amount. The printed summary bills Labor $9,800.00 and Equipment $7,000.00,
// while the equipment rows add up to $5,600.00, so $1,400.00 of the summary is not itemized on any row. A printed
// "Discount" of $1,500.00 (not a clean percent of any figure), freight $400.00 and sales tax $900.00 bring the amount
// due to $16,600.00 = 9,800 + 7,000 + 400 + 900 - 1,500.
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

function row(table: number, description: string, quantity: number | null, unitCost: string, totalPrice: string): Row {
  return { description, descriptionCells: null, quantity, unitCost, totalPrice, hasDiscount: false, lineDiscount: null, tableNumber: table, sectionLabel: null };
}

export const rateOnlyRow = row(1, 'Project Coordinator', null, '$500.00', '');

export const acmeStagingLaborRows: Row[] = [
  row(1, 'Lead Technician', 5, '$800.00', '$4,000.00'),
  row(1, 'Audio Engineer', 4, '$700.00', '$2,800.00'),
  row(1, 'Stagehand', 10, '$300.00', '$3,000.00'),
];

export const acmeStagingEquipmentRows: Row[] = [
  row(2, 'LED Wall Panels', 20, '$150.00', '$3,000.00'),
  row(2, 'Line Array Speakers', 8, '$250.00', '$2,000.00'),
  row(2, 'Wireless Microphones', 6, '$100.00', '$600.00'),
];

/** The rows as OCR returns them: the rate-only row stays in the labor table with an empty amount. */
export const acmeStagingRows: Row[] = [...acmeStagingLaborRows, rateOnlyRow, ...acmeStagingEquipmentRows];

export const acmeStagingCategories = [
  { label: 'Labor', amount: '$9,800.00' },
  { label: 'Equipment', amount: '$7,000.00' },
];

export const acmeStagingDiscount = { label: 'Discount', amount: '$1,500.00' };

export const acmeStagingHeader = {
  extractedInvoiceDate: '2026-11-21',
  extractedDueDate: '2027-01-20',
  extractedAmountDue: '$16,600.00',
  extractedSuppliersInvoiceNumber: 'ASE-1001',
  extractedPurchaseOrderNumber: null,
  extractedFreightAmount: '$400.00',
  extractedTaxAmount: '$900.00',
  extractedTaxLabel: 'Sales Tax',
  invoiceLineQuantityDisplayed: true,
  extractedLineSubtotal: null,
  extractedOtherCharges: null,
  extractedSummaryCharges: [acmeStagingDiscount],
  extractedSummaryCategories: acmeStagingCategories,
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  extractedRetainage: null,
};
