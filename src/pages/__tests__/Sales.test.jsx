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
// The plan's features (a test can switch Customers off)
const features = vi.hoisted(() => ({ hasSalesRefund: true, hasCustomers: true }));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => features }));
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
  return { ...actual, getSaleForRefund: vi.fn(), processRefund: vi.fn(), previewRefund: vi.fn() };
});
vi.mock('@/services/cashReconciliation', () => ({ getRefundTill: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import api from '@/api/client';
import toast from 'react-hot-toast';
import { getSaleForRefund, processRefund, previewRefund } from '@/services/returns';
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

// POST /returns/preview for the one line: the whole 30.00 back
const fullPreview = { totalRefundAmount: 30, isFullRefund: true, lineAmounts: { 'line-1': 30 } };

// The refund dialog's button (each row's icon button is also named Process Refund)
const processRefundButton = () => screen.getAllByRole('button', { name: /Process Refund/ }).find((button) => button.textContent.includes('Process Refund'));

// Choose a reason and refund, once the server's amount is in
const refund = async () => {
  fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });
  const button = processRefundButton();
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};

describe('Sales: the refund dialog and the till', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.get.mockResolvedValue({ success: true, data: [SALE] });
    getSaleForRefund.mockResolvedValue(SALE_FOR_REFUND);
    getRefundTill.mockReset();
    processRefund.mockReset();
    previewRefund.mockReset();
    previewRefund.mockResolvedValue(fullPreview);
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

    await refund();

    await waitFor(() => expect(processRefund).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('refund-till')).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it('warns after a cash refund that was paid with no till open', async () => {
    getRefundTill.mockResolvedValue(tillAnswer());
    processRefund.mockResolvedValue({ totalRefundAmount: 30, isFullRefund: true, cashSessionId: null });
    await openRefundDialog();

    await refund();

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

    await refund();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('open a till first')));
    await waitFor(() => expect(getRefundTill).toHaveBeenCalledTimes(2));
    // The dialog stays open so the refund can be given as store credit instead
    expect(screen.getByText('Select Items to Refund')).toBeInTheDocument();
  });
});

describe('Sales: the refund dialog shows what the server will refund', () => {
  // 3 x 10.00 sold with a 3.00 cart discount: each unit paid 9.00
  const DISCOUNTED = {
    ...SALE,
    total_amount: 27,
    items: [{ id: 'line-1', product_name: 'Paracetamol', unit_price: 10, max_returnable: 3 }],
  };

  beforeEach(() => {
    api.get.mockReset();
    api.get.mockResolvedValue({ success: true, data: [SALE] });
    getSaleForRefund.mockResolvedValue(DISCOUNTED);
    getRefundTill.mockReset();
    getRefundTill.mockResolvedValue(tillAnswer({ till: CASHIER_TILL }));
    processRefund.mockReset();
    previewRefund.mockReset();
    previewRefund.mockImplementation(async ({ items }) => {
      const quantity = items[0]?.quantityToReturn || 0;
      return { totalRefundAmount: 9 * quantity, isFullRefund: quantity === 3, lineAmounts: { 'line-1': 9 * quantity } };
    });
  });

  it('shows the amounts after the discount, not the price times the quantity', async () => {
    await openRefundDialog();

    await waitFor(() => expect(screen.getByTestId('refund-total')).toHaveTextContent('GHS 27.00'));
    expect(screen.getByTestId('refund-line-amount')).toHaveTextContent('GHS 27.00');
    expect(previewRefund).toHaveBeenCalledWith({
      saleId: 'sale-1',
      items: [{ saleItemId: 'line-1', quantityToReturn: 3 }],
    });
  });

  it('asks again when a quantity changes, and holds the refund button until the new amount is in', async () => {
    await openRefundDialog();
    await waitFor(() => expect(screen.getByTestId('refund-total')).toHaveTextContent('GHS 27.00'));
    fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });
    const button = processRefundButton();
    expect(button).toBeEnabled();

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1' } });
    expect(screen.getByTestId('refund-total')).toHaveTextContent('Working out');
    expect(button).toBeDisabled();

    await waitFor(() => expect(screen.getByTestId('refund-total')).toHaveTextContent('GHS 9.00'));
    expect(button).toBeEnabled();
    expect(previewRefund).toHaveBeenLastCalledWith({
      saleId: 'sale-1',
      items: [{ saleItemId: 'line-1', quantityToReturn: 1 }],
    });

    // Ticking "Restore to inventory" doesn't change the amount: no new request
    const calls = previewRefund.mock.calls.length;
    fireEvent.click(screen.getByRole('checkbox'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(previewRefund).toHaveBeenCalledTimes(calls);
  });

  it("says why when the amount can't be worked out, refuses to refund, and can try again", async () => {
    previewRefund.mockRejectedValueOnce(new Error('Cannot return more than was sold (2 left to return for batch B1)'));
    await openRefundDialog();

    expect(await screen.findByText(/Cannot return more than was sold/)).toBeInTheDocument();
    expect(screen.getByTestId('refund-total')).toHaveTextContent('—');
    fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });
    expect(processRefundButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('refund-total')).toHaveTextContent('GHS 27.00'));
    expect(processRefundButton()).toBeEnabled();
  });
});

describe('Sales: refunds as store credit', () => {
  const CUSTOMERS = [{ id: 'c9', full_name: 'Kofi Boateng', phone: '0201234567', store_credit: 0 }];

  beforeEach(() => {
    api.get.mockReset();
    api.get.mockImplementation((url) =>
      Promise.resolve(url === '/customers' ? { success: true, data: CUSTOMERS, total: 1 } : { success: true, data: [SALE] })
    );
    getRefundTill.mockReset();
    getRefundTill.mockResolvedValue(tillAnswer({ till: { ...CASHIER_TILL, own: true } }));
    processRefund.mockReset();
    previewRefund.mockReset();
    previewRefund.mockResolvedValue(fullPreview);
    toast.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
    features.hasCustomers = true;
  });

  it('offers no store credit refund on a plan without Customers', async () => {
    features.hasCustomers = false;
    getSaleForRefund.mockResolvedValue({ ...SALE_FOR_REFUND, customer_id: null });
    await openRefundDialog();

    expect(screen.getByDisplayValue('cash')).toBeInTheDocument();
    expect(screen.getByDisplayValue('original_method')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('store_credit')).not.toBeInTheDocument();
  });

  it("adds the refund to the sale's customer's store credit, and says so", async () => {
    getSaleForRefund.mockResolvedValue({ ...SALE_FOR_REFUND, customer_id: 'c1', customer_name: 'Ama Mensah' });
    processRefund.mockResolvedValue({
      totalRefundAmount: 30,
      isFullRefund: true,
      cashSessionId: 'till-1',
      storeCredit: { customer_id: 'c1', customer_name: 'Ama Mensah', amount: 30, balance: 45 },
    });
    await openRefundDialog();
    chooseMethod('store_credit');

    expect(screen.getByTestId('refund-credit-to')).toHaveTextContent("The refund is added to Ama Mensah's store credit, to spend at the till.");
    expect(screen.queryByRole('combobox', { name: /Customer who gets the store credit/ })).not.toBeInTheDocument();
    await refund();

    await waitFor(() => expect(processRefund).toHaveBeenCalledTimes(1));
    expect(processRefund.mock.calls[0][0]).toMatchObject({ refundMethod: 'store_credit', customerId: null });
    expect(toast.success).toHaveBeenCalledWith("GHS 30.00 added to Ama Mensah's store credit (now GHS 45.00)", expect.anything());
  });

  it('asks who gets the store credit when the sale has no customer', async () => {
    getSaleForRefund.mockResolvedValue({ ...SALE_FOR_REFUND, customer_id: null });
    processRefund.mockResolvedValue({ totalRefundAmount: 30, isFullRefund: true, cashSessionId: 'till-1', storeCredit: null });
    await openRefundDialog();
    chooseMethod('store_credit');
    fireEvent.change(reasonSelect(), { target: { value: 'customer_request' } });

    // Held until a customer is chosen
    await waitFor(() => expect(screen.getByTestId('refund-total')).toHaveTextContent('GHS 30.00'));
    expect(processRefundButton()).toBeDisabled();
    fireEvent.focus(screen.getByRole('combobox', { name: 'Customer who gets the store credit' }));
    fireEvent.click(await screen.findByRole('option', { name: /Kofi Boateng/ }));

    await waitFor(() => expect(processRefundButton()).toBeEnabled());
    fireEvent.click(processRefundButton());
    await waitFor(() => expect(processRefund).toHaveBeenCalledTimes(1));
    expect(processRefund.mock.calls[0][0]).toMatchObject({ refundMethod: 'store_credit', customerId: 'c9' });
  });

  it('offers no cash refund for a sale paid with store credit', async () => {
    getSaleForRefund.mockResolvedValue({
      ...SALE_FOR_REFUND,
      customer_id: 'c1',
      customer_name: 'Ama Mensah',
      payment_method: 'Mixed (Store Credit, Cash)',
      payments: [
        { payment_method: 'Store Credit', amount: 10 },
        { payment_method: 'Cash', amount: 20 },
      ],
    });
    await openRefundDialog();

    expect(screen.queryByDisplayValue('cash')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('original_method')).toBeChecked();
    expect(screen.getByTestId('refund-credit-to')).toHaveTextContent("The store credit part goes back to Ama Mensah's store credit");
    expect(screen.getByText(/paid with store credit, which is not paid out in cash/)).toBeInTheDocument();
  });
});
