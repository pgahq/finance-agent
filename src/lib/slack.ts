import { debug } from '@pga/logger';
import { buildWorkdayObjectDeeplink } from './workday_deeplink.js';
import { isDeadlineError } from './deadline.js';

// TypeScript types for Slack blocks
interface SlackTextElement {
  type: 'mrkdwn' | 'plain_text';
  text: string;
}

interface SlackSectionBlock {
  type: 'section';
  text: SlackTextElement;
}

interface SlackContextBlock {
  type: 'context';
  elements: SlackTextElement[];
}

interface SlackDividerBlock {
  type: 'divider';
}

interface SlackHeaderBlock {
  type: 'header';
  text: { type: 'plain_text'; text: string };
}

interface SlackImageBlock {
  type: 'image';
  image_url: string;
  alt_text: string;
}

export type SlackBlock = SlackSectionBlock | SlackContextBlock | SlackDividerBlock | SlackHeaderBlock | SlackImageBlock;

const SLACK_SECTION_TEXT_LIMIT = 2900;

function truncateSlackText(text: string, limit = SLACK_SECTION_TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

const LINE_REVIEW_NOTES_SHOWN = 5;

// Invoice-derived text must not form Slack links or mentions such as <!channel>.
function escapeSlackText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Truncating escaped text must not leave half an entity such as "&am" or half an emoji.
function truncateEscapedSlackText(text: string, limit: number): string {
  const truncated = truncateSlackText(text, limit);
  return truncated === text ? text : truncated.replace(/(?:&[a-z]*|[\uD800-\uDBFF])…$/, '…');
}

function appendErrorBlocks(blocks: SlackBlock[], error: any, details?: any): void {
  const errorMessage = isDeadlineError(error)
    ? error.userMessage()
    : typeof error?.message === 'string' && error.message.trim()
      ? error.message.trim()
      : 'Unknown error';
  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: truncateSlackText(`*Error*\n${errorMessage}`) }
  });

  const triggeredBy = triggeredByText(details as unknown);
  if (triggeredBy) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Triggered by* ${triggeredBy}`) }
    });
  }

  const priorFailures = Array.isArray(error?.priorFailures) ? error.priorFailures : [];
  appendPriorFailureBlocks(blocks, priorFailures);

  const slackDetails = errorDetailsForSlack(details);
  if (slackDetails) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: truncateSlackText(`\`\`\`${JSON.stringify(slackDetails, null, 2)}\`\`\``)
        }
      ]
    });
  }
}

function triggeredByText(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const { triggeredByEmail, triggeredByName } = details as Record<string, unknown>;
  const email = typeof triggeredByEmail === 'string' ? triggeredByEmail.trim() : '';
  if (!email) return undefined;
  const name = typeof triggeredByName === 'string' ? triggeredByName.trim() : '';
  return name ? `${name} (${email})` : email;
}

const ERROR_DETAILS_RENDERED_ELSEWHERE = new Set(['conversationUrl', 'triggeredByEmail', 'triggeredByName']);

function errorDetailsForSlack(details: unknown): Record<string, unknown> | undefined {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return undefined;
  }

  const rest = Object.fromEntries(
    Object.entries(details as Record<string, unknown>).filter(([key]) => !ERROR_DETAILS_RENDERED_ELSEWHERE.has(key))
  );
  if (Object.keys(rest).length === 0) {
    return undefined;
  }

  return rest;
}

function appendPriorFailureBlocks(
  blocks: SlackBlock[],
  priorFailures: Array<{ attempt?: number; fallback?: string; message?: string }>
): void {
  if (priorFailures.length === 0) return;
  const lines = priorFailures.map((failure) => {
    const fallback = failure.fallback ? ` (${failure.fallback})` : '';
    return `• Attempt ${failure.attempt ?? '?'}${fallback}: ${failure.message ?? ''}`.trim();
  });
  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: truncateSlackText(`*Prior submit failures*\n${lines.join('\n')}`) }
  });
}

const CHARGE_CHECK_LINE_LIMIT = 500;
const CHARGE_CHECK_MAX_SECTIONS = 4;

function escapeSlackMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Lines quote supplier-controlled invoice descriptions, so each is escaped, capped, and given its
// own section. The section count is bounded and the last line (the submit-time check) is always kept.
function appendLineReviewBlock(blocks: SlackBlock[], lineReview: string[]): void {
  if (lineReview.length === 0) return;
  // Each note gets its own share of the section, so a long note cannot hide the next one.
  const shown = lineReview.slice(0, LINE_REVIEW_NOTES_SHOWN);
  const noteLimit = Math.floor((SLACK_SECTION_TEXT_LIMIT - 20) / shown.length) - 3;
  const notes = shown.map((note) => `• ${truncateEscapedSlackText(escapeSlackText(note), noteLimit)}`);
  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: truncateSlackText(`*Line review*\n${notes.join('\n')}`) }
  });
}

function appendChargeCheckBlock(blocks: SlackBlock[], chargeCheck: string[]): void {
  if (chargeCheck.length === 0) return;
  const shown = chargeCheck.length > CHARGE_CHECK_MAX_SECTIONS
    ? [
        ...chargeCheck.slice(0, CHARGE_CHECK_MAX_SECTIONS - 2),
        `${chargeCheck.length - (CHARGE_CHECK_MAX_SECTIONS - 1)} more amount-check notes are in the Workday note.`,
        chargeCheck[chargeCheck.length - 1],
      ]
    : chargeCheck;
  shown.forEach((line, index) => {
    // Escape before capping so the cap bounds the text Slack receives; drop a cut-off entity.
    const capped = truncateSlackText(escapeSlackMrkdwn(line), CHARGE_CHECK_LINE_LIMIT).replace(/&[a-z]{0,3}…$/, '…');
    const bullet = `• ${capped}`;
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: index === 0 ? `*Amount Check*\n${bullet}` : bullet }
    });
  });
}

function multipleInvoicesMessage(value: unknown): string | undefined {
  const message = (value as { message?: unknown } | undefined)?.message;
  return typeof message === 'string' && message.trim() ? message : undefined;
}

function appendReimbursementManualEntryBlock(blocks: SlackBlock[], entry: Record<string, unknown>): boolean {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? escapeSlackMrkdwn(value.trim()) : undefined);
  const reason = text(entry.reason);
  if (!reason) return false;
  const notConfirmed = new Set(Array.isArray(entry.notConfirmed) ? entry.notConfirmed : []);
  const lines = [
    `Not created: ${reason}.`,
    ...(text(entry.payeeName) ? [`Payee on the form: ${text(entry.payeeName)}`] : []),
    ...(notConfirmed.has('payeeName') ? ['Payee on the form: not confirmed. Read it from the form.'] : []),
    ...(text(entry.formAmount) ? [`Amount to Pay on the form: ${text(entry.formAmount)}`] : []),
    ...(notConfirmed.has('formAmount') ? ['Amount to Pay on the form: not confirmed. Read it from the form.'] : []),
    ...(text(entry.emailAmount) ? [`Amount in the email: ${text(entry.emailAmount)}`] : []),
    ...(notConfirmed.has('emailAmount') ? ['Amount in the email: not confirmed. Read it from the email.'] : []),
    'Nothing was written to Workday. Before entering this reimbursement manually, check this conversation for an invoice already created from the form, so the person is not paid twice.',
  ];
  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: truncateSlackText(`*Reimbursement packet*\n${lines.map((line) => `• ${line}`).join('\n')}`) }
  });
  return true;
}

function creditMemoManualEntryReason(details: unknown): string | undefined {
  const entry = (details as { creditMemoManualEntry?: { reason?: unknown } } | undefined)?.creditMemoManualEntry;
  return typeof entry?.reason === 'string' && entry.reason.trim() ? entry.reason.trim() : undefined;
}

function statementSeriesManualEntry(details: unknown): { reason: string; statements: string[] } | undefined {
  const entry = (details as { statementSeriesManualEntry?: { reason?: unknown; statements?: unknown } } | undefined)?.statementSeriesManualEntry;
  if (typeof entry?.reason !== 'string' || !entry.reason.trim()) return undefined;
  const statements = Array.isArray(entry.statements) ? entry.statements.filter((name): name is string => typeof name === 'string' && name.length > 0) : [];
  return { reason: entry.reason.trim(), statements };
}

function statementSeriesSettledLines(details: unknown): string[] {
  const lines = (details as { statementSeriesSettled?: unknown } | undefined)?.statementSeriesSettled;
  return Array.isArray(lines) ? lines.filter((line): line is string => typeof line === 'string' && line.length > 0) : [];
}

function appendStatementSeriesManualEntryBlock(blocks: SlackBlock[], entry: { reason: string; statements: string[] }): void {
  const lines = [
    `Not created: ${escapeSlackMrkdwn(entry.reason)}.`,
    ...(entry.statements.length ? [`Statements: ${entry.statements.map(escapeSlackMrkdwn).join(', ')}`] : []),
    'Nothing was written to Workday. Booking each statement at its printed balance would pay the carried-forward balance twice, so enter one invoice per statement manually, for what is still owed on each.',
  ];
  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: truncateSlackText(`*Statement series*\n${lines.map((line) => `• ${line}`).join('\n')}`) }
  });
}

function creditAdjustmentLine(details: unknown): string | undefined {
  const line = (details as { creditAdjustment?: { line?: unknown } } | undefined)?.creditAdjustment?.line;
  return typeof line === 'string' && line.trim() ? line.trim() : undefined;
}

function appendCreditMemoManualEntryBlock(blocks: SlackBlock[], reason: string): void {
  const lines = [
    `Not created: ${escapeSlackMrkdwn(reason)}.`,
    'Nothing was written to Workday. A credit memo is entered as a Supplier Invoice Adjustment, never as a regular invoice, so enter this one in Workday manually.',
  ];
  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: truncateSlackText(`*Credit memo*\n${lines.map((line) => `• ${line}`).join('\n')}`) }
  });
}

function appendCreateInvoiceSuccessBlocks(blocks: SlackBlock[], details: Record<string, unknown>): void {
  if (details.reimbursementManualEntry && typeof details.reimbursementManualEntry === 'object'
    && appendReimbursementManualEntryBlock(blocks, details.reimbursementManualEntry as Record<string, unknown>)) {
    return;
  }
  const manualEntryReason = creditMemoManualEntryReason(details);
  if (manualEntryReason) {
    appendCreditMemoManualEntryBlock(blocks, manualEntryReason);
    return;
  }
  const seriesManualEntry = statementSeriesManualEntry(details);
  if (seriesManualEntry) {
    appendStatementSeriesManualEntryBlock(blocks, seriesManualEntry);
    return;
  }
  const seriesSettled = statementSeriesSettledLines(details);
  if (seriesSettled.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Statement series*\n${seriesSettled.map((line) => `• ${escapeSlackMrkdwn(line)}`).join('\n')}`) }
    });
    return;
  }
  const changeLines: string[] = [];
  const fallbackLines: string[] = [];

  const creditLine = creditAdjustmentLine(details);
  if (typeof details.invoiceNumber === 'string' && details.invoiceNumber) {
    changeLines.push(workdayInvoiceChangeLine(details.invoiceNumber, workdayUrlFromDetails(details), creditLine ? 'Workday Credit Adjustment' : undefined));
  }
  if (creditLine) changeLines.push(escapeSlackMrkdwn(creditLine));

  const supplier = details.supplier as {
    status?: string;
    resolvedName?: string;
    isDefault?: boolean;
    purchaseOrderNumber?: string;
    review?: string;
  } | undefined;
  if (supplier?.isDefault) {
    fallbackLines.push('Default supplier — no match found in Workday');
  } else if (supplier?.resolvedName) {
    const how = supplier.status === 'found' ? 'identified'
      : supplier.status === 'po' ? `from ${supplier.purchaseOrderNumber ?? 'PO'}`
      : (supplier.status ?? 'set');
    changeLines.push(`*Supplier* → ${supplier.resolvedName} (${how})`);
  }
  if (supplier?.review) fallbackLines.push(escapeSlackMrkdwn(supplier.review));

  const company = details.company as {
    appliedFrom?: string;
    appliedName?: string;
    appliedReferenceId?: string;
    emailOrigin?: string;
    review?: string;
  } | undefined;
  if (company?.appliedName) {
    const emailSource = company.emailOrigin === 'name'
      ? 'named in email'
      : company.emailOrigin === 'reference'
        ? 'copied from the coding reference invoice'
      : company.emailOrigin === 'form'
        ? `from the reimbursement form's coding${company.appliedReferenceId ? ` \`${company.appliedReferenceId}\`` : ''}`
        : `from email coding${company.appliedReferenceId ? ` \`${company.appliedReferenceId}\`` : ''}`;
    const from = company.appliedFrom === 'recommended' ? 'from invoice bill-to'
      : company.appliedFrom === 'po' ? 'from PO'
      : company.appliedFrom === 'email' ? emailSource
      : company.appliedFrom === 'default' ? 'default'
      : (company.appliedFrom ?? 'set');
    changeLines.push(`*Company* → ${company.appliedName} (${from})`);
  }
  if (company?.review) fallbackLines.push(escapeSlackMrkdwn(company.review));

  const extracted = details.extracted as {
    invoiceDate?: string;
    dueDate?: string;
    dueDateNotApplied?: boolean;
    amountDue?: string;
    amountDueNote?: string;
    /** A non-USD currency submitted as Currency_Reference; absent for USD and for a fallback to USD. */
    currency?: string;
    suppliersInvoiceNumber?: string;
    freightAmount?: string;
    taxAmount?: string;
    /** The tax was computed from the printed rate, not read from a printed tax amount. */
    taxComputedFromRate?: boolean;
    freightCleared?: boolean;
    taxCleared?: boolean;
    purchaseOrderNumber?: string;
    purchaseOrderSource?: string;
    purchaseOrderLine?: number;
    invoicePurchaseOrderNumber?: string;
    emailPurchaseOrderNumber?: string;
    purchaseOrderNotLinked?: boolean;
    paymentTerms?: string;
  } | undefined;
  if (extracted?.invoiceDate) changeLines.push(`*Invoice Date* → ${extracted.invoiceDate}`);
  if (extracted?.dueDate) changeLines.push(dueDateChangeLine(extracted.dueDate, extracted.dueDateNotApplied));
  if (extracted?.amountDue) changeLines.push(`*Amount Due* → ${extracted.amountDue}${extracted.amountDueNote ? ` (${extracted.amountDueNote})` : ''}`);
  if (extracted?.currency) changeLines.push(`*Currency* → ${escapeSlackMrkdwn(extracted.currency)}`);
  if (extracted?.suppliersInvoiceNumber) changeLines.push(`*Supplier Invoice #* → ${extracted.suppliersInvoiceNumber}`);
  if (extracted?.freightCleared) changeLines.push('*Freight* → none');
  else if (extracted?.freightAmount) changeLines.push(`*Freight* → ${extracted.freightAmount}`);
  if (extracted?.taxCleared) changeLines.push('*Tax* → none');
  else if (extracted?.taxAmount) changeLines.push(`*Tax* → ${extracted.taxAmount}${extracted.taxComputedFromRate ? ' (computed from printed rate)' : ''}`);
  if (extracted?.purchaseOrderNumber) {
    const line = extracted.purchaseOrderLine ? ` Line ${extracted.purchaseOrderLine}` : '';
    const replaced = extracted.invoicePurchaseOrderNumber
      ? `; invoice shows ${extracted.invoicePurchaseOrderNumber}`
      : extracted.emailPurchaseOrderNumber ? `; email shows ${extracted.emailPurchaseOrderNumber}` : '';
    const source = extracted.purchaseOrderSource === 'note' ? ` (from Intercom note${replaced})`
      : extracted.purchaseOrderSource === 'conversation' ? ` (from email or conversation${replaced})`
      : '';
    const linked = extracted.purchaseOrderNotLinked ? ' · coded from PO, not linked to PO lines' : '';
    changeLines.push(`*PO #* → ${extracted.purchaseOrderNumber}${line}${source}${linked}`);
  }
  if (extracted?.paymentTerms) changeLines.push(`*Payment Terms* → ${escapeSlackMrkdwn(extracted.paymentTerms)}`);

  const assigneeName = typeof details.assigneeName === 'string' ? details.assigneeName : undefined;
  const assigneeEmail = typeof details.assigneeEmail === 'string' ? details.assigneeEmail : undefined;
  const assigneeWorkdayId = typeof details.assigneeWorkdayId === 'string' ? details.assigneeWorkdayId : undefined;
  if (assigneeName || assigneeEmail) {
    const person = assigneeName && assigneeEmail
      ? `${assigneeName} (${assigneeEmail})`
      : (assigneeName ?? assigneeEmail);
    const appliedFallbacksPreview = Array.isArray(details.appliedFallbacks)
      ? details.appliedFallbacks.filter((label): label is string => typeof label === 'string')
      : [];
    const assigneeOmitted = appliedFallbacksPreview.includes('omitted assignee');
    if (assigneeOmitted) {
      changeLines.push(`*Assignee* → not applied in Workday (${person})`);
    } else if (assigneeWorkdayId) {
      changeLines.push(`*Assignee* → ${person}`);
    } else if (assigneeEmail) {
      changeLines.push(`*Assignee* → not set (${person}; no cache match)`);
    }
  }

  const appliedFallbacks = Array.isArray(details.appliedFallbacks)
    ? details.appliedFallbacks.filter((label): label is string => typeof label === 'string')
    : [];
  fallbackLines.push(...appliedFallbacks);

  if (changeLines.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Changes*\n${changeLines.map((line) => `• ${line}`).join('\n')}`) }
    });
  }
  const multipleInvoices = multipleInvoicesMessage(details.multipleInvoices);
  if (multipleInvoices) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Multiple invoices in one PDF*\n${escapeSlackText(multipleInvoices)}`) }
    });
  }
  const reimbursementLines = Array.isArray(details.reimbursement)
    ? details.reimbursement.filter((line): line is string => typeof line === 'string')
    : [];
  if (reimbursementLines.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Reimbursement*\n${reimbursementLines.map((line) => `• ${escapeSlackMrkdwn(line)}`).join('\n')}`) }
    });
  }
  if (fallbackLines.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Fallbacks Applied*\n${fallbackLines.map((line) => `• ${line}`).join('\n')}`) }
    });
  }

  const chargeCheck = Array.isArray(details.chargeCheck)
    ? details.chargeCheck.filter((line): line is string => typeof line === 'string')
    : [];
  appendChargeCheckBlock(blocks, chargeCheck);

  const priorFailures = Array.isArray(details.priorFailures) ? details.priorFailures : [];
  appendPriorFailureBlocks(
    blocks,
    priorFailures as Array<{ attempt?: number; fallback?: string; message?: string }>
  );

  const lineReview = Array.isArray(details.lineReview)
    ? details.lineReview.filter((note): note is string => typeof note === 'string' && note.length > 0)
    : [];
  if (details.skipped !== true) appendLineReviewBlock(blocks, lineReview);

  const deposit = Array.isArray(details.deposit)
    ? details.deposit.filter((line): line is string => typeof line === 'string' && line.length > 0)
    : [];
  if (deposit.length && details.skipped !== true) {
    const lines = deposit.map((line) => `• ${escapeSlackText(line)}`);
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Deposit*\n${lines.join('\n')}`) }
    });
  }

  const balanceInvoice = Array.isArray(details.balanceInvoice)
    ? details.balanceInvoice.filter((line): line is string => typeof line === 'string' && line.length > 0)
    : [];
  if (balanceInvoice.length && details.skipped !== true) {
    const lines = balanceInvoice.map((line) => `• ${escapeSlackText(line)}`);
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Balance invoice*\n${lines.join('\n')}`) }
    });
  }

  const statementSeries = Array.isArray(details.statementSeries)
    ? details.statementSeries.filter((line): line is string => typeof line === 'string' && line.length > 0)
    : [];
  if (statementSeries.length && details.skipped !== true) {
    const lines = statementSeries.map((line) => `• ${escapeSlackText(line)}`);
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Statement series*\n${lines.join('\n')}`) }
    });
  }

  const budgetSplit = Array.isArray(details.budgetSplit)
    ? details.budgetSplit.filter((line): line is string => typeof line === 'string' && line.length > 0)
    : [];
  if (budgetSplit.length && details.skipped !== true) {
    const lines = budgetSplit.map((line) => `• ${escapeSlackText(line)}`);
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Coding split*\n${lines.join('\n')}`) }
    });
  }

  if (details.skipped === true && typeof details.skipReason === 'string' && details.skipReason) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Skipped*\n${details.skipReason}`) }
    });
  }

  const unreadableFiles = Array.isArray(details.unreadableAttachments)
    ? (details.unreadableAttachments as unknown[]).filter((name): name is string => typeof name === 'string' && name.length > 0)
    : [];
  if (unreadableFiles.length && details.skipped !== true) {
    const lines = unreadableFiles.map((name) => `• ${escapeSlackText(name)} could not be opened; nothing was read from it`);
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Not read*\n${lines.join('\n')}`) }
    });
  }

  const attachment = details.attachment as { fileName?: string } | undefined;
  const clusterFiles = Array.isArray(details.attachments)
    ? (details.attachments as Array<{ fileName?: string; kind?: string }>)
      .map((file) => (file.kind ? `${file.fileName} (${file.kind})` : file.fileName))
      .filter((name): name is string => Boolean(name))
    : [];
  const unrelatedFiles = Array.isArray(details.unrelatedAttachments)
    ? (details.unrelatedAttachments as unknown[]).filter((name): name is string => typeof name === 'string')
    : [];
  const supersededFiles = Array.isArray(details.supersededAttachments)
    ? (details.supersededAttachments as unknown[]).filter((name): name is string => typeof name === 'string')
    : [];
  const slackDetails: Record<string, unknown> = {
    ...(typeof details.invoiceNumber === 'string' && details.invoiceNumber ? { invoiceNumber: details.invoiceNumber } : {}),
    ...(typeof details.invoiceWID === 'string' ? { invoiceWID: details.invoiceWID } : {}),
    ...(attachment?.fileName ? { fileName: attachment.fileName } : {}),
    ...(clusterFiles.length > 1 ? { files: clusterFiles } : {}),
    ...(unrelatedFiles.length ? { unrelatedAttachments: unrelatedFiles } : {}),
    ...(supersededFiles.length ? { supersededAttachments: supersededFiles } : {}),
    ...(typeof details.conversationTranscriptFileName === 'string' && details.conversationTranscriptFileName
      ? { conversationTranscriptFileName: details.conversationTranscriptFileName }
      : {}),
    ...(details.updated === true && Array.isArray(details.newAttachments)
      ? { newAttachments: (details.newAttachments as unknown[]).filter((name): name is string => typeof name === 'string') }
      : {}),
    ...(typeof details.replacesCanceledInvoice === 'string' && details.replacesCanceledInvoice
      ? { replacesCanceledInvoice: details.replacesCanceledInvoice }
      : {}),
    ...(details.skipped === true ? { skipped: true } : {}),
    ...(details.registrySync === 'failed' ? { registrySync: 'failed' } : {}),
    ...(details.snapshotSync === 'failed' ? { snapshotSync: 'failed' } : {}),
    ...(typeof details.conversationId === 'string' ? { conversationId: details.conversationId } : {}),
    ...(typeof details.lineCount === 'number' ? { lineCount: details.lineCount } : {}),
  };
  if (Object.keys(slackDetails).length > 0) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: truncateSlackText(`\`\`\`${JSON.stringify(slackDetails, null, 2)}\`\`\``)
        }
      ]
    });
  }
}

function invoiceWorkdayIdFromDetails(details?: unknown): string | undefined {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const record = details as Record<string, unknown>;
  if (typeof record.invoiceWID === 'string' && record.invoiceWID.trim()) return record.invoiceWID.trim();
  if (typeof record.workdayId === 'string' && record.workdayId.trim()) return record.workdayId.trim();
  return undefined;
}

function workdayUrlFromDetails(details?: unknown): string | undefined {
  return buildWorkdayObjectDeeplink(invoiceWorkdayIdFromDetails(details));
}

function workdayInvoiceChangeLine(invoiceNumber: string, workdayUrl?: string, label = 'Workday Invoice'): string {
  if (workdayUrl) return `*${label}* → <${workdayUrl}|${invoiceNumber}>`;
  return `*${label}* → \`${invoiceNumber}\``;
}

function appendNotificationLinks(
  blocks: SlackBlock[],
  options: { conversationUrl?: string; workdayUrl?: string } = {}
): void {
  const links: string[] = [];
  if (options.workdayUrl) {
    links.push(`<${options.workdayUrl}|View in Workday>`);
  }
  if (options.conversationUrl) {
    links.push(`<${options.conversationUrl}|View Intercom conversation>`);
  }
  const logUrl = buildCloudWatchLogUrl();
  if (logUrl) {
    links.push(`<${logUrl}|View CloudWatch logs>`);
  }
  if (links.length === 0) return;

  blocks.push({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: links.join(' · ') }]
  });
}

function buildCloudWatchLogUrl(): string | undefined {
  const region = process.env.AWS_REGION;
  const logGroup = process.env.AWS_LAMBDA_LOG_GROUP_NAME;
  const logStream = process.env.AWS_LAMBDA_LOG_STREAM_NAME;
  if (!region || !logGroup || !logStream) return undefined;

  // CloudWatch console deep-links use double-percent-encoding with $ instead of %
  const encode = (s: string) => encodeURIComponent(encodeURIComponent(s)).replace(/%/g, '$');

  return `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#logsV2:log-groups/log-group/${encode(logGroup)}/log-events/${encode(logStream)}`;
}

interface SlackSendResult {
  ok: boolean;
  /** HTTP status when Slack answered; unset for network errors. */
  status?: number;
  /** Slack's error body, such as `invalid_blocks`. */
  error?: string;
  /** Slack's error code alone (`not_in_channel`), or `timeout`; safe to put in an operator alert. */
  code?: string;
}

function fallbackText(blocks: SlackBlock[]): string {
  const first = blocks[0];
  return first?.type === 'section'
    ? first.text.text.replace(/\*([^*]+)\*/g, '$1')
    : first?.type === 'header' ? first.text.text : 'Slack notification';
}

async function sendSlackMessage(blocks: SlackBlock[]): Promise<SlackSendResult> {
  try {
    const webhookUrl = process.env.SLACK_WEBHOOK_URL;
    if (!webhookUrl) {
      debug('SLACK_WEBHOOK_URL environment variable not set - skipping Slack notification');
      return { ok: false };
    }

    const payload = {
      text: fallbackText(blocks),
      blocks
    };

    debug('Slack webhook payload:', JSON.stringify(payload, null, 2));

    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const error = await response.text().catch(() => '');
      debug('Slack webhook request failed', { status: response.status, statusText: response.statusText, error });
      return { ok: false, status: response.status, error };
    }

    debug('Slack notification sent successfully');
    return { ok: true };
  } catch (error) {
    debug('Error sending Slack notification:', error);
    // Don't throw - we don't want Slack failures to break the main process
    return { ok: false };
  }
}

export const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';
// A daily run sends up to 42 messages about a second apart inside ScoreDigest's 300 s timeout, so one stalled
// request must give up well before that.
export const SLACK_API_TIMEOUT_MS = 5000;
const SLACK_TS_PATTERN = /^\d+\.\d+$/;
// Slack names the failed image block as "downloading image failed [json-pointer:/blocks/N/image_url]".
const SLACK_IMAGE_REJECTION_PATTERN = /downloading image|json-pointer:\/blocks\/\d+\/image_url/i;
const SLACK_ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;
/** chat.postMessage allows about one message per second per channel. */
export const SLACK_POST_GAP_MS = 1100;

export interface SlackChannelTarget {
  token: string | undefined;
  channel: string | undefined;
  /** Posts as a reply in this message's thread. */
  threadTs?: string;
}

export interface SlackChannelPostResult {
  /** Slack posted the message. */
  ok: boolean;
  /**
   * The posted message's timestamp, which replies use as `thread_ts`. Unset when Slack posted without a usable
   * timestamp, so a caller that needs a thread must treat the post as failed rather than reply unthreaded.
   */
  ts?: string;
  /** Why the message was not posted, such as Slack's `not_in_channel`; never includes the token. */
  error?: string;
}

/** Audit posts carry invoice values, so their payloads are not logged. */
async function sendChatMessage(
  blocks: SlackBlock[],
  target: { token: string; channel: string; threadTs?: string }
): Promise<SlackSendResult & { ts?: string; imageRejected?: boolean; retryAfterMs?: number }> {
  const signal = AbortSignal.timeout(SLACK_API_TIMEOUT_MS);
  try {
    debug('Posting Slack message', { channel: target.channel, thread: Boolean(target.threadTs), blocks: blocks.length });
    const response = await fetch(SLACK_POST_MESSAGE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${target.token}`,
      },
      body: JSON.stringify({
        channel: target.channel,
        text: fallbackText(blocks),
        blocks,
        ...(target.threadTs ? { thread_ts: target.threadTs } : {}),
        unfurl_links: false,
        unfurl_media: false,
      }),
      signal,
    });
    if (!response.ok) {
      debug('Slack chat.postMessage request failed', { status: response.status, statusText: response.statusText });
      if (response.status === 429) {
        const seconds = Number(response.headers?.get?.('retry-after'));
        return { ok: false, status: 429, code: 'ratelimited', ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterMs: seconds * 1000 } : {}) };
      }
      return { ok: false, status: response.status };
    }
    const body = await response.json().catch(() => undefined) as
      | { ok?: unknown; ts?: unknown; error?: unknown; errors?: unknown; response_metadata?: { messages?: unknown } }
      | undefined;
    if (body?.ok !== true) {
      const code = typeof body?.error === 'string' && SLACK_ERROR_CODE_PATTERN.test(body.error) ? body.error : 'unreadable_response';
      // Slack's detail text can echo message content, so it only decides the image resend and is never returned or logged.
      const details = [body?.errors, body?.response_metadata?.messages]
        .flatMap((list) => (Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : []));
      const imageRejected = code === 'invalid_blocks' && details.some((detail) => SLACK_IMAGE_REJECTION_PATTERN.test(detail));
      debug('Slack chat.postMessage was rejected', { status: response.status, code });
      return { ok: false, status: response.status, code, imageRejected };
    }
    // ok: true means Slack posted the message; a ts that is not a Slack timestamp is left out so no reply threads under it.
    const ts = typeof body.ts === 'string' && SLACK_TS_PATTERN.test(body.ts) ? body.ts : undefined;
    if (!ts) debug('Slack chat.postMessage answered ok without a usable message ts', { status: response.status });
    return { ok: true, status: response.status, ...(ts ? { ts } : {}) };
  } catch (error) {
    debug('Error sending Slack message:', error);
    return { ok: false, ...(signal.aborted ? { code: 'timeout' } : {}) };
  }
}

/**
 * Posts blocks to one channel with a bot token (for example the audit channel). Never throws, and never
 * falls back to the per-invoice webhook when the token or channel is not configured.
 */
export async function postSlackChannelMessage(blocks: SlackBlock[], target: SlackChannelTarget): Promise<SlackChannelPostResult> {
  const token = target.token?.trim();
  const channel = target.channel?.trim();
  const { threadTs } = target;
  if (!token || !channel) {
    debug('Slack bot token or channel not set - skipping Slack message', { token: Boolean(token), channel: Boolean(channel) });
    return { ok: false, error: 'bot token or channel not set' };
  }
  if (threadTs !== undefined && !SLACK_TS_PATTERN.test(threadTs)) {
    debug('Slack thread ts is not a Slack timestamp - skipping Slack message');
    return { ok: false, error: 'thread ts is not a Slack timestamp' };
  }
  let first = await sendChatMessage(blocks, { token, channel, threadTs });
  // A 429 means Slack did not post the message, so one resend after its Retry-After cannot duplicate it.
  if (first.status === 429 && first.retryAfterMs !== undefined && first.retryAfterMs <= SLACK_API_TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(SLACK_POST_GAP_MS, first.retryAfterMs ?? 0)));
    first = await sendChatMessage(blocks, { token, channel, threadTs });
  }
  if (first.ok) return { ok: true, ts: first.ts };
  // Slack answers ok: false and posts nothing when it cannot download an image block, and names the image in the
  // error details; any other failure may have been delivered (a timeout or server error), so it is not resent.
  const withoutImages = blocks.filter((block) => block.type !== 'image');
  if (!first.imageRejected || withoutImages.length === blocks.length) return { ok: false, error: failureReason(first) };
  debug('Slack rejected a message with an image; resending without it', { code: first.code });
  await new Promise((resolve) => setTimeout(resolve, SLACK_POST_GAP_MS));
  const retry = await sendChatMessage(withoutImages, { token, channel, threadTs });
  return retry.ok ? { ok: true, ts: retry.ts } : { ok: false, error: failureReason(retry) };
}

function failureReason(result: SlackSendResult): string {
  if (result.code) return result.code;
  return result.status ? `HTTP ${result.status}` : 'request failed';
}

function appendShadowClusteringBlocks(blocks: SlackBlock[], details: Record<string, unknown>): void {
  const lines: string[] = [];
  const clusters = Array.isArray(details.clusters) ? details.clusters as Array<Record<string, unknown>> : [];
  clusters.forEach((cluster, index) => {
    const fallback = cluster.fallback === true ? ' _(no invoice found; best guess)_' : '';
    lines.push(`*Invoice ${index + 1}:* ${String(cluster.invoice)}${fallback}`);
    if (Array.isArray(cluster.supporting)) {
      for (const file of cluster.supporting) lines.push(`    ↳ ${String(file)}`);
    }
  });
  if (Array.isArray(details.unrelated) && details.unrelated.length) {
    lines.push(`*Not attached:* ${details.unrelated.map(String).join(', ')}`);
  }
  if (lines.length) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: truncateSlackText(lines.join('\n')) } });
  }
  if (typeof details.note === 'string') {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: details.note }] });
  }
}

/**
 * Send notification for any Lambda operation result
 */
export async function notifyResult(
  lambdaName: string,
  status: 'success' | 'error',
  processingTime?: number,
  details?: any,
  error?: any,
  context?: string
): Promise<void> {
  const statusEmoji = status === 'success' ? '✅' : '🚨';
  const statusText = status === 'success' ? 'successfully' : 'with error';

  // Format processing time
  const timeText = processingTime ? `${(processingTime / 1000).toFixed(2)}s` : 'unknown time';

  const createdInvoiceNumber = lambdaName === 'create_invoice' && status === 'success'
    && typeof details?.invoiceNumber === 'string'
    && details.invoiceNumber
    ? details.invoiceNumber
    : undefined;
  const createDetails = lambdaName === 'create_invoice' && status === 'success'
    ? details as {
      invoiceWID?: unknown;
      updated?: unknown;
      skipped?: unknown;
      needsManualReview?: unknown;
      canceledNotReplaced?: unknown;
      inProgressElsewhere?: unknown;
      reimbursementManualEntry?: unknown;
      creditMemoManualEntry?: unknown;
      statementSeriesManualEntry?: unknown;
      statementSeriesSettled?: unknown;
    } | undefined
    : undefined;
  // Resend outcomes must stay visible even when Workday returned no invoice number, so fall back to the WID.
  const resendInvoiceLabel = createdInvoiceNumber
    ?? (typeof createDetails?.invoiceWID === 'string' && createDetails.invoiceWID ? createDetails.invoiceWID : undefined);
  const updatedInvoice = createDetails?.updated === true;
  const skippedInvoice = createDetails?.skipped === true;
  const needsManualReview = skippedInvoice && createDetails?.needsManualReview === true;
  const skipLabel = createDetails?.inProgressElsewhere === true
    ? 'another run is processing it'
    : createDetails?.canceledNotReplaced === true ? 'canceled; not replaced' : 'nothing new';
  const reimbursementManualEntry = Boolean(createDetails?.reimbursementManualEntry);
  const creditMemoManualEntry = Boolean(creditMemoManualEntryReason(createDetails));
  const seriesManualEntry = Boolean(statementSeriesManualEntry(createDetails));
  const seriesSettled = statementSeriesSettledLines(createDetails).length > 0;
  const createdLabel = creditAdjustmentLine(createDetails ?? details) ? 'credit adjustment ' : '';
  const invoiceRef = resendInvoiceLabel ? ` for \`${resendInvoiceLabel}\`` : '';

  const shadowDetails = lambdaName === 'create_invoice_shadow' && status === 'success'
    ? details as { wouldCreateInvoices?: unknown; attachments?: unknown } | undefined
    : undefined;
  const shadowInvoiceCount = typeof shadowDetails?.wouldCreateInvoices === 'number'
    ? shadowDetails.wouldCreateInvoices
    : undefined;
  const shadowPlan = shadowInvoiceCount !== undefined;
  const shadowPdfCount = Array.isArray(shadowDetails?.attachments) ? shadowDetails.attachments.length : 0;

  // Build the main message
  let mainMessage = error && isDeadlineError(error)
    ? `⏱️ *${lambdaName}* ran out of time after ${timeText}`
    : shadowPlan
    ? `👀 *${lambdaName}* would create ${shadowInvoiceCount} invoice${shadowInvoiceCount === 1 ? '' : 's'} from ${shadowPdfCount} PDF${shadowPdfCount === 1 ? '' : 's'} (shadow: nothing written) in ${timeText}`
    : reimbursementManualEntry
    ? `⚠️ *${lambdaName}* found a reimbursement packet it cannot book; enter it manually (no invoice created) in ${timeText}`
    : creditMemoManualEntry
    ? `⚠️ *${lambdaName}* found a credit memo it cannot book; enter it manually (nothing created) in ${timeText}`
    : seriesManualEntry
    ? `⚠️ *${lambdaName}* found several statements it cannot book; enter them manually (nothing created) in ${timeText}`
    : seriesSettled
    ? `⚠️ *${lambdaName}* skipped a statement already paid by a later statement (no invoice for it) in ${timeText}`
    : needsManualReview
    ? `⚠️ *${lambdaName}* needs manual review${invoiceRef} (resend not applied) in ${timeText}`
    : skippedInvoice
      ? `⏭️ *${lambdaName}* skipped resend${invoiceRef} (${skipLabel}) in ${timeText}`
      : updatedInvoice
        ? `${statusEmoji} *${lambdaName}* updated${resendInvoiceLabel ? ` \`${resendInvoiceLabel}\`` : ' invoice'} in ${timeText}`
        : createdInvoiceNumber
          ? ((details as { amountMismatch?: unknown } | undefined)?.amountMismatch === true
            ? `⚠️ *${lambdaName}* created ${createdLabel}\`${createdInvoiceNumber}\` with an amount mismatch (review before approving) in ${timeText}`
            : multipleInvoicesMessage((details as { multipleInvoices?: unknown } | undefined)?.multipleInvoices)
              ? `⚠️ *${lambdaName}* created ${createdLabel}\`${createdInvoiceNumber}\` from a PDF with more than one invoice (enter the rest manually) in ${timeText}`
              : `${statusEmoji} *${lambdaName}* created ${createdLabel}\`${createdInvoiceNumber}\` in ${timeText}`)
          : `${statusEmoji} *${lambdaName}* function ran *${statusText}* in ${timeText}`;

  if (context) {
    mainMessage += ` for ${context}`;
  }

  const blocks: SlackBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: mainMessage
      }
    }
  ];

  if (error) {
    appendErrorBlocks(blocks, error, details);
  } else if (shadowPlan) {
    appendShadowClusteringBlocks(blocks, details as Record<string, unknown>);
  } else if (lambdaName === 'create_invoice' && details && typeof details === 'object') {
    appendCreateInvoiceSuccessBlocks(blocks, details as Record<string, unknown>);
  } else if (details) {
    const jsonString = JSON.stringify(details, null, 2);
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: truncateSlackText(`\`\`\`${jsonString}\`\`\``)
        }
      ]
    });
  }

  appendNotificationLinks(blocks, {
    conversationUrl: typeof details?.conversationUrl === 'string' ? details.conversationUrl : undefined,
    workdayUrl: workdayUrlFromDetails(details),
  });

  await sendSlackMessage(blocks);
}

export interface EnrichmentNotification {
  processingTime: number;
  invoiceNumber?: string;
  invoiceWID?: string;
  canModify: boolean;
  supplier: {
    status: string;
    resolvedName?: string;
    existingName?: string;
    isDefault: boolean;
    /** Set when the invoice was submitted with its PO's supplier instead of the supplier it resolved to. */
    purchaseOrder?: { name: string; purchaseOrderNumber: string; review?: string };
    /** A supplier review line that does not replace the supplier shown, such as a closed PO's unrelated supplier. */
    review?: string;
  };
  company?: {
    status: string;
    existingName?: string;
    recommendedName?: string;
    appliedFromEmail?: boolean;
    emailOrigin?: 'code' | 'name' | 'form' | 'reference';
    review?: string;
    appliedName?: string;
    appliedReferenceId?: string;
  };
  extracted: {
    invoiceDate?: string;
    /** The due date printed on the invoice; dueDateNotApplied means it was not sent as Due_Date_Override. */
    dueDate?: string;
    dueDateNotApplied?: boolean;
    amountDue?: string;
    amountDueNote?: string;
    suppliersInvoiceNumber?: string;
    freightAmount?: string;
    taxAmount?: string;
    /** The tax was computed from the printed rate, not read from a printed tax amount. */
    taxComputedFromRate?: boolean;
    freightCleared?: boolean;
    taxCleared?: boolean;
    purchaseOrderNumber?: string;
    /** Set when the email PO replaced a different PO printed on the invoice. */
    invoicePurchaseOrderNumber?: string;
    paymentTerms?: string;
  };
  poLineCount?: number;
  /** Duplicate charge lines removed, or lines + freight + tax that do not match the amount due. */
  chargeCheck?: string[];
  /** Review notes about lines the agent left off or could not itemize; the Workday note carries the same text. */
  lineReview?: string[];
  suggestedCostCenters?: Array<{ code?: string | null; name: string }>;
  /** One line per budget the invoice was split into from the email's coding. */
  budgetSplit?: string[];
  /** Why the email's budget split was not applied. */
  budgetSplitReview?: string;
  priorFailures?: Array<{ attempt: number; fallback?: string; message: string }>;
  appliedFallbackLabels?: string[];
  /** The scoring snapshot for this write could not be saved; the invoice itself was processed. */
  snapshotSync?: 'failed';
  fallbacks: {
    defaultSupplier: boolean;
    fallbackFund?: string;
    fallbackCostCenter?: string;
    fallbackLineOfBusiness?: string;
    fallbackPaymentTerms?: boolean;
    /** Closed-PO and consumed-PO-line notes for dropped Purchase_Order_Line_Reference values. */
    purchaseOrderLineNotes?: string;
  };
}

function dueDateChangeLine(dueDate: string, notApplied?: boolean): string {
  const shown = escapeSlackMrkdwn(dueDate);
  return notApplied ? `*Due Date* → not applied (invoice shows ${shown})` : `*Due Date* → ${shown}`;
}

export async function notifyEnrichmentResult(notification: EnrichmentNotification): Promise<void> {
  const { processingTime, invoiceNumber, invoiceWID, canModify, supplier, company, extracted, poLineCount, chargeCheck, lineReview, suggestedCostCenters, budgetSplit, budgetSplitReview, priorFailures, fallbacks, appliedFallbackLabels } = notification;
  const workdayUrl = buildWorkdayObjectDeeplink(invoiceWID);

  const timeText = `${(processingTime / 1000).toFixed(2)}s`;
  const blocks: SlackBlock[] = [];
  const processedHeadline = invoiceNumber
    ? `✅ *enrich_invoice* processed \`${invoiceNumber}\` in ${timeText}`
    : `✅ *enrich_invoice* processed in ${timeText}`;

  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: processedHeadline }
  });

  const changeLines: string[] = [];
  const verifiedLines: string[] = [];
  const fallbackLines: string[] = [];

  if (invoiceNumber) {
    changeLines.push(workdayInvoiceChangeLine(invoiceNumber, workdayUrl));
  }

  // Supplier
  if (canModify && supplier.purchaseOrder) {
    changeLines.push(`*Supplier* → ${supplier.purchaseOrder.name} (from ${supplier.purchaseOrder.purchaseOrderNumber})`);
    if (supplier.purchaseOrder.review) fallbackLines.push(escapeSlackMrkdwn(supplier.purchaseOrder.review));
  } else switch (supplier.status) {
    case 'found':
      changeLines.push(`*Supplier* → ${supplier.resolvedName ?? 'Unknown'} (identified)`);
      break;
    case 'different':
      changeLines.push(`*Supplier* → ${supplier.resolvedName ?? 'Unknown'} (was: ${supplier.existingName ?? 'previous supplier'})`);
      break;
    case 'matching':
      verifiedLines.push(`*Supplier* · ${supplier.resolvedName ?? supplier.existingName ?? 'Unknown'} (matching)`);
      break;
    default:
      if (!fallbacks.defaultSupplier) changeLines.push(`*Supplier* · ${supplier.status}`);
  }
  if (supplier.review) fallbackLines.push(escapeSlackMrkdwn(supplier.review));

  if (company?.appliedFromEmail) {
    const label = company.appliedName ?? company.appliedReferenceId ?? 'Unknown';
    const code = company.appliedReferenceId ? ` (\`${company.appliedReferenceId}\`)` : '';
    changeLines.push(`*Company* → ${label}${code} ${company.emailOrigin === 'name' ? 'named in email' : company.emailOrigin === 'reference' ? 'copied from the coding reference invoice' : company.emailOrigin === 'form' ? "from the reimbursement form's coding" : 'from email coding'}`);
    if (company.review) fallbackLines.push(escapeSlackMrkdwn(company.review));
  } else {
    switch (company?.status) {
      case 'different':
        changeLines.push(`*Company* → ${company.recommendedName ?? 'Unknown'} (was: ${company.existingName ?? 'previous company'})`);
        break;
      case 'matching':
        verifiedLines.push(`*Company* · ${company.existingName ?? 'Unknown'} (matching)`);
        break;
      case 'uncertain':
        verifiedLines.push(`*Company* · uncertain`);
        break;
    }
  }

  if (extracted.invoiceDate) changeLines.push(`*Invoice Date* → ${extracted.invoiceDate}`);
  if (extracted.dueDate) changeLines.push(dueDateChangeLine(extracted.dueDate, extracted.dueDateNotApplied));
  if (extracted.amountDue) changeLines.push(`*Amount Due* → ${extracted.amountDue}${extracted.amountDueNote ? ` (${extracted.amountDueNote})` : ''}`);
  if (extracted.suppliersInvoiceNumber) changeLines.push(`*Supplier Invoice #* → ${extracted.suppliersInvoiceNumber}`);
  if (extracted.freightCleared) changeLines.push('*Freight* → none');
  else if (extracted.freightAmount) changeLines.push(`*Freight* → ${extracted.freightAmount}`);
  if (extracted.taxCleared) changeLines.push('*Tax* → none');
  else if (extracted.taxAmount) changeLines.push(`*Tax* → ${extracted.taxAmount}${extracted.taxComputedFromRate ? ' (computed from printed rate)' : ''}`);
  if (extracted.purchaseOrderNumber) {
    const lineSuffix = poLineCount !== undefined ? ` · ${poLineCount} line${poLineCount !== 1 ? 's' : ''} from PO` : '';
    const source = extracted.invoicePurchaseOrderNumber ? ` (from email; invoice shows ${extracted.invoicePurchaseOrderNumber})` : '';
    changeLines.push(`*PO #* → ${extracted.purchaseOrderNumber}${source}${lineSuffix}`);
  }
  if (extracted.paymentTerms) changeLines.push(`*Payment Terms* → ${escapeSlackMrkdwn(extracted.paymentTerms)}`);
  if (suggestedCostCenters?.length) {
    const formatted = suggestedCostCenters.map(cc => cc.code ? `${cc.name} (${cc.code})` : cc.name).join(', ');
    changeLines.push(`*Cost Center* → ${formatted}`);
  }

  if (canModify && fallbacks.defaultSupplier) {
    fallbackLines.push(`Default supplier — no match found in Workday`);
  }
  if (canModify && fallbacks.fallbackFund) {
    fallbackLines.push(`Fallback fund applied to lines: \`${fallbacks.fallbackFund}\``);
  }
  if (canModify && fallbacks.fallbackCostCenter) {
    fallbackLines.push(`Fallback cost center applied to lines: \`${fallbacks.fallbackCostCenter}\``);
  }
  if (canModify && fallbacks.fallbackLineOfBusiness) {
    fallbackLines.push(`Fallback line of business applied to lines: \`${fallbacks.fallbackLineOfBusiness}\``);
  }
  if (canModify && fallbacks.fallbackPaymentTerms) {
    fallbackLines.push(`Fallback payment terms applied`);
  }
  if (canModify && fallbacks.purchaseOrderLineNotes) {
    fallbackLines.push(escapeSlackText(fallbacks.purchaseOrderLineNotes));
  }
  if (canModify && appliedFallbackLabels?.length) {
    fallbackLines.push(...appliedFallbackLabels);
  }

  if (!canModify) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `_Invoice modification disabled — notes only_` }
    });
    const analysisLines = [...changeLines, ...verifiedLines];
    if (analysisLines.length) {
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Analysis*\n${analysisLines.map(l => `• ${l}`).join('\n')}` }
      });
    }
  } else {
    if (changeLines.length) {
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Changes*\n${changeLines.map(l => `• ${l}`).join('\n')}` }
      });
    }
    if (verifiedLines.length) {
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Verified*\n${verifiedLines.map(l => `• ${l}`).join('\n')}` }
      });
    }
  }

  if (fallbackLines.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateEscapedSlackText(`*Fallbacks Applied*\n${fallbackLines.map(l => `• ${l}`).join('\n')}`, SLACK_SECTION_TEXT_LIMIT) }
    });
  }

  appendChargeCheckBlock(blocks, chargeCheck ?? []);
  appendLineReviewBlock(blocks, lineReview ?? []);

  if (canModify && budgetSplit?.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Coding split*\n${budgetSplit.map((line) => `• ${escapeSlackText(line)}`).join('\n')}`) }
    });
  }
  if (budgetSplitReview) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Budget split review*\n• ${escapeSlackText(budgetSplitReview)}`) }
    });
  }

  if (priorFailures?.length) {
    const lines = priorFailures.map((failure) => {
      const fallback = failure.fallback ? ` (${failure.fallback})` : '';
      return `• Attempt ${failure.attempt}${fallback}: ${failure.message}`;
    });
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncateSlackText(`*Prior submit failures*\n${lines.join('\n')}`) }
    });
  }

  if (notification.snapshotSync === 'failed') {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: '```{\n  "snapshotSync": "failed"\n}```' }]
    });
  }

  appendNotificationLinks(blocks, { workdayUrl });

  await sendSlackMessage(blocks);
}
