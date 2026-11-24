import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

import api from '@/api/client';
import { convertToCSV, convertToExcelXML, safeCell, fetchAllRows, EXPORT_MAX_ROWS } from '../export';

describe('CSV exports', () => {
  it('never start a text cell with something a spreadsheet runs as a formula', () => {
    expect(safeCell('=HYPERLINK("http://x","click")')).toBe('\'=HYPERLINK("http://x","click")');
    expect(safeCell('+233 24 000 0000')).toBe("'+233 24 000 0000");
    expect(safeCell('-cmd')).toBe("'-cmd");
    expect(safeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(safeCell('\tTab')).toBe("'\tTab");
    expect(safeCell('Paracetamol')).toBe('Paracetamol');
    // Numbers stay numbers, negative ones included
    expect(safeCell(-5)).toBe(-5);
    expect(safeCell(12.5)).toBe(12.5);
  });

  it('write safe cells', () => {
    const csv = convertToCSV([{ name: '=1+1', note: 'ok, fine', qty: -2 }], [
      { key: 'name', header: 'Name' },
      { key: 'note', header: 'Note' },
      { key: 'qty', header: 'Qty' },
    ]);
    expect(csv.split('\n')[1]).toBe('"\'=1+1","ok, fine","-2"');
  });

  it('write money columns as plain amounts with 2 decimals', () => {
    const columns = [
      { key: 'name', header: 'Name' },
      { key: 'price', header: 'Price', money: true },
    ];
    const csv = convertToCSV([{ name: 'A', price: 1250.5 }, { name: 'B', price: -5 }, { name: 'C', price: null }, { name: 'D', price: 3.3000000000000003 }], columns);
    expect(csv.split('\n').slice(1)).toEqual(['"A","1250.50"', '"B","-5.00"', '"C",""', '"D","3.30"']);

    const xml = convertToExcelXML([{ name: 'A', price: 1250.5 }], columns);
    expect(xml).toContain('<Cell ss:StyleID="Currency"><Data ss:Type="Number">1250.50</Data></Cell>');
  });
});

describe('Reading every row to export', () => {
  beforeEach(() => api.get.mockReset());

  it('reads the list in pages of 1000 until every matching row is in', async () => {
    const all = Array.from({ length: 2300 }, (_, n) => ({ id: n }));
    api.get.mockImplementation(async (path, { page, limit } = {}) => ({
      success: true,
      data: all.slice((page - 1) * limit, page * limit),
      total: all.length,
    }));

    const rows = await fetchAllRows('/products', { status: 'active', search: 'para' }, { mapRow: (row) => ({ ...row, seen: true }) });

    expect(rows).toHaveLength(2300);
    expect(rows[2299]).toEqual({ id: 2299, seen: true });
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.get).toHaveBeenNthCalledWith(1, '/products', { status: 'active', search: 'para', export: 1, page: 1, limit: 1000 });
    expect(api.get).toHaveBeenNthCalledWith(3, '/products', { status: 'active', search: 'para', export: 1, page: 3, limit: 1000 });
  });

  it('refuses more rows than an export can hold, before reading them', async () => {
    api.get.mockResolvedValue({ success: true, data: [{ id: 1 }], total: EXPORT_MAX_ROWS + 1 });

    await expect(fetchAllRows('/sales', { period: 'year' })).rejects.toThrow(/more than the 100,000 an export can hold/);
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});
