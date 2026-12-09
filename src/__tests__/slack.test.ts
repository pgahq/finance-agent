import { notifyEnrichmentResult, notifyResult } from '../lib/slack.js';

jest.mock('@pga/logger', () => ({
  debug: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
}));

const originalFetch = global.fetch;

interface SlackWebhookBody {
  blocks: Array<{
    type: string;
    text?: { text: string };
    elements?: Array<{ text: string }>;
  }>;
}

function postedSlackBody(fetchMock: jest.Mock, callIndex = 0): SlackWebhookBody {
  const [, options] = fetchMock.mock.calls[callIndex] as [string, { body: string }];
  return JSON.parse(options.body) as SlackWebhookBody;
}

function postedSlackTexts(fetchMock: jest.Mock): string {
  const body = postedSlackBody(fetchMock);
  return body.blocks.flatMap((block) => [
    ...(block.text?.text ? [block.text.text] : []),
    ...(block.elements?.map((element) => element.text) ?? []),
  ]).join('\n');
}

describe('notifyResult', () => {
  beforeEach(() => {
    process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.test/services/test';
    delete process.env.AWS_REGION;
    delete process.env.AWS_LAMBDA_LOG_GROUP_NAME;
    delete process.env.AWS_LAMBDA_LOG_STREAM_NAME;
    delete process.env.WORKDAY_UI_BASE_URL;
    delete process.env.WORKDAY_TENANT;
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.SLACK_WEBHOOK_URL;
    delete process.env.WORKDAY_UI_BASE_URL;
    delete process.env.WORKDAY_TENANT;
    jest.restoreAllMocks();
  });

  it('includes priorFailures on the Slack error payload', async () => {
    const error = Object.assign(new Error("You can't select this supplier to invoice this purchase order."), {
      priorFailures: [
        { attempt: 1, message: "Enter a Supplier's Invoice Number that isn't already in use..." },
        { attempt: 2, fallback: 'default supplier', message: "You can't select this supplier to invoice this purchase order." },
      ],
    });

    await notifyResult('create_invoice', 'error', 72000, { fileName: 'invoice.pdf' }, error);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain("*Error*\nYou can't select this supplier to invoice this purchase order.");
    expect(texts).toContain('*Prior submit failures*');
    expect(texts).toContain("Attempt 1: Enter a Supplier's Invoice Number that isn't already in use...");
    expect(texts).toContain("Attempt 2 (default supplier): You can't select this supplier to invoice this purchase order.");
    expect(texts).toContain('"fileName": "invoice.pdf"');
    expect(texts).not.toContain('"stack"');
    expect(texts).not.toContain('faultcode:');
    expect(texts).not.toContain('*Full error*');
  });

  it('shows a readable deadline message instead of the SDK abort text', async () => {
    const { ProcessorDeadlineError } = jest.requireActual('../lib/deadline.js');
    const error = new ProcessorDeadlineError('Processor deadline reached; aborting AI calls', { cause: new Error('Delay was aborted') });

    await notifyResult('create_invoice', 'error', 399070, { fileName: 'invoice.pdf' }, error);

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('ran out of time after 399.07s');
    expect(texts).toContain('The run ran out of time and stopped before finishing. Check Workday for any partial result before re-running it.');
    expect(texts).not.toContain('Delay was aborted');
    expect(texts).not.toContain('function ran *with error*');
  });

  it('renders the shadow clustering plan as readable lines instead of JSON', async () => {
    await notifyResult('create_invoice_shadow', 'success', 2000, {
      mode: 'shadow',
      attachments: ['invoice.pdf', 'packing.pdf', 'flyer.pdf'],
      wouldCreateInvoices: 1,
      clusters: [{ invoice: 'invoice.pdf (supplier_invoice, #INV-1)', supporting: ['packing.pdf (supporting: packing_slip)'] }],
      unrelated: ['flyer.pdf (unrelated)'],
      note: 'Shadow mode: nothing was written.',
      conversationUrl: 'https://app.intercom.com/a/inbox/abc/inbox/conversation/123',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('would create 1 invoice from 3 PDFs (shadow: nothing written)');
    expect(texts).toContain('*Invoice 1:* invoice.pdf (supplier_invoice, #INV-1)');
    expect(texts).toContain('↳ packing.pdf (supporting: packing_slip)');
    expect(texts).toContain('*Not attached:* flyer.pdf (unrelated)');
    expect(texts).toContain('Shadow mode: nothing was written.');
    expect(texts).not.toContain('"clusters"');
  });

  it('shows who triggered a failed run right after the error, not in the JSON details', async () => {
    await notifyResult('create_invoice', 'error', 1000, {
      fileName: 'invoice.pdf',
      triggeredByEmail: 'jcarey@pgahq.com',
      triggeredByName: 'Joe Carey',
    }, new Error('Create failed'));

    const body = postedSlackBody(global.fetch as jest.Mock);
    const errorIndex = body.blocks.findIndex((block) => block.text?.text === '*Error*\nCreate failed');
    expect(body.blocks[errorIndex + 1].text?.text).toBe('*Triggered by* Joe Carey (jcarey@pgahq.com)');
    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('"fileName": "invoice.pdf"');
    expect(texts).not.toContain('triggeredByEmail');
    expect(texts).not.toContain('triggeredByName');
  });

  it('shows the trigger email alone when no name was resolved', async () => {
    await notifyResult('create_invoice', 'error', 1000, {
      fileName: 'invoice.pdf',
      triggeredByEmail: 'jcarey@pgahq.com',
    }, new Error('Create failed'));

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Triggered by* jcarey@pgahq.com');
    expect(texts).not.toContain('triggeredByEmail');
  });

  it('omits the trigger line when no trigger email is known', async () => {
    await notifyResult('create_invoice', 'error', 1000, {
      fileName: 'invoice.pdf',
      triggeredByName: 'Joe Carey',
    }, new Error('Create failed'));

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).not.toContain('*Triggered by*');
    expect(texts).not.toContain('Joe Carey');
  });

  it('omits priorFailures when the error has none', async () => {
    await notifyResult('create_invoice', 'error', 1000, { fileName: 'invoice.pdf' }, new Error('Create failed'));

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Error*\nCreate failed');
    expect(texts).not.toContain('*Prior submit failures*');
  });

  it('shows the PO supplier with its PO and asks to confirm the PO number when the invoice names another company', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      supplier: {
        status: 'po',
        resolvedName: 'CLUB PRO GOLF GROUP LLC',
        isDefault: false,
        purchaseOrderNumber: 'PO-414373',
        review: 'Supplier set from PO-414373 (CLUB PRO GOLF GROUP LLC); the invoice names GOLF GEAR LTD, which does not look like the same company. Confirm the PO number.',
      },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Supplier* → CLUB PRO GOLF GROUP LLC (from PO-414373)');
    expect(texts).toContain('• Supplier set from PO-414373 (CLUB PRO GOLF GROUP LLC); the invoice names GOLF GEAR LTD, which does not look like the same company. Confirm the PO number.');
  });

  it('shows a PO named in the email or conversation and the invoice PO it replaced', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      extracted: {
        purchaseOrderNumber: 'PO-414373',
        purchaseOrderSource: 'conversation',
        invoicePurchaseOrderNumber: 'PO-411406',
      },
    });

    expect(postedSlackTexts(global.fetch as jest.Mock)).toContain('*PO #* → PO-414373 (from email or conversation; invoice shows PO-411406)');
  });

  it('labels an email code company with its code and flags a conflict with the verified bill-to', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      company: {
        status: 'email_resolved',
        appliedFrom: 'email',
        emailOrigin: 'code',
        appliedName: 'Kentucky Section PGA of America',
        appliedReferenceId: '2600',
        review: 'Company Kentucky Section PGA of America came from email coding 2600 but differs from the invoice bill-to company (The Professional Golfers Association of America); verify.',
      },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Company* → Kentucky Section PGA of America (from email coding `2600`)');
    expect(texts).toContain('differs from the invoice bill-to company');
  });

  it('labels a company the email names without a code', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      company: { status: 'email_resolved', appliedFrom: 'email', emailOrigin: 'name', appliedName: 'PGA Tournament Corporation, Inc.' },
    });

    expect(postedSlackTexts(global.fetch as jest.Mock)).toContain('*Company* → PGA Tournament Corporation, Inc. (named in email)');
  });

  it('flags a created invoice whose lines, freight, and tax miss the amount due', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-467011',
      amountMismatch: true,
      chargeCheck: ['Lines $342.50 + freight $0.00 + tax $28.26 = $370.76, but the amount due is $387.76. Review lines and header charges.'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('⚠️ *create_invoice* created `SUPIN-467011` with an amount mismatch (review before approving)');
    expect(texts).not.toContain('✅');
    expect(texts).toContain('*Amount Check*');
  });

  describe('multiple invoices in one PDF', () => {
    const message = 'PO-412640.pdf appears to contain 7 invoices (LBL20428245, LBL20453710, LBL20475512, LBL20488608, LBL20499004, LBL20508800, LBL20518206); only LBL20428245 was entered. Enter the rest manually.';
    const multipleInvoices = { fileName: 'PO-412640.pdf', invoiceNumbers: ['LBL20428245', 'LBL20453710'], message };

    it('flags a created invoice and shows the review note after Changes', async () => {
      await notifyResult('create_invoice', 'success', 12000, {
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-467351',
        multipleInvoices,
      });

      const texts = postedSlackTexts(global.fetch as jest.Mock);
      expect(texts).toContain('⚠️ *create_invoice* created `SUPIN-467351` from a PDF with more than one invoice (enter the rest manually)');
      expect(texts).not.toContain('✅');
      expect(texts).toContain(`*Multiple invoices in one PDF*\n${message}`);
      expect(texts.indexOf('*Changes*')).toBeLessThan(texts.indexOf('*Multiple invoices in one PDF*'));
    });

    it('keeps the amount mismatch headline and still shows the note', async () => {
      await notifyResult('create_invoice', 'success', 12000, {
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-467351',
        amountMismatch: true,
        chargeCheck: ['Lines $1.00 + freight $0.00 + tax $0.00 = $1.00, but the amount due is $2.00. Review lines and header charges.'],
        multipleInvoices,
      });

      const texts = postedSlackTexts(global.fetch as jest.Mock);
      expect(texts).toContain('with an amount mismatch (review before approving)');
      expect(texts).toContain('*Multiple invoices in one PDF*');
    });

    it('shows the note on a resend that was skipped for manual review', async () => {
      await notifyResult('create_invoice', 'success', 12000, {
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-467351',
        skipped: true,
        needsManualReview: true,
        skipReason: 'Invoice SUPIN-467351 is Approved (paid); re-sent documents need manual review.',
        multipleInvoices,
      });

      const texts = postedSlackTexts(global.fetch as jest.Mock);
      expect(texts).toContain('needs manual review for `SUPIN-467351` (resend not applied)');
      expect(texts).toContain(`*Multiple invoices in one PDF*\n${message}`);
    });

    it('escapes supplier-controlled text and shows nothing without a message', async () => {
      await notifyResult('create_invoice', 'success', 12000, {
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-1',
        multipleInvoices: { message: 'a<b>&c.pdf appears to contain 2 invoices (<1>, <2>); only <1> was entered. Enter the rest manually.' },
      });
      expect(postedSlackTexts(global.fetch as jest.Mock)).toContain('a&lt;b&gt;&amp;c.pdf appears to contain 2 invoices (&lt;1&gt;, &lt;2&gt;)');

      (global.fetch as jest.Mock).mockClear();
      await notifyResult('create_invoice', 'success', 12000, {
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-2',
        multipleInvoices: { message: ' ' },
      });
      const texts = postedSlackTexts(global.fetch as jest.Mock);
      expect(texts).not.toContain('Multiple invoices in one PDF');
      expect(texts).toContain('✅ *create_invoice* created `SUPIN-2`');
    });
  });

  it('renders create success as Changes, not a JSON dump', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      conversationId: '1234567890',
      conversationUrl: 'https://app.intercom.com/a/inbox/c722leqk/inbox/conversation/1234567890',
      attachment: { fileName: 'Invoices -1-.PDF', contentType: 'application/pdf', sizeBytes: 33915, includedInline: true },
      supplier: { status: 'found', resolvedName: 'ACUSHNET COMPANY', isDefault: false },
      company: {
        status: 'different',
        appliedFrom: 'recommended',
        appliedName: 'PGA Foundation Inc',
        appliedId: 'company-wid',
        recommendedName: 'PGA Foundation Inc',
      },
      extracted: { invoiceDate: '2026-08-21', amountDue: '$448.92' },
      assigneeName: 'Joe Carey',
      assigneeEmail: 'jcarey@pgahq.com',
      assigneeWorkdayId: 'wid-jcarey',
      lineCount: 3,
      priorFailures: [
        { attempt: 1, message: "Enter a Supplier's Invoice Number that isn't already in use..." },
      ],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('created `SUPIN-412727`');
    expect(texts).toContain('*Workday Invoice* → `SUPIN-412727`');
    expect(texts).toContain('*Changes*');
    expect(texts).toContain('*Supplier* → ACUSHNET COMPANY (identified)');
    expect(texts).toContain('*Company* → PGA Foundation Inc (from invoice bill-to)');
    expect(texts).toContain('*Invoice Date* → 2026-08-21');
    expect(texts).toContain('*Amount Due* → $448.92');
    expect(texts).toContain('*Assignee* → Joe Carey (jcarey@pgahq.com)');
    expect(texts).toContain('*Prior submit failures*');
    expect(texts).toContain("Attempt 1: Enter a Supplier's Invoice Number that isn't already in use...");
    expect(texts).toContain('"invoiceNumber": "SUPIN-412727"');
    expect(texts).toContain('"invoiceWID": "new-invoice-wid"');
    expect(texts).toContain('"fileName": "Invoices -1-.PDF"');
    expect(texts).toContain('"conversationId": "1234567890"');
    expect(texts).not.toContain('"resolvedName"');
    expect(texts).not.toContain('conversationUrl');
  });

  it('shows the printed due date next to the invoice date and payment terms on create', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-470100',
      extracted: { invoiceDate: '2026-10-10', dueDate: '2026-11-11', purchaseOrderNumber: 'PO-413821', paymentTerms: 'Net 30' },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Invoice Date* → 2026-10-10\n• *Due Date* → 2026-11-11');
    expect(texts).toContain('*Payment Terms* → Net 30');
  });

  it('shows the Workday payment term when it reads differently from the printed one, and escapes it', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-470102',
      extracted: { paymentTerms: '30 NET (no Workday match; "<!here> 3% 30 Net 30" was not used because the invoice shows no discount)' },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Payment Terms* → 30 NET (no Workday match; "&lt;!here&gt; 3% 30 Net 30" was not used');
  });

  it('marks a printed due date that was not sent to Workday and lists why under fallbacks', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-470101',
      extracted: { invoiceDate: '2026-10-10', dueDate: '2026-11-11', dueDateNotApplied: true },
      appliedFallbacks: ['omitted due date'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Due Date* → not applied (invoice shows 2026-11-11)');
    expect(texts).toContain('omitted due date');
  });

  it('shows a PO taken from an Intercom note with its line and the invoice PO it replaced', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465824',
      extracted: {
        purchaseOrderNumber: 'PO-413672',
        purchaseOrderSource: 'note',
        purchaseOrderLine: 7,
        invoicePurchaseOrderNumber: 'PO-411406',
      },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*PO #* → PO-413672 Line 7 (from Intercom note; invoice shows PO-411406)');
  });

  it('shows the email PO a note PO replaced when the invoice shows no PO', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465824',
      extracted: {
        purchaseOrderNumber: 'PO-413672',
        purchaseOrderSource: 'note',
        emailPurchaseOrderNumber: 'PO-411406',
      },
    });

    expect(postedSlackTexts(global.fetch as jest.Mock)).toContain('*PO #* → PO-413672 (from Intercom note; email shows PO-411406)');
  });

  it('says when the PO coded the lines without linking them', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465824',
      extracted: { purchaseOrderNumber: 'PO-411406', purchaseOrderNotLinked: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*PO #* → PO-411406 · coded from PO, not linked to PO lines');
  });

  it('shows the unchanged supplier invoice number and fallback supplier on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      supplier: { status: 'found', resolvedName: 'Safari', isDefault: false },
      extracted: { suppliersInvoiceNumber: '12345' },
      appliedFallbacks: ['default supplier'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Supplier Invoice #* → 12345');
    expect(texts).toContain('*Fallbacks Applied*\n• default supplier');
  });

  it('shows corrected tax and cleared freight on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465719',
      supplier: { status: 'found', resolvedName: 'BearCom', isDefault: false },
      extracted: { taxAmount: '510.86', freightCleared: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Freight* → none');
    expect(texts).toContain('*Tax* → 510.86');
  });

  it('lists repeated-line and line-total review notes on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465991',
      lineReview: [
        'Repeated line review: Removed line "PSO-RISK-ADVISORY - Consultant" ($5,500.00) because table 1 repeats the charges in table 2.',
        'Line total review: Invoice lines total $6,750.00, but the amount due $5,000.00 less freight $0.00 and tax $0.00 is $5,000.00.',
      ],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Line review*\n• Repeated line review: Removed line "PSO-RISK-ADVISORY - Consultant"');
    expect(texts).toContain('\n• Line total review: Invoice lines total $6,750.00');
    expect(texts).not.toContain('"lineReview"');
  });

  it('shows the submitted non-USD currency under Amount Due on create success, and the USD fallback under Fallbacks Applied', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-400001',
      extracted: { amountDue: '€8,573.40', currency: 'EUR' },
    });
    let texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('• *Amount Due* → €8,573.40\n• *Currency* → EUR');

    (global.fetch as jest.Mock).mockClear();
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-400002',
      extracted: { amountDue: '€8,573.40' },
      appliedFallbacks: ['fallback currency USD instead of EUR (the supplier does not accept EUR)'],
    });
    texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).not.toContain('*Currency*');
    expect(texts).toContain('fallback currency USD instead of EUR (the supplier does not accept EUR)');
  });

  it('shows the deposit under Amount Due and in its own section on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-470584',
      supplier: { status: 'found', resolvedName: 'Activity Planners Inc', isDefault: false },
      extracted: { amountDue: '$34,429.50', amountDueNote: '90% deposit of $38,255.00' },
      deposit: ['Advance Deposit Due: $34,429.50 is 90% of $38,255.00. Submitted as one deposit line, not the printed lines.'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Amount Due* → $34,429.50 (90% deposit of $38,255.00)');
    expect(texts).toContain('*Deposit*\n• Advance Deposit Due: $34,429.50 is 90% of $38,255.00. Submitted as one deposit line, not the printed lines.');
    expect(texts).not.toContain('"deposit"');
  });

  it('shows why a deposit was not applied and keeps a plain Amount Due', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-470584',
      extracted: { amountDue: '$34,429.50' },
      deposit: ['Deposit or partial payment not applied: no PO line is for $34,429.50.'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Amount Due* → $34,429.50\n');
    expect(texts).toContain('*Deposit*\n• Deposit or partial payment not applied: no PO line is for $34,429.50.');
  });

  it('shows a remaining-balance invoice under Amount Due and in its own section', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-471692',
      extracted: { amountDue: '$5,909.50', amountDueNote: 'remaining balance of $23,887.00' },
      balanceInvoice: ['Remaining-balance invoice not applied: no PO line is for $5,909.50.'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Amount Due* → $5,909.50 (remaining balance of $23,887.00)');
    expect(texts).toContain('*Balance invoice*\n• Remaining-balance invoice not applied: no PO line is for $5,909.50.');
    expect(texts).not.toContain('"balanceInvoice"');
  });

  it('lists each budget the invoice was split into on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-468509',
      lineCount: 2,
      budgetSplit: [
        "$15,000.00 Chris Kulinski's Budget (Cost Center CC-Recruitment, Spend Category SC-Sponsorships)",
        '$20,000.00 Brand & Marketing (Cost Center CC-Brand, Spend Category SC-Advertising)',
      ],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain("*Coding split*\n• $15,000.00 Chris Kulinski's Budget (Cost Center CC-Recruitment, Spend Category SC-Sponsorships)");
    expect(texts).toContain('\n• $20,000.00 Brand &amp; Marketing (Cost Center CC-Brand, Spend Category SC-Advertising)');
    expect(texts).not.toContain('"budgetSplit"');
  });

  it('escapes invoice text in line review notes and keeps a long note from hiding the next one', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465991',
      lineReview: [
        `Repeated line review: Removed line "<!channel> <https://x.test|pay> & co" ${'x'.repeat(4000)}`,
        'Line total review: Invoice lines total $6,750.00.',
      ],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('Removed line "&lt;!channel&gt; &lt;https://x.test|pay&gt; &amp; co"');
    expect(texts).not.toContain('<!channel>');
    expect(texts).toContain('…\n• Line total review: Invoice lines total $6,750.00.');
  });

  it('shows at most five line review notes and never cuts an escaped character in half', async () => {
    const ampersandAtCut = `${'a'.repeat(570)}&${'b'.repeat(100)}`;
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465991',
      lineReview: [ampersandAtCut, ...Array.from({ length: 9 }, (_, index) => `Note ${index + 2}`)],
    });

    const section = postedSlackBody(global.fetch as jest.Mock).blocks
      .find((block) => block.text?.text.startsWith('*Line review*'))!.text!.text;
    expect(section).toContain('• Note 5');
    expect(section).not.toContain('Note 6');
    expect(section).toMatch(/a…\n• Note 2/);
    expect(section).not.toMatch(/&[a-z]*…/);
  });

  it('never leaves half an emoji when truncating a line review note', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465991',
      lineReview: [`${'a'.repeat(571)}😀${'b'.repeat(100)}`, 'Note 2', 'Note 3', 'Note 4', 'Note 5'],
    });

    const section = postedSlackBody(global.fetch as jest.Mock).blocks
      .find((block) => block.text?.text.startsWith('*Line review*'))!.text!.text;
    expect(section).toMatch(/a…\n• Note 2/);
    expect(section).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('omits the line review section on a skipped resend', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-465991',
      skipped: true,
      skipReason: 'No documents newer than the last processing of SUPIN-465991.',
      lineReview: ['Line total review: Invoice lines total $11,000.00.'],
    });

    expect(postedSlackTexts(global.fetch as jest.Mock)).not.toContain('*Line review*');
  });

  it('lists clustered files and unrelated docs on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      attachment: { fileName: 'invoice.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
      attachments: [
        { fileName: 'invoice.pdf', kind: 'supplier_invoice' },
        { fileName: 'packing-slip.pdf', kind: 'supporting' },
      ],
      unrelatedAttachments: ['other.pdf'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('"fileName": "invoice.pdf"');
    expect(texts).toContain('invoice.pdf (supplier_invoice)');
    expect(texts).toContain('packing-slip.pdf (supporting)');
    expect(texts).toContain('"unrelatedAttachments"');
  });

  it('names older copies of a document that were not attached', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      attachment: { fileName: 'invoice.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
      supersededAttachments: ['invoice-old.pdf'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('"supersededAttachments"');
    expect(texts).toContain('invoice-old.pdf');
  });

  it('names attached files the agent could not open', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      attachment: { fileName: 'invoice.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
      unreadableAttachments: ['backup.xlsx'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Not read*');
    expect(texts).toContain('backup.xlsx could not be opened; nothing was read from it');
  });

  it('announces resend updates with an updated headline', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      updated: true,
      attachment: { fileName: 'v2.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('updated `SUPIN-412727`');
    expect(texts).not.toContain('created `SUPIN-412727`');
  });

  it('renders resend skips with the skip reason', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      skipped: true,
      skipReason: 'No documents newer than the last processing of SUPIN-412727.',
      attachment: { fileName: 'v2.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('skipped resend for `SUPIN-412727`');
    expect(texts).not.toContain('created `SUPIN-412727`');
    expect(texts).toContain('*Skipped*');
    expect(texts).toContain('No documents newer than the last processing of SUPIN-412727.');
    expect(texts).toContain('"skipped": true');
  });

  it('flags resends that need manual review in the headline instead of saying created', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      skipped: true,
      needsManualReview: true,
      skipReason: 'Invoice SUPIN-412727 is Approved (paid); re-sent documents need manual review.',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('needs manual review for `SUPIN-412727`');
    expect(texts).not.toContain('created `SUPIN-412727`');
    expect(texts).toContain('re-sent documents need manual review.');
  });

  it('says a credit memo was created as a credit adjustment against the original invoice', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'a'.repeat(32),
      invoiceNumber: 'SUPIN-400010',
      creditAdjustment: { line: 'Entered as a credit adjustment against SUPIN-400001 (supplier invoice number LNS-90210).' },
      attachment: { fileName: 'credit_memo.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('created credit adjustment `SUPIN-400010`');
    expect(texts).toContain('*Workday Credit Adjustment*');
    expect(texts).toContain('Entered as a credit adjustment against SUPIN-400001 (supplier invoice number LNS-90210).');
    expect(texts).not.toContain('*Workday Invoice*');
  });

  it('says when a credit adjustment was entered without an original invoice', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'a'.repeat(32),
      invoiceNumber: 'SUPIN-400010',
      creditAdjustment: { line: 'Entered as a credit adjustment. No original invoice was linked: the credit memo and the conversation do not name an original invoice.' },
    });

    expect(postedSlackTexts(global.fetch as jest.Mock)).toContain('No original invoice was linked');
  });

  it('tells AP to enter a credit memo manually when the agent cannot book it', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      creditMemoManualEntry: { reason: 'no adjustment reason is configured for the agent' },
      attachment: { fileName: 'credit_memo.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('found a credit memo it cannot book');
    expect(texts).toContain('Not created: no adjustment reason is configured for the agent.');
    expect(texts).toContain('enter this one in Workday manually');
    expect(texts).not.toContain('created `');
  });

  it('tells AP to enter several statements manually when the agent cannot book them', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      statementSeriesManualEntry: { reason: 'the two reads of the statements disagree', statements: ['sep.pdf', 'oct.pdf'] },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('found several statements it cannot book');
    expect(texts).toContain('*Statement series*');
    expect(texts).toContain('Not created: the two reads of the statements disagree.');
    expect(texts).toContain('Statements: sep.pdf, oct.pdf');
    expect(texts).toContain('Nothing was written to Workday');
    expect(texts).not.toContain('created `');
  });

  it('says when a statement was skipped because a later statement already paid it', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      statementSeriesSettled: ['sep.pdf (statement dated 2026-09-25) is fully covered by payments on a later statement, so no invoice was created for it.'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('skipped a statement already paid by a later statement');
    expect(texts).toContain('is fully covered by payments on a later statement');
  });

  it('shows what each statement bills and the double-payment leads on a created statement invoice', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'a'.repeat(32),
      invoiceNumber: 'SUPIN-400020',
      statementSeries: ['Billed $140.00: the 2026-09-25 statement balance of $1,000.00 less $860.00 paid.', 'Check SUPIN-399999 ($860.00) before approving: it may be the same payment.'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('created `SUPIN-400020`');
    expect(texts).toContain('*Statement series*');
    expect(texts).toContain('Billed $140.00');
    expect(texts).toContain('may be the same payment');
  });

  it('keeps resend headlines when Workday returned only a WID', async () => {
    await notifyResult('create_invoice', 'success', 1000, {
      invoiceWID: 'b'.repeat(32),
      skipped: true,
      skipReason: 'No documents or messages newer than the last processing.',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain(`skipped resend for \`${'b'.repeat(32)}\` (nothing new)`);
    expect(texts).not.toContain('function ran');
  });

  it('labels a canceled invoice that was not replaced instead of saying nothing new', async () => {
    await notifyResult('create_invoice', 'success', 1000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-1',
      skipped: true,
      canceledNotReplaced: true,
      skipReason: 'Invoice SUPIN-1 was canceled and no newer document for it arrived, so no replacement was created.',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('skipped resend for `SUPIN-1` (canceled; not replaced)');
    expect(texts).not.toContain('nothing new');
  });

  it('says another run is processing when a claim was already held', async () => {
    await notifyResult('create_invoice', 'success', 1000, {
      skipped: true,
      inProgressElsewhere: true,
      skipReason: 'Another run is already processing supplier invoice INV-1 for this conversation; skipped to avoid a duplicate.',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('skipped resend (another run is processing it)');
  });

  it('says a reimbursement packet needs manual entry and that nothing was written', async () => {
    await notifyResult('create_invoice', 'success', 9000, {
      reimbursementManualEntry: {
        reason: 'the reimbursement form prints no Amount to Pay',
        payeeName: 'Morgan <T> Ellery',
        emailAmount: '$900.00',
      },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('found a reimbursement packet it cannot book; enter it manually (no invoice created)');
    expect(texts).toContain('Not created: the reimbursement form prints no Amount to Pay.');
    expect(texts).toContain('Payee on the form: Morgan &lt;T&gt; Ellery');
    expect(texts).toContain('Amount in the email: $900.00');
    expect(texts).toContain('Nothing was written to Workday. Before entering this reimbursement manually, check this conversation for an invoice already created from the form');
    expect(texts).not.toContain('function ran');
  });

  it('says an unconfirmed amount, payee, or email amount is not confirmed instead of showing a guess', async () => {
    await notifyResult('create_invoice', 'success', 9000, {
      reimbursementManualEntry: {
        reason: "the reads of the packet did not give one confirmed Amount to Pay, and the form's own totals could not confirm it (the column totals do not add up to the form total)",
        notConfirmed: ['payeeName', 'formAmount', 'emailAmount'],
      },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('Not created: the reads of the packet did not give one confirmed Amount to Pay');
    expect(texts).toContain('Payee on the form: not confirmed. Read it from the form.');
    expect(texts).toContain('Amount to Pay on the form: not confirmed. Read it from the form.');
    expect(texts).toContain('Amount in the email: not confirmed. Read it from the email.');
    expect(texts).not.toMatch(/\$\d/);
    expect(texts).toContain('Nothing was written to Workday.');
  });

  it('shows the payee and approved amount of a booked reimbursement', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412729',
      reimbursement: [
        'Payee: MORGAN T ELLERY (S-000123), matched by name',
        "Amount: $1,000.00 from the form's Amount to Pay",
        'Receipts and folios were not booked as invoice lines.',
      ],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('created `SUPIN-412729`');
    expect(texts).toContain('*Reimbursement*');
    expect(texts).toContain("• Amount: $1,000.00 from the form's Amount to Pay");
  });

  it('names the canceled invoice a new create replaces', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412728',
      replacesCanceledInvoice: 'SUPIN-412727',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('created `SUPIN-412728`');
    expect(texts).toContain('"replacesCanceledInvoice": "SUPIN-412727"');
  });

  it('surfaces registry sync failures on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      registrySync: 'failed',
      attachment: { fileName: 'invoice.pdf', contentType: 'application/pdf', sizeBytes: 100, includedInline: true },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('"registrySync": "failed"');
  });

  it('renders the amount check on create success', async () => {
    const removal = 'Removed invoice line "PRO 52118 - Linehaul - 42,000 lbs" ($4,595.00): that amount is already on the header Freight_Amount.';
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      chargeCheck: [removal],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain(`*Amount Check*\n• ${removal}`);
  });

  it('caps the number of amount-check sections and keeps the last check', async () => {
    const removals = [1, 2, 3, 4, 5].map((n) => `Removed invoice line "Sales Tax ${n}" ($1.00): that amount is already on the header Tax_Amount.`);
    const mismatch = 'Lines $10.00 + freight $0.00 + tax $5.00 = $15.00, but the amount due is $12.00. Review lines and header charges.';
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      chargeCheck: [...removals, mismatch],
    });

    const sections = postedSlackBody(global.fetch as jest.Mock).blocks
      .map((block) => block.text?.text ?? '')
      .filter((text) => text.startsWith('*Amount Check*') || text.startsWith('• '));
    expect(sections).toHaveLength(4);
    expect(sections[2]).toBe('• 3 more amount-check notes are in the Workday note.');
    expect(sections[3]).toBe(`• ${mismatch}`);
  });

  it('escapes invoice text and caps each amount-check line so the mismatch stays visible', async () => {
    const removal = `Removed invoice line "<!channel> ${'x'.repeat(2000)}" ($15.00): that amount is already on the header Freight_Amount.`;
    const mismatch = 'Lines $115.00 + freight $15.00 + tax $0.00 = $130.00, but the amount due is $115.00. Review lines and header charges.';
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      chargeCheck: [removal, mismatch],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('&lt;!channel&gt;');
    expect(texts).not.toContain('<!channel>');
    expect(texts).toContain(`• ${mismatch}`);
    const sections = postedSlackBody(global.fetch as jest.Mock).blocks
      .map((block) => block.text?.text ?? '')
      .filter((text) => text.includes('Removed invoice line'));
    expect(sections[0].length).toBeLessThanOrEqual('*Amount Check*\n• '.length + 500);
  });

  it('omits the Workday invoice number on create when Invoice_Number is missing', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      supplier: { status: 'found', resolvedName: 'ACUSHNET COMPANY', isDefault: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('function ran *successfully* in 12.00s');
    expect(texts).not.toContain('created `');
    expect(texts).not.toContain('Workday Invoice');
    expect(texts).not.toContain('"invoiceNumber"');
    expect(texts).toContain('"invoiceWID": "new-invoice-wid"');
  });

  it('truncates stacked prior submit failures on create success', async () => {
    await notifyResult('create_invoice', 'success', 12000, {
      invoiceWID: 'new-invoice-wid',
      priorFailures: [1, 2, 3].map((attempt) => ({
        attempt,
        message: 'x'.repeat(1000),
      })),
    });

    const priorBlock = postedSlackBody(global.fetch as jest.Mock).blocks.find((block) =>
      block.text?.text?.startsWith('*Prior submit failures*')
    );
    expect(priorBlock?.text?.text?.length).toBeLessThanOrEqual(2900);
    expect(priorBlock?.text?.text?.endsWith('…')).toBe(true);
  });

  it('adds an Intercom conversation link next to CloudWatch logs', async () => {
    process.env.AWS_REGION = 'us-east-1';
    process.env.AWS_LAMBDA_LOG_GROUP_NAME = '/aws/lambda/create-invoice';
    process.env.AWS_LAMBDA_LOG_STREAM_NAME = '2026/01/01/[$LATEST]abc';

    await notifyResult(
      'create_invoice',
      'error',
      1000,
      {
        fileName: 'invoice.pdf',
        conversationId: '1234567890',
        conversationUrl: 'https://app.intercom.com/a/inbox/jyi16dpc/inbox/conversation/1234567890',
      },
      new Error('Create failed')
    );

    const links = postedSlackBody(global.fetch as jest.Mock).blocks.at(-1)?.elements?.[0]?.text;
    expect(links).toContain('<https://app.intercom.com/a/inbox/jyi16dpc/inbox/conversation/1234567890|View Intercom conversation>');
    expect(links).toContain('View CloudWatch logs');
  });

  it('omits the Intercom link when no conversation URL is provided', async () => {
    await notifyResult('create_invoice', 'success', 1000, { invoiceWID: 'new-invoice-wid' });

    const body = postedSlackBody(global.fetch as jest.Mock);
    const texts = body.blocks.flatMap((block) => block.elements?.map((element) => element.text) ?? []);
    expect(texts.join('\n')).not.toContain('View Intercom conversation');
  });

  it('prints remaining error details besides conversationUrl', async () => {
    await notifyResult(
      'enrich_invoice',
      'error',
      1000,
      {
        workdayId: 'invoice-wid',
        fileName: 'invoice.pdf',
        note: 'Workday returned "The task submitted is not authorized"; not retrying this Lambda invocation.',
        conversationUrl: 'https://app.intercom.com/a/inbox/jyi16dpc/inbox/conversation/123',
      },
      new Error('Create failed')
    );

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('"workdayId": "invoice-wid"');
    expect(texts).toContain('"fileName": "invoice.pdf"');
    expect(texts).toContain('not retrying this Lambda invocation');
    expect(texts).not.toContain('conversationUrl');
  });

  it('links the created invoice in implementation Workday', async () => {
    process.env.WORKDAY_UI_BASE_URL = 'https://impl.workday.com';
    process.env.WORKDAY_TENANT = 'pgahq';

    await notifyResult('create_invoice', 'success', 1000, {
      invoiceWID: 'a1b2c3d4e5f678901234567890abcdef',
      invoiceNumber: 'SUPIN-412727',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    const implUrl = 'https://impl.workday.com/pgahq/d/inst/deeplink/a1b2c3d4e5f678901234567890abcdef.htmld';
    expect(texts).toContain(`*Workday Invoice* → <${implUrl}|SUPIN-412727>`);
    expect(texts).toContain(`<${implUrl}|View in Workday>`);
    expect(texts).not.toContain('www.myworkday.com');
  });

  it('links the created invoice in production Workday', async () => {
    process.env.WORKDAY_UI_BASE_URL = 'https://www.myworkday.com';
    process.env.WORKDAY_TENANT = 'pgahq';

    await notifyResult('create_invoice', 'success', 1000, {
      invoiceWID: 'a1b2c3d4e5f678901234567890abcdef',
      invoiceNumber: 'SUPIN-412727',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    const prodUrl = 'https://www.myworkday.com/pgahq/d/inst/deeplink/a1b2c3d4e5f678901234567890abcdef.htmld';
    expect(texts).toContain(`*Workday Invoice* → <${prodUrl}|SUPIN-412727>`);
    expect(texts).toContain(`<${prodUrl}|View in Workday>`);
    expect(texts).not.toContain('impl.workday.com');
  });

  it('adds a Workday footer link when Invoice_Number is missing', async () => {
    process.env.WORKDAY_UI_BASE_URL = 'https://impl.workday.com';
    process.env.WORKDAY_TENANT = 'pgahq';

    await notifyResult('create_invoice', 'success', 1000, {
      invoiceWID: 'a1b2c3d4e5f678901234567890abcdef',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).not.toContain('Workday Invoice');
    expect(texts).toContain(
      '<https://impl.workday.com/pgahq/d/inst/deeplink/a1b2c3d4e5f678901234567890abcdef.htmld|View in Workday>'
    );
  });

  it('adds a Workday footer link on enrich errors that have a WID', async () => {
    process.env.WORKDAY_UI_BASE_URL = 'https://www.myworkday.com';
    process.env.WORKDAY_TENANT = 'pgahq';

    await notifyResult(
      'enrich_invoice',
      'error',
      1000,
      { workdayId: 'a1b2c3d4e5f678901234567890abcdef' },
      new Error('Enrich failed')
    );

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain(
      '<https://www.myworkday.com/pgahq/d/inst/deeplink/a1b2c3d4e5f678901234567890abcdef.htmld|View in Workday>'
    );
  });

  it('omits the Workday link when the UI base URL is not configured', async () => {
    await notifyResult('create_invoice', 'success', 1000, {
      invoiceWID: 'a1b2c3d4e5f678901234567890abcdef',
      invoiceNumber: 'SUPIN-412727',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Workday Invoice* → `SUPIN-412727`');
    expect(texts).not.toContain('View in Workday');
    expect(texts).not.toContain('d/inst/deeplink');
  });
});

describe('notifyEnrichmentResult', () => {
  beforeEach(() => {
    process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.test/services/test';
    delete process.env.AWS_REGION;
    delete process.env.AWS_LAMBDA_LOG_GROUP_NAME;
    delete process.env.AWS_LAMBDA_LOG_STREAM_NAME;
    delete process.env.WORKDAY_UI_BASE_URL;
    delete process.env.WORKDAY_TENANT;
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.SLACK_WEBHOOK_URL;
    delete process.env.WORKDAY_UI_BASE_URL;
    delete process.env.WORKDAY_TENANT;
    jest.restoreAllMocks();
  });

  it('includes prior submit failures on a successful enrichment message', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
      priorFailures: [
        { attempt: 1, message: 'The invoice date must be the first day of the month.' },
      ],
    });

    const body = postedSlackBody(global.fetch as jest.Mock);
    const texts = body.blocks.flatMap((block) => [
      ...(block.text?.text ? [block.text.text] : []),
      ...(block.elements?.map((element) => element.text) ?? []),
    ]);
    expect(texts.join('\n')).toContain('*Prior submit failures*');
    expect(texts.join('\n')).toContain('Attempt 1: The invoice date must be the first day of the month.');
    expect(texts.join('\n')).toContain('*Workday Invoice* → `INV-1`');
  });

  it('shows the budget split, or why it was not applied, on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-468509',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
      budgetSplit: ['$15,000.00 Recruitment (Cost Center CC-Recruitment)', '$20,000.00 Brand & Marketing (Cost Center CC-Brand)'],
    });
    let texts = postedSlackBody(global.fetch as jest.Mock).blocks.map((block) => block.text?.text ?? '').join('\n');
    expect(texts).toContain('*Coding split*\n• $15,000.00 Recruitment (Cost Center CC-Recruitment)');
    expect(texts).toContain('• $20,000.00 Brand &amp; Marketing (Cost Center CC-Brand)');

    (global.fetch as jest.Mock).mockClear();
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-468509',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
      budgetSplitReview: 'The email splits the cost across 2 budgets (A; B), but the budget percentages total 90%.',
    });
    texts = postedSlackBody(global.fetch as jest.Mock).blocks.map((block) => block.text?.text ?? '').join('\n');
    expect(texts).toContain('*Budget split review*\n• The email splits the cost across 2 budgets (A; B), but the budget percentages total 90%.');
    expect(texts).not.toContain('*Coding split*');
  });

  it('shows the line review notes on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-468509',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
      lineReview: ['Supplier summary review: The supplier\'s summary bills A & B.', 'Rate-only rows review: Row "X" prints a rate but no amount.'],
    });
    const texts = postedSlackBody(global.fetch as jest.Mock).blocks.map((block) => block.text?.text ?? '').join('\n');
    expect(texts).toContain('*Line review*\n• Supplier summary review: The supplier\'s summary bills A &amp; B.');
    expect(texts).toContain('• Rate-only rows review: Row "X" prints a rate but no amount.');
  });

  it('shows the PO supplier and the email PO that replaced the invoice PO on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-470001',
      canModify: true,
      supplier: {
        status: 'different',
        resolvedName: 'GOLF GEAR LTD',
        isDefault: false,
        purchaseOrder: {
          name: 'CLUB PRO GOLF GROUP LLC',
          purchaseOrderNumber: 'PO-414373',
          review: 'Supplier set from PO-414373 (CLUB PRO GOLF GROUP LLC); the invoice names GOLF GEAR LTD, which does not look like the same company. Confirm the PO number.',
        },
      },
      extracted: { purchaseOrderNumber: 'PO-414373', invoicePurchaseOrderNumber: 'PO-411406' },
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Supplier* → CLUB PRO GOLF GROUP LLC (from PO-414373)');
    expect(texts).not.toContain('GOLF GEAR LTD (was:');
    expect(texts).toContain('Confirm the PO number.');
    expect(texts).toContain('*PO #* → PO-414373 (from email; invoice shows PO-411406)');
  });

  it('shows the printed due date on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-470102',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'IBS', isDefault: false },
      extracted: { invoiceDate: '2026-10-10', dueDate: '2026-11-11' },
      fallbacks: { defaultSupplier: false },
    });

    expect(postedSlackTexts(global.fetch as jest.Mock)).toContain('*Invoice Date* → 2026-10-10\n• *Due Date* → 2026-11-11');
  });

  it('lists the due date under Analysis, not Changes, when enrich only annotates', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-470104',
      canModify: false,
      supplier: { status: 'not_found', isDefault: false },
      extracted: { invoiceDate: '2026-10-10', dueDate: '2026-11-11' },
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('_Invoice modification disabled — notes only_');
    expect(texts).toContain('*Analysis*');
    expect(texts).toContain('*Due Date* → 2026-11-11');
    expect(texts).not.toContain('*Changes*');
  });

  it('marks a due date earlier than the invoice date as not applied on enrich', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-470103',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'IBS', isDefault: false },
      extracted: { invoiceDate: '2026-10-10', dueDate: '2026-10-01', dueDateNotApplied: true },
      appliedFallbackLabels: ['due date not applied (2026-10-01 is earlier than invoice date 2026-10-10)'],
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Due Date* → not applied (invoice shows 2026-10-01)');
    expect(texts).toContain('due date not applied (2026-10-01 is earlier than invoice date 2026-10-10)');
  });

  it('shows corrected tax and cleared freight on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'SUPIN-465719',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'BearCom', isDefault: false },
      extracted: { taxAmount: '510.86', freightCleared: true },
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Freight* → none');
    expect(texts).toContain('*Tax* → 510.86');
  });

  it('lists the closed-PO line note under Fallbacks Applied', async () => {
    const closedNote = 'PO-413898 is Closed or Pending Close; invoice lines were coded from the PO but not linked to PO lines.';
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: { purchaseOrderNumber: 'PO-413898' },
      fallbacks: { defaultSupplier: false, purchaseOrderLineNotes: closedNote },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain(`*Fallbacks Applied*\n• ${closedNote}`);
  });

  it('keeps the saved-description warning short and the Fallbacks Applied section within Slack limits for a long list', async () => {
    const { savedDescriptionWarningLabel } = jest.requireActual('../lib/workday.js');
    const descriptions = Array.from({ length: 80 }, (_, index) => `Freight handling charge number ${String(index).padStart(3, '0')} extra`);
    const warning: string = savedDescriptionWarningLabel(descriptions);
    expect(descriptions[0].length).toBeGreaterThanOrEqual(40);
    expect(warning.startsWith('Check the description and coding of 80 invoice lines (')).toBe(true);
    expect(warning).toContain('and 77 more');
    expect(warning.length).toBeLessThan(700);

    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: { purchaseOrderNumber: 'PO-413898' },
      fallbacks: { defaultSupplier: false, purchaseOrderLineNotes: warning },
    });

    const sections = postedSlackBody(global.fetch as jest.Mock).blocks.flatMap((block) => (block.text?.text ? [block.text.text] : []));
    expect(sections).toContain(`*Fallbacks Applied*\n• ${warning}`);
    expect(sections.every((text) => text.length <= 3000)).toBe(true);
  });

  it('caps an oversized Fallbacks Applied section on enrich and escapes invoice text in the PO note', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: { purchaseOrderNumber: 'PO-413898' },
      fallbacks: { defaultSupplier: false, purchaseOrderLineNotes: `Check <!channel> & ${'x'.repeat(4000)}` },
    });

    const sections = postedSlackBody(global.fetch as jest.Mock).blocks.flatMap((block) => (block.text?.text ? [block.text.text] : []));
    const section = sections.find((text) => text.startsWith('*Fallbacks Applied*')) as string;
    expect(section.length).toBeLessThanOrEqual(3000);
    expect(section).toContain('&lt;!channel&gt; &amp;');
    expect(section.endsWith('…')).toBe(true);
  });

  it('lists the unchanged supplier invoice number and fallback supplier on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Safari', isDefault: false },
      extracted: { suppliersInvoiceNumber: '12345' },
      fallbacks: { defaultSupplier: false },
      appliedFallbackLabels: ['default supplier'],
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('*Supplier Invoice #* → 12345');
    expect(texts).toContain('*Fallbacks Applied*\n• default supplier');
  });

  it('renders the amount check on enrichment success', async () => {
    const mismatch = 'Lines $4,695.00 + freight $4,595.00 + tax $0.00 = $9,290.00, but the amount due is $4,695.00. Review lines and header charges.';
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      chargeCheck: [mismatch],
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain(`*Amount Check*\n• ${mismatch}`);
  });

  it('omits the Workday invoice number when Invoice_Number is missing', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
      snapshotSync: 'failed',
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).toContain('"snapshotSync": "failed"');
    expect(texts).toContain('processed in 1.50s');
    expect(texts).not.toContain('Workday Invoice');
    expect(texts).not.toContain('Unknown');
  });

  it('truncates stacked prior submit failures on enrich success', async () => {
    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
      priorFailures: [1, 2, 3].map((attempt) => ({
        attempt,
        message: 'x'.repeat(1000),
      })),
    });

    const priorBlock = postedSlackBody(global.fetch as jest.Mock).blocks.find((block) =>
      block.text?.text?.startsWith('*Prior submit failures*')
    );
    expect(priorBlock?.text?.text?.length).toBeLessThanOrEqual(2900);
    expect(priorBlock?.text?.text?.endsWith('…')).toBe(true);
  });

  it('links the enriched invoice in implementation Workday', async () => {
    process.env.WORKDAY_UI_BASE_URL = 'https://impl.workday.com';
    process.env.WORKDAY_TENANT = 'pgahq';

    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceNumber: 'INV-1',
      invoiceWID: 'a1b2c3d4e5f678901234567890abcdef',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    const implUrl = 'https://impl.workday.com/pgahq/d/inst/deeplink/a1b2c3d4e5f678901234567890abcdef.htmld';
    expect(texts).toContain(`*Workday Invoice* → <${implUrl}|INV-1>`);
    expect(texts).toContain(`<${implUrl}|View in Workday>`);
  });

  it('adds a Workday footer link when enrichment has a WID but no Invoice_Number', async () => {
    process.env.WORKDAY_UI_BASE_URL = 'https://www.myworkday.com';
    process.env.WORKDAY_TENANT = 'pgahq';

    await notifyEnrichmentResult({
      processingTime: 1500,
      invoiceWID: 'a1b2c3d4e5f678901234567890abcdef',
      canModify: true,
      supplier: { status: 'matching', resolvedName: 'Acme', isDefault: false },
      extracted: {},
      fallbacks: { defaultSupplier: false },
    });

    const texts = postedSlackTexts(global.fetch as jest.Mock);
    expect(texts).not.toContain('Workday Invoice');
    expect(texts).toContain(
      '<https://www.myworkday.com/pgahq/d/inst/deeplink/a1b2c3d4e5f678901234567890abcdef.htmld|View in Workday>'
    );
  });
});
