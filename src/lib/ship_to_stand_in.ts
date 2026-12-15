/**
 * Stand-in ship-to addresses for PO-linked invoice lines.
 *
 * Workday refills a PO-linked line's ship-to from the PO line, so omitting a rejected ship-to cannot repair it. When
 * Workday rejects the PO line's ship-to, the agent sends an explicit stand-in on those lines and keeps the PO link.
 * AP (Lauren Schilling) chose this over stopping: the invoice is created as a draft and AP edits it or gets a PO
 * change order.
 */

export const SHIP_TO_STANDIN_ENV = 'WORKDAY_SHIP_TO_STANDIN_BY_COMPANY';

/** Starts the stand-in paragraph in the Workday note; the learned lookup skips invoices that carry it. */
export const SHIP_TO_STANDIN_NOTE_MARKER = 'Ship-to stand-in:';

export type ShipToStandInSource = 'config' | 'workday';

export interface ShipToStandInChoice {
  addressId: string;
  source: ShipToStandInSource;
}

/** What the retry sent in place of the PO line's ship-to; carried on the applied fallback for the notes. */
export interface ShipToStandInDetails extends ShipToStandInChoice {
  rejectedAddressIds: string[];
  lineCount: number;
}

/** A company needs at least this many invoices on the same ship-to before it is trusted as the standard one. */
export const LEARNED_SHIP_TO_MIN_INVOICES = 3;
/** The share of the company's recent invoices (that carry a ship-to) the standard ship-to must cover. */
export const LEARNED_SHIP_TO_MIN_SHARE = 0.6;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Parses `WORKDAY_SHIP_TO_STANDIN_BY_COMPANY`: a JSON object, or `company=Address_ID` pairs separated by `;`. A
 * company is its Workday WID or its Company_Reference_ID. An entry that is not a non-empty string pair is ignored.
 */
export function parseShipToStandInConfig(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const text = raw?.trim();
  if (!text) return map;
  const add = (company: unknown, address: unknown) => {
    if (typeof company !== 'string' || typeof address !== 'string') return;
    const key = normalizeKey(company);
    const value = address.trim();
    if (key && value) map.set(key, value);
  };
  if (text.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [company, address] of Object.entries(parsed)) add(company, address);
      }
    } catch {
      return map;
    }
    return map;
  }
  for (const pair of text.split(';')) {
    const at = pair.indexOf('=');
    if (at > 0) add(pair.slice(0, at), pair.slice(at + 1));
  }
  return map;
}

/** The configured stand-in for the company, unless it is an address Workday already rejected. */
export function configuredShipToStandIn(
  raw: string | undefined,
  companyKeys: Array<string | undefined>,
  rejectedAddressIds: string[]
): string | undefined {
  const map = parseShipToStandInConfig(raw);
  if (map.size === 0) return undefined;
  const rejected = new Set(rejectedAddressIds.map(normalizeKey));
  for (const key of companyKeys) {
    if (!key) continue;
    const address = map.get(normalizeKey(key));
    if (address && !rejected.has(normalizeKey(address))) return address;
  }
  return undefined;
}

/**
 * The company's usual ship-to from its recent invoices. Each entry is the set of distinct ship-to Address_IDs one
 * non-canceled invoice carried on its lines. The winner must be used by enough invoices and cover enough of them, and
 * a rejected address counts in the total, so a company whose usual address is the rejected one gets no stand-in.
 */
export function pickLearnedShipToStandIn(
  invoices: string[][],
  rejectedAddressIds: string[]
): { addressId: string; invoiceCount: number; sampleSize: number } | undefined {
  const rejected = new Set(rejectedAddressIds.map(normalizeKey));
  const sample = invoices.map(ids => [...new Set(ids.map(id => id.trim()).filter(Boolean))]).filter(ids => ids.length > 0);
  if (sample.length === 0) return undefined;
  const counts = new Map<string, number>();
  for (const ids of sample) {
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const ranked = [...counts.entries()]
    .filter(([id]) => !rejected.has(normalizeKey(id)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const best = ranked[0];
  if (!best) return undefined;
  const [addressId, invoiceCount] = best;
  if (invoiceCount < LEARNED_SHIP_TO_MIN_INVOICES || invoiceCount / sample.length < LEARNED_SHIP_TO_MIN_SHARE) return undefined;
  // A tie at the top is not a standard address.
  if (ranked[1] && ranked[1][1] === invoiceCount) return undefined;
  return { addressId, invoiceCount, sampleSize: sample.length };
}

function pluralLines(count: number): string {
  return `${count} PO-linked invoice line${count === 1 ? '' : 's'}`;
}

function listIds(ids: string[]): string {
  return ids.length ? ids.join(', ') : 'unknown';
}

/** The applied-fallback label: names the stand-in, and the address Workday rejected. */
export function shipToStandInLabel(details: ShipToStandInDetails): string {
  return `temporary stand-in ship-to address ${details.addressId} (Workday rejected the PO line ship-to ${listIds(details.rejectedAddressIds)})`;
}

/** The Workday note: what was rejected, what was used instead, and what AP can do about it. */
export function shipToStandInNote(details: ShipToStandInDetails, purchaseOrderNumber?: string): string {
  const po = purchaseOrderNumber ? `${purchaseOrderNumber}'s` : "the purchase order's";
  const origin = details.source === 'config'
    ? 'the standard ship-to address configured for this company'
    : "the ship-to address this company's recent invoices use";
  return `Workday rejected ${po} ship-to address (${listIds(details.rejectedAddressIds)}) as invalid for this invoice, so ${pluralLines(details.lineCount)}`
    + ` still reference the PO lines but carry a temporary stand-in ship-to address, ${details.addressId} (${origin}). The PO's own ship-to was not used.`
    + ` Edit the ship-to on those lines if needed, and ask for a change order to correct the ship-to on the PO.`;
}

interface ShipToStandInNoteSource {
  field: string;
  shipToStandIn?: ShipToStandInDetails;
}

/** The note paragraph for every stand-in fallback; empty when none was applied. */
export function formatShipToStandInNotes(fallbacks: ShipToStandInNoteSource[], purchaseOrderNumber?: string): string {
  return fallbacks
    .filter(fallback => fallback.field === 'shipToAddress' && fallback.shipToStandIn)
    .map(fallback => `\n\n${SHIP_TO_STANDIN_NOTE_MARKER} ${shipToStandInNote(fallback.shipToStandIn as ShipToStandInDetails, purchaseOrderNumber)}`)
    .join('');
}

/** The failure AP sees when no stand-in could be used, or the stand-in was rejected too. */
export function shipToChangeOrderMessage(input: {
  rejectedAddressIds: string[];
  standIn?: string;
  originalMessage: string;
}): string {
  const rejected = `Workday rejected the ship-to address on the PO-linked invoice lines (${listIds(input.rejectedAddressIds)})`;
  const tail = input.standIn
    ? `${rejected} and the stand-in ship-to address ${input.standIn} as well.`
    : `${rejected}, and no stand-in ship-to address could be found for this company (${SHIP_TO_STANDIN_ENV} has no entry for it and its recent invoices show no standard one).`;
  return `${tail} The PO's ship-to address needs a change order before this invoice can be created. No invoice was created. Workday said: ${input.originalMessage}`;
}
