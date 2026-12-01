jest.mock('@pga/logger', () => ({ debug: jest.fn() }));
jest.mock('../lib/intercom.js', () => ({
  ...jest.requireActual('../lib/intercom.js'),
  fetchConversationEmailContext: jest.fn(),
}));

import {
  intercomConversationIdOfInvoice,
  loadIntercomEmailContext,
  mergeEmailContext,
} from '../lib/enrich_email_context.js';
import { fetchConversationEmailContext, IntercomNotFoundError, IntercomUpstreamError } from '../lib/intercom.js';

const invoiceWithConversation = {
  Additional_Fields_Data_Reference: [{
    Attribute_Value: 'https://app.intercom.com/a/inbox/sample-workspace/inbox/conversation/900001',
  }],
};
const env = { INTERCOM_ACCESS_TOKEN: 'test-token' } as NodeJS.ProcessEnv;

describe('enrich email context', () => {
  beforeEach(() => jest.mocked(fetchConversationEmailContext).mockReset());

  it('finds the conversation id on the invoice', () => {
    expect(intercomConversationIdOfInvoice(invoiceWithConversation)).toBe('900001');
    expect(intercomConversationIdOfInvoice({})).toBeUndefined();
    expect(intercomConversationIdOfInvoice(undefined)).toBeUndefined();
  });

  it('prefers Intercom text and keeps the Workday sender and subject when Intercom has none', () => {
    expect(mergeEmailContext(
      { emailFrom: 'ap@supplier.test', subject: 'Invoice', plainTextBody: 'Workday copy' },
      { plainTextBody: 'Intercom copy', adminConversationParts: 'AP note' }
    )).toEqual({
      emailFrom: 'ap@supplier.test',
      subject: 'Invoice',
      plainTextBody: 'Intercom copy',
      adminConversationParts: 'AP note',
    });
    const workday = { plainTextBody: 'Workday copy' };
    expect(mergeEmailContext(workday, undefined)).toBe(workday);
  });

  it('reads the conversation behind the invoice', async () => {
    jest.mocked(fetchConversationEmailContext).mockResolvedValue({ adminConversationParts: 'AP note' });
    expect(await loadIntercomEmailContext(invoiceWithConversation, env)).toEqual({ adminConversationParts: 'AP note' });
    expect(fetchConversationEmailContext).toHaveBeenCalledWith(
      { accessToken: 'test-token', apiBaseUrl: 'https://api.intercom.io' },
      '900001'
    );
  });

  it('reads nothing for an invoice with no conversation URL', async () => {
    expect(await loadIntercomEmailContext({}, {} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(fetchConversationEmailContext).not.toHaveBeenCalled();
  });

  it('skips a conversation Intercom no longer has', async () => {
    jest.mocked(fetchConversationEmailContext).mockRejectedValue(new IntercomNotFoundError('900001'));
    expect(await loadIntercomEmailContext(invoiceWithConversation, env)).toBeUndefined();
  });

  it('fails when Intercom errors or the token is missing, so notes are never skipped silently', async () => {
    jest.mocked(fetchConversationEmailContext).mockRejectedValue(new IntercomUpstreamError('Intercom Conversations API returned 503', 503));
    await expect(loadIntercomEmailContext(invoiceWithConversation, env)).rejects.toThrow('returned 503');
    await expect(loadIntercomEmailContext(invoiceWithConversation, {} as NodeJS.ProcessEnv)).rejects.toThrow('INTERCOM_ACCESS_TOKEN is required');
  });

  it('goes on without the conversation when the run does not change the invoice', async () => {
    jest.mocked(fetchConversationEmailContext).mockRejectedValue(new IntercomUpstreamError('Intercom Conversations API returned 503', 503));
    expect(await loadIntercomEmailContext(invoiceWithConversation, env, { failOpen: true })).toBeUndefined();
    expect(await loadIntercomEmailContext(invoiceWithConversation, {} as NodeJS.ProcessEnv, { failOpen: true })).toBeUndefined();
  });
});
