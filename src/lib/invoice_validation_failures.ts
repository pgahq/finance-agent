import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';

const TABLE_NAME_ENV = 'INVOICE_VALIDATION_FAILURES_TABLE_NAME';
const VALIDATION_ERROR_PATTERN = /Validation_Fault|validation(?:[_\s-]+fault|[_\s-]+error)|validation fault/i;
const VALIDATION_MESSAGE_KEYS = ['Validation_Message', 'Message', 'message', 'faultstring', 'faultString', 'reason'];
const VALIDATION_DETAIL_MESSAGE_KEYS = ['Detail_Message', 'detailMessage'];
const VALIDATION_XPATH_KEYS = ['Xpath', 'XPath', 'xpath'];
const VALIDATION_CONTAINER_KEYS = [
  'Validation_Error',
  'Validation_Errors',
  'Validation_Fault',
  'ValidationFault',
  'detail',
  'Fault',
  'fault',
  'response',
  'body',
  'root',
];

let documentClient: DynamoDBDocumentClient | undefined;

export interface InvoiceValidationFailuresConfig {
  tableName: string;
}

export type WorkdayValidationDetails = {
  message?: string;
  detailMessage?: string;
  xpath?: string;
  field?: string;
};

export function getInvoiceValidationFailuresConfig(
  env: NodeJS.ProcessEnv
): InvoiceValidationFailuresConfig | undefined {
  const tableName = env[TABLE_NAME_ENV];

  if (!tableName) {
    return undefined;
  }

  return { tableName };
}

function getDocumentClient(): DynamoDBDocumentClient {
  if (!documentClient) {
    documentClient = DynamoDBDocumentClient.from(
      new DynamoDBClient({}),
      {
        marshallOptions: {
          removeUndefinedValues: true,
        },
      }
    );
  }

  return documentClient;
}

function normalizeErrorText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function getNormalizedString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const normalized = normalizeErrorText(value);
    return normalized || undefined;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = getNormalizedString(item);
      if (candidate) {
        return candidate;
      }
    }
  }

  return undefined;
}

function getFirstStringByKey(objectValue: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const candidate = getNormalizedString(objectValue[key]);
    if (candidate) {
      return candidate;
    }
  }

  return undefined;
}

function extractWorkdayValidationErrorDetailsList(value: unknown, results: Array<Omit<WorkdayValidationDetails, 'field'>> = []): Array<Omit<WorkdayValidationDetails, 'field'>> {
  if (Array.isArray(value)) {
    for (const item of value) extractWorkdayValidationErrorDetailsList(item, results);
    return results;
  }

  if (!value || typeof value !== 'object') {
    return results;
  }

  const objectValue = value as Record<string, unknown>;
  const details = {
    message: getFirstStringByKey(objectValue, VALIDATION_MESSAGE_KEYS),
    detailMessage: getFirstStringByKey(objectValue, VALIDATION_DETAIL_MESSAGE_KEYS),
    xpath: getFirstStringByKey(objectValue, VALIDATION_XPATH_KEYS),
  };

  const isValidationErrorNode = 'Validation_Error' in objectValue
    || 'Message' in objectValue
    || 'Validation_Message' in objectValue
    || 'Detail_Message' in objectValue
    || 'Xpath' in objectValue
    || 'XPath' in objectValue;

  if (isValidationErrorNode && (details.message || details.detailMessage || details.xpath)) {
    results.push(details);
  }

  for (const key of VALIDATION_CONTAINER_KEYS) {
    if (key in objectValue) {
      extractWorkdayValidationErrorDetailsList(objectValue[key], results);
    }
  }

  return results;
}

function extractWorkdayValidationErrorDetails(value: unknown): Omit<WorkdayValidationDetails, 'field'> | undefined {
  return extractWorkdayValidationErrorDetailsList(value)[0];
}

const GENERIC_WORKDAY_MESSAGES = [
  /^Validation error occurred\.?$/i,
  /^The entered information does not meet the restrictions defined for this field\.?$/i,
];

function isGenericWorkdayMessage(message: string): boolean {
  return GENERIC_WORKDAY_MESSAGES.some((pattern) => pattern.test(message));
}

function isWorkdayParmDetail(detail: string): boolean {
  return /^Parm /i.test(detail) || /Restricted by /i.test(detail);
}

function errorTextCandidates(error: unknown): string[] {
  const texts: string[] = [];
  if (typeof error === 'string') texts.push(error);
  if (error instanceof Error && error.message) texts.push(error.message);
  if (error && typeof error === 'object') {
    const objectValue = error as Record<string, unknown>;
    if (typeof objectValue.detail === 'string') texts.push(objectValue.detail);
    if (typeof objectValue.body === 'string') texts.push(objectValue.body);
    if (typeof objectValue.message === 'string') texts.push(objectValue.message);
  }
  return texts;
}

function parseEmbeddedValidationFault(text: string): unknown | undefined {
  const match = text.match(/detail:\s*(\{[\s\S]*\})\s*$/i);
  if (match) {
    try {
      return JSON.parse(match[1]);
    } catch {
      // fall through
    }
  }

  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed.Validation_Fault || parsed.Validation_Error) {
        return parsed;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function extractValidationDetailsForHumanMessage(
  error: unknown
): Array<Omit<WorkdayValidationDetails, 'field'>> {
  for (const text of errorTextCandidates(error)) {
    const embedded = parseEmbeddedValidationFault(text);
    if (!embedded) continue;
    const fromEmbedded = extractWorkdayValidationErrorDetailsList(embedded);
    if (fromEmbedded.length > 0) {
      return fromEmbedded;
    }
  }

  if (error && typeof error === 'object' && !(error instanceof Error)) {
    return extractWorkdayValidationErrorDetailsList(error);
  }

  return [];
}

export function parseWorkdayValidationDetails(error: unknown): Omit<WorkdayValidationDetails, 'field'> | undefined {
  return extractWorkdayValidationErrorDetailsList(error)[0];
}

export function getWorkdayValidationFault(error: unknown): unknown | undefined {
  if (error && typeof error === 'object') {
    const objectValue = error as Record<string, unknown>;
    if (objectValue.Validation_Fault) {
      return objectValue.Validation_Fault;
    }
    if (objectValue.detail && typeof objectValue.detail === 'object') {
      const detail = objectValue.detail as Record<string, unknown>;
      if (detail.Validation_Fault) {
        return detail.Validation_Fault;
      }
    }
  }

  for (const text of errorTextCandidates(error)) {
    const embedded = parseEmbeddedValidationFault(text);
    if (!embedded || typeof embedded !== 'object') continue;
    const parsed = embedded as Record<string, unknown>;
    if (parsed.Validation_Fault) {
      return parsed.Validation_Fault;
    }
  }

  return undefined;
}

export function humanWorkdayValidationMessage(error: unknown): string {
  const details = extractValidationDetailsForHumanMessage(error)[0];
  const message = details?.message?.trim();
  const detailMessage = details?.detailMessage?.trim();

  if (
    detailMessage
    && !isWorkdayParmDetail(detailMessage)
    && (!message || isGenericWorkdayMessage(message))
  ) {
    return detailMessage.slice(0, 1000);
  }

  if (message && !isGenericWorkdayMessage(message)) {
    return message.slice(0, 1000);
  }

  if (detailMessage) {
    const embeddedSentence = detailMessage.match(/(?:You |Enter |The )[^.]+(?:\.|$)/);
    if (embeddedSentence) {
      return embeddedSentence[0].replace(/\{\+\d+\}.*$/, '').trim().slice(0, 1000);
    }
    if (!isWorkdayParmDetail(detailMessage)) {
      return detailMessage.slice(0, 1000);
    }
  }

  if (message) {
    return message.slice(0, 1000);
  }

  return stripSoapFaultEnvelope(summarizeValidationError(error)).slice(0, 1000);
}

function stripSoapFaultEnvelope(text: string): string {
  const xmlFaultstring = text.match(/<(?:\w+:)?faultstring>([^<]*)<\/(?:\w+:)?faultstring>/i)?.[1]?.trim();
  if (xmlFaultstring) return xmlFaultstring;

  return text
    .replace(/^faultcode:\s*\S+\s+/i, '')
    .replace(/^faultstring:\s*/i, '')
    .replace(/\s+detail:\s*\{[\s\S]*$/, '')
    .trim();
}

export function collectWorkdayValidationErrorText(error: unknown): string {
  const details = extractWorkdayValidationErrorDetailsList(error);
  if (details.length > 0) {
    return details.map(formatWorkdayValidationErrorDetails).join(' ');
  }

  if (error instanceof Error) {
    return normalizeErrorText(error.message);
  }

  return extractErrorText(error);
}

function formatWorkdayValidationErrorDetails(details: Omit<WorkdayValidationDetails, 'field'> & { field?: string }): string {
  const parts: string[] = [];

  if (details.message) {
    parts.push(details.message);
  }

  if (details.detailMessage && details.detailMessage !== details.message) {
    parts.push(`Detail: ${details.detailMessage}`);
  }

  if (details.xpath) {
    parts.push(`Xpath: ${details.xpath}`);
  }

  if (details.field) {
    parts.push(`Field: ${details.field}`);
  }

  return parts.join(' ');
}

function getFirstString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const normalized = normalizeErrorText(value);
    return normalized || undefined;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = getFirstString(item);
      if (candidate) {
        return candidate;
      }
    }
  }

  if (value && typeof value === 'object') {
    const objectValue = value as Record<string, unknown>;

    for (const key of [...VALIDATION_MESSAGE_KEYS, ...VALIDATION_DETAIL_MESSAGE_KEYS, ...VALIDATION_XPATH_KEYS]) {
      const candidate = getFirstString(objectValue[key]);
      if (candidate) {
        return candidate;
      }
    }

    for (const key of VALIDATION_CONTAINER_KEYS) {
      const candidate = getFirstString(objectValue[key]);
      if (candidate) {
        return candidate;
      }
    }
  }

  return undefined;
}

function extractErrorText(error: unknown): string {
  const validationDetails = extractWorkdayValidationErrorDetails(error);
  if (validationDetails) {
    return formatWorkdayValidationErrorDetails(validationDetails);
  }

  if (typeof error === 'string') {
    return normalizeErrorText(error);
  }

  if (error instanceof Error) {
    return normalizeErrorText(error.message);
  }

  if (!error || typeof error !== 'object') {
    return '';
  }

  const objectValue = error as Record<string, unknown>;
  const candidates = [
    objectValue.detail,
    objectValue.Validation_Fault,
    objectValue.ValidationFault,
    objectValue.Fault,
    objectValue.fault,
    objectValue.response,
    objectValue.body,
    objectValue.root,
    objectValue,
  ];

  for (const candidate of candidates) {
    const message = getFirstString(candidate);
    if (message) {
      return message;
    }
  }

  return '';
}

function hasValidationFaultShape(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const objectValue = error as Record<string, unknown>;

  return Boolean(
    objectValue.Validation_Fault
    || objectValue.ValidationFault
    || (objectValue.detail && typeof objectValue.detail === 'object'
      && ('Validation_Fault' in (objectValue.detail as Record<string, unknown>)
        || 'ValidationFault' in (objectValue.detail as Record<string, unknown>)))
  );
}

export function summarizeValidationError(error: unknown): string {
  return extractErrorText(error).slice(0, 1000);
}

export function isWorkdayValidationError(error: unknown): boolean {
  const validationMessage = summarizeValidationError(error);
  return Boolean(validationMessage)
    && (hasValidationFaultShape(error) || VALIDATION_ERROR_PATTERN.test(validationMessage));
}

function asValidationText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return collectWorkdayValidationErrorText(value);
}

function validationHaystack(value: unknown): string {
  const collected = asValidationText(value);
  if (!value || typeof value !== 'object') return collected;

  const record = value as Record<string, unknown>;
  const extras = ['message', 'detailMessage', 'xpath', 'Xpath', 'XPath', 'Message', 'Detail_Message']
    .map(key => record[key])
    .filter((part): part is string => typeof part === 'string' && part.length > 0);

  return extras.length ? `${collected} ${extras.join(' ')}` : collected;
}

export function isDuplicateSuppliersInvoiceNumberError(value: unknown): boolean {
  const text = validationHaystack(value);
  const mentionsInvoiceNumber = /supplier['’]?s invoice number/i.test(text)
    || /Suppliers_Invoice_Number/i.test(text);
  return mentionsInvoiceNumber && /already in use/i.test(text);
}

export function isRequiredLineOfBusinessWorktagError(text: unknown): boolean {
  return /must also have a value:\s*Line of Business/i.test(asValidationText(text));
}

export function isDisallowedLineOfBusinessWorktagError(text: unknown): boolean {
  return /does not allow worktag values:[\s\S]*Line of Business/i.test(asValidationText(text));
}

export function isLineOfBusinessRelatedWorktagError(text: unknown): boolean {
  return isRequiredLineOfBusinessWorktagError(text) || isDisallowedLineOfBusinessWorktagError(text);
}

export function isQuantityUnitExtendedMismatchError(text: unknown): boolean {
  return /Either Quantity and Unit Cost must equal zero or the Extended Amount must equal Quantity \* Unit Cost/i.test(
    asValidationText(text)
  );
}

// Workday may print "!**!" in place of the limit and value.
const DECIMAL_PRECISION_FAULT = /Decimal precision of (?:\d+|!\*\*!) exceeded/i;

// The message names the field ("for Unit Cost: 224.9488753"); when it does not, that error's own xpath does.
// An xpath outside Invoice_Line_Replacement_Data is a header or reference field the line retry cannot fix.
function isQuantityOrUnitCostPrecisionFault(message: string, xpath?: string): boolean {
  if (!DECIMAL_PRECISION_FAULT.test(message)) return false;
  if (xpath && !/Invoice_Line_Replacement_Data/i.test(xpath)) return false;
  const namedField = message.match(/exceeded for ([A-Za-z_ ]+?)\s*(?:[:.,;]|$)/im)?.[1];
  const subject = namedField ?? xpath ?? '';
  return /(?:^|[^A-Za-z])(?:Unit[\s_]*Cost|Quantity)(?![A-Za-z])/i.test(subject)
    && !/Extended[\s_]*Amount/i.test(namedField ?? '');
}

// Each validation error is read on its own, so a Quantity xpath on one error cannot qualify another.
// strong-soap rejects with an Error whose parsed envelope sits on `root`.
// fallbackText is read only when no structured error carries a precision message, so it cannot
// requalify a fault whose xpath already placed it outside the invoice lines.
export function isLineQuantityOrUnitCostPrecisionError(value: unknown, fallbackText?: string): boolean {
  if (typeof value === 'string') return isQuantityOrUnitCostPrecisionFault(value);
  const soapFault = (value as { root?: { Envelope?: { Body?: { Fault?: unknown } } } } | null)?.root?.Envelope?.Body?.Fault;
  const precisionFaults = extractWorkdayValidationErrorDetailsList([value, soapFault])
    .map(details => ({ message: [details.message, details.detailMessage].filter(Boolean).join(' '), xpath: details.xpath }))
    .filter(details => DECIMAL_PRECISION_FAULT.test(details.message));
  if (precisionFaults.length > 0) {
    return precisionFaults.some(details => isQuantityOrUnitCostPrecisionFault(details.message, details.xpath));
  }
  return fallbackText ? isQuantityOrUnitCostPrecisionFault(fallbackText) : false;
}

export function isAssigneeValidationError(text: unknown): boolean {
  const validationText = asValidationText(text);
  return (
    /Invalid Subelement Assignee_Reference/i.test(validationText)
    || /Work_Queue_Information_Data.*Assignee_Reference/i.test(validationText)
    || /Assignee_Reference.*WorkerObjectType/i.test(validationText)
    || /(?:work[- ]queue )?assignee.*(?:not valid|invalid|is not a valid)/i.test(validationText)
  );
}

export function isTaxApplicabilityValidationError(text: unknown): boolean {
  const validationText = asValidationText(text);
  return (
    /Tax_Applicability/i.test(validationText)
    || /tax applicability/i.test(validationText)
    || /Invoice_Line_Replacement_Data\[\d+\]\/(?:\w+:)?Tax_Code_Reference/i.test(validationText)
  );
}

export function isIntercompanyValidationError(text: unknown): boolean {
  const validationText = asValidationText(text);
  return /not configured to allow intercompany transactions/i.test(validationText) || /Intercompany_Affiliate_Reference/i.test(validationText);
}

const PAYMENT_SCHEDULES_OVERRIDE_MESSAGE = /\boverride\s+the\s+(?:invoice\s+)?due\s+date\b/i;
const DUE_DATE_FAULT_MESSAGES = [
  /\bDue[\s_]+Date\s+must\s+not\s+be\s+earlier\s+than\s+(?:the\s+)?Invoice[\s_]+Date\b/i,
  PAYMENT_SCHEDULES_OVERRIDE_MESSAGE,
];

function validationErrorMessages(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [asValidationText(value)];
  const soapFault = (value as { root?: { Envelope?: { Body?: { Fault?: unknown } } } }).root?.Envelope?.Body?.Fault;
  return [
    ...extractWorkdayValidationErrorDetailsList([value, soapFault])
      .map((details) => [details.message, details.detailMessage].filter(Boolean).join(' ')),
    asValidationText(value),
  ];
}

// "You can't override the invoice due date when you enter payment schedules": Workday refuses any override,
// including one already on the invoice.
export function isPaymentSchedulesOverrideError(value: unknown): boolean {
  return validationErrorMessages(value).some((message) => PAYMENT_SCHEDULES_OVERRIDE_MESSAGE.test(message));
}
const DUE_DATE_OVERRIDE_XPATH = /\/(?:\w+:)?Due_Date_Override(?:\[\d+\])?$/i;

// "Due Date must not be earlier than Invoice Date", "You can't override the invoice due date when you
// enter payment schedules.", or a fault whose XPath ends at Due_Date_Override. Each validation error is read
// on its own, including the parsed envelope strong-soap puts on `root`.
export function isDueDateValidationError(value: unknown): boolean {
  const matchesMessage = (text: string) => DUE_DATE_FAULT_MESSAGES.some((pattern) => pattern.test(text));
  if (value && typeof value === 'object') {
    const soapFault = (value as { root?: { Envelope?: { Body?: { Fault?: unknown } } } }).root?.Envelope?.Body?.Fault;
    const faultFound = extractWorkdayValidationErrorDetailsList([value, soapFault]).some((details) =>
      matchesMessage([details.message, details.detailMessage].filter(Boolean).join(' '))
      || DUE_DATE_OVERRIDE_XPATH.test(details.xpath?.trim() ?? ''));
    if (faultFound) return true;
  }
  const validationText = asValidationText(value);
  return matchesMessage(validationText)
    || /\bXpath:\s*\S*\/(?:\w+:)?Due_Date_Override(?:\[\d+\])?(?=\s|$)/i.test(validationText);
}

export function isClosedPurchaseOrderLineError(text: unknown): boolean {
  // Other Purchase_Order_Line_Reference faults (duplicate, canceled, wrong PO) must not unlink lines.
  return /PO that is Closed or Pending Close/i.test(asValidationText(text));
}

const INVALID_ID_VALUE_PATTERN = /Invalid ID value\.?\s+'(.*?)'\s+is not a valid ID value for type\s*=\s*'([^']+)'/gi;

/** The values Workday names as "not a valid ID value for type = ...", with the ID type each was looked up as. */
export function invalidIdValuesIn(text: unknown): Array<{ value: string; type: string }> {
  return [...asValidationText(text).matchAll(INVALID_ID_VALUE_PATTERN)].map((match) => ({ value: match[1].trim(), type: match[2] }));
}

// Workday faults when a PO line is split by quantity and the invoice split rows carry no quantity
// (sum 0) or a quantity it will not accept.
export function isQuantityDistributionSplitError(text: unknown): boolean {
  const validationText = asValidationText(text);
  return (
    /distribution method for the provided purchase order line is .?Quantity/i.test(validationText)
    || /sum of the line split quantities/i.test(validationText)
    || /quantity must be a whole number/i.test(validationText)
  );
}

// Workday faults when a line tied to a quantity-based PO line is submitted with quantity 0.
export function isPositiveQuantityRequiredForPoLineError(text: unknown): boolean {
  return /Enter a quantity that is greater than zero for supplier invoice lines related to purchase order/i.test(asValidationText(text));
}

const INVALID_SHIP_TO_ADDRESS_PATTERN = /Provided Ship[- ]To Address is Invalid for this Supplier Invoice/i;

export function isInvalidShipToAddressError(text: unknown): boolean {
  return INVALID_SHIP_TO_ADDRESS_PATTERN.test(validationHaystack(text));
}

function lineRowPosition(xpath: string | undefined): number | undefined {
  const row = xpath?.match(/Invoice_Line_Replacement_Data\[(\d+)\]/i);
  return row ? Number(row[1]) - 1 : undefined;
}

/**
 * Positions (0-based) of the Invoice_Line_Replacement_Data rows a Ship To fault names. An empty
 * list means the fault is a Ship To fault but no row could be read from it. A structured error is
 * read fault by fault, so a Ship To fault without an Xpath never borrows another fault's row.
 */
export function invalidShipToAddressLinePositions(value: unknown): number[] {
  const positions = new Set<number>();
  const faults = value && typeof value === 'object' ? extractWorkdayValidationErrorDetailsList(value) : [];
  if (faults.length > 0) {
    for (const fault of faults) {
      if (!INVALID_SHIP_TO_ADDRESS_PATTERN.test(`${fault.message ?? ''} ${fault.detailMessage ?? ''}`)) continue;
      const position = lineRowPosition(fault.xpath);
      if (position !== undefined) positions.add(position);
    }
    return [...positions].sort((a, b) => a - b);
  }

  const faultPattern = new RegExp(
    `${INVALID_SHIP_TO_ADDRESS_PATTERN.source}(?:(?!${INVALID_SHIP_TO_ADDRESS_PATTERN.source})[\\s\\S])*?Xpath:\\s*(\\S+)`,
    'gi'
  );
  for (const match of asValidationText(value).matchAll(faultPattern)) {
    const position = lineRowPosition(match[1]);
    if (position !== undefined) positions.add(position);
  }
  return [...positions].sort((a, b) => a - b);
}

export function isSupplierNotAllowedForPurchaseOrderError(value: unknown): boolean {
  return /can['’]?t select this supplier to invoice this purchase order/i.test(validationHaystack(value));
}

export function isDuplicateWorktagTypeError(text: unknown): boolean {
  return /Only one worktag for each type is allowed/i.test(asValidationText(text));
}

export function isConfigurableAttributeValidationError(text: unknown): boolean {
  const validationText = asValidationText(text);
  return (
    /Additional_Fields_Data_Reference/i.test(validationText)
    || /Configurable_Attribute/i.test(validationText)
    || /configurable attribute/i.test(validationText)
  );
}

export function isWorkdayTaskNotAuthorizedError(error: unknown): boolean {
  return /the task submitted is not authorized/i.test(asValidationText(error));
}

export async function recordInvoiceValidationFailure(
  config: InvoiceValidationFailuresConfig | undefined,
  invoiceWorkdayID: string,
  error: unknown
): Promise<void> {
  if (!config || !invoiceWorkdayID) {
    return;
  }

  const errorMessage = summarizeValidationError(error);

  await getDocumentClient().send(new PutCommand({
    TableName: config.tableName,
    Item: {
      invoiceWorkdayID,
      createdAt: new Date().toISOString(),
      errorMessage,
    },
  }));
}

export async function clearInvoiceValidationFailure(
  config: InvoiceValidationFailuresConfig | undefined,
  invoiceWorkdayID: string,
): Promise<void> {
  if (!config || !invoiceWorkdayID) {
    return;
  }

  try {
    await getDocumentClient().send(new DeleteCommand({
      TableName: config.tableName,
      Key: { invoiceWorkdayID },
      ConditionExpression: 'attribute_exists(invoiceWorkdayID)',
    }));
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      return;
    }

    throw error;
  }
}

export async function isInvoiceMarkedForSkip(
  config: InvoiceValidationFailuresConfig | undefined,
  invoiceWorkdayID: string
): Promise<boolean> {
  if (!config || !invoiceWorkdayID) {
    return false;
  }

  const response = await getDocumentClient().send(new GetCommand({
    TableName: config.tableName,
    Key: { invoiceWorkdayID },
    ProjectionExpression: 'invoiceWorkdayID',
  }));

  return typeof response.Item?.invoiceWorkdayID === 'string';
}
