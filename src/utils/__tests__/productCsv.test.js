import { describe, it, expect } from 'vitest';
import Papa from 'papaparse';
import { IMPORT_COLUMNS, buildTemplateCsv, normalizeHeader, rowsFromParsedCsv } from '../productCsv';

const parse = (text) => {
  const result = Papa.parse(text, { header: true, skipEmptyLines: false });
  return rowsFromParsedCsv(result.data, result.meta.fields);
};

describe('normalizeHeader', () => {
  it('turns spreadsheet headings into keys', () => {
    expect(normalizeHeader('Selling Price (GH₵)')).toBe('selling_price');
    expect(normalizeHeader('  Batch No. ')).toBe('batch_no');
    expect(normalizeHeader('﻿name')).toBe('name');
  });
});

describe('rowsFromParsedCsv', () => {
  it('maps the usual ways people label columns', () => {
    const { rows, unknownColumns, missingName } = parse(
      'Product Name,Qty,Batch No,Expiry,Cost,Price,Manufacturer,Rx,Colour\n' +
      'Paracetamol 500mg,100,PCM1,31/03/2027,3,5.50,Example Pharma,no,white\n'
    );

    expect(missingName).toBe(false);
    expect(unknownColumns).toEqual(['Colour']);
    expect(rows).toEqual([
      {
        row: 2,
        name: 'Paracetamol 500mg',
        quantity: '100',
        batch_number: 'PCM1',
        expiry_date: '31/03/2027',
        cost_price: '3',
        selling_price: '5.50',
        brand: 'Example Pharma',
        requires_prescription: 'no',
      },
    ]);
  });

  it('keeps spreadsheet row numbers when there are blank lines, and skips them', () => {
    const { rows } = parse('name,barcode\nA,001\n\n,\nB,002\n');
    expect(rows.map((row) => [row.row, row.name, row.barcode])).toEqual([
      [2, 'A', '001'],
      [5, 'B', '002'],
    ]);
  });

  it('keeps barcodes as text, leading zeros included', () => {
    const { rows } = parse('name,barcode\nA,0012345\n');
    expect(rows[0].barcode).toBe('0012345');
  });

  it('reports a missing name column and repeated columns', () => {
    const result = parse('product,item,qty\nA,B,1\n');
    expect(result.missingName).toBe(false);
    expect(result.duplicateColumns).toEqual(['item']);

    expect(parse('qty,price\n1,2\n').missingName).toBe(true);
  });
});

describe('buildTemplateCsv', () => {
  it('has every import column and reads back as valid rows', () => {
    const csv = buildTemplateCsv();
    const { rows, unknownColumns, missingName } = parse(csv);

    expect(csv.split('\r\n')[0]).toBe(IMPORT_COLUMNS.map((column) => column.header).join(','));
    expect(unknownColumns).toEqual([]);
    expect(missingName).toBe(false);
    expect(rows).toHaveLength(4);
    // One product with two batches, and one without stock
    expect(rows.filter((row) => row.name === 'Paracetamol 500mg').map((row) => row.batch_number)).toEqual(['PCM2401', 'PCM2409']);
    expect(rows.find((row) => row.name === 'Cough Syrup 100ml').quantity).toBeUndefined();
    expect(rows.find((row) => row.name === 'Cough Syrup 100ml').category).toBe('Cough & Cold');
  });

  it('shows two pack sizes, the same on each row of a product', () => {
    expect(IMPORT_COLUMNS.filter((column) => column.pack).map((column) => column.header)).toEqual([
      'pack1_name', 'pack1_size', 'pack1_price', 'pack1_barcode',
      'pack2_name', 'pack2_size', 'pack2_price', 'pack2_barcode',
    ]);
    const { rows } = parse(buildTemplateCsv());
    const paracetamol = rows.filter((row) => row.name === 'Paracetamol 500mg');
    for (const row of paracetamol) {
      expect([row.pack1_name, row.pack1_size, row.pack1_price, row.pack2_name, row.pack2_size, row.pack2_price]).toEqual(['Strip', '10', undefined, 'Pack', '100', '45.00']);
    }
    expect(rows.find((row) => row.name === 'Cough Syrup 100ml').pack1_name).toBeUndefined();
  });
});

describe('pack columns', () => {
  it('reads up to 5 packs, however the headers are written', () => {
    const { rows, unknownColumns } = parse(
      'name,unit,Pack 1 Name,Pack 1 Size,pack1_price,PACK1_BARCODE,pack 5 name,pack5_size,pack6_name\r\n' +
        'Paracetamol,tablet,Strip,10,1.50,600 1,Box,500,Crate\r\n'
    );
    expect(rows[0]).toMatchObject({
      pack1_name: 'Strip',
      pack1_size: '10',
      pack1_price: '1.50',
      pack1_barcode: '600 1',
      pack5_name: 'Box',
      pack5_size: '500',
    });
    // At most 5 packs
    expect(unknownColumns).toEqual(['pack6_name']);
  });
});
