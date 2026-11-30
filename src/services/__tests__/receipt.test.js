import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), getBlob: vi.fn() } }));
vi.mock('jspdf', () => ({ default: vi.fn() }));
vi.mock('html2canvas', () => ({ default: vi.fn() }));

import api from '../../api/client';
import {
  escapeHtml,
  buildReceiptHtml,
  receiptView,
  generateTextReceipt,
  getReceiptSettings,
  printReceipt,
  getReceiptPrinterSettings,
  RECEIPT_PRINTER_KEY,
  RECEIPT_PAPER_WIDTH_KEY,
} from '../receipt';
import { clearRuntimeSettingsCache } from '../runtimeSettings';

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

  it('shows what came back and the net total after a partial refund, adding up', () => {
    const refunded = {
      ...receiptData,
      sale: {
        ...receiptData.sale,
        refund_total: 1.1,
        items: [{ productName: 'Paracetamol', quantity: 3, unit_price: 1.1, subtotal: 3.3, paid_amount: 3.3, quantity_refunded: 1, refunded_amount: 1.1 }],
      },
    };
    const html = buildReceiptHtml(refunded);
    expect(html).toContain('3 x GHS 1.10');
    expect(html).toContain('1 returned');
    expect(html).toContain('-GHS 1.10');
    expect(html).toMatch(/TOTAL:<\/span><span>GHS 3\.30/);
    expect(html).toMatch(/NET TOTAL:<\/span><span>GHS 2\.20/);
    expect(html).not.toContain('Change:');

    const text = generateTextReceipt(refunded);
    expect(text).toMatch(/1 returned\s+-GHS 1\.10/);
    expect(text).toMatch(/NET TOTAL:\s+GHS 2\.20/);
  });

  it('works the lines, discounts and refunds out the same for every receipt', () => {
    // 2 x 7.33 (0.50 off the line) + 3 x 1.11, 1.00 off the cart, one of each back
    const view = receiptView({
      subtotal: 17.99,
      discount_amount: 1.5,
      total_amount: 16.49,
      refund_total: 8.07,
      items: [
        { product_name: 'A', quantity: 2, unit_price: 7.33, discount_amount: 0.5, quantity_refunded: 1, refunded_amount: 6.89 },
        { product_name: 'B', quantity: 3, unit_price: 1.11, discount_amount: 0, quantity_refunded: 1, refunded_amount: 1.18 },
      ],
    });
    expect(view.lines.map((line) => line.gross)).toEqual([14.66, 3.33]);
    expect(view.lines[0].lineDiscount).toBe(0.5);
    expect(view.subtotal).toBe(17.99);
    expect(view.net).toBe(8.42);
    // The lines add up to the subtotal; the returns to the refunds
    expect(Math.round(view.lines.reduce((sum, line) => sum + line.gross, 0) * 100)).toBe(1799);
    expect(Math.round(view.lines.reduce((sum, line) => sum + line.refunded, 0) * 100)).toBe(807);
  });

  it('shows a line sold in packs as packs at the pack price', () => {
    // 2 Packs of 100 at 20.00 (200 tablets), one pack back; 3 tablets at 0.25
    const view = receiptView({
      subtotal: 40.75,
      total_amount: 40.75,
      refund_total: 20,
      items: [
        { product_name: 'Paracetamol', quantity: 200, pack_name: 'Pack', pack_size: 100, sold_quantity: 2, sold_quantity_refunded: 1, unit_price: 20, quantity_refunded: 100, refunded_amount: 20 },
        { product_name: 'Paracetamol', quantity: 3, pack_size: 1, unit_price: 0.25 },
      ],
    });
    expect(view.lines.map((line) => [line.name, line.quantity, line.unitPrice, line.gross, line.returned])).toEqual([
      ['Paracetamol - Pack of 100', 2, 20, 40, 1],
      ['Paracetamol', 3, 0.25, 0.75, 0],
    ]);
    const text = generateTextReceipt({ ...receiptData, sale: { ...receiptData.sale, ...view, items: [{ product_name: 'Paracetamol', quantity: 200, pack_name: 'Pack', pack_size: 100, unit_price: 20 }] } });
    expect(text).toContain('Paracetamol - Pack of 100');
    expect(text).toContain('2 x');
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

describe('getReceiptSettings', () => {
  // What GET /settings/runtime sends any signed-in role, a cashier included
  const RUNTIME_RECEIPT = {
    pharmacyName: 'Test Pharmacy',
    address: '1 High St',
    phone: '0302 000000',
    email: 'shop@example.com',
    taxNumber: 'C0001234567',
    branchName: '',
    currency: 'GHS',
    taxRate: 0,
    receiptHeader: 'Open 24h - Licence PC/123',
    receiptFooter: 'Get well soon',
    logoId: null,
    showLogo: false,
  };

  beforeEach(() => {
    clearRuntimeSettingsCache();
    api.get.mockReset();
  });

  it("prints the pharmacy's details, TIN, header and footer from the runtime settings", async () => {
    api.get.mockResolvedValue({ success: true, data: { requireCashSession: false, receipt: RUNTIME_RECEIPT } });

    expect(await getReceiptSettings()).toEqual({ ...RUNTIME_RECEIPT, logoDataUrl: null });
    // Not GET /settings/receipt, which needs settings.view (cashiers got 403 and "PHARMACY")
    expect(api.get).toHaveBeenCalledWith('/settings/runtime');
    expect(api.get).not.toHaveBeenCalledWith('/settings/receipt');
  });

  it('loads the receipt logo once, as a picture inside the receipt', async () => {
    api.get.mockResolvedValue({ success: true, data: { receipt: { ...RUNTIME_RECEIPT, logoId: 'logo-1', showLogo: true } } });
    api.getBlob.mockResolvedValue(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }));

    const settings = await getReceiptSettings();
    expect(settings.logoDataUrl).toBe('data:image/png;base64,iVBORw==');
    expect(api.getBlob).toHaveBeenCalledWith('/attachments/logo-1/file');
    clearRuntimeSettingsCache();
    await getReceiptSettings();
    expect(api.getBlob).toHaveBeenCalledTimes(1);

    const html = buildReceiptHtml({ ...receiptData, settings: { ...receiptData.settings, logoDataUrl: settings.logoDataUrl } });
    expect(html).toContain('<img class="logo" src="data:image/png;base64,iVBORw==" alt="">');
    // Only a picture embedded as data: never a link, never anything else
    for (const unsafe of ['https://example.com/logo.png', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/png;base64,iVBOR" onerror="x']) {
      expect(buildReceiptHtml({ ...receiptData, settings: { ...receiptData.settings, logoDataUrl: unsafe } })).not.toContain('<img');
    }
  });

  it('prints the receipt without a logo it can\'t load', async () => {
    api.get.mockResolvedValue({ success: true, data: { receipt: { ...RUNTIME_RECEIPT, logoId: 'logo-gone', showLogo: true } } });
    api.getBlob.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ATTACHMENT_FILE_MISSING' }));
    const settings = await getReceiptSettings();
    expect(settings.logoDataUrl).toBeNull();
    expect(settings.pharmacyName).toBe('Test Pharmacy');
  });

  it('falls back to the defaults only when the settings cannot be loaded', async () => {
    api.get.mockRejectedValue(Object.assign(new Error('Network error'), { code: 'NETWORK_ERROR' }));

    const settings = await getReceiptSettings();
    expect(settings.pharmacyName).toBe('Pharmacy');
    expect(settings.receiptFooter).toBe('Thank you for your patronage!');
    expect(settings.taxNumber).toBe('');
  });
});

describe('the TIN and the branch on a receipt', () => {
  const withDetails = {
    ...receiptData,
    settings: { ...receiptData.settings, pharmacyName: 'Test Pharmacy', taxNumber: 'C0001234567', branchName: 'Kumasi' },
  };

  it('are printed on the HTML receipt', () => {
    const html = buildReceiptHtml(withDetails);
    expect(html).toContain('Tax ID: C0001234567');
    expect(html).toContain('Kumasi');
  });

  it('are printed on the text receipt', () => {
    const text = generateTextReceipt(withDetails);
    expect(text).toContain('Tax ID: C0001234567');
    expect(text).toContain('Kumasi');
  });

  it('are left out when there are none', () => {
    expect(buildReceiptHtml(receiptData)).not.toContain('Tax ID');
    expect(generateTextReceipt(receiptData)).not.toContain('Tax ID');
  });
});
