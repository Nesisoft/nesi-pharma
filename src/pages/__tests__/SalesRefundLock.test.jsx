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

// An admin (every permission)
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ userId: 'u1', branchId: 'b1', organizationId: 'o1', user: { id: 'u1' }, isAdmin: true, hasPermission: () => true }),
}));
// Refunds are not on for this pharmacy
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasSalesRefund: false }) }));
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
vi.mock('@/services/receipt', () => ({
  generateReceiptData: vi.fn(),
  printReceipt: vi.fn(),
  formatCurrency: (amount) => `GHS ${Number(amount).toFixed(2)}`,
  formatReceiptDate: (date) => String(date),
}));
vi.mock('@/components/features', () => ({ Receipt: () => null }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
// What the pharmacy's plan includes, for the locked refund button's message
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));

import toast from 'react-hot-toast';
import { Sales } from '../Sales';
import { getCurrentLicense } from '@/services/license';
import { builtinPlan } from '@/config/builtinPlans';
import { clearPlanEntitlement } from '@/services/upgradeHints';

describe('Sales history: refunds locked', () => {
  beforeEach(() => {
    clearPlanEntitlement();
    api.get.mockImplementation(async (path) => {
      if (path === '/sales') {
        return {
          success: true,
          data: [{ id: 's1', sale_number: 'SL-2026-0001', sale_date: '2026-11-17T09:00:00.000Z', total_amount: 20, status: 'completed', item_count: 1 }],
        };
      }
      return { success: true, data: null };
    });
  });

  it('names the plan that includes refunds when the locked refund button is clicked', async () => {
    getCurrentLicense.mockResolvedValue({ licensed: false, planCode: 'basic', features: builtinPlan('BASIC').features, featuresKnown: true });
    const { container } = render(
      <MemoryRouter>
        <Sales />
      </MemoryRouter>
    );

    const expected = 'Sales Refund is included in the Professional plan. Compare the plans in Settings > License.';
    await screen.findByText('SL-2026-0001');
    // The row's locked refund button (an icon button)
    const locked = container.querySelector('svg.lucide-lock').closest('button');
    await waitFor(() => {
      fireEvent.click(locked);
      expect(toast.error).toHaveBeenLastCalledWith(expected);
    });
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/tier or higher/));
  });
});
