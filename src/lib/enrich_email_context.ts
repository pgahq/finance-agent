import { debug } from '@pga/logger';
import {
  fetchConversationEmailContext,
  getIntercomConfig,
  IntercomNotFoundError,
  intercomConversationIdFromText,
} from './intercom.js';
import type { InvoiceData } from './types.js';

type EmailContext = NonNullable<InvoiceData['emailContext']>;

/** The conversation id in the Intercom URL a finance-agent invoice carries in its Additional Fields. */
export function intercomConversationIdOfInvoice(invoice: object | undefined): string | undefined {
  const fields = (invoice as { Additional_Fields_Data_Reference?: unknown } | undefined)?.Additional_Fields_Data_Reference;
  if (!fields) return undefined;
  return intercomConversationIdFromText(JSON.stringify(fields));
}

/** Intercom text wins over the Workday inbound email because it also carries replies and AP's internal notes. */
export function mergeEmailContext(workday: EmailContext | undefined, intercom: EmailContext | undefined): EmailContext | undefined {
  if (!intercom) return workday;
  return {
    ...(workday ?? {}),
    ...intercom,
    emailFrom: intercom.emailFrom ?? workday?.emailFrom,
    subject: intercom.subject ?? workday?.subject,
  };
}

/**
 * The Intercom conversation behind an invoice, when it has a conversation URL. A conversation Intercom no longer has
 * is skipped; any other Intercom failure propagates, so a run never codes the invoice without notes it could not read.
 */
export async function loadIntercomEmailContext(
  invoice: object | undefined,
  env: NodeJS.ProcessEnv = process.env
): Promise<EmailContext | undefined> {
  const conversationId = intercomConversationIdOfInvoice(invoice);
  if (!conversationId) return undefined;
  try {
    return await fetchConversationEmailContext(getIntercomConfig(env), conversationId);
  } catch (error) {
    if (error instanceof IntercomNotFoundError) {
      debug('Intercom conversation for the invoice was not found; continuing without it', { conversationId });
      return undefined;
    }
    throw error;
  }
}
