import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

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

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ userId: 'u1', branchId: 'b1', organizationId: 'o1', user: { id: 'u1' }, hasPermission: () => true }),
}));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasFefoRecommendations: false }) }));
vi.mock('@/hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: () => ({ isScanning: false, scannerEnabled: false, toggleScanner: vi.fn() }),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
vi.mock('@/services/reports', () => ({ getFEFORecommendations: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { Inventory } from '../Inventory';

// GET /inventory rows: one per batch, with the product's sellable stock
const batch = (fields) => ({
  id: `${fields.product_id}-${fields.batch_number}`,
  generic_name: null,
  reorder_level: 10,
  expiry_date: '2099-12-31',
  cost_price: 5,
  selling_price: 10,
  ...fields,
});

describe('Inventory page low stock', () => {
  beforeEach(() => {
    api.get.mockImplementation(async (path) => {
      if (path === '/inventory') {
        return {
          success: true,
          data: [
            // A: a nearly empty batch, but 53 in all
            batch({ product_id: 'a', product_name: 'Amoxicillin', batch_number: 'A1', quantity_in_stock: 3, product_stock: 53, product_stock_status: 'ok' }),
            batch({ product_id: 'a', product_name: 'Amoxicillin', batch_number: 'A2', quantity_in_stock: 50, product_stock: 53, product_stock_status: 'ok' }),
            // B: 6 + 3 = 9, low
            batch({ product_id: 'b', product_name: 'Bisacodyl', batch_number: 'B1', quantity_in_stock: 6, product_stock: 9, product_stock_status: 'low' }),
            batch({ product_id: 'b', product_name: 'Bisacodyl', batch_number: 'B2', quantity_in_stock: 3, product_stock: 9, product_stock_status: 'low' }),
          ],
        };
      }
      return { success: true, data: [] };
    });
  });

  it('counts products, not batches, and judges them on all their batches', async () => {
    const { container } = render(
      <MemoryRouter>
        <Inventory />
      </MemoryRouter>
    );

    expect(await screen.findByText('1 product is at or below the reorder level or out of stock.')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Low or Out of Stock (1)' })).toBeInTheDocument();

    const amoxicillin = screen.getByText('A1').closest('tr');
    expect(within(amoxicillin).getByText('In Stock')).toBeInTheDocument();
    expect(within(amoxicillin).getByText('53 sellable in all batches')).toBeInTheDocument();

    const filter = [...container.querySelectorAll('select')].find((select) =>
      [...select.options].some((option) => option.value === 'low-stock')
    );
    fireEvent.change(filter, { target: { value: 'low-stock' } });
    expect(screen.queryByText('A1')).toBeNull();
    expect(screen.getByText('B1')).toBeInTheDocument();
    expect(screen.getByText('B2')).toBeInTheDocument();
  });
});
