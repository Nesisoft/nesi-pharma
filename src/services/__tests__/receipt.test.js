import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('jspdf', () => ({ default: vi.fn() }));
vi.mock('html2canvas', () => ({ default: vi.fn() }));

import {
  escapeHtml,
  buildReceiptHtml,
  printReceipt,
  getReceiptPrinterSettings,
  RECEIPT_PRINTER_KEY,
  RECEIPT_PAPER_WIDTH_KEY,
} from '../receipt';

const receiptData = {
  settings: {
    pharmacyName: 'Kofi & Sons <Pharmacy>',
    address: 'Accra',
    currency: 'GHS',
    receiptFooter: 'Thank you!',
  },
  sale: {
    sale_number: 'SALE-1',
    sale_date: '2026-11-04T10:00:00Z',
    cashierName: 'Ama',
    subtotal: 3.3,
    discount_amount: 0,
    tax_amount: 0,
    total_amount: 3.3,
    payment_method: 'Cash',
    amount_tendered: 5,
    change_amount: 1.7,
    items: [
      { productName: '<img src=x onerror=alert(1)>', quantity: 3, unit_price: 1.1, subtotal: 3.3 },
    ],
  },
};

const savePrinterSettings = (settings) => {
  localStorage.getItem.mockImplementation((key) => settings[key] ?? null);
};

describe('escapeHtml', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<b>"Tom" & 'Jerry'</b>`)).toBe('&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(12)).toBe('12');
  });
});

describe('buildReceiptHtml', () => {
  it('escapes product names and settings', () => {
    const html = buildReceiptHtml(receiptData);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Kofi &amp; Sons &lt;Pharmacy&gt;');
  });

  it('shows the items, totals and cash change', () => {
    const html = buildReceiptHtml(receiptData);
    expect(html).toContain('3 x GHS 1.10');
    expect(html).toContain('GHS 3.30');
    expect(html).toContain('Change:');
    expect(html).toContain('GHS 1.70');
  });

  it('sizes the page for the paper width', () => {
    expect(buildReceiptHtml(receiptData)).toContain('width: 80mm');
    expect(buildReceiptHtml(receiptData, { paperWidth: 58 })).toContain('width: 58mm');
  });

  it('shows net amounts after a partial refund', () => {
    const refunded = {
      ...receiptData,
      sale: {
        ...receiptData.sale,
        refund_total: 1.1,
        net_total: 2.2,
        hasRefunds: true,
        activeItems: [{ productName: 'Paracetamol', quantity: 3, net_quantity: 2, unit_price: 1.1, net_subtotal: 2.2, quantity_refunded: 1 }],
      },
    };
    const html = buildReceiptHtml(refunded);
    expect(html).toContain('NET TOTAL:');
    expect(html).toContain('2 x GHS 1.10');
    expect(html).toContain('(1 returned)');
    expect(html).not.toContain('Change:');
  });
});

describe('getReceiptPrinterSettings', () => {
  it('defaults to no printer and 80 mm paper', () => {
    savePrinterSettings({});
    expect(getReceiptPrinterSettings()).toEqual({ printerName: '', paperWidth: 80 });
  });

  it('reads the saved printer and paper width, ignoring unknown widths', () => {
    savePrinterSettings({ [RECEIPT_PRINTER_KEY]: 'XP-58', [RECEIPT_PAPER_WIDTH_KEY]: '58' });
    expect(getReceiptPrinterSettings()).toEqual({ printerName: 'XP-58', paperWidth: 58 });
    savePrinterSettings({ [RECEIPT_PAPER_WIDTH_KEY]: '100' });
    expect(getReceiptPrinterSettings().paperWidth).toBe(80);
  });
});

describe('printReceipt', () => {
  let dialogPrints;

  beforeEach(() => {
    // Catch the hidden print-dialog iframe and stub its print() (jsdom has none)
    dialogPrints = [];
    const append = document.body.appendChild.bind(document.body);
    vi.spyOn(document.body, 'appendChild').mockImplementation((node) => {
      const result = append(node);
      if (node.tagName === 'IFRAME') {
        const print = vi.fn();
        node.contentWindow.print = print;
        node.contentWindow.focus = vi.fn();
        dialogPrints.push({ frame: node, print });
      }
      return result;
    });
    vi.spyOn(window, 'open');
  });

  afterEach(() => {
    delete window.electronAPI;
    document.querySelectorAll('iframe').forEach((frame) => frame.remove());
  });

  it('prints silently to the saved printer at the saved paper width', async () => {
    savePrinterSettings({ [RECEIPT_PRINTER_KEY]: 'XP-58', [RECEIPT_PAPER_WIDTH_KEY]: '58' });
    window.electronAPI = { printSilent: vi.fn().mockResolvedValue({ success: true }) };

    const result = await printReceipt(receiptData);

    expect(result).toEqual({ success: true, method: 'silent', printerName: 'XP-58' });
    const options = window.electronAPI.printSilent.mock.calls[0][0];
    expect(options.printerName).toBe('XP-58');
    expect(options.pageSize.width).toBe(58000);
    expect(options.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(dialogPrints).toHaveLength(0);
    expect(window.open).not.toHaveBeenCalled();
  });

  it('opens the print dialog when the saved printer fails', async () => {
    savePrinterSettings({ [RECEIPT_PRINTER_KEY]: 'XP-80' });
    window.electronAPI = {
      printSilent: vi.fn().mockResolvedValue({ success: false, failureReason: 'Printer offline' }),
    };

    const result = await printReceipt(receiptData);

    expect(result).toMatchObject({ success: true, method: 'dialog', printerName: 'XP-80', silentError: 'Printer offline' });
    expect(dialogPrints).toHaveLength(1);
    expect(dialogPrints[0].print).toHaveBeenCalled();
  });

  it('opens the print dialog without a saved printer, never window.open', async () => {
    savePrinterSettings({});
    window.electronAPI = { printSilent: vi.fn() };

    const result = await printReceipt(receiptData);

    expect(result).toMatchObject({ success: true, method: 'dialog' });
    expect(window.electronAPI.printSilent).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
    expect(dialogPrints).toHaveLength(1);
    const printed = dialogPrints[0].frame.contentDocument.body.innerHTML;
    expect(printed).toContain('SALE-1');
    expect(printed).not.toContain('<img');
  });
});
