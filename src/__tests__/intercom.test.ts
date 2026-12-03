import { debug } from '@pga/logger';
import {
  assertAllowedAttachmentUrl,
  buildIntercomConversationPartsText,
  buildIntercomConversationUrl,
  buildIntercomPlainTextBody,
  downloadAttachment,
  fetchConversationEmailContext,
  fetchConversationInvoiceData,
  fetchConversationMessages,
  intercomConversationIdFromText,
  getIntercomConfig,
  intercomConversationCreatedAtToIsoDate,
  sanitizeFileName,
  latestIntercomMessageAt,
  IntercomAttachmentTooLargeError,
  IntercomNoAttachmentError,
  IntercomNotFoundError,
  IntercomUpstreamError,
  MAX_ATTACHMENT_BYTES,
} from '../lib/intercom.js';

jest.mock('@pga/logger', () => ({
  debug: jest.fn(),
}));

const originalFetch = global.fetch;

describe('intercom', () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('latestIntercomMessageAt', () => {
    it('counts a text-only supplier reply as newer information', () => {
      expect(latestIntercomMessageAt({
        created_at: 100,
        source: { body: 'Invoice attached', attachments: [{ url: 'https://downloads.intercomcdn.com/a.pdf' }] },
        conversation_parts: {
          conversation_parts: [
            { part_type: 'comment', body: 'PO is PO-413898', created_at: 300 },
          ],
        },
      })).toBe(300);
    });

    it('ignores Intercom delivery-failed bounce notes', () => {
      expect(latestIntercomMessageAt({
        created_at: 100,
        source: { body: 'Invoice attached' },
        conversation_parts: {
          conversation_parts: [
            { part_type: 'note', body: '<h2>Message delivery failed</h2><p>smtp;550 5.7.129</p>', created_at: 400 },
          ],
        },
      })).toBe(100);
    });

    it('ignores body-less parts such as assignments and custom actions', () => {
      expect(latestIntercomMessageAt({
        created_at: 100,
        source: { body: 'Invoice attached' },
        conversation_parts: {
          conversation_parts: [
            { part_type: 'assignment', body: null, created_at: 400 },
            { part_type: 'custom_action_started', body: '   ', created_at: 500 },
          ],
        },
      })).toBe(100);
    });

    it('returns undefined when no message has content', () => {
      expect(latestIntercomMessageAt({ created_at: 100 })).toBeUndefined();
    });
  });

  describe('getIntercomConfig', () => {
    it('requires INTERCOM_ACCESS_TOKEN', () => {
      expect(() => getIntercomConfig({})).toThrow('INTERCOM_ACCESS_TOKEN is required');
    });

    it('defaults the API base URL and strips a trailing slash', () => {
      expect(getIntercomConfig({
        INTERCOM_ACCESS_TOKEN: 'token',
        INTERCOM_API_BASE_URL: 'https://api.eu.intercom.io/',
      })).toEqual({
        accessToken: 'token',
        apiBaseUrl: 'https://api.eu.intercom.io',
      });

      expect(getIntercomConfig({ INTERCOM_ACCESS_TOKEN: 'token' })).toEqual({
        accessToken: 'token',
        apiBaseUrl: 'https://api.intercom.io',
      });
    });
  });

  describe('buildIntercomConversationUrl', () => {
    it('builds an inbox permalink when an app id is provided', () => {
      expect(buildIntercomConversationUrl('1234567890', 'sandbox-app')).toBe(
        'https://app.intercom.com/a/inbox/sandbox-app/inbox/conversation/1234567890'
      );
    });

    it('reads INTERCOM_APP_ID from the environment', () => {
      process.env.INTERCOM_APP_ID = 'c722leqk';
      expect(buildIntercomConversationUrl('abc')).toBe(
        'https://app.intercom.com/a/inbox/c722leqk/inbox/conversation/abc'
      );
      delete process.env.INTERCOM_APP_ID;
    });

    it('returns undefined without an app id or conversation id', () => {
      delete process.env.INTERCOM_APP_ID;
      expect(buildIntercomConversationUrl('1234567890')).toBeUndefined();
      expect(buildIntercomConversationUrl('  ', 'jyi16dpc')).toBeUndefined();
    });
  });

  describe('intercomConversationCreatedAtToIsoDate', () => {
    it('converts Unix seconds to YYYY-MM-DD', () => {
      expect(intercomConversationCreatedAtToIsoDate(1704067200)).toBe('2024-01-01');
    });

    it('returns undefined for invalid values', () => {
      expect(intercomConversationCreatedAtToIsoDate(Number.NaN)).toBeUndefined();
    });
  });

  describe('assertAllowedAttachmentUrl', () => {
    it('allows https Intercom CDN and attachment hosts', () => {
      expect(assertAllowedAttachmentUrl('https://downloads.intercomcdn.com/i/o/file.pdf').host)
        .toBe('downloads.intercomcdn.com');
      expect(assertAllowedAttachmentUrl('https://intercomcdn.com/file.pdf').host)
        .toBe('intercomcdn.com');
      expect(assertAllowedAttachmentUrl(
        'https://pga-of-america-test-19f825af3239.intercom-attachments-5.com/file.pdf',
      ).host).toBe('pga-of-america-test-19f825af3239.intercom-attachments-5.com');
      expect(assertAllowedAttachmentUrl('https://intercom-attachments-1.com/file.pdf').host)
        .toBe('intercom-attachments-1.com');
    });

    it('rejects non-https and non-Intercom hosts', () => {
      expect(() => assertAllowedAttachmentUrl('http://downloads.intercomcdn.com/file.pdf'))
        .toThrow(IntercomUpstreamError);
      expect(() => assertAllowedAttachmentUrl('https://evil.example/file.pdf'))
        .toThrow(IntercomUpstreamError);
      expect(() => assertAllowedAttachmentUrl('https://intercomcdn.com.evil.example/file.pdf'))
        .toThrow(IntercomUpstreamError);
      expect(() => assertAllowedAttachmentUrl('https://evil.intercom-attachments-5.com.attacker.com/file.pdf'))
        .toThrow(IntercomUpstreamError);
    });
  });

  describe('buildIntercomConversationPartsText', () => {
    it('keeps every non-empty part body from any author and excludes the source email', () => {
      expect(buildIntercomConversationPartsText({
        source: { body: 'Supplier: Original Email LLC' },
        conversation_parts: {
          conversation_parts: [
            { part_type: 'comment', body: 'Use supplier S-000666', author: { email: 'billing@vendor.com', type: 'user' } },
            { part_type: 'assignment', body: null },
            { part_type: 'note', body: '   ', author: { type: 'admin' } },
            { part_type: 'note', body: 'Use supplier S-001234', author: { email: 'ap@pgahq.com' } },
          ],
        },
      })).toBe('Use supplier S-000666\n\nUse supplier S-001234');
    });

    it('returns undefined without non-empty part bodies', () => {
      expect(buildIntercomConversationPartsText({ conversation_parts: { conversation_parts: [] } })).toBeUndefined();
    });

    it('omits Intercom message delivery failed bounce notes so SMTP codes are not treated as coding', () => {
      const bounceBody = [
        'Message delivery failed',
        "We couldn't deliver your message. This is the email response we received from their server:",
        'smtp;550 5.7.129 RecipientAddressRejected; Recipient not found',
      ].join('\n');
      const autoReply = 'Thank you for contacting the Corporate Accounts Payable Team.';
      const humanNote = 'Use company 410';

      expect(buildIntercomConversationPartsText({
        source: { body: 'Please process this invoice' },
        conversation_parts: {
          conversation_parts: [
            { part_type: 'comment', body: autoReply, author: { email: 'pgaaccountspayable@pgahq.com' } },
            { part_type: 'note', body: bounceBody },
            { part_type: 'note', body: humanNote, author: { email: 'ap@pgahq.com' } },
          ],
        },
      })).toBe(`${autoReply}\n\n${humanNote}`);
    });

    it('omits HTML bounce cards and SMTP-only diagnostic parts', () => {
      expect(buildIntercomConversationPartsText({
        conversation_parts: {
          conversation_parts: [
            { part_type: 'note', body: '<h2>Message delivery failed</h2><p>smtp;550 5.7.129</p>' },
            { part_type: 'note', body: 'smtp;554 5.1.1 mailbox unavailable' },
            { part_type: 'note', body: 'Follow up with the vendor' },
          ],
        },
      })).toBe('Follow up with the vendor');
    });
  });

  describe('buildIntercomPlainTextBody', () => {
    it('joins the source email with conversation parts and omits delivery-failed bounce notes', () => {
      const sourceBody = 'United Rentals invoice attached';
      const bounceBody = 'Message delivery failed\nsmtp;550 5.7.129 RecipientAddressRejected';
      expect(buildIntercomPlainTextBody({
        source: { body: sourceBody },
        conversation_parts: {
          conversation_parts: [
            { part_type: 'comment', body: 'Thank you for contacting the Corporate Accounts Payable Team.' },
            { part_type: 'note', body: bounceBody },
          ],
        },
      })).toBe(`${sourceBody}\n\nThank you for contacting the Corporate Accounts Payable Team.`);
    });
  });

  describe('fetchConversationMessages', () => {
    const config = { accessToken: 'token', apiBaseUrl: 'https://api.intercom.io' };

    it('returns the source and each part in order with timestamps, without bounces or empty parts', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: 'c1',
          created_at: 1704067200,
          source: { body: 'Invoice attached', author: { type: 'user', email: 'ap@supplier.test' } },
          conversation_parts: {
            conversation_parts: [
              { part_type: 'comment', body: 'Please void invoice 123; a credit memo follows', created_at: 1704070800, author: { type: 'user' } },
              { part_type: 'note', body: 'Message delivery failed\nsmtp;550 5.7.129 Recipient not found', created_at: 1704070900 },
              { part_type: 'assignment', body: '   ', created_at: 1704071000 },
              { part_type: 'note', body: 'Thanks', author: { type: 'admin' } },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      expect(await fetchConversationMessages(config, 'c1')).toEqual([
        { body: 'Invoice attached', createdAt: 1704067200, authorType: 'user' },
        { body: 'Please void invoice 123; a credit memo follows', createdAt: 1704070800, authorType: 'user', partType: 'comment' },
        { body: 'Thanks', createdAt: 1704067200, authorType: 'admin', partType: 'note' },
      ]);
    });
  });

  describe('fetchConversationEmailContext', () => {
    const config = { accessToken: 'token', apiBaseUrl: 'https://api.intercom.io' };

    it('returns the source email, every part, and the internal notes AP wrote', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: 'c1',
          source: { subject: 'Sample invoice', body: 'Invoice attached', author: { type: 'user', email: 'ap@supplier.test' } },
          conversation_parts: {
            conversation_parts: [
              { part_type: 'comment', body: 'Reply to the supplier', author: { type: 'admin' } },
              { part_type: 'note', body: 'Use the same coding as SUPIN-900124', author: { type: 'admin' } },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      expect(await fetchConversationEmailContext(config, 'c1')).toEqual({
        emailFrom: 'ap@supplier.test',
        subject: 'Sample invoice',
        plainTextBody: 'Invoice attached\n\nReply to the supplier\n\nUse the same coding as SUPIN-900124',
        conversationParts: 'Reply to the supplier\n\nUse the same coding as SUPIN-900124',
        adminConversationParts: 'Use the same coding as SUPIN-900124',
      });
    });
  });

  describe('intercomConversationIdFromText', () => {
    it('reads the conversation id from the URL stored on an invoice', () => {
      expect(intercomConversationIdFromText('https://app.intercom.com/a/inbox/sample-workspace/inbox/conversation/900001')).toBe('900001');
      expect(intercomConversationIdFromText('{"Attribute_Value":"https://app.intercom.com/a/inbox/ws1/inbox/conversation/42?x=1"}')).toBe('42');
      expect(intercomConversationIdFromText('https://example.com/ticket/42')).toBeUndefined();
      expect(intercomConversationIdFromText(undefined)).toBeUndefined();
    });
  });

  describe('fetchConversationInvoiceData', () => {
    const config = { accessToken: 'token', apiBaseUrl: 'https://api.intercom.io' };

    it('fetches the conversation, requires a PDF, sanitizes the name, and maps email context', async () => {
      const conversation = {
        id: '123',
        app_id: 'sandbox-app',
        created_at: 1704067200,
        source: {
          subject: 'Invoice',
          body: 'Please process this invoice',
          author: { email: 'ap@vendor.com' },
          attachments: [
            { name: 'shot.png', url: 'https://downloads.intercomcdn.com/shot.png', content_type: 'image/png' },
            { name: 'support.pdf', url: 'https://downloads.intercomcdn.com/support.pdf', content_type: 'application/pdf' },
          ],
        },
        conversation_parts: {
          conversation_parts: [{
            body: 'Use cost center 72200',
            created_at: 1704153600,
            author: { email: 'approver@pgahq.com' },
            attachments: [
              {
                name: '../../nested/invoice.pdf',
                url: 'https://downloads.intercomcdn.com/invoice.pdf',
                content_type: 'application/pdf',
              },
            ],
          }],
        },
      };
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => conversation,
      }) as unknown as typeof fetch;

      const mergedPlainTextBody = 'Please process this invoice\n\nUse cost center 72200';

      await expect(fetchConversationInvoiceData(config, '123')).resolves.toMatchObject({
        appId: 'sandbox-app',
        conversationCreatedAt: '2024-01-01',
        transcript: {
          fileName: 'pga_corp_accounts_payable_2023_12_31_123.pdf',
          title: 'Conversation',
          startedOn: 'Started on December 31, 2023 at 06:00 PM Central Time',
          messages: [{
            kind: 'source',
            meta: '06:00 PM | ap@vendor.com',
            body: 'Invoice\n\nPlease process this invoice',
          }],
        },
        attachments: [
          {
            name: 'support.pdf',
            url: 'https://downloads.intercomcdn.com/support.pdf',
            contentType: 'application/pdf',
            receivedAt: 1704067200,
            emailContext: {
              emailFrom: 'ap@vendor.com',
              subject: 'Invoice',
              plainTextBody: mergedPlainTextBody,
            },
          },
          {
            name: 'invoice.pdf',
            url: 'https://downloads.intercomcdn.com/invoice.pdf',
            contentType: 'application/pdf',
            receivedAt: 1704153600,
            emailContext: {
              emailFrom: 'approver@pgahq.com',
              subject: 'Invoice',
              plainTextBody: mergedPlainTextBody,
            },
          },
        ],
      });

      expect(global.fetch).toHaveBeenCalledWith(
        'https://api.intercom.io/conversations/123?display_as=plaintext',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            Authorization: 'Bearer token',
            Accept: 'application/json',
            'Intercom-Version': '2.14',
          }),
        }),
      );
      expect(debug).toHaveBeenCalledWith('Intercom conversation payload', {
        conversationId: '123',
        payload: conversation,
      });
    });

    it('merges source body with conversation part notes for source-owned PDFs', async () => {
      const sourceBody = 'Please process the attached invoice.\n\nCoding\n Company - 410 PGA Corporation';
      const noteBody = 'jaliejrieorieurio';
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '215475761242077',
          app_id: 'sandbox-app',
          created_at: 1704067200,
          source: {
            subject: '<p>AP Agent</p>',
            body: sourceBody,
            author: { email: 'jonyejekwe@pgahq.com' },
            attachments: [{
              name: 'PGA Invoice.pdf',
              url: 'https://downloads.intercomcdn.com/invoice.pdf',
              content_type: 'application/pdf',
            }],
          },
          conversation_parts: {
            conversation_parts: [
              { part_type: 'assignment', body: null, attachments: [] },
              { part_type: 'custom_action_started', body: null, attachments: [] },
              { part_type: 'note', body: noteBody, author: { email: 'jonyejekwe@pgahq.com' }, attachments: [] },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      const mergedPlainTextBody = `${sourceBody}\n\n${noteBody}`;

      await expect(fetchConversationInvoiceData(config, '215475761242077')).resolves.toMatchObject({
        appId: 'sandbox-app',
        conversationCreatedAt: '2024-01-01',
        transcript: {
          fileName: 'pga_corp_accounts_payable_2023_12_31_215475761242077.pdf',
          title: 'Conversation',
          startedOn: 'Started on December 31, 2023 at 06:00 PM Central Time',
          messages: [
            {
              kind: 'source',
              meta: '06:00 PM | jonyejekwe@pgahq.com',
              body: `AP Agent\n\n${sourceBody}`,
            },
            {
              kind: 'note',
              meta: 'Note | jonyejekwe@pgahq.com',
              body: noteBody,
            },
          ],
        },
        attachments: [{
          name: 'PGA Invoice.pdf',
          url: 'https://downloads.intercomcdn.com/invoice.pdf',
          contentType: 'application/pdf',
          receivedAt: 1704067200,
          emailContext: {
            emailFrom: 'jonyejekwe@pgahq.com',
            subject: '<p>AP Agent</p>',
            plainTextBody: mergedPlainTextBody,
            conversationParts: noteBody,
          },
        }],
      });
    });

    it('returns assigneeEmail from the last custom_action_started part', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '123',
          source: {
            attachments: [
              { name: 'invoice.pdf', url: 'https://downloads.intercomcdn.com/invoice.pdf', content_type: 'application/pdf' },
            ],
          },
          conversation_parts: {
            conversation_parts: [
              {
                part_type: 'custom_action_started',
                author: { email: 'first@pgahq.com' },
              },
              {
                part_type: 'custom_action_started',
                author: { email: 'jcarey@pgahq.com', type: 'user' },
              },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123')).resolves.toMatchObject({
        assigneeEmail: 'jcarey@pgahq.com',
      });
    });

    it('omits message delivery failed bounce notes from emailContext and the transcript', async () => {
      const sourceBody = 'Please process the attached United Rentals invoice.';
      const autoReply = 'Thank you for contacting the Corporate Accounts Payable Team.';
      const bounceBody = [
        'Message delivery failed',
        "We couldn't deliver your message. This is the email response we received from their server:",
        'smtp;550 5.7.129 RecipientAddressRejected; Recipient not found',
      ].join('\n');
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '215476113065729',
          app_id: 'sandbox-app',
          created_at: 1704067200,
          source: {
            subject: 'Invoice',
            body: sourceBody,
            author: { email: 'ap@unitedrentals.com' },
            attachments: [{
              name: 'invoice.pdf',
              url: 'https://downloads.intercomcdn.com/invoice.pdf',
              content_type: 'application/pdf',
            }],
          },
          conversation_parts: {
            conversation_parts: [
              { part_type: 'comment', body: autoReply, author: { email: 'pgaaccountspayable@pgahq.com' } },
              { part_type: 'note', body: bounceBody },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      const result = await fetchConversationInvoiceData(config, '215476113065729');
      expect(result.attachments[0].emailContext).toEqual({
        emailFrom: 'ap@unitedrentals.com',
        subject: 'Invoice',
        plainTextBody: `${sourceBody}\n\n${autoReply}`,
        conversationParts: autoReply,
        messageBody: sourceBody,
        messageSubject: 'Invoice',
      });
      expect(result.attachments[0].emailContext.plainTextBody).not.toContain('550');
      expect(result.transcript.messages.map((message) => message.body)).toEqual([
        `Invoice\n\n${sourceBody}`,
        autoReply,
      ]);
    });

    it('keeps only teammate-written internal notes in adminConversationParts', async () => {
      const apNote = "<p>Don't use the PO on the invoice. use PO-413672 Line 7</p>";
      const supplierReply = '<p>Please use PO-999999</p>';
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '215476273437316',
          created_at: 1704067200,
          source: {
            subject: 'Invoice 69962682',
            body: 'Invoice attached',
            author: { email: 'billing@arrowexterminators.com', type: 'user' },
            attachments: [{ name: 'invoice.pdf', url: 'https://downloads.intercomcdn.com/invoice.pdf', content_type: 'application/pdf' }],
          },
          conversation_parts: {
            conversation_parts: [
              { part_type: 'comment', body: supplierReply, author: { email: 'billing@arrowexterminators.com', type: 'user' } },
              { part_type: 'note', body: apNote, author: { email: 'ap@pgahq.com', type: 'admin' } },
              { part_type: 'comment', body: 'Fin reply', author: { type: 'bot' } },
              { part_type: 'comment', body: 'Thanks! Please reference PO-500001 on future invoices.', author: { email: 'ap@pgahq.com', type: 'admin' } },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      const result = await fetchConversationInvoiceData(config, '215476273437316');
      expect(result.attachments[0].emailContext.adminConversationParts).toBe(apNote);
      expect(result.attachments[0].emailContext.conversationParts).toBe(
        `${supplierReply}\n\n${apNote}\n\nFin reply\n\nThanks! Please reference PO-500001 on future invoices.`
      );
    });

    it('gives each attachment the body of the message that carried it, and a subject only for the source email', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '215476273437317',
          created_at: 1704067200,
          source: {
            subject: 'Invoices',
            body: '<p>First invoice, PO-411406</p>',
            author: { email: 'billing@arrowexterminators.com', type: 'user' },
            attachments: [{ name: 'first.pdf', url: 'https://downloads.intercomcdn.com/first.pdf', content_type: 'application/pdf' }],
          },
          conversation_parts: {
            conversation_parts: [
              { part_type: 'comment', body: 'Thanks! Please reference PO-500001 on future invoices.', author: { email: 'ap@pgahq.com', type: 'admin' } },
              {
                part_type: 'comment',
                body: '<p>Second invoice attached</p>',
                author: { email: 'billing@arrowexterminators.com', type: 'user' },
                attachments: [{ name: 'second.pdf', url: 'https://downloads.intercomcdn.com/second.pdf', content_type: 'application/pdf' }],
              },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      const result = await fetchConversationInvoiceData(config, '215476273437317');
      expect(result.attachments.map((attachment) => attachment.emailContext.messageBody)).toEqual([
        '<p>First invoice, PO-411406</p>',
        '<p>Second invoice attached</p>',
      ]);
      expect(result.attachments.map((attachment) => attachment.emailContext.messageSubject)).toEqual(['Invoices', undefined]);
      expect(result.attachments[1].emailContext.subject).toBe('Invoices');
    });

    it('ignores conversation parts with null or whitespace-only bodies', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '123',
          source: {
            subject: 'Invoice',
            body: 'Please process',
            author: { email: 'ap@vendor.com' },
            attachments: [{
              name: 'invoice.pdf',
              url: 'https://downloads.intercomcdn.com/invoice.pdf',
              content_type: 'application/pdf',
            }],
          },
          conversation_parts: {
            conversation_parts: [
              { body: null, attachments: [] },
              { body: '   ', attachments: [] },
            ],
          },
        }),
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123')).resolves.toMatchObject({
        attachments: [{
          emailContext: { plainTextBody: 'Please process' },
        }],
      });
    });

    it('ignores non-numeric created_at and still returns invoice attachments', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '123',
          app_id: 'sandbox-app',
          created_at: 'not-a-timestamp',
          source: {
            subject: 'Invoice',
            body: 'Please process',
            author: { email: 'ap@vendor.com' },
            attachments: [
              {
                name: 'invoice.pdf',
                url: 'https://downloads.intercomcdn.com/invoice.pdf',
                content_type: 'application/pdf',
              },
            ],
          },
          conversation_parts: { conversation_parts: [] },
        }),
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123')).resolves.toMatchObject({
        appId: 'sandbox-app',
        transcript: {
          fileName: expect.stringMatching(/^pga_corp_accounts_payable_\d{4}_\d{2}_\d{2}_123\.pdf$/),
          title: 'Conversation',
          messages: [{
            kind: 'source',
            meta: 'ap@vendor.com',
            body: 'Invoice\n\nPlease process',
          }],
        },
        attachments: [
          {
            name: 'invoice.pdf',
            url: 'https://downloads.intercomcdn.com/invoice.pdf',
            contentType: 'application/pdf',
            emailContext: {
              emailFrom: 'ap@vendor.com',
              subject: 'Invoice',
              plainTextBody: 'Please process',
            },
          },
        ],
      });
    });

    it('throws IntercomNotFoundError on 404', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 404,
        ok: false,
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, 'missing')).rejects.toBeInstanceOf(IntercomNotFoundError);
    });

    it('selects Word and Excel attachments by MIME type or extension and ignores legacy formats', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '123',
          source: {
            subject: 'Invoice',
            body: 'Files attached',
            author: { email: 'a@b.com' },
            attachments: [
              {
                name: 'invoice.docx',
                url: 'https://downloads.intercomcdn.com/invoice.docx',
                content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              },
              { name: 'Timesheet.XLSX', url: 'https://downloads.intercomcdn.com/timesheet.xlsx', content_type: 'application/octet-stream' },
              { name: 'old.doc', url: 'https://downloads.intercomcdn.com/old.doc', content_type: 'application/msword' },
              { name: 'old.xls', url: 'https://downloads.intercomcdn.com/old.xls', content_type: 'application/octet-stream' },
            ],
          },
          conversation_parts: { conversation_parts: [] },
        }),
      }) as unknown as typeof fetch;

      const data = await fetchConversationInvoiceData(config, '123');

      expect(data.attachments.map((attachment) => [attachment.name, attachment.contentType])).toEqual([
        ['invoice.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['Timesheet.XLSX', 'application/octet-stream'],
      ]);
    });

    it('throws IntercomNoAttachmentError when only legacy Office files are present', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '123',
          source: {
            subject: 'Hi',
            body: 'Old files',
            author: { email: 'a@b.com' },
            attachments: [
              { name: 'old.doc', url: 'https://downloads.intercomcdn.com/old.doc', content_type: 'application/msword' },
            ],
          },
          conversation_parts: { conversation_parts: [] },
        }),
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123')).rejects.toBeInstanceOf(IntercomNoAttachmentError);
    });

    it('throws IntercomNoAttachmentError when no PDF is present', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          id: '123',
          source: {
            subject: 'Hi',
            body: 'No files',
            author: { email: 'a@b.com' },
            attachments: [
              { name: 'photo.png', url: 'https://downloads.intercomcdn.com/a.png', content_type: 'image/png' },
            ],
          },
          conversation_parts: { conversation_parts: [] },
        }),
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123')).rejects.toBeInstanceOf(IntercomNoAttachmentError);
    });

    it('throws IntercomUpstreamError on non-404 API failures', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 503,
        ok: false,
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123')).rejects.toMatchObject({
        name: 'IntercomUpstreamError',
        statusCode: 503,
      });
    });

    it('rejects malformed successful responses as upstream errors', async () => {
      const payload = { source: { attachments: {} } };
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => payload,
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123'))
        .rejects.toBeInstanceOf(IntercomUpstreamError);
      expect(debug).toHaveBeenCalledWith('Intercom conversation payload', {
        conversationId: '123',
        payload,
      });
    });

    it('maps response JSON failures to upstream errors', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => {
          throw new SyntaxError('invalid JSON');
        },
      }) as unknown as typeof fetch;

      await expect(fetchConversationInvoiceData(config, '123'))
        .rejects.toBeInstanceOf(IntercomUpstreamError);
    });
  });

  describe('downloadAttachment', () => {
    it('downloads raw binary bytes from an allowed CDN host without following redirects', async () => {
      const bytes = Buffer.from('pdf-bytes');
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }) as unknown as typeof fetch;

      await expect(downloadAttachment('https://downloads.intercomcdn.com/invoice.pdf')).resolves.toEqual(bytes);
      expect(global.fetch).toHaveBeenCalledWith(
        'https://downloads.intercomcdn.com/invoice.pdf',
        { redirect: 'error' },
      );
    });

    it('surfaces redirect errors as IntercomUpstreamError', async () => {
      global.fetch = jest.fn().mockRejectedValue(new TypeError('redirect mode is set to error')) as unknown as typeof fetch;

      await expect(downloadAttachment('https://downloads.intercomcdn.com/invoice.pdf'))
        .rejects.toBeInstanceOf(IntercomUpstreamError);
    });

    it('throws when Content-Length exceeds the max size', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: (name: string) => (name === 'content-length' ? String(MAX_ATTACHMENT_BYTES + 1) : null) },
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as typeof fetch;

      await expect(downloadAttachment('https://downloads.intercomcdn.com/invoice.pdf'))
        .rejects.toBeInstanceOf(IntercomAttachmentTooLargeError);
    });

    it('throws IntercomUpstreamError when the CDN returns an error', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 403,
        headers: { get: () => null },
      }) as unknown as typeof fetch;

      await expect(downloadAttachment('https://downloads.intercomcdn.com/invoice.pdf'))
        .rejects.toBeInstanceOf(IntercomUpstreamError);
    });

    it('maps attachment body read failures to upstream errors', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => {
          throw new Error('stream failed');
        },
      }) as unknown as typeof fetch;

      await expect(downloadAttachment('https://downloads.intercomcdn.com/invoice.pdf'))
        .rejects.toBeInstanceOf(IntercomUpstreamError);
    });
  });

  describe('sanitizeFileName', () => {
    it('keeps the basename and drops path segments', () => {
      expect(sanitizeFileName('C:\\scans\\invoice.pdf')).toBe('invoice.pdf');
      expect(sanitizeFileName('../../etc/invoice.pdf')).toBe('invoice.pdf');
    });

    it('removes tabs, newlines and other control characters', () => {
      expect(sanitizeFileName('Invoice\tMarch\n2026\r.pdf')).toBe('InvoiceMarch2026.pdf');
      expect(sanitizeFileName('in\u0000voice\u007F\u0085.pdf')).toBe('invoice.pdf');
    });

    it('falls back when only control characters are left', () => {
      expect(sanitizeFileName('\t\n')).toBe('attachment.pdf');
    });

    it('cuts a long name at 200 code points without splitting an emoji', () => {
      const name = `${'a'.repeat(199)}\u{1F4C4}tail.pdf`;
      const result = sanitizeFileName(name);

      expect(result).toBe(`${'a'.repeat(199)}\u{1F4C4}`);
      expect(() => encodeURIComponent(result)).not.toThrow();
      expect(sanitizeFileName('b'.repeat(250))).toHaveLength(200);
    });

    it('keeps non-ASCII names intact', () => {
      expect(sanitizeFileName('Maple Ridge\u2019s Invoice.pdf')).toBe('Maple Ridge\u2019s Invoice.pdf');
      expect(sanitizeFileName('Caf\u00e9 \u8bf7\u6b3e\u5355 \u{1F4C4}.pdf')).toBe('Caf\u00e9 \u8bf7\u6b3e\u5355 \u{1F4C4}.pdf');
    });
  });
});
