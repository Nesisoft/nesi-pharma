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

// A cashier: the till, no Settings
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    userId: 'u1',
    branchId: 'b1',
    organizationId: 'o1',
    user: { id: 'u1' },
    hasPermission: (...required) => required.some((p) => ['pos.access', 'pos.process_sale'].includes(p)),
  }),
}));
// Barcode scanning is not on for this pharmacy; the rest is
vi.mock('@/hooks/useFeature', () => ({
  useFeature: (key) => ({ isEnabled: key !== 'barcodeScanning', loading: false }),
}));
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('@/services/heldCarts', () => ({
  holdCart: vi.fn(),
  getHeldCartsCount: vi.fn().mockResolvedValue(0),
  cleanupExpiredCarts: vi.fn(),
}));
vi.mock('@/services/cashReconciliation', () => ({ getCurrentSession: vi.fn() }));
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
  OpenCashSessionModal: () => null,
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
// What the pharmacy's plan includes, for the locked buttons' message
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));

import api from '@/api/client';
import toast from 'react-hot-toast';
import { POS } from '../POS';
import { getCurrentLicense } from '@/services/license';
import { builtinPlan } from '@/config/builtinPlans';
import { clearPlanEntitlement } from '@/services/upgradeHints';

describe('POS: barcode scanning locked', () => {
  beforeEach(() => {
    clearPlanEntitlement();
    api.get.mockImplementation((url) => {
      if (url === '/sales/pos-products') return Promise.resolve({ success: true, data: [] });
      return Promise.resolve({ success: false, data: [] });
    });
  });

  const renderPOS = () =>
    render(
      <MemoryRouter>
        <POS />
      </MemoryRouter>
    );
  // The button with this text (the status line also says Scanner Off)
  const button = (text) => screen.getAllByText(text).map((element) => element.closest('button')).find(Boolean);

  it('tells a cashier on the free plan which plan has barcode scanning, and to ask the administrator', async () => {
    getCurrentLicense.mockResolvedValue({ licensed: false, planCode: 'basic', features: builtinPlan('BASIC').features, featuresKnown: true });
    renderPOS();
    await waitFor(() => expect(getCurrentLicense).toHaveBeenCalled());

    const expected = 'Barcode Scanning is included in the Standard plan. Ask your administrator about the Standard plan.';
    // The locked buttons can be clicked, so the message shows (a disabled button showed nothing)
    await waitFor(() => {
      fireEvent.click(button('Scanner Off'));
      expect(toast.error).toHaveBeenLastCalledWith(expected, { duration: 5000 });
    });
    fireEvent.click(button('Manual'));
    expect(toast.error).toHaveBeenLastCalledWith(expected, { duration: 5000 });
    // ...without turning the scanner on or opening the manual entry
    expect(button('Scanner Off')).toBeInTheDocument();
    expect(screen.queryByText('Enter Barcode Manually')).toBeNull();
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/or higher|Standard, Professional/), expect.anything());
  });

  it('says barcode scanning is switched off, not "upgrade", when the plan includes it', async () => {
    getCurrentLicense.mockResolvedValue({ licensed: true, planCode: 'standard', features: builtinPlan('STANDARD').features, featuresKnown: true });
    renderPOS();
    await waitFor(() => expect(getCurrentLicense).toHaveBeenCalled());

    await waitFor(() => {
      fireEvent.click(button('Scanner Off'));
      expect(toast.error).toHaveBeenLastCalledWith(
        'Barcode Scanning is switched off in Settings > Features. Ask your administrator to switch it on.',
        { duration: 5000 }
      );
    });
  });
});
