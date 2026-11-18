import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  useAuth: () => ({ userId: 'u1', branchId: 'b1', organizationId: 'o1', user: { id: 'u1' } }),
}));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasSalesRefund: true }) }));
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('@/services/receipt', () => ({
  generateReceiptData: vi.fn(),
  printReceipt: vi.fn(),
  formatCurrency: (amount) => `GHS ${Number(amount).toFixed(2)}`,
  formatReceiptDate: () => ({ date: '17 Nov 2026', time: '10:00' }),
}));
vi.mock('@/components/features', () => ({ Receipt: () => null }));
vi.mock('@/services/returns', async () => {
  const actual = await vi.importActual('@/services/returns');
  return { ...actual, getSaleForRefund: vi.fn(), processRefund: vi.fn() };
});
vi.mock('@/services/cashReconciliation', () => ({ getRefundTill: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import api from '@/api/client';
import toast from 'react-hot-toast';
import { getSaleForRefund, processRefund } from '@/services/returns';
import { getRefundTill } from '@/services/cashReconciliation';
import { Sales } from '../Sales';

const SALE = {
  id: 'sale-1',
  sale_number: 'SL-2026-0001',
  sale_date: '2026-11-17T10:00:00.000Z',
  status: 'completed',
  total_amount: 30,
  net_amount: 30,
  refund_total: 0,
  payment_method: 'Cash',
  item_count: 1,
};

const SALE_FOR_REFUND = {
  ...SALE,
  items: [{ id: 'line-1', product_name: 'Paracetamol', unit_price: 30, max_returnable: 1 }],
};

// GET /cash-sessions/till for this sale
const tillAnswer = ({ till = null, cashRefundNeedsTill = false, cashPaid = 30 } = {}) => ({
  branchId: 'b1',
  till,
  cashRefundNeedsTill,
  sale: { id: SALE.id, totalAmount: 30, cashPaid, refundedSoFar: 0 },
});

const CASHIER_TILL = { id: 'till-1', sessionNumber: 'CS-2026-0007', userName: 'Ama Mensah', userId: 'u2', own: false };

// The refund reason (the page's own status filter is a dropdown too)
const reasonSelect = () => screen.getAllByRole('combobox').find((select) => select.name !== 'status');

const openRefundDialog = async () => {
  render(
    <MemoryRouter>
      <Sales />
    </MemoryRouter>
  );
  await screen.findByText('SL-2026-0001');
  // The row's refund button (an icon only: Button doesn't pass a title on)
  fireEvent.click(document.querySelector('.lucide-rotate-ccw').closest('button'));
  await screen.findByText('Select Items to Refund');
};

const chooseMethod = (method) => fireEvent.click(screen.getByDisplayValue(method));

describe('Sales: the refund dialog and the till', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.get.mockResolvedValue({ success: true, data: [SALE] });
    getSaleForRefund.mockResolvedValue(SALE_FOR_REFUND);
    getRefundTill.mockReset();
    processRefund.mockReset();
    toast.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
  });

  it('names the till a cash refund comes out of', async () => {
    getRefundTill.mockResolvedValue(tillAnswer({ till: CASHIER_TILL }));
    await openRefundDialog();

    expect(await screen.findByTestId('refund-till')).toHaveTextContent(
      'The cash comes out of till CS-2026-0007 (Ama Mensah).'
    );
    expect(getRefundTill).toHaveBeenCalledWith('sale-1');
  });

  it('warns that a cash refund with no till open is in no cash-up', async () => {
    getRefundTill.mockResolvedValue(tillAnswer());
    await openRefundDialog();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No till is open in this branch, so the GHS 30.00 paid out in cash will not be in any cash-up. Open a till first if the cash comes from the drawer.'
    );

    // Store credit pays out no cash: nothing to warn about
    chooseMethod('store_credit');
    expect(screen.queryByTestId('refund-till')).not.toBeInTheDocument();
  });

  it('says the pharmacy needs a till for cash refunds when it requires one', async () => {
    getRefundTill.mockResolvedValue(tillAnswer({ cashRefundNeedsTill: true }));
    await openRefundDialog();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No till is open in this branch, and this pharmacy needs one for refunds paid in cash. Open a till on the Cash Reconciliation page first, or give store credit.'
    );
  });

  it('pays only the cash part of a split sale for the original method', async () => {
    // 10.00 of the 30.00 sale was paid in cash, the rest by card
    getRefundTill.mockResolvedValue(tillAnswer({ till: { ...CASHIER_TILL, own: true }, cashPaid: 10 }));
    await openRefundDialog();
    chooseMethod('original_method');

    expect(await screen.findByTestId('refund-till')).toHaveTextContent(
      'Pay GHS 10.00 of this refund in cash; the rest goes back the way it was paid. The cash comes out of your till (CS-2026-0007).'
    );
  });

  it('says nothing about the original method on a card sale', async () => {
    getRefundTill.mockResolvedValue(tillAnswer({ cashPaid: 0 }));
    await openRefundDialog();
    chooseMethod('original_method');

    await waitFor(() => expect(getRefundTill).toHaveBeenCalled());
    expect(screen.queryByTestId('refund-till')).not.toBeInTheDocument();
  });

  it('still refunds when the till cannot be checked', async () => {
    getRefundTill.mockRejectedValue(new Error('Network error'));
    processRefund.mockResolvedValue({ totalRefundAmount: 30, isFullRefund: true, cashSessionId: 'till-1' });
    await openRefundDialog();

    fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });
    fireEvent.click(screen.getByRole('button', { name: /Process Refund/ }));

    await waitFor(() => expect(processRefund).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('refund-till')).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it('warns after a cash refund that was paid with no till open', async () => {
    getRefundTill.mockResolvedValue(tillAnswer());
    processRefund.mockResolvedValue({ totalRefundAmount: 30, isFullRefund: true, cashSessionId: null });
    await openRefundDialog();

    fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });
    fireEvent.click(screen.getByRole('button', { name: /Process Refund/ }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'No till was open, so the GHS 30.00 paid out in cash is not in any cash-up. The Cash Reconciliation page lists it for today.',
        expect.anything()
      )
    );
  });

  it("shows the server's reason when the refund is refused for want of a till, and checks the till again", async () => {
    getRefundTill.mockResolvedValue(tillAnswer({ cashRefundNeedsTill: true }));
    processRefund.mockRejectedValue(
      Object.assign(new Error('No till is open in this branch. This refund pays out 30.00 in cash: open a till first, or give store credit.'), {
        code: 'CASH_SESSION_REQUIRED',
        status: 409,
      })
    );
    await openRefundDialog();

    fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });
    fireEvent.click(screen.getByRole('button', { name: /Process Refund/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('open a till first')));
    await waitFor(() => expect(getRefundTill).toHaveBeenCalledTimes(2));
    // The dialog stays open so the refund can be given as store credit instead
    expect(screen.getByText('Select Items to Refund')).toBeInTheDocument();
  });
});
