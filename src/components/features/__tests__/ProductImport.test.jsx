import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The common components pull in the theme store, which reads matchMedia at import time
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
});

const auth = vi.hoisted(() => ({ permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
vi.mock('@/services/products', () => ({ bulkImportProducts: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { bulkImportProducts } from '@/services/products';
import { ProductImport } from '../ProductImport';

const CSV =
  'name,category,quantity,batch_number,expiry_date,cost_price,selling_price\n' +
  'Paracetamol 500mg,Analgesics,100,PCM1,31/03/2030,3,5.50\n' +
  'Ibuprofen 400mg,Analgesics,,,,,\n';

const plan = (overrides = {}) => ({
  imported: false,
  summary: {
    rows: 2,
    productsToCreate: 2,
    productsExisting: 0,
    batchesToAdd: 1,
    batchesSkipped: 0,
    categoriesToCreate: ['Analgesics'],
    unitsToAdd: 100,
    stockValueAtCost: 300,
    errorRows: 0,
  },
  errors: [],
  warnings: [],
  ...overrides,
});

function chooseFile(text, name = 'stock.csv') {
  const file = new File([text], name, { type: 'text/csv' });
  fireEvent.change(screen.getByTestId('product-import-file'), { target: { files: [file] } });
}

const importButton = () => screen.getByRole('button', { name: /^Import/ });

describe('ProductImport', () => {
  let onImported;
  let onClose;

  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = ['products.create', 'inventory.add_stock', 'inventory.view_cost_prices'];
    onImported = vi.fn();
    onClose = vi.fn();
  });

  const renderImport = () => render(<ProductImport isOpen onClose={onClose} onImported={onImported} />);

  it('checks the file with the server, then imports it', async () => {
    bulkImportProducts.mockResolvedValueOnce(plan()).mockResolvedValueOnce(plan({ imported: true }));
    renderImport();

    chooseFile(CSV);

    await screen.findByText('New products to add');
    expect(bulkImportProducts).toHaveBeenCalledWith(
      [
        {
          row: 2, name: 'Paracetamol 500mg', category: 'Analgesics', quantity: '100', batch_number: 'PCM1',
          expiry_date: '31/03/2030', cost_price: '3', selling_price: '5.50',
        },
        { row: 3, name: 'Ibuprofen 400mg', category: 'Analgesics' },
      ],
      { dryRun: true, fileName: 'stock.csv', pcMonthFirst: expect.any(Boolean) }
    );
    expect(screen.getByText(/New categories: Analgesics/)).toBeInTheDocument();
    expect(screen.getByText(/Opening stock value at cost: GHS 300.00/)).toBeInTheDocument();
    // No pack sizes in this file: nothing said about them
    expect(screen.queryByText(/pack size/)).not.toBeInTheDocument();
    expect(importButton()).toHaveTextContent('Import 2 products and 1 batch');
    expect(importButton()).not.toBeDisabled();

    fireEvent.click(importButton());

    await screen.findByText(/Import complete/);
    expect(bulkImportProducts).toHaveBeenLastCalledWith(expect.any(Array), { fileName: 'stock.csv', pcMonthFirst: expect.any(Boolean) });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('says how many pack sizes the new products get, and sends the pack columns as they are', async () => {
    bulkImportProducts.mockResolvedValueOnce(plan({ summary: { ...plan().summary, packsToCreate: 2, packPricesToSet: 1 } }));
    renderImport();

    chooseFile('name,unit,pack1_name,pack1_size,pack2_name,pack2_size,pack2_price\nParacetamol 500mg,tablet,Strip,10,Pack,100,45.00\n');

    expect(await screen.findByText(/2 pack sizes for the new products/)).toBeInTheDocument();
    expect(bulkImportProducts).toHaveBeenCalledWith(
      [{ row: 2, name: 'Paracetamol 500mg', unit_of_measure: 'tablet', pack1_name: 'Strip', pack1_size: '10', pack2_name: 'Pack', pack2_size: '100', pack2_price: '45.00' }],
      expect.objectContaining({ dryRun: true })
    );
  });

  it('lists the problems by row and keeps Import disabled', async () => {
    bulkImportProducts.mockResolvedValueOnce(
      plan({
        summary: { ...plan().summary, errorRows: 1 },
        errors: [{ row: 2, message: 'Expiry date must be a date like 31/03/2027, 2027-03-31 or 03/2027' }],
        warnings: [{ row: 3, message: 'No quantity, so no stock is added' }],
      })
    );
    renderImport();

    chooseFile(CSV);

    const problems = await screen.findByRole('list', { name: /Problems to fix/ });
    expect(problems).toHaveTextContent('Row 2: Expiry date must be a date');
    expect(screen.getByRole('list', { name: /Worth checking/ })).toHaveTextContent('Row 3: No quantity');
    expect(importButton()).toBeDisabled();
  });

  it('explains a file without a name column without calling the server', async () => {
    renderImport();

    chooseFile('qty,price\n1,2\n');

    expect(await screen.findByText(/has no "name" column/)).toBeInTheDocument();
    expect(bulkImportProducts).not.toHaveBeenCalled();
  });

  it('refuses files that are not CSV', async () => {
    renderImport();

    chooseFile('not really', 'products.xlsx');

    expect(await screen.findByText(/Choose a .csv file/)).toBeInTheDocument();
    expect(bulkImportProducts).not.toHaveBeenCalled();
  });

  it('shows the new problems when the import is refused after the check', async () => {
    bulkImportProducts.mockResolvedValueOnce(plan()).mockRejectedValueOnce(
      Object.assign(new Error('1 row(s) have problems, so nothing was imported.'), {
        code: 'IMPORT_INVALID',
        details: plan({ errors: [{ row: 2, message: 'Batch PCM1 is also in row 3' }] }),
      })
    );
    renderImport();
    chooseFile(CSV);
    await screen.findByText('New products to add');

    fireEvent.click(importButton());

    expect(await screen.findByText(/Batch PCM1 is also in row 3/)).toBeInTheDocument();
    expect(onImported).not.toHaveBeenCalled();
  });

  it('ignores a slow check of a file that was replaced by another', async () => {
    let finishFirst;
    bulkImportProducts
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce(plan({ summary: { ...plan().summary, productsToCreate: 7 } }));
    renderImport();

    chooseFile(CSV, 'first.csv');
    await waitFor(() => expect(bulkImportProducts).toHaveBeenCalledTimes(1));
    chooseFile(CSV, 'second.csv');
    await waitFor(() => expect(importButton()).toHaveTextContent('Import 7 products'));

    finishFirst(plan({ summary: { ...plan().summary, productsToCreate: 99 } }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(importButton()).toHaveTextContent('Import 7 products');
    expect(screen.getByText(/second\.csv/)).toBeInTheDocument();
  });

  it('drops a check still running when the dialog is closed', async () => {
    let finishCheck;
    bulkImportProducts.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve; }));
    const { rerender } = renderImport();

    chooseFile(CSV);
    await waitFor(() => expect(bulkImportProducts).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(<ProductImport isOpen={false} onClose={onClose} onImported={onImported} />);
    finishCheck(plan());
    await new Promise((resolve) => setTimeout(resolve, 20));

    rerender(<ProductImport isOpen onClose={onClose} onImported={onImported} />);
    expect(screen.queryByText('New products to add')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Import/ })).toBeDisabled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps Check again when the check could not reach the data service', async () => {
    bulkImportProducts.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(plan());
    renderImport();

    chooseFile(CSV);

    expect(await screen.findByRole('list', { name: 'The file could not be checked' })).toHaveTextContent(
      'Could not reach the Adurofie data service'
    );
    expect(screen.queryByRole('list', { name: "The file can't be imported" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Check again/ }));
    await screen.findByText('New products to add');
    expect(screen.queryByRole('list', { name: 'The file could not be checked' })).not.toBeInTheDocument();
  });

  it('points at the right row for an unclosed quote', async () => {
    renderImport();

    chooseFile('name,quantity\n"Crepe 4" bandage,2\nPlaster,1\n');

    expect(await screen.findByRole('list', { name: "The file can't be imported" })).toHaveTextContent('Row 2: A quote');
    expect(bulkImportProducts).not.toHaveBeenCalled();
  });

  it("doesn't list Excel's blank trailing columns as unknown", async () => {
    bulkImportProducts.mockResolvedValueOnce(plan());
    renderImport();

    chooseFile('name,quantity,,,\nPlaster,,,,\n');

    await screen.findByText('New products to add');
    expect(screen.queryByText(/not imported: _1/)).not.toBeInTheDocument();
  });

  it('tells users who may not add stock to leave quantities empty', () => {
    auth.permissions = ['products.create'];
    renderImport();
    expect(screen.getByText(/can import products but not stock/)).toBeInTheDocument();
  });

  it('hides the stock value from users who may not see cost prices', async () => {
    auth.permissions = ['products.create', 'inventory.add_stock'];
    bulkImportProducts.mockResolvedValueOnce(plan());
    renderImport();

    chooseFile(CSV);

    await screen.findByText('New products to add');
    expect(screen.queryByText(/Opening stock value/)).not.toBeInTheDocument();
  });

  it('downloads the sample file', () => {
    const createObjectURL = vi.fn(() => 'blob:sample');
    window.URL.createObjectURL = createObjectURL;
    window.URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderImport();

    fireEvent.click(screen.getByRole('button', { name: /Download sample file/ }));

    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });
});
