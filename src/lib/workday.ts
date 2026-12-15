import { debug } from '@pga/logger';
import path from 'path';
import { OMITTED_EVENT_FALLBACK_LABEL } from './event_worktag.js';
import { isWorkdayValidationError, parseWorkdayValidationDetails, summarizeValidationError, humanWorkdayValidationMessage, isLineOfBusinessRelatedWorktagError, isRequiredLineOfBusinessWorktagError, isQuantityUnitExtendedMismatchError, isLineQuantityOrUnitCostPrecisionError, isAssigneeValidationError, isTaxApplicabilityValidationError, isIntercompanyValidationError, isClosedPurchaseOrderLineError, collectWorkdayValidationErrorText, getWorkdayValidationFault, isConfigurableAttributeValidationError, isDuplicateSuppliersInvoiceNumberError, isDuplicateWorktagTypeError, isQuantityDistributionSplitError, isPositiveQuantityRequiredForPoLineError, isSupplierNotAllowedForPurchaseOrderError, isInvalidShipToAddressError, invalidIdValuesIn, invalidShipToAddressLinePositions, isDueDateValidationError, isPaymentSchedulesOverrideError } from './invoice_validation_failures.js';
import { classifyWorkdayValidationField } from './workday_validation_field_agent.js';
import { configuredShipToStandIn, pickLearnedShipToStandIn, SHIP_TO_STANDIN_ENV, SHIP_TO_STANDIN_NOTE_MARKER, shipToChangeOrderMessage, shipToStandInLabel, type ShipToStandInChoice, type ShipToStandInDetails } from './ship_to_stand_in.js';
import { daysBetween, MAX_DUE_DATE_DAYS_AFTER_INVOICE } from './due_date.js';
import type { FinalInvoiceLine } from './invoice_lines.js';
import { DEFAULT_INVOICE_CURRENCY, type SupplierCurrencies } from './invoice_currency.js';
import { creditAdjustmentNote, toCreditAdjustmentLines, type CreditAdjustmentOutcome, type OriginalInvoiceCandidate, type OriginalInvoiceLink, type OriginalInvoiceLookup } from './credit_memo.js';
import { applyAmountOnlyLineRetry, applyPositivePoQuantityRetry, applyRelatedLobWorktags, CHARGE_RECONCILIATION_FALLBACK_FIELD, chargeAmount, FREIGHT_HEADER_FALLBACK_MESSAGE, chargeReconciliationLogSummary, chargeReconciliationMessages, isDiscountLine, isFreightOrHandlingLine, isTaxChargeDescription, lineHasQuantityOrUnitAndExtended, parseExtractedAmount, reconcileSubmittedCharges, requiresPositivePoQuantity, splitFreightLines, submittedItemDescription } from './invoice_lines.js';
import {
  DEFAULT_LINE_OF_BUSINESS_ID,
  asArray,
  extractLineOfBusinessId,
  parseRelatedWorktagsResponse,
  relatedLobHasUsableValue,
  relatedWorktagsTotalPages,
  relatedLobSoapReference,
  resolveRelatedLobId,
  worktagsIncludeLineOfBusiness,
  type RelatedLob,
} from './related_worktags.js';
import {
  collapseWorktagsToOnePerType,
  firstNonEmptyPoLineArray,
  mapPoSplitsToSupplierInvoiceSplitLineData,
  isQuantityDistributedSplits,
  lineOrdersExceedingQuantityPoLine,
  mergePassthroughWorktagReferences,
  mergePurchaseOrderLineWorktags,
  passthroughWorktagsForSplitInvoiceLine,
  replaceCostCenterWorktagsWithFallback,
  worktagIdValuesFromReferences,
  type OrgWorktagKind,
  type WorktagTypeContext,
  type PurchaseOrderLineSplit,
  eventWorktagIds,
} from './po_worktags.js';

import type {
  DownloadedAttachment,
  PresignedAttachment,
  SupplierInvoiceSoapResponse,
  WorkdayInvoice
} from './types.js';

// Import strong-soap for SOAP client using dynamic import
let strong: any;
const getStrongSoap = async () => {
  if (!strong) {
    const strongSoapModule = await import('strong-soap');
    strong = strongSoapModule.soap;
  }
  return strong;
};

export interface WorkdayConfig {
  domain: string;
  tenant: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export const getWorkdayConfig = (env: NodeJS.ProcessEnv): WorkdayConfig => ({
  domain: env.WORKDAY_DOMAIN!,
  tenant: env.WORKDAY_TENANT!,
  clientId: env.WORKDAY_CLIENT_ID!,
  clientSecret: env.WORKDAY_CLIENT_SECRET!,
  refreshToken: env.WORKDAY_REFRESH_TOKEN!,
});

const generateAuthToken = ({ clientId, clientSecret }: { clientId: string; clientSecret: string }): string => {
  return Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
};

const getAccessToken = async (config: WorkdayConfig): Promise<string> => {
  const authToken = generateAuthToken({ clientId: config.clientId, clientSecret: config.clientSecret });
  const headers = { Authorization: `Basic ${authToken}` };

  const params = new URLSearchParams();
  params.append('grant_type', 'refresh_token');
  params.append('refresh_token', config.refreshToken);

  const tokenUrl = `https://${config.domain}/ccx/oauth2/${config.tenant}/token`;

  debug('Requesting access token using refresh token grant');

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers,
    body: params
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to get access token: ${response.status} ${response.statusText} - ${errorText}`);
  }

  const tokenResponse = await response.json() as { access_token?: string };
  const accessToken = tokenResponse.access_token;

  if (!accessToken) {
    throw new Error('Unable to generate bearer token!');
  }

  debug('Successfully obtained access token');
  return accessToken;
};

async function fetchWorkdayPage(
  config: WorkdayConfig,
  accessToken: string,
  wqlQuery: string,
  limit: number,
  offset: number
): Promise<{ total?: number; data?: unknown[] }> {
  const wqlUrl = `https://${config.domain}/api/wql/v1/${config.tenant}/data`;
  const url = new URL(wqlUrl);
  url.searchParams.set('query', wqlQuery);
  url.searchParams.set('limit', limit.toString());
  url.searchParams.set('offset', offset.toString());

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Workday API error: ${response.status} ${response.statusText} - ${errorText}`);
  }

  return response.json() as { total?: number; data?: unknown[] };
}

async function fetchRemainingPages(
  config: WorkdayConfig,
  accessToken: string,
  wqlQuery: string,
  totalCount: number,
  initialData: unknown[]
): Promise<unknown[]> {
  const maxLimit = 10000;
  const remainingCount = totalCount - initialData.length;

  if (remainingCount <= 0) {
    return [];
  }

  const additionalPages = Math.ceil(remainingCount / maxLimit);
  debug(`Fetching ${additionalPages} additional pages to get remaining ${remainingCount} records`);

  const pageRequests = [];
  for (let page = 0; page < additionalPages; page++) {
    const offset = maxLimit + (page * maxLimit);
    const limit = Math.min(maxLimit, totalCount - offset);

    const pageRequest = fetchWorkdayPage(config, accessToken, wqlQuery, limit, offset);
    pageRequests.push(pageRequest);
  }

  const pageResults = await Promise.all(pageRequests);

  // Combine all data from additional pages
  const additionalData: unknown[] = [];
  for (const pageResult of pageResults) {
    if (pageResult.data && Array.isArray(pageResult.data)) {
      additionalData.push(...pageResult.data);
    }
  }

  return additionalData;
}

export async function executeWorkdayQuery(
  config: WorkdayConfig,
  wqlQuery: string,
  options?: { requireCompleteTotal?: boolean }
): Promise<{ total?: number; data?: unknown[] }> {
  debug(`Executing WQL query on tenant: ${config.tenant}`);
  debug(`Query: ${wqlQuery}`);

  const accessToken = await getAccessToken(config);

  // Start with max limit to get as much as possible in one request
  const initialResult = await fetchWorkdayPage(config, accessToken, wqlQuery, 10000, 0);
  const reportedTotal = initialResult.total;
  const initialData = initialResult.data || [];

  debug(`Total records available: ${reportedTotal ?? 'unknown'}, got ${initialData.length} in initial request`);

  let data = initialData;
  if (typeof reportedTotal === 'number' && reportedTotal > 10000) {
    const additionalData = await fetchRemainingPages(config, accessToken, wqlQuery, reportedTotal, initialData);
    data = [...initialData, ...additionalData];
  }

  if (options?.requireCompleteTotal && typeof reportedTotal === 'number' && data.length !== reportedTotal) {
    throw new Error(`Workday query incomplete: expected ${reportedTotal} rows, got ${data.length}`);
  }

  debug(`Successfully fetched ${data.length} records total`);

  if (typeof reportedTotal !== 'number' || reportedTotal <= 10000) {
    return initialResult;
  }

  return {
    total: reportedTotal,
    data
  };
}

export async function executeWorkdayCustomReport(
  config: WorkdayConfig,
  reportPath: string,
): Promise<unknown> {
  const trimmedPath = reportPath.trim();
  if (!trimmedPath) {
    throw new Error('Workday custom report path is required');
  }

  const accessToken = await getAccessToken(config);
  const encodedPath = trimmedPath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const url = `https://${config.domain}/ccx/service/customreport2/${config.tenant}/${encodedPath}?format=json`;

  debug('Fetching Workday custom report', { reportPath: trimmedPath });

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Workday custom report error: ${response.status} ${response.statusText} - ${errorText}`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error('Workday custom report returned invalid JSON');
  }
}

async function buildFinancialManagementClient(
  context: { workdayConfig: WorkdayConfig }
): Promise<any> {
  const wsdlPath = path.join(process.cwd(), 'dist', 'soap', 'Financial_Management.wsdl');
  const accessToken = await getAccessToken(context.workdayConfig);
  const strongSoap = await getStrongSoap();

  return new Promise((resolve, reject) => {
    strongSoap.createClient(wsdlPath, {}, (err: any, client: any) => {
      if (err) return reject(err);
      client.setSecurity(new strongSoap.BearerSecurity(accessToken));
      const endpoint = `https://${context.workdayConfig.domain}/ccx/service/${context.workdayConfig.tenant}/Financial_Management/v46.0`;
      client.setEndpoint(endpoint);
      resolve(client);
    });
  });
}

export interface ParsedValidationRule {
  ruleId: string;
  classification: string;
  conditionRuleId: string;
  description: string;
  comment?: string;
  suppliers?: string[];
  spendCategories?: string[];
  costCenters?: string[];
}

function extractIdsByType(obj: any, type: string): string[] {
  const results: string[] = [];
  JSON.stringify(obj, (_, value) => {
    if (value?.$attributes?.type === type) results.push(value.$value);
    return value;
  });
  return [...new Set(results)];
}

function readInvoiceNumber(invoice: unknown): string | undefined {
  if (!invoice || typeof invoice !== 'object') return undefined;
  const invoiceNumber = (invoice as { Invoice_Number?: unknown }).Invoice_Number;
  return typeof invoiceNumber === 'string' && invoiceNumber ? invoiceNumber : undefined;
}

function parseValidationRules(rules: any[]): ParsedValidationRule[] {
  return rules.flatMap(r =>
    [r.Custom_Validation_Rule_Data].flatMap(d => d ?? [])
      .filter((data: any) => data?.Custom_Validation_Rule_for_Transaction === 'Supplier Invoice')
      .flatMap((data: any) =>
        [data.Custom_Validation_Data].flatMap(vd => vd ?? [])
          .map((vd: any) => vd.Condition_Rule_Data)
          .filter((crd: any) => crd?.Rule_Description)
          .map((crd: any) => ({
            ruleId: data.Custom_Validation_Rule_ID,
            classification: data.Custom_Validation_Rule_Classification,
            conditionRuleId: crd.Condition_Rule_ID,
            description: crd.Rule_Description,
            comment: crd.Comment || undefined,
            suppliers: extractIdsByType(crd, 'Supplier_Reference_ID'),
            spendCategories: extractIdsByType(crd, 'Spend_Category_ID'),
            costCenters: extractIdsByType(crd, 'Cost_Center_Reference_ID'),
          }))
      )
  );
}

export async function getCustomValidationRules(
  context: { workdayConfig: WorkdayConfig }
): Promise<ParsedValidationRule[]> {
  const client = await buildFinancialManagementClient(context);
  const response = await new Promise<any>((resolve, reject) => {
    client.Get_Custom_Validation_Rules({
      Get_Custom_Validation_Rules_Request: {
        Request_References: {
          Custom_Validation_Context_Reference: [
            { ID: [{ $attributes: { type: 'Custom_Validation_Context_ID' }, $value: 'Supplier_Invoice_Critical' }] },
            { ID: [{ $attributes: { type: 'Custom_Validation_Context_ID' }, $value: 'Supplier_Invoice_Warning' }] }
          ]
        },
        Response_Filter: { Page: 1, Count: 999 }
      }
    }, (err: any, result: any) => {
      if (err) return reject(err);
      resolve(result);
    });
  });

  const rules = response?.Response_Data?.[0]?.Custom_Validation_Rule ?? [];
  debug(`Fetched ${rules.length} total validation rules, parsing Supplier Invoice rules`);
  return parseValidationRules(rules);
}

const RELATED_WORKTAGS_PAGE_SIZE = 999;
const RELATED_WORKTAGS_BATCH_SIZE = 100;

interface RelatedWorktagsSoapClient {
  Get_Related_Worktags_for_Worktags(
    request: {
      Get_Related_Worktags_for_Worktags_Request: {
        Request_References: {
          Related_Worktag_Reference: Array<{ ID: Array<{ $attributes: { type: string }; $value: string }> }>;
        };
        Response_Filter: { Page: number; Count: number };
      };
    },
    callback: (err: unknown, result: unknown) => void
  ): void;
}

function asRelatedWorktagsClient(client: unknown): RelatedWorktagsSoapClient {
  if (
    typeof client !== 'object'
    || client == null
    || typeof (client as { Get_Related_Worktags_for_Worktags?: unknown }).Get_Related_Worktags_for_Worktags !== 'function'
  ) {
    throw new Error('Financial Management SOAP client is missing Get_Related_Worktags_for_Worktags');
  }
  return client as RelatedWorktagsSoapClient;
}

function relatedWorktagReferenceType(id: string): 'WID' | 'Cost_Center_Reference_ID' {
  if (/^CC[-_]/.test(id) || /\s/.test(id)) return 'Cost_Center_Reference_ID';
  return 'WID';
}

function fetchRelatedWorktagsPage(
  client: RelatedWorktagsSoapClient,
  costCenterIds: string[],
  page: number
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    client.Get_Related_Worktags_for_Worktags({
      Get_Related_Worktags_for_Worktags_Request: {
        Request_References: {
          Related_Worktag_Reference: costCenterIds.map(id => ({
            ID: [{ $attributes: { type: relatedWorktagReferenceType(id) }, $value: id }]
          }))
        },
        Response_Filter: { Page: page, Count: RELATED_WORKTAGS_PAGE_SIZE }
      }
    }, (err: unknown, result: unknown) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

export async function getRelatedWorktagsForCostCenters(
  context: { workdayConfig: WorkdayConfig },
  costCenterWorkdayIds: string[]
): Promise<Map<string, RelatedLob>> {
  const relatedByKey = new Map<string, RelatedLob>();
  const workdayIds = [...new Set(costCenterWorkdayIds.filter(Boolean))];
  if (workdayIds.length === 0) return relatedByKey;

  try {
    const soapClient: unknown = await buildFinancialManagementClient(context);
    const client = asRelatedWorktagsClient(soapClient);

    for (let i = 0; i < workdayIds.length; i += RELATED_WORKTAGS_BATCH_SIZE) {
      const batch = workdayIds.slice(i, i + RELATED_WORKTAGS_BATCH_SIZE);
      let page = 1;
      let totalPages = 1;

      do {
        const response = await fetchRelatedWorktagsPage(client, batch, page);
        const parsed = parseRelatedWorktagsResponse(response);
        for (const [key, related] of parsed) {
          relatedByKey.set(key, related);
        }
        totalPages = relatedWorktagsTotalPages(response);
        page += 1;
      } while (page <= totalPages);
    }

    const usable = [...relatedByKey.values()].filter(relatedLobHasUsableValue).length;
    debug(`Fetched related worktags for ${relatedByKey.size} cost center key(s); ${usable} with related LOB`);
    return relatedByKey;
  } catch (error) {
    throw sanitizeSoapError(error);
  }
}

const getResourceManagementEndpoint = (config: WorkdayConfig): string =>
  `https://${config.domain}/ccx/service/${config.tenant}/Resource_Management/v44.1`;

async function buildResourceManagementClient(
  context: { workdayConfig: WorkdayConfig }
): Promise<any> {
  const wsdlPath = path.join(process.cwd(), 'dist', 'soap', 'Resource_Management.wsdl');

  // Get OAuth access token
  const accessToken = await getAccessToken(context.workdayConfig);

  const strongSoap = await getStrongSoap();

  return new Promise((resolve, reject) => {
    strongSoap.createClient(wsdlPath, {}, (err: any, client: any) => {
      if (err) {
        debug('Failed to create SOAP client:', err);
        return reject(err);
      }

      // Use OAuth bearer token authentication
      client.setSecurity(new strongSoap.BearerSecurity(accessToken));

      client.setEndpoint(getResourceManagementEndpoint(context.workdayConfig));

      resolve(client);
    });
  });
}

interface WorkQueueTag {
  ID: Array<{ $attributes: { type: string }; $value: string }>;
}

export interface PurchaseOrderLine {
  lineOrder: number;
  purchaseOrderLineId: string;
  purchaseOrderDocumentNumber: string;
  description?: string;
  memo?: string;
  spendCategoryReference?: any;
  extendedAmount?: number;
  quantity?: number;
  unitCost?: number;
  worktagsReference?: any[];
  lineLevelWorktagsReference?: any[];
  splitLineData?: PurchaseOrderLineSplit[];
  shipToAddressId?: string | null;
  startDate?: string;
  endDate?: string;
  invoiceStatus?: PurchaseOrderDocumentStatus;
  paymentStatus?: PurchaseOrderDocumentStatus;
  closeStatus?: PurchaseOrderDocumentStatus;
  availableForInvoicing?: boolean;
}

export interface PurchaseOrderCompany {
  workdayId: string;
  descriptor: string;
}

export interface PurchaseOrderDocumentStatus {
  id?: string;
  descriptor?: string;
}

export interface PurchaseOrderSupplier {
  workdayId: string;
  descriptor: string;
  supplierId?: string;
}

export interface ParsedPurchaseOrder {
  documentNumber: string;
  company?: PurchaseOrderCompany;
  supplier?: PurchaseOrderSupplier;
  documentStatus?: PurchaseOrderDocumentStatus;
  lines: PurchaseOrderLine[];
}

interface buildSubmitInvoiceDataOptions {
  currentInvoice: any;
  supplierWID?: string;
  defaultSupplierWID?: string;
  /** The supplier was chosen for a reason the default supplier cannot stand in for (a reimbursement payee): never retry on it. */
  keepSupplier?: boolean;
  /** The amount this draft must bill (a statement's owed amount): every attempt must carry it and reconcile, or nothing is sent. */
  requireTotalCents?: number;
  companyWID?: string;
  companyReferenceType?: string;
  workQueueTags?: WorkQueueTag[];
  notes?: string;
  memo?: string;
  invoiceDate?: string;
  invoiceReceivedDate?: string;
  /** Printed due date, sent as Due_Date_Override; it replaces the invoice's current override. */
  dueDate?: string;
  omitDueDateOverride?: boolean;
  /** Set with omitDueDateOverride when Workday refuses any override because the invoice has payment schedules. */
  clearDueDateOverride?: boolean;
  paymentTermsWID?: string;
  applyFundFallback?: boolean;
  applyCostCenterFallback?: boolean;
  applySpendCategoryFallback?: boolean;
  omitEventWorktag?: boolean;
  /** With omitEventWorktag, the events Workday rejected; lines carrying any other event keep it. Absent means every event is left off. */
  rejectedEvents?: SubmittedEvent[];
  omitLobWorktag?: boolean;
  applyLobFallback?: boolean;
  applyRelatedLob?: boolean;
  relatedLobByCostCenter?: Map<string, RelatedLob>;
  resolveCostCenterWorkdayIds?: (costCenterIds: string[]) => Promise<Map<string, string>>;
  orgWorktagKinds?: Map<string, OrgWorktagKind>;
  resolveOrgWorktagKinds?: (ids: string[]) => Promise<Map<string, OrgWorktagKind>>;
  omitPoPassthroughWorktags?: boolean;
  extractedAmountDue?: string;
  suppliersInvoiceNumber?: string;
  extractedFreightAmount?: string;
  /** All-freight invoice: freight rows are submitted as coded lines and header Freight_Amount stays empty. */
  freightAsLines?: boolean;
  extractedTaxAmount?: string;
  freightCleared?: boolean;
  taxCleared?: boolean;
  /** Cents of the supplier's own summary that no row itemizes and the agent left off; the amount check points at it. */
  unitemizedSummaryCents?: number;
  omitTaxApplicability?: boolean;
  /** Workday rejected a per-line company: submit every line under the invoice company. */
  omitIntercompanyAffiliate?: boolean;
  filterInvoiceLines?: boolean;
  finalLines?: FinalInvoiceLine[];
  invoiceLineQuantityDisplayed?: boolean;
  applyAmountOnlyLineRetry?: boolean;
  /** Workday rejected quantity 0 on PO-linked lines: those lines were resent as one unit at the line amount. */
  applyPositivePoQuantityRetry?: boolean;
  /** The positive-quantity retry left off PO-linked lines that bill nothing, because they have no amount to send as one unit. */
  zeroAmountPoLinesLeftOff?: boolean;
  currencyWID?: string;
  /** Why USD is submitted instead of the printed currency; listed as an applied fallback. */
  currencyFallbackLabel?: string;
  attachments?: Array<{ fileName: string; contentType: string; base64Content: string }>;
  assigneeWID?: string;
  omitAssigneeReference?: boolean;
  omitPurchaseOrderLineReference?: boolean;
  /** Workday rejected PO split quantities: drop the PO line link from every split line and code it by amount. */
  unlinkQuantitySplitPoLines?: boolean;
  /** Workday rejected the ship-to address on invoice lines: resend without Ship_To_Address_Reference. */
  omitShipToAddress?: boolean;
  /** 0-based payload rows the Ship To fault named; when empty, every row drops its ship-to. */
  omitShipToAddressPositions?: number[];
  /**
   * With omitShipToAddress: PO-linked rows the fault named carry this explicit ship-to instead of dropping it, because
   * Workday refills an omitted ship-to from the PO line. Unlinked rows still drop theirs.
   */
  shipToStandIn?: ShipToStandInChoice & { rejectedAddressIds: string[] };
  conversationUrl?: string;
  omitConversationUrlField?: boolean;
  /** Submit as a Supplier Invoice Adjustment (a credit) instead of a Supplier Invoice. */
  creditAdjustment?: CreditAdjustmentSubmission;
}

/** A credit memo submitted as a Supplier Invoice Adjustment. Amounts are positive; Increase_Liability stays false. */
interface CreditAdjustmentSubmission {
  reasonId: string;
  original?: OriginalInvoiceLink;
}

type FallbackField = 'supplier' | 'invoiceDate' | 'dueDate' | 'paymentTerms' | 'worktag:fund' | 'worktag:costCenter' | 'worktag:spendCategory' | 'worktag:event' | 'worktag:lob' | 'invoiceLineAmounts' | 'positiveQuantityPurchaseOrderLine' | 'assignee' | 'taxApplicability' | 'intercompany' | 'purchaseOrderLine' | 'purchaseOrderLineWording' | 'consumedPurchaseOrderLine' | 'quantityPurchaseOrderLine' | 'shipToAddress' | 'poPassthroughWorktags' | 'duplicateWorktags' | 'conversationUrl' | 'suppliersInvoiceNumber' | 'chargeReconciliation' | 'currency';
type ClassifierFallbackField = Exclude<FallbackField, 'currency' | 'dueDate' | 'invoiceLineAmounts' | 'positiveQuantityPurchaseOrderLine' | 'assignee' | 'taxApplicability' | 'intercompany' | 'purchaseOrderLine' | 'purchaseOrderLineWording' | 'consumedPurchaseOrderLine' | 'quantityPurchaseOrderLine' | 'shipToAddress' | 'poPassthroughWorktags' | 'duplicateWorktags' | 'conversationUrl' | 'suppliersInvoiceNumber' | 'chargeReconciliation'>;

export function intercompanyOmittedLabel(lines: FinalInvoiceLine[] | undefined): string {
  const moved = (lines ?? [])
    .filter(line => line.intercompanyAffiliateId)
    .map(line => {
      const amount = line.extendedAmount != null
        ? ` ${line.extendedAmount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`
        : '';
      return `line ${line.lineOrder}${amount} (company ${line.intercompanyAffiliateId})`;
    });
  return `omitted line company: Workday would not accept the intercompany pairing, so ${moved.join(', ') || 'the line'} is booked under the invoice company; check the company before approving`;
}
export const OMITTED_PO_LINE_REFERENCE_LABEL = 'omitted PO line reference (PO closed or pending close)';
export const CONSUMED_PO_LINE_REFERENCE_LABEL = 'omitted PO line reference (PO line fully invoiced or closed)';
export const QUANTITY_PO_LINE_REFERENCE_LABEL = 'omitted PO line reference (invoice line not matched to the PO line quantity split)';
export const OMITTED_SHIP_TO_ADDRESS_LABEL = 'omitted line ship-to address (Workday rejected the PO line ship-to)';
export const AMOUNT_ONLY_RETRY_LABEL = 'quantity and unit cost set to zero';
export const AMOUNT_ONLY_RETRY_PO_QUANTITY_LABEL = 'quantity and unit cost set to zero (quantity 1 at the line amount on lines linked to a quantity-based PO line)';
export const POSITIVE_PO_QUANTITY_LABEL = 'quantity 1 at the line amount for PO-linked lines that had no quantity';
export const ZERO_AMOUNT_PO_LINES_LABEL = 'left off PO-linked lines that bill $0.00 (Workday needs a quantity above zero on them)';
export const OMITTED_PO_PASSTHROUGH_WORKTAGS_LABEL = 'omitted PO pass-through worktags (kept PO split rows)';
const FALLBACK_FIELDS: ClassifierFallbackField[] = ['supplier', 'invoiceDate', 'paymentTerms', 'worktag:fund', 'worktag:costCenter', 'worktag:spendCategory', 'worktag:event', 'worktag:lob'];

export interface AppliedFallback {
  field: FallbackField;
  label: string;
  /** The values the fallback removed, when it removed only some of what the payload carried. */
  values?: string[];
  dueToValidationError?: boolean;
  /** Set on the ship-to stand-in fallback: what the PO-linked lines carry in place of the PO line's ship-to. */
  shipToStandIn?: ShipToStandInDetails;
}

function stripRichText(text: string): string {
  let result = text;

  // Decode HTML entities
  result = result.replace(/&lt;/g, '<');
  result = result.replace(/&gt;/g, '>');
  result = result.replace(/&amp;/g, '&');
  result = result.replace(/&quot;/g, '"');
  result = result.replace(/&apos;/g, "'");
  result = result.replace(/&#39;/g, "'");
  result = result.replace(/&nbsp;/g, ' ');

  return result.trim();
}

function getFirstDayOfCurrentMonth(): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = `${now.getUTCMonth() + 1}`.padStart(2, '0');
  return `${year}-${month}-01`;
}

function normalizeInvoiceDate(invoiceDate?: string | Date | unknown): string | undefined {
  if (!invoiceDate) {
    return undefined;
  }

  if (invoiceDate instanceof Date) {
    return Number.isNaN(invoiceDate.getTime()) ? undefined : invoiceDate.toISOString().split('T')[0];
  }

  const trimmed = String(invoiceDate).trim();
  if (!trimmed) {
    return undefined;
  }

  const isoDateMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoDateMatch) {
    return isoDateMatch[1];
  }

  const parsedDate = new Date(trimmed);
  if (Number.isNaN(parsedDate.getTime())) {
    return undefined;
  }

  return parsedDate.toISOString().split('T')[0];
}

function resolveInvoiceDate(_currentInvoice: any, invoiceDate?: string): string {
  return normalizeInvoiceDate(invoiceDate) ?? getFirstDayOfCurrentMonth();
}

export const OMITTED_DUE_DATE_LABEL = 'omitted due date';
export const CLEARED_DUE_DATE_OVERRIDE_LABEL = 'omitted due date and the current override (payment schedules)';

function calendarDate(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function extractedDueDate(dueDate?: string): string | undefined {
  const match = dueDate?.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? calendarDate(Number(match[1]), Number(match[2]), Number(match[3])) : undefined;
}

// strong-soap parses an xsd:date into a Date at UTC midnight (it drops the offset) and serializes it back with
// toISOString, so UTC components are the calendar date. A value in no recognized form is undefined.
function readXsdDate(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const scalarValue = raw && typeof raw === 'object' && !(raw instanceof Date) && '$value' in raw ? (raw as { $value: unknown }).$value : raw;
  if (scalarValue instanceof Date) {
    return Number.isNaN(scalarValue.getTime())
      ? undefined
      : calendarDate(scalarValue.getUTCFullYear(), scalarValue.getUTCMonth() + 1, scalarValue.getUTCDate());
  }
  const match = typeof scalarValue === 'string'
    ? scalarValue.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/)
    : null;
  return match ? calendarDate(Number(match[1]), Number(match[2]), Number(match[3])) : undefined;
}

// Workday rejects a Due_Date_Override earlier than Invoice_Date, so such a date is never sent, and neither is one
// more than MAX_DUE_DATE_DAYS_AFTER_INVOICE days later. Whenever the extracted date is not sent the current override
// is resent as before this field existed, except on a payment-schedules retry, where Workday refuses any override.
function resolveDueDateOverride(
  options: Pick<buildSubmitInvoiceDataOptions, 'currentInvoice' | 'invoiceDate' | 'dueDate' | 'omitDueDateOverride' | 'clearDueDateOverride'>
): { value?: unknown; sendsExtracted?: boolean; notAppliedLabel?: string } {
  // A current override in an unrecognized form is resent unchanged rather than dropped.
  const current = options.currentInvoice?.Due_Date_Override;
  const keepCurrent = current ? { value: readXsdDate(current) ?? current } : {};
  const dueDate = extractedDueDate(options.dueDate);
  if (!dueDate) return keepCurrent;
  if (options.omitDueDateOverride) return options.clearDueDateOverride ? {} : keepCurrent;
  const invoiceDate = resolveInvoiceDate(options.currentInvoice, options.invoiceDate);
  if (dueDate < invoiceDate) {
    return { ...keepCurrent, notAppliedLabel: `due date not applied (${dueDate} is earlier than invoice date ${invoiceDate})` };
  }
  if (daysBetween(invoiceDate, dueDate) > MAX_DUE_DATE_DAYS_AFTER_INVOICE) {
    return {
      ...keepCurrent,
      notAppliedLabel: `due date not applied (${dueDate} is more than ${MAX_DUE_DATE_DAYS_AFTER_INVOICE} days after invoice date ${invoiceDate})`,
    };
  }
  return { value: dueDate, sendsExtracted: true };
}

function submitsExtractedDueDate(options: buildSubmitInvoiceDataOptions): boolean {
  return Boolean(resolveDueDateOverride(options).sendsExtracted);
}

function createReference(type: string, value: string): { ID: Array<{ $attributes: { type: string }; $value: string }> } {
  return { ID: [{ $attributes: { type }, $value: value }] };
}

export const USA_TAXABLE_APPLICABILITY_ID = 'TAX_APPLICABILITY-3-2';

// Supplier invoice Additional Field labeled "Zendesk URL"; holds the Intercom conversation URL.
export const ZENDESK_URL_ATTRIBUTE_ID = 'Configurable Text Attribute 01';

function soapAmount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100) / 100;
  if (typeof value === 'string') return parseExtractedAmount(value);
  return undefined;
}

function resolveHeaderTaxAmount(currentInvoice: any, extractedTaxAmount?: string, taxCleared?: boolean): unknown {
  if (taxCleared) return 0;
  return extractedTaxAmount
    ? (parseExtractedAmount(extractedTaxAmount) ?? currentInvoice.Tax_Amount ?? 0)
    : (currentInvoice.Tax_Amount ?? 0);
}

// Workday may reject line applicability without a line tax code, so a validation retry can drop it.
function linesCarryTaxApplicability(options: buildSubmitInvoiceDataOptions): boolean {
  if (options.omitTaxApplicability) return false;
  const tax = soapAmount(resolveHeaderTaxAmount(options.currentInvoice, options.extractedTaxAmount, options.taxCleared));
  return tax != null && tax > 0;
}

function submittedLinesCarryIntercompany(options: buildSubmitInvoiceDataOptions): boolean {
  return !options.omitIntercompanyAffiliate && Boolean(options.finalLines?.some(line => line.intercompanyAffiliateId));
}

function submittedLinesCarryTaxApplicability(options: buildSubmitInvoiceDataOptions): boolean {
  if (!linesCarryTaxApplicability(options)) return false;
  const lines = ([] as any[]).concat(buildSubmitInvoiceData(options).Invoice_Line_Replacement_Data ?? []);
  return lines.some((line: any) => line.Tax_Applicability_Reference);
}

// Counts how many lines of the invoice being updated already link to each PO line.
function currentInvoicePurchaseOrderLineReferenceCounts(currentInvoice: any): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of ([] as any[]).concat(currentInvoice?.Invoice_Line_Replacement_Data ?? [])) {
    const ids = new Set<string>();
    for (const ref of ([] as any[]).concat(line?.Purchase_Order_Line_Reference ?? [])) {
      for (const id of ([] as any[]).concat(ref?.ID ?? [])) {
        if (id?.$attributes?.type === 'Purchase_Order_Line_ID' && id.$value) ids.add(String(id.$value));
      }
    }
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

// A line matched to a consumed PO line drops its reference, unless the invoice being updated
// already links to that PO line: this invoice may be what consumed it. Each existing link can
// be kept by at most as many submitted lines as held it before, so an extra line matched to
// the same consumed PO line still drops its reference. Mutates the remaining budget.
function lineKeepsPurchaseOrderLineReference(
  line: { purchaseOrderLineId?: string | null; omitPurchaseOrderLineReference?: boolean },
  selfReferenceBudget: Map<string, number>
): boolean {
  if (!line.omitPurchaseOrderLineReference) return true;
  const remaining = line.purchaseOrderLineId ? selfReferenceBudget.get(line.purchaseOrderLineId) ?? 0 : 0;
  if (remaining <= 0) return false;
  selfReferenceBudget.set(line.purchaseOrderLineId as string, remaining - 1);
  return true;
}

function countSubmittedPurchaseOrderLineReferences(options: buildSubmitInvoiceDataOptions): number {
  return ([] as any[])
    .concat(buildSubmitInvoiceData(options).Invoice_Line_Replacement_Data ?? [])
    .filter((line: any) => line.Purchase_Order_Line_Reference)
    .length;
}

// True only when the consumed-line flags removed at least one reference from the payload.
function finalLinesDropConsumedPurchaseOrderLineReference(options: buildSubmitInvoiceDataOptions): boolean {
  if (options.omitPurchaseOrderLineReference || options.finalLines === undefined) return false;
  const finalLines = ([] as any[]).concat(options.finalLines as any);
  if (!finalLines.some((line: any) => line.omitPurchaseOrderLineReference)) return false;
  const unflagged = {
    ...options,
    finalLines: finalLines.map((line: any) => ({ ...line, omitPurchaseOrderLineReference: false })),
  };
  return countSubmittedPurchaseOrderLineReferences(unflagged) > countSubmittedPurchaseOrderLineReferences(options);
}

// Lines whose PO line is split by quantity can keep the link only when they carry a quantity that
// fits the PO line. The rest are coded from the PO's splits by amount and submitted unlinked.
function quantityPurchaseOrderLineUnlinkedLineOrders(
  options: buildSubmitInvoiceDataOptions,
  lines: FinalInvoiceLine[]
): Set<number> {
  const unlinked = new Set<number>();
  if (options.omitPurchaseOrderLineReference) return unlinked;
  const quantityOf = (line: FinalInvoiceLine): number =>
    options.invoiceLineQuantityDisplayed === false ? 0 : (line.quantity ?? 1);
  const eligible = lines.filter(line =>
    !isDiscountLine(line)
    && Boolean(line.purchaseOrderLineId)
    && !line.omitPurchaseOrderLineReference
    && Boolean(line.supplierInvoiceSplitLineData?.length)
  );
  for (const line of eligible) {
    if (options.unlinkQuantitySplitPoLines
      || (isQuantityDistributedSplits(line.supplierInvoiceSplitLineData) && !(quantityOf(line) > 0))) {
      unlinked.add(line.lineOrder);
    }
  }
  for (const lineOrder of lineOrdersExceedingQuantityPoLine(eligible.map(line => ({
    lineOrder: line.lineOrder,
    purchaseOrderLineId: line.purchaseOrderLineId,
    quantity: quantityOf(line),
    extendedAmount: line.extendedAmount,
    splits: line.supplierInvoiceSplitLineData,
  })))) {
    unlinked.add(lineOrder);
  }
  return unlinked;
}

function shipToPayloadPositions(
  lines: any[],
  options: Pick<buildSubmitInvoiceDataOptions, 'omitShipToAddress' | 'omitShipToAddressPositions'>
): Set<number> {
  if (!options.omitShipToAddress) return new Set();
  const named = options.omitShipToAddressPositions ?? [];
  return new Set(named.length > 0 ? named : lines.map((_line, index) => index));
}

function applyShipToRetry(lines: any[], options: buildSubmitInvoiceDataOptions): any[] {
  const positions = shipToPayloadPositions(lines, options);
  if (positions.size === 0) return lines;
  const standIn = options.shipToStandIn;
  return lines.map((line, index) => {
    if (!positions.has(index)) return line;
    const { Ship_To_Address_Reference: shipTo, ...rest } = line ?? {};
    if (standIn && line?.Purchase_Order_Line_Reference) {
      return { ...rest, Ship_To_Address_Reference: createReference('Address_ID', standIn.addressId) };
    }
    return shipTo ? rest : line;
  });
}

const shipToAddressIdsOf = (reference: any): string[] =>
  ([] as any[]).concat(reference?.ID ?? [])
    .filter((id: any) => id?.$attributes?.type === 'Address_ID' && typeof id.$value === 'string')
    .map((id: any) => id.$value as string);

/**
 * The rows a Ship To fault named, read from the payload that was rejected (no retry applied): which are linked to a PO
 * line, and the ship-to addresses Workday was sent on them. No named row means every row.
 */
function rejectedShipToRows(
  options: buildSubmitInvoiceDataOptions,
  positions: number[]
): { poLinked: number[]; unlinkedWithShipTo: number[]; addressIds: string[] } {
  const lines = ([] as any[]).concat(
    buildSubmitInvoiceData({ ...options, omitShipToAddress: false, omitShipToAddressPositions: undefined, shipToStandIn: undefined }).Invoice_Line_Replacement_Data ?? []
  );
  const named = positions.length ? new Set(positions) : new Set(lines.map((_line, index) => index));
  const poLinked: number[] = [];
  const unlinkedWithShipTo: number[] = [];
  const addressIds = new Set<string>();
  lines.forEach((line: any, index: number) => {
    if (!named.has(index)) return;
    shipToAddressIdsOf(line?.Ship_To_Address_Reference).forEach(id => addressIds.add(id));
    if (line?.Purchase_Order_Line_Reference) poLinked.push(index);
    else if (line?.Ship_To_Address_Reference) unlinkedWithShipTo.push(index);
  });
  return { poLinked, unlinkedWithShipTo, addressIds: [...addressIds] };
}

function submittedLinesCarryShipToAddress(options: buildSubmitInvoiceDataOptions, positions?: number[]): boolean {
  const lines = ([] as any[]).concat(
    buildSubmitInvoiceData({ ...options, omitShipToAddress: false, omitShipToAddressPositions: undefined }).Invoice_Line_Replacement_Data ?? []
  );
  return lines.some((line: any, index: number) =>
    Boolean(line.Ship_To_Address_Reference) && (!positions?.length || positions.includes(index))
  );
}

function submittedLinesCarryPurchaseOrderLineReference(options: buildSubmitInvoiceDataOptions): boolean {
  const lines = ([] as any[]).concat(
    buildSubmitInvoiceData({ ...options, omitPurchaseOrderLineReference: false }).Invoice_Line_Replacement_Data ?? []
  );
  return lines.some((line: any) => line.Purchase_Order_Line_Reference);
}

function submitLinksPurchaseOrderLines(options: buildSubmitInvoiceDataOptions): boolean {
  return !options.omitPurchaseOrderLineReference && submittedLinesCarryPurchaseOrderLineReference(options);
}
function linesCarryPoPassthroughWorktags(options: buildSubmitInvoiceDataOptions): boolean {
  return (options.finalLines ?? []).some(line => Boolean(line.poPassthroughWorktagsReference?.length));
}

function poPassthroughWorktagIds(lines: FinalInvoiceLine[] | undefined): string[] {
  return [...new Set((lines ?? []).flatMap(line => worktagIdValuesFromReferences([
    ...(line.poPassthroughWorktagsReference ?? []),
    ...(line.supplierInvoiceSplitLineData ?? []).flatMap(split => split.worktagReference ?? []),
  ])))];
}

async function ensureOrgWorktagKinds(options: buildSubmitInvoiceDataOptions): Promise<buildSubmitInvoiceDataOptions> {
  if (options.orgWorktagKinds || !options.resolveOrgWorktagKinds) return options;
  const ids = poPassthroughWorktagIds(options.finalLines);
  if (ids.length === 0) return options;
  try {
    return { ...options, orgWorktagKinds: await options.resolveOrgWorktagKinds(ids) };
  } catch (error) {
    debug('Failed to look up cached organization worktag kinds; submitting without them:', error);
    return options;
  }
}

const DUPLICATE_WORKTAG_LABEL_MAX_VALUES = 5;

function worktagDisplayValue(tag: any): string {
  const ids = ([] as any[]).concat(tag?.ID ?? []);
  const primary = ids.find((id: any) => id?.$attributes?.type && id.$attributes.type !== 'WID') ?? ids[0];
  return String(primary?.$value ?? '');
}

function duplicateWorktagsLabel(options: buildSubmitInvoiceDataOptions): string | undefined {
  if (!options.finalLines?.length) return undefined;
  const diagnostics: SubmitInvoiceDataDiagnostics = { droppedWorktags: [], droppedTags: [] };
  buildSubmitInvoiceData(options, diagnostics);
  const values = [...new Set(diagnostics.droppedTags.map(worktagDisplayValue).filter(Boolean))];
  if (values.length === 0) return undefined;
  const shown = values.slice(0, DUPLICATE_WORKTAG_LABEL_MAX_VALUES).join(', ');
  const more = values.length > DUPLICATE_WORKTAG_LABEL_MAX_VALUES ? ` +${values.length - DUPLICATE_WORKTAG_LABEL_MAX_VALUES} more` : '';
  return `kept one worktag per type (dropped ${shown}${more})`;
}

function formatWorktagForLog(tag: any): string {
  return ([] as any[]).concat(tag?.ID ?? [])
    .map((id: any) => `${id?.$attributes?.type ?? '?'}=${id?.$value ?? ''}`)
    .join('|');
}

function spendCategoryForLog(line: { Spend_Category_Reference?: unknown }): { spendCategory?: string } {
  return line.Spend_Category_Reference ? { spendCategory: formatWorktagForLog(line.Spend_Category_Reference) } : {};
}

// Workday's read-back after a submit can show different line amounts than were sent, so log what was sent.
function summarizeSubmittedLines(invoiceData: Record<string, unknown>): unknown[] {
  return ([] as any[]).concat(invoiceData.Invoice_Line_Replacement_Data ?? []).map((line: any) => ({
    line: line.Line_Order,
    worktags: ([] as any[]).concat(line.Worktags_Reference ?? []).map(formatWorktagForLog),
    ...(line.Supplier_Invoice_Split_Line_Data
      ? {
          splits: ([] as any[]).concat(line.Supplier_Invoice_Split_Line_Data).map((split: any) =>
            ([] as any[]).concat(split.Worktag_Reference ?? []).map(formatWorktagForLog)
          ),
        }
      : {}),
    ...spendCategoryForLog(line as { Spend_Category_Reference?: unknown }),
    quantity: line.Quantity,
    unitCost: line.Unit_Cost,
    extendedAmount: line.Extended_Amount,
    ...(line.Purchase_Order_Line_Reference ? { purchaseOrderLine: formatWorktagForLog(line.Purchase_Order_Line_Reference) } : {}),
    ...(line.Ship_To_Address_Reference ? { shipTo: formatWorktagForLog(line.Ship_To_Address_Reference) } : {}),
  }));
}

function submittedConversationUrlField(options: buildSubmitInvoiceDataOptions): boolean {
  return Boolean(options.conversationUrl && !options.omitConversationUrlField);
}

function extractLineCostCenterId(line: { costCenterId?: string | null; Worktags_Reference?: unknown } | undefined): string | null {
  if (line?.costCenterId) return line.costCenterId;
  for (const worktag of ([] as any[]).concat(line?.Worktags_Reference ?? [])) {
    const ids = ([] as any[]).concat(worktag.ID ?? []);
    const match = ids.find((id: any) => id.$attributes?.type === 'Cost_Center_Reference_ID' && id.$value);
    if (match?.$value) return String(match.$value);
  }
  return null;
}

function normalizeSupplierWID(value?: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function getConfiguredDefaultSupplierWID(options: buildSubmitInvoiceDataOptions): string | undefined {
  return normalizeSupplierWID(process.env.WORKDAY_DEFAULT_SUPPLIER_WID) ?? normalizeSupplierWID(options.defaultSupplierWID);
}

function amountOnlyRetryLabel(lines: FinalInvoiceLine[] | undefined): string {
  return lines?.some(line => requiresPositivePoQuantity(line) && line.quantity === 1)
    ? AMOUNT_ONLY_RETRY_PO_QUANTITY_LABEL
    : AMOUNT_ONLY_RETRY_LABEL;
}

function getAppliedFallbacks(options: buildSubmitInvoiceDataOptions, submittedCharges?: SubmittedCharges): AppliedFallback[] {
  const { supplierWID, defaultSupplierWID, invoiceDate, paymentTermsWID, applyFundFallback, applyCostCenterFallback, applySpendCategoryFallback, omitEventWorktag, omitLobWorktag, applyLobFallback, applyRelatedLob, applyAmountOnlyLineRetry } = options;
  const fallbacks: AppliedFallback[] = [];
  const configuredDefaultSupplierWID = getConfiguredDefaultSupplierWID(options);
  const selectedSupplierWID = normalizeSupplierWID(supplierWID);
  const selectedDefaultSupplierWID = normalizeSupplierWID(defaultSupplierWID);

  if (configuredDefaultSupplierWID && (selectedSupplierWID === configuredDefaultSupplierWID || (!selectedSupplierWID && selectedDefaultSupplierWID))) {
    fallbacks.push({ field: 'supplier', label: 'default supplier' });
  }

  if (options.currencyFallbackLabel) {
    fallbacks.push({ field: 'currency', label: options.currencyFallbackLabel });
  }

  if (!normalizeInvoiceDate(invoiceDate)) {
    fallbacks.push({ field: 'invoiceDate', label: 'default invoice date' });
  }

  const dueDateOverride = resolveDueDateOverride(options);
  if (dueDateOverride.notAppliedLabel) {
    fallbacks.push({ field: 'dueDate', label: dueDateOverride.notAppliedLabel });
  } else if (options.omitDueDateOverride && submitsExtractedDueDate({ ...options, omitDueDateOverride: false })) {
    fallbacks.push({ field: 'dueDate', label: options.clearDueDateOverride ? CLEARED_DUE_DATE_OVERRIDE_LABEL : OMITTED_DUE_DATE_LABEL });
  }

  if (process.env.FALLBACK_PAYMENT_TERMS_ID && paymentTermsWID === process.env.FALLBACK_PAYMENT_TERMS_ID) {
    fallbacks.push({ field: 'paymentTerms', label: 'fallback payment terms' });
  }

  if (applyFundFallback && process.env.FALLBACK_FUND_ID) {
    fallbacks.push({ field: 'worktag:fund', label: 'fallback fund' });
  }

  if (applyCostCenterFallback && process.env.FALLBACK_COST_CENTER_ID) {
    fallbacks.push({ field: 'worktag:costCenter', label: 'fallback cost center' });
  }

  if (applySpendCategoryFallback && process.env.FALLBACK_SPEND_CATEGORY_ID) {
    fallbacks.push({ field: 'worktag:spendCategory', label: 'fallback spend category' });
  }

  if (applyRelatedLob) {
    fallbacks.push({ field: 'worktag:lob', label: 'related line of business' });
  }

  if (applyLobFallback && process.env.FALLBACK_LOB_ID) {
    fallbacks.push({ field: 'worktag:lob', label: 'fallback line of business' });
  }

  if (omitEventWorktag) {
    fallbacks.push({ field: 'worktag:event', label: OMITTED_EVENT_FALLBACK_LABEL, ...(options.rejectedEvents?.length ? { values: [...new Set(options.rejectedEvents.map(event => event.value))] } : {}) });
  }

  if (omitLobWorktag) {
    fallbacks.push({ field: 'worktag:lob', label: 'omitted Line of Business worktag' });
  }

  if (applyAmountOnlyLineRetry) {
    fallbacks.push({ field: 'invoiceLineAmounts', label: amountOnlyRetryLabel(options.finalLines) });
  }

  if (options.applyPositivePoQuantityRetry) {
    fallbacks.push({ field: 'positiveQuantityPurchaseOrderLine', label: positivePoQuantityRetryLabel(options) });
  }

  if (options.omitAssigneeReference) {
    fallbacks.push({ field: 'assignee', label: 'omitted assignee' });
  }

  if (options.omitTaxApplicability) {
    fallbacks.push({ field: 'taxApplicability', label: 'omitted line tax applicability' });
  }

  if (options.omitIntercompanyAffiliate && options.finalLines?.some(line => line.intercompanyAffiliateId)) {
    fallbacks.push({ field: 'intercompany', label: intercompanyOmittedLabel(options.finalLines) });
  }

  if (options.omitPurchaseOrderLineReference && submittedLinesCarryPurchaseOrderLineReference(options)) {
    fallbacks.push({ field: 'purchaseOrderLine', label: OMITTED_PO_LINE_REFERENCE_LABEL });
    const keptPoWording = savedLinesKeepingPoWording(submittedCharges ?? resolveSubmittedCharges(options));
    if (keptPoWording.length > 0) {
      fallbacks.push({ field: 'purchaseOrderLineWording', label: savedDescriptionWarningLabel(keptPoWording) });
    }
  } else if (finalLinesDropConsumedPurchaseOrderLineReference(options)) {
    fallbacks.push({ field: 'consumedPurchaseOrderLine', label: CONSUMED_PO_LINE_REFERENCE_LABEL });
  }

  if (quantityPurchaseOrderLineUnlinkedLineOrders(options, (submittedCharges ?? resolveSubmittedCharges(options)).merchandiseFinalLines).size > 0) {
    fallbacks.push({ field: 'quantityPurchaseOrderLine', label: QUANTITY_PO_LINE_REFERENCE_LABEL });
  }

  if (options.omitShipToAddress) {
    const standIn = options.shipToStandIn;
    const rows = rejectedShipToRows(options, options.omitShipToAddressPositions ?? []);
    // Counted from what the payload carries, so the note never claims a stand-in a later retry dropped.
    const standInRows = standIn
      ? ([] as any[]).concat(buildSubmitInvoiceData(options).Invoice_Line_Replacement_Data ?? [])
        .filter((line: any, index: number) => rows.poLinked.includes(index) && shipToAddressIdsOf(line?.Ship_To_Address_Reference).includes(standIn.addressId)).length
      : 0;
    if (standIn && standInRows > 0) {
      const details: ShipToStandInDetails = {
        addressId: standIn.addressId,
        source: standIn.source,
        rejectedAddressIds: standIn.rejectedAddressIds,
        lineCount: standInRows,
      };
      fallbacks.push({ field: 'shipToAddress', label: shipToStandInLabel(details), shipToStandIn: details });
    }
    const omittedShipTo = standIn
      ? rows.unlinkedWithShipTo.length > 0
      : submittedLinesCarryShipToAddress(options, options.omitShipToAddressPositions);
    if (omittedShipTo) {
      fallbacks.push({ field: 'shipToAddress', label: OMITTED_SHIP_TO_ADDRESS_LABEL });
    }
  }

  if (options.omitPoPassthroughWorktags && linesCarryPoPassthroughWorktags(options)) {
    fallbacks.push({ field: 'poPassthroughWorktags', label: OMITTED_PO_PASSTHROUGH_WORKTAGS_LABEL });
  }

  const droppedWorktagsLabel = duplicateWorktagsLabel(options);
  if (droppedWorktagsLabel) {
    fallbacks.push({ field: 'duplicateWorktags', label: droppedWorktagsLabel });
  }

  if (options.omitConversationUrlField) {
    fallbacks.push({ field: 'conversationUrl', label: 'omitted Intercom URL field' });
  }

  fallbacks.push(...chargeReconciliationFallbacks(options, submittedCharges ?? resolveSubmittedCharges(options)));

  return fallbacks;
}

// A saved line is resubmitted as is when no final lines were built, so one that carried a PO line reference keeps the
// PO wording an earlier write gave it. The supplier's wording is not on the draft, so it cannot be restored; once the
// reference is gone a freight- or tax-like wording would let a later update move the line to header freight or tax.
function savedLinesKeepingPoWording(charges: SubmittedCharges): string[] {
  if (charges.providedFinalLines && charges.merchandiseFinalLines.length > 0) return [];
  return ([] as any[])
    .concat(charges.merchandiseOcrLines ?? [])
    .filter((line: any) => line.Purchase_Order_Line_Reference
      && (isFreightOrHandlingLine(line.Item_Description) || isTaxChargeDescription(line.Item_Description)))
    .map((line: any) => String(line.Item_Description));
}

const SAVED_DESCRIPTION_LABEL_PREFIX = 'Check the description and coding of ';
const SAVED_DESCRIPTION_EXAMPLES_SHOWN = 3;
const SAVED_DESCRIPTION_EXAMPLE_LENGTH = 40;

// One short sentence for the Workday note and Slack: the action first, the count, and a few clipped examples, so a
// saved invoice with many such lines cannot push the note or a Slack section past its size limit.
export function savedDescriptionWarningLabel(descriptions: string[]): string {
  const plural = descriptions.length > 1;
  const shown = descriptions.slice(0, SAVED_DESCRIPTION_EXAMPLES_SHOWN).map(description => {
    const clipped = description.length > SAVED_DESCRIPTION_EXAMPLE_LENGTH
      ? `${description.slice(0, SAVED_DESCRIPTION_EXAMPLE_LENGTH - 1).trimEnd()}…`
      : description;
    return `"${clipped}"`;
  });
  const more = descriptions.length - shown.length;
  const examples = `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `${SAVED_DESCRIPTION_LABEL_PREFIX}${descriptions.length} invoice line${plural ? 's' : ''} (${examples}) after the PO line reference was removed. The retry kept the saved description${plural ? 's' : ''} and the draft holds no fresh supplier text to check ${plural ? 'them' : 'it'} against; a saved description can be the supplier's own or the PO line's. If ${plural ? 'one' : 'it'} reads as freight or tax, a later update may move the line to the header.`;
}

function fallbackLobExcludeIds(): string[] {
  return [...new Set([DEFAULT_LINE_OF_BUSINESS_ID, process.env.FALLBACK_LOB_ID].filter((id): id is string => !!id))];
}

function costCenterIdsFromLines(lines: FinalInvoiceLine[] | undefined): string[] {
  return [...new Set((lines ?? []).map(line => line.costCenterId).filter((id): id is string => !!id))];
}

function linesWithRelatedLob(
  options: buildSubmitInvoiceDataOptions,
  anyAllowed = false
): FinalInvoiceLine[] | undefined {
  const lines = options.finalLines;
  const related = options.relatedLobByCostCenter;
  if (!lines?.length || !related?.size) return undefined;

  const next = applyRelatedLobWorktags(
    lines,
    related,
    process.env.FALLBACK_COST_CENTER_ID,
    { replaceIds: fallbackLobExcludeIds(), anyAllowed, replaceDisallowed: anyAllowed }
  );
  const changed = next.some((line, index) => line.lineOfBusinessId !== lines[index].lineOfBusinessId);
  return changed ? next : undefined;
}

function mergeRelatedLobLookups(
  existing: Map<string, RelatedLob>,
  fetched: Map<string, RelatedLob>,
  codeToWid: Map<string, string>
): Map<string, RelatedLob> {
  const merged = new Map(existing);
  for (const [key, related] of fetched) {
    if (relatedLobHasUsableValue(related) || !relatedLobHasUsableValue(merged.get(key))) {
      merged.set(key, related);
    }
  }
  for (const [code, wid] of codeToWid) {
    if (relatedLobHasUsableValue(merged.get(code))) continue;
    const fromWid = merged.get(wid);
    if (relatedLobHasUsableValue(fromWid) && fromWid) {
      merged.set(code, fromWid);
    }
  }
  return merged;
}

async function ensureRelatedLobByCostCenter(
  workdayConfig: WorkdayConfig,
  options: buildSubmitInvoiceDataOptions
): Promise<buildSubmitInvoiceDataOptions> {
  const existing = options.relatedLobByCostCenter ?? new Map<string, RelatedLob>();
  const missing = costCenterIdsFromLines(options.finalLines).filter(id =>
    id !== process.env.FALLBACK_COST_CENTER_ID && !relatedLobHasUsableValue(existing.get(id))
  );
  if (missing.length === 0) {
    return existing === options.relatedLobByCostCenter ? options : { ...options, relatedLobByCostCenter: existing };
  }

  let codeToWid = new Map<string, string>();
  if (options.resolveCostCenterWorkdayIds) {
    try {
      codeToWid = await options.resolveCostCenterWorkdayIds(missing);
    } catch (error) {
      debug('Failed to resolve cost center Workday ids for related LOB lookup:', error);
    }
  }

  const lookupIds = [...new Set([
    ...missing,
    ...[...codeToWid.values()].filter(Boolean),
  ])];

  try {
    const fetched = await getRelatedWorktagsForCostCenters({ workdayConfig }, lookupIds);
    const merged = mergeRelatedLobLookups(existing, fetched, codeToWid);
    debug('Loaded related Line of Business worktags for supplier invoice submit', {
      requested: missing,
      lookupIds,
      resolved: [...merged.entries()]
        .filter(([, related]) => relatedLobHasUsableValue(related))
        .map(([key]) => key),
    });
    return { ...options, relatedLobByCostCenter: merged };
  } catch (error) {
    debug(
      'Failed to fetch related Line of Business worktags during supplier invoice submit',
      summarizeSoapError(error)
    );
    return { ...options, relatedLobByCostCenter: existing };
  }
}

function getRetryableFallbackFields(options: buildSubmitInvoiceDataOptions): ClassifierFallbackField[] {
  return FALLBACK_FIELDS.filter(field => getFallbackRetryBuildOptions(options, field));
}

function someLineMissingLob(options: buildSubmitInvoiceDataOptions): boolean {
  return !options.finalLines?.length || options.finalLines.some(l => !l.lineOfBusinessId);
}

function getRelatedLobRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  if (options.omitLobWorktag || options.applyRelatedLob) return undefined;
  const relatedLines = linesWithRelatedLob(options, true);
  if (!relatedLines) return undefined;
  return {
    buildOptions: { ...options, finalLines: relatedLines, applyRelatedLob: true },
    fallbackLabel: 'related line of business',
  };
}

function getFallbackLobRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  if (options.omitLobWorktag || options.applyLobFallback || !process.env.FALLBACK_LOB_ID || !someLineMissingLob(options)) {
    return undefined;
  }
  return {
    buildOptions: { ...options, applyLobFallback: true },
    fallbackLabel: 'fallback line of business',
  };
}

function getLineOfBusinessFillRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  return getRelatedLobRetryBuildOptions(options) ?? getFallbackLobRetryBuildOptions(options);
}

function getAmountOnlyLineRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  if (options.applyAmountOnlyLineRetry) return undefined;
  const lines = options.finalLines;
  if (!lines?.length || !lines.some(lineHasQuantityOrUnitAndExtended)) return undefined;
  const amountOnlyLines = applyAmountOnlyLineRetry(lines);
  return {
    buildOptions: {
      ...options,
      finalLines: amountOnlyLines,
      applyAmountOnlyLineRetry: true,
    },
    fallbackLabel: amountOnlyRetryLabel(amountOnlyLines),
  };
}

function positivePoQuantityRetryLabel(options: buildSubmitInvoiceDataOptions): string {
  if (!options.zeroAmountPoLinesLeftOff) return POSITIVE_PO_QUANTITY_LABEL;
  return options.finalLines?.some(line => line.forcePositivePoQuantity)
    ? `${POSITIVE_PO_QUANTITY_LABEL}; ${ZERO_AMOUNT_PO_LINES_LABEL}`
    : ZERO_AMOUNT_PO_LINES_LABEL;
}

function zeroQuantityPoLines(options: buildSubmitInvoiceDataOptions): any[] {
  return ([] as any[])
    .concat(buildSubmitInvoiceData(options).Invoice_Line_Replacement_Data ?? [])
    .filter((line: any) => line.Purchase_Order_Line_Reference && Number(line.Quantity) === 0);
}

type PositivePoQuantityRetryResult =
  | { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string }
  | { skipped: 'noZeroQuantityLine' | 'cannotFix' | 'alreadyApplied' };

// Lines that would go out with a PO line reference and quantity 0, read from the payload itself so the
// retry covers every such line, not only the one Workday names. A line with an amount goes out as one unit;
// a line that bills nothing is left off.
function planPositivePoQuantityRetry(options: buildSubmitInvoiceDataOptions): PositivePoQuantityRetryResult {
  if (options.applyPositivePoQuantityRetry || !options.finalLines?.length) return { skipped: 'alreadyApplied' };
  const zeroQuantityLines = zeroQuantityPoLines(options);
  if (zeroQuantityLines.length === 0) return { skipped: 'noZeroQuantityLine' };
  const zeroQuantityLineOrders = new Set(zeroQuantityLines.map((line: any) => line.Line_Order as number));
  const finalLines = applyPositivePoQuantityRetry(options.finalLines, zeroQuantityLineOrders);
  const buildOptions = {
    ...options,
    finalLines,
    applyPositivePoQuantityRetry: true,
    zeroAmountPoLinesLeftOff: options.finalLines.some(line =>
      zeroQuantityLineOrders.has(line.lineOrder) && !finalLines.some(kept => kept.lineOrder === line.lineOrder)),
  };
  // Payload Line_Order values can come from OCR lines rather than finalLines, so confirm the retry
  // payload really sends fewer quantity-0 PO-linked lines than the one that failed.
  if (zeroQuantityPoLines(buildOptions).length >= zeroQuantityLines.length) return { skipped: 'cannotFix' };
  return { buildOptions, fallbackLabel: positivePoQuantityRetryLabel(buildOptions) };
}

function getPositivePoQuantityRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  const plan = planPositivePoQuantityRetry(options);
  return 'buildOptions' in plan ? plan : undefined;
}

function getQuantitySplitUnlinkRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  if (options.unlinkQuantitySplitPoLines || options.omitPurchaseOrderLineReference) return undefined;
  const retry = { ...options, unlinkQuantitySplitPoLines: true };
  const unlinked = quantityPurchaseOrderLineUnlinkedLineOrders(retry, resolveSubmittedCharges(retry).merchandiseFinalLines);
  return unlinked.size > 0 ? { buildOptions: retry, fallbackLabel: QUANTITY_PO_LINE_REFERENCE_LABEL } : undefined;
}

const ORG_REFERENCE_ID_FAULT_TYPES = new Set(['Organization_Reference_ID', 'Custom_Organization_Reference_ID', 'WID']);

/** WID and reference ID are separate kinds: a fault names the kind the payload sent. */
type SubmittedEventKind = 'WID' | 'REF';
interface SubmittedEvent { kind: SubmittedEventKind; value: string }

const eventKindOf = (type: string): SubmittedEventKind => (type === 'WID' ? 'WID' : 'REF');
const submittedEventKey = (event: SubmittedEvent) => `${event.kind}|${event.value.trim().toLowerCase()}`;

function eventContext(options: buildSubmitInvoiceDataOptions, line: { costCenterId?: string | null; lineOfBusinessId?: string | null }): WorktagTypeContext {
  return {
    relatedLob: options.relatedLobByCostCenter?.get(line.costCenterId ?? ''),
    lineOfBusinessId: line.lineOfBusinessId ?? null,
    orgKinds: options.orgWorktagKinds,
  };
}

/**
 * The events the payload sends: the line's own event, plus pass-through and split tags the cache knows are events.
 * An uncached organization tag is never assumed to be an event, so a fault that names a venue is left to the
 * existing fault handling.
 */
function submittedEventValues(options: buildSubmitInvoiceDataOptions): Map<string, SubmittedEvent> {
  const events = new Map<string, SubmittedEvent>();
  const add = (kind: SubmittedEventKind, value: unknown) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed) return;
    const event = { kind, value: trimmed };
    if (!events.has(submittedEventKey(event))) events.set(submittedEventKey(event), event);
  };
  for (const line of options.finalLines ?? []) {
    const addWorktags = (worktags: any[] | undefined) => eventWorktagIds(worktags ?? [], eventContext(options, line), { knownOnly: true }).forEach(id => add(eventKindOf(id.type), id.value));
    // Only the value that is sent: a WID wins over the reference ID.
    if (line.eventWid) add('WID', line.eventWid);
    else add('REF', line.eventId);
    addWorktags(line.poPassthroughWorktagsReference);
    for (const split of line.supplierInvoiceSplitLineData ?? []) addWorktags(split.worktagReference);
  }
  return events;
}

/** Drops the organization worktags whose IDs match a rejected event, so a tag that merely shares the text of another type stays. */
function withoutSubmittedEvents<T>(worktags: T[] | undefined, events: Map<string, SubmittedEvent>, context: WorktagTypeContext): T[] | undefined {
  if (!worktags || events.size === 0) return worktags;
  return worktags.filter((tag: any) => !eventWorktagIds([tag], context).some(id => events.has(submittedEventKey({ kind: eventKindOf(id.type), value: id.value }))));
}

/** The submitted events the fault names as invalid IDs. */
function rejectedSubmittedEvents(validationText: string, options: buildSubmitInvoiceDataOptions): SubmittedEvent[] {
  if (options.omitEventWorktag) return [];
  const events = submittedEventValues(options);
  const rejected = invalidIdValuesIn(validationText)
    .filter(({ type }) => ORG_REFERENCE_ID_FAULT_TYPES.has(type))
    .map(({ value, type }) => events.get(submittedEventKey({ kind: eventKindOf(type), value })))
    .filter((event): event is SubmittedEvent => Boolean(event));
  return [...new Map(rejected.map(event => [submittedEventKey(event), event])).values()];
}

async function getValidationFallbackField(
  error: unknown,
  validationError: string,
  options: buildSubmitInvoiceDataOptions
): Promise<FallbackField | undefined> {
  const validationText = collectWorkdayValidationErrorText(error) || validationError;

  if (isDuplicateSuppliersInvoiceNumberError(error) || isDuplicateSuppliersInvoiceNumberError(validationText)) {
    debug('Validation is a duplicate supplier invoice number; failing without fallback retry', { validationError });
    return undefined;
  }

  // Callers already submit the PO's supplier, and the default supplier can never invoice a PO, so this fault
  // never reaches the classifier.
  if (isSupplierNotAllowedForPurchaseOrderError(validationText)) {
    debug('Validation rejects the supplier for this PO; failing without fallback retry', {
      supplierWID: options.supplierWID,
    });
    return undefined;
  }

  // The fault names the currency, so the classifier has no field for it. Only a non-USD currency the agent sent
  // can be retried; a currency fallback already applied falls through to the repeat-fault stop.
  if (hasForeignCurrency(options) && isCurrencyValidationError(validationText)) {
    debug('Validation names the currency; retrying without the printed currency', { currencyWID: options.currencyWID });
    return 'currency';
  }

  if (options.assigneeWID && isAssigneeValidationError(validationText)) {
    debug('Validation references assignee; retrying without Assignee_Reference');
    return 'assignee';
  }

  // Only the agent's extracted date is removed; a later fault falls through to the other repairs.
  if (submitsExtractedDueDate(options) && (isDueDateValidationError(error) || isDueDateValidationError(validationText))) {
    debug('Validation rejects the extracted due date; retrying without it as Due_Date_Override');
    return 'dueDate';
  }

  if (isClosedPurchaseOrderLineError(validationText) && submittedLinesCarryPurchaseOrderLineReference(options)) {
    debug('Validation references a Closed or Pending Close PO line; retrying without Purchase_Order_Line_Reference');
    return 'purchaseOrderLine';
  }

  if (isQuantityDistributionSplitError(validationText) && getQuantitySplitUnlinkRetryBuildOptions(options)) {
    debug('Validation rejects PO line split quantities; retrying without Purchase_Order_Line_Reference on split lines');
    return 'quantityPurchaseOrderLine';
  }

  // The fault names no worktag type, so the classifier cannot map it and a fallback
  // cost center would only add another tag. Retry once on the line's own coding.
  if (isDuplicateWorktagTypeError(validationText)) {
    if (!options.omitPoPassthroughWorktags && linesCarryPoPassthroughWorktags(options)) {
      debug('Validation is a duplicate worktag type; retrying without PO pass-through worktags (PO split rows kept)');
      return 'poPassthroughWorktags';
    }
    debug('Validation is a duplicate worktag type but no PO pass-through worktags remain; skipping fallback retry');
    return undefined;
  }

  if (isTaxApplicabilityValidationError(validationText) && submittedLinesCarryTaxApplicability(options)) {
    debug('Validation references tax applicability or tax code; retrying without line Tax_Applicability_Reference');
    return 'taxApplicability';
  }

  if (submittedLinesCarryIntercompany(options) && isIntercompanyValidationError(validationText)) {
    debug('Validation rejects the intercompany pairing; retrying without line Intercompany_Affiliate_Reference');
    return 'intercompany';
  }

  if (submittedConversationUrlField(options) && isConfigurableAttributeValidationError(validationText)) {
    debug('Validation references configurable attributes; retrying without Additional_Fields_Data_Reference');
    return 'conversationUrl';
  }

  if (isPositiveQuantityRequiredForPoLineError(validationText)) {
    const plan = planPositivePoQuantityRetry(options);
    if ('buildOptions' in plan) {
      debug('Validation requires a positive quantity on PO-linked lines; retrying with quantity 1 at the line amount and without lines that bill $0.00');
      return 'positiveQuantityPurchaseOrderLine';
    }
    debug(plan.skipped === 'cannotFix'
      ? 'Validation requires a positive quantity on PO-linked lines; lines were sent with quantity 0 but the retry cannot change them (no priced line would remain); skipping retry'
      : plan.skipped === 'alreadyApplied'
        ? 'Validation requires a positive quantity on PO-linked lines but the positive-quantity retry was already applied; skipping retry'
        : 'Validation requires a positive quantity on PO-linked lines but no PO-linked line was sent with quantity 0; skipping retry');
    return undefined;
  }

  // The fault carries only line paths and no worktag type, so it never reaches the classifier.
  if (isInvalidShipToAddressError(validationText)) {
    if (options.omitShipToAddress) {
      debug('Validation rejects the line ship-to address again after the ship-to retry; skipping retry');
      return undefined;
    }
    const positions = invalidShipToAddressLinePositions(error);
    if (submittedLinesCarryShipToAddress(options, positions) || rejectedShipToRows(options, positions).poLinked.length > 0) {
      debug('Validation rejects the line ship-to address; retrying with a stand-in on PO-linked lines or without Ship_To_Address_Reference on the others');
      return 'shipToAddress';
    }
    debug('Validation rejects the line ship-to address but no submitted line carries one; skipping retry');
    return undefined;
  }

  // Both faults use the document-wide amount-only retry: every eligible merchandise line drops its quantity,
  // so Workday stops counting PO line quantity as invoiced on that resubmission. Totals and PO links are kept.
  // A line linked to a quantity-based PO line keeps one unit instead, because Workday rejects quantity 0 there.
  const lineAmountFault = isQuantityUnitExtendedMismatchError(validationText)
    ? 'quantity * unit cost vs extended amount'
    : isLineQuantityOrUnitCostPrecisionError(error, validationText)
      ? 'quantity or unit cost decimal precision'
      : undefined;
  if (lineAmountFault) {
    if (getAmountOnlyLineRetryBuildOptions(options)) {
      debug(`Validation is ${lineAmountFault}; retrying with amount-only lines`);
      return 'invoiceLineAmounts';
    }
    debug(`Validation is ${lineAmountFault} but no eligible lines; skipping amount-only retry`);
    return undefined;
  }

  // Organization_Reference_ID is shared by every organization worktag, so the classifier cannot tell an event
  // from a line of business here. The rejected value names the worktag: it is the event the lines carry.
  if (rejectedSubmittedEvents(validationText, options).length > 0 && getFallbackRetryBuildOptions(options, 'worktag:event')) {
    debug('Validation rejects the submitted event as an invalid ID; retrying without the event worktag');
    return 'worktag:event';
  }

  const retryableFallbackFields = getRetryableFallbackFields(options);
  if (retryableFallbackFields.length === 0) {
    debug('No unused fallback values are available for this validation fault; skipping fallback retry', {
      validationError,
    });
    return undefined;
  }

  const validation = parseWorkdayValidationDetails(error) ?? { message: validationError };

  if (isRequiredLineOfBusinessWorktagError(validationText)) {
    if (getLineOfBusinessFillRetryBuildOptions(options)) {
      debug('Validation requires Line of Business related worktags; retrying without classifier');
      return 'worktag:lob';
    }
    debug('Validation requires Line of Business related worktags but fill options are exhausted; skipping omit retry');
    return undefined;
  } else if (
    isLineOfBusinessRelatedWorktagError(validationText)
    && retryableFallbackFields.includes('worktag:lob')
  ) {
    debug('Validation is a Line of Business related-worktag restriction; retrying without classifier');
    return 'worktag:lob';
  }

  try {
    const decision = await classifyWorkdayValidationField({
      validation: {
        ...validation,
        message: validation.message || validationText,
      },
      allowedRetryFields: retryableFallbackFields,
    });

    if (decision.retryField !== 'unknown') {
      return decision.retryField;
    }

    return undefined;
  } catch (classificationError) {
    debug('Unable to classify Workday validation field; skipping fallback retry', {
      validationError,
      classificationError,
    });
    return undefined;
  }
}

function hasForeignCurrency(options: buildSubmitInvoiceDataOptions): boolean {
  return Boolean(options.currencyWID) && options.currencyWID !== DEFAULT_INVOICE_CURRENCY;
}

/**
 * Drops a non-USD currency from a retry. A new invoice is created in USD; an existing invoice, which already holds a
 * Currency_Reference that buildSubmitInvoiceData reads back, keeps it, so an update never overwrites it with USD.
 */
function getCurrencyResetOptions(
  options: buildSubmitInvoiceDataOptions,
  reason: string
): Pick<buildSubmitInvoiceDataOptions, 'currencyWID' | 'currencyFallbackLabel'> {
  if (!hasForeignCurrency(options)) return {};
  if (options.currentInvoice?.Currency_Reference) {
    return {
      currencyWID: undefined,
      currencyFallbackLabel: `currency left as Workday had it instead of ${options.currencyWID} (${reason})`,
    };
  }
  return {
    currencyWID: DEFAULT_INVOICE_CURRENCY,
    currencyFallbackLabel: `fallback currency ${DEFAULT_INVOICE_CURRENCY} instead of ${options.currencyWID} (${reason})`,
  };
}

const CURRENCY_FAULT_PATTERNS = [
  /Currency_(?:Reference|ID)|exchange\s+rate|\binvalid\s+currency\b/i,
  /\b(?:valid|allowed|accepted|permitted|supported)\s+currenc(?:y|ies)\b/i,
  /\bcurrenc(?:y|ies)\b[^.]{0,80}?(?:\bnot\s+(?:valid|allowed|accepted|permitted|supported|defined|active|one\s+of)\b|\bisn't\b|\bis\s+invalid\b|\bdo(?:es\s+not|esn't)\s+match\b)/i,
];

function isCurrencyValidationError(validationText: string): boolean {
  return CURRENCY_FAULT_PATTERNS.some(pattern => pattern.test(validationText));
}

function getFallbackRetryBuildOptions(
  options: buildSubmitInvoiceDataOptions,
  field: FallbackField,
  fault: { paymentSchedules?: boolean; validation?: unknown; shipToStandIn?: ShipToStandInChoice & { rejectedAddressIds: string[] } } = {}
): { buildOptions: buildSubmitInvoiceDataOptions; fallbackLabel: string } | undefined {
  const defaultSupplierWID = getConfiguredDefaultSupplierWID(options);

  // Workday only lets the PO's own supplier invoice PO-linked lines, so the default supplier cannot.
  if (
    field === 'supplier'
    &&
    defaultSupplierWID
    && normalizeSupplierWID(options.supplierWID) !== defaultSupplierWID
    && !options.keepSupplier
    && !submitLinksPurchaseOrderLines(options)
  ) {
    // The default supplier's accepted currencies are never read, so a non-USD currency does not follow the swap.
    const currencyReset = getCurrencyResetOptions(options, "the default supplier's accepted currencies are not checked");
    return {
      buildOptions: {
        ...options,
        supplierWID: undefined,
        defaultSupplierWID,
        ...currencyReset,
      },
      fallbackLabel: 'default supplier',
    };
  }

  if (field === 'currency' && hasForeignCurrency(options)) {
    return {
      buildOptions: { ...options, ...getCurrencyResetOptions(options, 'Workday rejected it') },
      fallbackLabel: 'default currency',
    };
  }

  if (
    field === 'invoiceDate'
    && normalizeInvoiceDate(options.invoiceDate)
  ) {
    return {
      buildOptions: {
        ...options,
        invoiceDate: undefined,
      },
      fallbackLabel: 'default invoice date',
    };
  }

  if (
    field === 'paymentTerms'
    &&
    process.env.FALLBACK_PAYMENT_TERMS_ID
    && options.paymentTermsWID !== process.env.FALLBACK_PAYMENT_TERMS_ID
  ) {
    return {
      buildOptions: {
        ...options,
        paymentTermsWID: process.env.FALLBACK_PAYMENT_TERMS_ID,
      },
      fallbackLabel: 'fallback payment terms',
    };
  }

  if (field === 'worktag:fund' && !options.applyFundFallback && process.env.FALLBACK_FUND_ID) {
    return {
      buildOptions: { ...options, applyFundFallback: true },
      fallbackLabel: 'fallback fund',
    };
  }

  if (field === 'worktag:costCenter' && !options.applyCostCenterFallback && process.env.FALLBACK_COST_CENTER_ID) {
    return {
      buildOptions: { ...options, applyCostCenterFallback: true },
      fallbackLabel: 'fallback cost center',
    };
  }

  if (field === 'worktag:spendCategory' && !options.applySpendCategoryFallback && process.env.FALLBACK_SPEND_CATEGORY_ID) {
    return {
      buildOptions: { ...options, applySpendCategoryFallback: true },
      fallbackLabel: 'fallback spend category',
    };
  }

  if (field === 'worktag:event' && !options.omitEventWorktag && submittedEventValues(options).size > 0) {
    const rejected = fault.validation !== undefined ? rejectedSubmittedEvents(collectWorkdayValidationErrorText(fault.validation), options) : [];
    return {
      buildOptions: { ...options, omitEventWorktag: true, ...(rejected.length ? { rejectedEvents: rejected } : {}) },
      fallbackLabel: OMITTED_EVENT_FALLBACK_LABEL,
    };
  }

  if (field === 'worktag:lob') {
    const fillRetry = getLineOfBusinessFillRetryBuildOptions(options);
    if (fillRetry) return fillRetry;

    if (!options.omitLobWorktag && options.finalLines?.some(l => l.lineOfBusinessId)) {
      return {
        buildOptions: { ...options, omitLobWorktag: true },
        fallbackLabel: 'omitted Line of Business worktag',
      };
    }
  }

  if (field === 'invoiceLineAmounts') {
    return getAmountOnlyLineRetryBuildOptions(options);
  }

  if (field === 'dueDate' && submitsExtractedDueDate(options)) {
    return {
      buildOptions: { ...options, omitDueDateOverride: true, ...(fault.paymentSchedules ? { clearDueDateOverride: true } : {}) },
      fallbackLabel: fault.paymentSchedules ? CLEARED_DUE_DATE_OVERRIDE_LABEL : OMITTED_DUE_DATE_LABEL,
    };
  }

  if (field === 'positiveQuantityPurchaseOrderLine') {
    return getPositivePoQuantityRetryBuildOptions(options);
  }

  if (field === 'assignee' && options.assigneeWID) {
    return {
      buildOptions: { ...options, assigneeWID: undefined, omitAssigneeReference: true },
      fallbackLabel: 'omitted assignee',
    };
  }

  if (field === 'taxApplicability' && submittedLinesCarryTaxApplicability(options)) {
    return {
      buildOptions: { ...options, omitTaxApplicability: true },
      fallbackLabel: 'omitted line tax applicability',
    };
  }

  if (field === 'intercompany' && submittedLinesCarryIntercompany(options)) {
    return {
      buildOptions: { ...options, omitIntercompanyAffiliate: true },
      fallbackLabel: intercompanyOmittedLabel(options.finalLines),
    };
  }

  if (field === 'purchaseOrderLine' && !options.omitPurchaseOrderLineReference && submittedLinesCarryPurchaseOrderLineReference(options)) {
    return {
      buildOptions: { ...options, omitPurchaseOrderLineReference: true },
      fallbackLabel: OMITTED_PO_LINE_REFERENCE_LABEL,
    };
  }

  if (field === 'quantityPurchaseOrderLine') {
    return getQuantitySplitUnlinkRetryBuildOptions(options);
  }

  if (field === 'shipToAddress' && !options.omitShipToAddress) {
    const positions = fault.validation !== undefined ? invalidShipToAddressLinePositions(fault.validation) : [];
    const standIn = fault.shipToStandIn;
    if (standIn) {
      return {
        buildOptions: { ...options, omitShipToAddress: true, omitShipToAddressPositions: positions, shipToStandIn: standIn },
        fallbackLabel: `temporary stand-in ship-to address ${standIn.addressId} (Workday rejected the PO line ship-to)`,
      };
    }
    if (!submittedLinesCarryShipToAddress(options, positions)) return undefined;
    return {
      buildOptions: { ...options, omitShipToAddress: true, omitShipToAddressPositions: positions },
      fallbackLabel: OMITTED_SHIP_TO_ADDRESS_LABEL,
    };
  }

  if (field === 'poPassthroughWorktags' && !options.omitPoPassthroughWorktags && linesCarryPoPassthroughWorktags(options)) {
    return {
      buildOptions: { ...options, omitPoPassthroughWorktags: true },
      fallbackLabel: OMITTED_PO_PASSTHROUGH_WORKTAGS_LABEL,
    };
  }

  if (field === 'conversationUrl' && submittedConversationUrlField(options)) {
    return {
      buildOptions: { ...options, omitConversationUrlField: true },
      fallbackLabel: 'omitted Intercom URL field',
    };
  }

  return undefined;
}

interface SubmitInvoiceDataDiagnostics {
  droppedWorktags: Array<{ line?: number; split?: number; worktag: string }>;
  droppedTags: any[];
}

function lineWorktagTypeContext(
  line: FinalInvoiceLine,
  orgWorktagKinds: Map<string, OrgWorktagKind> | undefined,
  relatedLob: RelatedLob | undefined
) {
  const orgKinds = new Map(orgWorktagKinds ?? []);
  const setKind = (value: string | null | undefined, kind: OrgWorktagKind) => {
    if (!value) return;
    orgKinds.set(value, kind);
    orgKinds.set(value.toLowerCase(), kind);
  };
  setKind(line.lineOfBusinessId, 'lob');
  setKind(line.eventWid, 'event');
  setKind(line.eventId, 'event');
  return { relatedLob, lineOfBusinessId: line.lineOfBusinessId ?? null, orgKinds };
}

// Line sets and header charges exactly as buildSubmitInvoiceData submits them. getAppliedFallbacks
// reads the same result so lines removed here reach the Workday note and Slack.
type SubmittedChargeOptions = Pick<buildSubmitInvoiceDataOptions,
  'currentInvoice' | 'extractedAmountDue' | 'extractedFreightAmount' | 'freightAsLines' | 'extractedTaxAmount' | 'freightCleared' | 'taxCleared' | 'finalLines'>;

function resolveSubmittedCharges(options: SubmittedChargeOptions) {
  const { currentInvoice, extractedAmountDue, extractedFreightAmount, freightAsLines, extractedTaxAmount, freightCleared, taxCleared, finalLines } = options;
  const controlAmountTotal = extractedAmountDue
    ? (parseExtractedAmount(extractedAmountDue) ?? currentInvoice.Control_Amount_Total)
    : currentInvoice.Control_Amount_Total;
  const providedFinalLines = finalLines !== undefined;
  // strong-soap can return a single line as an object, not an array.
  const normalizedFinalLines = providedFinalLines ? ([] as any[]).concat(finalLines as any) : [];
  const taxAmount = resolveHeaderTaxAmount(currentInvoice, extractedTaxAmount, taxCleared);
  // freightAsLines is honored only when the submitted lines plus tax are the whole control total;
  // otherwise the freight goes on the header, as on a mixed invoice.
  const keepFreightLines = Boolean(freightAsLines) && normalizedFinalLines.length > 0
    && reconcileSubmittedCharges(normalizedFinalLines, {
      amountDue: signedSoapAmount(controlAmountTotal),
      tax: signedSoapAmount(taxAmount),
    }).unreconciled === undefined;
  const splitFinalLines = providedFinalLines && !keepFreightLines ? splitFreightLines(normalizedFinalLines) : undefined;
  const recoveredFreightAmount = splitFinalLines?.freightAmountFromLines;

  const ocrLines = ([] as any[]).concat(currentInvoice.Invoice_Line_Replacement_Data ?? []);
  const splitOcrLines = ocrLines.length ? splitFreightLines(ocrLines) : undefined;
  const currentFreightAmount: unknown = currentInvoice.Freight_Amount;
  // An invoice whose lines are all freight, whose header freight is empty, and whose lines plus tax
  // equal the control total is an all-freight invoice: keep those lines rather than moving them to
  // header freight. This covers invoices this agent submitted and Workday OCR drafts of carrier bills.
  // A blank, zero, or unparseable extracted freight is no freight, as in documentFreight.
  const extractedFreightValue = extractedFreightAmount ? parseExtractedAmount(extractedFreightAmount) : undefined;
  const extractedFreightUsable = (extractedFreightValue ?? 0) > 0;
  // An extracted freight equal to the OCR freight rows describes the same charge, not a separate header amount.
  const extractedFreightMatchesOcr = extractedFreightUsable && splitOcrLines?.freightAmountFromLines != null
    && Math.round(extractedFreightValue! * 100) === Math.round(splitOcrLines.freightAmountFromLines * 100);
  const ocrFreightAsLines = !providedFinalLines && (!extractedFreightUsable || extractedFreightMatchesOcr) && ocrLines.length > 0
    && splitOcrLines?.merchandiseLines.length === 0 && !((chargeAmount(signedSoapAmount(currentFreightAmount)) ?? 0) > 0)
    && reconcileSubmittedCharges(ocrLines, {
      amountDue: signedSoapAmount(controlAmountTotal),
      tax: signedSoapAmount(taxAmount),
    }).unreconciled === undefined;
  const freightSubmittedAsLines = keepFreightLines || ocrFreightAsLines;

  // An unparseable Workday value (`'n/a'`) is not a freight amount and never reaches the payload.
  const parseableCurrentFreight = soapAmount(currentFreightAmount) != null ? currentFreightAmount : undefined;
  // A cleared header (a printed zero, or freight moved to tax) sends 0; an unparseable extracted
  // freight keeps the existing Workday value, as resolveHeaderChargeAmounts does for withheld amounts.
  const freightAmount = freightSubmittedAsLines
    ? undefined
    : freightCleared
      ? 0
      : extractedFreightAmount
        ? (parseExtractedAmount(extractedFreightAmount) ?? parseableCurrentFreight ?? recoveredFreightAmount ?? splitOcrLines?.freightAmountFromLines)
        : (parseableCurrentFreight ?? recoveredFreightAmount ?? splitOcrLines?.freightAmountFromLines);
  // Submit replaces the whole invoice; an OCR Freight_Amount left in place would count the freight lines twice.
  const clearsExistingFreight = freightSubmittedAsLines && currentFreightAmount != null && currentFreightAmount !== '';
  const headerCharges = {
    amountDue: signedSoapAmount(controlAmountTotal),
    freight: signedSoapAmount(freightAmount),
    tax: signedSoapAmount(taxAmount),
  };

  // Reconcile only the line set Workday receives: final lines, or OCR lines on an update that
  // falls back to them because no final merchandise is left.
  const finalReconciliation = reconcileSubmittedCharges(
    keepFreightLines ? normalizedFinalLines : (splitFinalLines?.merchandiseLines ?? []),
    headerCharges,
    { checkWithoutLines: ocrLines.length === 0 }
  );
  const submitsOcrLines = ocrLines.length > 0 && (!providedFinalLines || finalReconciliation.lines.length === 0);
  const candidateOcrLines = ocrFreightAsLines
    ? ocrLines
    : (splitOcrLines?.merchandiseLines ?? (!providedFinalLines ? ocrLines : undefined));
  const ocrReconciliation = submitsOcrLines && candidateOcrLines
    ? reconcileSubmittedCharges(candidateOcrLines, headerCharges)
    : undefined;

  return {
    controlAmountTotal: controlAmountTotal as unknown,
    providedFinalLines,
    invoiceHadExistingLines: ocrLines.length > 0,
    merchandiseFinalLines: finalReconciliation.lines,
    merchandiseOcrLines: ocrReconciliation?.lines ?? candidateOcrLines,
    freightAmount: freightAmount as unknown,
    clearsExistingFreight,
    freightCleared: Boolean(freightCleared),
    freightSubmittedAsLines,
    taxAmount,
    reconciliations: submitsOcrLines ? (ocrReconciliation ? [ocrReconciliation] : []) : [finalReconciliation],
  };
}

type SubmittedCharges = ReturnType<typeof resolveSubmittedCharges>;

// Workday returns SOAP amounts as strings or numbers; keep the printed sign so a credit reconciles.
function signedSoapAmount(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

// Amount-check sentences for the payload as submitted: removed duplicate lines, and totals that
// still differ from Control_Amount_Total. Callers show these under "Amount check", not as fallbacks.
function chargeReconciliationFallbacks(options: buildSubmitInvoiceDataOptions, submittedCharges: SubmittedCharges): AppliedFallback[] {
  const { reconciliations } = submittedCharges;
  const freightLinesMissing = Boolean(options.freightAsLines) && !submittedCharges.freightSubmittedAsLines
    && (soapAmount(submittedCharges.freightAmount) ?? 0) !== 0;
  return [
    ...(freightLinesMissing
      ? [FREIGHT_HEADER_FALLBACK_MESSAGE]
      : []),
    ...reconciliations.flatMap(reconciliation => chargeReconciliationMessages(reconciliation, { unitemizedSummaryCents: options.unitemizedSummaryCents })),
  ].map(label => ({ field: CHARGE_RECONCILIATION_FALLBACK_FIELD, label }));
}

function buildSubmitInvoiceData(options: buildSubmitInvoiceDataOptions, diagnostics?: SubmitInvoiceDataDiagnostics, submittedCharges?: SubmittedCharges): any {
  const { currentInvoice, supplierWID, defaultSupplierWID, companyWID, companyReferenceType, workQueueTags, notes, memo, invoiceDate, paymentTermsWID, suppliersInvoiceNumber, filterInvoiceLines, invoiceLineQuantityDisplayed, applyFundFallback, applyCostCenterFallback, applySpendCategoryFallback, omitEventWorktag, omitLobWorktag, applyRelatedLob, currencyWID, attachments, relatedLobByCostCenter, assigneeWID, omitAssigneeReference, omitPurchaseOrderLineReference, omitPoPassthroughWorktags, orgWorktagKinds } = options;
  const {
    controlAmountTotal,
    providedFinalLines,
    invoiceHadExistingLines,
    merchandiseFinalLines,
    merchandiseOcrLines,
    freightAmount,
    clearsExistingFreight,
    freightCleared,
    taxAmount,
    reconciliations,
  } = submittedCharges ?? resolveSubmittedCharges(options);
  if (reconciliations.some(r => r.duplicateFreightLines.length || r.duplicateTaxLines.length)) {
    debug('Dropping invoice lines already counted in header freight or tax', reconciliations.map(chargeReconciliationLogSummary));
  }
  const selfReferenceBudget = currentInvoicePurchaseOrderLineReferenceCounts(currentInvoice);
  const quantityUnlinkedLineOrders = quantityPurchaseOrderLineUnlinkedLineOrders(options, merchandiseFinalLines);
  const hasHeaderTaxForLines = linesCarryTaxApplicability(options);

  const fallbackFundId = process.env.FALLBACK_FUND_ID;
  const fallbackCostCenterId = process.env.FALLBACK_COST_CENTER_ID;
  const fallbackLobId = process.env.FALLBACK_LOB_ID;

  const resolvedSupplierWID = supplierWID ?? defaultSupplierWID;
  const supplierRef = resolvedSupplierWID
    ? createReference('WID', resolvedSupplierWID)
    : currentInvoice.Supplier_Reference;

  const fallbackFundRef = fallbackFundId ? createReference('Fund_ID', fallbackFundId) : null;
  const fallbackCostCenterRef = fallbackCostCenterId ? createReference('Cost_Center_Reference_ID', fallbackCostCenterId) : null;
  const defaultFallbackWorktags = [
    ...(fallbackFundRef ? [fallbackFundRef] : []),
    ...(fallbackCostCenterRef ? [fallbackCostCenterRef] : []),
  ];

  const paymentTermsRef = paymentTermsWID
    ? createReference('Payment_Terms_ID', paymentTermsWID)
    : currentInvoice.Payment_Terms_Reference;

  const fallbackLobIds = new Set(fallbackLobExcludeIds());
  const isFallbackLobId = (id?: string | null): boolean => Boolean(id && fallbackLobIds.has(id));
  const stripFallbackLobWorktags = (worktags: any[]): any[] => worktags.filter((tag: any) =>
    ([] as any[]).concat(tag.ID ?? []).every((id: any) => !fallbackLobIds.has(id?.$value ?? id?.value))
  );

  const withFallbackWorktags = (
    worktags: any[],
    costCenterId?: string | null,
    explicitLineOfBusinessId?: string | null
  ): any[] => {
    const replaceTypes = new Set([
      ...(applyFundFallback && fallbackFundRef ? ['Fund_ID'] : []),
      ...(applyCostCenterFallback && fallbackCostCenterRef ? ['Cost_Center_Reference_ID'] : []),
    ]);

    let result = worktags;
    if (replaceTypes.size > 0) {
      const remaining = worktags.filter((t: any) =>
        ([] as any[]).concat(t.ID ?? []).every((id: any) => !replaceTypes.has(id.$attributes?.type))
      );
      result = [
        ...remaining,
        ...(applyFundFallback && fallbackFundRef ? [fallbackFundRef] : []),
        ...(applyCostCenterFallback && fallbackCostCenterRef ? [fallbackCostCenterRef] : []),
      ];
    } else if (defaultFallbackWorktags.length) {
      const existingTypes = new Set(
        worktags.flatMap((t: any) =>
          ([] as any[]).concat(t.ID ?? []).map((id: any) => id.$attributes?.type)
        ).filter(Boolean)
      );
      const additions = defaultFallbackWorktags.filter(t => !existingTypes.has(t.ID[0].$attributes?.type));
      result = additions.length ? [...worktags, ...additions] : worktags;
    }

    if (!omitLobWorktag) {
      const related = relatedLobByCostCenter?.get(costCenterId ?? '');
      const extractedLob = extractLineOfBusinessId(result);
      const hasRealLineOfBusiness = (
        Boolean(explicitLineOfBusinessId) && !isFallbackLobId(explicitLineOfBusinessId)
      ) || (
        Boolean(extractedLob) && !isFallbackLobId(extractedLob)
      ) || worktagsIncludeLineOfBusiness(stripFallbackLobWorktags(result), related);

      if (!hasRealLineOfBusiness) {
        const relatedLobId = resolveRelatedLobId(
          related,
          costCenterId,
          fallbackCostCenterId,
          fallbackLobExcludeIds(),
          { anyAllowed: Boolean(applyRelatedLob) }
        );
        const lobId = relatedLobId ?? fallbackLobId;
        if (lobId) {
          const lobRef = relatedLobSoapReference(related, lobId);
          result = [...stripFallbackLobWorktags(result), createReference(lobRef.type, lobRef.value)];
        }
      }
    }
    return result;
  };

  const mappedMerchandiseFinalLines = merchandiseFinalLines.map(line => {
    const rejectedEvents = omitEventWorktag
      ? (options.rejectedEvents?.length ? new Map(options.rejectedEvents.map(event => [submittedEventKey(event), event])) : submittedEventValues(options))
      : new Map<string, SubmittedEvent>();
    const poPassthrough = omitPoPassthroughWorktags ? undefined : withoutSubmittedEvents(line.poPassthroughWorktagsReference, rejectedEvents, eventContext(options, line));
    const poSplits = rejectedEvents.size > 0
      ? line.supplierInvoiceSplitLineData?.map((split: any) => ({ ...split, worktagReference: withoutSubmittedEvents(split.worktagReference, rejectedEvents, eventContext(options, line)) ?? split.worktagReference }))
      : line.supplierInvoiceSplitLineData;
    const hasSplitRows = Boolean(poSplits?.length);
    const sentEvent: SubmittedEvent | undefined = line.eventWid ? { kind: 'WID', value: line.eventWid } : line.eventId ? { kind: 'REF', value: line.eventId } : undefined;
    const lineEventRejected = omitEventWorktag && Boolean(sentEvent && rejectedEvents.has(submittedEventKey(sentEvent)));
    const eventWorktags = !lineEventRejected
      ? (line.eventWid ? [createReference('WID', line.eventWid)] : line.eventId ? [createReference('Organization_Reference_ID', line.eventId)] : [])
      : [];
    const allocationWorktags = hasSplitRows
      ? []
      : [
          ...(line.fundId ? [createReference('Fund_ID', line.fundId)] : []),
          ...(line.costCenterId ? [createReference('Cost_Center_Reference_ID', line.costCenterId)] : []),
          ...(!omitLobWorktag && line.lineOfBusinessId ? (() => {
            const lobRef = relatedLobSoapReference(
              relatedLobByCostCenter?.get(line.costCenterId ?? ''),
              line.lineOfBusinessId
            );
            return [createReference(lobRef.type, lobRef.value)];
          })() : []),
        ];
    const scalarWorktags = hasSplitRows
      ? eventWorktags
      : withFallbackWorktags([...allocationWorktags, ...eventWorktags], line.costCenterId, line.lineOfBusinessId);
    const isDiscountOverride = isDiscountLine(line);
    const isExtendedAmountOnly = !isDiscountOverride && invoiceLineQuantityDisplayed === false && !requiresPositivePoQuantity(line);
    const extendedAmountForSoap = line.extendedAmount ?? line.unitCost;
    const orgPassthroughContext = {
      relatedLob: relatedLobByCostCenter?.get(line.costCenterId ?? ''),
      lineOfBusinessId: line.lineOfBusinessId ?? null,
      lockFallbackCostCenter: Boolean(applyCostCenterFallback),
      orgKinds: orgWorktagKinds,
    };
    const passthrough = passthroughWorktagsForSplitInvoiceLine(
      poPassthrough,
      poSplits,
      orgPassthroughContext
    );
    const mergedWorktags = mergePassthroughWorktagReferences(scalarWorktags, passthrough, orgPassthroughContext);
    const linksPoLine = !isDiscountOverride
      && !omitPurchaseOrderLineReference
      && Boolean(line.purchaseOrderLineId)
      && !quantityUnlinkedLineOrders.has(line.lineOrder)
      && lineKeepsPurchaseOrderLineReference(line, selfReferenceBudget);
    const mappedSplits = mapPoSplitsToSupplierInvoiceSplitLineData(
      poSplits,
      extendedAmountForSoap ?? line.extendedAmount,
      passthrough,
      orgPassthroughContext,
      linksPoLine && !isExtendedAmountOnly
        ? { quantity: line.quantity ?? 1, unitCost: line.unitCost }
        : undefined
    );
    const withCostCenterFallback = applyCostCenterFallback && fallbackCostCenterRef
      ? replaceCostCenterWorktagsWithFallback(mergedWorktags, mappedSplits, fallbackCostCenterRef)
      : { worktags: mergedWorktags, supplierInvoiceSplitLineData: mappedSplits };
    const typeContext = lineWorktagTypeContext(line, orgWorktagKinds, orgPassthroughContext.relatedLob);
    const parent = collapseWorktagsToOnePerType(withCostCenterFallback.worktags, typeContext);
    const worktags = parent.worktags;
    diagnostics?.droppedWorktags.push(
      ...parent.dropped.map(tag => ({ line: line.lineOrder, worktag: formatWorktagForLog(tag) }))
    );
    diagnostics?.droppedTags.push(...parent.dropped);
    const supplierInvoiceSplitLineData = withCostCenterFallback.supplierInvoiceSplitLineData?.map((split: any, index: number) => {
      const { Worktag_Reference: splitWorktags, ...rest } = split;
      const collapsed = collapseWorktagsToOnePerType(([] as any[]).concat(splitWorktags ?? []), typeContext);
      diagnostics?.droppedWorktags.push(
        ...collapsed.dropped.map(tag => ({ line: line.lineOrder, split: index + 1, worktag: formatWorktagForLog(tag) }))
      );
      diagnostics?.droppedTags.push(...collapsed.dropped);
      return collapsed.worktags.length ? { ...rest, Worktag_Reference: collapsed.worktags } : rest;
    });
    return {
      Line_Order: line.lineOrder,
      ...(line.intercompanyAffiliateId && !options.omitIntercompanyAffiliate && {
        Intercompany_Affiliate_Reference: createReference('Company_Reference_ID', line.intercompanyAffiliateId),
      }),
      Item_Description: submittedItemDescription(line, linksPoLine),
      ...(isDiscountOverride || isExtendedAmountOnly
        ? {
            Quantity: 0,
            Unit_Cost: 0,
            ...(extendedAmountForSoap != null && { Extended_Amount: extendedAmountForSoap }),
          }
        : {
            Quantity: line.quantity ?? 1,
            ...(line.unitCost != null && { Unit_Cost: line.unitCost }),
            ...(line.extendedAmount != null && { Extended_Amount: line.extendedAmount }),
          }
      ),
      ...(worktags.length && { Worktags_Reference: worktags }),
      ...(supplierInvoiceSplitLineData?.length && { Supplier_Invoice_Split_Line_Data: supplierInvoiceSplitLineData }),
      ...((applySpendCategoryFallback ? process.env.FALLBACK_SPEND_CATEGORY_ID : line.spendCategoryId) && {
        Spend_Category_Reference: createReference('Spend_Category_ID', applySpendCategoryFallback ? process.env.FALLBACK_SPEND_CATEGORY_ID! : line.spendCategoryId!),
      }),
      ...(!isDiscountOverride && hasHeaderTaxForLines && {
        Tax_Applicability_Reference: createReference('Tax_Applicability_ID', USA_TAXABLE_APPLICABILITY_ID),
      }),
      ...(line.shipToAddressId && { 'Ship_To_Address_Reference': createReference('Address_ID', line.shipToAddressId) }),
      ...(linksPoLine && { Purchase_Order_Line_Reference: createReference('Purchase_Order_Line_ID', line.purchaseOrderLineId as string) }),
      ...(line.memo && { Memo: line.memo }),
    };
  });

  const mappedMerchandiseOcrLines = merchandiseOcrLines
    ?.map(({ Tax_Data: _Tax_Data, ...ocrLine }: any) => {
      const { Purchase_Order_Line_Reference: _poLineRef, ...ocrLineWithoutPoRef } = ocrLine;
      const line = omitPurchaseOrderLineReference ? ocrLineWithoutPoRef : ocrLine;
      const defaultSpendCategoryId = process.env.FALLBACK_SPEND_CATEGORY_ID;
      const applySpendCategory = defaultSpendCategoryId && (
        applySpendCategoryFallback
        || (filterInvoiceLines && !line.Spend_Category_Reference && !line.Item_Reference)
      );
      return {
        ...line,
        Worktags_Reference: withFallbackWorktags(([] as any[]).concat(line.Worktags_Reference ?? []), extractLineCostCenterId(line)),
        ...(applySpendCategory && {
          Spend_Category_Reference: createReference('Spend_Category_ID', defaultSpendCategoryId!),
        }),
      };
    });

  // Create has no OCR lines, so an empty merchandise list omits Invoice_Line_Replacement_Data.
  // Update falls back to OCR merchandise (freight already stripped) so all-freight finalLines
  // do not wipe goods, unless freightAsLines submits them as the invoice lines.
  // strong-soap drops empty repeating elements, so [] is the same as omit;
  // when OCR is also all freight, always send a remainder Invoice line so the shipping row
  // is actually replaced (amount may be 0 when control equals freight plus tax).
  let invoiceLines = providedFinalLines
    ? (mappedMerchandiseFinalLines.length > 0
        ? mappedMerchandiseFinalLines
        : (invoiceHadExistingLines ? (mappedMerchandiseOcrLines ?? []) : undefined))
    : mappedMerchandiseOcrLines;

  if (invoiceHadExistingLines && Array.isArray(invoiceLines) && invoiceLines.length === 0) {
    const control = soapAmount(controlAmountTotal);
    const freight = soapAmount(freightAmount) ?? 0;
    const tax = soapAmount(taxAmount) ?? 0;
    if (control != null) {
      const remainder = Math.max(0, Math.round((control - freight - tax) * 100) / 100);
      const remainderWorktags = withFallbackWorktags([]);
      const fallbackSpendCategoryId = (filterInvoiceLines || applySpendCategoryFallback)
        ? process.env.FALLBACK_SPEND_CATEGORY_ID
        : undefined;
      invoiceLines = [{
        Line_Order: 1,
        Item_Description: 'Invoice',
        ...(invoiceLineQuantityDisplayed === false
          ? { Quantity: 0, Unit_Cost: 0, Extended_Amount: remainder }
          : { Quantity: 1, Unit_Cost: remainder, Extended_Amount: remainder }
        ),
        ...(remainderWorktags.length && { Worktags_Reference: remainderWorktags }),
        ...(fallbackSpendCategoryId && {
          Spend_Category_Reference: createReference('Spend_Category_ID', fallbackSpendCategoryId),
        }),
        ...(hasHeaderTaxForLines && {
          Tax_Applicability_Reference: createReference('Tax_Applicability_ID', USA_TAXABLE_APPLICABILITY_ID),
        }),
      }];
    }
  }

  return {
    Submit: false,
    Company_Reference: companyWID
      ? createReference(companyReferenceType ?? 'WID', companyWID)
      : currentInvoice.Company_Reference,
    Currency_Reference: currencyWID
      ? createReference('Currency_ID', currencyWID)
      : currentInvoice.Currency_Reference ?? createReference('Currency_ID', 'USD'),
    Invoice_Date: resolveInvoiceDate(currentInvoice, invoiceDate),
    ...(() => {
      const override = normalizeInvoiceDate(options.invoiceReceivedDate);
      if (override) {
        return { Invoice_Received_Date: override };
      }
      return currentInvoice.Invoice_Received_Date
        ? { Invoice_Received_Date: currentInvoice.Invoice_Received_Date }
        : {};
    })(),

    ...(supplierRef && { Supplier_Reference: supplierRef }),
    Invoice_Number: currentInvoice.Invoice_Number,
    ...(suppliersInvoiceNumber && { Suppliers_Invoice_Number: suppliersInvoiceNumber }),
    Control_Amount_Total: controlAmountTotal,
    Tax_Amount: taxAmount,
    Default_Tax_Option_Reference: { ID: [{ $attributes: { type: 'Tax_Option_ID' }, $value: 'ENTER_TAX_DUE' }] },
    ...(freightAmount ? { Freight_Amount: freightAmount } : {}),
    // An omitted Freight_Amount can leave the OCR value in place on update, so a clear sends 0.
    ...((clearsExistingFreight || freightCleared) && { Freight_Amount: 0 }),
    ...(currentInvoice.Other_Charges && { Other_Charges: currentInvoice.Other_Charges }),
    ...(currentInvoice.Discount_Amount_Override && { Discount_Amount_Override: currentInvoice.Discount_Amount_Override }),

    ...(currentInvoice['Ship-To_Address_Reference'] && { 'Ship-To_Address_Reference': currentInvoice['Ship-To_Address_Reference'] }),

    ...(currentInvoice.On_Hold !== undefined && { On_Hold: currentInvoice.On_Hold }),
    ...(currentInvoice.Prepaid !== undefined && { Prepaid: currentInvoice.Prepaid }),

    // Omit Currency_Rate_Data when Rate_Override is false — we never provide custom rates,
    // and sending this block causes Workday to validate Ledger_Currency against the company
    // setup, which fails for placeholder companies like Default_OCR_Company.
    ...(currentInvoice.Currency_Rate_Data?.Rate_Override === true && { Currency_Rate_Data: currentInvoice.Currency_Rate_Data }),

    ...(submittedConversationUrlField(options) && {
      Additional_Fields_Data_Reference: [{
        Configurable_Attribute_Reference: createReference('Configurable_Attribute_ID', ZENDESK_URL_ATTRIBUTE_ID),
        Attribute_Value: options.conversationUrl,
      }],
    }),

    // Workday lists attachments newest-first, so send them in reverse to show the vendor invoice first.
    ...(attachments?.length ? {
      Attachment_Data: [...attachments].reverse().map((file) => ({
        $attributes: { Content_Type: file.contentType, Filename: file.fileName },
        File_Content: file.base64Content,
      })),
    } : {}),

    ...((invoiceLines?.length || (invoiceHadExistingLines && invoiceLines)) && {
      Invoice_Line_Replacement_Data: Array.isArray(invoiceLines) ? applyShipToRetry(invoiceLines, options) : invoiceLines,
    }),

    ...((memo || currentInvoice.Memo) && { Memo: memo || currentInvoice.Memo }),

    ...(paymentTermsRef && { Payment_Terms_Reference: paymentTermsRef }),
    ...(() => {
      const { value } = resolveDueDateOverride(options);
      return value ? { Due_Date_Override: value } : {};
    })(),

    ...((assigneeWID && !omitAssigneeReference) || workQueueTags || notes) && {
      Work_Queue_Information_Data: {
        ...(assigneeWID && !omitAssigneeReference && {
          Assignee_Reference: createReference('WID', assigneeWID),
        }),
        ...(workQueueTags && (() => {
          const existingTags: WorkQueueTag[] = currentInvoice.Work_Queue_Information_Data?.Work_Queue_Tags_Reference ?? [];
          const existingWids = new Set(existingTags.flatMap(t => t.ID.map(id => id.$value)));
          const newTags = workQueueTags.filter(t => !existingWids.has(t.ID[0].$value));
          return { Work_Queue_Tags_Reference: [...existingTags, ...newTags] };
        })()),
        ...(notes && (() => {
          const existingNotes = currentInvoice.Work_Queue_Information_Data?.Work_Queue_Notes;
          const cleanedNotes = stripRichText(notes);
          const newNotes = existingNotes ? `${existingNotes}\n\nFINANCE AGENT:\n${cleanedNotes}` : `FINANCE AGENT:\n${cleanedNotes}`;
          return { Work_Queue_Notes: newNotes };
        })()),
      },
    },
  };
}

const MAX_SUPPLIER_INVOICE_SUBMIT_ATTEMPTS = 3;

export type SupplierInvoiceSubmitPriorFailure = {
  attempt: number;
  fallback?: string;
  message: string;
};

type SanitizedSoapError = Error & {
  priorFailures?: SupplierInvoiceSubmitPriorFailure[];
  Validation_Fault?: unknown;
  serializedError?: Record<string, unknown>;
};

interface SubmitSupplierInvoiceRequest {
  Submit_Supplier_Invoice_Request: {
    Supplier_Invoice_Reference?: {
      ID: Array<{ $attributes: { type: string }; $value: string }>;
    };
    Supplier_Invoice_Data: Record<string, unknown>;
  };
}

interface SubmitSupplierInvoiceAdjustmentRequest {
  Submit_Supplier_Invoice_Adjustment_Request: {
    Supplier_Invoice_Adjustment_Data: Record<string, unknown>;
  };
}

type SupplierInvoiceSubmitRequest = SubmitSupplierInvoiceRequest | SubmitSupplierInvoiceAdjustmentRequest;

interface ResourceManagementClient {
  Submit_Supplier_Invoice: (
    request: SubmitSupplierInvoiceRequest,
    callback: (err: unknown, result: unknown) => void
  ) => void;
  Submit_Supplier_Invoice_Adjustment: (
    request: SubmitSupplierInvoiceAdjustmentRequest,
    callback: (err: unknown, result: unknown) => void
  ) => void;
  Get_Supplier_Invoices?: (
    request: Record<string, unknown>,
    callback: (err: unknown, result: unknown) => void
  ) => void;
  lastRequest?: string;
  lastRequestHeaders?: Record<string, unknown>;
}

interface SubmitSupplierInvoiceWithRepairOptions {
  client: ResourceManagementClient;
  workdayConfig: WorkdayConfig;
  invoiceWorkdayID: string | undefined;
  currentInvoice: any;
  buildOptions: buildSubmitInvoiceDataOptions;
  buildNotes: (appliedFallbacks: AppliedFallback[], priorFailures: SupplierInvoiceSubmitPriorFailure[]) => string;
  operationName: string;
  submitLogMessage: string;
  requestDebugLabel?: string;
}

// Invoice-only header fields are renamed to their adjustment equivalents; the rest of the payload is shared.
function toSupplierInvoiceAdjustmentData(
  invoiceData: Record<string, unknown>,
  credit: CreditAdjustmentSubmission
): Record<string, unknown> {
  const { Invoice_Date, Invoice_Received_Date, Control_Amount_Total, Memo, Prepaid: _prepaid, ...shared } = invoiceData;
  return {
    ...shared,
    Increase_Liability: false,
    Adjustment_Reason_Reference: createReference('Adjustment_Reason_ID', credit.reasonId),
    ...(Invoice_Date ? { Adjustment_Date: Invoice_Date } : {}),
    ...(Invoice_Received_Date ? { Adjustment_Received_Date: Invoice_Received_Date } : {}),
    ...(Control_Amount_Total != null ? { Control_Total_Amount: Control_Amount_Total } : {}),
    ...(Memo ? { Document_Memo: Memo } : {}),
    ...(credit.original ? { Original_Invoice_Reference: createReference('WID', credit.original.workdayId) } : {}),
  };
}

// invoiceWorkdayID undefined => create a new Supplier Invoice; provided => update the existing one.
// A credit adjustment is only ever created, never updated.
function createSubmitSupplierInvoiceRequest(
  invoiceWorkdayID: string | undefined,
  invoiceData: Record<string, unknown>,
  credit?: CreditAdjustmentSubmission
): SupplierInvoiceSubmitRequest {
  if (credit) {
    return {
      Submit_Supplier_Invoice_Adjustment_Request: {
        Supplier_Invoice_Adjustment_Data: toSupplierInvoiceAdjustmentData(invoiceData, credit)
      }
    };
  }
  return {
    Submit_Supplier_Invoice_Request: {
      ...(invoiceWorkdayID && {
        Supplier_Invoice_Reference: {
          ID: [{ $attributes: { type: 'WID' }, $value: invoiceWorkdayID }]
        }
      }),
      Supplier_Invoice_Data: invoiceData
    }
  };
}

function serializeSubmitSupplierInvoiceRequest(request: SupplierInvoiceSubmitRequest): string {
  return JSON.stringify(request);
}

function soapFaultMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (!error || typeof error !== 'object') {
    return 'Workday SOAP error';
  }

  const soapError = error as {
    message?: string;
    faultstring?: string;
    faultString?: string;
    body?: unknown;
  };
  const fromFields = [soapError.message, soapError.faultstring, soapError.faultString]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  if (fromFields) {
    return fromFields.trim();
  }

  if (typeof soapError.body === 'string') {
    const faultstring = soapError.body.match(/<faultstring>([^<]*)<\/faultstring>/i)?.[1]?.trim();
    if (faultstring) return faultstring;
    const detailMessage = soapError.body.match(/<(?:\w+:)?Detail_Message>([^<]*)<\/(?:\w+:)?Detail_Message>/i)?.[1]?.trim();
    if (detailMessage) return detailMessage;
  }

  return 'Workday SOAP error';
}

export function summarizeSoapError(error: unknown): {
  name: string;
  message: string;
  statusCode?: number;
} {
  const soapError = error as {
    name?: string;
    response?: { statusCode?: number };
  };
  const humanMessage = humanWorkdayValidationMessage(error);

  return {
    name: soapError?.name ?? 'Error',
    message: humanMessage || soapFaultMessage(error),
    statusCode: soapError?.response?.statusCode
  };
}

function priorFailureMessage(error: unknown): string {
  return humanWorkdayValidationMessage(error);
}

function appendPriorFailure(
  priorFailures: SupplierInvoiceSubmitPriorFailure[],
  attemptNumber: number,
  error: unknown,
  appliedFallbacks: Array<{ label: string; dueToValidationError?: boolean }>
): void {
  const fallbackLabel = appliedFallbacks.find(fallback => fallback.dueToValidationError)?.label;
  priorFailures.push({
    attempt: attemptNumber,
    ...(fallbackLabel ? { fallback: fallbackLabel } : {}),
    message: priorFailureMessage(error),
  });
}

function snapshotSoapError(error: unknown): Record<string, unknown> {
  const soapError = error as {
    name?: string;
    message?: unknown;
    stack?: string;
    code?: unknown;
    statusCode?: number;
    $metadata?: unknown;
    response?: { statusCode?: number };
  };
  return {
    name: soapError?.name,
    message: typeof soapError?.message === 'string' ? soapError.message : String(error),
    stack: soapError?.stack,
    ...(soapError?.code !== undefined ? { code: soapError.code } : {}),
    ...(soapError?.statusCode !== undefined || soapError?.response?.statusCode !== undefined
      ? { statusCode: soapError.statusCode ?? soapError.response?.statusCode }
      : {}),
    ...(soapError?.$metadata !== undefined ? { $metadata: soapError.$metadata } : {}),
  };
}

function sanitizeSoapError(
  error: unknown,
  priorFailures?: SupplierInvoiceSubmitPriorFailure[]
): SanitizedSoapError {
  const summary = summarizeSoapError(error);
  const sanitizedError = new Error(summary.message) as SanitizedSoapError;
  sanitizedError.name = summary.name;
  const validationFault = getWorkdayValidationFault(error);
  if (validationFault !== undefined) {
    sanitizedError.Validation_Fault = validationFault;
  } else if (isWorkdayValidationError(error)) {
    sanitizedError.Validation_Fault = { Validation_Error: { Message: summary.message } };
  }
  if (priorFailures && priorFailures.length > 1) {
    sanitizedError.priorFailures = priorFailures;
  }
  sanitizedError.serializedError = {
    ...snapshotSoapError(error),
    ...(sanitizedError.priorFailures ? { priorFailures: sanitizedError.priorFailures } : {}),
  };
  return sanitizedError;
}

const SHIP_TO_LEARNING_DAYS = 30;
const SHIP_TO_LEARNING_PAGE_SIZE = 100;
const SHIP_TO_LEARNING_MAX_PAGES = 3;
const SHIP_TO_LEARNING_CACHE_MS = 10 * 60 * 1000;
const learnedShipToCache = new Map<string, { at: number; invoices: string[][] }>();

export function resetShipToStandInCache(): void {
  learnedShipToCache.clear();
}

function companyReferenceOf(options: buildSubmitInvoiceDataOptions): { type: string; value: string } | undefined {
  if (options.companyWID) return { type: options.companyReferenceType ?? 'WID', value: options.companyWID };
  const ids = ([] as any[]).concat(options.currentInvoice?.Company_Reference?.ID ?? []);
  const id = ids.find((candidate: any) => candidate?.$attributes?.type === 'WID') ?? ids[0];
  return id?.$value ? { type: id.$attributes?.type ?? 'WID', value: id.$value } : undefined;
}

function companyIdValues(options: buildSubmitInvoiceDataOptions): string[] {
  return ([] as any[]).concat(options.currentInvoice?.Company_Reference?.ID ?? [])
    .map((id: any) => id?.$value)
    .filter((value: unknown): value is string => typeof value === 'string' && value.length > 0);
}

/** The ship-to Address_IDs each recent, live invoice of the company carries on its lines (one set per invoice). */
async function recentCompanyShipToAddresses(
  client: ResourceManagementClient,
  company: { type: string; value: string }
): Promise<string[][]> {
  const cacheKey = `${company.type}:${company.value}`.toLowerCase();
  const cached = learnedShipToCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SHIP_TO_LEARNING_CACHE_MS) return cached.invoices;
  if (typeof client.Get_Supplier_Invoices !== 'function') return [];
  const since = new Date(Date.now() - SHIP_TO_LEARNING_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const invoices: string[][] = [];
  let totalPages = 1;
  for (let page = 1; page <= Math.min(totalPages, SHIP_TO_LEARNING_MAX_PAGES); page += 1) {
    const response = await new Promise<any>((resolve, reject) => {
      client.Get_Supplier_Invoices!({
        Get_Supplier_Invoices_Request: {
          Request_Criteria: {
            Company_Reference: [createReference(company.type, company.value)],
            Invoice_Date_On_or_After: since,
          },
          Response_Filter: { Page: page, Count: SHIP_TO_LEARNING_PAGE_SIZE },
          Response_Group: { Include_Reference: true, Include_Attachment_Data: false },
        },
      }, (err: unknown, result: unknown) => (err ? reject(err) : resolve(result)));
    });
    totalPages = relatedWorktagsTotalPages(response);
    for (const invoice of asArray(response?.Response_Data?.Supplier_Invoice)) {
      const data: any = asArray((invoice as any)?.Supplier_Invoice_Data)[0];
      if (!data || invoiceIsCanceledOrDenied(data)) continue;
      // The agent's own stand-in invoices must not vote for the address they borrowed.
      if (asArray(data.Work_Queue_Information_Data).some((info: any) => String(info?.Work_Queue_Notes ?? '').includes(SHIP_TO_STANDIN_NOTE_MARKER))) continue;
      const ids = asArray(data.Invoice_Line_Replacement_Data).flatMap((line: any) => shipToAddressIdsOf(line?.Ship_To_Address_Reference));
      if (ids.length) invoices.push(ids);
    }
  }
  learnedShipToCache.set(cacheKey, { at: Date.now(), invoices });
  return invoices;
}

/**
 * The stand-in ship-to for a company: the configured address first, otherwise the address its recent invoices use.
 * Never an address Workday rejected. A failed lookup is a miss, not an error: the invoice then fails with the
 * change-order message instead of a lookup failure.
 */
async function resolveShipToStandIn(
  client: ResourceManagementClient,
  options: buildSubmitInvoiceDataOptions,
  rejectedAddressIds: string[]
): Promise<ShipToStandInChoice | undefined> {
  const company = companyReferenceOf(options);
  const configuredMap = process.env[SHIP_TO_STANDIN_ENV];
  const companyKeys = [company?.value, ...companyIdValues(options)];
  const configured = configuredShipToStandIn(configuredMap, companyKeys, rejectedAddressIds);
  if (configured) return { addressId: configured, source: 'config' };
  if (configuredMap?.trim()) {
    debug(`${SHIP_TO_STANDIN_ENV} has no usable entry for company ${company?.value ?? '(unknown)'} (it is keyed by the company WID or Company_Reference_ID the invoice carries); falling back to recent invoices`);
  }
  if (!company) {
    debug('No stand-in ship-to address: the invoice has no company to look one up for');
    return undefined;
  }
  try {
    const learned = pickLearnedShipToStandIn(await recentCompanyShipToAddresses(client, company), rejectedAddressIds);
    if (learned) {
      debug(`Stand-in ship-to address ${learned.addressId} is on ${learned.invoiceCount} of ${learned.sampleSize} recent invoices of company ${company.value}`);
      return { addressId: learned.addressId, source: 'workday' };
    }
    debug(`No stand-in ship-to address: ${SHIP_TO_STANDIN_ENV} has none for company ${company.value} and its recent invoices show no standard ship-to`);
  } catch (error) {
    debug('Could not look up a stand-in ship-to address from recent invoices:', summarizeSoapError(error));
  }
  return undefined;
}

async function resolveShipToStandInForFault(
  client: ResourceManagementClient,
  options: buildSubmitInvoiceDataOptions,
  positions: number[]
): Promise<(ShipToStandInChoice & { rejectedAddressIds: string[] }) | undefined> {
  if (options.omitShipToAddress) return undefined;
  const rows = rejectedShipToRows(options, positions);
  if (rows.poLinked.length === 0) return undefined;
  const choice = await resolveShipToStandIn(client, options, rows.addressIds);
  return choice ? { ...choice, rejectedAddressIds: rows.addressIds } : undefined;
}

/**
 * Turns the final Ship To failure on PO-linked lines into the message AP needs: the PO's ship-to address must be
 * corrected with a change order. It only speaks for what ran: when no stand-in was looked up (the attempts ran out
 * first) or the failed payload has no PO-linked row, Workday's own text is kept. Rows are read from the payload that
 * failed, which is the one the fault's positions refer to.
 */
function shipToChangeOrderError(
  sanitized: SanitizedSoapError,
  error: unknown,
  validationError: string,
  failedOptions: buildSubmitInvoiceDataOptions,
  standInLookedUp: boolean
): SanitizedSoapError {
  if (!standInLookedUp && !failedOptions.shipToStandIn) return sanitized;
  const text = collectWorkdayValidationErrorText(error) || validationError;
  if (!isInvalidShipToAddressError(text)) return sanitized;
  const rows = rejectedShipToRows(failedOptions, invalidShipToAddressLinePositions(error));
  if (rows.poLinked.length === 0) return sanitized;
  sanitized.message = shipToChangeOrderMessage({
    rejectedAddressIds: rows.addressIds,
    standIn: failedOptions.shipToStandIn?.addressId,
    originalMessage: sanitized.message,
  });
  return sanitized;
}

function isAdjustmentRequest(request: SupplierInvoiceSubmitRequest): request is SubmitSupplierInvoiceAdjustmentRequest {
  return 'Submit_Supplier_Invoice_Adjustment_Request' in request;
}

function submitRequestHasAttachmentData(request: SupplierInvoiceSubmitRequest): boolean {
  return Boolean(isAdjustmentRequest(request)
    ? request.Submit_Supplier_Invoice_Adjustment_Request.Supplier_Invoice_Adjustment_Data.Attachment_Data
    : request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Attachment_Data);
}

function redactOutboundHttpHeaders(
  headers: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!headers) return undefined;

  return Object.fromEntries(Object.entries(headers).map(([key, value]) => {
    if (key.toLowerCase() !== 'authorization') return [key, value];
    const scheme = String(value ?? '').split(/\s+/)[0] || 'present';
    return [key, `${scheme} <redacted>`];
  }));
}

function extractSoapEnvelopeHeaderXml(envelopeXml: string | undefined): string | undefined {
  const match = envelopeXml?.match(/<(?:\w+:)?Header\b[^>]*>[\s\S]*?<\/(?:\w+:)?Header>/i);
  return match?.[0];
}

function logAttachmentSubmitDiagnostics(
  client: ResourceManagementClient,
  request: SupplierInvoiceSubmitRequest
): void {
  if (!submitRequestHasAttachmentData(request)) return;

  debug(
    'Submit_Supplier_Invoice outbound HTTP headers (attachment present)',
    redactOutboundHttpHeaders(client.lastRequestHeaders)
  );
  debug(
    'Submit_Supplier_Invoice SOAP envelope Header (attachment present)',
    extractSoapEnvelopeHeaderXml(client.lastRequest) ?? '<none>'
  );
}

async function submitSupplierInvoiceSoap(
  client: ResourceManagementClient,
  request: SupplierInvoiceSubmitRequest,
  submitLogMessage: string
): Promise<unknown> {
  const operation = isAdjustmentRequest(request) ? 'Submit_Supplier_Invoice_Adjustment' : 'Submit_Supplier_Invoice';
  return new Promise((resolve, reject) => {
    debug(submitLogMessage);
    const callback = (err: unknown, result: unknown) => {
      logAttachmentSubmitDiagnostics(client, request);
      debug(`${operation} request sent`, {
        requestBytes: Buffer.byteLength(client.lastRequest ?? '', 'utf8')
      });
      if (err) {
        debug(`Error from Workday SOAP (${operation})`, summarizeSoapError(err));
        return reject(err);
      }
      debug('Workday SOAP update response received');
      resolve(result);
    };
    if (isAdjustmentRequest(request)) client.Submit_Supplier_Invoice_Adjustment(request, callback);
    else client.Submit_Supplier_Invoice(request, callback);
  });
}

async function submitSupplierInvoiceWithRepair({
  client,
  workdayConfig,
  invoiceWorkdayID,
  buildOptions,
  buildNotes,
  operationName,
  submitLogMessage,
  requestDebugLabel,
}: SubmitSupplierInvoiceWithRepairOptions): Promise<{
  result: unknown;
  finalBuildOptions: buildSubmitInvoiceDataOptions;
  priorFailures: SupplierInvoiceSubmitPriorFailure[];
  validationTriggeredFields: Set<FallbackField>;
}> {
  const invoiceLabel = invoiceWorkdayID ?? '(new invoice)';
  const relatedLines = linesWithRelatedLob(buildOptions);
  let attemptBuildOptions = await ensureOrgWorktagKinds(relatedLines
    ? { ...buildOptions, finalLines: relatedLines }
    : { ...buildOptions });
  const failedRequestFingerprints = new Set<string>();
  const validationTriggeredFields = new Set<FallbackField>();
  const priorFailures: SupplierInvoiceSubmitPriorFailure[] = [];

  let shipToStandInLookedUp = false;
  const failWith = (error: unknown, validationError: string, failedOptions: buildSubmitInvoiceDataOptions): Error =>
    shipToChangeOrderError(sanitizeSoapError(error, priorFailures), error, validationError, failedOptions, shipToStandInLookedUp);

  let lastLoggedLines: { lines: string; attempt: number } | undefined;
  for (let attemptNumber = 1; attemptNumber <= MAX_SUPPLIER_INVOICE_SUBMIT_ATTEMPTS; attemptNumber += 1) {
    // One resolution per attempt, so the note's amount check describes exactly the payload sent.
    const submittedCharges = resolveSubmittedCharges(attemptBuildOptions);
    if (attemptBuildOptions.requireTotalCents != null) {
      const controlCents = Math.round((soapAmount(submittedCharges.controlAmountTotal) ?? Number.NaN) * 100);
      if (controlCents !== attemptBuildOptions.requireTotalCents || submittedCharges.reconciliations.some(reconciliation => reconciliation.unreconciled)) {
        throw new Error(`The invoice lines, freight and tax of attempt ${attemptNumber} do not add up to the $${(attemptBuildOptions.requireTotalCents / 100).toFixed(2)} this statement bills; no invoice was created, so enter this statement manually`);
      }
    }
    const appliedFallbacks = getAppliedFallbacks(attemptBuildOptions, submittedCharges).map(f =>
      validationTriggeredFields.has(f.field) ? { ...f, dueToValidationError: true as const } : f
    );
    const optionsWithNotes = { ...attemptBuildOptions, notes: buildNotes(appliedFallbacks, [...priorFailures]) };
    const diagnostics: SubmitInvoiceDataDiagnostics = { droppedWorktags: [], droppedTags: [] };
    const invoiceData = buildSubmitInvoiceData(optionsWithNotes, diagnostics, submittedCharges) as Record<string, unknown>;
    const request = createSubmitSupplierInvoiceRequest(invoiceWorkdayID, invoiceData, attemptBuildOptions.creditAdjustment);

    if (diagnostics.droppedWorktags.length) {
      debug(`Dropped duplicate worktag types before submitting invoice ${invoiceLabel}: ${JSON.stringify(diagnostics.droppedWorktags)}`);
    }
    if (requestDebugLabel) {
      debug(requestDebugLabel, JSON.stringify(request, null, 2));
    }
    const submittedLines = JSON.stringify(summarizeSubmittedLines(invoiceData));
    if (submittedLines === lastLoggedLines?.lines) {
      debug(`Submitted lines for invoice ${invoiceLabel} (attempt ${attemptNumber}): unchanged from attempt ${lastLoggedLines.attempt}`);
    } else {
      debug(`Submitted lines for invoice ${invoiceLabel} (attempt ${attemptNumber}): ${submittedLines}`);
      lastLoggedLines = { lines: submittedLines, attempt: attemptNumber };
    }

    try {
      const result = await submitSupplierInvoiceSoap(client, request, submitLogMessage);
      return { result, finalBuildOptions: attemptBuildOptions, priorFailures, validationTriggeredFields };
    } catch (error) {
      if (!isWorkdayValidationError(error)) {
        appendPriorFailure(priorFailures, attemptNumber, error, appliedFallbacks);
        throw sanitizeSoapError(error, priorFailures);
      }

      const validationError = summarizeValidationError(error);
      appendPriorFailure(priorFailures, attemptNumber, error, appliedFallbacks);
      if (isLineOfBusinessRelatedWorktagError(error) || isLineOfBusinessRelatedWorktagError(validationError)) {
        attemptBuildOptions = await ensureRelatedLobByCostCenter(workdayConfig, attemptBuildOptions);
      }
      const validationFallbackField = await getValidationFallbackField(error, validationError, attemptBuildOptions);
      failedRequestFingerprints.add(serializeSubmitSupplierInvoiceRequest(request));
      const appliedFallbacksForField = validationFallbackField
        ? appliedFallbacks.filter(fallback => fallback.field === validationFallbackField)
        : [];

      if (appliedFallbacksForField.length > 0) {
        debug(
          `Validation fault occurred after applying fallback/default value for invoice ${invoiceLabel}; skipping repair retries`,
          { operationName, appliedFallbacks: appliedFallbacksForField.map(fallback => fallback.label), validationError }
        );
        throw failWith(error, validationError, attemptBuildOptions);
      }

      if (attemptNumber === MAX_SUPPLIER_INVOICE_SUBMIT_ATTEMPTS) {
        throw failWith(error, validationError, attemptBuildOptions);
      }

      if (validationFallbackField === 'shipToAddress') shipToStandInLookedUp = true;
      const shipToStandIn = validationFallbackField === 'shipToAddress'
        ? await resolveShipToStandInForFault(client, attemptBuildOptions, invalidShipToAddressLinePositions(error))
        : undefined;
      const fallbackRetry = validationFallbackField
        ? getFallbackRetryBuildOptions(attemptBuildOptions, validationFallbackField, {
          paymentSchedules: isPaymentSchedulesOverrideError(error) || isPaymentSchedulesOverrideError(validationError),
          validation: error,
          shipToStandIn,
        })
        : undefined;
      if (!fallbackRetry) {
        debug(
          `Validation fault did not match a configured fallback/default retry for invoice ${invoiceLabel}; skipping repair retries`,
          { operationName, appliedFallbacks: appliedFallbacks.map(fallback => fallback.label), validationError }
        );
        throw failWith(error, validationError, attemptBuildOptions);
      }

      const nextBuildOptions = fallbackRetry.buildOptions;
      const nextInvoiceData = buildSubmitInvoiceData(nextBuildOptions) as Record<string, unknown>;
      const nextRequest = createSubmitSupplierInvoiceRequest(invoiceWorkdayID, nextInvoiceData, nextBuildOptions.creditAdjustment);
      const nextRequestFingerprint = serializeSubmitSupplierInvoiceRequest(nextRequest);

      if (failedRequestFingerprints.has(nextRequestFingerprint)) {
        debug(
          `Fallback/default retry repeated a previously failed payload for invoice ${invoiceLabel}; skipping repair retries`,
          { operationName, fallbackLabel: fallbackRetry.fallbackLabel, validationError }
        );
        throw failWith(error, validationError, attemptBuildOptions);
      }

      attemptBuildOptions = nextBuildOptions;
      validationTriggeredFields.add(validationFallbackField!);
      debug(
        `Retrying Supplier Invoice submit (${attemptNumber + 1}/${MAX_SUPPLIER_INVOICE_SUBMIT_ATTEMPTS}) with ${fallbackRetry.fallbackLabel}`,
        { operationName, validationError }
      );
    }
  }

  const exceeded = new Error(`Exceeded retry loop while submitting supplier invoice ${invoiceLabel}`) as SanitizedSoapError;
  if (priorFailures.length > 1) {
    exceeded.priorFailures = priorFailures;
  }
  exceeded.serializedError = {
    ...snapshotSoapError(exceeded),
    ...(exceeded.priorFailures ? { priorFailures: exceeded.priorFailures } : {}),
  };
  throw exceeded;
}


function createWorkQueueTag(tagId: string): WorkQueueTag {
  return {
    ID: [{ $attributes: { type: 'Work_Queue_Tag_ID' }, $value: tagId }]
  };
}

// Added only when the documents print bank details and the tag's reference ID is configured: Workday fails the write on an unknown tag ID.
function bankingInfoWorkQueueTags(bankingInfoIncluded: boolean | undefined): WorkQueueTag[] {
  const tagID = process.env.WORKDAY_BANKING_INFO_TAG_REF_ID?.trim();
  if (!bankingInfoIncluded || !tagID) return [];
  debug(`Adding banking-info work queue tag: ${tagID}`);
  return [createWorkQueueTag(tagID)];
}

export async function getSupplierInvoiceWithAttachments(
  context: { workdayConfig: WorkdayConfig; s3Config: { bucketName: string } },
  workdayID: string
): Promise<{
  invoice: WorkdayInvoice;
  presignedAttachments: PresignedAttachment[];
}> {
  debug('Creating Workday SOAP client for invoice retrieval');
  debug(`WorkdayID: ${workdayID}`);
  debug(`Domain: ${context.workdayConfig.domain}`);
  debug(`Tenant: ${context.workdayConfig.tenant}`);

  const client = await buildResourceManagementClient(context);

  const soapResponse = await new Promise<SupplierInvoiceSoapResponse>((resolve, reject) => {
    const request = {
      Get_Supplier_Invoices_Request: {
        Request_References: {
          Supplier_Invoice_Reference: {
            ID: [{ $attributes: { type: 'WID' }, $value: workdayID }]
          }
        },
        Response_Group: {
          Include_Reference: true,
          Include_Attachment_Data: true
        }
      }
    };

    debug('Requesting Supplier Invoice with attachments from Workday');
    client.Get_Supplier_Invoices(request, (err: any, result: any) => {
      if (err) {
        debug('Error from Workday SOAP (Get_Supplier_Invoices):', summarizeSoapError(err));
        return reject(err);
      }
      debug('Workday SOAP response received');
      debug('Full SOAP response:', JSON.stringify(result, null, 2));
      resolve(result);
    });
  });

  // Extract invoice data
  const supplierInvoiceArray = soapResponse?.Response_Data?.Supplier_Invoice;

  if (!supplierInvoiceArray || !Array.isArray(supplierInvoiceArray) || supplierInvoiceArray.length === 0) {
    throw new Error(`No invoice found for workdayID: ${workdayID}`);
  }

  const supplierInvoice = supplierInvoiceArray[0];

  const invoiceDataArray = supplierInvoice?.Supplier_Invoice_Data;
  const invoice = (Array.isArray(invoiceDataArray) && invoiceDataArray.length > 0)
    ? invoiceDataArray[0]
    : {};

  debug('Invoice data from SOAP', invoice);

  // Process attachments: upload them to S3 and preserve metadata for AI inputs
  const processedAttachments: PresignedAttachment[] = [];
  const attachmentData = invoice.Attachment_Data;

  if (attachmentData) {
    // Handle both single attachment object and array of attachments
    const attachments = Array.isArray(attachmentData) ? attachmentData : [attachmentData];

    for (let i = 0; i < attachments.length; i++) {
      const attachment = attachments[i];
      try {
        // Convert base64 content to buffer
        const buffer = Buffer.from(attachment.File_Content || '', 'base64');
        const contentType = attachment.$attributes?.Content_Type || 'application/octet-stream';
        const fileName = attachment.$attributes?.Filename || `attachment-${i}`;

        const downloadedAttachment: DownloadedAttachment = {
          id: `${workdayID}-${i}`,
          fileName: fileName,
          contentType: contentType,
          buffer: buffer,
          size: buffer.length
        };

        const { uploadAttachmentToS3 } = await import('./s3.js');
        const presignedAttachment = await uploadAttachmentToS3(context.s3Config, downloadedAttachment, workdayID);

        processedAttachments.push({
          id: presignedAttachment.id,
          fileName: fileName,
          contentType: contentType,
          presignedUrl: presignedAttachment.presignedUrl,
          expiresAt: presignedAttachment.expiresAt,
          s3Key: presignedAttachment.s3Key,
          buffer: buffer
        });

      } catch (attachmentError) {
        debug(`Error processing attachment ${attachment.$attributes?.Filename}:`, attachmentError);
        // Continue with other attachments even if one fails
      }
    }

    // Consolidated attachment processing log with presigned URLs
    const attachmentSummary = processedAttachments.map(att => ({
      fileName: att.fileName,
      contentType: att.contentType,
      presignedUrl: att.presignedUrl
    }));

    debug(`Processed ${processedAttachments.length} attachments:`, attachmentSummary);
  } else {
    debug('No attachments found for this invoice');
  }

  return {
    invoice,
    presignedAttachments: processedAttachments
  };
}

// Get an invoice without attachments (just for testing/simple queries)
export async function getSupplierInvoice(
  context: { workdayConfig: WorkdayConfig },
  workdayID: string
): Promise<any> {
  debug('Fetching Supplier Invoice via SOAP (without attachments)');
  debug(`WorkdayID: ${workdayID}`);

  const client = await buildResourceManagementClient(context);

  const soapResponse = await new Promise<SupplierInvoiceSoapResponse>((resolve, reject) => {
    const request = {
      Get_Supplier_Invoices_Request: {
        Request_References: {
          Supplier_Invoice_Reference: {
            ID: [{ $attributes: { type: 'WID' }, $value: workdayID }]
          }
        },
        Response_Group: {
          Include_Reference: true,
          Include_Attachment_Data: false
        }
      }
    };

    debug('Requesting Supplier Invoice from Workday');
    client.Get_Supplier_Invoices(request, (err: any, result: any) => {
      if (err) {
        debug('Error from Workday SOAP (Get_Supplier_Invoices):', summarizeSoapError(err));
        return reject(err);
      }
      debug('Workday SOAP response received');
      resolve(result);
    });
  });

  const supplierInvoiceRaw = soapResponse?.Response_Data?.Supplier_Invoice;

  if (!supplierInvoiceRaw) {
    throw new Error(`No invoice found for workdayID: ${workdayID}`);
  }

  const supplierInvoice = Array.isArray(supplierInvoiceRaw)
    ? supplierInvoiceRaw[0]
    : supplierInvoiceRaw;

  const invoiceDataRaw = supplierInvoice?.Supplier_Invoice_Data;

  const invoice = Array.isArray(invoiceDataRaw)
    ? (invoiceDataRaw.length > 0 ? invoiceDataRaw[0] : {})
    : (invoiceDataRaw || {});

  debug('Invoice data from SOAP', invoice);

  return invoice;
}

const EARLIER_INVOICE_PAGE_SIZE = 100;
const EARLIER_INVOICE_MAX_PAGES = 10;
const NOT_A_BILL_STATUS = /cancel|denied|rescind/i;
const MISSING_REFERENCE_FAULT = /invalid id value|not a valid id value/i;

/**
 * The invoice numbers (SUPIN) of the supplier's invoices in a Get_Supplier_Invoices response whose Control_Amount_Total
 * is exactly `totalCents`, leaving out canceled, denied, or rescinded invoices, the invoices in `excludeWids`, and
 * any invoice that carries the supplier invoice number of the bill being processed (an earlier run of that same bill).
 */
export function supplierInvoiceNumbersWithTotal(
  response: any,
  totalCents: number,
  exclude: { wids?: string[]; suppliersInvoiceNumber?: string } = {}
): string[] {
  const sameNumber = (value: unknown) => exclude.suppliersInvoiceNumber != null
    && String(value ?? '').trim().toLowerCase() === exclude.suppliersInvoiceNumber.trim().toLowerCase();
  const numbers: string[] = [];
  for (const entry of ([] as any[]).concat(response?.Response_Data?.Supplier_Invoice ?? [])) {
    const data = ([] as any[]).concat(entry?.Supplier_Invoice_Data ?? [])[0];
    if (!data) continue;
    const total = parseExtractedAmount(String(data.Control_Amount_Total ?? ''));
    if (total == null || Math.round(total * 100) !== totalCents) continue;
    if (extractIdsByType(entry.Supplier_Invoice_Reference, 'WID').some(wid => exclude.wids?.includes(wid))) continue;
    if (exclude.suppliersInvoiceNumber && sameNumber(data.Suppliers_Invoice_Number)) continue;
    if (data.Invoice_Cancel_Reason_Reference) continue;
    const status = parseStatusReference(data.Invoice_Document_Status_Reference, 'Document_Status_ID');
    if (NOT_A_BILL_STATUS.test(`${status?.id ?? ''} ${status?.descriptor ?? ''}`)) continue;
    const number = readInvoiceNumber(data);
    if (number) numbers.push(number);
  }
  return numbers;
}

/**
 * Looks for the supplier's earlier invoices whose total is `totalCents`, dated `onOrAfter` to `onOrBefore`
 * (YYYY-MM-DD): the bill a statement's previous balance should already be on. Read-only; stops at the first page
 * that has a match, because one lead is enough for the note.
 */
export async function findSupplierInvoiceNumbersByTotal(
  context: { workdayConfig: WorkdayConfig },
  options: { supplierWID: string; totalCents: number; onOrAfter: string; onOrBefore: string; excludeWids?: string[]; excludeSuppliersInvoiceNumber?: string }
): Promise<string[]> {
  const client = await buildResourceManagementClient(context);
  const numbers: string[] = [];
  let totalPages = 1;
  for (let page = 1; page <= Math.min(totalPages, EARLIER_INVOICE_MAX_PAGES); page++) {
    const response = await new Promise<any>((resolve, reject) => {
      client.Get_Supplier_Invoices({
        Get_Supplier_Invoices_Request: {
          Request_Criteria: {
            Supplier_Reference: [createReference('WID', options.supplierWID)],
            Invoice_Date_On_or_After: options.onOrAfter,
            Invoice_Date_On_or_Before: options.onOrBefore,
          },
          Response_Filter: { Page: page, Count: EARLIER_INVOICE_PAGE_SIZE },
          Response_Group: { Include_Reference: true, Include_Attachment_Data: false },
        },
      }, (err: any, result: any) => {
        if (err) {
          debug('Error from Workday SOAP (Get_Supplier_Invoices):', summarizeSoapError(err));
          return reject(err);
        }
        resolve(result);
      });
    });
    totalPages = relatedWorktagsTotalPages(response);
    numbers.push(...supplierInvoiceNumbersWithTotal(response, options.totalCents, {
      wids: options.excludeWids,
      suppliersInvoiceNumber: options.excludeSuppliersInvoiceNumber,
    }));
    if (numbers.length) break;
  }
  return numbers;
}

const ORIGINAL_INVOICE_SUPIN = /^SUPIN-\d{4,}$/;

function isSoapTrueLike(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function invoiceIsCanceledOrDenied(data: any): boolean {
  if (data?.Invoice_Cancel_Reason_Reference) return true;
  const status = parseStatusReference(data?.Invoice_Document_Status_Reference, 'Document_Status_ID');
  return NOT_A_BILL_STATUS.test(`${status?.id ?? ''} ${status?.descriptor ?? ''}`);
}

function originalInvoiceLink(workdayId: string, data: any, fallbackNumber?: string): OriginalInvoiceLink {
  const suppliersNumber = typeof data?.Suppliers_Invoice_Number === 'string' ? data.Suppliers_Invoice_Number.trim() : '';
  return {
    workdayId,
    invoiceNumber: readInvoiceNumber(data) ?? fallbackNumber,
    ...(suppliersNumber ? { suppliersInvoiceNumber: suppliersNumber } : {}),
  };
}

/**
 * Finds the invoice a credit memo names, for the same supplier. A SUPIN is read from Workday by invoice number; a
 * supplier invoice number is matched across the supplier's invoices. Only one live, same-supplier invoice is a match.
 * A Workday error propagates so the run does not book an unlinked credit it could have linked.
 */
export async function lookupOriginalInvoice(
  context: { workdayConfig: WorkdayConfig },
  options: { supplierWID: string; candidate: OriginalInvoiceCandidate }
): Promise<OriginalInvoiceLookup> {
  const { supplierWID, candidate } = options;
  if (candidate.kind === 'supin') {
    if (!ORIGINAL_INVOICE_SUPIN.test(candidate.value)) return { status: 'not_found' };
    const result = await executeWorkdayQuery(
      context.workdayConfig,
      `SELECT workdayID, invoiceNumber, isCanceled
       FROM supplierInvoices (dataSourceFilter = supplierInvoicesFilter)
       WHERE invoiceNumber = '${candidate.value.replace(/'/g, "''")}'`
    );
    const rows = ((result.data ?? []) as Array<Record<string, unknown>>)
      .filter(row => typeof row.workdayID === 'string' && !isSoapTrueLike(row.isCanceled));
    if (rows.length === 0) return { status: 'not_found' };
    if (rows.length > 1) return { status: 'ambiguous' };
    const workdayId = String(rows[0].workdayID);
    const data = await getSupplierInvoice(context, workdayId);
    if (invoiceIsCanceledOrDenied(data)) return { status: 'not_found' };
    if (!extractIdsByType(data?.Supplier_Reference, 'WID').includes(supplierWID)) return { status: 'other_supplier' };
    return { status: 'found', original: originalInvoiceLink(workdayId, data, candidate.value) };
  }

  const client = await buildResourceManagementClient(context);
  const wanted = candidate.value.trim().toLowerCase();
  const matches = new Map<string, OriginalInvoiceLink>();
  let totalPages = 1;
  for (let page = 1; page <= Math.min(totalPages, EARLIER_INVOICE_MAX_PAGES); page++) {
    const response = await new Promise<any>((resolve, reject) => {
      client.Get_Supplier_Invoices({
        Get_Supplier_Invoices_Request: {
          Request_Criteria: { Supplier_Reference: [createReference('WID', supplierWID)] },
          Response_Filter: { Page: page, Count: EARLIER_INVOICE_PAGE_SIZE },
          Response_Group: { Include_Reference: true, Include_Attachment_Data: false },
        },
      }, (err: any, result: any) => {
        if (err) {
          debug('Error from Workday SOAP (Get_Supplier_Invoices):', summarizeSoapError(err));
          return reject(err);
        }
        resolve(result);
      });
    });
    totalPages = relatedWorktagsTotalPages(response);
    for (const entry of ([] as any[]).concat(response?.Response_Data?.Supplier_Invoice ?? [])) {
      const data = ([] as any[]).concat(entry?.Supplier_Invoice_Data ?? [])[0];
      if (!data || String(data.Suppliers_Invoice_Number ?? '').trim().toLowerCase() !== wanted) continue;
      if (invoiceIsCanceledOrDenied(data)) continue;
      const workdayId = extractIdsByType(entry.Supplier_Invoice_Reference, 'WID')[0];
      if (workdayId) matches.set(workdayId, originalInvoiceLink(workdayId, data));
    }
  }
  if (matches.size > 1) return { status: 'ambiguous' };
  // A match in the pages read does not prove it is the only one when the supplier has more pages than were read.
  if (totalPages > EARLIER_INVOICE_MAX_PAGES) return { status: 'incomplete' };
  const [match] = [...matches.values()];
  return match ? { status: 'found', original: match } : { status: 'not_found' };
}

class AdjustmentReadError extends Error {
  constructor(message: string, readonly missingReference: boolean) {
    super(message);
    this.name = 'AdjustmentReadError';
  }
}

async function readSupplierInvoiceAdjustment(
  context: { workdayConfig: WorkdayConfig },
  workdayID: string
): Promise<any | undefined> {
  const client = await buildResourceManagementClient(context);
  const response = await new Promise<any>((resolve, reject) => {
    client.Get_Supplier_Invoice_Adjustments({
      Get_Supplier_Invoice_Adjustments_Request: {
        Request_References: {
          Supplier_Invoice_Adjustment_Reference: [createReference('WID', workdayID)],
        },
        Response_Group: { Include_Reference: true, Include_Attachment_Data: false },
      },
    }, (err: any, result: any) => {
      if (err) {
        const summary = summarizeSoapError(err);
        debug('Error from Workday SOAP (Get_Supplier_Invoice_Adjustments):', summary);
        // The raw SOAP error can carry the bearer token in its request headers, so callers get a summary only.
        return reject(new AdjustmentReadError(
          summary.message,
          isWorkdayValidationError(err) && MISSING_REFERENCE_FAULT.test(summarizeValidationError(err))
        ));
      }
      resolve(result);
    });
  });
  const entry = ([] as any[]).concat(response?.Response_Data?.Supplier_Invoice_Adjustment ?? [])[0];
  return ([] as any[]).concat(entry?.Supplier_Invoice_Adjustment_Data ?? [])[0];
}

function readAdjustmentNumber(adjustment: any): string | undefined {
  const number = adjustment?.Invoice_Number ?? adjustment?.Supplier_Invoice_Adjustment_ID;
  return typeof number === 'string' && number ? number : undefined;
}

export interface SupplierInvoiceAdjustmentStatus {
  found: boolean;
  isCanceled: boolean;
  status?: string;
  adjustmentNumber?: string;
}

/** Whether a Supplier Invoice Adjustment this agent created still exists and is not canceled (a canceled one is not a duplicate). */
export async function getSupplierInvoiceAdjustmentStatus(
  context: { workdayConfig: WorkdayConfig },
  workdayID: string
): Promise<SupplierInvoiceAdjustmentStatus> {
  if (!WORKDAY_WID_PATTERN.test(workdayID)) {
    throw new Error(`Invalid adjustment Workday ID for status lookup: ${workdayID}`);
  }
  let adjustment: any;
  try {
    adjustment = await readSupplierInvoiceAdjustment(context, workdayID);
  } catch (error) {
    // Only a fault that says the ID is not an adjustment means it is gone; any other fault is not proof of that.
    if (error instanceof AdjustmentReadError && error.missingReference) {
      return { found: false, isCanceled: false };
    }
    throw error;
  }
  if (!adjustment) return { found: false, isCanceled: false };
  const status = parseStatusReference(adjustment.Invoice_Document_Status_Reference, 'Document_Status_ID');
  const statusText = status?.descriptor ?? status?.id;
  const isCanceled = Boolean(adjustment.Invoice_Cancel_Reason_Reference) || /cancel/i.test(`${status?.id ?? ''} ${status?.descriptor ?? ''}`);
  const adjustmentNumber = readAdjustmentNumber(adjustment);
  return {
    found: true,
    isCanceled,
    ...(statusText ? { status: statusText } : {}),
    ...(adjustmentNumber ? { adjustmentNumber } : {}),
  };
}

export interface SupplierInvoiceEditability {
  found: boolean;
  editable: boolean;
  status?: string;
  isCanceled?: boolean;
  isPaid?: boolean;
  isPartiallyPaid?: boolean;
}

const WORKDAY_WID_PATTERN = /^[0-9a-f]{32}$/i;

/** Mirrors the enrich-invoice editability guards so resends only touch Draft, unpaid, uncancelled invoices. */
export async function getSupplierInvoiceEditability(
  context: { workdayConfig: WorkdayConfig },
  invoiceWorkdayID: string
): Promise<SupplierInvoiceEditability> {
  if (!WORKDAY_WID_PATTERN.test(invoiceWorkdayID)) {
    throw new Error(`Invalid invoice Workday ID for status lookup: ${invoiceWorkdayID}`);
  }
  const result = await executeWorkdayQuery(
    context.workdayConfig,
    `SELECT workdayID, invoiceStatusAsText, isCanceled, invoiceIsPaid, invoiceIsPartiallyPaid
     FROM supplierInvoices (dataSourceFilter = supplierInvoicesFilter)
     WHERE workdayID = '${invoiceWorkdayID}'`
  );
  const row = (result.data as Array<Record<string, unknown>> | undefined)?.[0];
  if (!row) return { found: false, editable: false };
  // Only an explicit false counts as "not canceled/paid"; missing or unexpected encodings fail closed.
  const isExplicitlyFalse = (value: unknown) => value === false || value === 'false' || value === 0 || value === '0';
  const isTrue = (value: unknown) => value === true || value === 'true' || value === 1 || value === '1';
  const status = typeof row.invoiceStatusAsText === 'string' ? row.invoiceStatusAsText : undefined;
  const isCanceled = isTrue(row.isCanceled);
  const isPaid = isTrue(row.invoiceIsPaid);
  const isPartiallyPaid = isTrue(row.invoiceIsPartiallyPaid);
  return {
    found: true,
    editable: status === 'Draft'
      && isExplicitlyFalse(row.isCanceled)
      && isExplicitlyFalse(row.invoiceIsPaid)
      && isExplicitlyFalse(row.invoiceIsPartiallyPaid),
    ...(status ? { status } : {}),
    isCanceled,
    isPaid,
    isPartiallyPaid,
  };
}

/**
 * The supplier a saved supplier invoice is booked on, read from Workday: its WID, or undefined when the invoice or its
 * supplier cannot be read. Used for registry rows saved before the booked supplier was recorded.
 */
export async function getSupplierInvoiceSupplierWid(
  context: { workdayConfig: WorkdayConfig },
  invoiceWorkdayID: string
): Promise<string | undefined> {
  if (!WORKDAY_WID_PATTERN.test(invoiceWorkdayID)) return undefined;
  const data = await getSupplierInvoice(context, invoiceWorkdayID);
  return extractIdsByType(data?.Supplier_Reference, 'WID')[0];
}

export interface InboundEmailData {
  emailFrom?: string;
  subject?: string;
  plainTextBody?: string;
}

export async function getInboundEmailsForOCRInvoices(
  config: WorkdayConfig
): Promise<Map<string, InboundEmailData>> {
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const toSecond = tomorrow.toISOString().split('T')[0];
  const fromSecond = ninetyDaysAgo.toISOString().split('T')[0];

  const query = `
    SELECT emailFrom, subject, plainTextBody, supplierInvoices
    FROM inboundEmailInDateRange(dataSourceFilter = inboundEmailDateRangeFilterOCR, fromSecond = "${fromSecond}", toSecond = "${toSecond}")
    WHERE hasSupplierInvoice = true
  `;

  debug('Fetching inbound emails for OCR invoices');
  const result = await executeWorkdayQuery(config, query);

  debug(`Email query returned ${result.data?.length || 0} rows`);

  const emailMap = new Map<string, InboundEmailData>();

  if (result.data && Array.isArray(result.data)) {
    for (const row of result.data as any[]) {
      const emailData: InboundEmailData = {
        emailFrom: row.emailFrom,
        subject: row.subject,
        plainTextBody: row.plainTextBody,
      };

      debug('Email row:', {
        emailFrom: row.emailFrom,
        subject: row.subject,
        plainTextBodyLength: row.plainTextBody?.length || 0,
        supplierInvoices: row.supplierInvoices,
      });

      const invoices = row.supplierInvoices;
      if (Array.isArray(invoices)) {
        for (const inv of invoices) {
          debug(`Mapping invoice ID ${inv.id} (descriptor: ${inv.descriptor}) to email`);
          emailMap.set(inv.id, emailData);
        }
      } else if (invoices?.id) {
        debug(`Mapping invoice ID ${invoices.id} (descriptor: ${invoices.descriptor}) to email`);
        emailMap.set(invoices.id, emailData);
      }
    }
  }

  debug(`Built email map with ${emailMap.size} invoice-to-email mappings`);
  return emailMap;
}

export async function getWorkQueueTagWIDs(
  context: { workdayConfig: WorkdayConfig },
  tagReferenceIDs: string[]
): Promise<string[]> {
  debug('Fetching work queue tag WIDs for reference IDs:', tagReferenceIDs);

  const client = await buildResourceManagementClient(context);

  const response = await new Promise<any>((resolve, reject) => {
    const request = {
      Get_Supplier_Invoice_Work_Queue_Tags_Request: {
        Request_References: {
          Supplier_Invoice_Work_Queue_Tag_Reference: tagReferenceIDs.map(tagReferenceID => ({
            ID: [{ $attributes: { type: 'Work_Queue_Tag_ID' }, $value: tagReferenceID }]
          }))
        },
        Response_Group: {
          Include_Reference: true
        }
      }
    };

    debug('Requesting work queue tags from Workday');
    client.Get_Supplier_Invoice_Work_Queue_Tags(request, (err: any, result: any) => {
      if (err) {
        debug('Error from Workday SOAP (Get_Supplier_Invoice_Work_Queue_Tags):', summarizeSoapError(err));
        return reject(err);
      }
      debug('Workday SOAP response received for work queue tags');
      resolve(result);
    });
  });

  const tags = response?.Response_Data?.Supplier_Invoice_Work_Queue_Tag;
  if (!tags || !Array.isArray(tags)) {
    throw new Error(`No work queue tags found for reference IDs: ${tagReferenceIDs.join(', ')}`);
  }

  const wids: string[] = [];
  for (const tag of tags) {
    const reference = tag?.Supplier_Invoice_Work_Queue_Tag_Reference;
    const ids = reference?.ID;
    if (Array.isArray(ids)) {
      const widEntry = ids.find((id: any) => id.$attributes?.type === 'WID');
      if (widEntry?.$value) {
        wids.push(widEntry.$value);
      }
    }
  }

  debug('Resolved work queue tag WIDs:', wids);
  return wids;
}

export interface SubmitSupplierInvoiceUpdateParams {
  invoiceWorkdayID: string;
  supplierWID?: string;
  currencyWID?: string;
  currencyFallbackLabel?: string;
  buildNotes: (appliedFallbacks: AppliedFallback[], priorFailures: SupplierInvoiceSubmitPriorFailure[]) => string;
  memo?: string;
  invoiceDate?: string;
  dueDate?: string;
  companyWID?: string;
  companyReferenceType?: string;
  extractedAmountDue?: string;
  suppliersInvoiceNumber?: string;
  extractedFreightAmount?: string;
  freightAsLines?: boolean;
  extractedTaxAmount?: string;
  freightCleared?: boolean;
  taxCleared?: boolean;
  /** Cents of the supplier's own summary that no row itemizes and the agent left off; the amount check points at it. */
  unitemizedSummaryCents?: number;
  finalLines?: FinalInvoiceLine[];
  invoiceLineQuantityDisplayed?: boolean;
  relatedLobByCostCenter?: Map<string, RelatedLob>;
  resolveCostCenterWorkdayIds?: (costCenterIds: string[]) => Promise<Map<string, string>>;
  resolveOrgWorktagKinds?: (ids: string[]) => Promise<Map<string, OrgWorktagKind>>;
  paymentTermsId?: string;
  omitPurchaseOrderLineReference?: boolean;
  attachments?: Array<{ fileName: string; contentType: string; base64Content: string }>;
  /** The documents print supplier bank details; adds the banking-info work queue tag when one is configured. */
  bankingInfoIncluded?: boolean;
}

export async function submitSupplierInvoiceUpdate(
  context: { workdayConfig: WorkdayConfig },
  {
    invoiceWorkdayID,
    supplierWID,
    currencyWID,
    currencyFallbackLabel,
    buildNotes,
    memo,
    invoiceDate,
    dueDate,
    companyWID,
    companyReferenceType,
    extractedAmountDue,
    suppliersInvoiceNumber,
    extractedFreightAmount,
    freightAsLines,
    extractedTaxAmount,
    freightCleared,
    taxCleared,
    unitemizedSummaryCents,
    finalLines,
    invoiceLineQuantityDisplayed,
    relatedLobByCostCenter,
    resolveCostCenterWorkdayIds,
    resolveOrgWorktagKinds,
    paymentTermsId,
    omitPurchaseOrderLineReference,
    attachments,
    bankingInfoIncluded,
  }: SubmitSupplierInvoiceUpdateParams
): Promise<{
  success: boolean;
  message?: string;
  appliedFallbacks: AppliedFallback[];
  priorFailures?: SupplierInvoiceSubmitPriorFailure[];
  suppliersInvoiceNumber?: string;
  /** The live invoice read just before the update, so callers can see what the update replaced. */
  previousInvoice?: unknown;
}> {
  debug('Updating Supplier Invoice supplier via SOAP');
  debug(`Invoice WorkdayID: ${invoiceWorkdayID}`);
  debug(`Supplier WID: ${supplierWID ?? '(none - using existing or default)'}`);
  debug(`Company override: ${companyWID ? `WID=${companyWID}` : '(none - using existing)'}`);

  debug('Fetching current invoice data');
  const currentInvoice = await getSupplierInvoice(context, invoiceWorkdayID);

  if (!currentInvoice) {
    throw new Error(`No invoice found for workdayID: ${invoiceWorkdayID}`);
  }

  debug('Current invoice data retrieved - has required fields:', {
    hasCompanyReference: !!currentInvoice.Company_Reference,
    hasCurrencyReference: !!currentInvoice.Currency_Reference,
    hasInvoiceDate: !!currentInvoice.Invoice_Date,
    hasInvoiceNumber: !!currentInvoice.Invoice_Number,
    hasControlAmount: !!currentInvoice.Control_Amount_Total
  });

  const client = await buildResourceManagementClient(context);

  const agentModifiedTagID = process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
  const tags = [
    ...(agentModifiedTagID ? [createWorkQueueTag(agentModifiedTagID)] : []),
    ...bankingInfoWorkQueueTags(bankingInfoIncluded),
  ];
  const workQueueTags = tags.length ? tags : undefined;

  if (agentModifiedTagID) {
    debug(`Adding agent-modified work queue tag: ${agentModifiedTagID}`);
  }

  const { finalBuildOptions, priorFailures, validationTriggeredFields } = await submitSupplierInvoiceWithRepair({
    client: client as ResourceManagementClient,
    workdayConfig: context.workdayConfig,
    invoiceWorkdayID,
    currentInvoice,
    buildOptions: {
      currentInvoice,
      supplierWID,
      companyWID,
      companyReferenceType,
      ...(currencyWID ? { currencyWID } : {}),
      ...(currencyFallbackLabel ? { currencyFallbackLabel } : {}),
      workQueueTags,
      memo,
      invoiceDate,
      dueDate,
      extractedAmountDue,
      suppliersInvoiceNumber,
      extractedFreightAmount,
      freightAsLines,
      extractedTaxAmount,
      freightCleared,
      taxCleared,
      unitemizedSummaryCents,
      finalLines,
      invoiceLineQuantityDisplayed,
      relatedLobByCostCenter,
      resolveCostCenterWorkdayIds,
      resolveOrgWorktagKinds,
      paymentTermsWID: paymentTermsId,
      filterInvoiceLines: true,
      omitPurchaseOrderLineReference,
      attachments,
    },
    buildNotes,
    operationName: 'submitSupplierInvoiceUpdate',
    submitLogMessage: 'Submitting updated Supplier Invoice to Workday',
  });

  const appliedFallbacks = getAppliedFallbacks(finalBuildOptions).map(fallback =>
    validationTriggeredFields.has(fallback.field) ? { ...fallback, dueToValidationError: true as const } : fallback
  );
  debug('Supplier invoice updated successfully', { appliedFallbacks, priorFailures });

  return {
    success: true,
    message: `Successfully updated invoice ${invoiceWorkdayID} with supplier ${supplierWID ?? '(existing)'}`,
    appliedFallbacks,
    suppliersInvoiceNumber: finalBuildOptions.suppliersInvoiceNumber,
    ...(priorFailures.length ? { priorFailures } : {}),
    previousInvoice: currentInvoice,
  };
}

export interface SubmitNewSupplierInvoiceParams {
  supplierWID?: string;
  companyWID: string;
  companyReferenceType?: string;
  currencyWID?: string;
  currencyFallbackLabel?: string;
  buildNotes: (appliedFallbacks: AppliedFallback[], priorFailures: SupplierInvoiceSubmitPriorFailure[]) => string;
  memo?: string;
  invoiceDate?: string;
  invoiceReceivedDate?: string;
  dueDate?: string;
  extractedAmountDue?: string;
  suppliersInvoiceNumber?: string;
  extractedFreightAmount?: string;
  freightAsLines?: boolean;
  extractedTaxAmount?: string;
  freightCleared?: boolean;
  taxCleared?: boolean;
  /** Cents of the supplier's own summary that no row itemizes and the agent left off; the amount check points at it. */
  unitemizedSummaryCents?: number;
  finalLines: FinalInvoiceLine[];
  invoiceLineQuantityDisplayed?: boolean;
  relatedLobByCostCenter?: Map<string, RelatedLob>;
  resolveCostCenterWorkdayIds?: (costCenterIds: string[]) => Promise<Map<string, string>>;
  resolveOrgWorktagKinds?: (ids: string[]) => Promise<Map<string, OrgWorktagKind>>;
  paymentTermsId?: string;
  attachments: Array<{ fileName: string; contentType: string; base64Content: string }>;
  assigneeWID?: string;
  omitPurchaseOrderLineReference?: boolean;
  conversationUrl?: string;
  /** Never retry on the default supplier: a payment to this supplier must not move to a generic one. */
  keepSupplier?: boolean;
  /** The amount this draft must bill; see `buildSubmitInvoiceDataOptions.requireTotalCents`. */
  requireTotalCents?: number;
  /** The documents print supplier bank details; adds the banking-info work queue tag when one is configured. */
  bankingInfoIncluded?: boolean;
  /** Book a credit memo as a Supplier Invoice Adjustment; `original` is the invoice it adjusts, when one was matched. */
  creditAdjustment?: { reasonId: string; original?: OriginalInvoiceLink; unlinkedReason?: string };
}

// Creates a brand-new Supplier Invoice in Workday (no Supplier_Invoice_Reference on the request)
export async function submitNewSupplierInvoice(
  context: { workdayConfig: WorkdayConfig },
  {
    supplierWID,
    companyWID,
    companyReferenceType,
    currencyWID,
    currencyFallbackLabel,
    buildNotes,
    memo,
    invoiceDate,
    invoiceReceivedDate,
    dueDate,
    extractedAmountDue,
    suppliersInvoiceNumber,
    extractedFreightAmount,
    freightAsLines,
    extractedTaxAmount,
    freightCleared,
    taxCleared,
    unitemizedSummaryCents,
    finalLines,
    invoiceLineQuantityDisplayed,
    relatedLobByCostCenter,
    resolveCostCenterWorkdayIds,
    resolveOrgWorktagKinds,
    paymentTermsId,
    attachments,
    assigneeWID,
    omitPurchaseOrderLineReference,
    conversationUrl,
    keepSupplier,
    requireTotalCents,
    bankingInfoIncluded,
    creditAdjustment,
  }: SubmitNewSupplierInvoiceParams
): Promise<{
  success: boolean;
  message?: string;
  invoiceWID?: string;
  invoiceNumber?: string;
  appliedFallbacks: AppliedFallback[];
  priorFailures?: SupplierInvoiceSubmitPriorFailure[];
  suppliersInvoiceNumber?: string;
  /** The invoice as Workday returned it right after create, when that read succeeded. */
  createdInvoice?: unknown;
  /** Set when the document was booked as a credit adjustment: the original it adjusts, or why none is linked. */
  creditAdjustment?: CreditAdjustmentOutcome;
}> {
  debug('Creating new Supplier Invoice via SOAP');
  debug(`Supplier WID: ${supplierWID ?? '(none - using default)'}`);
  debug(`Company WID: ${companyWID}`);

  const client = await buildResourceManagementClient(context);

  const submitLines = creditAdjustment ? toCreditAdjustmentLines(finalLines) : finalLines;
  const agentModifiedTagID = process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
  const amountMismatchTagID = process.env.WORKDAY_AMOUNT_MISMATCH_TAG_WID;
  const hasAmountMismatch = Boolean(amountMismatchTagID) && resolveSubmittedCharges({
    currentInvoice: {},
    extractedAmountDue,
    extractedFreightAmount,
    freightAsLines,
    extractedTaxAmount,
    freightCleared,
    taxCleared,
    finalLines: submitLines,
  }).reconciliations.some(reconciliation => reconciliation.unreconciled);
  const tagIDs = [agentModifiedTagID, hasAmountMismatch ? amountMismatchTagID : undefined]
    .filter((tagID): tagID is string => Boolean(tagID));
  const tags = [...tagIDs.map(tagID => createWorkQueueTag(tagID)), ...bankingInfoWorkQueueTags(bankingInfoIncluded)];
  const workQueueTags = tags.length ? tags : undefined;

  if (agentModifiedTagID) {
    debug(`Adding agent-modified work queue tag: ${agentModifiedTagID}`);
  }
  if (hasAmountMismatch) {
    debug(`Adding amount-mismatch work queue tag: ${amountMismatchTagID}`);
  }

  // The adjustment notes name the original invoice actually in the payload, so a rejected link updates this
  // before the retry builds its notes.
  const creditOutcome: CreditAdjustmentOutcome | undefined = creditAdjustment
    ? { ...(creditAdjustment.original ? { original: creditAdjustment.original } : {}), ...(creditAdjustment.unlinkedReason ? { unlinkedReason: creditAdjustment.unlinkedReason } : {}) }
    : undefined;
  const submit = () => submitSupplierInvoiceWithRepair({
    client: client as ResourceManagementClient,
    workdayConfig: context.workdayConfig,
    invoiceWorkdayID: undefined,
    currentInvoice: {},
    buildOptions: {
      currentInvoice: {},
      supplierWID,
      companyWID,
      companyReferenceType,
      currencyWID,
      ...(currencyFallbackLabel ? { currencyFallbackLabel } : {}),
      workQueueTags,
      memo,
      invoiceDate,
      invoiceReceivedDate,
      dueDate,
      extractedAmountDue,
      suppliersInvoiceNumber,
      extractedFreightAmount,
      freightAsLines,
      extractedTaxAmount,
      freightCleared,
      taxCleared,
      unitemizedSummaryCents,
      finalLines: submitLines,
      invoiceLineQuantityDisplayed,
      relatedLobByCostCenter,
      resolveCostCenterWorkdayIds,
      resolveOrgWorktagKinds,
      paymentTermsWID: paymentTermsId,
      attachments,
      assigneeWID,
      omitPurchaseOrderLineReference,
      conversationUrl,
      ...(keepSupplier ? { keepSupplier } : {}),
      ...(requireTotalCents != null ? { requireTotalCents } : {}),
      ...(creditAdjustment ? { creditAdjustment: { reasonId: creditAdjustment.reasonId, ...(creditOutcome?.original ? { original: creditOutcome.original } : {}) } } : {}),
    },
    buildNotes: creditOutcome
      ? (fallbacks, failures) => `${buildNotes(fallbacks, failures)}\n\n${creditAdjustmentNote(creditOutcome)}`
      : buildNotes,
    operationName: creditAdjustment ? 'submitNewCreditAdjustment' : 'submitNewSupplierInvoice',
    submitLogMessage: creditAdjustment ? 'Submitting new Supplier Invoice Adjustment (credit memo) to Workday' : 'Submitting new Supplier Invoice to Workday',
  });

  let submitted: Awaited<ReturnType<typeof submit>>;
  try {
    submitted = await submit();
  } catch (error) {
    // Workday checks the original invoice against the adjustment (supplier, company, currency). A rejected link must
    // not stop the credit from being entered: it goes in unlinked and the notes say so.
    const rejection = creditOutcome?.original && isWorkdayValidationError(error)
      && /original\s+invoice/i.test(`${summarizeValidationError(error)} ${soapFaultMessage(error)}`)
      ? humanWorkdayValidationMessage(error)
      : undefined;
    if (!creditOutcome || !rejection) throw error;
    debug('Workday rejected the original invoice reference; submitting the credit adjustment unlinked', { rejection });
    const rejected = creditOutcome.original;
    delete creditOutcome.original;
    creditOutcome.unlinkedReason = `Workday rejected the link to ${rejected ? (rejected.invoiceNumber ?? rejected.workdayId) : 'the original invoice'} (${rejection})`;
    submitted = await submit();
  }
  const { result, finalBuildOptions, priorFailures, validationTriggeredFields } = submitted;

  const appliedFallbacks = getAppliedFallbacks(finalBuildOptions).map(fallback =>
    validationTriggeredFields.has(fallback.field) ? { ...fallback, dueToValidationError: true as const } : fallback
  );
  const invoiceWID = extractIdsByType(result, 'WID')[0];
  let invoiceNumber: string | undefined;
  let createdInvoice: unknown;
  if (invoiceWID) {
    try {
      if (creditAdjustment) {
        const adjustment = await readSupplierInvoiceAdjustment(context, invoiceWID);
        invoiceNumber = adjustment ? readAdjustmentNumber(adjustment) : undefined;
      } else {
        createdInvoice = await getSupplierInvoice(context, invoiceWID);
        invoiceNumber = readInvoiceNumber(createdInvoice);
      }
    } catch (error) {
      debug('Could not load Invoice_Number after create', { invoiceWID, error });
    }
  }
  debug(creditAdjustment ? 'Supplier invoice adjustment created successfully' : 'Supplier invoice created successfully', { invoiceWID, invoiceNumber, appliedFallbacks, priorFailures });

  const documentLabel = creditAdjustment ? 'credit adjustment' : 'invoice';
  return {
    success: true,
    message: `Successfully created new ${documentLabel}${invoiceNumber ? ` ${invoiceNumber}` : invoiceWID ? ` ${invoiceWID}` : ''} with supplier ${supplierWID ?? '(default)'}`,
    invoiceWID,
    invoiceNumber,
    appliedFallbacks,
    suppliersInvoiceNumber: finalBuildOptions.suppliersInvoiceNumber,
    ...(priorFailures.length ? { priorFailures } : {}),
    ...(createdInvoice ? { createdInvoice } : {}),
    ...(creditOutcome ? { creditAdjustment: creditOutcome } : {}),
  };
}

export interface AnnotateSupplierInvoiceParams {
  invoiceWorkdayID: string;
  notes?: string;
  memo?: string;
  bankingInfoIncluded?: boolean;
}

export async function annotateSupplierInvoice(
  context: { workdayConfig: WorkdayConfig },
  {
    invoiceWorkdayID,
    notes,
    memo,
    bankingInfoIncluded,
  }: AnnotateSupplierInvoiceParams
): Promise<{ success: boolean; message?: string }> {
  debug('Updating Supplier Invoice data (notes/memo) via SOAP');
  debug(`Agent notes: ${notes}`);
  debug(`Invoice WorkdayID: ${invoiceWorkdayID}`);

  debug('Fetching current invoice data');
  const currentInvoice = await getSupplierInvoice(context, invoiceWorkdayID);

  if (!currentInvoice) {
    throw new Error(`No invoice found for workdayID: ${invoiceWorkdayID}`);
  }

  debug('Current invoice data retrieved for update');

  const client = await buildResourceManagementClient(context);

  const agentModifiedTagID = process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
  const tags = [
    ...(agentModifiedTagID ? [createWorkQueueTag(agentModifiedTagID)] : []),
    ...bankingInfoWorkQueueTags(bankingInfoIncluded),
  ];
  const workQueueTags = tags.length ? tags : undefined;

  if (agentModifiedTagID) {
    debug(`Adding agent-modified work queue tag: ${agentModifiedTagID}`);
  }

  const currentInvoiceDate = normalizeInvoiceDate(currentInvoice.Invoice_Date);
  if (!currentInvoiceDate) {
    throw new Error(`Current invoice date is required to annotate invoice ${invoiceWorkdayID} without changing its date`);
  }

  const invoiceData = buildSubmitInvoiceData({
    currentInvoice,
    workQueueTags,
    notes,
    memo,
    invoiceDate: currentInvoiceDate
  }) as Record<string, unknown>;
  const request = createSubmitSupplierInvoiceRequest(invoiceWorkdayID, invoiceData);
  const updateResponse = await submitSupplierInvoiceSoap(
    client as ResourceManagementClient,
    request,
    'Submitting updated Supplier Invoice to Workday'
  );

  debug('Supplier invoice data updated successfully', updateResponse);

  return {
    success: true,
    message: `Successfully updated invoice ${invoiceWorkdayID} with notes/memo`
  };
}

function getPurchaseOrderData(poResponse: any): any | undefined {
  const purchaseOrderRaw = poResponse?.Response_Data?.Purchase_Order;
  const purchaseOrder = Array.isArray(purchaseOrderRaw) ? purchaseOrderRaw[0] : purchaseOrderRaw;
  const poDataRaw = purchaseOrder?.Purchase_Order_Data;
  return Array.isArray(poDataRaw) ? poDataRaw[0] : poDataRaw;
}

function parsePurchaseOrderCompany(poData: any): PurchaseOrderCompany | undefined {
  const ref = poData?.Company_Reference;
  if (!ref) return undefined;
  const ids = ([] as any[]).concat(ref.ID ?? []);
  const workdayId = ids.find((id: any) => id.$attributes?.type === 'WID')?.$value;
  if (!workdayId) return undefined;
  const descriptor = ref.descriptor
    ?? ref.$attributes?.Descriptor
    ?? ids.find((id: any) => id.$attributes?.type === 'Company_Reference_ID')?.$value
    ?? workdayId;
  return { workdayId, descriptor };
}

function parsePurchaseOrderSupplier(poData: any): PurchaseOrderSupplier | undefined {
  const ref = ([] as any[]).concat(poData?.Supplier_Reference ?? [])[0];
  if (!ref) return undefined;
  const ids = ([] as any[]).concat(ref.ID ?? []);
  const workdayId = ids.find((id: any) => id.$attributes?.type === 'WID')?.$value;
  if (!workdayId) return undefined;
  const supplierId = ids.find((id: any) => id.$attributes?.type === 'Supplier_ID')?.$value;
  const descriptor = ref.descriptor ?? ref.$attributes?.Descriptor ?? supplierId ?? workdayId;
  return {
    workdayId: String(workdayId),
    descriptor: String(descriptor),
    ...(supplierId ? { supplierId: String(supplierId) } : {}),
  };
}

function parsePurchaseOrderDocumentStatus(poData: any): PurchaseOrderDocumentStatus | undefined {
  return parseStatusReference(poData?.Purchase_Order_Document_Status_Reference, 'Document_Status_ID');
}

function parseStatusReference(raw: any, idType: string): PurchaseOrderDocumentStatus | undefined {
  const refs = ([] as any[]).concat(raw ?? []);
  const ref = refs.find((candidate: any) =>
    ([] as any[]).concat(candidate?.ID ?? []).some((entry: any) => entry?.$attributes?.type === idType)
  ) ?? refs[0];
  if (!ref) return undefined;
  const ids = ([] as any[]).concat(ref.ID ?? []);
  const id = ids.find((entry: any) => entry.$attributes?.type === idType)?.$value;
  const descriptor = ref.descriptor ?? ref.$attributes?.Descriptor;
  if (!id && !descriptor) return undefined;
  return {
    ...(id ? { id: String(id) } : {}),
    ...(descriptor ? { descriptor: String(descriptor) } : {}),
  };
}

export function parsePurchaseOrder(poResponse: any): ParsedPurchaseOrder | undefined {
  const poData = getPurchaseOrderData(poResponse);
  if (!poData?.Document_Number) return undefined;
  const documentStatus = parsePurchaseOrderDocumentStatus(poData);
  const supplier = parsePurchaseOrderSupplier(poData);
  return {
    documentNumber: poData.Document_Number,
    company: parsePurchaseOrderCompany(poData),
    ...(supplier ? { supplier } : {}),
    ...(documentStatus ? { documentStatus } : {}),
    lines: parsePurchaseOrderLines(poResponse),
  };
}

const CLOSED_FOR_INVOICING_STATUSES = new Set(['closed', 'pendingclose']);

function normalizeDocumentStatus(value: string | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z]/g, '');
}

// Workday rejects invoice lines that reference PO lines on Closed or Pending Close POs.
// Document_Status_ID values vary by tenant, so the descriptor is checked too. A missing
// status reads as open; the submit retry covers that case.
export function isPurchaseOrderClosedForInvoicing(po: Pick<ParsedPurchaseOrder, 'documentStatus'> | undefined): boolean {
  const status = po?.documentStatus;
  if (!status) return false;
  return CLOSED_FOR_INVOICING_STATUSES.has(normalizeDocumentStatus(status.id))
    || CLOSED_FOR_INVOICING_STATUSES.has(normalizeDocumentStatus(status.descriptor));
}

// Production Get_Purchase_Orders responses carry line invoice status as a Document_Status_ID
// value with no descriptor: "Fully Invoiced" / "Partially Invoiced".
const FULLY_INVOICED_LINE_STATUSES = new Set(['fullyinvoiced', 'overinvoiced']);

function statusMatches(status: PurchaseOrderDocumentStatus | undefined, values: Set<string>): boolean {
  if (!status) return false;
  return values.has(normalizeDocumentStatus(status.id)) || values.has(normalizeDocumentStatus(status.descriptor));
}

// Fully invoiced or closed PO lines cannot take another invoice line. Payment status is
// parsed and logged but not used: production lines are FULLY PAID only when also Fully
// Invoiced. Status IDs vary by tenant, so descriptors are checked too; a missing status reads
// as available.
export function isPurchaseOrderLineAvailableForInvoicing(
  line: Pick<PurchaseOrderLine, 'invoiceStatus' | 'closeStatus'>
): boolean {
  return !statusMatches(line.invoiceStatus, FULLY_INVOICED_LINE_STATUSES)
    && !statusMatches(line.closeStatus, CLOSED_FOR_INVOICING_STATUSES);
}

function countLineStatuses(
  lines: PurchaseOrderLine[],
  field: 'invoiceStatus' | 'paymentStatus' | 'closeStatus'
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of lines) {
    const status = line[field];
    const label = status ? (status.descriptor ?? status.id ?? '(unnamed)') : '(none)';
    counts[label] = (counts[label] ?? 0) + 1;
  }
  return counts;
}

// Consumed lines stay in the list so line matching still sees their service windows and
// coding; an invoice line matched to one is coded from it but submitted without its reference.
export function markPurchaseOrderLineAvailability(
  lines: PurchaseOrderLine[] | undefined
): PurchaseOrderLine[] | undefined {
  if (!lines?.length) return lines;
  debug('PO line status counts:', {
    invoiceStatus: countLineStatuses(lines, 'invoiceStatus'),
    paymentStatus: countLineStatuses(lines, 'paymentStatus'),
    closeStatus: countLineStatuses(lines, 'closeStatus'),
    unavailableLines: lines.filter((line) => !isPurchaseOrderLineAvailableForInvoicing(line)).length,
  });
  return lines.map((line) => ({ ...line, availableForInvoicing: isPurchaseOrderLineAvailableForInvoicing(line) }));
}

export function consumedPurchaseOrderLinesNote(purchaseOrderNumber?: string): string {
  const po = purchaseOrderNumber || 'the PO';
  return `Invoice lines that matched lines on ${po} already fully invoiced or closed were coded from the PO but not linked to PO lines.`;
}

export function quantityPurchaseOrderLineNote(purchaseOrderNumber?: string): string {
  const po = purchaseOrderNumber || 'the PO';
  return `Invoice lines that could not be matched to a quantity-split line on ${po} (no quantity shown, or more than the PO line quantity) were coded from the PO splits by amount but not linked to the PO line.`;
}

export function purchaseOrderLineFallbackNote(label: string, purchaseOrderNumber?: string): string | undefined {
  if (label === QUANTITY_PO_LINE_REFERENCE_LABEL) return quantityPurchaseOrderLineNote(purchaseOrderNumber);
  if (label === OMITTED_PO_LINE_REFERENCE_LABEL) return closedPurchaseOrderLineNote(purchaseOrderNumber);
  if (label === CONSUMED_PO_LINE_REFERENCE_LABEL) return consumedPurchaseOrderLinesNote(purchaseOrderNumber);
  if (label.startsWith(SAVED_DESCRIPTION_LABEL_PREFIX)) return label;
  return undefined;
}

export function isPurchaseOrderLineFallback(fallback: Pick<AppliedFallback, 'field'>): boolean {
  return fallback.field === 'purchaseOrderLine' || fallback.field === 'consumedPurchaseOrderLine' || fallback.field === 'quantityPurchaseOrderLine';
}

// Fallbacks whose sentence goes in the PO-lines note and the Slack PO notes. The saved-description warning is not an
// isPurchaseOrderLineFallback: it does not mean the invoice was coded without PO line links.
export function isPurchaseOrderLineNoteFallback(fallback: Pick<AppliedFallback, 'field'>): boolean {
  return isPurchaseOrderLineFallback(fallback) || fallback.field === 'purchaseOrderLineWording';
}

export function formatPurchaseOrderLineFallbackNotes(fallbacks: AppliedFallback[], purchaseOrderNumber?: string): string {
  const notes = [...new Set(fallbacks
    .filter(isPurchaseOrderLineNoteFallback)
    .map((fallback) => purchaseOrderLineFallbackNote(fallback.label, purchaseOrderNumber))
    .filter((note): note is string => !!note))];
  return notes.map((note) => `\n\nPurchase order lines: ${note}`).join('');
}

export function closedPurchaseOrderLineNote(purchaseOrderNumber?: string): string {
  const po = purchaseOrderNumber || 'The PO';
  return `${po} is Closed or Pending Close; invoice lines were coded from the PO but not linked to PO lines.`;
}

function summarizePurchaseOrderLineWorktags(lines: PurchaseOrderLine[]): unknown[] {
  return lines.map(line => ({
    line: line.purchaseOrderLineId,
    worktags: ([] as any[]).concat(line.lineLevelWorktagsReference ?? line.worktagsReference ?? []).map(formatWorktagForLog),
    ...(line.description ? { description: line.description.slice(0, 80) } : {}),
    ...(line.extendedAmount !== undefined && { extendedAmount: line.extendedAmount }),
    ...(line.quantity !== undefined && { quantity: line.quantity }),
    ...(line.unitCost !== undefined && { unitCost: line.unitCost }),
    ...(line.shipToAddressId ? { shipTo: line.shipToAddressId } : {}),
    ...(line.splitLineData?.length
      ? {
          splits: line.splitLineData.map(split => split.worktagReference.map(formatWorktagForLog)),
          splitQuantities: line.splitLineData.map(split => split.quantity ?? null),
          splitAmounts: line.splitLineData.map(split => split.extendedAmount ?? null),
        }
      : {}),
  }));
}

export async function loadPurchaseOrder(
  context: { workdayConfig: WorkdayConfig },
  purchaseOrderNumber: string
): Promise<ParsedPurchaseOrder | undefined> {
  try {
    const response = await getPurchaseOrder(context, purchaseOrderNumber);
    const parsed = parsePurchaseOrder(response);
    if (parsed?.lines.length) {
      debug(`PO ${purchaseOrderNumber} line worktags: ${JSON.stringify(summarizePurchaseOrderLineWorktags(parsed.lines))}`);
    }
    if (!parsed || parsed.documentNumber !== purchaseOrderNumber) {
      debug(`PO ${purchaseOrderNumber} not found in Workday (returned: ${parsed?.documentNumber ?? 'none'}) - skipping PO processing`);
      return undefined;
    }
    debug(`PO ${purchaseOrderNumber} supplier: ${parsed.supplier
      ? `${parsed.supplier.descriptor} (WID=${parsed.supplier.workdayId}${parsed.supplier.supplierId ? `, Supplier_ID=${parsed.supplier.supplierId}` : ''})`
      : 'none'}`);
    return parsed;
  } catch (poError) {
    debug(`Failed to fetch PO ${purchaseOrderNumber} from Workday - skipping PO processing:`, poError);
    return undefined;
  }
}

export function parsePurchaseOrderLines(poResponse: any): PurchaseOrderLine[] {
  const poData = getPurchaseOrderData(poResponse);

  if (!poData) return [];

  const serviceLines = firstNonEmptyPoLineArray(
    poData.Service_Line_Data,
    poData.Service_Line_Replacement_Data
  );
  const goodsLines = firstNonEmptyPoLineArray(
    poData.Goods_Line_Data,
    poData.Goods_Line_Replacement_Data
  );

  const purchaseOrderDocumentNumber = poData.Document_Number;

  const extractShipToAddressId = (shipToRef: any): string | null => {
    if (!shipToRef) return null;
    const ids = ([] as any[]).concat(shipToRef.ID ?? []);
    const addressId = ids.find((id: any) => id.$attributes?.type === 'Address_ID');
    if (addressId) return addressId.$value;
    const wid = ids.find((id: any) => id.$attributes?.type === 'WID');
    return wid?.$value ?? null;
  };

  const parsedServiceLines: PurchaseOrderLine[] = serviceLines.map((line: any) => {
    const { worktagsReference, lineLevelWorktagsReference, splitLineData } = mergePurchaseOrderLineWorktags(
      line,
      'Service_Purchase_Order_Line_Split_Data'
    );
    return {
      lineOrder: line.Line_Number,
      purchaseOrderLineId: line.Service_Order_Line_ID,
      purchaseOrderDocumentNumber,
      description: line.Description,
      memo: line.Memo,
      spendCategoryReference: line.Resource_Category_Reference,
      extendedAmount: line.Extended_Amount,
      worktagsReference,
      lineLevelWorktagsReference,
      splitLineData,
      shipToAddressId: extractShipToAddressId(line.Ship_To_Address_Reference),
      ...parsePurchaseOrderLineServiceWindow(line),
      ...parsePurchaseOrderLineStatuses(line),
    };
  });

  const parsedGoodsLines: PurchaseOrderLine[] = goodsLines.map((line: any) => {
    const { worktagsReference, lineLevelWorktagsReference, splitLineData } = mergePurchaseOrderLineWorktags(
      line,
      'Goods_Purchase_Order_Line_Split_Data'
    );
    return {
      lineOrder: line.Line_Number,
      purchaseOrderLineId: line.Goods_Purchase_Order_Line_ID,
      purchaseOrderDocumentNumber,
      description: line.Item_Description,
      memo: line.Memo,
      spendCategoryReference: line.Resource_Category_Reference,
      quantity: line.Quantity !== undefined ? Number(line.Quantity) : undefined,
      unitCost: line.Unit_Cost !== undefined ? Number(line.Unit_Cost) : undefined,
      extendedAmount: line.Extended_Amount,
      worktagsReference,
      lineLevelWorktagsReference,
      splitLineData,
      shipToAddressId: extractShipToAddressId(line.Ship_To_Address_Reference),
      ...parsePurchaseOrderLineStatuses(line),
    };
  });

  return [...parsedServiceLines, ...parsedGoodsLines].sort((a, b) => a.lineOrder - b.lineOrder);
}

// An unparseable bound is kept as its raw text so service-date matching treats the window as
// unknown; dropping it would read as an open-ended window.
function parseServiceWindowBound(raw: unknown): string | undefined {
  const normalized = normalizeInvoiceDate(raw);
  if (normalized) return normalized;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text || undefined;
}

function parsePurchaseOrderLineServiceWindow(line: any): Pick<PurchaseOrderLine, 'startDate' | 'endDate'> {
  const startDate = parseServiceWindowBound(line.Start_Date);
  const endDate = parseServiceWindowBound(line.End_Date);
  return {
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
  };
}

function parsePurchaseOrderLineStatuses(
  line: any
): Pick<PurchaseOrderLine, 'invoiceStatus' | 'paymentStatus' | 'closeStatus'> {
  const invoiceStatus = parseStatusReference(line.Invoice_Status_Reference, 'Document_Status_ID');
  const paymentStatus = parseStatusReference(line.Payment_Status_Reference, 'Document_Payment_Status_ID');
  const closeStatus = parseStatusReference(line.Close_Status_Reference, 'Document_Status_ID');
  return {
    ...(invoiceStatus ? { invoiceStatus } : {}),
    ...(paymentStatus ? { paymentStatus } : {}),
    ...(closeStatus ? { closeStatus } : {}),
  };
}

function currencyIdsOf(reference: any): string[] {
  return ([] as any[]).concat(reference?.ID ?? []).flatMap((id: any) => {
    if (typeof id === 'string') return [id];
    const type = id?.$attributes?.type;
    const value = id?.$value;
    return typeof value === 'string' && value && (!type || type === 'Currency_ID') ? [value] : [];
  });
}

/**
 * The currencies a supplier accepts, from Resource_Management Get_Suppliers by WID:
 * Supplier_Data.Accepted_Currencies_Reference (repeating) and the supplier's default Currency_Reference, both
 * Currency_ID references. Get_Suppliers has no field filter, so the whole Supplier_Data comes back.
 */
export async function getSupplierAcceptedCurrencies(
  context: { workdayConfig: WorkdayConfig },
  supplierWID: string
): Promise<SupplierCurrencies> {
  debug(`Fetching accepted currencies for supplier: ${supplierWID}`);

  const client = await buildResourceManagementClient(context);

  const response = await new Promise<any>((resolve, reject) => {
    const request = {
      Get_Suppliers_Request: {
        Request_References: {
          Supplier_Reference: createReference('WID', supplierWID),
        },
        Response_Group: {
          Include_Reference: true,
          Include_Attachment_Data: false,
        },
      },
    };

    client.Get_Suppliers(request, (err: any, result: any) => {
      if (err) {
        debug('Error from Workday SOAP (Get_Suppliers):', summarizeSoapError(err));
        return reject(err);
      }
      resolve(result);
    });
  });

  const suppliers: any[] = ([] as any[]).concat(response?.Response_Data?.Supplier ?? []);
  const supplierData = suppliers[0]?.Supplier_Data;
  if (!supplierData) throw new Error('Get_Suppliers returned no Supplier_Data for the supplier');

  const accepted = ([] as any[]).concat(supplierData.Accepted_Currencies_Reference ?? []).flatMap(currencyIdsOf);
  const [defaultCurrency] = currencyIdsOf(supplierData.Currency_Reference);
  return { accepted, ...(defaultCurrency ? { default: defaultCurrency } : {}) };
}

export async function getPurchaseOrder(
  context: { workdayConfig: WorkdayConfig },
  purchaseOrderNumber: string
): Promise<any> {
  debug(`Fetching Purchase Order: ${purchaseOrderNumber}`);

  const client = await buildResourceManagementClient(context);

  const response = await new Promise<any>((resolve, reject) => {
    const request = {
      Get_Purchase_Orders_Request: {
        Request_References: {
          Purchase_Order_Reference: {
            ID: [{ $attributes: { type: 'Document_Number' }, $value: purchaseOrderNumber }]
          }
        },
        Response_Group: {
          Include_Reference: true,
          Include_Attachment_Data: false
        }
      }
    };

    client.Get_Purchase_Orders(request, (err: any, result: any) => {
      if (err) {
        debug('Error from Workday SOAP (Get_Purchase_Orders):', summarizeSoapError(err));
        return reject(err);
      }
      debug('Get_Purchase_Orders response received');
      resolve(result);
    });
  });

  return response;
}

export async function getAllPaymentTerms(
  context: { workdayConfig: WorkdayConfig }
): Promise<Array<{ paymentTermsId: string; name: string }>> {
  debug('Fetching all Payment Terms from Workday');

  const client = await buildFinancialManagementClient(context);

  const response = await new Promise<any>((resolve, reject) => {
    const request = {
      Get_Payment_Terms_Request: {
        Response_Group: {
          Include_Reference: true
        }
      }
    };

    client.Get_Payment_Terms(request, (err: any, result: any) => {
      if (err) {
        debug('Error from Workday SOAP (Get_Payment_Terms):', summarizeSoapError(err));
        return reject(err);
      }
      debug('Get_Payment_Terms response received');
      resolve(result);
    });
  });

  const paymentTermsArray: any[] = ([] as any[]).concat(response?.Response_Data?.Payment_Term ?? []);

  return paymentTermsArray.flatMap((pt: any) => {
    const ids: any[] = ([] as any[]).concat(pt?.Payment_Term_Reference?.ID ?? []);
    const idEntry = ids.find((id: any) => id.$attributes?.type === 'Payment_Terms_ID');
    const paymentTermsId = idEntry?.$value;
    const name = pt?.Payment_Term_Data?.Payment_Terms_Name;
    if (!paymentTermsId || !name) return [];
    return [{ paymentTermsId, name }];
  });
}

export const DEFAULT_FINANCE_AGENT_SYSTEM_ID = 'FinanceAgent';
const WORKDAY_COMPANIES_PAGE_SIZE = 999;

export interface WorkdayCompany {
  workdayId: string;
  companyName: string;
  companyReferenceId?: string;
  addressPrimary?: string;
  publicAddresses?: string[];
  emailAddresses?: string[];
  phoneNumbers?: string[];
  financeAgentAliases: string[];
}

interface WorkdayCompaniesSoapClient {
  Get_Workday_Companies(
    request: {
      Get_Workday_Companies_Request: {
        Response_Filter: { Page: number; Count: number; As_Of_Entry_DateTime?: string };
      };
    },
    callback: (err: unknown, result: unknown) => void
  ): void;
}

function financeAgentSystemId(): string {
  return process.env.WORKDAY_FINANCE_AGENT_SYSTEM_ID?.trim() || DEFAULT_FINANCE_AGENT_SYSTEM_ID;
}

function isSoapRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null;
}

function soapAttributes(value: unknown): Record<string, unknown> {
  if (!isSoapRecord(value)) return {};
  const attrs = value.$attributes ?? value.attributes;
  return isSoapRecord(attrs) ? attrs : {};
}

function soapText(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (!isSoapRecord(value)) return undefined;
  for (const candidate of [value.$value, value._]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function isSoapTrue(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function isSoapFalse(value: unknown): boolean {
  return value === false || value === 0 || value === '0' || value === 'false';
}

function organizationIsInactive(organization: unknown): boolean {
  if (!isSoapRecord(organization)) return false;
  return isSoapFalse(organization.Organization_Active);
}

function uniqueNonEmpty(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(value);
  }
  return unique;
}

function soapTypedIds(reference: unknown): Array<{ type?: string; systemId?: string; value: string }> {
  if (!isSoapRecord(reference)) return [];
  return asArray(reference.ID).flatMap((id) => {
    const value = soapText(id);
    if (!value) return [];
    const attrs = soapAttributes(id);
    return [{
      type: typeof attrs.type === 'string' ? attrs.type : undefined,
      systemId: typeof attrs.System_ID === 'string' ? attrs.System_ID : undefined,
      value,
    }];
  });
}

function usageIsPrimary(usage: unknown): boolean {
  if (!isSoapRecord(usage)) return false;
  if (isSoapTrue(soapAttributes(usage).Primary)) return true;
  return asArray(usage.Type_Data).some((typeData) => (
    isSoapTrue(soapAttributes(typeData).Primary)
    || (isSoapRecord(typeData) && isSoapTrue(soapAttributes(typeData.Type_Reference).Primary))
  )) || asArray(usage.Type_Reference).some((typeRef) => isSoapTrue(soapAttributes(typeRef).Primary));
}

function usageIsPublic(usage: unknown): boolean {
  return isSoapTrue(soapAttributes(usage).Public);
}

function formattedAddress(address: unknown): string | undefined {
  const formatted = soapAttributes(address).Formatted_Address;
  return typeof formatted === 'string' && formatted.trim() ? formatted.trim() : undefined;
}

function parseCompanyAddresses(contact: unknown): {
  addressPrimary?: string;
  publicAddresses?: string[];
} {
  if (!isSoapRecord(contact)) return {};
  const addresses = asArray(contact.Address_Data);
  let addressPrimary: string | undefined;
  const publicAddresses: string[] = [];

  for (const address of addresses) {
    const formatted = formattedAddress(address);
    if (!formatted) continue;
    const usages = isSoapRecord(address) ? asArray(address.Usage_Data) : [];
    const isPrimary = usages.some(usageIsPrimary);
    const isPublic = usages.some(usageIsPublic);
    if (isPrimary && !addressPrimary) addressPrimary = formatted;
    if (isPublic) publicAddresses.push(formatted);
  }

  if (!addressPrimary) {
    addressPrimary = formattedAddress(addresses[0]);
  }

  const uniquePublic = uniqueNonEmpty(publicAddresses);
  return {
    addressPrimary,
    publicAddresses: uniquePublic.length > 0 ? uniquePublic : undefined,
  };
}

function parseCompanyEmails(contact: unknown): string[] | undefined {
  if (!isSoapRecord(contact)) return undefined;
  const emails = uniqueNonEmpty(
    asArray(contact.Email_Address_Data).map((email) => (
      isSoapRecord(email) ? soapText(email.Email_Address) : soapText(email)
    ))
  );
  return emails.length > 0 ? emails : undefined;
}

function parseCompanyPhones(contact: unknown): string[] | undefined {
  if (!isSoapRecord(contact)) return undefined;
  const phones = uniqueNonEmpty(asArray(contact.Phone_Data).map((phone) => {
    const attrs = soapAttributes(phone);
    const formatted = [
      attrs.Tenant_Formatted_Phone,
      attrs.International_Formatted_Phone,
      attrs.National_Formatted_Phone,
      attrs.Workday_Traditional_Formatted_Phone,
    ].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
    if (formatted) return formatted.trim();
    return isSoapRecord(phone) ? soapText(phone.Phone_Number) : soapText(phone);
  }));
  return phones.length > 0 ? phones : undefined;
}

function parseFinanceAgentAliases(organization: unknown, systemId: string): string[] {
  if (!isSoapRecord(organization)) return [];
  const wanted = systemId.toLowerCase();
  return uniqueNonEmpty(
    asArray(organization.Integration_ID_Data).flatMap((integration) => (
      soapTypedIds(integration).flatMap((id) => (
        id.systemId?.toLowerCase() === wanted ? [id.value] : []
      ))
    ))
  );
}

type ClassifiedWorkdayCompany =
  | { kind: 'company'; company: WorkdayCompany }
  | { kind: 'inactive' }
  | { kind: 'unparsed' };

function classifyWorkdayCompany(entry: unknown, systemId: string): ClassifiedWorkdayCompany {
  if (!isSoapRecord(entry)) return { kind: 'unparsed' };
  const reference = asArray(entry.Company_Reference)[0] ?? entry.Company_Reference;
  const ids = soapTypedIds(reference);
  const workdayId = ids.find((id) => id.type === 'WID')?.value;
  if (!workdayId) return { kind: 'unparsed' };

  const companyData = asArray(entry.Company_Data)[0];
  const organization = isSoapRecord(companyData) ? asArray(companyData.Organization_Data)[0] : undefined;
  if (organizationIsInactive(organization)) return { kind: 'inactive' };
  const descriptor = soapAttributes(reference).Descriptor;
  const companyName = (
    (isSoapRecord(organization) ? soapText(organization.Organization_Name) : undefined)
    || (typeof descriptor === 'string' ? descriptor.trim() : undefined)
  );
  if (!companyName) return { kind: 'unparsed' };

  const contact = isSoapRecord(companyData) ? asArray(companyData.Contact_Data)[0] : undefined;
  const addresses = parseCompanyAddresses(contact);

  return {
    kind: 'company',
    company: {
      workdayId,
      companyName,
      companyReferenceId: ids.find((id) => id.type === 'Company_Reference_ID')?.value,
      ...addresses,
      emailAddresses: parseCompanyEmails(contact),
      phoneNumbers: parseCompanyPhones(contact),
      financeAgentAliases: parseFinanceAgentAliases(organization, systemId),
    },
  };
}

function companyNodesFromResponse(response: unknown): unknown[] {
  if (!isSoapRecord(response)) return [];
  return asArray(response.Response_Data).flatMap((data) => (
    isSoapRecord(data) ? asArray(data.Company) : []
  ));
}

function soapResponseTotalResults(response: unknown): number | undefined {
  if (!isSoapRecord(response)) return undefined;
  const results = asArray(response.Response_Results)[0];
  if (!isSoapRecord(results)) return undefined;
  const totalResults = Number(results.Total_Results);
  return Number.isFinite(totalResults) && totalResults >= 0 ? totalResults : undefined;
}

function emptyCompaniesParseError(
  totalResults: number | undefined,
  companyNodeCount: number,
  unparsedCount: number,
  inactiveCount: number
): Error {
  const reported = totalResults ?? 0;
  if (companyNodeCount === 0) {
    return new Error(
      `Get_Workday_Companies reported ${reported} companies but Response_Data had none`
    );
  }
  return new Error(
    `Get_Workday_Companies returned ${companyNodeCount} company nodes but none parsed (${unparsedCount} unparsed, ${inactiveCount} inactive)`
  );
}

function asWorkdayCompaniesClient(client: unknown): WorkdayCompaniesSoapClient {
  if (
    typeof client !== 'object'
    || client == null
    || typeof (client as { Get_Workday_Companies?: unknown }).Get_Workday_Companies !== 'function'
  ) {
    throw new Error('Financial Management SOAP client is missing Get_Workday_Companies');
  }
  return client as WorkdayCompaniesSoapClient;
}

function fetchWorkdayCompaniesPage(
  client: WorkdayCompaniesSoapClient,
  page: number,
  asOfEntryDateTime: string
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    client.Get_Workday_Companies({
      Get_Workday_Companies_Request: {
        Response_Filter: {
          Page: page,
          Count: WORKDAY_COMPANIES_PAGE_SIZE,
          As_Of_Entry_DateTime: asOfEntryDateTime,
        }
      }
    }, (err: unknown, result: unknown) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

export async function getAllWorkdayCompanies(
  context: { workdayConfig: WorkdayConfig }
): Promise<WorkdayCompany[]> {
  debug('Fetching all Workday companies from Get_Workday_Companies');

  try {
    const client = asWorkdayCompaniesClient(await buildFinancialManagementClient(context));
    const systemId = financeAgentSystemId();
    const companies: WorkdayCompany[] = [];
    const asOfEntryDateTime = new Date().toISOString();
    let page = 1;
    let totalPages = 1;
    let totalResults: number | undefined;
    let companyNodeCount = 0;
    let unparsedCount = 0;
    let inactiveCount = 0;

    do {
      const response = await fetchWorkdayCompaniesPage(client, page, asOfEntryDateTime);
      const pageTotalResults = soapResponseTotalResults(response);
      if (pageTotalResults != null) totalResults = pageTotalResults;
      const nodes = companyNodesFromResponse(response);
      companyNodeCount += nodes.length;
      let pageParsed = 0;
      for (const node of nodes) {
        const classified = classifyWorkdayCompany(node, systemId);
        if (classified.kind === 'company') {
          companies.push(classified.company);
          pageParsed += 1;
        } else if (classified.kind === 'inactive') {
          inactiveCount += 1;
        } else {
          unparsedCount += 1;
        }
      }
      totalPages = relatedWorktagsTotalPages(response);
      debug(`Get_Workday_Companies page ${page}/${totalPages} parsed ${pageParsed} companies`);
      page += 1;
    } while (page <= totalPages);

    const workdayReturnedNone = companyNodeCount === 0 && (totalResults ?? 0) === 0;
    const allInactive = companyNodeCount > 0 && unparsedCount === 0;
    if (companies.length === 0 && !workdayReturnedNone && !allInactive) {
      throw emptyCompaniesParseError(totalResults, companyNodeCount, unparsedCount, inactiveCount);
    }

    debug(`Fetched ${companies.length} Workday companies`);
    return companies;
  } catch (error) {
    throw sanitizeSoapError(error);
  }
}
