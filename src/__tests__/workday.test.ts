import { debug } from '@pga/logger';
import { loadPurchaseOrder, annotateSupplierInvoice, executeWorkdayQuery, getAllPaymentTerms, getAllWorkdayCompanies, getRelatedWorktagsForCostCenters, findSupplierInvoiceNumbersByTotal, getSupplierAcceptedCurrencies, getSupplierInvoiceAdjustmentStatus, getSupplierInvoiceEditability, getSupplierInvoiceSupplierWid, getSupplierInvoiceWithAttachments, lookupOriginalInvoice, getWorkdayConfig, isPurchaseOrderClosedForInvoicing, formatPurchaseOrderLineFallbackNotes, QUANTITY_PO_LINE_REFERENCE_LABEL, supplierInvoiceNumbersWithTotal, POSITIVE_PO_QUANTITY_LABEL, ZERO_AMOUNT_PO_LINES_LABEL, AMOUNT_ONLY_RETRY_LABEL, AMOUNT_ONLY_RETRY_PO_QUANTITY_LABEL, isPurchaseOrderLineAvailableForInvoicing, markPurchaseOrderLineAvailability, parsePurchaseOrder, parsePurchaseOrderLines, submitNewSupplierInvoice, submitSupplierInvoiceUpdate, ZENDESK_URL_ATTRIBUTE_ID } from '../lib/workday.js';
import type { PurchaseOrderLine } from '../lib/workday.js';
import { resetShipToStandInCache } from '../lib/workday.js';
import { formatShipToStandInNotes } from '../lib/ship_to_stand_in.js';
import { isWorkdayValidationError } from '../lib/invoice_validation_failures.js';
import { normalizeSupplierInvoiceLineAmounts, resolveHeaderChargeAmounts } from '../lib/invoice_lines.js';
import { EMPTY_RELATED_LOB } from '../lib/related_worktags.js';

// Mock the dependencies
jest.mock('@pga/logger', () => ({
  debug: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn()
}));

// Mock fetch globally
global.fetch = jest.fn();

// Mock strong-soap
jest.mock('strong-soap', () => ({
  soap: {
    createClient: jest.fn(),
    BearerSecurity: jest.fn()
  }
}));

// Mock path module
jest.mock('path', () => ({
  join: jest.fn((...args) => args.join('/'))
}));

jest.mock('../lib/s3.js', () => ({
  uploadAttachmentToS3: jest.fn().mockResolvedValue({
    id: 'test-id',
    presignedUrl: 'https://test-url.com',
    expiresAt: new Date(),
    s3Key: 'test-key'
  })
}));

jest.mock('../lib/workday_submit_repair.js', () => ({
  proposeWorkdaySubmitRepair: jest.fn()
}));

jest.mock('../lib/workday_validation_field_agent.js', () => ({
  classifyWorkdayValidationField: jest.fn()
}));

describe('Workday utilities', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
    classifyWorkdayValidationField.mockImplementation(({ validation }: { validation: { message?: string; detailMessage?: string; xpath?: string } }) => {
      const text = `${validation.message ?? ''} ${validation.detailMessage ?? ''} ${validation.xpath ?? ''}`.toLowerCase();

      if (/payment[_\s-]*terms?|\bterms?\b/.test(text)) {
        return Promise.resolve({ retryField: 'paymentTerms', reason: 'test payment terms classification' });
      }

      if (/invoice[_\s-]*date|\bdate\b/.test(text)) {
        return Promise.resolve({ retryField: 'invoiceDate', reason: 'test invoice date classification' });
      }

      if (/cost[_\s-]*center/.test(text)) {
        return Promise.resolve({ retryField: 'worktag:costCenter', reason: 'test cost center classification' });
      }

      if (/\bfund\b/.test(text)) {
        return Promise.resolve({ retryField: 'worktag:fund', reason: 'test fund classification' });
      }

      if (/spend[_\s-]*category/.test(text)) {
        return Promise.resolve({ retryField: 'worktag:spendCategory', reason: 'test spend category classification' });
      }

      if (/\bevent\b/.test(text)) {
        return Promise.resolve({ retryField: 'worktag:event', reason: 'test event classification' });
      }

      if (/line[_\s-]*of[_\s-]*business|\blob\b/.test(text)) {
        return Promise.resolve({ retryField: 'worktag:lob', reason: 'test LOB classification' });
      }

      if (/worktags?/.test(text)) {
        return Promise.resolve({ retryField: 'unknown', reason: 'cannot identify specific worktag type' });
      }

      if (/supplier/.test(text)) {
        return Promise.resolve({ retryField: 'supplier', reason: 'test supplier classification' });
      }

      return Promise.resolve({ retryField: 'unknown', reason: 'test unknown classification' });
    });
  });

  describe('getWorkdayConfig', () => {
    it('should extract configuration from environment variables', () => {
      const mockEnv = {
        WORKDAY_DOMAIN: 'test.workday.com',
        WORKDAY_TENANT: 'test-tenant',
        WORKDAY_CLIENT_ID: 'test-client-id',
        WORKDAY_CLIENT_SECRET: 'test-client-secret',
        WORKDAY_REFRESH_TOKEN: 'test-refresh-token',
      };

      const config = getWorkdayConfig(mockEnv);

      expect(config).toEqual({
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token',
      });
    });

    it('should handle missing environment variables', () => {
      const mockEnv = {};

      const config = getWorkdayConfig(mockEnv);
      expect(config.domain).toBeUndefined();
      expect(config.tenant).toBeUndefined();
      expect(config.clientId).toBeUndefined();
      expect(config.clientSecret).toBeUndefined();
      expect(config.refreshToken).toBeUndefined();
    });
  });

  describe('executeWorkdayQuery', () => {
    const mockConfig = {
      domain: 'test.workday.com',
      tenant: 'test-tenant',
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      refreshToken: 'test-refresh-token'
    };

    it('should execute WQL query successfully', async () => {
      const mockQuery = 'SELECT id, name FROM suppliers';
      const mockTokenResponse = { access_token: 'mock-access-token' };
      const mockQueryResponse = {
        data: [
          { id: '1', name: 'Supplier A' },
          { id: '2', name: 'Supplier B' }
        ]
      };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockQueryResponse)
        });

      const result = await executeWorkdayQuery(mockConfig, mockQuery);

      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(result).toEqual(mockQueryResponse);
    });

    it('should handle query response with new format', async () => {
      const mockQuery = 'SELECT workdayID, invoiceNumber FROM supplierInvoices';
      const mockTokenResponse = { access_token: 'mock-access-token' };
      const mockQueryResponse = {
        total: 2,
        data: [
          { workdayID: '123', invoiceNumber: 'INV-001' },
          { workdayID: '456', invoiceNumber: 'INV-002' }
        ]
      };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockQueryResponse)
        });

      const result = await executeWorkdayQuery(mockConfig, mockQuery);

      expect(result).toEqual(mockQueryResponse);
    });

    it('should throw when Workday total does not match fetched rows', async () => {
      const mockQuery = 'SELECT id, name FROM costCenters';
      const mockTokenResponse = { access_token: 'mock-access-token' };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            total: 3,
            data: [
              { id: '1', name: 'Cost Center A' },
              { id: '2', name: 'Cost Center B' }
            ]
          })
        });

      await expect(executeWorkdayQuery(mockConfig, mockQuery, { requireCompleteTotal: true }))
        .rejects.toThrow('Workday query incomplete: expected 3 rows, got 2');
    });

    it('does not throw on a total mismatch unless requireCompleteTotal is set', async () => {
      const mockQuery = 'SELECT invoiceNumber FROM supplierInvoices LIMIT 5';
      const mockTokenResponse = { access_token: 'mock-access-token' };
      const mockQueryResponse = {
        total: 12,
        data: [
          { invoiceNumber: 'INV-001' },
          { invoiceNumber: 'INV-002' }
        ]
      };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockQueryResponse)
        });

      await expect(executeWorkdayQuery(mockConfig, mockQuery)).resolves.toEqual(mockQueryResponse);
    });

    it('should handle empty query response', async () => {
      const mockQuery = 'SELECT id FROM emptyTable';
      const mockTokenResponse = { access_token: 'mock-access-token' };
      const mockQueryResponse = { total: 0, data: [] };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockQueryResponse)
        });

      const result = await executeWorkdayQuery(mockConfig, mockQuery);

      expect(result).toEqual({ total: 0, data: [] });
    });

    it('should handle query response without data property', async () => {
      const mockQuery = 'SELECT id FROM suppliers';
      const mockTokenResponse = { access_token: 'mock-access-token' };
      const mockQueryResponse = { total: 0, data: [] };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockQueryResponse)
        });

      const result = await executeWorkdayQuery(mockConfig, mockQuery);

      expect(result).toEqual({ total: 0, data: [] });
    });

    it('should throw error when token request fails', async () => {
      const mockQuery = 'SELECT id FROM suppliers';

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: jest.fn().mockResolvedValue('Invalid credentials')
      });

      await expect(executeWorkdayQuery(mockConfig, mockQuery))
        .rejects.toThrow('Failed to get access token: 401 Unauthorized - Invalid credentials');
    });

    it('should throw error when token response has no access_token', async () => {
      const mockQuery = 'SELECT id FROM suppliers';
      const mockTokenResponse = { error: 'invalid_grant' };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: jest.fn().mockResolvedValue(mockTokenResponse)
      });

      await expect(executeWorkdayQuery(mockConfig, mockQuery))
        .rejects.toThrow('Unable to generate bearer token!');
    });

    it('should throw error when query request fails', async () => {
      const mockQuery = 'SELECT id FROM suppliers';
      const mockTokenResponse = { access_token: 'mock-access-token' };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: jest.fn().mockResolvedValue('Invalid query syntax')
        });

      await expect(executeWorkdayQuery(mockConfig, mockQuery))
        .rejects.toThrow('Workday API error: 400 Bad Request - Invalid query syntax');
    });

    it('should construct correct URLs for token and query requests', async () => {
      const mockQuery = 'SELECT id FROM suppliers';
      const mockTokenResponse = { access_token: 'mock-access-token' };
      const mockQueryResponse = { data: [] };

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockTokenResponse)
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(mockQueryResponse)
        });

      await executeWorkdayQuery(mockConfig, mockQuery);

      // Check token request
      expect(global.fetch).toHaveBeenNthCalledWith(1,
        'https://test.workday.com/ccx/oauth2/test-tenant/token',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Authorization': expect.stringContaining('Basic ')
          }),
          body: expect.any(URLSearchParams)
        })
      );

      // Check query request
      expect(global.fetch).toHaveBeenNthCalledWith(2,
        expect.stringContaining('https://test.workday.com/api/wql/v1/test-tenant/data?query='),
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'Authorization': 'Bearer mock-access-token',
            'Accept': 'application/json'
          })
        })
      );
    });
  });

  describe('getSupplierInvoiceWithAttachments', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      },
      s3Config: {
        bucketName: 'test-bucket'
      }
    };

    const mockWorkdayID = 'test-workday-id';

    beforeEach(() => {
      // Mock process.cwd to return a predictable path
      Object.defineProperty(process, 'cwd', {
        value: jest.fn(() => '/test/path'),
        writable: true
      });

      // Mock fetch for OAuth token
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });
    });

    it('should handle SOAP client creation error', async () => {
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(new Error('WSDL not found'), null);
      });

      await expect(getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID))
        .rejects.toThrow('WSDL not found');
    });

    it('should handle SOAP request error', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(new Error('SOAP request failed'), null);
      });

      await expect(getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID))
        .rejects.toThrow('SOAP request failed');
    });

    it('should handle missing invoice in response', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      // Mock response without Supplier_Invoice
      const mockResponse = {
        Response_Data: {}
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockResponse);
      });

      await expect(getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID))
        .rejects.toThrow(`No invoice found for workdayID: ${mockWorkdayID}`);
    });

    it('should process invoice with attachments successfully', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      // Mock response with invoice and attachment (OAuth structure with arrays)
      const mockResponse = {
        Response_Data: {
          Supplier_Invoice: [
            {
              Supplier_Invoice_Data: [
                {
                  Invoice_ID: 'INV-001',
                  Attachment_Data: {
                    $attributes: {
                      Filename: 'test.pdf',
                      Content_Type: 'application/pdf'
                    },
                    File_Content: 'JVBERi0xLjQKJeLjz9MKMyAwIG9iago8PC9Db2x'
                  }
                }
              ]
            }
          ]
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockResponse);
      });

      const result = await getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID);
      const { uploadAttachmentToS3 } = require('../lib/s3.js');

      expect(result.invoice).toEqual({
        Invoice_ID: 'INV-001',
        Attachment_Data: {
          $attributes: {
            Filename: 'test.pdf',
            Content_Type: 'application/pdf'
          },
          File_Content: 'JVBERi0xLjQKJeLjz9MKMyAwIG9iago8PC9Db2x'
        }
      });
      expect(result.presignedAttachments).toBeDefined();
      expect(uploadAttachmentToS3).toHaveBeenCalledTimes(1);
    });

    it('should handle invoice without attachments', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      // Mock response with invoice but no attachments (OAuth structure with arrays)
      const mockResponse = {
        Response_Data: {
          Supplier_Invoice: [
            {
              Supplier_Invoice_Data: [
                {
                  Invoice_ID: 'INV-001'
                }
              ]
            }
          ]
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockResponse);
      });

      const result = await getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID);

      expect(result.invoice).toEqual({
        Invoice_ID: 'INV-001'
      });
      expect(result.presignedAttachments).toEqual([]);
    });

    it('keeps SOAP Invoice_Number and does not substitute Supplier_Invoice_Reference_ID', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: [
              {
                Supplier_Invoice_Reference: {
                  ID: [
                    { $attributes: { type: 'WID' }, $value: mockWorkdayID },
                    { $attributes: { type: 'Supplier_Invoice_Reference_ID' }, $value: 'SUPPLIER_INVOICE-3-464217' },
                  ]
                },
                Supplier_Invoice_Data: [{ Invoice_Number: 'SUPIN-456378', Invoice_ID: 'INV-001' }]
              }
            ]
          }
        });
      });

      const result = await getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID);

      expect(result.invoice.Invoice_Number).toBe('SUPIN-456378');
    });

    it('does not treat Supplier_Invoice_Reference_ID as Invoice_Number when SOAP omits it', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: [
              {
                Supplier_Invoice_Reference: {
                  ID: [
                    { $attributes: { type: 'WID' }, $value: mockWorkdayID },
                    { $attributes: { type: 'Supplier_Invoice_Reference_ID' }, $value: 'SUPPLIER_INVOICE-3-464217' },
                  ]
                },
                Supplier_Invoice_Data: [{ Invoice_ID: 'INV-001' }]
              }
            ]
          }
        });
      });

      const result = await getSupplierInvoiceWithAttachments(mockContext, mockWorkdayID);

      expect(result.invoice.Invoice_Number).toBeUndefined();
    });
  });

  describe('credit memo original invoice and adjustment lookups (fictional)', () => {
    const mockContext = {
      workdayConfig: { domain: 'test.workday.com', tenant: 'test-tenant', clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' },
    };
    const supplierWid = 's'.repeat(32);
    const invoiceWid = 'a'.repeat(32);
    const wid = (value: string) => ({ ID: [{ $attributes: { type: 'WID' }, $value: value }] });

    function mockWorkday(options: { wql?: unknown[]; invoicePages?: any[]; adjustment?: any; adjustmentError?: unknown; invoiceError?: unknown }) {
      (global.fetch as jest.Mock).mockImplementation((url: unknown) => Promise.resolve({
        ok: true,
        json: jest.fn().mockResolvedValue(String(url).includes('/token')
          ? { access_token: 'mock-access-token' }
          : { total: (options.wql ?? []).length, data: options.wql ?? [] }),
      }));
      const pages = [...(options.invoicePages ?? [])];
      const client = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn((_request: any, callback: any) => (
          options.invoiceError ? callback(options.invoiceError, null) : callback(null, pages.shift() ?? { Response_Data: {} })
        )),
        Get_Supplier_Invoice_Adjustments: jest.fn((_request: any, callback: any) => (
          options.adjustmentError ? callback(options.adjustmentError, null) : callback(null, options.adjustment ?? { Response_Data: {} })
        )),
      };
      require('strong-soap').soap.createClient.mockImplementation((_wsdl: any, _options: any, callback: any) => callback(null, client));
      return client;
    }
    const invoiceEntry = (id: string, data: Record<string, unknown>) => ({
      Supplier_Invoice_Reference: wid(id),
      Supplier_Invoice_Data: [data],
    });
    const supplierInvoicePage = (entries: unknown[]) => ({ Response_Data: { Supplier_Invoice: entries }, Response_Results: { Total_Pages: 1 } });

    it('finds a SUPIN of the same supplier and reads its numbers', async () => {
      mockWorkday({
        wql: [{ workdayID: invoiceWid, invoiceNumber: 'SUPIN-400001', isCanceled: false }],
        invoicePages: [supplierInvoicePage([invoiceEntry(invoiceWid, { Invoice_Number: 'SUPIN-400001', Suppliers_Invoice_Number: 'LNS-90210', Supplier_Reference: wid(supplierWid) })])],
      });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supin', value: 'SUPIN-400001' } }))
        .resolves.toEqual({ status: 'found', original: { workdayId: invoiceWid, invoiceNumber: 'SUPIN-400001', suppliersInvoiceNumber: 'LNS-90210' } });
    });

    it('does not link a SUPIN that belongs to another supplier', async () => {
      mockWorkday({
        wql: [{ workdayID: invoiceWid, invoiceNumber: 'SUPIN-400001', isCanceled: false }],
        invoicePages: [supplierInvoicePage([invoiceEntry(invoiceWid, { Invoice_Number: 'SUPIN-400001', Supplier_Reference: wid('o'.repeat(32)) })])],
      });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supin', value: 'SUPIN-400001' } }))
        .resolves.toEqual({ status: 'other_supplier' });
    });

    it('does not link a SUPIN that is canceled or unknown', async () => {
      mockWorkday({ wql: [{ workdayID: invoiceWid, invoiceNumber: 'SUPIN-400001', isCanceled: true }] });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supin', value: 'SUPIN-400001' } }))
        .resolves.toEqual({ status: 'not_found' });
      mockWorkday({ wql: [] });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supin', value: 'SUPIN-400001' } }))
        .resolves.toEqual({ status: 'not_found' });
    });

    it('rejects a malformed SUPIN without querying Workday', async () => {
      const client = mockWorkday({});
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supin', value: "SUPIN-1' OR 1=1" } }))
        .resolves.toEqual({ status: 'not_found' });
      expect(client.Get_Supplier_Invoices).not.toHaveBeenCalled();
    });

    it('matches a supplier invoice number among the supplier invoices, skipping canceled ones', async () => {
      mockWorkday({
        invoicePages: [supplierInvoicePage([
          invoiceEntry(invoiceWid, { Invoice_Number: 'SUPIN-400001', Suppliers_Invoice_Number: 'lns-90210' }),
          invoiceEntry('c'.repeat(32), { Invoice_Number: 'SUPIN-400005', Suppliers_Invoice_Number: 'LNS-90210', Invoice_Cancel_Reason_Reference: wid('r'.repeat(32)) }),
          invoiceEntry('d'.repeat(32), { Invoice_Number: 'SUPIN-400006', Suppliers_Invoice_Number: 'LNS-11111' }),
        ])],
      });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supplier_number', value: 'LNS-90210' } }))
        .resolves.toMatchObject({ status: 'found', original: { workdayId: invoiceWid, invoiceNumber: 'SUPIN-400001' } });
    });

    it('does not link a supplier invoice number when the supplier has more pages than were searched', async () => {
      mockWorkday({
        invoicePages: Array.from({ length: 10 }, (_, index) => ({
          Response_Data: { Supplier_Invoice: index === 0 ? [invoiceEntry(invoiceWid, { Invoice_Number: 'SUPIN-400001', Suppliers_Invoice_Number: 'LNS-90210' })] : [] },
          Response_Results: { Total_Pages: 11 },
        })),
      });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supplier_number', value: 'LNS-90210' } }))
        .resolves.toEqual({ status: 'incomplete' });
    });

    it('calls a supplier invoice number ambiguous when two live invoices carry it', async () => {
      mockWorkday({
        invoicePages: [supplierInvoicePage([
          invoiceEntry(invoiceWid, { Invoice_Number: 'SUPIN-400001', Suppliers_Invoice_Number: 'LNS-90210' }),
          invoiceEntry('d'.repeat(32), { Invoice_Number: 'SUPIN-400006', Suppliers_Invoice_Number: 'LNS-90210' }),
        ])],
      });
      await expect(lookupOriginalInvoice(mockContext, { supplierWID: supplierWid, candidate: { kind: 'supplier_number', value: 'LNS-90210' } }))
        .resolves.toEqual({ status: 'ambiguous' });
    });

    it('reports a live adjustment with its number', async () => {
      mockWorkday({ adjustment: { Response_Data: { Supplier_Invoice_Adjustment: [{ Supplier_Invoice_Adjustment_Data: [{ Invoice_Number: 'SUPIN-400010', Invoice_Document_Status_Reference: { ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'DRAFT' }] } }] }] } } });
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid))
        .resolves.toMatchObject({ found: true, isCanceled: false, adjustmentNumber: 'SUPIN-400010' });
    });

    it('reports a canceled adjustment as canceled, and a missing one as not found', async () => {
      mockWorkday({ adjustment: { Response_Data: { Supplier_Invoice_Adjustment: [{ Supplier_Invoice_Adjustment_Data: [{ Invoice_Number: 'SUPIN-400010', Invoice_Cancel_Reason_Reference: wid('r'.repeat(32)) }] }] } } });
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid)).resolves.toMatchObject({ found: true, isCanceled: true });
      mockWorkday({});
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid)).resolves.toEqual({ found: false, isCanceled: false });
    });

    it('treats a validation fault as not found but lets other Workday errors through', async () => {
      mockWorkday({ adjustmentError: { Validation_Fault: { Validation_Error: [{ Message: 'Invalid ID value.', Detail_Message: 'Invalid ID value.', Xpath: '/x' }] } } });
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid)).resolves.toEqual({ found: false, isCanceled: false });
      mockWorkday({ adjustmentError: { Validation_Fault: { Validation_Error: [{ Message: 'The supplier is inactive.', Detail_Message: 'The supplier is inactive.', Xpath: '/x' }] } } });
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid)).rejects.toBeDefined();
      mockWorkday({ adjustmentError: new Error('connection reset') });
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid)).rejects.toThrow('connection reset');
    });

    it('rejects with a summary that carries no request headers', async () => {
      mockWorkday({ adjustmentError: Object.assign(new Error('socket hang up'), { request: { headers: { Authorization: 'Bearer secret-token-value' } } }) });
      const failure = await getSupplierInvoiceAdjustmentStatus(mockContext, invoiceWid).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain('socket hang up');
      expect(JSON.stringify(failure) + String((failure as Error).stack)).not.toContain('secret-token-value');
    });

    describe('getSupplierInvoiceSupplierWid', () => {
      it('reads the supplier the invoice is booked on', async () => {
        mockWorkday({ invoicePages: [supplierInvoicePage([invoiceEntry(invoiceWid, { Supplier_Reference: wid(supplierWid) })])] });
        await expect(getSupplierInvoiceSupplierWid(mockContext, invoiceWid)).resolves.toBe(supplierWid);
      });

      it('never logs the request headers of a failed read', async () => {
        const { debug } = require('@pga/logger');
        debug.mockClear();
        mockWorkday({ invoiceError: Object.assign(new Error('socket hang up'), { request: { headers: { Authorization: 'Bearer secret-token-value' } } }) });

        await expect(getSupplierInvoiceSupplierWid(mockContext, invoiceWid)).rejects.toThrow();

        const logged = JSON.stringify(debug.mock.calls);
        expect(logged).toContain('socket hang up');
        expect(logged).not.toContain('secret-token-value');
      });
    });

    it('rejects a malformed adjustment id', async () => {
      await expect(getSupplierInvoiceAdjustmentStatus(mockContext, 'not-a-wid')).rejects.toThrow('Invalid adjustment Workday ID');
    });
  });

  describe('getSupplierInvoiceEditability', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };
    const wid = 'a'.repeat(32);

    function mockWqlRows(rows: unknown[]) {
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ total: rows.length, data: rows })
        });
    }

    it('is editable for Draft, unpaid, uncancelled invoices', async () => {
      mockWqlRows([{
        workdayID: wid,
        invoiceStatusAsText: 'Draft',
        isCanceled: false,
        invoiceIsPaid: false,
        invoiceIsPartiallyPaid: false,
      }]);

      await expect(getSupplierInvoiceEditability(mockContext, wid)).resolves.toEqual({
        found: true,
        editable: true,
        status: 'Draft',
        isCanceled: false,
        isPaid: false,
        isPartiallyPaid: false,
      });
      const wqlUrl = decodeURIComponent((global.fetch as jest.Mock).mock.calls[1][0] as string)
        .replace(/\+/g, ' ');
      expect(wqlUrl).toContain(`workdayID = '${wid}'`);
    });

    it.each([
      [{ invoiceStatusAsText: 'Approved', isCanceled: false, invoiceIsPaid: false, invoiceIsPartiallyPaid: false }],
      [{ invoiceStatusAsText: 'Draft', isCanceled: false, invoiceIsPaid: true, invoiceIsPartiallyPaid: false }],
      [{ invoiceStatusAsText: 'Draft', isCanceled: false, invoiceIsPaid: false, invoiceIsPartiallyPaid: true }],
      [{ invoiceStatusAsText: 'Draft', isCanceled: true, invoiceIsPaid: false, invoiceIsPartiallyPaid: false }],
    ])('is not editable when %j', async (flags) => {
      mockWqlRows([{ workdayID: wid, ...flags }]);

      const result = await getSupplierInvoiceEditability(mockContext, wid);
      expect(result.found).toBe(true);
      expect(result.editable).toBe(false);
    });

    it('fails closed when paid/canceled flags come back as strings or are missing', async () => {
      mockWqlRows([{ workdayID: wid, invoiceStatusAsText: 'Draft', isCanceled: '0', invoiceIsPaid: '1', invoiceIsPartiallyPaid: '0' }]);
      const paid = await getSupplierInvoiceEditability(mockContext, wid);
      expect(paid.editable).toBe(false);
      expect(paid.isPaid).toBe(true);

      mockWqlRows([{ workdayID: wid, invoiceStatusAsText: 'Draft' }]);
      const unknown = await getSupplierInvoiceEditability(mockContext, wid);
      expect(unknown.editable).toBe(false);

      mockWqlRows([{ workdayID: wid, invoiceStatusAsText: 'Draft', isCanceled: 'false', invoiceIsPaid: '0', invoiceIsPartiallyPaid: 0 }]);
      const draft = await getSupplierInvoiceEditability(mockContext, wid);
      expect(draft.editable).toBe(true);
    });

    it('reports not found when Workday has no such invoice', async () => {
      mockWqlRows([]);

      await expect(getSupplierInvoiceEditability(mockContext, wid)).resolves.toEqual({
        found: false,
        editable: false,
      });
    });

    it('rejects malformed invoice IDs instead of querying', async () => {
      await expect(getSupplierInvoiceEditability(mockContext, "abc' OR '1'='1")).rejects.toThrow(
        'Invalid invoice Workday ID'
      );
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('submitSupplierInvoiceUpdate', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };

    const mockInvoiceWorkdayID = 'invoice-wid';
    const mockSupplierID = 'abc123supplierWID';
    const submitSupplierInvoiceUpdateForTest = (overrides: Partial<Parameters<typeof submitSupplierInvoiceUpdate>[1]> = {}) => submitSupplierInvoiceUpdate(mockContext, {
      invoiceWorkdayID: mockInvoiceWorkdayID,
      supplierWID: mockSupplierID,
      buildNotes: () => '',
      ...overrides
    });

    beforeEach(() => {
      Object.defineProperty(process, 'cwd', {
        value: jest.fn(() => '/test/path'),
        writable: true
      });

      delete process.env.FALLBACK_PAYMENT_TERMS_ID;
      delete process.env.FALLBACK_FUND_ID;
      delete process.env.FALLBACK_COST_CENTER_ID;
      delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
      delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
      delete process.env.FALLBACK_SPEND_CATEGORY_ID;
      delete process.env.FALLBACK_LOB_ID;

      // Mock fetch for OAuth token
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      proposeWorkdaySubmitRepair.mockResolvedValue({
        decision: 'give_up',
        reason: 'No safe repair available',
        supplierMode: 'preserve'
      });
    });

    it('should throw error when invoice not found', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockResponse = {
        Response_Data: {}
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockResponse);
      });

      await expect(submitSupplierInvoiceUpdateForTest())
        .rejects.toThrow(`No invoice found for workdayID: ${mockInvoiceWorkdayID}`);
    });

    it('should handle SOAP update error', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      // Mock successful getSupplierInvoice
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(new Error('Update failed'), null);
      });

      await expect(submitSupplierInvoiceUpdateForTest())
        .rejects.toThrow('Update failed');

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
    });

    it('should embed resend attachments and company reference on update', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: 'SUPIN-1',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '100.00'
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, {});
      });

      await submitSupplierInvoiceUpdateForTest({
        companyWID: 'Default_OCR_Company',
        companyReferenceType: 'Company_Reference_ID',
        attachments: [
          { fileName: 'v2.pdf', contentType: 'application/pdf', base64Content: 'djI=' },
          { fileName: 'w9.pdf', contentType: 'application/pdf', base64Content: 'dzk=' },
        ],
      });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Company_Reference).toEqual({
        ID: [{ $attributes: { type: 'Company_Reference_ID' }, $value: 'Default_OCR_Company' }]
      });
      expect(data.Attachment_Data).toEqual([
        {
          $attributes: { Content_Type: 'application/pdf', Filename: 'w9.pdf' },
          File_Content: 'dzk=',
        },
        {
          $attributes: { Content_Type: 'application/pdf', Filename: 'v2.pdf' },
          File_Content: 'djI=',
        },
      ]);
    });

    describe('invoice currency on an existing invoice', () => {
      const setup = (existingCurrency: string) => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Data: {
              Supplier_Invoice: {
                Supplier_Invoice_Data: {
                  Invoice_Number: '12345',
                  Company_Reference: { ID: 'company-wid' },
                  Currency_Reference: { ID: existingCurrency },
                  Invoice_Date: '2024-01-01',
                  Control_Amount_Total: '100.00'
                }
              }
            }
          });
        });
        return mockClient;
      };
      const fault = (message: string) => ({
        Validation_Fault: { Validation_Error: { Message: message } }
      });
      const dataOf = (request: any) => request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;

      it('keeps the currency Workday holds when a retry moves the update to the default supplier', async () => {
        const mockClient = setup('GBP');
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          requests.push(request);
          if (requests.length === 1) {
            callback(fault('Validation_Fault: supplier is invalid'), null);
            return;
          }
          callback(null, {});
        });

        const result = await submitSupplierInvoiceUpdateForTest({ currencyWID: 'EUR' });

        expect(dataOf(requests[0]).Currency_Reference).toEqual({ ID: [{ $attributes: { type: 'Currency_ID' }, $value: 'EUR' }] });
        expect(dataOf(requests[1]).Currency_Reference).toEqual({ ID: 'GBP' });
        expect(result.appliedFallbacks.find(f => f.field === 'currency')?.label)
          .toBe("currency left as Workday had it instead of EUR (the default supplier's accepted currencies are not checked)");
      });

      it('retries a currency fault on an update without the currency, keeping what Workday holds', async () => {
        const mockClient = setup('GBP');
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          requests.push(request);
          if (requests.length === 1) {
            callback(fault('The currency EUR is not allowed for this company.'), null);
            return;
          }
          callback(null, {});
        });

        const result = await submitSupplierInvoiceUpdateForTest({ currencyWID: 'EUR' });

        expect(requests).toHaveLength(2);
        expect(dataOf(requests[1]).Currency_Reference).toEqual({ ID: 'GBP' });
        expect(result.appliedFallbacks).toContainEqual({
          field: 'currency',
          label: 'currency left as Workday had it instead of EUR (Workday rejected it)',
          dueToValidationError: true,
        });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });
    });

    it('should retry invoice date validation faults with the default invoice date', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-02-21T12:00:00Z'));

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);

        if (capturedRequests.length === 1) {
          callback({
            Validation_Fault: {
              Validation_Error: {
                Message: 'The entered information does not meet the restrictions defined for this field.',
                Detail_Message: 'The invoice date must be the first day of the month.',
                Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Date'
              }
            }
          }, null);
          return;
        }

        callback(null, { Response_Data: { success: true } });
      });

      const result = await submitSupplierInvoiceUpdateForTest({
        invoiceDate: '2025-02-15'
      });

      expect(result.success).toBe(true);
      expect(result.priorFailures).toEqual([
        {
          attempt: 1,
          message: 'The invoice date must be the first day of the month.',
        },
      ]);
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-02-15');
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-02-01');
      expect(debug).toHaveBeenCalledWith(expect.stringMatching(/^Submitted lines for invoice .* \(attempt 2\): unchanged from attempt 1$/));

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
      expect(classifyWorkdayValidationField).toHaveBeenCalledWith({
        validation: {
          message: 'The entered information does not meet the restrictions defined for this field.',
          detailMessage: 'The invoice date must be the first day of the month.',
          xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Date'
        },
        allowedRetryFields: ['invoiceDate']
      });
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
      jest.useRealTimers();
    });

    it('should retry quantity times unit cost faults by zeroing quantity and unit cost', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '1105.49'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);

        if (capturedRequests.length === 1) {
          callback({
            Validation_Fault: {
              Validation_Error: {
                Message: 'Either Quantity and Unit Cost must equal zero or the Extended Amount must equal Quantity * Unit Cost. Currently 37 * 29.88 does not equal 1105.49. Expected Amount: 1105.56.',
                Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Extended_Amount'
              }
            }
          }, null);
          return;
        }

        callback(null, { Response_Data: { success: true } });
      });

      const result = await submitSupplierInvoiceUpdateForTest({
        finalLines: [{
          lineOrder: 1,
          description: 'Sintra Signs',
          quantity: 37,
          unitCost: 29.88,
          extendedAmount: 1105.49,
        }]
      });

      expect(result.success).toBe(true);
      expect(result.priorFailures).toEqual([
        {
          attempt: 1,
          message: 'Either Quantity and Unit Cost must equal zero or the Extended Amount must equal Quantity * Unit Cost. Currently 37 * 29.88 does not equal 1105.49. Expected Amount: 1105.56.',
        },
      ]);
      expect(result.appliedFallbacks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'invoiceLineAmounts',
            label: 'quantity and unit cost set to zero',
          }),
        ])
      );
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0]).toMatchObject({
        Quantity: 37,
        Unit_Cost: 29.88,
        Extended_Amount: 1105.49,
      });
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0]).toMatchObject({
        Quantity: 0,
        Unit_Cost: 0,
        Extended_Amount: 1105.49,
      });

      const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
      expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
    });

    it('should retry unit cost decimal precision faults with amount-only lines that keep the total', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2026-10-07',
                Control_Amount_Total: '5500.00'
              }
            }
          }
        });
      });

      const precisionFault = 'Decimal precision of 6 exceeded for Unit Cost: 224.9488753';
      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);
        if (capturedRequests.length === 1) {
          callback({
            Validation_Fault: {
              Validation_Error: {
                Message: precisionFault,
                Xpath: '/ns1:Submit_Supplier_Invoice_Request[1]/ns1:Supplier_Invoice_Data[1]/ns1:Invoice_Line_Replacement_Data[1]/ns1:Unit_Cost[1]'
              }
            }
          }, null);
          return;
        }
        callback(null, { Response_Data: { success: true } });
      });

      const result = await submitSupplierInvoiceUpdateForTest({
        extractedAmountDue: '$5,500.00',
        finalLines: [{
          lineOrder: 1,
          description: 'PSO-RISK-ADVISORY - Consultant',
          quantity: 24.45,
          unitCost: 224.9488753,
          extendedAmount: 5500,
        }]
      });

      expect(result.success).toBe(true);
      expect(result.priorFailures).toEqual([{ attempt: 1, message: precisionFault }]);
      expect(result.appliedFallbacks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'invoiceLineAmounts', label: 'quantity and unit cost set to zero' }),
        ])
      );
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0]).toMatchObject({
        Quantity: 0,
        Unit_Cost: 0,
        Extended_Amount: 5500,
      });
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Control_Amount_Total).toBe(5500);

      const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
      expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
    });

    it('retries a mixed fault with one line precision error as amount-only on every eligible line, keeping totals and PO links', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });
      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2026-10-07',
                Control_Amount_Total: '5600.00'
              }
            }
          }
        });
      });
      const lineXpath = (index: number, field: string) => `/ns1:Submit_Supplier_Invoice_Request[1]/ns1:Supplier_Invoice_Data[1]/ns1:Invoice_Line_Replacement_Data[${index}]/ns1:${field}[1]`;
      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);
        if (capturedRequests.length === 1) {
          callback({
            Validation_Fault: {
              Validation_Error: [
                { Message: 'Enter a valid memo', Xpath: lineXpath(2, 'Memo') },
                { Message: 'Decimal precision of 6 exceeded for Unit Cost: 224.9488753', Xpath: lineXpath(1, 'Unit_Cost') },
              ]
            }
          }, null);
          return;
        }
        callback(null, { Response_Data: { success: true } });
      });

      const result = await submitSupplierInvoiceUpdateForTest({
        extractedAmountDue: '$5,600.00',
        finalLines: [
          { lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.9488753, extendedAmount: 5500 },
          { lineOrder: 2, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100, purchaseOrderLineId: 'POL-002' },
        ]
      });

      expect(result.success).toBe(true);
      const retried = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(retried.Invoice_Line_Replacement_Data[0]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: 5500 });
      expect(retried.Invoice_Line_Replacement_Data[1]).toMatchObject({
        Quantity: 0,
        Unit_Cost: 0,
        Extended_Amount: 100,
        Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-002' }] },
      });
      expect(retried.Control_Amount_Total).toBe(5600);
    });

    it('should submit normalized LevelBlue lines within the WSDL decimal limits on the first attempt', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2026-10-07',
                Control_Amount_Total: '5500.00'
              }
            }
          }
        });
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);
        callback(null, { Response_Data: { success: true } });
      });

      const finalLines = normalizeSupplierInvoiceLineAmounts([
        { lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.9488753, extendedAmount: 5500 },
        { lineOrder: 2, description: 'Hours', quantity: 2.555, unitCost: 1000, extendedAmount: null },
        { lineOrder: 3, description: 'Fuel surcharge', quantity: 0, unitCost: 0, extendedAmount: 10.005 },
        { lineOrder: 4, description: 'Service credit', quantity: 1, unitCost: -12.3456789, extendedAmount: -12.35 },
      ], true);
      const result = await submitSupplierInvoiceUpdateForTest({ extractedAmountDue: '$8,052.66', finalLines });

      expect(result.success).toBe(true);
      expect(capturedRequests).toHaveLength(1);
      const submittedLines = capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
      expect(submittedLines[0]).toMatchObject({ Quantity: 24.45, Unit_Cost: 224.948875, Extended_Amount: 5500 });
      expect(submittedLines[1]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: 2555 });
      expect(submittedLines[2]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: 10.005 });
      expect(submittedLines[3]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: -12.35 });
    });

    it('should not repair-retry validation faults when that field already uses a fallback value', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-02-21T12:00:00Z'));

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(new Error('Validation_Fault: invoice date is invalid'), null);
      });

      await expect(
        submitSupplierInvoiceUpdateForTest()
      ).rejects.toThrow('Validation_Fault: invoice date is invalid');

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
      jest.useRealTimers();
    });

    it('should retry payment terms validation faults with fallback payment terms', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const existingPaymentTerms = { ID: [{ $attributes: { type: 'WID' }, $value: 'existing-payment-terms-wid' }] };
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Payment_Terms_Reference: existingPaymentTerms
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);

        if (capturedRequests.length === 1) {
          callback(new Error('Validation_Fault: payment terms are invalid'), null);
          return;
        }

        callback(null, { Response_Data: { success: true } });
      });

      process.env.FALLBACK_PAYMENT_TERMS_ID = 'fallback-payment-terms-id';
      const buildNotes = jest.fn().mockReturnValue('');

      const result = await submitSupplierInvoiceUpdateForTest({
        invoiceDate: '2025-02-15',
        buildNotes,
      });

      expect(buildNotes).toHaveBeenCalledTimes(2);
      expect(buildNotes.mock.calls[0][1]).toEqual([]);
      expect(buildNotes.mock.calls[1][1]).toEqual([
        expect.objectContaining({ attempt: 1, message: 'Validation_Fault: payment terms are invalid' }),
      ]);

      expect(result.success).toBe(true);
      expect(result.priorFailures).toEqual([
        {
          attempt: 1,
          message: 'Validation_Fault: payment terms are invalid',
        },
      ]);
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toEqual(existingPaymentTerms);
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toEqual({
        ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'fallback-payment-terms-id' }]
      });

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
    });

    it('should retry only the failing non-fallback field when another field already uses a fallback', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-02-21T12:00:00Z'));

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);

        if (capturedRequests.length === 1) {
          callback(new Error('Validation_Fault: supplier is invalid'), null);
          return;
        }

        callback(null, { Response_Data: { success: true } });
      });

      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';

      const result = await submitSupplierInvoiceUpdateForTest();

      expect(result.success).toBe(true);
      expect(result.priorFailures).toEqual([
        {
          attempt: 1,
          message: 'Validation_Fault: supplier is invalid',
        },
      ]);
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-02-01');
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-02-01');
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value).toBe(mockSupplierID);
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value).toBe('default-supplier-wid');

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
      jest.useRealTimers();
    });

    it('should repeat field-specific fallback retries for new validation fields up to three attempts', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const existingPaymentTerms = { ID: [{ $attributes: { type: 'WID' }, $value: 'existing-payment-terms-wid' }] };
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Payment_Terms_Reference: existingPaymentTerms
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);

        if (capturedRequests.length === 1) {
          callback(new Error('Validation_Fault: supplier is invalid'), null);
          return;
        }

        if (capturedRequests.length === 2) {
          callback(new Error('Validation_Fault: payment terms are invalid'), null);
          return;
        }

        callback(null, { Response_Data: { success: true } });
      });

      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
      process.env.FALLBACK_PAYMENT_TERMS_ID = 'fallback-payment-terms-id';

      const result = await submitSupplierInvoiceUpdateForTest({
        invoiceDate: '2025-02-15'
      });

      expect(result.success).toBe(true);
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(3);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value).toBe(mockSupplierID);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toEqual(existingPaymentTerms);
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value).toBe('default-supplier-wid');
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toEqual(existingPaymentTerms);
      expect(capturedRequests[2].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value).toBe('default-supplier-wid');
      expect(capturedRequests[2].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toEqual({
        ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'fallback-payment-terms-id' }]
      });
    });

    it('should rethrow validation faults after a fallback retry fails', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-03-21T12:00:00Z'));

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);
        callback(new Error('Validation_Fault: invoice date must be valid'), null);
      });

      await expect(
        submitSupplierInvoiceUpdateForTest({
          invoiceDate: '2025-03-15'
        })
      ).rejects.toMatchObject({
        message: 'Validation_Fault: invoice date must be valid',
        priorFailures: [
          { attempt: 1, message: 'Validation_Fault: invoice date must be valid' },
          { attempt: 2, fallback: 'default invoice date', message: 'Validation_Fault: invoice date must be valid' },
        ],
      });

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-03-15');
      expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-03-01');

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
      jest.useRealTimers();
    });

    it('should not retry validation faults without a matching configured fallback field', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);
        callback(new Error('Validation_Fault: duplicate payload should not be retried'), null);
      });

      const rejected = submitSupplierInvoiceUpdateForTest({
        invoiceDate: '2025-04-15'
      });
      await expect(rejected).rejects.toMatchObject({
        message: 'Validation_Fault: duplicate payload should not be retried',
      });
      await expect(rejected).rejects.not.toHaveProperty('priorFailures');

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2025-04-15');

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
    });

    it('should update supplier successfully', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      // Mock successful getSupplierInvoice
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Payment_Terms_Reference: { ID: 'payment-terms-wid' }
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const mockSubmitResponse = {
        Response_Data: { success: true }
      };

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, mockSubmitResponse);
      });

      const extractedInvoiceDate = '2025-02-15';
      const result = await submitSupplierInvoiceUpdateForTest({
        invoiceDate: extractedInvoiceDate
      });

      expect(result.success).toBe(true);
      expect(result.message).toContain(mockInvoiceWorkdayID);
      expect(result.message).toContain(mockSupplierID);

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Reference: expect.objectContaining({
              ID: expect.arrayContaining([
                expect.objectContaining({
                  $attributes: { type: 'WID' },
                  $value: mockInvoiceWorkdayID
                })
              ])
            }),
            Supplier_Invoice_Data: expect.objectContaining({
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: extractedInvoiceDate,
              Invoice_Number: '12345',
              Control_Amount_Total: '100.00',
              Supplier_Reference: expect.objectContaining({
                ID: expect.arrayContaining([
                  expect.objectContaining({
                    $attributes: { type: 'WID' },
                    $value: mockSupplierID
                  })
                ])
              })
            })
          })
        }),
        expect.any(Function)
      );
    });

    it('should default invoice date to the first day of the current month when document date is unavailable', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-04-21T12:00:00Z'));

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2026-04-01');

      jest.useRealTimers();
    });

    it('preserves Invoice_Received_Date from Get on update when invoiceReceivedDate is not set', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Invoice_Received_Date: '2024-06-15',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Received_Date).toBe('2024-06-15');
    });

    it('should preserve optional fields when present', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Payment_Terms_Reference: { ID: 'payment-terms-wid' },
              Due_Date_Override: '2024-02-01',
              Default_Tax_Option_Reference: { ID: 'tax-option-wid' }
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Data: expect.objectContaining({
              Payment_Terms_Reference: { ID: 'payment-terms-wid' },
              Due_Date_Override: '2024-02-01',
              Tax_Amount: 0,
              Default_Tax_Option_Reference: { ID: [{ $attributes: { type: 'Tax_Option_ID' }, $value: 'ENTER_TAX_DUE' }] }
            })
          })
        }),
        expect.any(Function)
      );
    });

    describe('Due_Date_Override on update', () => {
      const submitOverDraft = async (
        overrides: Partial<Parameters<typeof submitSupplierInvoiceUpdate>[1]>,
        submitError?: Error,
      ) => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn((_request: any, callback: any) => callback(null, {
            Response_Data: {
              Supplier_Invoice: {
                Supplier_Invoice_Data: {
                  Invoice_Number: '12345',
                  Company_Reference: { ID: 'company-wid' },
                  Currency_Reference: { ID: 'USD' },
                  Invoice_Date: '2026-10-10',
                  Control_Amount_Total: '100.00',
                  Due_Date_Override: '2026-12-01',
                },
              },
            },
          })),
          Submit_Supplier_Invoice: jest.fn(),
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => callback(null, mockClient));
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(submitError ?? null, submitError ? null : { Response_Data: { success: true } });
        });
        const result = submitError
          ? await submitSupplierInvoiceUpdateForTest(overrides).catch((error) => error)
          : await submitSupplierInvoiceUpdateForTest(overrides);
        return { result, data: capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data, mockClient };
      };

      it('replaces the draft override with the extracted due date', async () => {
        const { data } = await submitOverDraft({ invoiceDate: '2026-10-10', dueDate: '2026-11-11' });

        expect(data.Due_Date_Override).toBe('2026-11-11');
      });

      it('keeps the draft override when the extracted due date is earlier than the invoice date', async () => {
        const { data, result } = await submitOverDraft({ invoiceDate: '2026-10-10', dueDate: '2026-10-09' });

        expect(data.Due_Date_Override).toBe('2026-12-01');
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          { field: 'dueDate', label: 'due date not applied (2026-10-09 is earlier than invoice date 2026-10-10)' },
        ]));
      });

      it.each([
        ["You can't override the invoice due date when you enter payment schedules.", undefined, 'omitted due date and the current override (payment schedules)'],
        ['Due Date must not be earlier than Invoice Date.', '2026-12-01', 'omitted due date'],
      ])('on "%s" over a draft override, the retry sends %s', async (message, retryOverride, label) => {
        const fault = Object.assign(new Error(message), {
          detail: { Validation_Fault: { Validation_Error: { Message: message } } },
        });
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn((_request: any, callback: any) => callback(null, {
            Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345', Invoice_Date: '2026-10-10', Control_Amount_Total: '100.00', Due_Date_Override: '2026-12-01',
            } } },
          })),
          Submit_Supplier_Invoice: jest.fn()
            .mockImplementationOnce((_request: any, callback: any) => callback(fault, null))
            .mockImplementationOnce((_request: any, callback: any) => callback(null, { Response_Data: { success: true } })),
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => callback(null, mockClient));
        const buildNotes = jest.fn(() => 'notes');

        const result = await submitSupplierInvoiceUpdateForTest({ invoiceDate: '2026-10-10', dueDate: '2026-11-11', buildNotes });

        const sent = mockClient.Submit_Supplier_Invoice.mock.calls.map(([request]: any[]) => request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data);
        expect(sent[0].Due_Date_Override).toBe('2026-11-11');
        expect(sent[1].Due_Date_Override).toBe(retryOverride);
        const omitted = { field: 'dueDate', label, dueToValidationError: true };
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([omitted]));
        expect(buildNotes).toHaveBeenLastCalledWith(expect.arrayContaining([omitted]), expect.any(Array));
      });

      it('never removes an override the agent did not extract on a due date fault', async () => {
        const fault = Object.assign(new Error('Due Date must not be earlier than Invoice Date.'), {
          detail: { Validation_Fault: { Validation_Error: { Message: 'Due Date must not be earlier than Invoice Date.' } } },
        });
        const { data, mockClient } = await submitOverDraft({ invoiceDate: '2026-10-10' }, fault);

        expect(data.Due_Date_Override).toBe('2026-12-01');
        const sent = mockClient.Submit_Supplier_Invoice.mock.calls.map(([request]: any[]) => request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Due_Date_Override);
        expect(sent.every((value: unknown) => value === '2026-12-01')).toBe(true);
      });

      it('resends the current override as an ISO date, and an unrecognized one unchanged', async () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn((_request: any, callback: any) => callback(null, {
            Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345', Invoice_Date: '2026-10-10', Control_Amount_Total: '100.00', Due_Date_Override: { $value: '2026-12-01-08:00' },
            } } },
          })),
          Submit_Supplier_Invoice: jest.fn((_request: any, callback: any) => callback(null, { Response_Data: { success: true } })),
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => callback(null, mockClient));

        await submitSupplierInvoiceUpdateForTest({ invoiceDate: '2026-10-10' });

        expect(mockClient.Submit_Supplier_Invoice.mock.calls[0][0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Due_Date_Override).toBe('2026-12-01');

        for (const [current, expected] of [[new Date('2026-12-01'), '2026-12-01'], ['12/01/2026 odd', '12/01/2026 odd'], ['2026-12-01+99:99', '2026-12-01+99:99']] as const) {
          mockClient.Get_Supplier_Invoices.mockImplementationOnce((_request: any, callback: any) => callback(null, {
            Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345', Invoice_Date: '2026-10-10', Control_Amount_Total: '100.00', Due_Date_Override: current,
            } } },
          }));
          await submitSupplierInvoiceUpdateForTest({ invoiceDate: '2026-10-10' });
          expect(mockClient.Submit_Supplier_Invoice.mock.calls.at(-1)![0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Due_Date_Override).toBe(expected);
        }
      });

      it('does not send an extracted due date that is not a calendar date', async () => {
        const { data } = await submitOverDraft({ invoiceDate: '2026-02-01', dueDate: '2026-02-30' });

        expect(data.Due_Date_Override).toBe('2026-12-01');
      });
    });

    it('should include work queue tag when environment variable is set', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: { success: true } });
      });

      process.env.WORKDAY_AGENT_MODIFIED_TAG_WID = 'test-work-queue-tag-wid';

      await submitSupplierInvoiceUpdateForTest();

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Data: expect.objectContaining({
              Work_Queue_Information_Data: expect.objectContaining({
                Work_Queue_Tags_Reference: expect.arrayContaining([
                  expect.objectContaining({
                    ID: expect.arrayContaining([
                      expect.objectContaining({
                        $attributes: { type: 'Work_Queue_Tag_ID' },
                        $value: 'test-work-queue-tag-wid'
                      })
                    ])
                  })
                ])
              })
            })
          })
        }),
        expect.any(Function)
      );
    });

    it('adds the banking-info work queue tag to an update only when flagged and keeps the invoice\'s tags', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });
      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '100.00',
                Work_Queue_Information_Data: {
                  Work_Queue_Tags_Reference: [{ ID: [{ $attributes: { type: 'Work_Queue_Tag_ID' }, $value: 'banking-tag' }] }]
                }
              }
            }
          }
        });
      });
      const captured: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        captured.push(request);
        callback(null, { Response_Data: { success: true } });
      });
      const tagIds = (request: any) => ([] as any[])
        .concat(request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Work_Queue_Information_Data?.Work_Queue_Tags_Reference ?? [])
        .flatMap((tag: any) => tag.ID.map((id: any) => id.$value));
      process.env.WORKDAY_AGENT_MODIFIED_TAG_WID = 'modified-tag';
      process.env.WORKDAY_BANKING_INFO_TAG_REF_ID = 'banking-tag';
      try {
        await submitSupplierInvoiceUpdateForTest({ bankingInfoIncluded: true });
        await submitSupplierInvoiceUpdateForTest({ bankingInfoIncluded: false });
      } finally {
        delete process.env.WORKDAY_BANKING_INFO_TAG_REF_ID;
        delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
      }

      expect(tagIds(captured[0])).toEqual(['banking-tag', 'modified-tag']);
      expect(tagIds(captured[1])).toEqual(['banking-tag', 'modified-tag']);
    });

    it('should include memo when provided', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: { success: true } });
      });

      const testNotes = 'AI Agent found matching supplier';
      const testMemo = 'Office supplies for March 2024';

      await submitSupplierInvoiceUpdateForTest({
        buildNotes: () => testNotes,
        memo: testMemo
      });

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Data: expect.objectContaining({
              Memo: testMemo,
              Work_Queue_Information_Data: expect.objectContaining({
                Work_Queue_Notes: `FINANCE AGENT:\n${testNotes}`
              })
            })
          })
        }),
        expect.any(Function)
      );
    });

    it('should not include memo when not provided', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Memo).toBeUndefined();
    });

    it('should prefer a provided memo over an existing invoice memo', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const existingMemo = 'Existing memo from user';
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Memo: existingMemo
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: { success: true } });
      });

      const aiMemo = 'AI extracted memo';
      await submitSupplierInvoiceUpdateForTest({
        memo: aiMemo
      });

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Data: expect.objectContaining({
              Memo: aiMemo
            })
          })
        }),
        expect.any(Function)
      );
    });

    it('should keep the existing memo when no replacement memo is provided', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const existingMemo = 'Existing memo from OCR';
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Memo: existingMemo
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Data: expect.objectContaining({
              Memo: existingMemo
            })
          })
        }),
        expect.any(Function)
      );
    });

    it('should include completed invoice lines in submit', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const completedLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'Item 1',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'CAT-1' }] },
        Worktags_Reference: { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-100' }] },
        Quantity: '1',
        Unit_Cost: '100',
        Extended_Amount: '100'
      };

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Invoice_Line_Replacement_Data: [completedLine]
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledWith(
        expect.objectContaining({
          Submit_Supplier_Invoice_Request: expect.objectContaining({
            Supplier_Invoice_Data: expect.objectContaining({
              Invoice_Line_Replacement_Data: [
                expect.objectContaining({
                  Supplier_Invoice_Line_ID: 'LINE-1',
                  Worktags_Reference: [completedLine.Worktags_Reference]
                })
              ]
            })
          })
        }),
        expect.any(Function)
      );
    });

    it('should omit OCR freight/shipping lines from Invoice_Line_Replacement_Data and recover Freight_Amount', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const merchandiseLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'Consulting Services',
        Quantity: '1',
        Unit_Cost: '100',
        Extended_Amount: '100'
      };
      const freightLine = {
        Supplier_Invoice_Line_ID: 'LINE-2',
        Item_Description: 'Shipping',
        Quantity: '1',
        Unit_Cost: '15',
        Extended_Amount: '15'
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '115.00',
                Invoice_Line_Replacement_Data: [merchandiseLine, freightLine]
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe(15);
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({ Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Consulting Services' })
      ]);
    });

    it('keeps an all-freight OCR line as the coded invoice line when the extracted freight equals it', async () => {
      process.env.FALLBACK_SPEND_CATEGORY_ID = 'DEFAULT-SPEND-CAT';

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const freightLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'Ground Shipping',
        Quantity: '1',
        Unit_Cost: '15',
        Extended_Amount: '15'
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '15.00',
                Invoice_Line_Replacement_Data: [freightLine]
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest({ extractedFreightAmount: '$15.00' });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data).not.toHaveProperty('Freight_Amount');
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({ Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Ground Shipping', Extended_Amount: '15' })
      ]);
    });

    it('should replace freight-only OCR with a remainder Invoice line when control exceeds freight', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '115.00',
                Invoice_Line_Replacement_Data: [{
                  Supplier_Invoice_Line_ID: 'LINE-1',
                  Item_Description: 'Ground Shipping',
                  Quantity: '1',
                  Unit_Cost: '15',
                  Extended_Amount: '15'
                }]
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest({ extractedFreightAmount: '$15.00' });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe(15);
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({
          Line_Order: 1,
          Item_Description: 'Invoice',
          Quantity: 1,
          Unit_Cost: 100,
          Extended_Amount: 100,
        })
      ]);
    });

    it('should use quantity zero on remainder Invoice line when invoice has no quantity column', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '115.00',
                Invoice_Line_Replacement_Data: [{
                  Supplier_Invoice_Line_ID: 'LINE-1',
                  Item_Description: 'Ground Shipping',
                  Quantity: '1',
                  Unit_Cost: '15',
                  Extended_Amount: '15'
                }]
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest({
        extractedFreightAmount: '$15.00',
        invoiceLineQuantityDisplayed: false,
      });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({
          Line_Order: 1,
          Item_Description: 'Invoice',
          Quantity: 0,
          Unit_Cost: 0,
          Extended_Amount: 100,
        })
      ]);
    });

    it('unwraps a single SOAP OCR line object and keeps it as the coded line of an all-freight invoice', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const freightLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'Ground Shipping',
        Quantity: '1',
        Unit_Cost: '15',
        Extended_Amount: '15'
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '15.00',
                Invoice_Line_Replacement_Data: freightLine
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest({ extractedFreightAmount: '$15.00' });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data).not.toHaveProperty('Freight_Amount');
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({ Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Ground Shipping' })
      ]);
    });

    const mockUpdateClient = (invoiceData: Record<string, unknown>) => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn((_request: any, callback: any) => {
          callback(null, { Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
            Invoice_Number: '12345',
            Company_Reference: { ID: 'company-wid' },
            Currency_Reference: { ID: 'USD' },
            Invoice_Date: '2024-01-01',
            ...invoiceData,
          } } } });
        }),
        Submit_Supplier_Invoice: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });
      const captured: { request?: any } = {};
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        captured.request = request;
        callback(null, { Response_Data: { success: true } });
      });
      return () => captured.request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
    };

    it('drops an OCR line that repeats header tax when no final lines were built', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '106.00',
        Tax_Amount: '6.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Consulting', Quantity: '1', Unit_Cost: '100', Extended_Amount: '100' },
          { Supplier_Invoice_Line_ID: 'LINE-2', Item_Description: 'Sales Tax', Quantity: '1', Unit_Cost: '6', Extended_Amount: '6' },
        ],
      });

      const result = await submitSupplierInvoiceUpdateForTest();

      const data = getData();
      expect(data.Tax_Amount).toBe('6.00');
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Consulting']);
      expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
        field: 'chargeReconciliation',
        label: 'Removed invoice line "Sales Tax" ($6.00): that amount is already on the header Tax_Amount.',
      }]));
    });

    it('keeps the coded freight line of an all-freight invoice on a resubmit without final lines', async () => {
      const freightLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'FRN52118A - Freight Charge - 42,000.00 Pounds',
        Quantity: '0',
        Unit_Cost: '0',
        Extended_Amount: '4595',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-Freight' }] },
      };
      const getData = mockUpdateClient({
        Control_Amount_Total: '4595.00',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [freightLine],
      });

      await submitSupplierInvoiceUpdateForTest();

      const data = getData();
      expect(data).not.toHaveProperty('Freight_Amount');
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({
          Item_Description: 'FRN52118A - Freight Charge - 42,000.00 Pounds',
          Extended_Amount: '4595',
          Spend_Category_Reference: freightLine.Spend_Category_Reference,
        })
      ]);
    });

    it.each([
      ['($110.00)', '-100.00', '($10.00)', '0.00'],
      ['110.00-', '100.00-', '10.00-', '0.00'],
      ['\u2212110.00', '\u2212100.00', '0.00', '\u221210.00'],
    ])('does not flag a credit with control %s, line %s, freight %s, tax %s', async (control, line, freight, tax) => {
      mockUpdateClient({
        Control_Amount_Total: control,
        Freight_Amount: freight,
        Tax_Amount: tax,
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Returned widgets', Quantity: '1', Unit_Cost: line, Extended_Amount: line },
        ],
      });

      const result = await submitSupplierInvoiceUpdateForTest();

      expect(result.appliedFallbacks.filter((f: { field: string }) => f.field === 'chargeReconciliation')).toEqual([]);
    });

    it('flags rather than removes a negative freight credit that repeats on an OCR line', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '-110.00',
        Freight_Amount: '-10.00',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Returned widgets', Quantity: '1', Unit_Cost: '-100', Extended_Amount: '-100.00' },
          { Supplier_Invoice_Line_ID: 'LINE-2', Item_Description: 'Freight credit for return 9', Quantity: '1', Unit_Cost: '-10', Extended_Amount: '-10.00' },
        ],
      });

      const result = await submitSupplierInvoiceUpdateForTest();

      expect(getData().Invoice_Line_Replacement_Data).toHaveLength(2);
      expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
        field: 'chargeReconciliation',
        label: 'Lines -$110.00 + freight -$10.00 + tax $0.00 = -$120.00, but the amount due is -$110.00. Review lines and header charges.',
      }]));
    });

    it('keeps a coded freight credit line and clears the matching negative header on resubmit', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '-10.00',
        Freight_Amount: '-10.00',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Freight Charge', Quantity: '0', Unit_Cost: '0', Extended_Amount: '-10.00' },
        ],
      });

      await submitSupplierInvoiceUpdateForTest();

      const data = getData();
      expect(data.Freight_Amount).toBe(0);
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Freight Charge']);
    });

    it('keeps the existing Workday freight when the extracted freight is unparseable', async () => {
      const getData = mockUpdateClient({ Control_Amount_Total: '155.00', Freight_Amount: '40.00', Tax_Amount: '0.00' });

      await submitSupplierInvoiceUpdateForTest({
        extractedAmountDue: '$155.00',
        extractedFreightAmount: 'n/a',
        finalLines: [
          { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 100, extendedAmount: 100 },
          { lineOrder: 2, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
        ],
      });

      const data = getData();
      expect(data.Freight_Amount).toBe('40.00');
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Widgets']);
    });

    it('keeps coded OCR freight lines when the extracted freight equals them', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '4595.00',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Freight Charge', Quantity: '0', Unit_Cost: '0', Extended_Amount: '4595' },
        ],
      });

      await submitSupplierInvoiceUpdateForTest({ extractedFreightAmount: '$4,595.00' });

      const data = getData();
      expect(data).not.toHaveProperty('Freight_Amount');
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Freight Charge']);
    });

    it.each(['n/a', '$0.00', ' '])('keeps coded OCR freight lines when the extracted freight is %p', async (extractedFreightAmount) => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '4595.00',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Freight Charge', Quantity: '0', Unit_Cost: '0', Extended_Amount: '4595' },
        ],
      });

      await submitSupplierInvoiceUpdateForTest({ extractedFreightAmount });

      const data = getData();
      expect(data).not.toHaveProperty('Freight_Amount');
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Freight Charge']);
    });

    it('never sends an unparseable Workday Freight_Amount on a goods invoice', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '100.00',
        Freight_Amount: 'n/a',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Consulting', Quantity: '1', Unit_Cost: '100', Extended_Amount: '100' },
        ],
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(getData()).not.toHaveProperty('Freight_Amount');
    });

    it('does not report a header-freight fallback when a resubmit keeps coded OCR freight lines', async () => {
      mockUpdateClient({
        Control_Amount_Total: '4595.00',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Freight Charge', Quantity: '0', Unit_Cost: '0', Extended_Amount: '4595' },
        ],
      });

      const result = await submitSupplierInvoiceUpdateForTest({ freightAsLines: true });

      expect(result.appliedFallbacks.filter((f: { field: string }) => f.field === 'chargeReconciliation')).toEqual([]);
    });

    it('zeroes an unparseable header freight when a resubmit keeps coded freight lines', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '4595.00',
        Freight_Amount: 'n/a',
        Tax_Amount: '0.00',
        Invoice_Line_Replacement_Data: [
          { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Freight Charge', Quantity: '0', Unit_Cost: '0', Extended_Amount: '4595' },
        ],
      });

      await submitSupplierInvoiceUpdateForTest();

      const data = getData();
      expect(data.Freight_Amount).toBe(0);
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Freight Charge']);
    });

    it('flags header freight that disagrees with the control total on an update with no lines', async () => {
      mockUpdateClient({ Control_Amount_Total: '100.00', Freight_Amount: '15.00', Tax_Amount: '0.00' });

      const result = await submitSupplierInvoiceUpdateForTest();

      expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
        field: 'chargeReconciliation',
        label: 'Lines $0.00 + freight $15.00 + tax $0.00 = $15.00, but the amount due is $100.00. Review lines and header charges.',
      }]));
    });

    it('zeroes an unparseable OCR Freight_Amount when freightAsLines is set', async () => {
      const getData = mockUpdateClient({
        Control_Amount_Total: '15.00',
        Freight_Amount: 'n/a',
        Tax_Amount: '0.00',
      });

      await submitSupplierInvoiceUpdateForTest({
        freightAsLines: true,
        finalLines: [{ lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 }],
      });

      const data = getData();
      expect(data.Freight_Amount).toBe(0);
      expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Shipping']);
    });

    it('keeps freight lines and zeroes the OCR Freight_Amount when freightAsLines is set on update', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '4595.00',
                Freight_Amount: '4595.00',
                Tax_Amount: '0.00',
                Invoice_Line_Replacement_Data: [{
                  Supplier_Invoice_Line_ID: 'LINE-1',
                  Item_Description: 'FRN52118A Freight Charge',
                  Quantity: '1',
                  Unit_Cost: '4595',
                  Extended_Amount: '4595'
                }]
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest({
        freightAsLines: true,
        finalLines: [
          { lineOrder: 1, description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', quantity: 0, unitCost: 0, extendedAmount: 4595, spendCategoryId: 'SC-Freight' },
        ],
      });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe(0);
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({
          Item_Description: 'FRN52118A - Freight Charge - 42,000.00 Pounds',
          Extended_Amount: 4595,
          Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-Freight' }] },
        })
      ]);
    });

    it('should parse SOAP string Freight_Amount when computing a freight-only remainder Invoice line', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-01-01',
                Control_Amount_Total: '115.00',
                Freight_Amount: '15.00',
                Tax_Amount: '0.00',
                Invoice_Line_Replacement_Data: [{
                  Supplier_Invoice_Line_ID: 'LINE-1',
                  Item_Description: 'Ground Shipping',
                  Quantity: '1',
                  Unit_Cost: '15',
                  Extended_Amount: '15'
                }]
              }
            }
          }
        });
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe('15.00');
      expect(data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({
          Line_Order: 1,
          Item_Description: 'Invoice',
          Quantity: 1,
          Unit_Cost: 100,
          Extended_Amount: 100,
        })
      ]);
    });

    it('should apply default OCR spend category to incomplete lines missing a spend category', async () => {
      process.env.FALLBACK_SPEND_CATEGORY_ID = 'DEFAULT-SPEND-CAT';

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const incompleteLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'OCR Item',
        Quantity: '1',
        Unit_Cost: '100',
        Extended_Amount: '100'
        // No Spend_Category_Reference, Item_Reference, or Worktags_Reference
      };

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Invoice_Line_Replacement_Data: [incompleteLine]
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      delete process.env.FALLBACK_SPEND_CATEGORY_ID;
      delete process.env.FALLBACK_LOB_ID;

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data).toEqual([
        expect.objectContaining({
          Supplier_Invoice_Line_ID: 'LINE-1',
          Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'DEFAULT-SPEND-CAT' }] }
        })
      ]);
    });

    it('should apply default OCR spend category to incomplete lines while preserving existing categories', async () => {
      process.env.FALLBACK_SPEND_CATEGORY_ID = 'DEFAULT-SPEND-CAT';

      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const completedLine = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Item_Description: 'Coded Item',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'CAT-1' }] },
        Worktags_Reference: { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-100' }] },
        Quantity: '1',
        Unit_Cost: '100',
        Extended_Amount: '100'
      };

      const incompleteLine = {
        Supplier_Invoice_Line_ID: 'LINE-2',
        Item_Description: 'OCR Item',
        Quantity: '2',
        Unit_Cost: '50',
        Extended_Amount: '100'
        // No Spend_Category_Reference, Item_Reference, or Worktags_Reference
      };

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '200.00',
              Invoice_Line_Replacement_Data: [completedLine, incompleteLine]
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      delete process.env.FALLBACK_SPEND_CATEGORY_ID;
      delete process.env.FALLBACK_LOB_ID;

      const lines = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({
        Supplier_Invoice_Line_ID: 'LINE-1',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'CAT-1' }] }
      });
      expect(lines[1]).toMatchObject({
        Supplier_Invoice_Line_ID: 'LINE-2',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'DEFAULT-SPEND-CAT' }] }
      });
    });

    it('should not apply fallback payment terms unless payment terms validation fails', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      process.env.FALLBACK_PAYMENT_TERMS_ID = 'fallback-payment-terms-id';
      await submitSupplierInvoiceUpdateForTest();
      delete process.env.FALLBACK_PAYMENT_TERMS_ID;

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toBeUndefined();
    });

    it('should not override existing payment terms with fallback', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const existingPaymentTerms = { ID: [{ $attributes: { type: 'WID' }, $value: 'existing-payment-terms-wid' }] };
      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Payment_Terms_Reference: existingPaymentTerms
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      process.env.FALLBACK_PAYMENT_TERMS_ID = 'fallback-payment-terms-wid';
      await submitSupplierInvoiceUpdateForTest();
      delete process.env.FALLBACK_PAYMENT_TERMS_ID;

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Payment_Terms_Reference).toEqual(existingPaymentTerms);
    });

    it('should apply fallback worktags on first submission when line is missing those worktag types', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const line = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'CAT-1' }] },
        Extended_Amount: '100'
        // No Worktags_Reference
      };

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Invoice_Line_Replacement_Data: [line]
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      process.env.FALLBACK_FUND_ID = 'fallback-fund-id';
      process.env.FALLBACK_COST_CENTER_ID = 'fallback-cost-center-id';
      await submitSupplierInvoiceUpdateForTest();
      delete process.env.FALLBACK_FUND_ID;
      delete process.env.FALLBACK_COST_CENTER_ID;

      const submittedLine = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
      expect(submittedLine.Worktags_Reference).toEqual([
        { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'fallback-fund-id' }] },
        { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'fallback-cost-center-id' }] }
      ]);
    });

    it('should only apply fallback for worktag types that are absent from the line', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const existingFundWorktag = {
        ID: [
          { $attributes: { type: 'WID' }, $value: 'existing-fund-wid' },
          { $attributes: { type: 'Fund_ID' }, $value: 'existing-fund-id' }
        ]
      };
      const line = {
        Supplier_Invoice_Line_ID: 'LINE-1',
        Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'CAT-1' }] },
        Worktags_Reference: [existingFundWorktag],
        Extended_Amount: '100'
      };

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00',
              Invoice_Line_Replacement_Data: [line]
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      process.env.FALLBACK_FUND_ID = 'fallback-fund-id';
      process.env.FALLBACK_COST_CENTER_ID = 'fallback-cost-center-id';
      await submitSupplierInvoiceUpdateForTest();
      delete process.env.FALLBACK_FUND_ID;
      delete process.env.FALLBACK_COST_CENTER_ID;

      const submittedLine = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
      expect(submittedLine.Worktags_Reference).toEqual([
        existingFundWorktag,
        { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'fallback-cost-center-id' }] }
      ]);
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
    });

    describe('finalLines', () => {
      const mockBaseGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '500.00'
            }
          }
        }
      };

      const setupMockClient = () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, { Response_Data: { success: true } });
        });
        return { mockClient, getCapturedRequest: () => capturedRequest };
      };

      it('should build invoice lines from finalLines with all worktags applied', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Consulting Services', quantity: 5, unitCost: 200, extendedAmount: 1000, fundId: 'FUND-001', costCenterId: 'CC-001', spendCategoryId: 'SC-001', lineOfBusinessId: 'LOB-Facilities' }
          ]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines).toHaveLength(1);
        expect(lines[0]).toEqual({
          Line_Order: 1,
          Item_Description: 'Consulting Services',
          Quantity: 5,
          Unit_Cost: 200,
          Extended_Amount: 1000,
          Worktags_Reference: [
            { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-001' }] },
            { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-001' }] },
            { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Facilities' }] }
          ],
          Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-001' }] }
        });
      });

      it('should not append fallback LOB when the line already has a related Line of Business id', async () => {
        const { getCapturedRequest } = setupMockClient();

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Service',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-General_Fund_Unrestricted',
            costCenterId: 'CC-Building Services-PBG',
            lineOfBusinessId: 'Building Services',
          }],
          relatedLobByCostCenter: new Map([
            ['CC-Building Services-PBG', {
              requiredOnTransaction: true,
              defaultReferenceId: null,
              allowedReferenceIds: ['Building Services', '737c7895dd701001ec3537bb73570000'],
              defaultIds: [],
              allowedIds: [
                { type: 'Custom_Organization_Reference_ID', value: 'Building Services' },
                { type: 'Organization_Reference_ID', value: 'Building Services' },
                { type: 'WID', value: '737c7895dd701001ec3537bb73570000' },
              ],
            }]
          ])
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Building Services-PBG' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Building Services' }] }
        ]);
      });

      it('should use Line_Order from finalLines for each line', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Line A', quantity: 1, unitCost: 100, extendedAmount: 100 },
            { lineOrder: 2, description: 'Line B', quantity: 2, unitCost: 50, extendedAmount: 100 },
            { lineOrder: 3, description: 'Line C', quantity: null, unitCost: null, extendedAmount: null }
          ]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines).toHaveLength(3);
        expect(lines[0].Line_Order).toBe(1);
        expect(lines[1].Line_Order).toBe(2);
        expect(lines[2].Line_Order).toBe(3);
      });

      it('should omit shipping/freight/handling finalLines from Invoice_Line_Replacement_Data and set Freight_Amount', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          extractedFreightAmount: '$15.00',
          finalLines: [
            { lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 },
            { lineOrder: 2, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
          ]
        });

        const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data).toHaveLength(1);
        expect(data.Invoice_Line_Replacement_Data[0].Item_Description).toBe('Consulting Services');
        expect(data.Invoice_Line_Replacement_Data[0].Line_Order).toBe(1);
      });

      it('should recover Freight_Amount from stripped freight finalLines when extractedFreightAmount is missing', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 },
            { lineOrder: 2, description: 'Shipping & Handling', quantity: 1, unitCost: 15, extendedAmount: 15 },
          ]
        });

        const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Widgets']);
      });

      it('should send empty Invoice_Line_Replacement_Data when every finalLine is freight', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          extractedFreightAmount: '$15.00',
          finalLines: [
            { lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
          ]
        });

        const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data).toBeUndefined();
      });

      it('should keep OCR merchandise when every finalLine is freight on update', async () => {
        const { mockClient, getCapturedRequest } = setupMockClient();
        const merchandiseLine = {
          Supplier_Invoice_Line_ID: 'LINE-1',
          Item_Description: 'Consulting Services',
          Quantity: '1',
          Unit_Cost: '100',
          Extended_Amount: '100'
        };
        const freightLine = {
          Supplier_Invoice_Line_ID: 'LINE-2',
          Item_Description: 'Shipping',
          Quantity: '1',
          Unit_Cost: '15',
          Extended_Amount: '15'
        };
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Data: {
              Supplier_Invoice: {
                Supplier_Invoice_Data: {
                  ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                  Invoice_Line_Replacement_Data: [merchandiseLine, freightLine]
                }
              }
            }
          });
        });

        await submitSupplierInvoiceUpdateForTest({
          extractedFreightAmount: '$15.00',
          finalLines: [
            { lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
          ]
        });

        const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data).toEqual([
          expect.objectContaining({ Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Consulting Services' })
        ]);
      });

      it('should replace OCR freight-only lines with a remainder Invoice line even when amount due equals freight plus tax', async () => {
        const { mockClient, getCapturedRequest } = setupMockClient();
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Data: {
              Supplier_Invoice: {
                Supplier_Invoice_Data: {
                  ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                  Control_Amount_Total: '15.00',
                  Invoice_Line_Replacement_Data: [{
                    Supplier_Invoice_Line_ID: 'LINE-1',
                    Item_Description: 'Ground Shipping',
                    Quantity: '1',
                    Unit_Cost: '15',
                    Extended_Amount: '15'
                  }]
                }
              }
            }
          });
        });

        await submitSupplierInvoiceUpdateForTest({
          extractedFreightAmount: '$15.00',
          finalLines: [
            { lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
          ]
        });

        const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data).toEqual([
          expect.objectContaining({
            Line_Order: 1,
            Item_Description: 'Invoice',
            Quantity: 1,
            Unit_Cost: 0,
            Extended_Amount: 0,
          })
        ]);
      });

      it('should omit optional fields when null', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{ lineOrder: 1, description: 'Simple Service', quantity: null, unitCost: null, extendedAmount: null }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0]).toEqual({ Line_Order: 1, Item_Description: 'Simple Service', Quantity: 1 });
        expect(lines[0].Unit_Cost).toBeUndefined();
        expect(lines[0].Extended_Amount).toBeUndefined();
        expect(lines[0].Worktags_Reference).toBeUndefined();
        expect(lines[0].Spend_Category_Reference).toBeUndefined();
        expect(lines[0].Purchase_Order_Line_Reference).toBeUndefined();
      });

      it('should set Quantity and Unit_Cost to 0 for discount lines without a PO line', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{ lineOrder: 1, description: 'Discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -50 }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(-50);
      });

      it('should use discount override and drop PO line reference for discount lines linked to a PO line', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{ lineOrder: 1, description: 'Discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -50, purchaseOrderLineId: 'POL-001' }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(-50);
        expect(lines[0].Purchase_Order_Line_Reference).toBeUndefined();
      });

      it('submits a negative line with no discount marker as an amount-only credit without the PO line reference', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          extractedTaxAmount: '$45.00',
          finalLines: [{ lineOrder: 1, description: 'Credit for March overbilling', hasDiscount: null, quantity: 1, unitCost: -250, extendedAmount: -250, purchaseOrderLineId: 'POL-001' }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(-250);
        expect(lines[0].Purchase_Order_Line_Reference).toBeUndefined();
        expect(lines[0].Tax_Applicability_Reference).toBeUndefined();
      });

      it('keeps the PO line reference, quantity, and tax applicability on a positive line flagged hasDiscount', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          extractedTaxAmount: '$45.00',
          finalLines: [{ lineOrder: 1, description: 'Titl Pro V1 Cstm', hasDiscount: true, quantity: 45, unitCost: 43.71, extendedAmount: 1966.95, purchaseOrderLineId: 'POL-001' }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(45);
        expect(lines[0].Unit_Cost).toBe(43.71);
        expect(lines[0].Extended_Amount).toBe(1966.95);
        expect(lines[0].Purchase_Order_Line_Reference).toEqual({ ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] });
        expect(lines[0].Tax_Applicability_Reference).toEqual({ ID: [{ $attributes: { type: 'Tax_Applicability_ID' }, $value: 'TAX_APPLICABILITY-3-2' }] });
      });

      it('should set Quantity and Unit_Cost to 0 with Extended_Amount when invoice has no quantity column', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          invoiceLineQuantityDisplayed: false,
          finalLines: [{ lineOrder: 1, description: 'Janitorial services', quantity: 0, unitCost: 0, extendedAmount: 1250 }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(1250);
      });

      it('should keep Quantity and Unit_Cost at 0 on the quantity-displayed SOAP path', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{ lineOrder: 1, description: 'Sintra Signs', quantity: 0, unitCost: 0, extendedAmount: 1105.49 }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(1105.49);
      });

      it('should recover Extended_Amount from unit cost on amount-only lines when extended amount is null', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          invoiceLineQuantityDisplayed: false,
          finalLines: [{ lineOrder: 1, description: 'Consulting', quantity: 0, unitCost: 250, extendedAmount: null }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(250);
      });

      it('should keep Purchase_Order_Line_Reference when invoice has no quantity column', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          invoiceLineQuantityDisplayed: false,
          finalLines: [{
            lineOrder: 1,
            description: 'Janitorial services',
            quantity: 0,
            unitCost: 0,
            extendedAmount: 1250,
            purchaseOrderLineId: 'POL-001',
          }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Quantity).toBe(0);
        expect(lines[0].Unit_Cost).toBe(0);
        expect(lines[0].Extended_Amount).toBe(1250);
        expect(lines[0].Purchase_Order_Line_Reference).toEqual({
          ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }]
        });
      });

      it('should include Purchase_Order_Line_Reference when purchaseOrderLineId is present', async () => {
        const { getCapturedRequest } = setupMockClient();

        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 500, extendedAmount: 500, purchaseOrderLineId: 'POL-001' }]
        });

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Purchase_Order_Line_Reference).toEqual({
          ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }]
        });
      });

      describe('PO line description on the submitted line', () => {
        const matchedLine = {
          lineOrder: 1,
          description: 'Supplier wording for lawn work',
          memo: 'lawn care',
          quantity: 1,
          unitCost: 500,
          extendedAmount: 500,
          purchaseOrderLineId: 'POL-001',
          purchaseOrderLineDescription: 'Quarterly lawn care',
          fundId: 'FUND-PO',
          costCenterId: 'CC-PO',
        };
        const submittedLines = async (overrides: Parameters<typeof submitSupplierInvoiceUpdateForTest>[0]) => {
          const { getCapturedRequest } = setupMockClient();
          await submitSupplierInvoiceUpdateForTest(overrides);
          return getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        };

        it('uses the PO line description on a line that links the PO line and changes nothing else', async () => {
          const [withPoDescription] = await submittedLines({ finalLines: [matchedLine] });
          const [withoutPoDescription] = await submittedLines({ finalLines: [{ ...matchedLine, purchaseOrderLineDescription: undefined }] });

          expect(withPoDescription.Item_Description).toBe('Quarterly lawn care');
          expect(withoutPoDescription.Item_Description).toBe('Supplier wording for lawn work');
          const { Item_Description: _a, ...restWith } = withPoDescription;
          const { Item_Description: _b, ...restWithout } = withoutPoDescription;
          expect(restWith).toEqual(restWithout);
          expect(withPoDescription.Memo).toBe('lawn care');
          expect(withPoDescription.Purchase_Order_Line_Reference).toBeDefined();
        });

        it('keeps the supplier description when the PO line has no description or the line is not matched', async () => {
          const lines = await submittedLines({
            finalLines: [
              { ...matchedLine, purchaseOrderLineDescription: null },
              { ...matchedLine, lineOrder: 2, description: 'Unmatched row', purchaseOrderLineId: null, purchaseOrderLineDescription: undefined },
            ],
          });
          expect(lines.map((line: any) => line.Item_Description)).toEqual(['Supplier wording for lawn work', 'Unmatched row']);
        });

        it('keeps the supplier description when the PO line reference is not sent', async () => {
          const consumed = await submittedLines({ finalLines: [{ ...matchedLine, omitPurchaseOrderLineReference: true }] });
          expect(consumed[0].Purchase_Order_Line_Reference).toBeUndefined();
          expect(consumed[0].Item_Description).toBe('Supplier wording for lawn work');

          const omitted = await submittedLines({ finalLines: [matchedLine], omitPurchaseOrderLineReference: true });
          expect(omitted[0].Purchase_Order_Line_Reference).toBeUndefined();
          expect(omitted[0].Item_Description).toBe('Supplier wording for lawn work');
        });

        it('keeps a PO-linked line with freight-like PO wording when only the notes of the saved draft are updated', async () => {
          const { getCapturedRequest } = setupMockClient();
          const finalLines = [
            { ...matchedLine, description: 'Equipment rental', purchaseOrderLineDescription: 'Delivery Charge', unitCost: 400, extendedAmount: 400 },
            { lineOrder: 2, description: 'Widgets', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-PO', costCenterId: 'CC-PO' },
          ];
          await submitSupplierInvoiceUpdateForTest({ finalLines, extractedAmountDue: '$500.00' });
          const written = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(written.Invoice_Line_Replacement_Data.map((line: any) => line.Item_Description)).toEqual(['Delivery Charge', 'Widgets']);
          expect(written).not.toHaveProperty('Freight_Amount');

          const { mockClient } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, { Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '500.00',
              Invoice_Line_Replacement_Data: written.Invoice_Line_Replacement_Data,
            } } } });
          });
          let updated: any;
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            updated = request;
            callback(null, { Response_Data: { success: true } });
          });

          await annotateSupplierInvoice(mockContext, { invoiceWorkdayID: mockInvoiceWorkdayID, notes: 'notes only' });

          const resubmitted = updated.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(resubmitted).not.toHaveProperty('Freight_Amount');
          expect(resubmitted.Invoice_Line_Replacement_Data).toEqual(written.Invoice_Line_Replacement_Data);
          expect(resubmitted.Invoice_Line_Replacement_Data[0].Purchase_Order_Line_Reference).toBeDefined();
        });

        it('still moves a saved freight-described line with no PO line reference to header freight', async () => {
          const { mockClient } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, { Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '500.00',
              Invoice_Line_Replacement_Data: [
                { Line_Order: 1, Item_Description: 'Delivery Charge', Quantity: '1', Unit_Cost: '400', Extended_Amount: '400' },
                { Line_Order: 2, Item_Description: 'Widgets', Quantity: '1', Unit_Cost: '100', Extended_Amount: '100' },
              ],
            } } } });
          });
          let updated: any;
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            updated = request;
            callback(null, { Response_Data: { success: true } });
          });

          await annotateSupplierInvoice(mockContext, { invoiceWorkdayID: mockInvoiceWorkdayID, notes: 'notes only' });

          const resubmitted = updated.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(resubmitted.Freight_Amount).toBe(400);
          expect(resubmitted.Invoice_Line_Replacement_Data.map((line: any) => line.Item_Description)).toEqual(['Widgets']);
        });

        it('keeps the supplier description on a credit line', async () => {
          const [credit] = await submittedLines({
            finalLines: [{ ...matchedLine, description: 'Credit for March', quantity: 1, unitCost: -250, extendedAmount: -250 }],
          });
          expect(credit.Purchase_Order_Line_Reference).toBeUndefined();
          expect(credit.Item_Description).toBe('Credit for March');
        });
      });

      describe('closed PO line references', () => {
        const closedPoFault = {
          Validation_Fault: {
            Validation_Error: {
              Message: 'The Purchase Order Line referenced is from a PO that is Closed or Pending Close.',
              Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Purchase_Order_Line_Reference[1]'
            }
          }
        };
        const poCodedLine = {
          lineOrder: 1,
          description: 'Consulting Services',
          quantity: 1,
          unitCost: 500,
          extendedAmount: 500,
          purchaseOrderLineId: 'POL-001',
          fundId: 'FUND-PO',
          costCenterId: 'CC-PO',
          spendCategoryId: 'SC-PO',
          supplierInvoiceSplitLineData: [
            { extendedAmount: 300, worktagReference: [{ ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-A' }] }] },
            { extendedAmount: 200, worktagReference: [{ ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-B' }] }] },
          ],
        };

        it('drops Purchase_Order_Line_Reference but keeps splits and spend category when omitPurchaseOrderLineReference is set', async () => {
          const { getCapturedRequest } = setupMockClient();

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [poCodedLine],
            omitPurchaseOrderLineReference: true,
          });

          const line = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
          expect(line.Purchase_Order_Line_Reference).toBeUndefined();
          expect(line.Supplier_Invoice_Split_Line_Data).toHaveLength(2);
          expect(line.Spend_Category_Reference).toEqual({ ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-PO' }] });
          expect(result.appliedFallbacks).toEqual(
            expect.arrayContaining([{ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }])
          );
        });

        it('drops the reference only on lines matched to a consumed PO line', async () => {
          const { getCapturedRequest } = setupMockClient();

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [
              { ...poCodedLine, omitPurchaseOrderLineReference: true },
              { ...poCodedLine, lineOrder: 2, purchaseOrderLineId: 'POL-002', supplierInvoiceSplitLineData: undefined },
            ],
          });

          const [consumed, open] = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(consumed.Purchase_Order_Line_Reference).toBeUndefined();
          expect(consumed.Supplier_Invoice_Split_Line_Data).toHaveLength(2);
          expect(open.Purchase_Order_Line_Reference).toEqual({ ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-002' }] });
          expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
            { field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' },
          ]));
        });

        it('keeps the reference to a consumed PO line the invoice being updated already links to', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Invoice_Line_Replacement_Data: [{
                      Supplier_Invoice_Line_ID: 'LINE-1',
                      Item_Description: 'Consulting Services',
                      Extended_Amount: '500',
                      Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] },
                    }]
                  }
                }
              }
            });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ ...poCodedLine, omitPurchaseOrderLineReference: true }],
          });

          const line = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
          expect(line.Purchase_Order_Line_Reference).toEqual({ ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] });
          expect(result.appliedFallbacks.some((f) => f.field === 'consumedPurchaseOrderLine')).toBe(false);
        });

        it('keeps a self-referenced consumed line and drops a newly matched consumed line on the same update', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Invoice_Line_Replacement_Data: [{
                      Supplier_Invoice_Line_ID: 'LINE-1',
                      Item_Description: 'Consulting Services',
                      Extended_Amount: '500',
                      Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] },
                    }]
                  }
                }
              }
            });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [
              { ...poCodedLine, omitPurchaseOrderLineReference: true },
              { ...poCodedLine, lineOrder: 2, purchaseOrderLineId: 'POL-002', supplierInvoiceSplitLineData: undefined, omitPurchaseOrderLineReference: true },
            ],
          });

          const [kept, dropped] = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(kept.Purchase_Order_Line_Reference).toEqual({ ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] });
          expect(dropped.Purchase_Order_Line_Reference).toBeUndefined();
          expect(result.appliedFallbacks.some((f) => f.field === 'consumedPurchaseOrderLine')).toBe(true);
        });

        it('lets only as many lines keep a self-referenced consumed link as the invoice already had', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Invoice_Line_Replacement_Data: [
                      {
                        Supplier_Invoice_Line_ID: 'LINE-1',
                        Item_Description: 'Consulting Services',
                        Extended_Amount: '500',
                        Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] },
                      },
                      { Supplier_Invoice_Line_ID: 'LINE-2', Item_Description: 'Travel', Extended_Amount: '100' },
                    ]
                  }
                }
              }
            });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [
              { ...poCodedLine, omitPurchaseOrderLineReference: true },
              { ...poCodedLine, lineOrder: 2, supplierInvoiceSplitLineData: undefined, omitPurchaseOrderLineReference: true },
            ],
          });

          const [first, second] = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(first.Purchase_Order_Line_Reference).toEqual({ ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] });
          expect(second.Purchase_Order_Line_Reference).toBeUndefined();
          expect(result.appliedFallbacks.some((f) => f.field === 'consumedPurchaseOrderLine')).toBe(true);
        });

        it('does not report a consumed fallback when the flagged line would not carry a reference anyway', async () => {
          setupMockClient();

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ ...poCodedLine, hasDiscount: true, quantity: 1, unitCost: -50, extendedAmount: -50, supplierInvoiceSplitLineData: undefined, omitPurchaseOrderLineReference: true }],
          });

          expect(result.appliedFallbacks.some((f) => f.field === 'consumedPurchaseOrderLine')).toBe(false);
        });

        it('keeps worktags on unsplit PO-coded lines when omitting the PO line reference', async () => {
          const { getCapturedRequest } = setupMockClient();

          await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ ...poCodedLine, supplierInvoiceSplitLineData: undefined }],
            omitPurchaseOrderLineReference: true,
          });

          const line = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
          expect(line.Purchase_Order_Line_Reference).toBeUndefined();
          const worktagValues = line.Worktags_Reference.flatMap((tag: any) =>
            tag.ID.map((id: any) => `${id.$attributes.type}:${id.$value}`)
          );
          expect(worktagValues).toEqual(expect.arrayContaining(['Fund_ID:FUND-PO', 'Cost_Center_Reference_ID:CC-PO']));
        });

        it('drops Purchase_Order_Line_Reference from OCR passthrough lines on update', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Invoice_Line_Replacement_Data: [{
                      Supplier_Invoice_Line_ID: 'LINE-1',
                      Item_Description: 'Consulting Services',
                      Extended_Amount: '500',
                      Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] },
                    }]
                  }
                }
              }
            });
          });

          const result = await submitSupplierInvoiceUpdateForTest({ omitPurchaseOrderLineReference: true });

          const line = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
          expect(line.Supplier_Invoice_Line_ID).toBe('LINE-1');
          expect(line.Purchase_Order_Line_Reference).toBeUndefined();
          expect(result.appliedFallbacks.some(f => f.field === 'purchaseOrderLine')).toBe(true);
        });

        it('does not unlink PO lines on other Purchase_Order_Line_Reference faults', async () => {
          const { mockClient } = setupMockClient();
          mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'Purchase Order Line Number PO-414498-1 cannot be used because it has been canceled.',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Purchase_Order_Line_Reference[1]'
                }
              }
            }, null);
          });

          await expect(submitSupplierInvoiceUpdateForTest({
            finalLines: [poCodedLine],
          })).rejects.toThrow('has been canceled');
          const submitted = mockClient.Submit_Supplier_Invoice.mock.calls.map(([request]: any[]) =>
            request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0]
          );
          expect(submitted.every((line: any) => line.Purchase_Order_Line_Reference)).toBe(true);
        });

        it('does not report the omit fallback when no line carried a PO line reference', async () => {
          setupMockClient();

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ ...poCodedLine, purchaseOrderLineId: null }],
            omitPurchaseOrderLineReference: true,
          });

          expect(result.appliedFallbacks.some(f => f.field === 'purchaseOrderLine')).toBe(false);
        });

        it('retries once without Purchase_Order_Line_Reference on the closed-PO fault', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            if (capturedRequests.length === 1) {
              callback(closedPoFault, null);
              return;
            }
            callback(null, { Response_Data: { success: true } });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [poCodedLine],
            buildNotes: (fallbacks) => fallbacks.map(f => f.label).join('; '),
          });

          expect(result.success).toBe(true);
          expect(capturedRequests).toHaveLength(2);
          const [first, retry] = capturedRequests.map(r => r.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data);
          expect(first.Invoice_Line_Replacement_Data[0].Purchase_Order_Line_Reference).toBeDefined();
          expect(retry.Invoice_Line_Replacement_Data[0].Purchase_Order_Line_Reference).toBeUndefined();
          expect(retry.Invoice_Line_Replacement_Data[0].Supplier_Invoice_Split_Line_Data).toHaveLength(2);
          expect(retry.Invoice_Line_Replacement_Data[0].Spend_Category_Reference).toBeDefined();
          expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
            expect.objectContaining({ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }),
          ]));
          expect(result.priorFailures).toEqual([
            { attempt: 1, message: 'The Purchase Order Line referenced is from a PO that is Closed or Pending Close.' },
          ]);
        });

        it('tells AP when a closed-PO retry unlinks a saved line that holds freight-like PO wording', async () => {
          const { mockClient } = setupMockClient();
          const poWordingLine = {
            Line_Order: 1,
            Item_Description: 'Delivery Charge',
            Quantity: '1',
            Unit_Cost: '400',
            Extended_Amount: '400',
            Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] },
            Worktags_Reference: [{ ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-PO' }] }],
          };
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, { Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '500.00',
              Invoice_Line_Replacement_Data: [
                poWordingLine,
                { Line_Order: 2, Item_Description: 'Widgets', Quantity: '1', Unit_Cost: '100', Extended_Amount: '100' },
              ],
            } } } });
          });
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            if (capturedRequests.length === 1) {
              callback(closedPoFault, null);
              return;
            }
            callback(null, { Response_Data: { success: true } });
          });

          const result = await submitSupplierInvoiceUpdateForTest();

          const [first, retry] = capturedRequests.map(r => r.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data);
          expect(first.Invoice_Line_Replacement_Data).toHaveLength(2);
          expect(first).not.toHaveProperty('Freight_Amount');
          expect(retry.Invoice_Line_Replacement_Data).toHaveLength(2);
          expect(retry).not.toHaveProperty('Freight_Amount');
          expect(retry.Invoice_Line_Replacement_Data[0].Purchase_Order_Line_Reference).toBeUndefined();
          expect(retry.Invoice_Line_Replacement_Data[0].Worktags_Reference).toBeDefined();
          expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
            expect.objectContaining({
              field: 'purchaseOrderLineWording',
              label: expect.stringContaining('Check the description and coding of 1 invoice line ("Delivery Charge")'),
            }),
          ]));
        });

        it('does not warn about PO wording when the unlinked saved line reads as ordinary merchandise', async () => {
          const { mockClient } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, { Response_Data: { Supplier_Invoice: { Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '500.00',
              Invoice_Line_Replacement_Data: [{
                Line_Order: 1,
                Item_Description: 'Quarterly lawn care',
                Quantity: '1',
                Unit_Cost: '500',
                Extended_Amount: '500',
                Purchase_Order_Line_Reference: { ID: [{ $attributes: { type: 'Purchase_Order_Line_ID' }, $value: 'POL-001' }] },
              }],
            } } } });
          });

          const result = await submitSupplierInvoiceUpdateForTest({ omitPurchaseOrderLineReference: true });

          expect(result.appliedFallbacks.some(f => f.field === 'purchaseOrderLineWording')).toBe(false);
        });

        it('does not loop when the closed-PO fault repeats after omitting the reference', async () => {
          const { mockClient } = setupMockClient();
          mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
            callback(closedPoFault, null);
          });

          await expect(submitSupplierInvoiceUpdateForTest({
            finalLines: [poCodedLine],
          })).rejects.toThrow('The Purchase Order Line referenced is from a PO that is Closed or Pending Close.');
          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        });

        it('does not retry the closed-PO fault when no line carries a PO line reference', async () => {
          const { mockClient } = setupMockClient();
          mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
            callback(closedPoFault, null);
          });

          await expect(submitSupplierInvoiceUpdateForTest({
            finalLines: [poCodedLine],
            omitPurchaseOrderLineReference: true,
          })).rejects.toThrow('Closed or Pending Close');
          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        });
      });

      describe('line Tax_Applicability_Reference', () => {
        const usaTaxableRef = { ID: [{ $attributes: { type: 'Tax_Applicability_ID' }, $value: 'TAX_APPLICABILITY-3-2' }] };

        it('should set USA Taxable on merchandise lines when header tax is present', async () => {
          const { getCapturedRequest } = setupMockClient();

          await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [
              { lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 },
              { lineOrder: 2, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 },
            ]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Tax_Amount).toBe(45);
          expect(data.Invoice_Line_Replacement_Data).toHaveLength(2);
          for (const line of data.Invoice_Line_Replacement_Data) {
            expect(line.Tax_Applicability_Reference).toEqual(usaTaxableRef);
          }
        });

        it('should omit Tax_Applicability_Reference when header tax is absent', async () => {
          const { getCapturedRequest } = setupMockClient();

          await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(lines[0].Tax_Applicability_Reference).toBeUndefined();
        });

        it('should never set Tax_Applicability_Reference on discount lines', async () => {
          const { getCapturedRequest } = setupMockClient();

          await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [
              { lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 },
              { lineOrder: 2, description: 'Loyalty discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -10 },
            ]
          });

          const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(lines).toHaveLength(2);
          expect(lines[0].Tax_Applicability_Reference).toEqual(usaTaxableRef);
          expect(lines[1].Tax_Applicability_Reference).toBeUndefined();
        });

        it('should strip freight lines and set USA Taxable only on the remaining merchandise line', async () => {
          const { getCapturedRequest } = setupMockClient();

          await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [
              { lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 },
              { lineOrder: 2, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
            ]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Freight_Amount).toBe(15);
          expect(data.Invoice_Line_Replacement_Data).toHaveLength(1);
          expect(data.Invoice_Line_Replacement_Data[0].Item_Description).toBe('Consulting Services');
          expect(data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toEqual(usaTaxableRef);
        });

        it('should set USA Taxable on the synthetic remainder line when header tax is present', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Control_Amount_Total: '125.00',
                    Invoice_Line_Replacement_Data: [{
                      Supplier_Invoice_Line_ID: 'LINE-1',
                      Item_Description: 'Ground Shipping',
                      Quantity: '1',
                      Unit_Cost: '15',
                      Extended_Amount: '15'
                    }]
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$25.00',
            extractedFreightAmount: '$15.00',
            finalLines: [
              { lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
            ]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Invoice_Line_Replacement_Data).toEqual([
            expect.objectContaining({
              Item_Description: 'Invoice',
              Extended_Amount: 85,
              Tax_Applicability_Reference: usaTaxableRef,
            })
          ]);
        });

        it('should leave OCR passthrough lines unchanged when header tax is present', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Invoice_Line_Replacement_Data: [{
                      Supplier_Invoice_Line_ID: 'LINE-1',
                      Item_Description: 'Consulting Services',
                      Quantity: '1',
                      Unit_Cost: '100',
                      Extended_Amount: '100'
                    }]
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$10.00'
          });

          const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(lines).toHaveLength(1);
          expect(lines[0].Tax_Applicability_Reference).toBeUndefined();
        });

        it('should set USA Taxable when header tax comes from the existing Workday Tax_Amount', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Tax_Amount: '12.50'
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Tax_Amount).toBe('12.50');
          expect(data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toEqual(usaTaxableRef);
        });

        it('should send Freight_Amount 0 and the corrected Tax_Amount when freight is cleared on update', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Freight_Amount: '510.86',
                    Tax_Amount: '0.00'
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '510.86',
            freightCleared: true,
            finalLines: [{ lineOrder: 1, description: 'Radios', quantity: 1, unitCost: 8514.38, extendedAmount: 8514.38 }]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data).toHaveProperty('Freight_Amount', 0);
          expect(data.Tax_Amount).toBe(510.86);
          expect(data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toEqual(usaTaxableRef);
        });

        it('should send Tax_Amount 0 over an existing Workday Tax_Amount when tax is cleared on update', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Tax_Amount: '12.50'
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest({
            taxCleared: true,
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Tax_Amount).toBe(0);
          expect(data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toBeUndefined();
        });

        it('should keep the existing Freight_Amount when the extracted freight header is withheld', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Freight_Amount: '40.00'
                  }
                }
              }
            });
          });
          const resolved = resolveHeaderChargeAmounts({
            extractedFreightAmount: '12,34',
            extractedFreightLabel: 'Shipping',
            freightAmountFromLines: 25,
          });

          await submitSupplierInvoiceUpdateForTest({
            extractedFreightAmount: resolved.extractedFreightAmount,
            freightCleared: resolved.freightCleared,
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Freight_Amount).toBe('40.00');
        });

        it('should move the draft OCR freight row to Freight_Amount when the extracted freight header is withheld', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Invoice_Line_Replacement_Data: [
                      { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Widgets', Quantity: '1', Unit_Cost: '485', Extended_Amount: '485' },
                      { Supplier_Invoice_Line_ID: 'LINE-2', Item_Description: 'Shipping', Quantity: '1', Unit_Cost: '15', Extended_Amount: '15' }
                    ]
                  }
                }
              }
            });
          });
          const resolved = resolveHeaderChargeAmounts({
            extractedFreightAmount: '-15.00',
            extractedFreightLabel: 'Shipping',
          });

          await submitSupplierInvoiceUpdateForTest({
            extractedFreightAmount: resolved.extractedFreightAmount,
            freightCleared: resolved.freightCleared,
          });

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Freight_Amount).toBe(15);
          expect(data.Invoice_Line_Replacement_Data.map((line: any) => line.Item_Description)).toEqual(['Widgets']);
        });

        it('should keep the existing Tax_Amount and OCR tax rows when no tax was extracted', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Tax_Amount: '10.00',
                    Invoice_Line_Replacement_Data: [
                      { Supplier_Invoice_Line_ID: 'LINE-1', Item_Description: 'Widgets', Quantity: '1', Unit_Cost: '485', Extended_Amount: '485' },
                      { Supplier_Invoice_Line_ID: 'LINE-2', Item_Description: 'State Tax', Quantity: '1', Unit_Cost: '5', Extended_Amount: '5' }
                    ]
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest();

          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Tax_Amount).toBe('10.00');
          expect(data.Invoice_Line_Replacement_Data.map((line: any) => line.Item_Description)).toEqual(['Widgets', 'State Tax']);
        });

        it('should omit Tax_Applicability_Reference when the existing Workday Tax_Amount is zero', async () => {
          const { mockClient, getCapturedRequest } = setupMockClient();
          mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
            callback(null, {
              Response_Data: {
                Supplier_Invoice: {
                  Supplier_Invoice_Data: {
                    ...mockBaseGetResponse.Response_Data.Supplier_Invoice.Supplier_Invoice_Data,
                    Tax_Amount: '0.00'
                  }
                }
              }
            });
          });

          await submitSupplierInvoiceUpdateForTest({
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(lines[0].Tax_Applicability_Reference).toBeUndefined();
        });

        it('should retry without Tax_Applicability_Reference when Workday rejects line tax applicability', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            if (capturedRequests.length === 1) {
              callback({
                Validation_Fault: {
                  Validation_Error: {
                    Message: 'Tax Code is required when Tax Applicability is entered.',
                    Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Tax_Applicability_Reference'
                  }
                }
              }, null);
              return;
            }
            callback(null, { Response_Data: { success: true } });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          expect(result.success).toBe(true);
          expect(capturedRequests).toHaveLength(2);
          const firstData = capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          const retryData = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(firstData.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toEqual(usaTaxableRef);
          expect(retryData.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toBeUndefined();
          expect(retryData.Tax_Amount).toBe(45);
          expect(result.appliedFallbacks).toEqual(
            expect.arrayContaining([expect.objectContaining({ field: 'taxApplicability', label: 'omitted line tax applicability' })])
          );
        });

        it('should send the line company as Intercompany_Affiliate_Reference and clear header tax when charges are in the lines', async () => {
          const { getCapturedRequest } = setupMockClient();

          const result = await submitSupplierInvoiceUpdateForTest({
            extractedAmountDue: '$13,621.74',
            extractedTaxAmount: undefined,
            taxCleared: true,
            freightCleared: true,
            finalLines: [
              { lineOrder: 1, description: 'Rooms', quantity: 0, unitCost: 0, extendedAmount: 11764.23 },
              { lineOrder: 2, description: 'Rooms', quantity: 0, unitCost: 0, extendedAmount: 1857.51, intercompanyAffiliateId: '410' },
            ],
          });

          expect(result.success).toBe(true);
          const data = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
          expect(data.Tax_Amount).toBe(0);
          expect(data.Invoice_Line_Replacement_Data[0].Intercompany_Affiliate_Reference).toBeUndefined();
          expect(data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toBeUndefined();
          expect(data.Invoice_Line_Replacement_Data[1].Intercompany_Affiliate_Reference).toEqual({
            ID: [{ $attributes: { type: 'Company_Reference_ID' }, $value: '410' }],
          });
        });

        it('should retry with every line under the invoice company when Workday rejects the intercompany pairing', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            if (capturedRequests.length === 1) {
              callback({
                Validation_Fault: {
                  Validation_Error: {
                    Message: 'PGA Corporation is not configured to allow intercompany transactions with The Professional Golfers Association of America',
                    Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[2]/wd:Intercompany_Affiliate_Reference'
                  }
                }
              }, null);
              return;
            }
            callback(null, { Response_Data: { success: true } });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            extractedAmountDue: '$13,621.74',
            taxCleared: true,
            finalLines: [
              { lineOrder: 1, description: 'Rooms', quantity: 0, unitCost: 0, extendedAmount: 11764.23 },
              { lineOrder: 2, description: 'Rooms', quantity: 0, unitCost: 0, extendedAmount: 1857.51, intercompanyAffiliateId: '410' },
            ],
          });

          expect(result.success).toBe(true);
          expect(capturedRequests).toHaveLength(2);
          const firstLines = capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          const retryLines = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
          expect(firstLines[1].Intercompany_Affiliate_Reference).toBeDefined();
          expect(retryLines[1].Intercompany_Affiliate_Reference).toBeUndefined();
          expect(result.appliedFallbacks).toEqual(
            expect.arrayContaining([expect.objectContaining({ field: 'intercompany', label: expect.stringContaining('line 2 $1,857.51 (company 410) is booked under the invoice company') })])
          );
        });

        it('should not move a line off its company for a fault that only mentions intercompany in passing', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center is not available for use with the company; see the intercompany policy.',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[2]/wd:Worktags_Reference'
                }
              }
            }, null);
          });

          await expect(submitSupplierInvoiceUpdateForTest({
            extractedAmountDue: '$13,621.74',
            taxCleared: true,
            finalLines: [
              { lineOrder: 1, description: 'Rooms', quantity: 0, unitCost: 0, extendedAmount: 11764.23 },
              { lineOrder: 2, description: 'Rooms', quantity: 0, unitCost: 0, extendedAmount: 1857.51, intercompanyAffiliateId: '410' },
            ],
          })).rejects.toThrow('intercompany policy');

          const sentLines = capturedRequests.map(request => request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data);
          expect(sentLines.every(lines => lines[1].Intercompany_Affiliate_Reference !== undefined)).toBe(true);
        });

        it('should retry without Tax_Applicability_Reference when Workday rejects the applicability ID', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            if (capturedRequests.length === 1) {
              callback({
                Validation_Fault: {
                  Validation_Error: {
                    Message: "Invalid ID value. 'USA_Taxable' is not a valid ID value for type = 'Tax_Applicability_ID'",
                    Xpath: '/ns1:Submit_Supplier_Invoice_Request[1]/ns1:Supplier_Invoice_Data[1]/ns1:Invoice_Line_Replacement_Data[1]/ns1:Tax_Applicability_Reference[1]'
                  }
                }
              }, null);
              return;
            }
            callback(null, { Response_Data: { success: true } });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          expect(result.success).toBe(true);
          expect(capturedRequests).toHaveLength(2);
          expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toBeUndefined();
          expect(result.priorFailures).toEqual([
            { attempt: 1, message: "Invalid ID value. 'USA_Taxable' is not a valid ID value for type = 'Tax_Applicability_ID'" },
          ]);
        });

        it('should not drop line tax applicability for the header tax-code fault', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'Tax Code is required when there is a tax amount.',
                }
              }
            }, null);
          });

          await expect(submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          })).rejects.toThrow('Tax Code is required when there is a tax amount.');
          expect(capturedRequests).toHaveLength(1);
          expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toBeDefined();
        });

        it('should retry without line tax applicability for a line Tax_Code_Reference fault', async () => {
          const { mockClient } = setupMockClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            if (capturedRequests.length === 1) {
              callback({
                Validation_Fault: {
                  Validation_Error: {
                    Message: 'Tax Code is required.',
                    Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Tax_Code_Reference'
                  }
                }
              }, null);
              return;
            }
            callback(null, { Response_Data: { success: true } });
          });

          const result = await submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [{ lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 }]
          });

          expect(result.success).toBe(true);
          expect(capturedRequests).toHaveLength(2);
          expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Tax_Applicability_Reference).toBeUndefined();
        });

        it('should not retry a tax fault when no submitted line carries Tax_Applicability_Reference', async () => {
          const { mockClient } = setupMockClient();
          mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'Tax Code is required when there is a tax amount.',
                }
              }
            }, null);
          });

          await expect(submitSupplierInvoiceUpdateForTest({
            extractedTaxAmount: '$45.00',
            finalLines: [{ lineOrder: 1, description: 'Loyalty discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -10 }]
          })).rejects.toThrow('Tax Code is required when there is a tax amount.');
          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        });
      });

      it('should append fallback worktags to finalLines missing those worktag types', async () => {
        const { getCapturedRequest } = setupMockClient();

        process.env.FALLBACK_COST_CENTER_ID = 'fallback-cc-id';
        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{ lineOrder: 1, description: 'Service', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-001' }]
        });
        delete process.env.FALLBACK_COST_CENTER_ID;

        const lines = getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-001' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'fallback-cc-id' }] }
        ]);
      });

      it('should append Default_Line_Of_Business when a line has a cost center but no LOB', async () => {
        const { getCapturedRequest } = setupMockClient();

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Service',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-General_Fund_Unrestricted',
            costCenterId: 'CC-Enterprise Technology',
          }]
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Default_Line_Of_Business' }] }
        ]);
      });

      it('should replace cost center with fallback on a cost-center availability fault', async () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });

        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          if (capturedRequests.length === 1) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center is/are not available for use with the company/s: CC-Technology Services',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        process.env.FALLBACK_COST_CENTER_ID = 'fallback-cc-id';
        const result = await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Service', quantity: 1, unitCost: 10980, extendedAmount: 10980, fundId: 'FUND-General_Fund_Unrestricted', costCenterId: 'CC-Technology_Services', spendCategoryId: 'SC-Contingent_Workers' }
          ]
        });
        delete process.env.FALLBACK_COST_CENTER_ID;

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);

        const firstLine = capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
        expect(firstLine.Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Technology_Services' }] }
        ]);

        const retryLine = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
        expect(retryLine.Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'fallback-cc-id' }] }
        ]);
      });

      it('should not restore a rejected PO passthrough cost center on fallback retry', async () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });

        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          if (capturedRequests.length === 1) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center is/are not available for use with the company/s: CC-2025 Ryder Cup Nextgengolf Inc',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        const poCostCenter = {
          ID: [
            { $attributes: { type: 'WID' }, $value: 'wid-cc-ryder' },
            { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-2025 Ryder Cup Nextgengolf Inc' },
          ],
        };
        const venue = {
          ID: [
            { $attributes: { type: 'WID' }, $value: 'wid-venue' },
            { $attributes: { type: 'Custom_Worktag_01_ID' }, $value: 'VENUE-A' },
          ],
        };

        const previousFallbackCostCenterId = process.env.FALLBACK_COST_CENTER_ID;
        process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
        try {
          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [
              {
                lineOrder: 1,
                description: 'Container rental',
                quantity: 1,
                unitCost: 140,
                extendedAmount: 140,
                fundId: 'FUND-General_Fund_Unrestricted',
                costCenterId: 'CC-2025 Ryder Cup Nextgengolf Inc',
                poPassthroughWorktagsReference: [poCostCenter, venue],
              }
            ]
          });

          expect(result.success).toBe(true);
          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);

          const costCenterValues = (line: any) =>
            (line.Worktags_Reference ?? []).flatMap((tag: any) =>
              ([] as any[]).concat(tag.ID ?? [])
                .filter((id: any) => id.$attributes?.type === 'Cost_Center_Reference_ID')
                .map((id: any) => id.$value)
            );

          expect(costCenterValues(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0]))
            .toEqual(['CC-2025 Ryder Cup Nextgengolf Inc']);
          const retryLine = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
          expect(costCenterValues(retryLine)).toEqual(['CC0000']);
          expect(JSON.stringify(retryLine.Worktags_Reference)).toContain('VENUE-A');
          expect(JSON.stringify(retryLine.Worktags_Reference)).not.toContain('CC-2025 Ryder Cup Nextgengolf Inc');
        } finally {
          if (previousFallbackCostCenterId === undefined) delete process.env.FALLBACK_COST_CENTER_ID;
          else process.env.FALLBACK_COST_CENTER_ID = previousFallbackCostCenterId;
        }
      });

      it('should replace split-line cost centers with fallback on a cost-center availability fault', async () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });

        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          if (capturedRequests.length === 1) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center is/are not available for use with the company/s: CC-SPLIT',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        const poCostCenter = {
          ID: [
            { $attributes: { type: 'WID' }, $value: 'wid-cc-split' },
            { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-SPLIT' },
          ],
        };

        const previousFallbackCostCenterId = process.env.FALLBACK_COST_CENTER_ID;
        process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
        try {
          const result = await submitSupplierInvoiceUpdateForTest({
            finalLines: [
              {
                lineOrder: 1,
                description: 'Split PO line',
                quantity: 1,
                unitCost: 100,
                extendedAmount: 100,
                costCenterId: 'CC-SPLIT',
                poPassthroughWorktagsReference: [poCostCenter],
                supplierInvoiceSplitLineData: [
                  { extendedAmount: 60, worktagReference: [poCostCenter] },
                  { extendedAmount: 40, worktagReference: [poCostCenter] },
                ],
              }
            ]
          });

          expect(result.success).toBe(true);
          const retryLine = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
          const parentCc = (retryLine.Worktags_Reference ?? []).flatMap((tag: any) =>
            ([] as any[]).concat(tag.ID ?? [])
              .filter((id: any) => id.$attributes?.type === 'Cost_Center_Reference_ID')
              .map((id: any) => id.$value)
          );
          expect(parentCc).toEqual([]);
          expect(retryLine.Supplier_Invoice_Split_Line_Data).toHaveLength(2);
          for (const split of retryLine.Supplier_Invoice_Split_Line_Data) {
            const splitCc = (split.Worktag_Reference ?? []).flatMap((tag: any) =>
              ([] as any[]).concat(tag.ID ?? [])
                .filter((id: any) => id.$attributes?.type === 'Cost_Center_Reference_ID')
                .map((id: any) => id.$value)
            );
            expect(splitCc).toEqual(['CC0000']);
          }
          expect(JSON.stringify(retryLine)).not.toContain('CC-SPLIT');
        } finally {
          if (previousFallbackCostCenterId === undefined) delete process.env.FALLBACK_COST_CENTER_ID;
          else process.env.FALLBACK_COST_CENTER_ID = previousFallbackCostCenterId;
        }
      });

      it('should apply fallback Line of Business when a cost center requires LOB', async () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });

        const lineHasFallbackLob = (request: any) => {
          const worktags = request?.Submit_Supplier_Invoice_Request?.Supplier_Invoice_Data?.Invoice_Line_Replacement_Data?.[0]?.Worktags_Reference ?? [];
          return JSON.stringify(worktags).includes('Default_Line_Of_Business');
        };

        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          if (!lineHasFallbackLob(request)) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        process.env.FALLBACK_COST_CENTER_ID = 'fallback-cc-id';
        const result = await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Service', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-General_Fund_Unrestricted', costCenterId: 'CC-Enterprise Technology' }
          ]
        });
        delete process.env.FALLBACK_LOB_ID;
        delete process.env.FALLBACK_COST_CENTER_ID;

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Default_Line_Of_Business' }] }
        ]);
      });

      it('should use a unique related allowed LOB instead of Default_Line_Of_Business', async () => {
        const { getCapturedRequest } = setupMockClient();

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Service',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-General_Fund_Unrestricted',
            costCenterId: 'CC-Enterprise Technology',
            lineOfBusinessId: 'Default_Line_Of_Business',
          }],
          relatedLobByCostCenter: new Map([
            ['CC-Enterprise Technology', {
              requiredOnTransaction: true,
              defaultReferenceId: null,
              allowedReferenceIds: ['LOB-Enterprise'],
            }]
          ])
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Enterprise' }] }
        ]);
      });

      it('should keep Default_Line_Of_Business when multiple related allowed LOBs exist', async () => {
        const { getCapturedRequest } = setupMockClient();

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        await submitSupplierInvoiceUpdateForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Service',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-General_Fund_Unrestricted',
            costCenterId: 'CC-Enterprise Technology',
            lineOfBusinessId: 'Default_Line_Of_Business',
          }],
          relatedLobByCostCenter: new Map([
            ['CC-Enterprise Technology', {
              requiredOnTransaction: true,
              defaultReferenceId: null,
              allowedReferenceIds: ['LOB-Enterprise', 'LOB-Technology'],
            }]
          ])
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(getCapturedRequest().Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Default_Line_Of_Business' }] }
        ]);
      });

      it('should swap Default LOB for a related allowed LOB after Workday rejects the default', async () => {
        const rmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const fmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Related_Worktags_for_Worktags: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((wsdlPath: any, _options: any, callback: any) => {
          callback(null, String(wsdlPath).includes('Financial_Management') ? fmClient : rmClient);
        });
        rmClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });
        fmClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Results: { Total_Pages: 1 },
            Response_Data: {
              Related_Worktags: {
                Related_Worktag_Reference: {
                  ID: [
                    { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }
                  ]
                },
                Related_Worktags_Data: {
                  Related_Worktags_by_Type_Data: {
                    Required_On_Transaction: true,
                    Allowed_Worktag_Data: [
                      { Allowed_Worktag_Reference: { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Enterprise' }] } }
                    ]
                  }
                }
              }
            }
          });
        });

        const capturedRequests: any[] = [];
        rmClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          const worktags = JSON.stringify(request?.Submit_Supplier_Invoice_Request?.Supplier_Invoice_Data?.Invoice_Line_Replacement_Data?.[0]?.Worktags_Reference ?? []);
          if (worktags.includes('Default_Line_Of_Business')) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center "CC-Enterprise Technology" does not allow worktag values: "Line of Business: Default Line Of Business"',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        const result = await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Service', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-General_Fund_Unrestricted', costCenterId: 'CC-Enterprise Technology' }
          ]
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(result.success).toBe(true);
        expect(rmClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(fmClient.Get_Related_Worktags_for_Worktags).toHaveBeenCalledWith(
          expect.objectContaining({
            Get_Related_Worktags_for_Worktags_Request: expect.objectContaining({
              Request_References: {
                Related_Worktag_Reference: [
                  { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] }
                ]
              }
            })
          }),
          expect.any(Function)
        );
        expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Enterprise' }] }
        ]);
      });

      it('should swap a disallowed LOB for the related default instead of omitting Line of Business', async () => {
        const rmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const fmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Related_Worktags_for_Worktags: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((wsdlPath: any, _options: any, callback: any) => {
          callback(null, String(wsdlPath).includes('Financial_Management') ? fmClient : rmClient);
        });
        rmClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });
        fmClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Results: { Total_Pages: 1 },
            Response_Data: {
              Related_Worktags: {
                Related_Worktag_Reference: {
                  ID: [
                    { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Other Broadcasting' }
                  ]
                },
                Related_Worktags_Data: {
                  Related_Worktags_by_Type_Data: {
                    Required_On_Transaction: true,
                    Default_Worktag_Data: {
                      Default_Worktag_Reference: { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Other_Broadcasting' }] }
                    },
                    Allowed_Worktag_Data: [
                      { Allowed_Worktag_Reference: { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Other_Broadcasting' }] } },
                      { Allowed_Worktag_Reference: { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-TV' }] } }
                    ]
                  }
                }
              }
            }
          });
        });

        const capturedRequests: any[] = [];
        rmClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          const worktags = JSON.stringify(request?.Submit_Supplier_Invoice_Request?.Supplier_Invoice_Data?.Invoice_Line_Replacement_Data?.[0]?.Worktags_Reference ?? []);
          if (worktags.includes('Event Broadcasting')) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center "CC-Other Broadcasting" does not allow worktag values: "Line of Business: Event Broadcasting"',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        const result = await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            {
              lineOrder: 1,
              description: 'Production overtime',
              quantity: 1,
              unitCost: 100,
              extendedAmount: 100,
              fundId: 'FUND-General_Fund_Unrestricted',
              costCenterId: 'CC-Other Broadcasting',
              lineOfBusinessId: 'Event Broadcasting',
            }
          ]
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(result.success).toBe(true);
        expect(rmClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(fmClient.Get_Related_Worktags_for_Worktags).toHaveBeenCalled();
        expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Other Broadcasting' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Other_Broadcasting' }] }
        ]);
        expect(JSON.stringify(capturedRequests[1])).not.toContain('Event Broadcasting');
        expect(result.appliedFallbacks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ field: 'worktag:lob', label: 'related line of business' })
          ])
        );
        expect(result.appliedFallbacks).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ label: 'omitted Line of Business worktag' })
          ])
        );
      });

      it('should swap a rejected LOB- alias to the related catalog id instead of omitting', async () => {
        const rmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const fmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Related_Worktags_for_Worktags: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((wsdlPath: any, _options: any, callback: any) => {
          callback(null, String(wsdlPath).includes('Financial_Management') ? fmClient : rmClient);
        });
        rmClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });
        fmClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Results: { Total_Pages: 1 },
            Response_Data: {
              Related_Worktags: {
                Related_Worktag_Reference: {
                  ID: [
                    { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Building Services-PBG' }
                  ]
                },
                Related_Worktags_Data: {
                  Related_Worktags_by_Type_Data: {
                    Worktag_Type_Reference: {
                      ID: [{ $attributes: { type: 'Worktag_Type_ID' }, $value: 'CUSTOM_ORGANIZATION_01' }]
                    },
                    Required_On_Transaction: true,
                    Allowed_Worktag_Data: [
                      { Allowed_Worktag_Reference: { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Building Services' }] } }
                    ]
                  }
                }
              }
            }
          });
        });

        const capturedRequests: any[] = [];
        rmClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          const worktags = JSON.stringify(request?.Submit_Supplier_Invoice_Request?.Supplier_Invoice_Data?.Invoice_Line_Replacement_Data?.[0]?.Worktags_Reference ?? []);
          if (worktags.includes('LOB-Building_Services')) {
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'The Cost Center "CC-Building Services-PBG" does not allow worktag values: "Line of Business: LOB-Building_Services"',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        const result = await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            {
              lineOrder: 1,
              description: 'Janitorial',
              quantity: 1,
              unitCost: 100,
              extendedAmount: 100,
              fundId: 'FUND-General_Fund_Unrestricted',
              costCenterId: 'CC-Building Services-PBG',
              lineOfBusinessId: 'LOB-Building_Services',
            }
          ]
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(result.success).toBe(true);
        expect(rmClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0].Worktags_Reference).toEqual([
          { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
          { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Building Services-PBG' }] },
          { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Building Services' }] }
        ]);
        expect(JSON.stringify(capturedRequests[1])).not.toContain('LOB-Building_Services');
        expect(result.appliedFallbacks).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ label: 'omitted Line of Business worktag' })
          ])
        );
      });

      it('should apply a related LOB instead of fallback cost center when Workday also says the cost center is unavailable', async () => {
        const rmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const fmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Related_Worktags_for_Worktags: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((wsdlPath: any, _options: any, callback: any) => {
          callback(null, String(wsdlPath).includes('Financial_Management') ? fmClient : rmClient);
        });
        rmClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });
        fmClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
          callback(null, {
            Response_Results: { Total_Pages: 1 },
            Response_Data: {
              Related_Worktags: {
                Related_Worktag_Reference: {
                  ID: [
                    { $attributes: { type: 'WID' }, $value: 'cc-ent-tech-wid' },
                    { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }
                  ]
                },
                Related_Worktags_Data: {
                  Related_Worktags_by_Type_Data: {
                    Worktag_Type_Reference: {
                      ID: [{ $attributes: { type: 'Worktag_Type_ID' }, $value: 'LINE_OF_BUSINESS' }]
                    },
                    Required_On_Transaction: true,
                    Allowed_Worktag_Data: [
                      { Allowed_Worktag_Reference: { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Enterprise' }] } }
                    ]
                  }
                }
              }
            }
          });
        });

        const capturedRequests: any[] = [];
        rmClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          const worktags = JSON.stringify(request?.Submit_Supplier_Invoice_Request?.Supplier_Invoice_Data?.Invoice_Line_Replacement_Data?.[0]?.Worktags_Reference ?? []);
          if (!worktags.includes('LOB-Enterprise')) {
            callback({
              faultstring: 'Validation error occurred. When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business.',
              detail: {
                Validation_Fault: {
                  Validation_Error: [
                    {
                      Message: 'When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business.',
                      Detail_Message: 'Parm Supplier_Invoice_Line_Replacement_Data (6$18900): n, Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                      Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[9]/wd:Worktags_Reference'
                    },
                    {
                      Message: 'The Cost Center is/are not available for use with the company/s: CC-Enterprise Technology',
                      Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                      Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[9]/wd:Worktags_Reference'
                    }
                  ]
                }
              }
            }, null);
            return;
          }
          callback(null, { Response_Data: { success: true } });
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
        const result = await submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Service', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-General_Fund_Unrestricted', costCenterId: 'CC-Enterprise Technology' },
            { lineOrder: 9, description: 'Line 9', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-General_Fund_Unrestricted', costCenterId: 'CC-Enterprise Technology' }
          ],
          relatedLobByCostCenter: new Map([
            ['CC-Enterprise Technology', EMPTY_RELATED_LOB]
          ]),
          resolveCostCenterWorkdayIds: async () => new Map([
            ['CC-Enterprise Technology', 'cc-ent-tech-wid']
          ])
        });
        delete process.env.FALLBACK_LOB_ID;
        delete process.env.FALLBACK_COST_CENTER_ID;

        expect(result.success).toBe(true);
        expect(rmClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(fmClient.Get_Related_Worktags_for_Worktags).toHaveBeenCalledWith(
          expect.objectContaining({
            Get_Related_Worktags_for_Worktags_Request: expect.objectContaining({
              Request_References: {
                Related_Worktag_Reference: expect.arrayContaining([
                  { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
                  { ID: [{ $attributes: { type: 'WID' }, $value: 'cc-ent-tech-wid' }] }
                ])
              }
            })
          }),
          expect.any(Function)
        );

        const retryLines = capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(retryLines).toHaveLength(2);
        for (const line of retryLines) {
          expect(line.Worktags_Reference).toEqual([
            { ID: [{ $attributes: { type: 'Fund_ID' }, $value: 'FUND-General_Fund_Unrestricted' }] },
            { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] },
            { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Enterprise' }] }
          ]);
        }
        expect(JSON.stringify(capturedRequests[1])).not.toContain('CC0000');
      });

      it('should keep the original validation error when related worktags are not authorized', async () => {
        const rmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const fmClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Related_Worktags_for_Worktags: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((wsdlPath: any, _options: any, callback: any) => {
          callback(null, String(wsdlPath).includes('Financial_Management') ? fmClient : rmClient);
        });
        rmClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });
        const soapBody = '<?xml version="1.0" encoding="utf-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body><SOAP-ENV:Fault><faultcode>SOAP-ENV:Server.processingError</faultcode><faultstring>Processing error occurred. The task submitted is not authorized.</faultstring></SOAP-ENV:Fault></SOAP-ENV:Body></SOAP-ENV:Envelope>';
        fmClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
          callback({ body: soapBody }, null);
        });
        rmClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback({
            faultstring: 'Validation error occurred. When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business.',
            detail: {
              Validation_Fault: {
                Validation_Error: {
                  Message: 'When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business.',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[9]/wd:Worktags_Reference'
                }
              }
            }
          }, null);
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
        await expect(submitSupplierInvoiceUpdateForTest({
          finalLines: [
            { lineOrder: 1, description: 'Service', quantity: 1, unitCost: 100, extendedAmount: 100, fundId: 'FUND-General_Fund_Unrestricted', costCenterId: 'CC-Enterprise Technology' }
          ],
          relatedLobByCostCenter: new Map([
            ['CC-Enterprise Technology', EMPTY_RELATED_LOB]
          ])
        })).rejects.toMatchObject({
          message: expect.stringContaining('must also have a value: Line of Business')
        });
        delete process.env.FALLBACK_LOB_ID;
        delete process.env.FALLBACK_COST_CENTER_ID;

        expect(fmClient.Get_Related_Worktags_for_Worktags).toHaveBeenCalled();
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });

      it('should not omit Line of Business after a required-LOB fault when related fill and fallback are already applied', async () => {
        const mockClient = {
          setSecurity: jest.fn(),
          setEndpoint: jest.fn(),
          Get_Supplier_Invoices: jest.fn(),
          Submit_Supplier_Invoice: jest.fn()
        };
        const { soap } = require('strong-soap');
        soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
          callback(null, mockClient);
        });
        mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
          callback(null, mockBaseGetResponse);
        });

        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          callback({
            faultstring: 'Validation error occurred. When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business.',
            detail: {
              Validation_Fault: {
                Validation_Error: {
                  Message: 'When "Cost Center: CC-Enterprise Technology" is entered then these worktag types must also have a value: Line of Business',
                  Detail_Message: 'Worktags_for_Procurement_Webservices--IS Restricted by Supplier Invoice Line Replacement Data',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference'
                }
              }
            }
          }, null);
        });

        process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
        await expect(submitSupplierInvoiceUpdateForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Service',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-General_Fund_Unrestricted',
            costCenterId: 'CC-Enterprise Technology',
            lineOfBusinessId: 'LOB-Enterprise',
          }],
          relatedLobByCostCenter: new Map([
            ['CC-Enterprise Technology', {
              requiredOnTransaction: true,
              defaultReferenceId: null,
              allowedReferenceIds: ['LOB-Enterprise'],
            }]
          ])
        })).rejects.toMatchObject({
          message: expect.stringContaining('must also have a value: Line of Business')
        });
        delete process.env.FALLBACK_LOB_ID;

        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(capturedRequests[0])).toContain('LOB-Enterprise');
        expect(JSON.stringify(capturedRequests[0])).not.toContain('Default_Line_Of_Business');
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });

    });

    it('should not include Purchase_Order_Reference when purchaseOrderNumber is not provided', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await submitSupplierInvoiceUpdateForTest();

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Purchase_Order_Reference).toBeUndefined();
    });

  });

  describe('submitNewSupplierInvoice', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };

    const mockSupplierID = 'abc123supplierWID';
    const mockCompanyID = 'company-wid-123';

    const submitNewSupplierInvoiceForTest = (overrides: Partial<Parameters<typeof submitNewSupplierInvoice>[1]> = {}) => submitNewSupplierInvoice(mockContext, {
      supplierWID: mockSupplierID,
      companyWID: mockCompanyID,
      buildNotes: () => '',
      finalLines: [{
        lineOrder: 1,
        description: 'Test line',
        quantity: 1,
        unitCost: 100
      }],
      attachments: [{
        fileName: 'invoice.pdf',
        contentType: 'application/pdf',
        base64Content: 'ZmFrZS1wZGYtY29udGVudA=='
      }],
      ...overrides
    });

    beforeEach(() => {
      Object.defineProperty(process, 'cwd', {
        value: jest.fn(() => '/test/path'),
        writable: true
      });

      delete process.env.FALLBACK_PAYMENT_TERMS_ID;
      delete process.env.FALLBACK_FUND_ID;
      delete process.env.FALLBACK_COST_CENTER_ID;
      delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
      delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
      delete process.env.FALLBACK_SPEND_CATEGORY_ID;
      delete process.env.FALLBACK_LOB_ID;

      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      proposeWorkdaySubmitRepair.mockResolvedValue({
        decision: 'give_up',
        reason: 'No safe repair available',
        supplierMode: 'preserve'
      });
    });

    const mockSoapClient = () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Submit_Supplier_Invoice: jest.fn(),
        Get_Supplier_Invoices: jest.fn((_request: any, callback: any) => {
          callback(null, {
            Response_Data: {
              Supplier_Invoice: [{
                Supplier_Invoice_Data: [{ Invoice_Number: 'SUPIN-456378' }]
              }]
            }
          });
        }),
        lastRequest: undefined as string | undefined,
        lastRequestHeaders: undefined as Record<string, unknown> | undefined,
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      return mockClient;
    };

    describe('credit memo booked as a Supplier Invoice Adjustment (fictional)', () => {
      const original = { workdayId: 'a'.repeat(32), invoiceNumber: 'SUPIN-400001', suppliersInvoiceNumber: 'LNS-90210' };
      const creditLines = [{ lineOrder: 1, description: 'Credit for overbilled circuit', quantity: 1, unitCost: -1250, extendedAmount: -1250 }];
      const newInvoiceResponse = { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } };
      const adjustmentResponse = { Supplier_Invoice_Adjustment_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-adjustment-wid' }] } };
      const readBack = { Response_Data: { Supplier_Invoice_Adjustment: [{ Supplier_Invoice_Adjustment_Data: [{ Invoice_Number: 'SUPIN-400010' }] }] } };
      const rejectedOriginal = {
        Validation_Fault: {
          Validation_Error: [{
            Message: 'The original invoice must have the same company as the adjustment.',
            Detail_Message: 'The original invoice must have the same company as the adjustment.',
            Xpath: '/wd:Submit_Supplier_Invoice_Adjustment_Request[1]/wd:Supplier_Invoice_Adjustment_Data[1]/wd:Original_Invoice_Reference[1]',
          }],
        },
      };
      const adjustmentClient = () => {
        const mockClient = mockSoapClient() as ReturnType<typeof mockSoapClient> & Record<string, jest.Mock>;
        mockClient.Submit_Supplier_Invoice_Adjustment = jest.fn();
        mockClient.Get_Supplier_Invoice_Adjustments = jest.fn((_request: any, callback: any) => callback(null, readBack));
        return mockClient;
      };
      const dataOf = (request: any) => request.Submit_Supplier_Invoice_Adjustment_Request.Supplier_Invoice_Adjustment_Data;

      const bookCredit = (overrides: Partial<Parameters<typeof submitNewSupplierInvoice>[1]> = {}) => submitNewSupplierInvoiceForTest({
        finalLines: creditLines as any,
        extractedAmountDue: '-$1,250.00',
        suppliersInvoiceNumber: 'CM-20417',
        invoiceDate: '2026-11-17',
        creditAdjustment: { reasonId: 'Credit_Memo', original },
        ...overrides,
      });

      it('sends a draft adjustment with positive credit amounts, the reason, and the original invoice', async () => {
        const mockClient = adjustmentClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice_Adjustment.mockImplementation((request: any, callback: any) => {
          captured.push(request);
          callback(null, adjustmentResponse);
        });
        const buildNotes = jest.fn().mockReturnValue('Base notes');

        const result = await bookCredit({ buildNotes });

        expect(result).toMatchObject({ success: true, invoiceWID: 'new-adjustment-wid', invoiceNumber: 'SUPIN-400010', creditAdjustment: { original } });
        expect(result.message).toContain('credit adjustment SUPIN-400010');
        expect(mockClient.Submit_Supplier_Invoice).not.toHaveBeenCalled();
        expect(captured).toHaveLength(1);
        expect(captured[0].Submit_Supplier_Invoice_Request).toBeUndefined();
        const data = dataOf(captured[0]);
        expect(data).toMatchObject({
          Submit: false,
          Increase_Liability: false,
          Control_Total_Amount: 1250,
          Suppliers_Invoice_Number: 'CM-20417',
          Adjustment_Reason_Reference: { ID: [{ $attributes: { type: 'Adjustment_Reason_ID' }, $value: 'Credit_Memo' }] },
          Original_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: original.workdayId }] },
        });
        expect(data.Adjustment_Date).toBeDefined();
        expect(data.Control_Amount_Total).toBeUndefined();
        expect(data.Invoice_Date).toBeUndefined();
        expect(data.Memo).toBeUndefined();
        const lines = ([] as any[]).concat(data.Invoice_Line_Replacement_Data);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: 1250 });
        expect(lines[0].Purchase_Order_Line_Reference).toBeUndefined();
        expect(JSON.stringify(data)).toContain('Adjusts SUPIN-400001 (supplier invoice number LNS-90210).');
      });

      it('sends the extended amount of a credit printed as quantity times price with no line total', async () => {
        const mockClient = adjustmentClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice_Adjustment.mockImplementation((request: any, callback: any) => {
          captured.push(request);
          callback(null, adjustmentResponse);
        });

        await bookCredit({
          finalLines: [{ lineOrder: 1, description: 'Credit for two seats', quantity: 2, unitCost: 25 }] as any,
          extractedAmountDue: '$50.00',
          creditAdjustment: { reasonId: 'Credit_Memo' },
        });

        const lines = ([] as any[]).concat(dataOf(captured[0]).Invoice_Line_Replacement_Data);
        expect(lines[0]).toMatchObject({ Extended_Amount: 50 });
        expect(dataOf(captured[0]).Control_Total_Amount).toBe(50);
      });

      it('only sends top-level fields the adjustment type in the bundled WSDL defines', async () => {
        const mockClient = adjustmentClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice_Adjustment.mockImplementation((request: any, callback: any) => {
          captured.push(request);
          callback(null, adjustmentResponse);
        });
        await bookCredit({ memo: 'Memo text', dueDate: '2026-12-17', extractedTaxAmount: '$0.00' });

        const wsdl = require('fs').readFileSync(`${__dirname}/../soap/Resource_Management.wsdl`, 'utf8') as string;
        const start = wsdl.search(/complexType name="Supplier_Invoice_Adjustment_DataType"/);
        const body = wsdl.slice(start, wsdl.indexOf('complexType>', start));
        const defined = new Set([...body.matchAll(/element[^>]*?name="([^"]+)"/g)].map(match => match[1]));
        expect(defined.has('Original_Invoice_Reference')).toBe(true);
        const sent = Object.keys(dataOf(captured[0]));
        expect(sent.filter(key => !defined.has(key))).toEqual([]);
      });

      it('books the credit unlinked and says why when no original was linked', async () => {
        const mockClient = adjustmentClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice_Adjustment.mockImplementation((request: any, callback: any) => {
          captured.push(request);
          callback(null, adjustmentResponse);
        });

        const result = await bookCredit({ creditAdjustment: { reasonId: 'Credit_Memo', unlinkedReason: 'the credit memo and the conversation do not name an original invoice' } });

        expect(result.creditAdjustment).toEqual({ unlinkedReason: 'the credit memo and the conversation do not name an original invoice' });
        const data = dataOf(captured[0]);
        expect(data.Original_Invoice_Reference).toBeUndefined();
        expect(JSON.stringify(data)).toContain('No original invoice was linked: the credit memo and the conversation do not name an original invoice.');
      });

      it('retries once unlinked when Workday rejects the original invoice reference', async () => {
        const mockClient = adjustmentClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice_Adjustment
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(rejectedOriginal, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, adjustmentResponse);
          });

        const result = await bookCredit();

        expect(result.success).toBe(true);
        expect(captured).toHaveLength(2);
        expect(dataOf(captured[0]).Original_Invoice_Reference).toBeDefined();
        expect(dataOf(captured[1]).Original_Invoice_Reference).toBeUndefined();
        expect(JSON.stringify(dataOf(captured[1]))).toContain('No original invoice was linked: Workday rejected the link to SUPIN-400001');
        expect(result.creditAdjustment?.original).toBeUndefined();
        expect(result.creditAdjustment?.unlinkedReason).toContain('Workday rejected the link to SUPIN-400001');
      });

      it('does not retry unlinked on an unrelated Workday rejection', async () => {
        const mockClient = adjustmentClient();
        mockClient.Submit_Supplier_Invoice_Adjustment.mockImplementation((_request: any, callback: any) => callback({
          Validation_Fault: { Validation_Error: [{ Message: 'The adjustment reason is not valid.', Detail_Message: 'The adjustment reason is not valid.', Xpath: '/wd:Adjustment_Reason_Reference' }] },
        }, null));

        await expect(bookCredit()).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice_Adjustment).toHaveBeenCalledTimes(1);
      });

      it('leaves an ordinary invoice on Submit_Supplier_Invoice with no adjustment fields', async () => {
        const mockClient = adjustmentClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          captured.push(request);
          callback(null, newInvoiceResponse);
        });

        await submitNewSupplierInvoiceForTest({ extractedAmountDue: '$100.00' });

        expect(mockClient.Submit_Supplier_Invoice_Adjustment).not.toHaveBeenCalled();
        const data = captured[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Increase_Liability).toBeUndefined();
        expect(data.Adjustment_Reason_Reference).toBeUndefined();
        expect(data.Control_Amount_Total).toBe(100);
      });
    });

    describe('an event worktag Workday does not recognise', () => {
      const EVENT_TEXT = '2026 Spring Demo Summit';
      const newInvoiceResponse = { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } };
      const invalidIdFault = (value: string) => ({
        Validation_Fault: {
          Validation_Error: [{
            Message: `Invalid ID value. '${value}' is not a valid ID value for type = 'Organization_Reference_ID'`,
            Detail_Message: `Invalid ID value. '${value}' is not a valid ID value for type = 'Organization_Reference_ID'`,
            Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Worktags_Reference[3]',
          }],
        },
      });
      const eventLines = [{
        lineOrder: 1,
        description: 'Staging',
        quantity: 1,
        unitCost: 100,
        costCenterId: 'CC-Fictional',
        eventId: EVENT_TEXT,
      }];

      it('retries once without the event, keeps the rest of the coding, and reports the omission', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(invalidIdFault(EVENT_TEXT), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        classifyWorkdayValidationField.mockClear();

        const result = await submitNewSupplierInvoiceForTest({ finalLines: eventLines as any });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(JSON.stringify(captured[0])).toContain(EVENT_TEXT);
        expect(JSON.stringify(captured[1])).not.toContain(EVENT_TEXT);
        expect(JSON.stringify(captured[1])).toContain('CC-Fictional');
        expect(captured[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Submit).toBe(false);
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'worktag:event', label: 'omitted Event worktag' }),
        ]));
      });

      it('does not drop the event when the rejected ID has the event text but another type', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          const fault = invalidIdFault(EVENT_TEXT);
          const fundFault = `Invalid ID value. '${EVENT_TEXT}' is not a valid ID value for type = 'Fund_ID'`;
          fault.Validation_Fault.Validation_Error[0].Message = fundFault;
          fault.Validation_Fault.Validation_Error[0].Detail_Message = fundFault;
          callback(fault, null);
        });

        await expect(submitNewSupplierInvoiceForTest({ finalLines: eventLines as any })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice.mock.calls.every(([request]: any[]) => JSON.stringify(request).includes(EVENT_TEXT))).toBe(true);
      });

      it('removes the rejected event from PO pass-through and split worktags on the retry', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(invalidIdFault(EVENT_TEXT), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const poEvent = { ID: [{ $attributes: { type: 'WID' }, $value: 'wid-po-event' }, { $attributes: { type: 'Organization_Reference_ID' }, $value: EVENT_TEXT }] };
        const poCostCenter = { ID: [{ $attributes: { type: 'WID' }, $value: 'wid-po-cc' }, { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Fictional' }] };

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{
            ...eventLines[0],
            eventId: EVENT_TEXT,
            poPassthroughWorktagsReference: [poCostCenter, poEvent],
            supplierInvoiceSplitLineData: [
              { extendedAmount: 60, worktagReference: [poCostCenter, poEvent] },
              { extendedAmount: 40, worktagReference: [poCostCenter] },
            ],
          }] as any,
        });

        expect(result.success).toBe(true);
        expect(JSON.stringify(captured[0])).toContain(EVENT_TEXT);
        expect(JSON.stringify(captured[1])).not.toContain(EVENT_TEXT);
        expect(JSON.stringify(captured[1])).not.toContain('wid-po-event');
        expect(JSON.stringify(captured[1])).toContain('CC-Fictional');
      });

      it('keeps a valid event on lines Workday did not reject', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(invalidIdFault(EVENT_TEXT), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [eventLines[0], { ...eventLines[0], lineOrder: 2, eventId: 'EVENT-Fictional_Valid' }] as any,
        });

        expect(result.success).toBe(true);
        expect(JSON.stringify(captured[1])).not.toContain(EVENT_TEXT);
        expect(JSON.stringify(captured[1])).toContain('EVENT-Fictional_Valid');
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'worktag:event', label: 'omitted Event worktag', values: [EVENT_TEXT] }),
        ]));
      });

      it('retries without a split event that Workday rejects by WID', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        const message = "Invalid ID value. 'wid-fictional-split-event' is not a valid ID value for type = 'WID'";
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback({ Validation_Fault: { Validation_Error: [{ Message: message, Detail_Message: message, Xpath: '/x' }] } }, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const splitEvent = { ID: [
          { $attributes: { type: 'WID' }, $value: 'wid-fictional-split-event' },
          { $attributes: { type: 'Organization_Reference_ID' }, $value: 'EVENT-Fictional_Split' },
        ] };
        const splitCostCenter = { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Fictional' }] };

        const result = await submitNewSupplierInvoiceForTest({
          resolveOrgWorktagKinds: async () => new Map([['wid-fictional-split-event', 'event' as const], ['event-fictional_split', 'event' as const]]),
          finalLines: [{
            lineOrder: 1,
            description: 'Staging',
            quantity: 1,
            unitCost: 100,
            supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [splitCostCenter, splitEvent] }],
          }] as any,
        });

        expect(result.success).toBe(true);
        expect(JSON.stringify(captured[1])).not.toContain('wid-fictional-split-event');
        expect(JSON.stringify(captured[1])).not.toContain('EVENT-Fictional_Split');
        expect(JSON.stringify(captured[1])).toContain('CC-Fictional');
      });

      it('does not treat an unprefixed line of business known from the cache as an event', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(invalidIdFault('Building Services'), null);
        });
        const lob = { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'Building Services' }] };

        await expect(submitNewSupplierInvoiceForTest({
          resolveOrgWorktagKinds: async () => new Map([['building services', 'lob' as const]]),
          finalLines: [{
            lineOrder: 1,
            description: 'Staging',
            quantity: 1,
            unitCost: 100,
            supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [lob] }],
          }] as any,
        })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice.mock.calls.every(([request]: any[]) => JSON.stringify(request).includes('Building Services'))).toBe(true);
      });

      it('does not take a fault that names an uncached venue for an event', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(invalidIdFault('VENU-Corporate'), null);
        });
        const venue = { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'VENU-Corporate' }] };

        await expect(submitNewSupplierInvoiceForTest({
          finalLines: [{ lineOrder: 1, description: 'Staging', quantity: 1, unitCost: 100, poPassthroughWorktagsReference: [venue] }] as any,
        })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice.mock.calls.every(([request]: any[]) => JSON.stringify(request).includes('VENU-Corporate'))).toBe(true);
      });

      it('leaves an uncached pass-through organization tag alone when no rejected event is named', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback({ Validation_Fault: { Validation_Error: [{ Message: 'Event is not valid for this invoice', Detail_Message: 'Event is not valid for this invoice', Xpath: '/x' }] } }, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        classifyWorkdayValidationField.mockResolvedValueOnce({ retryField: 'worktag:event', reason: 'test event classification' });
        const venue = { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'VENUE-Fictional_Arena' }] };

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{ ...eventLines[0], poPassthroughWorktagsReference: [venue] }] as any,
        });

        expect(result.success).toBe(true);
        expect(JSON.stringify(captured[1])).not.toContain(EVENT_TEXT);
        expect(JSON.stringify(captured[1])).toContain('VENUE-Fictional_Arena');
      });

      it('recognizes a split event the cache knows only by WID', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        const message = "Invalid ID value. 'wid-fictional-cached-event' is not a valid ID value for type = 'WID'";
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback({ Validation_Fault: { Validation_Error: [{ Message: message, Detail_Message: message, Xpath: '/x' }] } }, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const widOnlyEvent = { ID: [{ $attributes: { type: 'WID' }, $value: 'wid-fictional-cached-event' }] };
        const splitCostCenter = { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Fictional' }] };

        const result = await submitNewSupplierInvoiceForTest({
          resolveOrgWorktagKinds: async () => new Map([['wid-fictional-cached-event', 'event' as const]]),
          finalLines: [{
            lineOrder: 1,
            description: 'Staging',
            quantity: 1,
            unitCost: 100,
            supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [splitCostCenter, widOnlyEvent] }],
          }] as any,
        });

        expect(result.success).toBe(true);
        expect(JSON.stringify(captured[1])).not.toContain('wid-fictional-cached-event');
        expect(JSON.stringify(captured[1])).toContain('CC-Fictional');
      });

      it('retries without an event that only a PO split carries when the cache knows its WID', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(invalidIdFault('EVENT-Fictional_Split'), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        classifyWorkdayValidationField.mockClear();
        const splitEvent = { ID: [
          { $attributes: { type: 'WID' }, $value: 'wid-fictional-split-event' },
          { $attributes: { type: 'Organization_Reference_ID' }, $value: 'EVENT-Fictional_Split' },
        ] };
        const splitCostCenter = { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Fictional' }] };

        const result = await submitNewSupplierInvoiceForTest({
          resolveOrgWorktagKinds: async () => new Map([['wid-fictional-split-event', 'event' as const]]),
          finalLines: [{
            lineOrder: 1,
            description: 'Staging',
            quantity: 1,
            unitCost: 100,
            supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [splitCostCenter, splitEvent] }],
          }] as any,
        });

        expect(result.success).toBe(true);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(JSON.stringify(captured[0])).toContain('EVENT-Fictional_Split');
        expect(JSON.stringify(captured[1])).not.toContain('EVENT-Fictional_Split');
        expect(JSON.stringify(captured[1])).not.toContain('wid-fictional-split-event');
        expect(JSON.stringify(captured[1])).toContain('CC-Fictional');
      });

      it('leaves a split event that carries only a reference ID, unknown to the cache, to the existing fault handling', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(invalidIdFault('EVENT-Fictional_Split'), null);
        });
        const splitEvent = { ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'EVENT-Fictional_Split' }] };

        await expect(submitNewSupplierInvoiceForTest({
          resolveOrgWorktagKinds: async () => new Map(),
          finalLines: [{
            lineOrder: 1,
            description: 'Staging',
            quantity: 1,
            unitCost: 100,
            supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [splitEvent] }],
          }] as any,
        })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice.mock.calls.every(([request]: any[]) => JSON.stringify(request).includes('EVENT-Fictional_Split'))).toBe(true);
      });

      it('does not drop the event for an invalid ID value that names a different value', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(invalidIdFault('Some Other Value'), null);
        });

        await expect(submitNewSupplierInvoiceForTest({ finalLines: eventLines as any })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice.mock.calls.every(([request]: any[]) => JSON.stringify(request).includes(EVENT_TEXT))).toBe(true);
      });
    });

    describe('PO-414088 amount-only surcharge on a quantity-based PO line', () => {
      const PO_LINE = 'ITEM_ORDER_LINE-3-28584';
      const newInvoiceResponse = { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } };
      const positiveQuantityFault = {
        Validation_Fault: {
          Validation_Error: [{
            Message: 'Enter a quantity that is greater than zero for supplier invoice lines related to purchase order or supplier contract lines that have a quantity greater than zero.',
            Detail_Message: 'Parm Supplier Invoice Line Replacement Data Restricted by Supplier Invoice Line Replacement Data-Enter a quantity that is greater than zero for supplier invoice lines related to purchase order or s{+5}- on Supplier Invoice Line Replacement Data',
            Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[2]',
          }],
        },
      };
      const linesOf = (request: any) => ([] as any[]).concat(
        request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data
      );
      const poLinked = (lineOrder: number, description: string, quantity: number | null, unitCost: number | null, extendedAmount: number) => ({
        lineOrder,
        description,
        quantity,
        unitCost,
        extendedAmount,
        purchaseOrderLineId: PO_LINE,
        purchaseOrderLineQuantity: 28000,
      });
      const invoices = {
        september: {
          lines: [
            poLinked(1, 'Account Management Fee', 1, 799.59, 799.59),
            poLinked(2, 'Printer Supplies Surcharge', null, null, 2222.53),
            poLinked(3, 'Membership Cards Printed', 6332, 1.17, 7408.44),
          ],
          surcharge: 2222.53,
        },
        august: {
          lines: [
            poLinked(1, 'Account Management Fee', 1, 799.59, 799.59),
            poLinked(2, 'Printer Supplies Surcharge', null, null, 6422.95),
            poLinked(3, 'Membership Cards Printed', 6000, 1.17, 7020),
          ],
          surcharge: 6422.95,
        },
      };

      it.each(Object.entries(invoices))('submits the %s surcharge as one unit with its PO link in a single attempt', async (_month, invoice) => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          captured.push(request);
          callback(null, newInvoiceResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: normalizeSupplierInvoiceLineAmounts(invoice.lines as any, true),
        });

        expect(result.success).toBe(true);
        expect(captured).toHaveLength(1);
        const lines = linesOf(captured[0]);
        expect(lines[1]).toMatchObject({ Quantity: 1, Unit_Cost: invoice.surcharge, Extended_Amount: invoice.surcharge });
        expect(lines[1].Purchase_Order_Line_Reference).toBeDefined();
        expect(lines.filter((line: any) => line.Purchase_Order_Line_Reference && Number(line.Quantity) === 0)).toEqual([]);
      });

      it('retries the positive-quantity fault with every zero-quantity PO-linked line sent as one unit', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(positiveQuantityFault, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        const buildNotes = jest.fn().mockReturnValue('');
        const zeroed = (line: any) => ({ ...line, purchaseOrderLineQuantity: undefined });

        const result = await submitNewSupplierInvoiceForTest({
          buildNotes,
          finalLines: [
            zeroed(poLinked(1, 'Account Management Fee', 1, 799.59, 799.59)),
            zeroed(poLinked(2, 'Printer Supplies Surcharge', 0, 0, 2222.53)),
            zeroed(poLinked(3, 'Late Fee', 0, 0, 40)),
          ] as any,
        });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(linesOf(captured[0])[1]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: 2222.53 });
        const retryLines = linesOf(captured[1]);
        expect(retryLines[0]).toMatchObject({ Quantity: 1, Unit_Cost: 799.59, Extended_Amount: 799.59 });
        expect(retryLines[1]).toMatchObject({ Quantity: 1, Unit_Cost: 2222.53, Extended_Amount: 2222.53 });
        expect(retryLines[2]).toMatchObject({ Quantity: 1, Unit_Cost: 40, Extended_Amount: 40 });
        retryLines.forEach((line: any) => expect(line.Purchase_Order_Line_Reference).toBeDefined());
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'positiveQuantityPurchaseOrderLine', label: POSITIVE_PO_QUANTITY_LABEL }),
        ]));
      });

      it.each([
        ['a quantity-based PO line', 28000, 1, AMOUNT_ONLY_RETRY_PO_QUANTITY_LABEL],
        ['no PO quantity', undefined, 0, AMOUNT_ONLY_RETRY_LABEL],
      ])('labels the amount-only retry for %s with what it sent', async (_name, purchaseOrderLineQuantity, expectedQuantity, expectedLabel) => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback({
              Validation_Fault: {
                Validation_Error: {
                  Message: 'Either Quantity and Unit Cost must equal zero or the Extended Amount must equal Quantity * Unit Cost. Currently 37 * 29.88 does not equal 1105.49. Expected Amount: 1105.56.',
                  Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]/wd:Extended_Amount',
                },
              },
            }, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Sintra Signs',
            quantity: 37,
            unitCost: 29.88,
            extendedAmount: 1105.49,
            purchaseOrderLineId: PO_LINE,
            purchaseOrderLineQuantity,
          }] as any,
        });

        expect(linesOf(captured[1])[0]).toMatchObject({ Quantity: expectedQuantity, Extended_Amount: 1105.49 });
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'invoiceLineAmounts', label: expectedLabel }),
        ]));
      });

      it('does not retry the positive-quantity fault when no PO-linked line was sent with quantity 0', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(positiveQuantityFault, null);
        });

        await expect(submitNewSupplierInvoiceForTest({
          finalLines: [
            { lineOrder: 1, description: 'Fee', quantity: 0, unitCost: 0, extendedAmount: 100 },
            { ...poLinked(2, 'Units', 5, 2, 10), purchaseOrderLineQuantity: undefined },
          ] as any,
        })).rejects.toThrow('Enter a quantity that is greater than zero');

        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      });

      it('retries the positive-quantity fault without the PO-linked line that bills $0.00', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(positiveQuantityFault, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const zeroed = (line: any) => ({ ...line, purchaseOrderLineQuantity: undefined });

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [
            zeroed(poLinked(1, 'Business Approved Free Diagnostics', 0, 0, 0)),
            zeroed(poLinked(2, 'Display', 1, 659, 659)),
          ] as any,
        });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(linesOf(captured[0])).toHaveLength(2);
        expect(linesOf(captured[0])[0]).toMatchObject({ Quantity: 0, Extended_Amount: 0 });
        const retryLines = linesOf(captured[1]);
        expect(retryLines).toHaveLength(1);
        expect(retryLines[0]).toMatchObject({ Item_Description: 'Display', Quantity: 1, Unit_Cost: 659, Extended_Amount: 659 });
        expect(retryLines[0].Purchase_Order_Line_Reference).toBeDefined();
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'positiveQuantityPurchaseOrderLine', label: ZERO_AMOUNT_PO_LINES_LABEL }),
        ]));
      });

      it('names both repairs when one PO-linked line is sent as one unit and a $0.00 line is left off', async () => {
        const mockClient = mockSoapClient();
        const captured: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(positiveQuantityFault, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            captured.push(request);
            callback(null, newInvoiceResponse);
          });
        const zeroed = (line: any) => ({ ...line, purchaseOrderLineQuantity: undefined });

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [
            zeroed(poLinked(1, 'Free diagnostics', 0, 0, 0)),
            zeroed(poLinked(2, 'Late Fee', 0, 0, 40)),
          ] as any,
        });

        expect(result.success).toBe(true);
        const retryLines = linesOf(captured[1]);
        expect(retryLines).toHaveLength(1);
        expect(retryLines[0]).toMatchObject({ Item_Description: 'Late Fee', Quantity: 1, Unit_Cost: 40, Extended_Amount: 40 });
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ label: `${POSITIVE_PO_QUANTITY_LABEL}; ${ZERO_AMOUNT_PO_LINES_LABEL}` }),
        ]));
      });

      it('does not retry when the only PO-linked quantity-0 lines bill $0.00 and no priced line would remain', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(positiveQuantityFault, null);
        });
        const { debug } = require('@pga/logger');
        debug.mockClear();

        await expect(submitNewSupplierInvoiceForTest({
          finalLines: [{ ...poLinked(1, 'Free diagnostics', 0, 0, 0), purchaseOrderLineQuantity: undefined }] as any,
        })).rejects.toThrow('Enter a quantity that is greater than zero');

        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('the retry cannot change them'));
        expect(debug).not.toHaveBeenCalledWith(expect.stringContaining('no PO-linked line was sent with quantity 0'));
      });
    });

    describe('SUPIN-467011 header tax with a printed environmental charge', () => {
      const incidentLines = [
        { lineOrder: 1, description: 'KING tickets', quantity: 0, unitCost: 0, extendedAmount: 180.5 },
        { lineOrder: 2, description: 'KARLESKNT tickets', quantity: 0, unitCost: 0, extendedAmount: 162 },
      ];

      const submitIncident = async (extractedTaxAmount: string) => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });
        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$387.76',
          extractedTaxAmount,
          finalLines: incidentLines as any,
        });
        return { result, data: capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data };
      };

      it('submits tax 45.26 with control total 387.76 and no amount-check sentence', async () => {
        const { result, data } = await submitIncident('45.26');

        expect(data.Tax_Amount).toBe(45.26);
        expect(data.Control_Amount_Total).toBe(387.76);
        expect(result.appliedFallbacks.filter((fallback: any) => fallback.field === 'chargeReconciliation')).toEqual([]);
      });

      it('adds the amount-mismatch work queue tag only when the tag is configured and a gap remains', async () => {
        const tagIds = (data: any) => ([] as any[]).concat(data.Work_Queue_Information_Data?.Work_Queue_Tags_Reference ?? [])
          .flatMap((tag: any) => tag.ID.map((id: any) => id.$value));
        process.env.WORKDAY_AGENT_MODIFIED_TAG_WID = 'modified-tag';
        process.env.WORKDAY_AMOUNT_MISMATCH_TAG_WID = 'amount-mismatch-tag';
        try {
          const gap = await submitIncident('28.26');
          expect(tagIds(gap.data)).toEqual(['modified-tag', 'amount-mismatch-tag']);
          expect(gap.result.appliedFallbacks.some((fallback: any) => fallback.field === 'chargeReconciliation')).toBe(true);

          const balanced = await submitIncident('45.26');
          expect(tagIds(balanced.data)).toEqual(['modified-tag']);

          delete process.env.WORKDAY_AMOUNT_MISMATCH_TAG_WID;
          const unconfigured = await submitIncident('28.26');
          expect(tagIds(unconfigured.data)).toEqual(['modified-tag']);
        } finally {
          delete process.env.WORKDAY_AMOUNT_MISMATCH_TAG_WID;
        }
      });
    });

    it('adds the banking-info work queue tag only when the documents print bank details and the tag is configured', async () => {
      const tagIds = (request: any) => ([] as any[])
        .concat(request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Work_Queue_Information_Data?.Work_Queue_Tags_Reference ?? [])
        .flatMap((tag: any) => tag.ID.map((id: any) => `${id.$attributes.type}:${id.$value}`));
      const submit = async (params: { bankingInfoIncluded?: boolean }) => {
        const mockClient = mockSoapClient();
        let captured: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          captured = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });
        await submitNewSupplierInvoiceForTest(params);
        return captured;
      };
      process.env.WORKDAY_AGENT_MODIFIED_TAG_WID = 'modified-tag';
      try {
        process.env.WORKDAY_BANKING_INFO_TAG_REF_ID = 'Supplier_Bank_Information';
        expect(tagIds(await submit({ bankingInfoIncluded: true }))).toEqual([
          'Work_Queue_Tag_ID:modified-tag',
          'Work_Queue_Tag_ID:Supplier_Bank_Information',
        ]);
        expect(tagIds(await submit({ bankingInfoIncluded: false }))).toEqual(['Work_Queue_Tag_ID:modified-tag']);
        expect(tagIds(await submit({}))).toEqual(['Work_Queue_Tag_ID:modified-tag']);

        process.env.WORKDAY_BANKING_INFO_TAG_REF_ID = '';
        expect(tagIds(await submit({ bankingInfoIncluded: true }))).toEqual(['Work_Queue_Tag_ID:modified-tag']);
        delete process.env.WORKDAY_BANKING_INFO_TAG_REF_ID;
        expect(tagIds(await submit({ bankingInfoIncluded: true }))).toEqual(['Work_Queue_Tag_ID:modified-tag']);

        delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
        process.env.WORKDAY_BANKING_INFO_TAG_REF_ID = 'banking-tag';
        expect(tagIds(await submit({ bankingInfoIncluded: true }))).toEqual(['Work_Queue_Tag_ID:banking-tag']);
      } finally {
        delete process.env.WORKDAY_BANKING_INFO_TAG_REF_ID;
        delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
      }
    });

    it('should submit a request without a Supplier_Invoice_Reference so Workday creates a new invoice', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, {
          Supplier_Invoice_Reference: {
            ID: [
              { $attributes: { type: 'WID' }, $value: 'new-invoice-wid' },
              { $attributes: { type: 'Supplier_Invoice_Reference_ID' }, $value: 'SUPPLIER_INVOICE-3-464375' },
            ]
          }
        });
      });

      const result = await submitNewSupplierInvoiceForTest();

      expect(result.success).toBe(true);
      expect(result.invoiceWID).toBe('new-invoice-wid');
      expect(result.invoiceNumber).toBe('SUPIN-456378');
      expect(mockClient.Get_Supplier_Invoices).toHaveBeenCalledWith(
        expect.objectContaining({
          Get_Supplier_Invoices_Request: expect.objectContaining({
            Request_References: {
              Supplier_Invoice_Reference: {
                ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }]
              }
            }
          })
        }),
        expect.any(Function)
      );
      expect(result).not.toHaveProperty('priorFailures');
      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Reference).toBeUndefined();
      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference).toEqual({
        ID: [{ $attributes: { type: 'WID' }, $value: mockSupplierID }]
      });
      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Work_Queue_Information_Data?.Assignee_Reference).toBeUndefined();
      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Company_Reference).toEqual({
        ID: [{ $attributes: { type: 'WID' }, $value: mockCompanyID }]
      });
    });

    it('submits normalized lines within the WSDL decimal limits on a new invoice', async () => {
      const mockClient = mockSoapClient();
      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      const finalLines = normalizeSupplierInvoiceLineAmounts([
        { lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.9488753, extendedAmount: 5500 },
        { lineOrder: 2, description: 'Service credit', quantity: 1, unitCost: -12.3456789, extendedAmount: -12.35 },
      ], true);
      const result = await submitNewSupplierInvoiceForTest({ extractedAmountDue: '$5,487.65', finalLines });

      expect(result.success).toBe(true);
      const invoiceData = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(invoiceData.Control_Amount_Total).toBe(5487.65);
      expect(invoiceData.Invoice_Line_Replacement_Data[0]).toMatchObject({ Quantity: 24.45, Unit_Cost: 224.948875, Extended_Amount: 5500 });
      expect(invoiceData.Invoice_Line_Replacement_Data[1]).toMatchObject({ Quantity: 0, Unit_Cost: 0, Extended_Amount: -12.35 });
    });

    it('includes Assignee_Reference when assigneeWID is provided', async () => {
      const mockClient = mockSoapClient();
      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, {
          Supplier_Invoice_Reference: {
            ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }],
          },
        });
      });

      await submitNewSupplierInvoiceForTest({ assigneeWID: 'assignee-worker-wid' });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Work_Queue_Information_Data.Assignee_Reference).toEqual({
        ID: [{ $attributes: { type: 'WID' }, $value: 'assignee-worker-wid' }],
      });
    });

    it('retries without Assignee_Reference when Workday rejects the assignee', async () => {
      const mockClient = mockSoapClient();
      const assigneeFault = Object.assign(
        new Error('The assignee is not valid for this supplier invoice.'),
        {
          detail: {
            Validation_Fault: {
              Validation_Error: {
                Message: 'The assignee is not valid for this supplier invoice.',
              },
            },
          },
        },
      );

      const capturedRequests: unknown[] = [];
      mockClient.Submit_Supplier_Invoice
        .mockImplementationOnce((request: unknown, callback: (err: Error | null, result: unknown) => void) => {
          capturedRequests.push(request);
          callback(assigneeFault, null);
        })
        .mockImplementationOnce((request: unknown, callback: (err: Error | null, result: unknown) => void) => {
          capturedRequests.push(request);
          callback(null, {
            Supplier_Invoice_Reference: {
              ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }],
            },
          });
        });

      const result = await submitNewSupplierInvoiceForTest({ assigneeWID: 'bad-assignee-wid' });

      expect(result.success).toBe(true);
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      const firstData = (capturedRequests[0] as any).Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      const secondData = (capturedRequests[1] as any).Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(firstData.Work_Queue_Information_Data.Assignee_Reference).toBeDefined();
      expect(secondData.Work_Queue_Information_Data?.Assignee_Reference).toBeUndefined();
      expect(result.appliedFallbacks).toEqual(
        expect.arrayContaining([expect.objectContaining({ label: 'omitted assignee' })]),
      );
    });

    describe('Due_Date_Override from the printed due date', () => {
      // IBS invoice 1026465: Invoice Date 10/10/26, Due Date 11/11/26, PO-413821.
      const ibs = { invoiceDate: '2026-10-10', dueDate: '2026-11-11', suppliersInvoiceNumber: '1026465' };
      const createdResponse = { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } };
      const validationFault = (message: string) => Object.assign(new Error(message), {
        detail: {
          Validation_Fault: {
            Validation_Error: {
              Message: message,
              Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Due_Date_Override[1]',
            },
          },
        },
      });
      const invoiceData = (request: any) => request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;

      // An invoice-date retry falls back to the first day of the current month, so a due date earlier than that
      // month would be dropped as "earlier than invoice date" once the real clock passes it.
      beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date('2026-11-15T12:00:00Z'));
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('sends the IBS 1026465 due date as ISO Due_Date_Override next to the ISO Invoice_Date', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, createdResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({ ...ibs, paymentTermsId: 'NET_30' });

        expect(invoiceData(capturedRequest)).toMatchObject({
          Invoice_Date: '2026-10-10',
          Due_Date_Override: '2026-11-11',
          Payment_Terms_Reference: { ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'NET_30' }] },
        });
        expect(result.appliedFallbacks.filter((fallback) => fallback.field === 'dueDate')).toEqual([]);
      });

      it('omits Due_Date_Override when no due date was extracted', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, createdResponse);
        });

        await submitNewSupplierInvoiceForTest({ invoiceDate: ibs.invoiceDate });

        expect(invoiceData(capturedRequest)).not.toHaveProperty('Due_Date_Override');
      });

      it('accepts a due date on the invoice date', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, createdResponse);
        });

        await submitNewSupplierInvoiceForTest({ invoiceDate: '2026-10-10', dueDate: '2026-10-10' });

        expect(invoiceData(capturedRequest).Due_Date_Override).toBe('2026-10-10');
      });

      it('does not send a due date earlier than the invoice date and notes why', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, createdResponse);
        });
        const buildNotes = jest.fn(() => 'notes');

        const result = await submitNewSupplierInvoiceForTest({ invoiceDate: '2026-10-10', dueDate: '2026-10-01', buildNotes });

        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(invoiceData(capturedRequest)).not.toHaveProperty('Due_Date_Override');
        const notApplied = { field: 'dueDate', label: 'due date not applied (2026-10-01 is earlier than invoice date 2026-10-10)' };
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([notApplied]));
        expect(buildNotes).toHaveBeenCalledWith(expect.arrayContaining([notApplied]), []);
      });

      it.each([
        ['2027-04-08', true],
        ['2027-04-09', false],
        ['2062-11-11', false],
      ])('sends a due date of %s only within 180 days of the invoice date (%s)', async (dueDate, sent) => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, createdResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({ invoiceDate: '2026-10-10', dueDate });

        expect(invoiceData(capturedRequest).Due_Date_Override).toBe(sent ? dueDate : undefined);
        const notApplied = { field: 'dueDate', label: `due date not applied (${dueDate} is more than 180 days after invoice date 2026-10-10)` };
        if (sent) expect(result.appliedFallbacks).not.toEqual(expect.arrayContaining([notApplied]));
        else expect(result.appliedFallbacks).toEqual(expect.arrayContaining([notApplied]));
      });

      it('compares against the first-of-month default when no invoice date was extracted', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, createdResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({ dueDate: '2000-01-31' });

        expect(invoiceData(capturedRequest).Invoice_Date).toMatch(/^\d{4}-\d{2}-01$/);
        expect(invoiceData(capturedRequest)).not.toHaveProperty('Due_Date_Override');
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'dueDate', label: expect.stringMatching(/^due date not applied \(2000-01-31 is earlier than invoice date \d{4}-\d{2}-01\)$/) }),
        ]));
      });

      it.each([
        'Due Date must not be earlier than Invoice Date.',
        "You can't override the invoice due date when you enter payment schedules.",
      ])('retries once without Due_Date_Override on "%s", without the classifier', async (message) => {
        const mockClient = mockSoapClient();
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(validationFault(message), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, createdResponse);
          });
        const buildNotes = jest.fn(() => 'notes');

        const result = await submitNewSupplierInvoiceForTest({ ...ibs, buildNotes });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(invoiceData(capturedRequests[0]).Due_Date_Override).toBe('2026-11-11');
        expect(invoiceData(capturedRequests[1])).not.toHaveProperty('Due_Date_Override');
        expect(invoiceData(capturedRequests[1]).Invoice_Date).toBe('2026-10-10');
        const label = message.startsWith('You can') ? 'omitted due date and the current override (payment schedules)' : 'omitted due date';
        const omitted = { field: 'dueDate', label, dueToValidationError: true };
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([omitted]));
        expect(result.priorFailures).toEqual([expect.objectContaining({ attempt: 1, message: expect.stringContaining(message.slice(0, 20)) })]);
        expect(buildNotes).toHaveBeenLastCalledWith(expect.arrayContaining([omitted]), expect.any(Array));
      });

      it('keeps the banking-info tag, once, on the retry after a validation fault', async () => {
        const mockClient = mockSoapClient();
        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(validationFault('Due Date must not be earlier than Invoice Date.'), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, createdResponse);
          });
        process.env.WORKDAY_BANKING_INFO_TAG_REF_ID = 'banking-tag';
        try {
          await submitNewSupplierInvoiceForTest({ ...ibs, bankingInfoIncluded: true });
        } finally {
          delete process.env.WORKDAY_BANKING_INFO_TAG_REF_ID;
        }

        expect(capturedRequests).toHaveLength(2);
        for (const request of capturedRequests) {
          const tags = ([] as any[]).concat(invoiceData(request).Work_Queue_Information_Data?.Work_Queue_Tags_Reference ?? []);
          expect(tags.flatMap((tag: any) => tag.ID.map((id: any) => id.$value)).filter((id: string) => id === 'banking-tag')).toEqual(['banking-tag']);
        }
      });

      it('fails a duplicate supplier invoice number with no due date retry', async () => {
        const mockClient = mockSoapClient();
        const duplicateInvoiceNumber = validationFault("Enter a Supplier's Invoice Number that isn't already in use on another supplier invoice");
        mockClient.Submit_Supplier_Invoice.mockImplementationOnce((_request: any, callback: any) => {
          callback(duplicateInvoiceNumber, null);
        });

        await expect(submitNewSupplierInvoiceForTest(ibs)).rejects.toMatchObject({
          message: expect.stringContaining('already in use'),
        });
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      });

      it('removes the due date once, then lets a later fault use the other repairs', async () => {
        process.env.FALLBACK_PAYMENT_TERMS_ID = 'FALLBACK_TERMS';
        const mockClient = mockSoapClient();
        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(validationFault('Due Date must not be earlier than Invoice Date.'), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(Object.assign(new Error('Payment Terms NET_99 are not valid for this supplier.'), {
              detail: { Validation_Fault: { Validation_Error: { Message: 'Payment Terms NET_99 are not valid for this supplier.' } } },
            }), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, createdResponse);
          });

        const result = await submitNewSupplierInvoiceForTest({ ...ibs, paymentTermsId: 'NET_99' });

        expect(result.success).toBe(true);
        expect(capturedRequests.map((request) => invoiceData(request).Due_Date_Override)).toEqual(['2026-11-11', undefined, undefined]);
        expect(invoiceData(capturedRequests[2]).Payment_Terms_Reference.ID[0].$value).toBe('FALLBACK_TERMS');
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'dueDate', label: 'omitted due date' }),
          expect.objectContaining({ field: 'paymentTerms', label: 'fallback payment terms' }),
        ]));
      });

      it('retries without the override when the fault is only in the strong-soap envelope', async () => {
        const mockClient = mockSoapClient();
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        const envelopeFault = Object.assign(new Error('Validation error occurred.'), {
          root: { Envelope: { Body: { Fault: {
            faultcode: 'SOAP-ENV:Client.validationError',
            faultstring: 'Validation error occurred.',
            detail: { Validation_Fault: { Validation_Error: {
              Message: 'Invalid value',
              Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Due_Date_Override[1]',
            } } },
          } } } },
        });
        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(envelopeFault, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, createdResponse);
          });

        const result = await submitNewSupplierInvoiceForTest(ibs);

        expect(result.success).toBe(true);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(capturedRequests.map((request) => invoiceData(request).Due_Date_Override)).toEqual(['2026-11-11', undefined]);
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'dueDate', label: 'omitted due date' })]));
      });

      it('does not treat unrelated due date wording as an override fault', async () => {
        const mockClient = mockSoapClient();
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(Object.assign(new Error('Overdue Date reminder setting is invalid.'), {
            detail: { Validation_Fault: { Validation_Error: { Message: 'Overdue Date reminder setting is invalid.' } } },
          }), null);
        });

        await expect(submitNewSupplierInvoiceForTest(ibs)).rejects.toBeDefined();
        const sent = mockClient.Submit_Supplier_Invoice.mock.calls.map(([request]: any[]) => invoiceData(request).Due_Date_Override);
        expect(sent.every((value: unknown) => value === '2026-11-11')).toBe(true);
        expect(classifyWorkdayValidationField).toHaveBeenCalled();
      });
    });

    describe('duplicate worktag types', () => {
      const ref = (type: string, value: string, wid?: string) => ({
        ID: [
          ...(wid ? [{ $attributes: { type: 'WID' }, $value: wid }] : []),
          { $attributes: { type }, $value: value },
        ],
      });
      const org = (value: string, wid: string) => ref('Organization_Reference_ID', value, wid);
      const newInvoiceResponse = { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } };
      const duplicateWorktagFault = {
        Validation_Fault: {
          Validation_Error: [{
            Message: 'Only one worktag for each type is allowed for each document line.',
            Detail_Message: 'Parm Supplier Invoice Line Replacement Data Restricted by Supplier Invoice Line Replacement Data-Only one worktag for each type is allowed for each document line.{+84}- on Supplier Invoice Line Replacement Data',
            Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]',
          }],
        },
      };
      const values = (worktags: any[] | undefined) => ([] as any[]).concat(worktags ?? []).flatMap((tag: any) =>
        ([] as any[]).concat(tag.ID ?? [])
          .filter((id: any) => id.$attributes?.type !== 'WID')
          .map((id: any) => id.$value)
      );
      const submittedLines = (request: any) => ([] as any[]).concat(
        request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data
      );

      it('keeps one LOB on a closed-PO line when the PO carries a different LOB the cache knows (PO-400628)', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, newInvoiceResponse);
        });
        const resolveOrgWorktagKinds = jest.fn().mockResolvedValue(new Map([['wid-lob-corporate-comms', 'lob']]));

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'PGA of America - September Communications Consulting',
            quantity: 4,
            unitCost: 3500,
            extendedAmount: 14000,
            costCenterId: 'CC-Communications',
            fundId: 'FUND-General_Fund_Unrestricted',
            lineOfBusinessId: 'LOB-Communications',
            purchaseOrderLineId: 'POL-1',
            poPassthroughWorktagsReference: [
              ref('Cost_Center_Reference_ID', 'CC-Communications', 'wid-cc'),
              ref('Fund_ID', 'FUND-General_Fund_Unrestricted', 'wid-fund'),
              org('Corporate_Communications', 'wid-lob-corporate-comms'),
              org('VENU-Corporate', 'wid-venue'),
            ],
          }],
          omitPurchaseOrderLineReference: true,
          resolveOrgWorktagKinds,
        });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(resolveOrgWorktagKinds).toHaveBeenCalledWith(expect.arrayContaining(['wid-lob-corporate-comms', 'Corporate_Communications']));
        const [line] = submittedLines(capturedRequest);
        expect(line.Purchase_Order_Line_Reference).toBeUndefined();
        expect(values(line.Worktags_Reference)).toEqual(expect.arrayContaining(['LOB-Communications', 'VENU-Corporate']));
        expect(values(line.Worktags_Reference)).not.toContain('Corporate_Communications');
        expect(values(line.Worktags_Reference).filter(value => value === 'CC-Communications')).toHaveLength(1);
      });

      it('lets the PO LOB replace a fallback LOB when only the cache knows the PO LOB', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, newInvoiceResponse);
        });
        process.env.FALLBACK_LOB_ID = 'LOB-Corporate';

        await submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Communications consulting',
            quantity: 1,
            unitCost: 1000,
            extendedAmount: 1000,
            costCenterId: 'CC-Communications',
            lineOfBusinessId: 'LOB-Corporate',
            poPassthroughWorktagsReference: [org('Corporate_Communications', 'wid-lob-corporate-comms')],
          }],
          resolveOrgWorktagKinds: async () => new Map([['wid-lob-corporate-comms', 'lob']]),
        });

        const [line] = submittedLines(capturedRequest);
        expect(values(line.Worktags_Reference)).toContain('Corporate_Communications');
        expect(values(line.Worktags_Reference)).not.toContain('LOB-Corporate');
      });

      it('keeps one event on each split row when the PO line and its splits carry different events (PO-414007)', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, newInvoiceResponse);
        });
        const lineEvent = org('2026-KPMG_Womens_PGA', 'wid-event-line');
        const splitEvent = org('2026-Womens_PGA_Championship', 'wid-event-split');
        const split = (costCenter: string) => ({
          extendedAmount: 100,
          worktagReference: [ref('Cost_Center_Reference_ID', costCenter, `wid-${costCenter}`), splitEvent],
        });
        const splits = [split('CC-Operations'), split('CC-Hospitality'), split('CC-Merchandise')];

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Gas - 2 pass',
            quantity: 1,
            unitCost: 300,
            extendedAmount: 300,
            fundId: 'FUND-Championships',
            purchaseOrderLineId: 'POL-1',
            poPassthroughWorktagsReference: [ref('Fund_ID', 'FUND-Championships', 'wid-fund'), lineEvent],
            supplierInvoiceSplitLineData: splits,
          }],
          resolveOrgWorktagKinds: async () => new Map([['wid-event-line', 'event'], ['wid-event-split', 'event']]),
        });

        expect(result.success).toBe(true);
        const [line] = submittedLines(capturedRequest);
        expect(line.Supplier_Invoice_Split_Line_Data).toHaveLength(3);
        for (const splitRow of line.Supplier_Invoice_Split_Line_Data) {
          const splitValues = values(splitRow.Worktag_Reference);
          expect(splitValues.filter(value => value.startsWith('2026-'))).toEqual(['2026-Womens_PGA_Championship']);
          expect(splitValues.filter(value => value.startsWith('CC-'))).toHaveLength(1);
        }
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('Dropped duplicate worktag types before submitting invoice (new invoice)'));
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'duplicateWorktags', label: 'kept one worktag per type (dropped 2026-KPMG_Womens_PGA)' }),
        ]));
      });

      it('logs PO line and split worktags, not the raw Get PO response, when loading a PO', async () => {
        const mockClient: any = mockSoapClient();
        mockClient.Get_Purchase_Orders = jest.fn((_request: any, callback: any) => {
          callback(null, {
            Response_Data: {
              Purchase_Order: {
                Purchase_Order_Data: {
                  Document_Number: 'PO-414007',
                  Service_Line_Data: {
                    Line_Number: 1,
                    Service_Order_Line_ID: 'POL-1',
                    Description: 'Gas - 2 pass',
                    Worktags_Reference: [ref('Fund_ID', 'FUND-Championships', 'wid-fund')],
                    Service_Purchase_Order_Line_Split_Data: [
                      { Extended_Amount: 100, Worktag_Reference: [ref('Cost_Center_Reference_ID', 'CC-Operations', 'wid-ops')] },
                    ],
                  },
                },
              },
            },
          });
        });

        const parsed = await loadPurchaseOrder(mockContext, 'PO-414007');

        expect(parsed?.documentNumber).toBe('PO-414007');
        expect(debug).toHaveBeenCalledWith(
          'PO PO-414007 line worktags: [{"line":"POL-1","worktags":["WID=wid-fund|Fund_ID=FUND-Championships"],"description":"Gas - 2 pass","splits":[["WID=wid-ops|Cost_Center_Reference_ID=CC-Operations"]],"splitQuantities":[null],"splitAmounts":[100]}]'
        );
        expect(debug).not.toHaveBeenCalledWith(expect.stringContaining('PO response for PO-414007'));
      });

      it('retries once without PO pass-through worktags, keeping PO split rows, on the duplicate worktag fault', async () => {
        const mockClient = mockSoapClient();
        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(duplicateWorktagFault, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, newInvoiceResponse);
          });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        const unknownOrg = org('VENU-Something', 'wid-unknown');

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Gas - 4 pass Flip',
            quantity: 2,
            unitCost: 150,
            extendedAmount: 300,
            costCenterId: 'CC-Operations',
            fundId: 'FUND-Championships',
            spendCategoryId: 'SC-Sponsorships',
            lineOfBusinessId: 'LOB-Championships',
            poPassthroughWorktagsReference: [unknownOrg],
            supplierInvoiceSplitLineData: [
              { extendedAmount: 150, worktagReference: [ref('Cost_Center_Reference_ID', 'CC-Operations', 'wid-ops')] },
              { extendedAmount: 150, worktagReference: [ref('Cost_Center_Reference_ID', 'CC-Hospitality', 'wid-hosp')] },
            ],
          }],
        });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        const [firstLine] = submittedLines(capturedRequests[0]);
        const [retryLine] = submittedLines(capturedRequests[1]);
        const splitValues = (line: any) => ([] as any[]).concat(line.Supplier_Invoice_Split_Line_Data ?? [])
          .map((split: any) => values(split.Worktag_Reference));
        expect(splitValues(firstLine)).toEqual([
          ['CC-Operations', 'VENU-Something'],
          ['CC-Hospitality', 'VENU-Something'],
        ]);
        expect(splitValues(retryLine)).toEqual([['CC-Operations'], ['CC-Hospitality']]);
        expect(values(retryLine.Worktags_Reference)).not.toContain('VENU-Something');
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
          expect.objectContaining({ field: 'poPassthroughWorktags', label: 'omitted PO pass-through worktags (kept PO split rows)' }),
        ]));
        expect(debug).toHaveBeenCalledWith(expect.stringContaining(
          'Submitted lines for invoice (new invoice) (attempt 1): [{"line":1,"worktags":'
        ));
        const submittedLineLogs = (debug as jest.Mock).mock.calls
          .map(([message]) => message)
          .filter((message): message is string => typeof message === 'string' && message.startsWith('Submitted lines for invoice'));
        expect(submittedLineLogs).toHaveLength(2);
        expect(submittedLineLogs[1]).toContain('(attempt 2)');
        for (const message of submittedLineLogs) {
          expect(message).toMatch(/"quantity":2,"unitCost":150,"extendedAmount":300\b/);
          expect(message).toContain('"splits":[[');
          expect(message).toContain('Cost_Center_Reference_ID=CC-Hospitality');
          expect(message).toContain('"spendCategory":"Spend_Category_ID=SC-Sponsorships"');
        }
      });

      describe('PO lines distributed by quantity', () => {
        const costCenter = (value: string, wid: string) => ({
          ID: [
            { $attributes: { type: 'WID' }, $value: wid },
            { $attributes: { type: 'Organization_Reference_ID' }, $value: value },
            { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: value },
          ],
        });
        const lob = (value: string, wid: string) => ({
          ID: [
            { $attributes: { type: 'WID' }, $value: wid },
            { $attributes: { type: 'Organization_Reference_ID' }, $value: value },
            { $attributes: { type: 'Custom_Organization_Reference_ID' }, $value: value },
          ],
        });
        const fund = ref('Fund_ID', 'FUND-General_Fund_Unrestricted', 'wid-fund');
        const execSplitTags = [lob('LOB-Executive', 'wid-lob-exec'), fund, costCenter('CC-Executive_Dept', 'wid-cc-exec')];
        const pdSplitTags = [lob('LOB-Partnership_Development', 'wid-lob-pd'), fund, costCenter('CC-Partnership_Development', 'wid-cc-pd')];
        const quantitySplits = [
          { quantity: 1, extendedAmount: 251.5, worktagReference: execSplitTags },
          { quantity: 1, extendedAmount: 251.5, worktagReference: pdSplitTags },
        ];
        const amountSplits = [
          { extendedAmount: 251.5, worktagReference: execSplitTags },
          { extendedAmount: 251.5, worktagReference: pdSplitTags },
        ];
        const quantityFault = {
          Validation_Fault: {
            Validation_Error: [{
              Message: "The distribution method for the provided purchase order line is 'Quantity,' but the sum of the line split quantities is 0. Modify the line splits or change the purchase order line reference.",
              Detail_Message: 'Parm Supplier Invoice Line Replacement Data Restricted by Supplier Invoice Line Replacement Data',
              Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]',
            }],
          },
        };
        const tagValues = (worktags: any[] | undefined) => ([] as any[]).concat(worktags ?? []).map((tag: any) =>
          ([] as any[]).concat(tag.ID ?? []).filter((id: any) => id.$attributes?.type !== 'WID').pop().$value
        );
        const splitRows = (line: any) => ([] as any[]).concat(line.Supplier_Invoice_Split_Line_Data ?? []);
        const stAndrewsLines = (splits: any[]) => [
          {
            lineOrder: 1,
            description: 'BAG, NAVY, 16X6X12, PGA, MATTE, EURO TOTE, P/100',
            quantity: 2,
            unitCost: 204,
            extendedAmount: 408,
            purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29655',
            poPassthroughWorktagsReference: [],
            supplierInvoiceSplitLineData: splits,
          },
          {
            lineOrder: 2,
            description: 'PLATE CHARGE',
            quantity: 1,
            unitCost: 95,
            extendedAmount: 95,
            purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29655',
            poPassthroughWorktagsReference: [],
            supplierInvoiceSplitLineData: splits,
          },
        ];

        it('submits St. Andrews PO-414594 with per-split quantities and the plate charge unlinked, in one attempt', async () => {
          const mockClient = mockSoapClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, newInvoiceResponse);
          });

          const result = await submitNewSupplierInvoiceForTest({ finalLines: stAndrewsLines(quantitySplits) });

          expect(result.success).toBe(true);
          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
          const [bags, plate] = submittedLines(capturedRequests[0]);

          expect(bags.Purchase_Order_Line_Reference).toBeDefined();
          expect(bags.Quantity).toBe(2);
          expect(bags.Worktags_Reference).toBeUndefined();
          expect(splitRows(bags).map((split: any) => ({
            Quantity: split.Quantity,
            Extended_Amount: split.Extended_Amount,
            worktags: tagValues(split.Worktag_Reference),
          }))).toEqual([
            { Quantity: 1, Extended_Amount: 204, worktags: ['LOB-Executive', 'FUND-General_Fund_Unrestricted', 'CC-Executive_Dept'] },
            { Quantity: 1, Extended_Amount: 204, worktags: ['LOB-Partnership_Development', 'FUND-General_Fund_Unrestricted', 'CC-Partnership_Development'] },
          ]);

          expect(plate.Purchase_Order_Line_Reference).toBeUndefined();
          expect(plate.Quantity).toBe(1);
          expect(plate.Worktags_Reference).toBeUndefined();
          expect(splitRows(plate).map((split: any) => ({
            Quantity: split.Quantity,
            Extended_Amount: split.Extended_Amount,
            worktags: tagValues(split.Worktag_Reference),
          }))).toEqual([
            { Quantity: undefined, Extended_Amount: 47.5, worktags: ['LOB-Executive', 'FUND-General_Fund_Unrestricted', 'CC-Executive_Dept'] },
            { Quantity: undefined, Extended_Amount: 47.5, worktags: ['LOB-Partnership_Development', 'FUND-General_Fund_Unrestricted', 'CC-Partnership_Development'] },
          ]);

          expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
            expect.objectContaining({ field: 'quantityPurchaseOrderLine', label: QUANTITY_PO_LINE_REFERENCE_LABEL }),
          ]));
          expect(formatPurchaseOrderLineFallbackNotes(result.appliedFallbacks, 'PO-414594'))
            .toContain('not linked to the PO line');
        });

        describe('non-split PO line with a Workday cost center ref (Organization_Reference_ID + Cost_Center_Reference_ID)', () => {
          const poCostCenter = costCenter('CC-Operations', 'wid-cc-ops');
          const cases: Array<[string, string, string[]]> = [
            ['matches the PO cost center', 'CC-Operations', ['CC-Operations']],
            ['differs from the PO cost center', 'CC-Email', ['CC-Email']],
          ];

          it.each(cases)('sends one cost center when the line cost center %s', async (_label, lineCostCenter, expected) => {
            const mockClient = mockSoapClient();
            const capturedRequests: any[] = [];
            mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
              capturedRequests.push(request);
              callback(null, newInvoiceResponse);
            });

            const result = await submitNewSupplierInvoiceForTest({
              finalLines: [{
                lineOrder: 1,
                description: 'Consulting',
                quantity: 1,
                unitCost: 100,
                extendedAmount: 100,
                costCenterId: lineCostCenter,
                purchaseOrderLineId: 'POL-1',
                poPassthroughWorktagsReference: [poCostCenter, fund],
              }],
            });

            expect(result.success).toBe(true);
            expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
            const [line] = submittedLines(capturedRequests[0]);
            const costCenters = ([] as any[]).concat(line.Worktags_Reference ?? []).filter((tag: any) =>
              ([] as any[]).concat(tag.ID).some((id: any) => id.$attributes?.type === 'Cost_Center_Reference_ID')
            );
            expect(tagValues(costCenters)).toEqual(expected);
            expect(tagValues(line.Worktags_Reference)).toContain('FUND-General_Fund_Unrestricted');
          });
        });

        it('keeps the PO link and sends no split quantities for a PO line split by amount', async () => {
          const mockClient = mockSoapClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, newInvoiceResponse);
          });

          const result = await submitNewSupplierInvoiceForTest({ finalLines: stAndrewsLines(amountSplits).slice(0, 1) });

          expect(result.success).toBe(true);
          const [line] = submittedLines(capturedRequests[0]);
          expect(line.Purchase_Order_Line_Reference).toBeDefined();
          expect(splitRows(line).map((split: any) => split.Quantity)).toEqual([undefined, undefined]);
          expect(splitRows(line).map((split: any) => split.Extended_Amount)).toEqual([204, 204]);
          expect(result.appliedFallbacks.map(fallback => fallback.field)).not.toContain('quantityPurchaseOrderLine');
        });

        it('keeps the link and quantities for a single invoice line on a quantity-split PO line', async () => {
          const mockClient = mockSoapClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, newInvoiceResponse);
          });

          const result = await submitNewSupplierInvoiceForTest({ finalLines: stAndrewsLines(quantitySplits).slice(0, 1) });

          expect(result.success).toBe(true);
          const [line] = submittedLines(capturedRequests[0]);
          expect(line.Purchase_Order_Line_Reference).toBeDefined();
          expect(splitRows(line).map((split: any) => split.Quantity)).toEqual([1, 1]);
          expect(result.appliedFallbacks.map(fallback => fallback.field)).not.toContain('quantityPurchaseOrderLine');
        });

        it('unlinks an amount-only line on a quantity-split PO line instead of sending zero split quantities', async () => {
          const mockClient = mockSoapClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
            capturedRequests.push(request);
            callback(null, newInvoiceResponse);
          });

          const result = await submitNewSupplierInvoiceForTest({
            invoiceLineQuantityDisplayed: false,
            finalLines: [{
              lineOrder: 1,
              description: 'Consulting',
              extendedAmount: 503,
              purchaseOrderLineId: 'POL-1',
              poPassthroughWorktagsReference: [],
              supplierInvoiceSplitLineData: quantitySplits,
            }],
          });

          expect(result.success).toBe(true);
          const [line] = submittedLines(capturedRequests[0]);
          expect(line.Purchase_Order_Line_Reference).toBeUndefined();
          expect(splitRows(line).map((split: any) => split.Extended_Amount)).toEqual([251.5, 251.5]);
          expect(splitRows(line).map((split: any) => split.Quantity)).toEqual([undefined, undefined]);
        });

        it('retries a zero-split-quantity fault by unlinking the PO line from split lines and coding by amount', async () => {
          const mockClient = mockSoapClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice
            .mockImplementationOnce((request: any, callback: any) => {
              capturedRequests.push(request);
              callback(quantityFault, null);
            })
            .mockImplementationOnce((request: any, callback: any) => {
              capturedRequests.push(request);
              callback(null, newInvoiceResponse);
            });
          const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');

          const result = await submitNewSupplierInvoiceForTest({
            finalLines: [{
              lineOrder: 1,
              description: 'Bags',
              quantity: 2,
              unitCost: 204,
              extendedAmount: 408,
              purchaseOrderLineId: 'POL-1',
              poPassthroughWorktagsReference: [],
              supplierInvoiceSplitLineData: amountSplits,
            }],
          });

          expect(result.success).toBe(true);
          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
          expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
          const [firstLine] = submittedLines(capturedRequests[0]);
          const [retryLine] = submittedLines(capturedRequests[1]);
          expect(firstLine.Purchase_Order_Line_Reference).toBeDefined();
          expect(retryLine.Purchase_Order_Line_Reference).toBeUndefined();
          expect(splitRows(retryLine).map((split: any) => tagValues(split.Worktag_Reference))).toEqual([
            ['LOB-Executive', 'FUND-General_Fund_Unrestricted', 'CC-Executive_Dept'],
            ['LOB-Partnership_Development', 'FUND-General_Fund_Unrestricted', 'CC-Partnership_Development'],
          ]);
          expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
            expect.objectContaining({ field: 'quantityPurchaseOrderLine', label: QUANTITY_PO_LINE_REFERENCE_LABEL }),
          ]));
        });

        it('does not retry a split-quantity fault when no line with splits links a PO line', async () => {
          const mockClient = mockSoapClient();
          mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
            callback(quantityFault, null);
          });

          await expect(submitNewSupplierInvoiceForTest({
            finalLines: [{
              lineOrder: 1,
              description: 'Consulting',
              quantity: 1,
              unitCost: 100,
              extendedAmount: 100,
              costCenterId: 'CC-Operations',
            }],
          })).rejects.toThrow('sum of the line split quantities is 0');

          expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        });

        describe('Semicolon 26-2177 on PO-414547 (totals a few cents off quantity x PO unit cost)', () => {
          const eventTags = (event: string, wid: string) => [
            lob('LOB-Member_Championships', 'wid-lob-mc'),
            ref('Organization_Reference_ID', event, wid),
            fund,
            costCenter('CC-Member_Championships', 'wid-cc-mc'),
          ];
          const assistants = eventTags('2026-Assistants_Champ', 'wid-assistants');
          const seniors = eventTags('2026_Sr_PGA_Pro_Champ', 'wid-seniors');
          const poLine = (id: string, description: string, quantity: number, unitCost: number, total: number, splits: any[]) => ({
            lineOrder: 0,
            description,
            quantity,
            unitCost: null,
            extendedAmount: total,
            purchaseOrderLineId: id,
            purchaseOrderLineQuantity: quantity,
            purchaseOrderLineUnitCost: unitCost,
            poPassthroughWorktagsReference: [],
            supplierInvoiceSplitLineData: splits,
          });
          const semicolonLines = () => [
            { ...poLine('ITEM_ORDER_LINE-3-29563', '47.5x72 & 47.5x95.5 Sintra Signs', 54, 238.68, 12888.71, [
              { quantity: 14, extendedAmount: 3341.52, worktagReference: assistants },
              { quantity: 40, extendedAmount: 9547.2, worktagReference: seniors },
            ]), lineOrder: 1 },
            { ...poLine('ITEM_ORDER_LINE-3-29564', '12x95.5 Alumacorr Footers', 12, 212.54, 2550.39, [
              { quantity: 6, extendedAmount: 1275.24, worktagReference: seniors },
              { quantity: 6, extendedAmount: 1275.24, worktagReference: assistants },
            ]), lineOrder: 2 },
            { ...poLine('ITEM_ORDER_LINE-3-29562', '5.75x12.25 Cut Vinyl HYP', 76, 10.72, 814.38, [
              { quantity: 36, extendedAmount: 385.92, worktagReference: assistants },
              { quantity: 40, extendedAmount: 428.8, worktagReference: seniors },
            ]), lineOrder: 3 },
          ];

          it('posts all three lines linked to their PO lines with the PO split quantities, in one attempt', async () => {
            const mockClient = mockSoapClient();
            const capturedRequests: any[] = [];
            mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
              capturedRequests.push(request);
              callback(null, newInvoiceResponse);
            });

            const result = await submitNewSupplierInvoiceForTest({
              finalLines: normalizeSupplierInvoiceLineAmounts(semicolonLines(), true),
              extractedAmountDue: '$20,213.48',
              extractedFreightAmount: '$3,960.00',
              extractedTaxAmount: '$0.00',
            });

            expect(result.success).toBe(true);
            expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
            const header = capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
            expect(header.Control_Amount_Total).toBe(20213.48);
            expect(header.Freight_Amount).toBe(3960);

            const lines = submittedLines(capturedRequests[0]);
            expect(lines.map((line: any) => ({
              id: line.Purchase_Order_Line_Reference?.ID?.[0]?.$value,
              quantity: line.Quantity,
              unitCost: line.Unit_Cost,
              amount: line.Extended_Amount,
            }))).toEqual([
              { id: 'ITEM_ORDER_LINE-3-29563', quantity: 54, unitCost: 238.679815, amount: 12888.71 },
              { id: 'ITEM_ORDER_LINE-3-29564', quantity: 12, unitCost: 212.5325, amount: 2550.39 },
              { id: 'ITEM_ORDER_LINE-3-29562', quantity: 76, unitCost: 10.715526, amount: 814.38 },
            ]);
            expect(lines.map((line: any) => splitRows(line).map((split: any) => split.Quantity))).toEqual([[14, 40], [6, 6], [36, 40]]);
            for (const line of lines) {
              const splitTotal = splitRows(line).reduce((sum: number, split: any) => sum + split.Extended_Amount, 0);
              expect(Math.round(splitTotal * 100)).toBe(Math.round(line.Extended_Amount * 100));
            }
            const lineTotal = lines.reduce((sum: number, line: any) => sum + line.Extended_Amount, 0);
            expect(Math.round((lineTotal + header.Freight_Amount) * 100)).toBe(2021348);
            expect(result.appliedFallbacks).not.toEqual(expect.arrayContaining([
              expect.objectContaining({ field: 'quantityPurchaseOrderLine' }),
            ]));
          });
        });

        describe('invalid ship-to address fault', () => {
          const shipToFault = (...positions: number[]) => ({
            Validation_Fault: {
              Validation_Error: positions.map(position => ({
                Message: 'The Provided Ship To Address is Invalid for this Supplier Invoice Document',
                Detail_Message: 'Parm Supplier Invoice Line Replacement Data Restricted by Supplier Invoice Line Replacement Data-The Provided Ship To Address is Invalid for this Supplier Invoice Document{+4}- on Supplier Invoice Line Replacement Data',
                Xpath: `/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[${position}]`,
              })),
            },
          });
          const shipToOf = (line: any) => line.Ship_To_Address_Reference?.ID?.[0]?.$value;
          const shipToLines = (shipTo: string | null) => [1, 2].map(lineOrder => ({
            lineOrder,
            description: `Line ${lineOrder}`,
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            shipToAddressId: shipTo,
          }));

          it('resends without ship-to on the lines the fault names, without calling the classifier', async () => {
            const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
            classifyWorkdayValidationField.mockClear();
            const mockClient = mockSoapClient();
            const capturedRequests: any[] = [];
            mockClient.Submit_Supplier_Invoice
              .mockImplementationOnce((request: any, callback: any) => {
                capturedRequests.push(request);
                callback(shipToFault(2), null);
              })
              .mockImplementationOnce((request: any, callback: any) => {
                capturedRequests.push(request);
                callback(null, newInvoiceResponse);
              });

            const result = await submitNewSupplierInvoiceForTest({ finalLines: shipToLines('ADDR-1') });

            expect(result.success).toBe(true);
            expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
            expect(submittedLines(capturedRequests[0]).map(shipToOf)).toEqual(['ADDR-1', 'ADDR-1']);
            expect(submittedLines(capturedRequests[1]).map(shipToOf)).toEqual(['ADDR-1', undefined]);
            expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
              expect.objectContaining({ field: 'shipToAddress', dueToValidationError: true }),
            ]));
          });

          it('resends every line without ship-to when the fault names no readable line', async () => {
            const mockClient = mockSoapClient();
            const capturedRequests: any[] = [];
            const unreadable = shipToFault(1);
            (unreadable.Validation_Fault.Validation_Error[0] as any).Xpath = '/wd:Submit_Supplier_Invoice_Request[1]';
            mockClient.Submit_Supplier_Invoice
              .mockImplementationOnce((request: any, callback: any) => {
                capturedRequests.push(request);
                callback(unreadable, null);
              })
              .mockImplementationOnce((request: any, callback: any) => {
                capturedRequests.push(request);
                callback(null, newInvoiceResponse);
              });

            await submitNewSupplierInvoiceForTest({ finalLines: shipToLines('ADDR-1') });

            expect(submittedLines(capturedRequests[1]).map(shipToOf)).toEqual([undefined, undefined]);
          });

          it('does not retry when no submitted line carries a ship-to', async () => {
            const mockClient = mockSoapClient();
            mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
              callback(shipToFault(1), null);
            });

            await expect(submitNewSupplierInvoiceForTest({ finalLines: shipToLines(null) }))
              .rejects.toThrow('Ship To Address is Invalid');
            expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
          });

          it('fails after one ship-to retry when Workday still rejects it', async () => {
            const mockClient = mockSoapClient();
            mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
              callback(shipToFault(1, 2), null);
            });

            await expect(submitNewSupplierInvoiceForTest({ finalLines: shipToLines('ADDR-1') }))
              .rejects.toThrow('Ship To Address is Invalid');
            expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
          });

          describe('stand-in ship-to on PO-linked lines (fictional)', () => {
            const STAND_IN_ENV = 'WORKDAY_SHIP_TO_STANDIN_BY_COMPANY';
            const poLines = (shipTo: string | null) => [
              { lineOrder: 1, description: 'Staging rental', quantity: 1, unitCost: 100, extendedAmount: 100, purchaseOrderLineId: 'POL-1', shipToAddressId: shipTo },
              { lineOrder: 2, description: 'Cable package', quantity: 1, unitCost: 50, extendedAmount: 50, purchaseOrderLineId: 'POL-1', shipToAddressId: shipTo },
              { lineOrder: 3, description: 'Discount', quantity: 0, unitCost: -20, extendedAmount: -20, shipToAddressId: shipTo },
            ];
            const linkOf = (line: any) => line.Purchase_Order_Line_Reference?.ID?.[0]?.$value;
            const recentInvoice = (...addressIds: string[]) => ({
              Supplier_Invoice_Data: [{
                Invoice_Line_Replacement_Data: addressIds.map(id => ({ Ship_To_Address_Reference: { ID: [{ $attributes: { type: 'Address_ID' }, $value: id }] } })),
              }],
            });

            beforeEach(() => {
              resetShipToStandInCache();
              delete process.env[STAND_IN_ENV];
            });
            afterEach(() => {
              delete process.env[STAND_IN_ENV];
              delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
              delete process.env.FALLBACK_PAYMENT_TERMS_ID;
            });

            const captureSubmits = (mockClient: any, outcomes: any[]) => {
              const capturedRequests: any[] = [];
              for (const outcome of outcomes) {
                mockClient.Submit_Supplier_Invoice.mockImplementationOnce((request: any, callback: any) => {
                  capturedRequests.push(request);
                  callback(outcome === 'ok' ? null : outcome, outcome === 'ok' ? newInvoiceResponse : null);
                });
              }
              return capturedRequests;
            };

            it('sends the configured stand-in on the PO-linked lines, keeps the PO link, and drops the unlinked line ship-to', async () => {
              process.env[STAND_IN_ENV] = `${mockCompanyID}=ADDR-STANDARD`;
              const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
              classifyWorkdayValidationField.mockClear();
              const mockClient = mockSoapClient();
              const requests = captureSubmits(mockClient, [shipToFault(1, 2, 3), 'ok']);

              const buildNotes = jest.fn((fallbacks: any[]) => `Notes${formatShipToStandInNotes(fallbacks, 'PO-000001')}`);
              const result = await submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO'), buildNotes });

              expect(result.success).toBe(true);
              expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
              expect(submittedLines(requests[0]).map(shipToOf)).toEqual(['ADDR-PO', 'ADDR-PO', 'ADDR-PO']);
              const retried = submittedLines(requests[1]);
              expect(retried.map(shipToOf)).toEqual(['ADDR-STANDARD', 'ADDR-STANDARD', undefined]);
              expect(retried.map(linkOf)).toEqual(['POL-1', 'POL-1', undefined]);
              expect(mockClient.Get_Supplier_Invoices.mock.calls.some(([request]: any[]) => request.Get_Supplier_Invoices_Request.Request_Criteria)).toBe(false);
              const standIn = result.appliedFallbacks.find((fallback: any) => fallback.shipToStandIn);
              expect(standIn).toMatchObject({
                field: 'shipToAddress',
                dueToValidationError: true,
                shipToStandIn: { addressId: 'ADDR-STANDARD', source: 'config', rejectedAddressIds: ['ADDR-PO'], lineCount: 2 },
              });
              expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
                expect.objectContaining({ field: 'shipToAddress', label: expect.stringContaining('omitted line ship-to address') }),
              ]));
              const memo = buildNotes.mock.results[buildNotes.mock.results.length - 1].value as string;
              expect(memo).toContain("Ship-to stand-in: Workday rejected PO-000001's ship-to address (ADDR-PO)");
              expect(memo).toContain('2 PO-linked invoice lines still reference the PO lines');
              expect(memo).toContain('temporary stand-in ship-to address, ADDR-STANDARD');
              expect(memo).toContain('change order');
            });

            it('learns the stand-in from the company\'s recent invoices when none is configured', async () => {
              const mockClient = mockSoapClient();
              mockClient.Get_Supplier_Invoices.mockImplementation((request: any, callback: any) => {
                expect(request.Get_Supplier_Invoices_Request.Request_Criteria.Company_Reference[0].ID[0].$value).toBe(mockCompanyID);
                callback(null, {
                  Response_Results: { Total_Pages: 1 },
                  Response_Data: {
                    Supplier_Invoice: [
                      recentInvoice('ADDR-USUAL'),
                      recentInvoice('ADDR-USUAL', 'ADDR-OTHER'),
                      recentInvoice('ADDR-USUAL'),
                      recentInvoice('ADDR-USUAL'),
                      recentInvoice('ADDR-OTHER'),
                      { Supplier_Invoice_Data: [{ Invoice_Cancel_Reason_Reference: { ID: [] }, Invoice_Line_Replacement_Data: [{ Ship_To_Address_Reference: { ID: [{ $attributes: { type: 'Address_ID' }, $value: 'ADDR-CANCELED' }] } }] }] },
                    ],
                  },
                });
              });
              const requests = captureSubmits(mockClient, [shipToFault(1, 2), 'ok']);

              const result = await submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO').slice(0, 2) });

              expect(result.success).toBe(true);
              expect(submittedLines(requests[1]).map(shipToOf)).toEqual(['ADDR-USUAL', 'ADDR-USUAL']);
              expect(result.appliedFallbacks.find((fallback: any) => fallback.shipToStandIn)).toMatchObject({
                shipToStandIn: { addressId: 'ADDR-USUAL', source: 'workday' },
              });
            });

            it('never uses the rejected address as the stand-in', async () => {
              process.env[STAND_IN_ENV] = `${mockCompanyID}=ADDR-PO`;
              const mockClient = mockSoapClient();
              captureSubmits(mockClient, [shipToFault(1, 2), shipToFault(1, 2)]);

              await expect(submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO').slice(0, 2) }))
                .rejects.toThrow('needs a change order');
              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
            });

            it('fails with the change-order message when Workday rejects the stand-in too', async () => {
              process.env[STAND_IN_ENV] = `${mockCompanyID}=ADDR-STANDARD`;
              const mockClient = mockSoapClient();
              mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
                callback(shipToFault(1, 2), null);
              });

              const failure = await submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO').slice(0, 2) }).catch((error: Error) => error);

              expect(failure).toBeInstanceOf(Error);
              expect((failure as Error).message).toContain('(ADDR-PO) and the stand-in ship-to address ADDR-STANDARD as well');
              expect((failure as Error).message).toContain("The PO's ship-to address needs a change order");
              expect((failure as Error).message).toContain('No invoice was created');
              expect((failure as Error).message).toContain('The Provided Ship To Address is Invalid');
              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
            });

            it('runs the omit retry and then fails with the change-order message when no stand-in resolves', async () => {
              const mockClient = mockSoapClient();
              const requests = captureSubmits(mockClient, [shipToFault(1, 2), shipToFault(1, 2)]);

              const failure = await submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO').slice(0, 2) }).catch((error: Error) => error);

              expect((failure as Error).message).toContain('no stand-in ship-to address could be found for this company (WORKDAY_SHIP_TO_STANDIN_BY_COMPANY has no entry for it');
              expect((failure as Error).message).toContain('needs a change order');
              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
              expect(submittedLines(requests[1]).map(shipToOf)).toEqual([undefined, undefined]);
            });

            it('keeps Workday\'s text when the attempts ran out before a ship-to retry', async () => {
              process.env[STAND_IN_ENV] = `${mockCompanyID}=ADDR-STANDARD`;
              process.env.FALLBACK_PAYMENT_TERMS_ID = 'fallback-payment-terms-id';
              const mockClient = mockSoapClient();
              const faultWith = (message: string) => Object.assign(new Error(message), {
                detail: { Validation_Fault: { Validation_Error: { Message: message } } },
              });
              captureSubmits(mockClient, [
                faultWith('Due Date must not be earlier than Invoice Date.'),
                faultWith('Payment Terms NET_99 are not valid for this supplier.'),
                shipToFault(1, 2),
              ]);

              const failure = await submitNewSupplierInvoiceForTest({
                invoiceDate: '2026-10-10', dueDate: '2026-11-11', paymentTermsId: 'NET_99', finalLines: poLines('ADDR-PO').slice(0, 2),
              }).catch((error: Error) => error);

              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(3);
              expect((failure as Error).message).toContain('The Provided Ship To Address is Invalid');
              expect((failure as Error).message).not.toContain('change order');
              expect((failure as Error).message).not.toContain('stand-in');
            });

            it('does not count the agent\'s own stand-in invoices when learning the address', async () => {
              const mockClient = mockSoapClient();
              const standInInvoice = (id: string, asList: boolean) => {
                const info = { Work_Queue_Notes: 'FINANCE AGENT:\n\nShip-to stand-in: Workday rejected the purchase order\'s ship-to' };
                return {
                  Supplier_Invoice_Data: [{
                    Work_Queue_Information_Data: asList ? [info] : info,
                    Invoice_Line_Replacement_Data: [{ Ship_To_Address_Reference: { ID: [{ $attributes: { type: 'Address_ID' }, $value: id }] } }],
                  }],
                };
              };
              mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
                callback(null, {
                  Response_Results: { Total_Pages: 1 },
                  Response_Data: {
                    Supplier_Invoice: [recentInvoice('ADDR-USUAL'), recentInvoice('ADDR-USUAL'), standInInvoice('ADDR-USUAL', false), standInInvoice('ADDR-USUAL', true), standInInvoice('ADDR-USUAL', true)],
                  },
                });
              });
              captureSubmits(mockClient, [shipToFault(1), shipToFault(1)]);

              await expect(submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO').slice(0, 1) }))
                .rejects.toThrow('needs a change order');
              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
            });

            it('treats a failed recent-invoice lookup as no stand-in', async () => {
              const mockClient = mockSoapClient();
              mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => callback(new Error('lookup unavailable'), null));
              captureSubmits(mockClient, [shipToFault(1), shipToFault(1)]);

              await expect(submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO').slice(0, 1) }))
                .rejects.toThrow('needs a change order');
              expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
            });

            it('does not use a stand-in when the fault names only unlinked lines', async () => {
              process.env[STAND_IN_ENV] = `${mockCompanyID}=ADDR-STANDARD`;
              const mockClient = mockSoapClient();
              const requests = captureSubmits(mockClient, [shipToFault(3), 'ok']);

              const result = await submitNewSupplierInvoiceForTest({ finalLines: poLines('ADDR-PO') });

              expect(submittedLines(requests[1]).map(shipToOf)).toEqual(['ADDR-PO', 'ADDR-PO', undefined]);
              expect(result.appliedFallbacks.some((fallback: any) => fallback.shipToStandIn)).toBe(false);
              expect(result.appliedFallbacks).toEqual(expect.arrayContaining([
                expect.objectContaining({ field: 'shipToAddress', label: expect.stringContaining('omitted line ship-to address') }),
              ]));
            });

            it('sends the stand-in when a PO-linked line the fault named carried no ship-to', async () => {
              process.env[STAND_IN_ENV] = `${mockCompanyID}=ADDR-STANDARD`;
              const mockClient = mockSoapClient();
              const requests = captureSubmits(mockClient, [shipToFault(1, 2), 'ok']);

              await submitNewSupplierInvoiceForTest({ finalLines: poLines(null).slice(0, 2) });

              expect(submittedLines(requests[1]).map(shipToOf)).toEqual(['ADDR-STANDARD', 'ADDR-STANDARD']);
            });

            it('matches the configured company by Company_Reference_ID and accepts a JSON map', async () => {
              process.env[STAND_IN_ENV] = JSON.stringify({ 'CO-FICTIONAL': 'ADDR-JSON' });
              const mockClient = mockSoapClient();
              const requests = captureSubmits(mockClient, [shipToFault(1), 'ok']);

              await submitNewSupplierInvoiceForTest({ companyWID: 'co-fictional', companyReferenceType: 'Company_Reference_ID', finalLines: poLines('ADDR-PO').slice(0, 1) });

              expect(submittedLines(requests[1]).map(shipToOf)).toEqual(['ADDR-JSON']);
            });
          });
        });

        it('keeps split quantities when the duplicate worktag retry omits PO pass-through worktags', async () => {
          const mockClient = mockSoapClient();
          const capturedRequests: any[] = [];
          mockClient.Submit_Supplier_Invoice
            .mockImplementationOnce((request: any, callback: any) => {
              capturedRequests.push(request);
              callback(duplicateWorktagFault, null);
            })
            .mockImplementationOnce((request: any, callback: any) => {
              capturedRequests.push(request);
              callback(null, newInvoiceResponse);
            });

          const result = await submitNewSupplierInvoiceForTest({
            finalLines: [{
              lineOrder: 1,
              description: 'Bags',
              quantity: 2,
              unitCost: 204,
              extendedAmount: 408,
              purchaseOrderLineId: 'POL-1',
              poPassthroughWorktagsReference: [org('VENU-Something', 'wid-unknown')],
              supplierInvoiceSplitLineData: quantitySplits,
            }],
          });

          expect(result.success).toBe(true);
          const [retryLine] = submittedLines(capturedRequests[1]);
          expect(retryLine.Purchase_Order_Line_Reference).toBeDefined();
          expect(splitRows(retryLine).map((split: any) => split.Quantity)).toEqual([1, 1]);
        });
      });

      it('fails without a classifier or fallback cost center retry when no PO pass-through worktags remain', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(duplicateWorktagFault, null);
        });
        process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');

        await expect(submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Consulting',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            costCenterId: 'CC-Operations',
          }],
        })).rejects.toThrow('Only one worktag for each type is allowed for each document line.');

        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });

      it('still submits when the organization kind lookup fails', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(null, newInvoiceResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({
          finalLines: [{
            lineOrder: 1,
            description: 'Consulting',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            poPassthroughWorktagsReference: [org('VENU-Corporate', 'wid-venue')],
          }],
          resolveOrgWorktagKinds: jest.fn().mockRejectedValue(new Error('db down')),
        });

        expect(result.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      });
    });

    describe('Zendesk URL additional field', () => {
      const conversationUrl = 'https://app.intercom.com/a/inbox/c722leqk/inbox/conversation/1234567890';
      const newInvoiceResponse = { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } };

      it('sets Additional_Fields_Data_Reference to the Intercom conversation URL', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, newInvoiceResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({ conversationUrl });

        expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Additional_Fields_Data_Reference).toEqual([{
          Configurable_Attribute_Reference: { ID: [{ $attributes: { type: 'Configurable_Attribute_ID' }, $value: ZENDESK_URL_ATTRIBUTE_ID }] },
          Attribute_Value: conversationUrl,
        }]);
        expect(result.appliedFallbacks).not.toEqual(
          expect.arrayContaining([expect.objectContaining({ field: 'conversationUrl' })])
        );
      });

      it('omits Additional_Fields_Data_Reference without a conversation URL', async () => {
        const mockClient = mockSoapClient();
        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, newInvoiceResponse);
        });

        await submitNewSupplierInvoiceForTest();

        expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Additional_Fields_Data_Reference).toBeUndefined();
      });

      it('retries once without the field when Workday rejects the configurable attribute', async () => {
        const mockClient = mockSoapClient();
        const attributeFault = Object.assign(new Error('Validation error occurred.'), {
          detail: {
            Validation_Fault: {
              Validation_Error: {
                Message: `Invalid ID value. '${ZENDESK_URL_ATTRIBUTE_ID}' is not a valid ID value for type = 'Configurable_Attribute_ID'`,
                Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Additional_Fields_Data_Reference[1]/wd:Configurable_Attribute_Reference[1]',
              },
            },
          },
        });
        const capturedRequests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequests.push(request);
          if (capturedRequests.length === 1) {
            callback(attributeFault, null);
            return;
          }
          callback(null, newInvoiceResponse);
        });

        const result = await submitNewSupplierInvoiceForTest({ conversationUrl });

        expect(result.success).toBe(true);
        expect(capturedRequests).toHaveLength(2);
        expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Additional_Fields_Data_Reference).toBeDefined();
        expect(capturedRequests[1].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Additional_Fields_Data_Reference).toBeUndefined();
        expect(result.appliedFallbacks).toEqual(
          expect.arrayContaining([expect.objectContaining({ field: 'conversationUrl', label: 'omitted Intercom URL field' })])
        );
      });

      it('does not retry the field omission a second time', async () => {
        const mockClient = mockSoapClient();
        const attributeFault = Object.assign(new Error('Validation error occurred.'), {
          detail: {
            Validation_Fault: {
              Validation_Error: {
                Message: 'The configurable attribute is not part of the configurable attribute template for this company.',
              },
            },
          },
        });
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(attributeFault, null);
        });

        await expect(submitNewSupplierInvoiceForTest({ conversationUrl })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
      });
    });

    it('omits invoiceNumber when Get Invoice_Number fails after create', async () => {
      const mockClient = mockSoapClient();
      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Supplier_Invoice_Reference: {
            ID: [
              { $attributes: { type: 'WID' }, $value: 'new-invoice-wid' },
              { $attributes: { type: 'Supplier_Invoice_Reference_ID' }, $value: 'SUPPLIER_INVOICE-3-464375' },
            ]
          }
        });
      });
      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(new Error('Get_Supplier_Invoices failed'), null);
      });

      const result = await submitNewSupplierInvoiceForTest();

      expect(result.success).toBe(true);
      expect(result.invoiceWID).toBe('new-invoice-wid');
      expect(result.invoiceNumber).toBeUndefined();
    });

    it('should embed the attachment as Attachment_Data on the request', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        mockClient.lastRequestHeaders = {
          'Content-Type': 'text/xml; charset=utf-8',
          Authorization: 'Bearer secret-access-token',
        };
        mockClient.lastRequest =
          '<soap:Envelope><soap:Header><wd:Workday_Common_Header/></soap:Header><soap:Body><wd:File_Content>base64-secret</wd:File_Content></soap:Body></soap:Envelope>';
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest();

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Attachment_Data).toEqual([{
        $attributes: { Content_Type: 'application/pdf', Filename: 'invoice.pdf' },
        File_Content: 'ZmFrZS1wZGYtY29udGVudA=='
      }]);
      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Received_Date).toBeUndefined();
      expect(debug).toHaveBeenCalledWith(
        'Submit_Supplier_Invoice outbound HTTP headers (attachment present)',
        {
          'Content-Type': 'text/xml; charset=utf-8',
          Authorization: 'Bearer <redacted>',
        }
      );
      expect(debug).toHaveBeenCalledWith(
        'Submit_Supplier_Invoice SOAP envelope Header (attachment present)',
        '<soap:Header><wd:Workday_Common_Header/></soap:Header>'
      );
      expect(JSON.stringify(jest.mocked(debug).mock.calls)).not.toContain('secret-access-token');
      expect(JSON.stringify(jest.mocked(debug).mock.calls)).not.toContain('base64-secret');
    });

    it('sends Attachment_Data in reverse so Workday shows the vendor PDF first and the transcript last', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({
        attachments: [
          { fileName: 'invoice.pdf', contentType: 'application/pdf', base64Content: 'aW52b2ljZQ==' },
          { fileName: 'packing-slip.pdf', contentType: 'application/pdf', base64Content: 'cGFja2luZw==' },
          {
            fileName: 'pga_corp_accounts_payable_2026_09_21_215476033237026.pdf',
            contentType: 'application/pdf',
            base64Content: 'dHJhbnNjcmlwdA==',
          },
        ],
      });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Attachment_Data).toEqual([
        {
          $attributes: {
            Content_Type: 'application/pdf',
            Filename: 'pga_corp_accounts_payable_2026_09_21_215476033237026.pdf',
          },
          File_Content: 'dHJhbnNjcmlwdA==',
        },
        {
          $attributes: { Content_Type: 'application/pdf', Filename: 'packing-slip.pdf' },
          File_Content: 'cGFja2luZw==',
        },
        {
          $attributes: { Content_Type: 'application/pdf', Filename: 'invoice.pdf' },
          File_Content: 'aW52b2ljZQ==',
        },
      ]);
    });

    it('sets Invoice_Received_Date when invoiceReceivedDate is provided', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({ invoiceReceivedDate: '2024-01-01' });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Received_Date).toBe('2024-01-01');
    });

    it('should set Currency_Reference when currencyWID is provided', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({ currencyWID: 'USD-WID' });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Currency_Reference).toEqual({
        ID: [{ $attributes: { type: 'Currency_ID' }, $value: 'USD-WID' }]
      });
    });

    it('should default Currency_Reference to USD when currencyWID is not provided', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest();

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Currency_Reference).toEqual({
        ID: [{ $attributes: { type: 'Currency_ID' }, $value: 'USD' }]
      });
    });

    it('should build Company_Reference with a non-WID reference type (e.g. Company_Reference_ID for Default_OCR_Company)', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({ companyWID: 'Default_OCR_Company', companyReferenceType: 'Company_Reference_ID' });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Company_Reference).toEqual({
        ID: [{ $attributes: { type: 'Company_Reference_ID' }, $value: 'Default_OCR_Company' }]
      });
    });

    it('should include Invoice_Line_Replacement_Data built from finalLines', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest();

      const lines = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        Line_Order: 1,
        Item_Description: 'Test line',
        Quantity: 1
      });
    });

    it('should omit shipping/freight/handling finalLines from Invoice_Line_Replacement_Data and set Freight_Amount on create', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({
        extractedFreightAmount: '$15.00',
        finalLines: [
          { lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 },
          { lineOrder: 2, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
        ]
      });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe(15);
      expect(data.Invoice_Line_Replacement_Data).toHaveLength(1);
      expect(data.Invoice_Line_Replacement_Data[0].Item_Description).toBe('Consulting Services');
      expect(data.Invoice_Line_Replacement_Data[0].Line_Order).toBe(1);
    });

    it('should omit Invoice_Line_Replacement_Data on freight-only create so freight is not re-included as a line', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({
        extractedFreightAmount: '$15.00',
        finalLines: [
          { lineOrder: 1, description: 'Ground Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 },
        ]
      });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe(15);
      expect(data.Invoice_Line_Replacement_Data).toBeUndefined();
    });

    it('should omit Invoice_Line_Replacement_Data on create when the only finalLine is a single freight SOAP object', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      await submitNewSupplierInvoiceForTest({
        extractedFreightAmount: '$15.00',
        finalLines: {
          lineOrder: 1,
          description: 'Ground Shipping',
          quantity: 1,
          unitCost: 15,
          extendedAmount: 15,
        } as any,
      });

      const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      expect(data.Freight_Amount).toBe(15);
      expect(data.Invoice_Line_Replacement_Data).toBeUndefined();
    });

    describe('header freight already on a line', () => {
      const captureCreate = () => {
        const mockClient = mockSoapClient();
        const captured: { request?: any } = {};
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          captured.request = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });
        return () => captured.request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
      };

      it('submits the SUPIN-465729 carrier row as a coded line with no Freight_Amount when freightAsLines is set', async () => {
        const getData = captureCreate();

        await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$4,595.00',
          freightAsLines: true,
          invoiceLineQuantityDisplayed: false,
          finalLines: [
            { lineOrder: 1, description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', quantity: 0, unitCost: 0, extendedAmount: 4595, spendCategoryId: 'SC-Freight' },
          ],
        });

        const data = getData();
        expect(data.Control_Amount_Total).toBe(4595);
        expect(data).not.toHaveProperty('Freight_Amount');
        expect(data.Invoice_Line_Replacement_Data).toEqual([
          expect.objectContaining({
            Item_Description: 'FRN52118A - Freight Charge - 42,000.00 Pounds',
            Quantity: 0,
            Unit_Cost: 0,
            Extended_Amount: 4595,
            Spend_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-Freight' }] },
          })
        ]);
      });

      it('drops a final tax line that repeats header tax and reports it for the amount check', async () => {
        const getData = captureCreate();
        const buildNotes = jest.fn().mockReturnValue('');

        const result = await submitNewSupplierInvoiceForTest({
          buildNotes,
          extractedAmountDue: '$106.00',
          extractedTaxAmount: '$6.00',
          finalLines: [
            { lineOrder: 1, description: 'Consulting Services', quantity: 1, unitCost: 100, extendedAmount: 100 },
            { lineOrder: 2, description: 'Sales Tax', quantity: 1, unitCost: 6, extendedAmount: 6 },
          ],
        });

        const data = getData();
        expect(data.Tax_Amount).toBe(6);
        expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Consulting Services']);
        const removal = {
          field: 'chargeReconciliation',
          label: 'Removed invoice line "Sales Tax" ($6.00): that amount is already on the header Tax_Amount.',
        };
        expect(buildNotes).toHaveBeenCalledWith(expect.arrayContaining([removal]), []);
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([removal]));
      });

      it('submits a freight row as the line with no raw unparseable Freight_Amount', async () => {
        const getData = captureCreate();

        await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$15.00',
          extractedFreightAmount: 'n/a',
          freightAsLines: true,
          finalLines: [{ lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 }],
        });

        const data = getData();
        expect(data).not.toHaveProperty('Freight_Amount');
        expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Shipping']);
      });

      it('does not claim a header-freight fallback when the header freight is zero', async () => {
        captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$0.00',
          extractedFreightAmount: '$0.00',
          freightAsLines: true,
          finalLines: [],
        });

        expect(result.appliedFallbacks.filter((f: { field: string }) => f.field === 'chargeReconciliation')).toEqual([]);
      });

      it('does not claim a header-freight fallback when no freight amount is sent', async () => {
        captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$15.00',
          freightAsLines: true,
          finalLines: [],
        });

        const amountChecks = result.appliedFallbacks.filter((f: { field: string }) => f.field === 'chargeReconciliation');
        expect(amountChecks.map((f: { label: string }) => f.label)).toEqual([
          'Lines $0.00 + freight $0.00 + tax $0.00 = $0.00, but the amount due is $15.00. Review lines and header charges.',
        ]);
      });

      it('puts freight on the header when freightAsLines lines do not add up to the amount due', async () => {
        const getData = captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$115.00',
          extractedFreightAmount: '$15.00',
          freightAsLines: true,
          finalLines: [{ lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 }],
        });

        const data = getData();
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data).toBeUndefined();
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
          field: 'chargeReconciliation',
          label: 'Freight could not be submitted as the invoice line after merge, so it was submitted as header Freight_Amount.',
        }]));
      });

      it('falls back to header freight when freightAsLines is set but no line survived merge', async () => {
        const getData = captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$4,595.00',
          extractedFreightAmount: '$4,595.00',
          freightAsLines: true,
          finalLines: [],
        });

        expect(getData().Freight_Amount).toBe(4595);
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
          field: 'chargeReconciliation',
          label: 'Freight could not be submitted as the invoice line after merge, so it was submitted as header Freight_Amount.',
        }]));
      });

      it('reports header freight that exceeds the amount due when no lines are submitted', async () => {
        const getData = captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$40.00',
          extractedFreightAmount: '$50.00',
          finalLines: [],
        });

        expect(getData().Invoice_Line_Replacement_Data).toBeUndefined();
        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
          field: 'chargeReconciliation',
          label: 'Lines $0.00 + freight $50.00 + tax $0.00 = $50.00, but the amount due is $40.00. Review lines and header charges.',
        }]));
      });

      it('does not flag an extracted credit, whose amount due and final lines are both parsed unsigned', async () => {
        captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '-$110.00',
          finalLines: [
            { lineOrder: 1, description: 'Returned widgets', quantity: 1, unitCost: 100, extendedAmount: 100 },
            { lineOrder: 2, description: 'Restocking credit', quantity: 1, unitCost: 10, extendedAmount: 10 },
          ],
        });

        expect(result.appliedFallbacks.filter((f: { field: string }) => f.field === 'chargeReconciliation')).toEqual([]);
      });

      it('reports submitted lines + freight + tax that do not equal the amount due', async () => {
        captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$100.00',
          extractedFreightAmount: '$15.00',
          finalLines: [{ lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 100, extendedAmount: 100 }],
        });

        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
          field: 'chargeReconciliation',
          label: 'Lines $100.00 + freight $15.00 + tax $0.00 = $115.00, but the amount due is $100.00. Review lines and header charges.',
        }]));
      });

      it('keeps the mismatch and points it at the unitemized supplier summary amount when that is the whole difference', async () => {
        captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$115.00',
          extractedFreightAmount: '$15.00',
          unitemizedSummaryCents: 1500,
          finalLines: [{ lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 85, extendedAmount: 85 }],
        });

        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
          field: 'chargeReconciliation',
          label: 'Lines $85.00 + freight $15.00 + tax $0.00 = $100.00, but the amount due is $115.00. '
            + 'The $15.00 difference is the unitemized amount in the supplier\'s summary (see Supplier summary review); confirm it with the supplier before approving.',
        }]));
      });

      it('keeps the generic sentence when the unitemized amount is not the difference', async () => {
        captureCreate();

        const result = await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$115.00',
          extractedFreightAmount: '$15.00',
          unitemizedSummaryCents: 1000,
          finalLines: [{ lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 85, extendedAmount: 85 }],
        });

        expect(result.appliedFallbacks).toEqual(expect.arrayContaining([{
          field: 'chargeReconciliation',
          label: 'Lines $85.00 + freight $15.00 + tax $0.00 = $100.00, but the amount due is $115.00. Review lines and header charges.',
        }]));
      });

      it('keeps header-only freight and every line when the totals already reconcile', async () => {
        const getData = captureCreate();

        await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$115.00',
          extractedFreightAmount: '$15.00',
          finalLines: [
            { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 100, extendedAmount: 100 },
          ],
        });

        const data = getData();
        expect(data.Freight_Amount).toBe(15);
        expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Widgets']);
      });

      it('leaves goods lines alone when the extra amount cannot be tied to freight', async () => {
        const getData = captureCreate();

        await submitNewSupplierInvoiceForTest({
          extractedAmountDue: '$4,695.00',
          extractedFreightAmount: '$4,595.00',
          finalLines: [
            { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 4595, extendedAmount: 4595 },
            { lineOrder: 2, description: 'Gadgets', quantity: 1, unitCost: 100, extendedAmount: 100 },
          ],
        });

        const data = getData();
        expect(data.Freight_Amount).toBe(4595);
        expect(data.Invoice_Line_Replacement_Data.map((l: any) => l.Item_Description)).toEqual(['Widgets', 'Gadgets']);
      });
    });

    it('includes PO passthrough worktags and split line data on create submit', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      const makeWorktag = (type: string, value: string) => ({
        ID: [
          { $attributes: { type: 'WID' }, $value: `wid-${value}` },
          { $attributes: { type }, $value: value },
        ],
      });
      const fundPassthrough = makeWorktag('Fund_ID', 'FUND-PO');
      const ccSplit = makeWorktag('Cost_Center_Reference_ID', 'CC-SPLIT');
      const venue = makeWorktag('Custom_Worktag_01_ID', 'VENUE-A');

      await submitNewSupplierInvoiceForTest({
        finalLines: [{
          lineOrder: 1,
          description: 'PO matched line',
          quantity: 1,
          unitCost: 100,
          extendedAmount: 100,
          fundId: 'FUND-INV',
          costCenterId: 'CC-INV',
          poPassthroughWorktagsReference: [fundPassthrough, ccSplit, venue],
          supplierInvoiceSplitLineData: [
            { extendedAmount: 60, worktagReference: [fundPassthrough, ccSplit] },
            { extendedAmount: 40, worktagReference: [fundPassthrough, ccSplit] },
          ],
        }],
      });

      const line = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
      expect(line.Supplier_Invoice_Split_Line_Data).toHaveLength(2);
      expect(line.Supplier_Invoice_Split_Line_Data[0].Extended_Amount).toBe(60);
      expect(line.Supplier_Invoice_Split_Line_Data[1].Extended_Amount).toBe(40);
      expect(line.Supplier_Invoice_Split_Line_Data[0].Quantity).toBeUndefined();
      const worktagValues = (line.Worktags_Reference ?? []).flatMap((tag: any) =>
        ([] as any[]).concat(tag.ID ?? [])
          .filter((id: any) => id.$attributes?.type !== 'WID')
          .map((id: any) => `${id.$attributes.type}:${id.$value}`)
      );
      expect(worktagValues).toContain('Custom_Worktag_01_ID:VENUE-A');
      expect(worktagValues).not.toContain('Fund_ID:FUND-INV');
      expect(worktagValues).not.toContain('Cost_Center_Reference_ID:CC-INV');
      expect(worktagValues).not.toContain('Fund_ID:FUND-PO');
      expect(worktagValues).not.toContain('Cost_Center_Reference_ID:CC-SPLIT');
    });

    it('keeps org venue passthrough alongside LOB and on split parents', async () => {
      const mockClient = mockSoapClient();

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
      });

      const makeOrgWorktag = (value: string) => ({
        ID: [
          { $attributes: { type: 'WID' }, $value: `wid-${value}` },
          { $attributes: { type: 'Organization_Reference_ID' }, $value: value },
          { $attributes: { type: 'Custom_Organization_Reference_ID' }, $value: value },
        ],
      });
      const makeWorktag = (type: string, value: string) => ({
        ID: [
          { $attributes: { type: 'WID' }, $value: `wid-${value}` },
          { $attributes: { type }, $value: value },
        ],
      });
      const venue = makeOrgWorktag('VENU-Contestant_Indirect');
      const lobPassthrough = makeOrgWorktag('LOB-Technology_Services');
      const ccSplit = makeWorktag('Cost_Center_Reference_ID', 'CC-SPLIT');

      await submitNewSupplierInvoiceForTest({
        finalLines: [
          {
            lineOrder: 1,
            description: 'Non-split line with LOB',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-INV',
            costCenterId: 'CC-INV',
            lineOfBusinessId: 'LOB-Technology_Services',
            poPassthroughWorktagsReference: [venue, lobPassthrough],
          },
          {
            lineOrder: 2,
            description: 'Split line with venue',
            quantity: 1,
            unitCost: 100,
            extendedAmount: 100,
            fundId: 'FUND-INV',
            costCenterId: 'CC-INV',
            lineOfBusinessId: 'LOB-Technology_Services',
            poPassthroughWorktagsReference: [venue, lobPassthrough],
            supplierInvoiceSplitLineData: [
              { extendedAmount: 60, worktagReference: [ccSplit, lobPassthrough] },
              { extendedAmount: 40, worktagReference: [ccSplit, lobPassthrough] },
            ],
          },
        ],
      });

      const lines = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
      const valuesFor = (line: any) =>
        (line.Worktags_Reference ?? []).flatMap((tag: any) =>
          ([] as any[]).concat(tag.ID ?? [])
            .filter((id: any) => id.$attributes?.type !== 'WID')
            .map((id: any) => `${id.$attributes.type}:${id.$value}`)
        );

      const nonSplitValues = valuesFor(lines[0]);
      expect(nonSplitValues).toContain('Organization_Reference_ID:VENU-Contestant_Indirect');
      expect(nonSplitValues.filter((v: string) => v.endsWith(':LOB-Technology_Services'))).toHaveLength(1);

      const splitValues = valuesFor(lines[1]);
      expect(splitValues).toContain('Organization_Reference_ID:VENU-Contestant_Indirect');
      expect(splitValues.filter((v: string) => v.endsWith(':LOB-Technology_Services'))).toHaveLength(0);
      expect(lines[1].Supplier_Invoice_Split_Line_Data).toHaveLength(2);
      const splitWorktagValues = (lines[1].Supplier_Invoice_Split_Line_Data[0].Worktag_Reference ?? []).flatMap(
        (tag: any) =>
          ([] as any[]).concat(tag.ID ?? [])
            .filter((id: any) => id.$attributes?.type !== 'WID')
            .map((id: any) => `${id.$attributes.type}:${id.$value}`)
      );
      expect(splitWorktagValues).toContain('Organization_Reference_ID:VENU-Contestant_Indirect');
    });

    it('should propagate SOAP errors without request headers or bodies', async () => {
      const mockClient = mockSoapClient();
      const soapError = Object.assign(new Error('Create failed'), {
        response: {
          statusCode: 500,
          request: {
            headers: { Authorization: 'Bearer secret-access-token' }
          }
        },
        body: '<secret-response-body/>'
      });

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(soapError, null);
      });

      const rejected = submitNewSupplierInvoiceForTest();
      await expect(rejected).rejects.toThrow('Create failed');
      await expect(rejected).rejects.not.toHaveProperty('response');
      await expect(rejected).rejects.not.toHaveProperty('body');
    });

    it('should summarize a SOAP fault string as the Workday Message', async () => {
      const mockClient = mockSoapClient();
      const soapMessage = 'faultcode: SOAP-ENV:Client.validationError faultstring: Validation error occurred. You can\'t select this supplier to invoice this purchase order. detail: {"Validation_Fault":{"Validation_Error":{"Message":"You can\'t select this supplier to invoice this purchase order.","Detail_Message":"Parm Supplier Invoice Line Replacement Data Restricted by Supplier Invoice Line Replacement Data-You can\'t select this supplier to invoice this purchase order.{+1}- on Supplier Invoice Line Replacement Data","Xpath":"/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]"}}}';

      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(new Error(soapMessage), null);
      });

      const error = await submitNewSupplierInvoiceForTest().catch((thrown: unknown) => thrown);
      expect(error).toEqual(expect.objectContaining({
        message: "You can't select this supplier to invoice this purchase order.",
        Validation_Fault: {
          Validation_Error: {
            Message: "You can't select this supplier to invoice this purchase order.",
            Detail_Message: expect.stringContaining("You can't select this supplier to invoice this purchase order."),
            Xpath: '/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]',
          },
        },
      }));
      expect(isWorkdayValidationError(error)).toBe(true);
      expect(error).toEqual(expect.objectContaining({
        serializedError: expect.objectContaining({
          message: soapMessage,
        }),
      }));
    });

    it('does not retry a duplicate supplier invoice number even when a fallback supplier is configured', async () => {
      const mockClient = mockSoapClient();
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
      const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');

      const duplicateInvoiceNumber = new Error(
        'faultcode: SOAP-ENV:Client.validationError faultstring: Validation error occurred. Enter a Supplier\'s Invoice Number that isn\'t already in use on another supplier invoice. detail: {"Validation_Fault":{"Validation_Error":{"Message":"Enter a Supplier\'s Invoice Number that isn\'t already in use on another supplier invoice","Detail_Message":"The supplier\'s invoice number entered is already in use.","Xpath":"/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Suppliers_Invoice_Number[1]"}}}'
      );

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementationOnce((request: any, callback: any) => {
        capturedRequests.push(request);
        callback(duplicateInvoiceNumber, null);
      });

      await expect(submitNewSupplierInvoiceForTest({ suppliersInvoiceNumber: '12345' })).rejects.toMatchObject({
        message: "Enter a Supplier's Invoice Number that isn't already in use on another supplier invoice",
      });
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value)
        .toBe(mockSupplierID);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Suppliers_Invoice_Number)
        .toBe('12345');
    });

    it('should attach priorFailures when a fallback retry still fails', async () => {
      const mockClient = mockSoapClient();
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';

      const invalidSupplier = Object.assign(
        new Error('Validation_Fault: supplier is invalid'),
        {
          detail: {
            Validation_Fault: {
              Validation_Error: {
                Message: 'Validation_Fault: supplier is invalid',
              },
            },
          },
        }
      );
      const supplierNotValidForPo = Object.assign(
        new Error("You can't select this supplier to invoice this purchase order."),
        {
          detail: {
            Validation_Fault: {
              Validation_Error: {
                Message: "You can't select this supplier to invoice this purchase order.",
              },
            },
          },
        }
      );

      mockClient.Submit_Supplier_Invoice
        .mockImplementationOnce((_request: any, callback: any) => {
          callback(invalidSupplier, null);
        })
        .mockImplementationOnce((_request: any, callback: any) => {
          callback(supplierNotValidForPo, null);
        });

      await expect(submitNewSupplierInvoiceForTest()).rejects.toMatchObject({
        message: "You can't select this supplier to invoice this purchase order.",
        priorFailures: [
          {
            attempt: 1,
            message: 'Validation_Fault: supplier is invalid',
          },
          {
            attempt: 2,
            fallback: 'default supplier',
            message: "You can't select this supplier to invoice this purchase order.",
          },
        ],
      });
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
    });

    it('never retries on the default supplier when the supplier must be kept (reimbursement payee)', async () => {
      const mockClient = mockSoapClient();
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
      const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
      mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
        callback(Object.assign(new Error('Validation_Fault: supplier is invalid'), {
          detail: { Validation_Fault: { Validation_Error: { Message: 'Validation_Fault: supplier is invalid' } } },
        }), null);
      });

      await expect(submitNewSupplierInvoiceForTest({ keepSupplier: true })).rejects.toMatchObject({
        message: 'Validation_Fault: supplier is invalid',
      });
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      expect(mockClient.Submit_Supplier_Invoice.mock.calls[0][0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value)
        .toBe(mockSupplierID);
    });

    describe('a draft that must bill an exact amount (statement series)', () => {
      const created = (callback: any) => callback(null, {
        Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] },
      });

      it('sends nothing when the lines do not add up to the amount the statement bills', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => created(callback));

        await expect(submitNewSupplierInvoiceForTest({ extractedAmountDue: '$100.00', requireTotalCents: 10000, finalLines: [{ lineOrder: 1, description: 'Rows', quantity: 1, unitCost: 80 }] }))
          .rejects.toThrow('do not add up to the $100.00 this statement bills');
        expect(mockClient.Submit_Supplier_Invoice).not.toHaveBeenCalled();
      });

      it('sends nothing when the amount due is not the amount the statement bills', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => created(callback));

        await expect(submitNewSupplierInvoiceForTest({ extractedAmountDue: '$100.00', requireTotalCents: 6000 }))
          .rejects.toThrow('do not add up to the $60.00 this statement bills');
        expect(mockClient.Submit_Supplier_Invoice).not.toHaveBeenCalled();
      });

      it('creates the draft when the lines reconcile to the amount the statement bills', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => created(callback));

        const outcome = await submitNewSupplierInvoiceForTest({ extractedAmountDue: '$100.00', requireTotalCents: 10000 });

        expect(outcome.success).toBe(true);
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(mockClient.Submit_Supplier_Invoice.mock.calls[0][0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Submit).toBe(false);
      });
    });

    describe('invoice currency', () => {
      const created = (callback: any) => callback(null, {
        Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] },
      });
      const currencyOf = (request: any) =>
        request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Currency_Reference.ID[0];

      it('submits the resolved currency as a Currency_ID reference without a fallback', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => created(callback));

        const outcome = await submitNewSupplierInvoiceForTest({ currencyWID: 'EUR' });

        expect(currencyOf(mockClient.Submit_Supplier_Invoice.mock.calls[0][0])).toEqual({ $attributes: { type: 'Currency_ID' }, $value: 'EUR' });
        expect(outcome.appliedFallbacks.some(f => f.field === 'currency')).toBe(false);
      });

      it('keeps USD when no currency is passed', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => created(callback));

        const outcome = await submitNewSupplierInvoiceForTest();

        expect(currencyOf(mockClient.Submit_Supplier_Invoice.mock.calls[0][0]).$value).toBe('USD');
        expect(outcome.appliedFallbacks.some(f => f.field === 'currency')).toBe(false);
      });

      it('lists a currency fallback as applied and submits USD', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => created(callback));
        const label = 'fallback currency USD instead of EUR (the supplier does not accept EUR)';

        const outcome = await submitNewSupplierInvoiceForTest({ currencyWID: 'USD', currencyFallbackLabel: label });

        expect(currencyOf(mockClient.Submit_Supplier_Invoice.mock.calls[0][0]).$value).toBe('USD');
        expect(outcome.appliedFallbacks).toContainEqual({ field: 'currency', label });
      });

      it('falls back to USD when a retry moves the invoice to the default supplier', async () => {
        const mockClient = mockSoapClient();
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            requests.push(request);
            callback(Object.assign(new Error('Validation_Fault: supplier is invalid'), {
              detail: { Validation_Fault: { Validation_Error: { Message: 'Validation_Fault: supplier is invalid' } } },
            }), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            requests.push(request);
            created(callback);
          });

        const outcome = await submitNewSupplierInvoiceForTest({ currencyWID: 'EUR' });

        expect(requests.map(request => currencyOf(request).$value)).toEqual(['EUR', 'USD']);
        expect(outcome.appliedFallbacks.map(f => f.field)).toEqual(expect.arrayContaining(['supplier', 'currency']));
        expect(outcome.appliedFallbacks.find(f => f.field === 'currency')?.label)
          .toBe("fallback currency USD instead of EUR (the default supplier's accepted currencies are not checked)");
      });

      it('retries a currency fault with USD and lists the fallback, without asking the classifier', async () => {
        const mockClient = mockSoapClient();
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            requests.push(request);
            callback({ Validation_Fault: { Validation_Error: { Message: 'No exchange rate is defined for EUR on the invoice date.' } } }, null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            requests.push(request);
            created(callback);
          });

        const outcome = await submitNewSupplierInvoiceForTest({ currencyWID: 'EUR' });

        expect(requests.map(request => currencyOf(request).$value)).toEqual(['EUR', 'USD']);
        expect(outcome.appliedFallbacks).toContainEqual({
          field: 'currency',
          label: 'fallback currency USD instead of EUR (Workday rejected it)',
          dueToValidationError: true,
        });
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });

      it.each([
        'EUR is not an accepted currency for supplier Acme.',
        'The currency is not one of the accepted currencies for the supplier.',
        'Currency EUR does not match the supplier currency.',
      ])('retries in USD for the currency fault wording %p', async (message) => {
        const mockClient = mockSoapClient();
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          requests.push(request);
          if (requests.length === 1) {
            callback({ Validation_Fault: { Validation_Error: { Message: message } } }, null);
            return;
          }
          created(callback);
        });

        const outcome = await submitNewSupplierInvoiceForTest({ currencyWID: 'EUR' });

        expect(requests.map(request => currencyOf(request).$value)).toEqual(['EUR', 'USD']);
        expect(outcome.appliedFallbacks.some(f => f.field === 'currency')).toBe(true);
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });

      it('does not drop the currency for a fault that only mentions it in passing', async () => {
        const mockClient = mockSoapClient();
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          requests.push(request);
          callback({ Validation_Fault: { Validation_Error: { Message: 'The line amount must be greater than zero in the invoice currency.' } } }, null);
        });

        await expect(submitNewSupplierInvoiceForTest({ currencyWID: 'EUR' })).rejects.toBeDefined();
        expect(requests.every(request => currencyOf(request).$value === 'EUR')).toBe(true);
      });

      it('does not treat a currency fault as retryable when the currency sent was already USD', async () => {
        const mockClient = mockSoapClient();
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback({ Validation_Fault: { Validation_Error: { Message: 'The currency is not allowed for this company.' } } }, null);
        });

        await expect(submitNewSupplierInvoiceForTest({ currencyWID: 'USD' })).rejects.toBeDefined();
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      });

      it('keeps a USD currency across the default supplier retry without a currency fallback', async () => {
        const mockClient = mockSoapClient();
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((_request: any, callback: any) => {
            callback(Object.assign(new Error('Validation_Fault: supplier is invalid'), {
              detail: { Validation_Fault: { Validation_Error: { Message: 'Validation_Fault: supplier is invalid' } } },
            }), null);
          })
          .mockImplementationOnce((_request: any, callback: any) => created(callback));

        const outcome = await submitNewSupplierInvoiceForTest({ currencyWID: 'USD' });

        expect(outcome.appliedFallbacks.some(f => f.field === 'currency')).toBe(false);
      });
    });

    describe('PO supplier', () => {
      const supplierNotAllowedForPo = () => new Error(
        'faultcode: SOAP-ENV:Client.validationError faultstring: Validation error occurred. You can\'t select this supplier to invoice this purchase order. detail: {"Validation_Fault":{"Validation_Error":{"Message":"You can\'t select this supplier to invoice this purchase order.","Detail_Message":"Parm Supplier Invoice Line Replacement Data Restricted by Supplier Invoice Line Replacement Data-You can\'t select this supplier to invoice this purchase order.{+1}- on Supplier Invoice Line Replacement Data","Xpath":"/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Invoice_Line_Replacement_Data[1]"}}}'
      );
      const poLinkedLines = [
        { lineOrder: 1, description: 'Club fitting cart', quantity: 1, unitCost: 100, extendedAmount: 100, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29143' },
      ];
      const submittedSupplier = (request: any) =>
        request.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Supplier_Reference.ID[0].$value;
      const created = (callback: any) => callback(null, {
        Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] },
      });

      it('fails a PO supplier rejection without the classifier or the default supplier', async () => {
        const mockClient = mockSoapClient();
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(supplierNotAllowedForPo(), null);
        });

        const error: any = await submitNewSupplierInvoiceForTest({ finalLines: poLinkedLines }).catch((thrown: unknown) => thrown);

        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
        expect(error.message).toBe("You can't select this supplier to invoice this purchase order.");
      });

      it('does not offer the default supplier for a supplier fault on PO-linked lines', async () => {
        const mockClient = mockSoapClient();
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(Object.assign(new Error('Validation_Fault: supplier is invalid'), {
            detail: { Validation_Fault: { Validation_Error: { Message: 'Validation_Fault: supplier is invalid' } } },
          }), null);
        });

        await expect(submitNewSupplierInvoiceForTest({ finalLines: poLinkedLines })).rejects.toMatchObject({
          message: 'Validation_Fault: supplier is invalid',
        });
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      });

      it('still offers the default supplier when a Closed PO omits every line reference', async () => {
        const mockClient = mockSoapClient();
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        const requests: any[] = [];
        mockClient.Submit_Supplier_Invoice
          .mockImplementationOnce((request: any, callback: any) => {
            requests.push(request);
            callback(Object.assign(new Error('Validation_Fault: supplier is invalid'), {
              detail: { Validation_Fault: { Validation_Error: { Message: 'Validation_Fault: supplier is invalid' } } },
            }), null);
          })
          .mockImplementationOnce((request: any, callback: any) => {
            requests.push(request);
            created(callback);
          });

        await submitNewSupplierInvoiceForTest({ finalLines: poLinkedLines, omitPurchaseOrderLineReference: true });

        expect(requests.map(submittedSupplier)).toEqual([mockSupplierID, 'default-supplier-wid']);
      });

      it('does not retry a duplicate supplier invoice number on a PO-linked invoice', async () => {
        const mockClient = mockSoapClient();
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        const { classifyWorkdayValidationField } = require('../lib/workday_validation_field_agent.js');
        mockClient.Submit_Supplier_Invoice.mockImplementation((_request: any, callback: any) => {
          callback(new Error(
            'faultcode: SOAP-ENV:Client.validationError faultstring: Validation error occurred. Enter a Supplier\'s Invoice Number that isn\'t already in use on another supplier invoice. detail: {"Validation_Fault":{"Validation_Error":{"Message":"Enter a Supplier\'s Invoice Number that isn\'t already in use on another supplier invoice","Detail_Message":"The supplier\'s invoice number entered is already in use.","Xpath":"/wd:Submit_Supplier_Invoice_Request[1]/wd:Supplier_Invoice_Data[1]/wd:Suppliers_Invoice_Number[1]"}}}'
          ), null);
        });

        await expect(submitNewSupplierInvoiceForTest({
          suppliersInvoiceNumber: '11255346',
          finalLines: poLinkedLines,
        })).rejects.toMatchObject({
          message: "Enter a Supplier's Invoice Number that isn't already in use on another supplier invoice",
        });
        expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
        expect(classifyWorkdayValidationField).not.toHaveBeenCalled();
      });
    });

    it('should attach priorFailures when a fallback retry fails as a non-validation SOAP error', async () => {
      const mockClient = mockSoapClient();
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';

      const invalidSupplier = Object.assign(
        new Error('Validation_Fault: supplier is invalid'),
        {
          detail: {
            Validation_Fault: {
              Validation_Error: {
                Message: 'Validation_Fault: supplier is invalid',
              },
            },
          },
        }
      );
      const transportError = Object.assign(new Error('Create failed'), {
        response: { statusCode: 500 },
        body: '<secret-response-body/>',
      });

      mockClient.Submit_Supplier_Invoice
        .mockImplementationOnce((_request: any, callback: any) => {
          callback(invalidSupplier, null);
        })
        .mockImplementationOnce((_request: any, callback: any) => {
          callback(transportError, null);
        });

      const rejected = submitNewSupplierInvoiceForTest();
      await expect(rejected).rejects.toMatchObject({
        message: 'Create failed',
        priorFailures: [
          {
            attempt: 1,
            message: 'Validation_Fault: supplier is invalid',
          },
          {
            attempt: 2,
            fallback: 'default supplier',
            message: 'Create failed',
          },
        ],
      });
      await expect(rejected).rejects.not.toHaveProperty('body');
      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(2);
    });

    describe('line Tax_Applicability_Reference', () => {
      const usaTaxableRef = { ID: [{ $attributes: { type: 'Tax_Applicability_ID' }, $value: 'TAX_APPLICABILITY-3-2' }] };

      it('should set USA Taxable on merchandise lines when header tax is present', async () => {
        const mockClient = mockSoapClient();

        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });

        await submitNewSupplierInvoiceForTest({
          extractedTaxAmount: '$45.00',
          finalLines: [
            { lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 },
            { lineOrder: 2, description: 'Gadgets', quantity: 1, unitCost: 25, extendedAmount: 25 },
          ],
        });

        const data = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data;
        expect(data.Tax_Amount).toBe(45);
        expect(data.Invoice_Line_Replacement_Data).toHaveLength(2);
        for (const line of data.Invoice_Line_Replacement_Data) {
          expect(line.Tax_Applicability_Reference).toEqual(usaTaxableRef);
        }
      });

      it('should omit Tax_Applicability_Reference when header tax is absent', async () => {
        const mockClient = mockSoapClient();

        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });

        await submitNewSupplierInvoiceForTest();

        const lines = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines[0].Tax_Applicability_Reference).toBeUndefined();
      });

      it.each([
        ['$45.00', true],
        ['45', true],
        ['0', false],
        ['$0.00', false],
        ['not a number', false],
      ])('with extractedTaxAmount %p tags lines: %p', async (extractedTaxAmount, tagged) => {
        const mockClient = mockSoapClient();

        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });

        await submitNewSupplierInvoiceForTest({ extractedTaxAmount });

        const line = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data[0];
        expect(line.Tax_Applicability_Reference).toEqual(tagged ? usaTaxableRef : undefined);
      });

      it('should never set Tax_Applicability_Reference on discount lines', async () => {
        const mockClient = mockSoapClient();

        let capturedRequest: any;
        mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
          capturedRequest = request;
          callback(null, { Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'new-invoice-wid' }] } });
        });

        await submitNewSupplierInvoiceForTest({
          extractedTaxAmount: '$45.00',
          finalLines: [
            { lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 },
            { lineOrder: 2, description: 'Loyalty discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -10 },
          ],
        });

        const lines = capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Line_Replacement_Data;
        expect(lines).toHaveLength(2);
        expect(lines[0].Tax_Applicability_Reference).toEqual(usaTaxableRef);
        expect(lines[1].Tax_Applicability_Reference).toBeUndefined();
      });
    });
  });

  describe('parsePurchaseOrderLines', () => {
    const makeWorktag = (type: string, value: string) => ({
      ID: [
        { $attributes: { type: 'WID' }, $value: `wid-${value}` },
        { $attributes: { type }, $value: value }
      ]
    });

    const makePoResponse = (serviceLineData: any) => ({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-404770',
            Service_Line_Data: serviceLineData
          }
        }
      }
    });

    it('should parse a single service line', () => {
      const response = makePoResponse({
        Line_Number: 1,
        Description: 'Design/Mapping Services for the 2025 PGA Championship',
        Resource_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-Design_Mapping' }] },
        Extended_Amount: 653000,
        Worktags_Reference: [
          makeWorktag('Fund_ID', 'FUND-General_Fund_Unrestricted'),
          makeWorktag('Cost_Center_Reference_ID', 'CC-2025_PGA_Championship')
        ]
      });

      const lines = parsePurchaseOrderLines(response);

      expect(lines).toHaveLength(1);
      expect(lines[0]).toEqual({
        purchaseOrderDocumentNumber: 'PO-404770',
        purchaseOrderLineId: undefined,
        lineOrder: 1,
        description: 'Design/Mapping Services for the 2025 PGA Championship',
        spendCategoryReference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-Design_Mapping' }] },
        extendedAmount: 653000,
        worktagsReference: [
          makeWorktag('Fund_ID', 'FUND-General_Fund_Unrestricted'),
          makeWorktag('Cost_Center_Reference_ID', 'CC-2025_PGA_Championship')
        ],
        lineLevelWorktagsReference: [
          makeWorktag('Fund_ID', 'FUND-General_Fund_Unrestricted'),
          makeWorktag('Cost_Center_Reference_ID', 'CC-2025_PGA_Championship')
        ],
        shipToAddressId: null,
        splitLineData: [],
      });
    });

    it('should parse multiple service lines', () => {
      const response = makePoResponse([
        {
          Line_Number: 1,
          Description: 'Line 1',
          Resource_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-A' }] },
          Extended_Amount: 10000,
          Worktags_Reference: [makeWorktag('Fund_ID', 'FUND-A')]
        },
        {
          Line_Number: 2,
          Description: 'Line 2',
          Resource_Category_Reference: { ID: [{ $attributes: { type: 'Spend_Category_ID' }, $value: 'SC-B' }] },
          Extended_Amount: 20000,
          Worktags_Reference: [makeWorktag('Cost_Center_Reference_ID', 'CC-B')]
        }
      ]);

      const lines = parsePurchaseOrderLines(response);

      expect(lines).toHaveLength(2);
      expect(lines[0].lineOrder).toBe(1);
      expect(lines[0].extendedAmount).toBe(10000);
      expect(lines[1].lineOrder).toBe(2);
      expect(lines[1].extendedAmount).toBe(20000);
    });

    it('should handle Purchase_Order as an array', () => {
      const response = {
        Response_Data: {
          Purchase_Order: [
            {
              Purchase_Order_Data: {
                Service_Line_Data: {
                  Line_Number: 1,
                  Description: 'Single line',
                  Extended_Amount: 5000,
                  Worktags_Reference: []
                }
              }
            }
          ]
        }
      };

      const lines = parsePurchaseOrderLines(response);

      expect(lines).toHaveLength(1);
      expect(lines[0].lineOrder).toBe(1);
      expect(lines[0].description).toBe('Single line');
    });

    it('should return empty array when Response_Data is missing', () => {
      expect(parsePurchaseOrderLines({})).toEqual([]);
      expect(parsePurchaseOrderLines(null)).toEqual([]);
      expect(parsePurchaseOrderLines(undefined)).toEqual([]);
    });

    it('should return empty array when Purchase_Order_Data is missing', () => {
      const response = { Response_Data: { Purchase_Order: {} } };
      expect(parsePurchaseOrderLines(response)).toEqual([]);
    });

    it('should return empty array when no service lines exist', () => {
      const response = makePoResponse(undefined);
      expect(parsePurchaseOrderLines(response)).toEqual([]);
    });

    it('should handle a line with no worktags', () => {
      const response = makePoResponse({
        Line_Number: 1,
        Description: 'No worktags line',
        Extended_Amount: 100
      });

      const lines = parsePurchaseOrderLines(response);

      expect(lines).toHaveLength(1);
      expect(lines[0].worktagsReference).toEqual([]);
    });

    it('should handle a line with a single Worktags_Reference object (not array)', () => {
      const singleWorktag = makeWorktag('Fund_ID', 'FUND-A');
      const response = makePoResponse({
        Line_Number: 1,
        Extended_Amount: 100,
        Worktags_Reference: singleWorktag
      });

      const lines = parsePurchaseOrderLines(response);

      expect(lines[0].worktagsReference).toEqual([singleWorktag]);
    });

    it('should handle a line missing optional fields', () => {
      const response = makePoResponse({ Line_Number: 3 });

      const lines = parsePurchaseOrderLines(response);

      expect(lines).toHaveLength(1);
      expect(lines[0].lineOrder).toBe(3);
      expect(lines[0].description).toBeUndefined();
      expect(lines[0].spendCategoryReference).toBeUndefined();
      expect(lines[0].extendedAmount).toBeUndefined();
      expect(lines[0].worktagsReference).toEqual([]);
    });

    it('should use split worktags when all splits share the same worktags', () => {
      const sharedWorktags = [
        makeWorktag('Fund_ID', 'FUND-General_Fund_Unrestricted'),
        makeWorktag('Cost_Center_Reference_ID', 'CC-Benefits_Administration'),
      ];
      const makeSplit = (worktags: any[]) => ({ Worktag_Reference: worktags });
      const response = makePoResponse({
        Line_Number: 1,
        Description: 'Split line',
        Extended_Amount: 11000,
        Service_Purchase_Order_Line_Split_Data: [makeSplit(sharedWorktags), makeSplit(sharedWorktags)],
      });

      const lines = parsePurchaseOrderLines(response);

      expect(lines[0].worktagsReference).toEqual(sharedWorktags);
      expect(lines[0].splitLineData).toHaveLength(2);
    });

    it('should return merged worktags and split rows when splits have differing worktags', () => {
      const makeSplit = (worktags: any[]) => ({ Worktag_Reference: worktags });
      const ccAlpha = makeWorktag('Cost_Center_Reference_ID', 'CC-Alpha');
      const ccBeta = makeWorktag('Cost_Center_Reference_ID', 'CC-Beta');
      const response = makePoResponse({
        Line_Number: 1,
        Description: 'Split line with differing worktags',
        Extended_Amount: 11000,
        Service_Purchase_Order_Line_Split_Data: [
          makeSplit([ccAlpha]),
          makeSplit([ccBeta]),
        ],
      });

      const lines = parsePurchaseOrderLines(response);

      expect(lines[0].worktagsReference).toEqual([ccAlpha, ccBeta]);
      expect(lines[0].splitLineData).toHaveLength(2);
      expect(lines[0].splitLineData?.[0].worktagReference).toEqual([ccAlpha]);
      expect(lines[0].splitLineData?.[1].worktagReference).toEqual([ccBeta]);
    });

    it('should use split worktags for goods lines when all splits share the same worktags', () => {
      const sharedWorktags = [makeWorktag('Fund_ID', 'FUND-A'), makeWorktag('Cost_Center_Reference_ID', 'CC-A')];
      const makeSplit = (worktags: any[]) => ({ Worktag_Reference: worktags });
      const response = {
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-404770',
              Goods_Line_Data: {
                Line_Number: 1,
                Item_Description: 'Goods with splits',
                Extended_Amount: 5000,
                Goods_Purchase_Order_Line_Split_Data: [makeSplit(sharedWorktags), makeSplit(sharedWorktags)],
              },
            },
          },
        },
      };

      const lines = parsePurchaseOrderLines(response);

      expect(lines[0].worktagsReference).toEqual(sharedWorktags);
    });

    it('should return merged worktags and split rows for goods lines when splits differ', () => {
      const makeSplit = (worktags: any[]) => ({ Worktag_Reference: worktags });
      const ccAlpha = makeWorktag('Cost_Center_Reference_ID', 'CC-Alpha');
      const ccBeta = makeWorktag('Cost_Center_Reference_ID', 'CC-Beta');
      const response = {
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-404770',
              Goods_Line_Data: {
                Line_Number: 1,
                Item_Description: 'Goods with differing splits',
                Extended_Amount: 5000,
                Goods_Purchase_Order_Line_Split_Data: [
                  makeSplit([ccAlpha]),
                  makeSplit([ccBeta]),
                ],
              },
            },
          },
        },
      };

      const lines = parsePurchaseOrderLines(response);

      expect(lines[0].worktagsReference).toEqual([ccAlpha, ccBeta]);
      expect(lines[0].splitLineData).toHaveLength(2);
    });

    it('should merge Purchase_Order_Line_Worktags_Data with line Worktags_Reference', () => {
      const programWorktag = makeWorktag('Custom_Worktag_01_ID', 'PROGRAM-A');
      const response = makePoResponse({
        Line_Number: 1,
        Description: 'Line with additional worktags',
        Extended_Amount: 1000,
        Worktags_Reference: [makeWorktag('Fund_ID', 'FUND-A')],
        Purchase_Order_Line_Worktags_Data: [{ Worktag_Reference: [programWorktag] }],
      });

      const lines = parsePurchaseOrderLines(response);

      expect(lines[0].worktagsReference).toEqual([
        makeWorktag('Fund_ID', 'FUND-A'),
        programWorktag,
      ]);
    });

    it('should parse Service_Line_Replacement_Data from Get_Purchase_Orders shape', () => {
      const response = {
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-404770',
              Service_Line_Replacement_Data: {
                Line_Number: 1,
                Service_Order_Line_ID: 'POL-99',
                Description: 'Replacement data line',
                Extended_Amount: 2500,
                Worktags_Reference: [makeWorktag('Cost_Center_Reference_ID', 'CC-100')],
              },
            },
          },
        },
      };

      const lines = parsePurchaseOrderLines(response);

      expect(lines).toHaveLength(1);
      expect(lines[0].purchaseOrderLineId).toBe('POL-99');
      expect(lines[0].worktagsReference).toEqual([makeWorktag('Cost_Center_Reference_ID', 'CC-100')]);
    });

    const statusRef = (descriptor: string, idType: string, id: string) => ({
      descriptor,
      ID: [
        { $attributes: { type: 'WID' }, $value: `wid-${id}` },
        { $attributes: { type: idType }, $value: id }
      ]
    });

    it('should parse service dates and line statuses on service lines', () => {
      const [line] = parsePurchaseOrderLines(makePoResponse({
        Line_Number: 9,
        Service_Order_Line_ID: 'POL-9',
        Description: 'Monthly retainer',
        Start_Date: '2026-09-01-07:00',
        End_Date: '2026-09-30-07:00',
        Invoice_Status_Reference: statusRef('Partially Invoiced', 'Document_Status_ID', 'PARTIALLY_INVOICED'),
        Payment_Status_Reference: statusRef('Unpaid', 'Document_Payment_Status_ID', 'UNPAID'),
      }));

      expect(line).toEqual(expect.objectContaining({
        purchaseOrderLineId: 'POL-9',
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        invoiceStatus: { id: 'PARTIALLY_INVOICED', descriptor: 'Partially Invoiced' },
        paymentStatus: { id: 'UNPAID', descriptor: 'Unpaid' },
      }));
      expect(line.closeStatus).toBeUndefined();
    });

    it('should read the status reference that carries the expected ID type when Workday returns several', () => {
      const [line] = parsePurchaseOrderLines(makePoResponse({
        Line_Number: 1,
        Service_Order_Line_ID: 'POL-1',
        Invoice_Status_Reference: [
          { ID: [{ $attributes: { type: 'WID' }, $value: 'wid-only' }] },
          { ID: [{ $attributes: { type: 'WID' }, $value: 'wid-2' }, { $attributes: { type: 'Document_Status_ID' }, $value: 'Fully Invoiced' }] },
        ],
      }));

      expect(line.invoiceStatus).toEqual({ id: 'Fully Invoiced' });
    });

    it('should keep an unparseable service date as raw text so the window reads as unknown', () => {
      const [line] = parsePurchaseOrderLines(makePoResponse({
        Line_Number: 1,
        Service_Order_Line_ID: 'POL-1',
        Start_Date: 'TBD',
        End_Date: '2026-09-30',
      }));

      expect(line.startDate).toBe('TBD');
      expect(line.endDate).toBe('2026-09-30');
    });

    it('should parse line statuses but no service dates on goods lines', () => {
      const [line] = parsePurchaseOrderLines({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-404770',
              Goods_Line_Data: {
                Line_Number: 1,
                Goods_Purchase_Order_Line_ID: 'POL-G1',
                Item_Description: 'Banners',
                Invoice_Status_Reference: statusRef('Fully Invoiced', 'Document_Status_ID', 'FULLY_INVOICED'),
                Close_Status_Reference: statusRef('Closed', 'Document_Status_ID', 'CLOSED'),
              }
            }
          }
        }
      });

      expect(line.invoiceStatus).toEqual({ id: 'FULLY_INVOICED', descriptor: 'Fully Invoiced' });
      expect(line.closeStatus).toEqual({ id: 'CLOSED', descriptor: 'Closed' });
      expect(line.startDate).toBeUndefined();
      expect(line.endDate).toBeUndefined();
    });
  });

  describe('isPurchaseOrderLineAvailableForInvoicing', () => {
    const status = (descriptor: string, id = 'DOCUMENT_STATUS-opaque') => ({ id, descriptor });

    it.each([
      ['fully invoiced', { invoiceStatus: status('Fully Invoiced') }],
      ['over invoiced', { invoiceStatus: status('Over Invoiced') }],
      ['closed', { closeStatus: status('Closed') }],
      ['pending close', { closeStatus: status('Pending Close') }],
      ['production fully invoiced ID', { invoiceStatus: { id: 'Fully Invoiced' } }],
      ['production fully invoiced and fully paid IDs', { invoiceStatus: { id: 'Fully Invoiced' }, paymentStatus: { id: 'FULLY PAID' } }],
    ])('should exclude a %s line', (_label, line) => {
      expect(isPurchaseOrderLineAvailableForInvoicing(line)).toBe(false);
    });

    it.each([
      ['no statuses', {}],
      ['partially invoiced', { invoiceStatus: status('Partially Invoiced') }],
      ['not invoiced', { invoiceStatus: status('Not Invoiced') }],
      ['ambiguous invoiced', { invoiceStatus: status('Invoiced') }],
      ['production partially invoiced ID', { invoiceStatus: { id: 'Partially Invoiced' } }],
      ['payment status alone (FULLY PAID)', { paymentStatus: { id: 'FULLY PAID' } }],
      ['payment status alone (PAID)', { paymentStatus: { id: 'PAID' } }],
      ['payment status alone (CREDIT_CARD_PAID)', { paymentStatus: { id: 'CREDIT_CARD_PAID' } }],
      ['partially invoiced and partially paid IDs', { invoiceStatus: { id: 'Partially Invoiced' }, paymentStatus: { id: 'PARTIALLY_PAID' } }],
      ['production unpaid ID', { paymentStatus: { id: 'UNPAID' } }],
    ])('should keep a line with %s', (_label, line) => {
      expect(isPurchaseOrderLineAvailableForInvoicing(line as PurchaseOrderLine)).toBe(true);
    });
  });

  describe('formatPurchaseOrderLineFallbackNotes', () => {
    it('renders the closed-PO and consumed-line notes once each', () => {
      const notes = formatPurchaseOrderLineFallbackNotes([
        { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
        { field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' },
        { field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' },
        { field: 'assignee', label: 'omitted assignee' },
      ], 'PO-414498');

      expect(notes).toBe(
        '\n\nPurchase order lines: PO-414498 is Closed or Pending Close; invoice lines were coded from the PO but not linked to PO lines.'
        + '\n\nPurchase order lines: Invoice lines that matched lines on PO-414498 already fully invoiced or closed were coded from the PO but not linked to PO lines.'
      );
    });
  });

  describe('markPurchaseOrderLineAvailability', () => {
    const poLine = (id: string, invoiced = false) => ({
      lineOrder: Number(id.replace(/\D/g, '')),
      purchaseOrderLineId: id,
      purchaseOrderDocumentNumber: 'PO-404770',
      ...(invoiced ? { invoiceStatus: { descriptor: 'Fully Invoiced' } } : {}),
    });

    it('should keep every line and flag the ones that can no longer be invoiced', () => {
      const result = markPurchaseOrderLineAvailability([poLine('POL-1', true), poLine('POL-2'), poLine('POL-3')]);

      expect(result?.map((line) => [line.purchaseOrderLineId, line.availableForInvoicing])).toEqual([
        ['POL-1', false],
        ['POL-2', true],
        ['POL-3', true],
      ]);
    });

    it('should pass through a missing PO', () => {
      expect(markPurchaseOrderLineAvailability(undefined)).toBeUndefined();
    });

    it('should flag fully invoiced and closed lines, not paid-only lines, from a parsed Get_Purchase_Orders response', () => {
      const ref = (descriptor: string, idType: string) => ({ descriptor, ID: [{ $attributes: { type: idType }, $value: `opaque-${descriptor}` }] });
      const parsed = parsePurchaseOrder({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-404770',
              Service_Line_Replacement_Data: [
                {
                  Line_Number: 1,
                  Service_Order_Line_ID: 'POL-1',
                  Payment_Status_Reference: { ID: [
                    { $attributes: { type: 'WID' }, $value: 'd9e43706446c11de98360015c5e6daf6' },
                    { $attributes: { type: 'Document_Payment_Status_ID' }, $value: 'FULLY PAID' },
                  ] },
                },
                { Line_Number: 2, Service_Order_Line_ID: 'POL-2', Payment_Status_Reference: ref('Partially Paid', 'Document_Payment_Status_ID') },
                { Line_Number: 5, Service_Order_Line_ID: 'POL-5', Payment_Status_Reference: ref('Fully Paid', 'Document_Payment_Status_ID') },
                { Line_Number: 6, Service_Order_Line_ID: 'POL-6', Close_Status_Reference: ref('Pending Close', 'Document_Status_ID') },
              ],
              Goods_Line_Replacement_Data: [
                { Line_Number: 3, Goods_Purchase_Order_Line_ID: 'POL-3', Close_Status_Reference: ref('Closed', 'Document_Status_ID') },
                { Line_Number: 4, Goods_Purchase_Order_Line_ID: 'POL-4', Invoice_Status_Reference: ref('Not Invoiced', 'Document_Status_ID') },
                { Line_Number: 7, Goods_Purchase_Order_Line_ID: 'POL-7', Invoice_Status_Reference: ref('Fully Invoiced', 'Document_Status_ID') },
              ],
            }
          }
        }
      });

      expect(markPurchaseOrderLineAvailability(parsed?.lines)?.map((line) => [line.purchaseOrderLineId, line.availableForInvoicing])).toEqual([
        ['POL-1', true],
        ['POL-2', true],
        ['POL-3', false],
        ['POL-4', true],
        ['POL-5', true],
        ['POL-6', false],
        ['POL-7', false],
      ]);
    });
  });

  describe('parsePurchaseOrder', () => {
    it('parses the PO supplier from Supplier_Reference', () => {
      const parsed = parsePurchaseOrder({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-414373',
              Supplier_Reference: {
                $attributes: { Descriptor: 'Club Pro Manufacturing USA' },
                ID: [
                  { $attributes: { type: 'WID' }, $value: 'club-pro-wid' },
                  { $attributes: { type: 'Supplier_ID' }, $value: 'S-012345' },
                ],
              },
              Goods_Line_Data: { Line_Number: 1, Goods_Order_Line_ID: 'ITEM_ORDER_LINE-3-29143', Item_Description: 'Cart' },
            },
          },
        },
      });

      expect(parsed?.supplier).toEqual({ workdayId: 'club-pro-wid', descriptor: 'Club Pro Manufacturing USA', supplierId: 'S-012345' });
    });

    it('omits the PO supplier when Supplier_Reference has no WID', () => {
      const parsed = parsePurchaseOrder({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-414373',
              Supplier_Reference: { ID: [{ $attributes: { type: 'Supplier_ID' }, $value: 'S-012345' }] },
            },
          },
        },
      });

      expect(parsed).toBeDefined();
      expect(parsed).not.toHaveProperty('supplier');
    });

    it('should parse company WID and descriptor from Company_Reference', () => {
      const parsed = parsePurchaseOrder({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-414498',
              Company_Reference: {
                descriptor: 'The Professional Golfers Association of America',
                ID: [
                  { $attributes: { type: 'WID' }, $value: 'pga-company-wid' },
                  { $attributes: { type: 'Company_Reference_ID' }, $value: 'PGA' }
                ]
              },
              Service_Line_Data: {
                Line_Number: 1,
                Service_Order_Line_ID: 'POL-1',
                Description: 'Summit ENG'
              }
            }
          }
        }
      });

      expect(parsed).toEqual({
        documentNumber: 'PO-414498',
        company: {
          workdayId: 'pga-company-wid',
          descriptor: 'The Professional Golfers Association of America'
        },
        lines: [
          expect.objectContaining({
            purchaseOrderDocumentNumber: 'PO-414498',
            purchaseOrderLineId: 'POL-1',
            description: 'Summit ENG'
          })
        ]
      });
    });

    const purchaseOrderWithStatus = (status?: Record<string, unknown>) => parsePurchaseOrder({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-414498',
            ...(status ? { Purchase_Order_Document_Status_Reference: status } : {}),
            Service_Line_Data: { Line_Number: 1, Service_Order_Line_ID: 'POL-1', Description: 'Summit ENG' }
          }
        }
      }
    });

    it.each([
      ['Issued', 'ISSUED', false],
      ['Closed', 'CLOSED', true],
      ['Pending Close', 'PENDING_CLOSE', true],
    ])('should parse %s document status', (descriptor, id, closed) => {
      const parsed = purchaseOrderWithStatus({
        descriptor,
        ID: [
          { $attributes: { type: 'WID' }, $value: `wid-${id}` },
          { $attributes: { type: 'Document_Status_ID' }, $value: id }
        ]
      });

      expect(parsed?.documentStatus).toEqual({ id, descriptor });
      expect(isPurchaseOrderClosedForInvoicing(parsed)).toBe(closed);
    });

    it('should treat a closed descriptor as closed when the status ID is opaque', () => {
      const parsed = purchaseOrderWithStatus({
        $attributes: { Descriptor: 'Pending Close' },
        ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'DOCUMENT_STATUS-6-7' }]
      });

      expect(isPurchaseOrderClosedForInvoicing(parsed)).toBe(true);
    });

    it('should read a missing document status as open', () => {
      const parsed = purchaseOrderWithStatus();

      expect(parsed?.documentStatus).toBeUndefined();
      expect(isPurchaseOrderClosedForInvoicing(parsed)).toBe(false);
    });

    it('should return undefined when Document_Number is missing', () => {
      expect(parsePurchaseOrder({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Company_Reference: {
                ID: [{ $attributes: { type: 'WID' }, $value: 'company-wid' }]
              }
            }
          }
        }
      })).toBeUndefined();
    });

    it('should omit company when Company_Reference has no WID', () => {
      const parsed = parsePurchaseOrder({
        Response_Data: {
          Purchase_Order: {
            Purchase_Order_Data: {
              Document_Number: 'PO-414498',
              Company_Reference: {
                descriptor: 'Unknown Company'
              }
            }
          }
        }
      });

      expect(parsed?.documentNumber).toBe('PO-414498');
      expect(parsed?.company).toBeUndefined();
    });
  });

  describe('annotateSupplierInvoice', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };

    const mockInvoiceWorkdayID = 'invoice-wid';

    beforeEach(() => {
      Object.defineProperty(process, 'cwd', {
        value: jest.fn(() => '/test/path'),
        writable: true
      });

      delete process.env.FALLBACK_PAYMENT_TERMS_ID;
      delete process.env.FALLBACK_FUND_ID;
      delete process.env.FALLBACK_COST_CENTER_ID;
      delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
      delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
      delete process.env.FALLBACK_SPEND_CATEGORY_ID;
      delete process.env.FALLBACK_LOB_ID;

      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });
    });

    it('should not fallback-retry validation faults when only annotating invoice data', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-01-01',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      const capturedRequests: any[] = [];
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequests.push(request);
        callback(new Error('Validation_Fault: spend category is required'), null);
      });

      await expect(
        annotateSupplierInvoice(mockContext, {
          invoiceWorkdayID: mockInvoiceWorkdayID,
          notes: 'notes only'
        })
      ).rejects.toThrow('Validation_Fault: spend category is required');

      expect(mockClient.Submit_Supplier_Invoice).toHaveBeenCalledTimes(1);
      expect(capturedRequests[0].Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2024-01-01');

      const { proposeWorkdaySubmitRepair } = require('../lib/workday_submit_repair.js');
      expect(proposeWorkdaySubmitRepair).not.toHaveBeenCalled();
    });

    it('should use the existing invoice date from Workday, not default to first of month', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: '2024-03-15',
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await annotateSupplierInvoice(mockContext, { invoiceWorkdayID: mockInvoiceWorkdayID });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2024-03-15');
    });

    it('adds the banking-info tag to an annotation and keeps the tags already on the invoice', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });
      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Supplier_Invoice: {
              Supplier_Invoice_Data: {
                Invoice_Number: '12345',
                Company_Reference: { ID: 'company-wid' },
                Currency_Reference: { ID: 'USD' },
                Invoice_Date: '2024-03-15',
                Control_Amount_Total: '100.00',
                Work_Queue_Information_Data: {
                  Work_Queue_Tags_Reference: [{ ID: [{ $attributes: { type: 'Work_Queue_Tag_ID' }, $value: 'ap-added-tag' }] }]
                }
              }
            }
          }
        });
      });
      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });
      process.env.WORKDAY_AGENT_MODIFIED_TAG_WID = 'modified-tag';
      process.env.WORKDAY_BANKING_INFO_TAG_REF_ID = ' banking-tag ';
      try {
        await annotateSupplierInvoice(mockContext, { invoiceWorkdayID: mockInvoiceWorkdayID, bankingInfoIncluded: true });
      } finally {
        delete process.env.WORKDAY_BANKING_INFO_TAG_REF_ID;
        delete process.env.WORKDAY_AGENT_MODIFIED_TAG_WID;
      }

      const tags = ([] as any[]).concat(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Work_Queue_Information_Data.Work_Queue_Tags_Reference);
      expect(tags.flatMap((tag: any) => tag.ID.map((id: any) => id.$value))).toEqual(['ap-added-tag', 'modified-tag', 'banking-tag']);
    });

    it('should throw instead of defaulting when annotating an invoice without an existing invoice date', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      await expect(
        annotateSupplierInvoice(mockContext, { invoiceWorkdayID: mockInvoiceWorkdayID })
      ).rejects.toThrow(`Current invoice date is required to annotate invoice ${mockInvoiceWorkdayID} without changing its date`);

      expect(mockClient.Submit_Supplier_Invoice).not.toHaveBeenCalled();
    });

    it('should use the existing invoice date when it is a Date object from the SOAP library', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Supplier_Invoices: jest.fn(),
        Submit_Supplier_Invoice: jest.fn()
      };

      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const mockGetResponse = {
        Response_Data: {
          Supplier_Invoice: {
            Supplier_Invoice_Data: {
              Invoice_Number: '12345',
              Company_Reference: { ID: 'company-wid' },
              Currency_Reference: { ID: 'USD' },
              Invoice_Date: new Date('2024-03-15T00:00:00.000Z'),
              Control_Amount_Total: '100.00'
            }
          }
        }
      };

      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => {
        callback(null, mockGetResponse);
      });

      let capturedRequest: any;
      mockClient.Submit_Supplier_Invoice.mockImplementation((request: any, callback: any) => {
        capturedRequest = request;
        callback(null, { Response_Data: { success: true } });
      });

      await annotateSupplierInvoice(mockContext, { invoiceWorkdayID: mockInvoiceWorkdayID });

      expect(capturedRequest.Submit_Supplier_Invoice_Request.Supplier_Invoice_Data.Invoice_Date).toBe('2024-03-15');
    });
  });

  describe('earlier supplier invoices with a given total', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };
    const invoice = (number: string, total: string, extra: Record<string, unknown> = {}, wid = `wid-${number}`) => ({
      Supplier_Invoice_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: wid }] },
      Supplier_Invoice_Data: {
        Invoice_Number: number,
        Control_Amount_Total: total,
        Invoice_Document_Status_Reference: { ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'APPROVED' }] },
        ...extra,
      },
    });
    const canceled = { Invoice_Document_Status_Reference: { ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'CANCELED' }] } };

    it('keeps the invoices whose total is the amount, and skips canceled, denied, and excluded ones', () => {
      const response = {
        Response_Data: {
          Supplier_Invoice: [
            invoice('SUPIN-1', '800.00'),
            invoice('SUPIN-2', '800.00', canceled),
            invoice('SUPIN-3', '800.00', { Invoice_Cancel_Reason_Reference: { ID: [] } }),
            invoice('SUPIN-4', '799.99'),
            invoice('SUPIN-5', '800.00', { Suppliers_Invoice_Number: ' stmt-112 ' }),
            invoice('SUPIN-6', '800.00', {}, 'wid-current'),
            invoice('SUPIN-7', '800'),
            invoice('SUPIN-8', '800.00', { Invoice_Document_Status_Reference: { ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'DENIED' }] } }),
          ],
        },
      };

      expect(supplierInvoiceNumbersWithTotal(response, 80000, { wids: ['wid-current'], suppliersInvoiceNumber: 'STMT-112' })).toEqual(['SUPIN-1', 'SUPIN-7']);
      expect(supplierInvoiceNumbersWithTotal({ Response_Data: {} }, 80000)).toEqual([]);
    });

    it('reads a single invoice returned as an object', () => {
      expect(supplierInvoiceNumbersWithTotal({ Response_Data: { Supplier_Invoice: invoice('SUPIN-9', '10.50') } }, 1050)).toEqual(['SUPIN-9']);
    });

    it('searches the supplier by invoice date window, page by page, with a read-only request', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Supplier_Invoices: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => callback(null, mockClient));
      mockClient.Get_Supplier_Invoices
        .mockImplementationOnce((_request: any, callback: any) => callback(null, {
          Response_Results: { Total_Pages: 2 },
          Response_Data: { Supplier_Invoice: [invoice('SUPIN-1', '12.00')] },
        }))
        .mockImplementationOnce((_request: any, callback: any) => callback(null, {
          Response_Results: { Total_Pages: 2 },
          Response_Data: { Supplier_Invoice: [invoice('SUPIN-2', '800.00')] },
        }));
      (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' }) });

      const numbers = await findSupplierInvoiceNumbersByTotal(mockContext, {
        supplierWID: 'supplier-wid-001',
        totalCents: 80000,
        onOrAfter: '2026-06-04',
        onOrBefore: '2026-11-01',
      });

      expect(numbers).toEqual(['SUPIN-2']);
      expect(mockClient.Get_Supplier_Invoices).toHaveBeenCalledTimes(2);
      expect(mockClient.Get_Supplier_Invoices.mock.calls[0][0]).toEqual({
        Get_Supplier_Invoices_Request: {
          Request_Criteria: {
            Supplier_Reference: [{ ID: [{ $attributes: { type: 'WID' }, $value: 'supplier-wid-001' }] }],
            Invoice_Date_On_or_After: '2026-06-04',
            Invoice_Date_On_or_Before: '2026-11-01',
          },
          Response_Filter: { Page: 1, Count: 100 },
          Response_Group: { Include_Reference: true, Include_Attachment_Data: false },
        },
      });
      expect(mockClient.Get_Supplier_Invoices.mock.calls[1][0].Get_Supplier_Invoices_Request.Response_Filter).toEqual({ Page: 2, Count: 100 });
    });

    it('stops at the first page that has a match', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Supplier_Invoices: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => callback(null, mockClient));
      mockClient.Get_Supplier_Invoices.mockImplementation((_request: any, callback: any) => callback(null, {
        Response_Results: { Total_Pages: 5 },
        Response_Data: { Supplier_Invoice: [invoice('SUPIN-1', '800.00')] },
      }));
      (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' }) });

      await expect(findSupplierInvoiceNumbersByTotal(mockContext, {
        supplierWID: 'supplier-wid-001', totalCents: 80000, onOrAfter: '2026-06-04', onOrBefore: '2026-11-01',
      })).resolves.toEqual(['SUPIN-1']);
      expect(mockClient.Get_Supplier_Invoices).toHaveBeenCalledTimes(1);
    });

    it('rejects when Workday returns a fault, so the caller notes the search was not made', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Supplier_Invoices: jest.fn((_r: any, cb: any) => cb(new Error('SOAP fault'), null)) };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => callback(null, mockClient));
      (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' }) });

      await expect(findSupplierInvoiceNumbersByTotal(mockContext, {
        supplierWID: 'supplier-wid-001', totalCents: 80000, onOrAfter: '2026-06-04', onOrBefore: '2026-11-01',
      })).rejects.toThrow('SOAP fault');
    });
  });

  describe('getSupplierAcceptedCurrencies', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };
    const currency = (id: string) => ({ ID: [{ $attributes: { type: 'Currency_ID' }, $value: id }] });

    const clientReturning = (result: unknown, error: unknown = null) => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Suppliers: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });
      mockClient.Get_Suppliers.mockImplementation((_request: any, callback: any) => callback(error, result));
      return mockClient;
    };

    beforeEach(() => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });
    });

    it('requests the supplier by WID and reads the accepted and default currencies', async () => {
      const mockClient = clientReturning({
        Response_Data: {
          Supplier: [{
            Supplier_Data: {
              Currency_Reference: currency('EUR'),
              Accepted_Currencies_Reference: [currency('EUR'), currency('GBP')],
            },
          }],
        },
      });

      const result = await getSupplierAcceptedCurrencies(mockContext, 'supplier-wid-001');

      expect(result).toEqual({ accepted: ['EUR', 'GBP'], default: 'EUR' });
      expect(mockClient.Get_Suppliers.mock.calls[0][0]).toEqual({
        Get_Suppliers_Request: {
          Request_References: {
            Supplier_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'supplier-wid-001' }] },
          },
          Response_Group: { Include_Reference: true, Include_Attachment_Data: false },
        },
      });
    });

    it('normalizes a single accepted currency and ignores IDs of another type', async () => {
      clientReturning({
        Response_Data: {
          Supplier: {
            Supplier_Data: {
              Accepted_Currencies_Reference: { ID: [{ $attributes: { type: 'WID' }, $value: 'wid-123' }, { $attributes: { type: 'Currency_ID' }, $value: 'CAD' }] },
            },
          },
        },
      });

      await expect(getSupplierAcceptedCurrencies(mockContext, 'supplier-wid-001')).resolves.toEqual({ accepted: ['CAD'] });
    });

    it('returns an empty list when the supplier names no currencies', async () => {
      clientReturning({ Response_Data: { Supplier: [{ Supplier_Data: {} }] } });

      await expect(getSupplierAcceptedCurrencies(mockContext, 'supplier-wid-001')).resolves.toEqual({ accepted: [] });
    });

    it('throws when Workday returns no supplier data, so the caller falls back', async () => {
      clientReturning({ Response_Data: {} });

      await expect(getSupplierAcceptedCurrencies(mockContext, 'supplier-wid-001')).rejects.toThrow('no Supplier_Data');
    });

    it('rethrows a SOAP error', async () => {
      clientReturning(null, new Error('The task submitted is not authorized'));

      await expect(getSupplierAcceptedCurrencies(mockContext, 'supplier-wid-001')).rejects.toThrow('not authorized');
    });
  });

  describe('getAllPaymentTerms', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };

    beforeEach(() => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });
    });

    it('should parse payment terms from Response_Data.Payment_Term array', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Payment_Terms: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Payment_Terms.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Payment_Term: [
              {
                Payment_Term_Reference: { ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'NET_30' }] },
                Payment_Term_Data: { Payment_Terms_Name: 'Net 30' }
              },
              {
                Payment_Term_Reference: { ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'NET_60' }] },
                Payment_Term_Data: { Payment_Terms_Name: 'Net 60' }
              }
            ]
          }
        });
      });

      const result = await getAllPaymentTerms(mockContext);

      expect(result).toEqual([
        { paymentTermsId: 'NET_30', name: 'Net 30' },
        { paymentTermsId: 'NET_60', name: 'Net 60' }
      ]);
    });

    it('should handle a single Payment_Term object (non-array) via concat normalisation', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Payment_Terms: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Payment_Terms.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Payment_Term: {
              Payment_Term_Reference: { ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'NET_30' }] },
              Payment_Term_Data: { Payment_Terms_Name: 'Net 30' }
            }
          }
        });
      });

      const result = await getAllPaymentTerms(mockContext);

      expect(result).toEqual([{ paymentTermsId: 'NET_30', name: 'Net 30' }]);
    });

    it('should return empty array when Response_Data has no Payment_Term', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Payment_Terms: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Payment_Terms.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Data: {} });
      });

      const result = await getAllPaymentTerms(mockContext);

      expect(result).toEqual([]);
    });

    it('should skip entries missing paymentTermsId or name', async () => {
      const { soap } = require('strong-soap');
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Payment_Terms: jest.fn() };
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Payment_Terms.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Data: {
            Payment_Term: [
              {
                Payment_Term_Reference: { ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'NET_30' }] },
                Payment_Term_Data: { Payment_Terms_Name: 'Net 30' }
              },
              {
                Payment_Term_Reference: { ID: [] },
                Payment_Term_Data: { Payment_Terms_Name: 'Missing ID' }
              },
              {
                Payment_Term_Reference: { ID: [{ $attributes: { type: 'Payment_Terms_ID' }, $value: 'NET_60' }] },
                Payment_Term_Data: {}
              }
            ]
          }
        });
      });

      const result = await getAllPaymentTerms(mockContext);

      expect(result).toEqual([{ paymentTermsId: 'NET_30', name: 'Net 30' }]);
    });
  });

  describe('getAllWorkdayCompanies', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };

    const company310 = {
      Company_Reference: {
        $attributes: { Descriptor: 'The Professional Golfers Association of America' },
        ID: [
          { $attributes: { type: 'WID' }, $value: 'pga-wid' },
          { $attributes: { type: 'Company_Reference_ID' }, $value: '310' },
        ]
      },
      Company_Data: {
        Organization_Data: {
          Organization_Name: 'The Professional Golfers Association of America',
          Integration_ID_Data: {
            ID: [
              { $attributes: { System_ID: 'FinanceAgent' }, $value: 'PGA of America' },
              { $attributes: { System_ID: 'OtherSystem' }, $value: 'ignore-me' },
            ]
          }
        },
        Contact_Data: {
          Address_Data: [
            {
              $attributes: { Formatted_Address: '100 Avenue of the Champions, Palm Beach Gardens, FL 33418' },
              Usage_Data: {
                $attributes: { Public: true },
                Type_Data: { $attributes: { Primary: true } }
              }
            },
            {
              $attributes: { Formatted_Address: 'PO Box 109601, Palm Beach Gardens, FL 33410' },
              Usage_Data: { $attributes: { Public: true } }
            }
          ],
          Email_Address_Data: { Email_Address: 'ap@pga.org' },
          Phone_Data: {
            Phone_Number: '5551234',
            $attributes: { Tenant_Formatted_Phone: '(555) 123-4567' }
          }
        }
      }
    };

    beforeEach(() => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });
      delete process.env.WORKDAY_FINANCE_AGENT_SYSTEM_ID;
    });

    function mockCompaniesClient(getImplementation: (request: any, callback: any) => void) {
      const mockClient = { setSecurity: jest.fn(), setEndpoint: jest.fn(), Get_Workday_Companies: jest.fn() };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });
      mockClient.Get_Workday_Companies.mockImplementation(getImplementation);
      return mockClient;
    }

    it('parses WID, Company_Reference_ID, formatted addresses, and FinanceAgent aliases', async () => {
      const mockClient = mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1 },
          Response_Data: { Company: [company310] }
        });
      });

      const result = await getAllWorkdayCompanies(mockContext);

      expect(mockClient.Get_Workday_Companies).toHaveBeenCalledWith(
        {
          Get_Workday_Companies_Request: {
            Response_Filter: {
              Page: 1,
              Count: 999,
              As_Of_Entry_DateTime: expect.any(String),
            }
          }
        },
        expect.any(Function)
      );
      expect(result).toEqual([{
        workdayId: 'pga-wid',
        companyName: 'The Professional Golfers Association of America',
        companyReferenceId: '310',
        addressPrimary: '100 Avenue of the Champions, Palm Beach Gardens, FL 33418',
        publicAddresses: [
          '100 Avenue of the Champions, Palm Beach Gardens, FL 33418',
          'PO Box 109601, Palm Beach Gardens, FL 33410',
        ],
        emailAddresses: ['ap@pga.org'],
        phoneNumbers: ['(555) 123-4567'],
        financeAgentAliases: ['PGA of America'],
      }]);
    });

    it('ignores Integration_ID values from other systems', async () => {
      mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1 },
          Response_Data: { Company: company310 }
        });
      });

      const result = await getAllWorkdayCompanies(mockContext);

      expect(result[0].financeAgentAliases).toEqual(['PGA of America']);
      expect(result[0].financeAgentAliases).not.toContain('ignore-me');
    });

    it('pages when Total_Pages is greater than 1', async () => {
      const mockClient = mockCompaniesClient((request: any, callback: any) => {
        const page = request.Get_Workday_Companies_Request.Response_Filter.Page;
        callback(null, {
          Response_Results: { Total_Pages: 2 },
          Response_Data: {
            Company: page === 1
              ? [company310]
              : [{
                  Company_Reference: {
                    ID: [
                      { $attributes: { type: 'WID' }, $value: 'section-wid' },
                      { $attributes: { type: 'Company_Reference_ID' }, $value: '320' },
                    ]
                  },
                  Company_Data: {
                    Organization_Data: { Organization_Name: 'PGA Section' }
                  }
                }]
          }
        });
      });

      const result = await getAllWorkdayCompanies(mockContext);

      expect(mockClient.Get_Workday_Companies).toHaveBeenCalledTimes(2);
      expect(result.map((company) => company.workdayId)).toEqual(['pga-wid', 'section-wid']);
      expect(result[1].financeAgentAliases).toEqual([]);
      const firstAsOf = mockClient.Get_Workday_Companies.mock.calls[0][0]
        .Get_Workday_Companies_Request.Response_Filter.As_Of_Entry_DateTime;
      const secondAsOf = mockClient.Get_Workday_Companies.mock.calls[1][0]
        .Get_Workday_Companies_Request.Response_Filter.As_Of_Entry_DateTime;
      expect(firstAsOf).toEqual(expect.any(String));
      expect(secondAsOf).toBe(firstAsOf);
    });

    it('skips companies whose Organization_Active is false', async () => {
      mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1 },
          Response_Data: {
            Company: [
              company310,
              {
                Company_Reference: {
                  ID: [
                    { $attributes: { type: 'WID' }, $value: 'inactive-wid' },
                    { $attributes: { type: 'Company_Reference_ID' }, $value: '999' },
                  ]
                },
                Company_Data: {
                  Organization_Data: {
                    Organization_Name: 'Inactive Company',
                    Organization_Active: false,
                  }
                }
              }
            ]
          }
        });
      });

      const result = await getAllWorkdayCompanies(mockContext);

      expect(result.map((company) => company.workdayId)).toEqual(['pga-wid']);
    });

    it('returns no companies when Workday itself reports none', async () => {
      mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1, Total_Results: 0 },
          Response_Data: {},
        });
      });

      await expect(getAllWorkdayCompanies(mockContext)).resolves.toEqual([]);
    });

    it('returns no companies when every node is inactive', async () => {
      mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1, Total_Results: 1 },
          Response_Data: {
            Company: {
              Company_Reference: {
                ID: [
                  { $attributes: { type: 'WID' }, $value: 'inactive-wid' },
                  { $attributes: { type: 'Company_Reference_ID' }, $value: '999' },
                ]
              },
              Company_Data: {
                Organization_Data: {
                  Organization_Name: 'Inactive Company',
                  Organization_Active: false,
                }
              }
            }
          }
        });
      });

      await expect(getAllWorkdayCompanies(mockContext)).resolves.toEqual([]);
    });

    it('throws when Total_Results reports companies but Response_Data has none', async () => {
      mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1, Total_Results: 12 },
          Response_Data: {},
        });
      });

      await expect(getAllWorkdayCompanies(mockContext)).rejects.toThrow(
        'Get_Workday_Companies reported 12 companies but Response_Data had none'
      );
    });

    it('throws when company nodes are present but none parse', async () => {
      mockCompaniesClient((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1, Total_Results: 1 },
          Response_Data: {
            Company: {
              Company_Reference: { ID: { $attributes: { type: 'Company_Reference_ID' }, $value: '310' } },
              Company_Data: { Organization_Data: { Organization_Name: 'Dropped WID' } },
            }
          }
        });
      });

      await expect(getAllWorkdayCompanies(mockContext)).rejects.toThrow(
        'Get_Workday_Companies returned 1 company nodes but none parsed (1 unparsed, 0 inactive)'
      );
    });

    it('throws a sanitized error when Get_Workday_Companies is not authorized', async () => {
      const soapBody = '<?xml version="1.0" encoding="utf-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body><SOAP-ENV:Fault><faultcode>SOAP-ENV:Server.processingError</faultcode><faultstring>Processing error occurred. The task submitted is not authorized.</faultstring></SOAP-ENV:Fault></SOAP-ENV:Body></SOAP-ENV:Envelope>';
      mockCompaniesClient((_request: any, callback: any) => {
        callback({ body: soapBody }, null);
      });

      await expect(getAllWorkdayCompanies(mockContext)).rejects.toMatchObject({
        message: 'Processing error occurred. The task submitted is not authorized.'
      });
      await expect(getAllWorkdayCompanies(mockContext)).rejects.not.toHaveProperty('body');
    });
  });

  describe('getRelatedWorktagsForCostCenters', () => {
    const mockContext = {
      workdayConfig: {
        domain: 'test.workday.com',
        tenant: 'test-tenant',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        refreshToken: 'test-refresh-token'
      }
    };

    beforeEach(() => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ access_token: 'mock-access-token' })
      });
    });

    it('returns related LOB worktags keyed by cost center WID', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Related_Worktags_for_Worktags: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
        callback(null, {
          Response_Results: { Total_Pages: 1 },
          Response_Data: {
            Related_Worktags: {
              Related_Worktag_Reference: {
                ID: [
                  { $attributes: { type: 'WID' }, $value: 'cc-wid-1' },
                  { $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Building Services-PBG' }
                ]
              },
              Related_Worktags_Data: {
                Related_Worktags_by_Type_Data: {
                  Required_On_Transaction: true,
                  Default_Worktag_Data: {
                    Default_Worktag_Reference: {
                      ID: [{ $attributes: { type: 'Organization_Reference_ID' }, $value: 'LOB-Facilities' }]
                    }
                  }
                }
              }
            }
          }
        });
      });

      const result = await getRelatedWorktagsForCostCenters(mockContext, ['cc-wid-1']);

      expect(mockClient.Get_Related_Worktags_for_Worktags).toHaveBeenCalledWith(
        expect.objectContaining({
          Get_Related_Worktags_for_Worktags_Request: expect.objectContaining({
            Request_References: {
              Related_Worktag_Reference: [
                { ID: [{ $attributes: { type: 'WID' }, $value: 'cc-wid-1' }] }
              ]
            }
          })
        }),
        expect.any(Function)
      );
      expect(result.get('cc-wid-1')).toEqual({
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Facilities',
        allowedReferenceIds: [],
        defaultIds: [{ type: 'Organization_Reference_ID', value: 'LOB-Facilities' }],
        allowedIds: [],
      });
      expect(result.get('CC-Building Services-PBG')).toEqual(result.get('cc-wid-1'));
    });

    it('requests related worktags by cost center code when the id is not a WID', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Related_Worktags_for_Worktags: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      mockClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
        callback(null, { Response_Results: { Total_Pages: 1 }, Response_Data: { Related_Worktags: [] } });
      });

      await getRelatedWorktagsForCostCenters(mockContext, ['CC-Enterprise Technology']);

      expect(mockClient.Get_Related_Worktags_for_Worktags).toHaveBeenCalledWith(
        expect.objectContaining({
          Get_Related_Worktags_for_Worktags_Request: expect.objectContaining({
            Request_References: {
              Related_Worktag_Reference: [
                { ID: [{ $attributes: { type: 'Cost_Center_Reference_ID' }, $value: 'CC-Enterprise Technology' }] }
              ]
            }
          })
        }),
        expect.any(Function)
      );
    });

    it('returns an empty map when no cost center ids are provided', async () => {
      const result = await getRelatedWorktagsForCostCenters(mockContext, []);
      expect(result.size).toBe(0);
    });

    it('throws a sanitized error when related worktags are not authorized', async () => {
      const mockClient = {
        setSecurity: jest.fn(),
        setEndpoint: jest.fn(),
        Get_Related_Worktags_for_Worktags: jest.fn()
      };
      const { soap } = require('strong-soap');
      soap.createClient.mockImplementation((_wsdlPath: any, _options: any, callback: any) => {
        callback(null, mockClient);
      });

      const soapBody = '<?xml version="1.0" encoding="utf-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body><SOAP-ENV:Fault><faultcode>SOAP-ENV:Server.processingError</faultcode><faultstring>Processing error occurred. The task submitted is not authorized.</faultstring></SOAP-ENV:Fault></SOAP-ENV:Body></SOAP-ENV:Envelope>';
      mockClient.Get_Related_Worktags_for_Worktags.mockImplementation((_request: any, callback: any) => {
        callback({ body: soapBody }, null);
      });

      await expect(getRelatedWorktagsForCostCenters(mockContext, ['cc-wid-1'])).rejects.toMatchObject({
        message: 'Processing error occurred. The task submitted is not authorized.'
      });
      await expect(getRelatedWorktagsForCostCenters(mockContext, ['cc-wid-1'])).rejects.not.toHaveProperty('body');
    });
  });

});
