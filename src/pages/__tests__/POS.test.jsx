import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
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

// Permissions of the signed-in user; tests can narrow them
const auth = vi.hoisted(() => ({ permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    userId: 'u1',
    branchId: 'b1',
    organizationId: 'o1',
    user: { id: 'u1' },
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
vi.mock('@/hooks/useFeature', () => ({
  useFeature: () => ({ isEnabled: true, loading: false }),
}));
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('@/services/heldCarts', () => ({
  holdCart: vi.fn(),
  getHeldCartsCount: vi.fn().mockResolvedValue(0),
  cleanupExpiredCarts: vi.fn(),
}));
vi.mock('@/services/cashReconciliation', () => ({ getCurrentSession: vi.fn() }));
vi.mock('@/services/sales', () => ({ createSale: vi.fn() }));
vi.mock('@/services/receipt', () => ({
  generateReceiptData: vi.fn().mockResolvedValue(null),
  printReceipt: vi.fn(),
  downloadReceiptPDF: vi.fn(),
}));
vi.mock('@/components/features', async () => ({
  POSCart: (await import('@/components/features/POSCart')).POSCart,
  BatchSelectionModal: (await import('@/components/features/BatchSelectionModal')).BatchSelectionModal,
  Receipt: () => null,
  HeldCartsDrawer: () => null,
  OpenCashSessionModal: () => null,
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import api from '@/api/client';
import toast from 'react-hot-toast';
import { createSale } from '@/services/sales';
import { POS } from '../POS';

const batch = (id, price, stock, expiry = '2027-12-31') => ({
  inventory_id: id,
  batch_number: id.toUpperCase(),
  expiry_date: expiry,
  stock,
  price,
  cost_price: price / 2,
});

const PRODUCTS = [
  { id: 'p1', name: 'Paracetamol', barcode: '60011', price: 1.1, stock: 10, batches: [batch('pa1', 1.1, 10)] },
  { id: 'p2', name: 'Amoxicillin', barcode: '60022', price: 2, stock: 5, batches: [batch('am1', 2, 5)] },
  {
    id: 'p3',
    name: 'Ibuprofen',
    barcode: '60033',
    price: 1.5,
    stock: 8,
    batches: [batch('ib1', 1.5, 4, '2027-03-31'), batch('ib2', 1.6, 4, '2027-09-30')],
  },
];

// A keyboard-wedge scanner: characters in quick succession, then Enter
const scan = (code) => {
  act(() => {
    for (const key of [...code, 'Enter']) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  });
};

const renderPOS = async () => {
  render(
    <MemoryRouter>
      <POS />
    </MemoryRouter>
  );
  await screen.findByText('Paracetamol');
};

const openPayment = (tendered) => {
  fireEvent.click(screen.getByText('Proceed to Payment'));
  if (tendered !== undefined) {
    // Amount Tendered is the last 0.00 field (the cart discount, when shown, comes first)
    fireEvent.change(screen.getAllByPlaceholderText('0.00').at(-1), { target: { value: tendered } });
  }
};

const soldItems = () =>
  createSale.mock.calls[0][0].items.map((item) => [item.inventory_id, item.quantity]);

describe('POS selling loop', () => {
  beforeEach(() => {
    auth.permissions = ['pos.access', 'pos.process_sale', 'pos.apply_discount'];
    api.get.mockImplementation((url) => {
      if (url === '/sales/pos-products') return Promise.resolve({ success: true, data: PRODUCTS });
      return Promise.resolve({ success: false, data: [] });
    });
    createSale.mockResolvedValue({ id: 'sale-1' });
  });

  it('keeps every scanned item and counts repeat scans, then takes exact cash for 1.10 x 3', async () => {
    await renderPOS();

    scan('60011');
    scan('60022');
    scan('60011');
    scan('60011');

    // 1.10 x 3 + 2.00 = 5.30, which is 5.300000000000001 in raw float arithmetic
    openPayment('5.30');
    expect(screen.getByText('Change:')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(soldItems()).toEqual([['pa1', 3], ['am1', 1]]);
    expect(createSale.mock.calls[0][0]).toMatchObject({
      subtotal: 5.3,
      totalAmount: 5.3,
      amountTendered: 5.3,
      changeAmount: 0,
    });
    expect(createSale.mock.calls[0][0].idempotencyKey).toEqual(expect.any(String));
  });

  it('adds every batch selected in the batch modal', async () => {
    await renderPOS();

    fireEvent.click(screen.getByText('Ibuprofen'));
    fireEvent.click(screen.getByText('Batch: IB1'));
    fireEvent.click(screen.getByText('Batch: IB2'));
    fireEvent.click(screen.getByText('Add to Cart (2 units)'));

    openPayment();
    fireEvent.change(screen.getByDisplayValue('Cash'), { target: { value: 'Card' } });
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(soldItems()).toEqual([['ib1', 1], ['ib2', 1]]);
  });

  it('submits the sale once however often Complete Sale is clicked', async () => {
    let finishSale;
    createSale.mockImplementation(() => new Promise((resolve) => { finishSale = resolve; }));
    await renderPOS();

    scan('60022');
    openPayment('2');
    const button = screen.getByText('Complete Sale').closest('button');
    fireEvent.click(button);
    fireEvent.click(button);

    await screen.findByText('Processing...');
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(createSale).toHaveBeenCalledTimes(1);

    await act(async () => finishSale({ id: 'sale-1' }));
    expect(createSale).toHaveBeenCalledTimes(1);
  });

  it('rejects a cash tender below the total', async () => {
    await renderPOS();

    scan('60011');
    scan('60011');
    scan('60011');
    openPayment('3.29');

    expect(screen.getByText('Complete Sale').closest('button')).toBeDisabled();
    expect(screen.queryByText('Change:')).not.toBeInTheDocument();
  });

  it('shows the cart discount only to users allowed to give discounts', async () => {
    auth.permissions = ['pos.access', 'pos.process_sale'];
    await renderPOS();

    scan('60022');
    openPayment('2');
    expect(screen.queryByText('Cart Discount (Optional)')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(createSale.mock.calls[0][0]).toMatchObject({ discountAmount: 0, totalAmount: 2 });
  });

  it("shows the backend's reason when a sale is refused and reloads the products", async () => {
    const refusal = Object.assign(new Error('Amoxicillin batch AM1 expired on 2026-01-31 and cannot be sold'), {
      code: 'BATCH_EXPIRED',
      status: 400,
    });
    createSale.mockRejectedValue(refusal);
    await renderPOS();
    const productLoads = api.get.mock.calls.filter(([url]) => url === '/sales/pos-products').length;

    scan('60022');
    openPayment('2');
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(refusal.message, expect.anything())
    );
    await waitFor(() =>
      expect(api.get.mock.calls.filter(([url]) => url === '/sales/pos-products').length).toBeGreaterThan(productLoads)
    );
    // The cart is kept so the cashier can fix it and try again
    expect(screen.getByText('Complete Sale')).toBeInTheDocument();
  });

  it('explains a connection failure instead of a generic error', async () => {
    createSale.mockRejectedValue(new TypeError('Failed to fetch'));
    await renderPOS();

    scan('60022');
    openPayment('2');
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Could not reach the Adurofie data service. Please try again.',
        expect.anything()
      )
    );
  });
});
