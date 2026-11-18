import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/services/export', () => ({
  saveCSVNative: vi.fn(async () => ({ filePath: 'C:\\Exports\\products.csv' })),
  saveExcelNative: vi.fn(async () => ({ filePath: 'C:\\Exports\\products.xls' })),
  isNativeSaveAvailable: () => true,
  EXCEL_MAX_ROWS: 3,
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import toast from 'react-hot-toast';
import { saveCSVNative, saveExcelNative } from '@/services/export';
import { ExportButton } from '../common/ExportButton';

const COLUMNS = [{ key: 'name', header: 'Name' }];

function exportAs(label) {
  fireEvent.click(screen.getByRole('button', { name: /Export/ }));
  fireEvent.click(screen.getByText(label));
}

describe('ExportButton with fetchRows', () => {
  beforeEach(() => {
    saveCSVNative.mockClear();
    saveExcelNative.mockClear();
    toast.error.mockClear();
  });

  it('exports every row read from the server, not only the page on screen', async () => {
    const rows = [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }];
    const fetchRows = vi.fn(async () => rows);
    render(<ExportButton fetchRows={fetchRows} columns={COLUMNS} filename="products" />);

    exportAs('Export as CSV');

    await waitFor(() => expect(saveCSVNative).toHaveBeenCalledWith(rows, COLUMNS, 'products'));
    expect(fetchRows).toHaveBeenCalledTimes(1);
  });

  it('sends a long export to CSV instead of Excel', async () => {
    render(<ExportButton fetchRows={async () => [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]} columns={COLUMNS} />);

    exportAs('Export as Excel');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/too many for Excel.*Export CSV instead/), expect.anything()));
    expect(saveExcelNative).not.toHaveBeenCalled();
  });

  it("shows the server's reason when the rows can't be read", async () => {
    render(<ExportButton fetchRows={async () => { throw new Error('Choose a period of at most 366 days to export sales.'); }} columns={COLUMNS} />);

    exportAs('Export as CSV');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Choose a period of at most 366 days to export sales.'));
    expect(saveCSVNative).not.toHaveBeenCalled();
  });
});
