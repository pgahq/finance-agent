import { formatChargeDollars, parseCanonicalChargeAmount, parseExtractedLineAmount, type ExtractedInvoiceLine } from './invoice_lines.js';
import { isTaxLikeChargeLabel, mergePrintedTaxRows } from './header_charges.js';

interface PrintedRow {
  label: string;
  amount: string | null;
}

export interface PerRowChargeInput {
  lines: ExtractedInvoiceLine[] | null;
  summaryCharges: PrintedRow[] | null;
  otherCharges: Array<{ label: string; amount: string }> | null;
  amountDue: string | null;
  freight: string | null;
  tax: string | null;
}

export interface PerRowChargeFold {
  lines: ExtractedInvoiceLine[];
  summaryCharges: PrintedRow[] | null;
  /** The Workday note: what was added to which rows and where the per-row tax went. */
  note: string;
}

const SERVICE_WORDS = /\b(?:svc|serv|service|grat|gratuity)\b/i;

function cents(dollars: number): number {
  return Math.round(dollars * 100);
}

/** The row number or code a charge row repeats from its line ("33083 - SVC/GRAT" belongs to "33083 - Welcome Dinner"). */
function rowKey(text: string): { key: string; rest: string } | undefined {
  const match = text.match(/^\s*([^\s-][^-]*?)\s+-\s+(.+)$/);
  return match ? { key: match[1].trim().toLowerCase(), rest: match[2] } : undefined;
}

/**
 * A statement or folio that prints a Service/Gratuity amount beside each row (and a per-row tax) has rows that do not
 * add up to the amount due: the gap is the sum of those columns, so no single header check closes it. The service
 * amounts are added to their own rows, so each line carries the full row amount, when that leaves exactly the printed
 * tax rows between the rows and the amount due. The per-row tax stays a header tax charge, as the existing tax
 * placement books it. Rows that match no line, or sums that do not close to the cent, are left alone.
 */
export function foldPerRowServiceCharges(input: PerRowChargeInput): PerRowChargeFold | undefined {
  const { lines, summaryCharges } = input;
  if (!lines?.length || !summaryCharges?.length) return undefined;
  const due = parseCanonicalChargeAmount(input.amountDue);
  if (due == null) return undefined;

  const rowIndexByKey = new Map<string, number>();
  const duplicateKeys = new Set<string>();
  lines.forEach((line, index) => {
    const parsed = rowKey(line.description);
    if (!parsed) return;
    if (rowIndexByKey.has(parsed.key)) duplicateKeys.add(parsed.key);
    rowIndexByKey.set(parsed.key, index);
  });

  const lineAmounts: number[] = [];
  for (const line of lines) {
    if (line.quantity != null || line.unitCost) return undefined;
    const amount = line.totalPrice ? parseExtractedLineAmount(line.totalPrice) : undefined;
    if (amount == null) return undefined;
    lineAmounts.push(cents(amount));
  }

  const addedByRow = new Map<number, number>();
  const folded = new Set<PrintedRow>();
  for (const charge of summaryCharges) {
    const parsed = rowKey(charge.label);
    if (!parsed || !SERVICE_WORDS.test(parsed.rest) || isTaxLikeChargeLabel(charge.label)) continue;
    const index = rowIndexByKey.get(parsed.key);
    const amount = charge.amount ? parseCanonicalChargeAmount(charge.amount) : undefined;
    if (index === undefined || duplicateKeys.has(parsed.key) || amount == null || amount <= 0) continue;
    addedByRow.set(index, (addedByRow.get(index) ?? 0) + cents(amount));
    folded.add(charge);
  }
  if (folded.size === 0) return undefined;

  const serviceCents = [...addedByRow.values()].reduce((sum, value) => sum + value, 0);
  const linesCents = lineAmounts.reduce((sum, value) => sum + value, 0);
  const freightCents = input.freight ? cents(parseCanonicalChargeAmount(input.freight) ?? Number.NaN) : 0;
  const headerTaxCents = input.tax ? cents(parseCanonicalChargeAmount(input.tax) ?? Number.NaN) : 0;
  if (Number.isNaN(freightCents) || Number.isNaN(headerTaxCents)) return undefined;

  const remainingSummary = summaryCharges.filter((charge) => !folded.has(charge));
  // Only printed tax can stand in the gap: a fee or other charge would be booked some other way, so the tie would be false.
  const otherNonTaxCents = (input.otherCharges ?? []).filter((row) => !isTaxLikeChargeLabel(row.label)).map((row) => parseCanonicalChargeAmount(row.amount));
  const summaryNonTaxCents = remainingSummary.filter((row) => !isTaxLikeChargeLabel(row.label)).map((row) => (row.amount ? parseCanonicalChargeAmount(row.amount) : 0));
  if ([...otherNonTaxCents, ...summaryNonTaxCents].some((amount) => amount == null || amount !== 0)) return undefined;
  const taxRows = (mergePrintedTaxRows(input.otherCharges, remainingSummary) ?? []).filter((row) => isTaxLikeChargeLabel(row.label));
  let taxCents = 0;
  for (const row of taxRows) {
    const amount = parseCanonicalChargeAmount(row.amount);
    if (amount == null) return undefined;
    taxCents += cents(amount);
  }
  const gap = cents(due) - linesCents - serviceCents - freightCents - headerTaxCents;
  if (gap !== taxCents && gap !== 0) return undefined;

  const nextLines = lines.map((line, index) => {
    const added = addedByRow.get(index);
    return added ? { ...line, totalPrice: ((lineAmounts[index] + added) / 100).toFixed(2) } : line;
  });
  const money = (value: number) => formatChargeDollars(value / 100);
  const note = `Each row's Service/Gratuity amount was added to its own row (${addedByRow.size} row${addedByRow.size === 1 ? '' : 's'}, ${money(serviceCents)} in total) so the lines carry the full amount of each row.${taxCents > 0 ? ` The printed per-row tax (${money(taxCents)} in total) was left for the invoice tax checks.` : ''}`;
  return { lines: nextLines, summaryCharges: remainingSummary.length ? remainingSummary : null, note };
}
