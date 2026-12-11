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
// Plan features switched off in a test (everything on otherwise)
const featuresOff = vi.hoisted(() => new Set());
vi.mock('@/hooks/useFeature', () => ({
  useFeature: (key) => ({ isEnabled: !featuresOff.has(key), loading: false }),
}));
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('@/services/heldCarts', () => ({
  holdCart: vi.fn(),
  getHeldCartsCount: vi.fn().mockResolvedValue(0),
  cleanupExpiredCarts: vi.fn(),
}));
vi.mock('@/services/cashReconciliation', () => ({ getCurrentSession: vi.fn() }));
vi.mock('@/services/runtimeSettings', () => ({
  getRuntimeSettings: vi.fn(),
  clearRuntimeSettingsCache: vi.fn(),
}));
vi.mock('@/services/sales', () => ({ createSale: vi.fn(), STORE_CREDIT: 'Store Credit' }));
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
  OpenCashSessionModal: ({ isOpen }) => (isOpen ? <div>Open your till dialog</div> : null),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
// The prescription the Prescriptions page's Dispense opens (/pos?prescription=<id>)
vi.mock('@/services/prescriptions', async (importOriginal) => ({ ...(await importOriginal()), getPrescription: vi.fn() }));

import api from '@/api/client';
import toast from 'react-hot-toast';
import { createSale } from '@/services/sales';
import { getHeldCartsCount, cleanupExpiredCarts } from '@/services/heldCarts';
import { getCurrentSession } from '@/services/cashReconciliation';
import { getRuntimeSettings } from '@/services/runtimeSettings';
import { getPrescription } from '@/services/prescriptions';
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
// A USB scanner types the code and Enter; the till then asks the server for
// the product with that barcode, so wait for the answer
const scan = async (code) => {
  await act(async () => {
    for (const key of [...code, 'Enter']) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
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

// GET /sales/pos-products as the server answers it: the product with a
// ?barcode=, the matches for a ?search=, else the best sellers (here: all)
const posProducts = (params = {}) => {
  if (params.barcode) return PRODUCTS.filter((product) => product.barcode === params.barcode);
  if (params.search) {
    const term = params.search.toLowerCase();
    return PRODUCTS.filter((product) => product.name.toLowerCase().includes(term) || product.barcode?.includes(term));
  }
  return PRODUCTS;
};

// GET /customers for the customer picker
let CUSTOMERS = [];

const productsOnly = () => {
  api.get.mockImplementation((url, params) => {
    if (url === '/sales/pos-products') return Promise.resolve({ success: true, data: posProducts(params) });
    if (url === '/customers') return Promise.resolve({ success: true, data: CUSTOMERS, total: CUSTOMERS.length });
    return Promise.resolve({ success: false, data: [] });
  });
};

// Pick the sale's customer in the payment dialog
const chooseCustomer = async (name) => {
  fireEvent.focus(screen.getByRole('combobox', { name: 'Customer (optional)' }));
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));
};

// The Payment Method dropdown (while it shows this method)
const paymentMethodSelect = (shown = 'Cash') => screen.getByDisplayValue(shown);

describe('POS selling loop', () => {
  beforeEach(() => {
    auth.permissions = ['pos.access', 'pos.process_sale', 'pos.apply_discount'];
    featuresOff.clear();
    productsOnly();
    getRuntimeSettings.mockResolvedValue({ requireCashSession: false, receipt: {} });
    createSale.mockResolvedValue({ id: 'sale-1' });
  });

  it('leaves out the customer picker and held carts the plan does not include', async () => {
    featuresOff.add('customers');
    featuresOff.add('cartHolding');
    await renderPOS();
    fireEvent.click(screen.getByText('Paracetamol'));
    openPayment('5');

    expect(screen.queryByRole('combobox', { name: 'Customer (optional)' })).toBeNull();
    expect(api.get).not.toHaveBeenCalledWith('/customers', expect.anything());
    expect(getHeldCartsCount).not.toHaveBeenCalled();
    expect(cleanupExpiredCarts).not.toHaveBeenCalled();
  });

  it('opens on the best sellers and searches the whole catalogue on the server', async () => {
    await renderPOS();
    expect(api.get).toHaveBeenCalledWith('/sales/pos-products', {});

    fireEvent.change(screen.getByPlaceholderText('Search by name, barcode...'), { target: { value: 'amox' } });

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/sales/pos-products', { search: 'amox', limit: 30 }));
    await waitFor(() => expect(screen.queryByText('Paracetamol')).not.toBeInTheDocument());
    expect(screen.getByText('Amoxicillin')).toBeInTheDocument();
  });

  it('says so when a scanned barcode is not sellable here', async () => {
    await renderPOS();

    await scan('99999');

    expect(api.get).toHaveBeenCalledWith('/sales/pos-products', { barcode: '99999' });
    expect(toast.error).toHaveBeenCalledWith('Product not found for barcode: 99999', expect.anything());
    expect(screen.queryByText('Proceed to Payment')).not.toBeInTheDocument();
  });

  it('keeps every scanned item and counts repeat scans, then takes exact cash for 1.10 x 3', async () => {
    await renderPOS();

    await scan('60011');
    await scan('60022');
    await scan('60011');
    await scan('60011');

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

    await scan('60022');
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

    await scan('60011');
    await scan('60011');
    await scan('60011');
    openPayment('3.29');

    expect(screen.getByText('Complete Sale').closest('button')).toBeDisabled();
    expect(screen.queryByText('Change:')).not.toBeInTheDocument();
  });

  it('shows the cart discount only to users allowed to give discounts', async () => {
    auth.permissions = ['pos.access', 'pos.process_sale'];
    await renderPOS();

    await scan('60022');
    openPayment('2');
    expect(screen.queryByText('Cart Discount (Optional)')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(createSale.mock.calls[0][0]).toMatchObject({ discountAmount: 0, totalAmount: 2 });
  });

  it('offers no discount and no split payment on a plan without them', async () => {
    featuresOff.add('discounts');
    featuresOff.add('multiPayment');
    await renderPOS();

    await scan('60022');
    openPayment('2');
    expect(screen.queryByText('Cart Discount (Optional)')).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Split Payment (Multiple Methods)' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Mobile Money' })).toBeInTheDocument();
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

    await scan('60022');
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

    await scan('60022');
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

describe('POS: "Require cash session"', () => {
  beforeEach(() => {
    // A cashier: no settings.view, so Settings' own endpoints answer 403
    auth.permissions = ['pos.access', 'pos.process_sale'];
    productsOnly();
    getCurrentSession.mockReset();
    getRuntimeSettings.mockReset();
    toast.error.mockReset();
    createSale.mockReset();
  });

  it('asks a cashier with no till open to open one when the pharmacy requires it', async () => {
    getRuntimeSettings.mockResolvedValue({ requireCashSession: true, receipt: {} });
    getCurrentSession.mockResolvedValue(null);
    await renderPOS();

    expect(await screen.findByText('Open your till dialog')).toBeInTheDocument();
    expect(getCurrentSession).toHaveBeenCalledWith('b1', 'u1');
    // Not the Settings endpoint a cashier can't read
    expect(api.get).not.toHaveBeenCalledWith('/system-settings/require_cash_session');
  });

  it('lets a cashier whose till is open sell without asking', async () => {
    getRuntimeSettings.mockResolvedValue({ requireCashSession: true, receipt: {} });
    getCurrentSession.mockResolvedValue({ id: 'till-1', status: 'open' });
    await renderPOS();

    await waitFor(() => expect(getCurrentSession).toHaveBeenCalled());
    expect(screen.queryByText('Open your till dialog')).not.toBeInTheDocument();
  });

  it("doesn't ask when the pharmacy doesn't require a till (setting off, or no Cash Reconciliation)", async () => {
    getRuntimeSettings.mockResolvedValue({ requireCashSession: false, receipt: {} });
    await renderPOS();

    await waitFor(() => expect(getRuntimeSettings).toHaveBeenCalled());
    expect(getCurrentSession).not.toHaveBeenCalled();
    expect(screen.queryByText('Open your till dialog')).not.toBeInTheDocument();
  });

  it("keeps selling possible, with a warning, when the settings can't be read", async () => {
    getRuntimeSettings.mockRejectedValue(Object.assign(new Error('Network error'), { code: 'NETWORK_ERROR' }));
    await renderPOS();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Could not check whether your till must be open'), expect.anything())
    );
    expect(screen.queryByText('Open your till dialog')).not.toBeInTheDocument();
  });

  it('asks for the till when the server refuses a sale for want of one', async () => {
    getRuntimeSettings.mockResolvedValue({ requireCashSession: false, receipt: {} });
    getCurrentSession.mockResolvedValue(null);
    createSale.mockRejectedValue(
      Object.assign(new Error('Open your till first: this pharmacy requires your own till to be open before you sell.'), {
        code: 'CASH_SESSION_REQUIRED',
        status: 409,
      })
    );
    await renderPOS();

    await scan('60022');
    openPayment('2');
    fireEvent.click(screen.getByText('Complete Sale'));

    expect(await screen.findByText('Open your till dialog')).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Open your till first'), expect.anything());
    // The cart is kept for when the till is open (the product list and the cart line)
    expect(screen.getAllByText('Amoxicillin').length).toBeGreaterThan(1);
  });
});

describe('POS: the customer and store credit', () => {
  beforeEach(() => {
    auth.permissions = ['pos.access', 'pos.process_sale'];
    CUSTOMERS = [
      { id: 'c1', full_name: 'Ama Mensah', phone: '0241234567', store_credit: 5 },
      { id: 'c2', full_name: 'Kofi Boateng', phone: '0201234567', store_credit: 1.5 },
      { id: 'c3', full_name: 'Yaw Darko', phone: null, store_credit: 0 },
    ];
    productsOnly();
    getRuntimeSettings.mockResolvedValue({ requireCashSession: false, receipt: {} });
    createSale.mockReset();
    createSale.mockResolvedValue({ id: 'sale-1' });
  });

  it('sends no customer when none is chosen', async () => {
    await renderPOS();
    await scan('60022');
    openPayment('2');
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(createSale.mock.calls[0][0].customerId).toBeNull();
  });

  it('shows the chosen customer\'s allergies before the sale is completed', async () => {
    CUSTOMERS = [...CUSTOMERS, { id: 'c4', full_name: 'Esi Allergic', phone: '0551234567', store_credit: 0, allergies: 'Penicillin - rash' }];
    await renderPOS();
    await scan('60022');
    openPayment('2');

    await chooseCustomer('Kofi Boateng');
    expect(screen.queryByTestId('customer-allergies')).not.toBeInTheDocument();
    await chooseCustomer('Esi Allergic');
    expect(screen.getByTestId('customer-allergies')).toHaveTextContent('Allergies: Penicillin - rash. Check the items before completing the sale.');
  });

  it('offers Store Credit only for a customer who has some, and pays with it', async () => {
    await renderPOS();
    await scan('60022');
    openPayment();
    expect(screen.queryByRole('option', { name: 'Store Credit' })).not.toBeInTheDocument();

    // The picker shows each customer's credit
    fireEvent.focus(screen.getByRole('combobox', { name: 'Customer (optional)' }));
    expect(await screen.findByRole('option', { name: /Ama Mensah.*Store credit GHS 5\.00/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Ama Mensah/ }));
    expect(screen.getByTestId('customer-credit')).toHaveTextContent('Store credit available: GHS 5.00');

    fireEvent.change(paymentMethodSelect(), { target: { value: 'Store Credit' } });
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(createSale.mock.calls[0][0]).toMatchObject({ customerId: 'c1', paymentMethod: 'Store Credit', totalAmount: 2 });
  });

  it('holds the sale when the store credit is less than asked for', async () => {
    await renderPOS();
    await scan('60022');
    openPayment();
    await chooseCustomer('Kofi Boateng');

    fireEvent.change(paymentMethodSelect(), { target: { value: 'Store Credit' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Kofi Boateng has GHS 1.50 of store credit, less than GHS 2.00. Use Split Payment to pay the rest another way.');
    expect(screen.getByText('Complete Sale').closest('button')).toBeDisabled();
  });

  it('takes part of a split payment from store credit', async () => {
    await renderPOS();
    await scan('60022');
    openPayment();
    await chooseCustomer('Kofi Boateng');

    fireEvent.change(paymentMethodSelect(), { target: { value: 'Mixed' } });
    // The two splits start as Cash and Card: make the card one store credit
    fireEvent.change(screen.getByDisplayValue('Card'), { target: { value: 'Store Credit' } });
    const [first, second] = screen.getAllByPlaceholderText('0.00').slice(-2);
    fireEvent.change(first, { target: { value: '0.50' } });
    fireEvent.change(second, { target: { value: '1.50' } });
    fireEvent.click(screen.getByText('Complete Sale'));

    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(createSale.mock.calls[0][0]).toMatchObject({ customerId: 'c2', isMixedPayment: true });
    expect(createSale.mock.calls[0][0].paymentSplits.map((split) => [split.method, split.amount])).toEqual([
      ['Cash', 0.5],
      ['Store Credit', 1.5],
    ]);
  });

  it('drops Store Credit when the customer is changed to one without credit', async () => {
    await renderPOS();
    await scan('60022');
    openPayment();
    await chooseCustomer('Ama Mensah');
    fireEvent.change(paymentMethodSelect(), { target: { value: 'Store Credit' } });

    await chooseCustomer('Yaw Darko');
    expect(screen.getByTestId('customer-credit')).toHaveTextContent('No store credit');
    expect(screen.queryByRole('option', { name: 'Store Credit' })).not.toBeInTheDocument();
    expect(paymentMethodSelect('Cash')).toBeInTheDocument();
  });
});

describe('POS: dispensing a prescription', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = ['pos.access', 'pos.process_sale', 'prescriptions.dispense'];
    featuresOff.clear();
    productsOnly();
    getRuntimeSettings.mockResolvedValue({ requireCashSession: false, receipt: {} });
  });

  const prescription = (fields) => ({
    id: 'rx1',
    prescription_number: 'RX-2026-0001',
    branch_id: 'b1',
    branch_name: 'Main',
    status: 'pending',
    is_expired: false,
    items: [{ product_id: 'p1', product_name: 'Paracetamol', quantity: 2, quantity_left: 2 }],
    ...fields,
  });

  const openAtTill = () =>
    render(
      <MemoryRouter initialEntries={['/pos?prescription=rx1']}>
        <POS />
      </MemoryRouter>
    );

  it("puts what is left of its own branch's prescription into the cart", async () => {
    getPrescription.mockResolvedValue(prescription());
    openAtTill();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Prescription RX-2026-0001 is in the cart'));
    expect(api.get).toHaveBeenCalledWith('/sales/pos-products', { ids: 'p1' });
  });

  it('names the branch that recorded another branch\'s prescription and leaves the cart empty', async () => {
    // Owner's decision (2026-12-11): dispensed only at the branch that recorded it
    getPrescription.mockResolvedValue(prescription({ prescription_number: 'RX-KSI-2026-0001', branch_id: 'b2', branch_name: 'Kumasi' }));
    openAtTill();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Prescription RX-KSI-2026-0001 was recorded at Kumasi: dispense it there, or record the paper prescription at this branch.',
        { duration: 8000 }
      )
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalledWith('/sales/pos-products', { ids: 'p1' });
  });
});
